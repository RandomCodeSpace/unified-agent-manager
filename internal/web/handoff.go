package web

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Hand-off evidence and read-only merge checks for child Threads
// (docs/guide/agents-and-automation.md "Threads started by an agent").
//
// A child Thread's end note carries a short, capped data block marked with
// uamDataPrefix: its outcome line, failed and unverified checks (reusing
// turn_evidence.go) and, for a child with a folder of its own in its
// creator's Project, commits ahead of its creator's branch, a read-only
// `git merge-tree --write-tree --name-only` check, and a suggested merge
// order when several children of the same creator have ended.
//
// All git invocations run outside Manager.mu through the hardened runGit
// helper in changes.go. The note without them waits for the creator from the
// end itself, so a kill loses no end. Any missing branch or older git without
// --write-tree degrades to "merge check unavailable" and never blocks the
// creator wake.

const (
	// maxHandoffChecks bounds how many failed or unverified checks a hand-off
	// data block lists.
	maxHandoffChecks = 4
	// maxHandoffClaims bounds how many unverified final-reply claims a
	// hand-off data block lists.
	maxHandoffClaims = 2
	// maxHandoffConflicts bounds how many conflicting paths a hand-off data
	// block lists.
	maxHandoffConflicts = 5
	// maxHandoffStoredConflicts bounds how many conflicting paths are kept in
	// memory per child.
	maxHandoffStoredConflicts = 100
	// maxHandoffOrder bounds how many ended children a suggested merge order
	// names.
	maxHandoffOrder = maxSpawns
	// maxHandoffLine bounds each line in a hand-off data block, in runes.
	maxHandoffLine = 200
	// maxHandoffOrderLine bounds the suggested merge order line, in runes.
	maxHandoffOrderLine = 400
	// handoffGitLimit bounds git stdout captured for hand-off checks.
	handoffGitLimit = 64 << 10
)

type mergeCheckStatus int

const (
	mergeNone mergeCheckStatus = iota
	mergeClean
	mergeConflicts
	mergeUnavailable
)

// childMergeState is the last git hand-off check recorded for a child Thread,
// kept in memory under Manager.mu so sibling ends can suggest a merge order.
type childMergeState struct {
	creatorBranch string
	childBranch   string
	status        mergeCheckStatus
	alreadyMerged bool
	conflicts     []string
	commitsAhead  int
	aheadKnown    bool
	changedFiles  int
}

// handoffInput is the lock-free snapshot copied in childEndLocked before
// releasing Manager.mu to run git.
type handoffInput struct {
	session       *webSession
	parentID      string
	seq           uint64
	baseText      string
	wake          bool
	code          string
	outcome       string
	checkLines    []string
	report        store.WebHandoffReport
	childWorkdir  string
	parentWorkdir string
	projectDir    string
	sameProject   bool
	// apart is set when the child and its creator work in different folders of
	// one Project: only then can one have work that the other does not.
	apart            bool
	childBranch      string
	creatorBranch    string
	inWorktree       bool
	changedFilesHint int
}

// captureHandoffLocked copies everything needed for a child's hand-off note
// while Manager.mu is held and advances the child's hand-off sequence.
func (m *Manager) captureHandoffLocked(s, parent *webSession, after SessionSummary, baseText string, wake bool, code string) handoffInput {
	s.family.handoffSeq++
	facts, ok := s.turnFacts()
	outcome := s.assist.outcome
	if outcome == "" && ok {
		outcome = outcomeLine("", facts.outcome(s.workdir))
	}
	var checkLines []string
	var report store.WebHandoffReport
	if ok {
		checkLines = collectHandoffChecks(facts, s.workdir)
		report = handoffReportChecks(facts)
	}
	var childBranch, creatorBranch string
	if s.folder.place != nil && s.folder.place.Branch != "" {
		childBranch = s.folder.place.Branch
	}
	if s.folder.branch != "" {
		childBranch = s.folder.branch
	}
	sameProject := parent.projectID == s.projectID
	if sameProject {
		creatorBranch = parent.folder.branch
		if creatorBranch == "" && parent.folder.place != nil {
			creatorBranch = parent.folder.place.Branch
		}
		if creatorBranch == "" && s.folder.place != nil {
			creatorBranch = s.folder.place.Base
		}
	}
	projectDir := ""
	if p := m.projects[s.projectID]; p != nil {
		projectDir = p.Dir
	}
	changedFiles := diffFiles(after.Diff)
	if changedFiles == 0 && ok {
		changedFiles = facts.files(s.workdir)
	}
	return handoffInput{
		session:          s,
		parentID:         parent.id,
		seq:              s.family.handoffSeq,
		baseText:         baseText,
		wake:             wake,
		code:             code,
		outcome:          handoffLine(outcome),
		checkLines:       checkLines,
		report:           report,
		childWorkdir:     s.workdir,
		parentWorkdir:    parent.workdir,
		projectDir:       projectDir,
		sameProject:      sameProject,
		apart:            sameProject && s.projectID != "" && s.workdir != parent.workdir,
		childBranch:      childBranch,
		creatorBranch:    creatorBranch,
		inWorktree:       s.folder.place != nil && s.folder.place.Mode == placeWorktree,
		changedFilesHint: changedFiles,
	}
}

// queueChildHandoffLocked queues a child's end note: at once when there is
// nothing to merge, else plain at once and with the lock-free git check when
// that ends, which also wakes the creator. The caller holds mu.
func (m *Manager) queueChildHandoffLocked(s, parent *webSession, after SessionSummary, baseText string, wake bool, code string) {
	in := m.captureHandoffLocked(s, parent, after, baseText, wake, code)
	if !in.apart || m.closed || m.ctx == nil {
		res := childMergeState{creatorBranch: in.creatorBranch, childBranch: in.childBranch, changedFiles: in.changedFilesHint}
		if in.apart {
			res.status = mergeUnavailable
		}
		m.deliverChildHandoffLocked(in, res)
		return
	}
	m.queueChildNoteLocked(s, in.note(baseText))
	m.wg.Add(1)
	go m.finishChildHandoff(in)
}

// note is the end note of the child with text.
func (in handoffInput) note(text string) store.WebChildNote {
	return store.WebChildNote{Key: in.session.id + "/end", Text: text, Wake: in.wake, End: in.code}
}

func (m *Manager) finishChildHandoff(in handoffInput) {
	defer log.Recover("child handoff", &m.mu)
	defer m.wg.Done()
	res := runHandoffGit(m.ctx, in)
	m.mu.Lock()
	defer m.mu.Unlock()
	// Shutdown waits for this worker before saving the creator's notes.
	if in.session.removed || in.session.family.handoffSeq != in.seq {
		return
	}
	// A turn of the creator that took the plain note has heard of the end, and
	// a stop of the creator took its wake back: neither is woken for the check.
	in.wake = false
	if parent := m.sessions[in.parentID]; parent != nil {
		key := in.note("").Key
		in.wake = slices.ContainsFunc(parent.family.childNotes, func(n store.WebChildNote) bool { return n.Key == key && n.Wake })
	}
	m.deliverChildHandoffLocked(in, res)
}

// deliverChildHandoffLocked stores res on the child, formats the enriched end
// note (including a suggested merge order when several children have ended),
// queues it for the active creator, and wakes the creator if warranted.
// The caller holds mu.
func (m *Manager) deliverChildHandoffLocked(in handoffInput, res childMergeState) {
	parent := m.sessions[in.parentID]
	if parent == nil || parent.removed || parent.stage != StageActive {
		return
	}
	in.session.family.mergeCheck = &res
	// The report on the creator's card of the Thread, kept with its events.
	if report := handoffReport(in.report, res); report != nil {
		m.childEventLocked(in.session, store.WebChildEvent{Kind: "report", Report: report}, nil)
	}
	order := m.suggestedMergeOrderLocked(parent)
	text := formatHandoffNote(in.baseText, in.outcome, in.checkLines, res, order)
	if m.queueChildNoteLocked(in.session, in.note(text)) {
		m.count("child_end_notes")
		m.wakeCreatorLocked(parent)
	}
}

// collectHandoffChecks formats failed and unverified checks (plus unverified
// claims) from facts into short, clipped, single-line strings. Failed checks
// come first so they are never squeezed out by unclear ones.
func collectHandoffChecks(facts turnFacts, workdir string) []string {
	failed, unclear := splitHandoffChecks(facts)
	ordered := append(failed, unclear...)
	var lines []string
	shown := min(len(ordered), maxHandoffChecks)
	for _, c := range ordered[:shown] {
		kinds := strings.Join(c.Kinds, "/")
		if kinds == "" {
			kinds = "check"
		}
		cmd := clipRunes(handoffLine(c.Command), 80)
		if c.Outcome == outcomeFail {
			var detail []string
			if c.Exit != nil {
				detail = append(detail, fmt.Sprintf("exit %d", *c.Exit))
			} else {
				detail = append(detail, "failed")
			}
			if c.Counts != "" {
				detail = append(detail, handoffLine(c.Counts))
			}
			lines = append(lines, clipRunes(handoffLine(fmt.Sprintf("failed check: %s: %s (%s)", kinds, cmd, strings.Join(detail, ", "))), maxHandoffLine))
		} else {
			why := cmp.Or(handoffLine(c.Note), c.Outcome)
			lines = append(lines, clipRunes(handoffLine(fmt.Sprintf("unverified check: %s: %s (%s)", kinds, cmd, why)), maxHandoffLine))
		}
	}
	if extra := len(ordered) - shown; extra > 0 {
		lines = append(lines, fmt.Sprintf("(+%d more %s)", extra, feature.Plural(extra, "failed or unverified check", "failed or unverified checks")))
	}
	var unverified []EvidenceClaim
	for _, cl := range facts.judgeClaims(workdir) {
		if !cl.Verified {
			unverified = append(unverified, cl)
		}
	}
	shownClaims := min(len(unverified), maxHandoffClaims)
	for _, cl := range unverified[:shownClaims] {
		lines = append(lines, clipRunes(handoffLine(fmt.Sprintf("unverified claim: %s (%s)", clipRunes(handoffLine(cl.Text), 80), handoffLine(cl.Detail))), maxHandoffLine))
	}
	if extra := len(unverified) - shownClaims; extra > 0 {
		lines = append(lines, fmt.Sprintf("(+%d more %s)", extra, feature.Plural(extra, "unverified claim", "unverified claims")))
	}
	return lines
}

// splitHandoffChecks returns the failed and the unverified checks of facts.
func splitHandoffChecks(facts turnFacts) (failed, unclear []EvidenceCheck) {
	for _, c := range facts.checks {
		switch c.Outcome {
		case outcomeFail:
			failed = append(failed, c)
		case outcomeUnclear, outcomeRunning:
			unclear = append(unclear, c)
		}
	}
	return failed, unclear
}

// handoffReportChecks is the checks part of a Thread's hand-off report: the
// counts of failed and unverified checks, and the first few of them, failed
// first. Passed checks are not listed.
func handoffReportChecks(facts turnFacts) store.WebHandoffReport {
	failed, unclear := splitHandoffChecks(facts)
	r := store.WebHandoffReport{Failed: len(failed), Unverified: len(unclear)}
	for _, c := range append(failed, unclear...)[:min(len(failed)+len(unclear), maxHandoffChecks)] {
		check := store.WebHandoffCheck{Command: clipRunes(handoffLine(c.Command), 80), Failed: c.Outcome == outcomeFail}
		if check.Failed {
			var detail []string
			if c.Exit != nil {
				detail = append(detail, fmt.Sprintf("exit %d", *c.Exit))
			}
			if c.Counts != "" {
				detail = append(detail, handoffLine(c.Counts))
			}
			check.Detail = strings.Join(detail, ", ")
		} else {
			check.Detail = cmp.Or(handoffLine(c.Note), c.Outcome)
		}
		check.Detail = clipRunes(check.Detail, maxHandoffLine)
		r.Checks = append(r.Checks, check)
	}
	return r
}

// handoffReport completes the checks part of a hand-off report with the git
// checks res; nil when it has nothing to report.
func handoffReport(r store.WebHandoffReport, res childMergeState) *store.WebHandoffReport {
	if res.aheadKnown {
		r.Ahead = new(res.commitsAhead)
		r.Branch, r.Base = handoffLine(res.childBranch), handoffLine(res.creatorBranch)
	}
	switch res.status {
	case mergeClean:
		r.Merge = "clean"
		if res.alreadyMerged {
			r.Merge = "merged"
		}
	case mergeConflicts:
		r.Merge = "conflicts"
		r.Conflicts = slices.Clone(res.conflicts[:min(len(res.conflicts), maxHandoffConflicts)])
	case mergeUnavailable:
		r.Merge = "unavailable"
	}
	if r.Merge != "" && r.Base == "" {
		r.Branch, r.Base = handoffLine(res.childBranch), handoffLine(res.creatorBranch)
	}
	// A check that could not run is no report of its own.
	if r.Failed+r.Unverified == 0 && r.Ahead == nil && (r.Merge == "" || r.Merge == "unavailable") {
		return nil
	}
	return &r
}

type gitExecFn func(ctx context.Context, git, dir string, limit int, args ...string) ([]byte, int, string, error)

// runHandoffGit runs read-only git checks for a child Thread outside
// Manager.mu: commits ahead of the creator's branch, changed file count, and
// `git merge-tree --write-tree --name-only` when the child has its own branch.
func runHandoffGit(ctx context.Context, in handoffInput) childMergeState {
	return runHandoffGitWith(ctx, in, runGit)
}

func runHandoffGitWith(ctx context.Context, in handoffInput, execGit gitExecFn) childMergeState {
	res := childMergeState{
		creatorBranch: in.creatorBranch,
		childBranch:   in.childBranch,
		status:        mergeUnavailable,
		changedFiles:  in.changedFilesHint,
	}
	dir := pickExistingDir(in.childWorkdir, in.projectDir, ifThen(in.sameProject, in.parentWorkdir))
	if dir == "" {
		return res
	}
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return res
	}
	if res.childBranch == "" && in.childWorkdir != "" && dirExists(in.childWorkdir) {
		res.childBranch = gitCurrentBranch(ctx, execGit, repo.git, in.childWorkdir)
	}
	if res.creatorBranch == "" && in.sameProject && in.parentWorkdir != "" && dirExists(in.parentWorkdir) {
		if pr, _, perr := openRepo(ctx, in.parentWorkdir); perr == nil && pr != nil && pr.common == repo.common {
			res.creatorBranch = gitCurrentBranch(ctx, execGit, pr.git, in.parentWorkdir)
		}
	}
	if !validGitRef(res.childBranch) || !validGitRef(res.creatorBranch) {
		return res
	}
	creatorOID, ok := resolveCommit(ctx, execGit, repo.git, repo.top, res.creatorBranch)
	if !ok {
		return res
	}
	childOID, ok := resolveCommit(ctx, execGit, repo.git, repo.top, res.childBranch)
	if !ok {
		return res
	}
	if out, code, _, err := execGit(ctx, repo.git, repo.top, 1024, "rev-list", "--count", creatorOID+".."+childOID); err == nil && code == 0 {
		if n, err := strconv.Atoi(strings.TrimSpace(string(out))); err == nil && n >= 0 {
			res.commitsAhead, res.aheadKnown = n, true
		}
	}
	if out, code, _, err := execGit(ctx, repo.git, repo.top, handoffGitLimit, "diff", "--name-only", creatorOID+"..."+childOID); err == nil && code == 0 {
		if n := countNonEmptyLines(string(out)); n > 0 || (res.aheadKnown && res.commitsAhead > 0) {
			res.changedFiles = n
		}
	}
	// A child sharing the creator's folder on the same branch has no separate
	// worktree branch to merge.
	if !in.inWorktree && res.childBranch == res.creatorBranch {
		res.status = mergeNone
		return res
	}
	out, code, _, err := execGit(ctx, repo.git, repo.top, handoffGitLimit, "merge-tree", "--write-tree", "--name-only", creatorOID, childOID)
	status, treeOID, conflicts := parseMergeTree(out, code, err)
	res.status = status
	res.conflicts = conflicts
	if status == mergeClean {
		if res.aheadKnown && res.commitsAhead == 0 {
			res.alreadyMerged = true
		} else if treeOID != "" {
			// Match auto_settle.go's landed() check: if the merged tree equals
			// the creator's tree, the child's work is already on the creator's branch.
			if ctree, ccode, _, cerr := execGit(ctx, repo.git, repo.top, 1024, "rev-parse", "--verify", "--end-of-options", creatorOID+"^{tree}"); cerr == nil && ccode == 0 && strings.TrimSpace(string(ctree)) == treeOID {
				res.alreadyMerged = true
			}
		}
	}
	return res
}

// parseMergeTree decodes `git merge-tree --write-tree --name-only` output.
// Exit 0 is clean (first line is the merged tree OID). Exit 1 is conflicted:
// the tree OID is on line 0, followed by one conflicting path per line up to
// the first blank line. Any other exit code (such as 129 on git < 2.38
// lacking --write-tree) or exec error is treated as unavailable.
func parseMergeTree(out []byte, code int, err error) (status mergeCheckStatus, treeOID string, conflicts []string) {
	if err != nil {
		return mergeUnavailable, "", nil
	}
	switch code {
	case 0:
		return mergeClean, firstLine(string(out)), nil
	case 1:
		lines := strings.Split(string(out), "\n")
		if len(lines) > 0 {
			treeOID = strings.TrimSpace(lines[0])
		}
		seen := map[string]bool{}
		for _, raw := range lines[1:] {
			line := strings.TrimRight(raw, "\r")
			if line == "" {
				break
			}
			clean := handoffLine(line)
			if clean == "" || seen[clean] {
				continue
			}
			seen[clean] = true
			conflicts = append(conflicts, clean)
			if len(conflicts) >= maxHandoffStoredConflicts {
				break
			}
		}
		return mergeConflicts, treeOID, conflicts
	default:
		return mergeUnavailable, "", nil
	}
}

func gitCurrentBranch(ctx context.Context, execGit gitExecFn, git, dir string) string {
	out, code, _, err := execGit(ctx, git, dir, 1024, "symbolic-ref", "--short", "-q", "HEAD")
	if err != nil || code != 0 {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func resolveCommit(ctx context.Context, execGit gitExecFn, git, dir, ref string) (string, bool) {
	out, code, _, err := execGit(ctx, git, dir, 1024, "rev-parse", "--verify", "--end-of-options", ref+"^{commit}")
	if err != nil || code != 0 {
		return "", false
	}
	oid := strings.TrimSpace(string(out))
	return oid, oid != ""
}

func validGitRef(ref string) bool {
	if ref == "" || strings.HasPrefix(ref, "-") {
		return false
	}
	return !strings.ContainsFunc(ref, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) })
}

func pickExistingDir(dirs ...string) string {
	for _, d := range dirs {
		if dirExists(d) {
			return d
		}
	}
	return ""
}

func dirExists(d string) bool {
	if d == "" {
		return false
	}
	fi, err := os.Stat(d) // #nosec G703 -- read-only stat of a session or project folder.
	return err == nil && fi.IsDir()
}

func ifThen(cond bool, val string) string {
	if cond {
		return val
	}
	return ""
}

func countNonEmptyLines(s string) int {
	n := 0
	for line := range strings.Lines(s) {
		if strings.TrimSpace(line) != "" {
			n++
		}
	}
	return n
}

type mergeOrderEntry struct {
	id           string
	name         string
	branch       string
	status       mergeCheckStatus
	conflicts    int
	changedFiles int
	commitsAhead int
}

func mergeStatusRank(s mergeCheckStatus) int {
	switch s {
	case mergeClean:
		return 0
	case mergeConflicts:
		return 1
	default:
		return 2
	}
}

// suggestedMergeOrderLocked orders ended, unmerged children of parent with
// worktree branches: clean merges first, then fewest conflicts, then fewest
// changed files, then fewest commits ahead. Returns nil until at least two
// children qualify. The caller holds mu.
func (m *Manager) suggestedMergeOrderLocked(parent *webSession) []mergeOrderEntry {
	var entries []mergeOrderEntry
	for _, sib := range m.sessions {
		if sib.origin.spawnedBy != parent.id || sib.removed || sib.stage == StageArchived || busy(sib.state()) || sib.family.mergeCheck == nil {
			continue
		}
		cm := sib.family.mergeCheck
		if cm.childBranch == "" || cm.status == mergeNone || cm.alreadyMerged {
			continue
		}
		entries = append(entries, mergeOrderEntry{
			id:           sib.id,
			name:         firstNonEmpty(sib.name, sib.title, "New thread"),
			branch:       cm.childBranch,
			status:       cm.status,
			conflicts:    len(cm.conflicts),
			changedFiles: cm.changedFiles,
			commitsAhead: cm.commitsAhead,
		})
	}
	if len(entries) < 2 {
		return nil
	}
	slices.SortFunc(entries, func(a, b mergeOrderEntry) int {
		return cmp.Or(
			cmp.Compare(mergeStatusRank(a.status), mergeStatusRank(b.status)),
			cmp.Compare(a.conflicts, b.conflicts),
			cmp.Compare(a.changedFiles, b.changedFiles),
			cmp.Compare(a.commitsAhead, b.commitsAhead),
			strings.Compare(a.branch, b.branch),
			strings.Compare(a.id, b.id),
		)
	})
	if len(entries) > maxHandoffOrder {
		entries = entries[:maxHandoffOrder]
	}
	return entries
}

// formatHandoffNote appends a uamDataPrefix-marked data block carrying the
// child's outcome, failed/unverified checks, commits ahead, merge check, and
// (when several children have ended) a suggested merge order.
func formatHandoffNote(baseText, outcome string, checkLines []string, res childMergeState, order []mergeOrderEntry) string {
	var lines []string
	if outcome != "" {
		lines = append(lines, clipRunes("outcome: "+handoffLine(outcome), maxHandoffLine))
	}
	lines = append(lines, checkLines...)
	if res.aheadKnown {
		label := fmt.Sprintf("commits ahead: %d", res.commitsAhead)
		if res.childBranch != "" && res.creatorBranch != "" {
			label += fmt.Sprintf(" (%s vs %s)", handoffLine(res.childBranch), handoffLine(res.creatorBranch))
		}
		lines = append(lines, clipRunes(label, maxHandoffLine))
	}
	switch res.status {
	case mergeClean:
		if res.alreadyMerged {
			lines = append(lines, "merge check: clean (already merged)")
		} else {
			lines = append(lines, "merge check: clean")
		}
	case mergeConflicts:
		if len(res.conflicts) == 0 {
			lines = append(lines, "merge check: conflicts")
		} else {
			shown := min(len(res.conflicts), maxHandoffConflicts)
			list := strings.Join(res.conflicts[:shown], ", ")
			if extra := len(res.conflicts) - shown; extra > 0 {
				list += fmt.Sprintf(" (+%d more)", extra)
			}
			lines = append(lines, clipRunes("merge check: conflicts in "+list, maxHandoffLine))
		}
	case mergeUnavailable:
		lines = append(lines, "merge check unavailable")
	}
	if len(order) >= 2 {
		parts := make([]string, len(order))
		for i, e := range order {
			var status string
			switch e.status {
			case mergeClean:
				status = "clean"
			case mergeConflicts:
				if e.conflicts > 0 {
					status = count(e.conflicts, "conflict")
				} else {
					status = "conflicts"
				}
			default:
				status = "merge check unavailable"
			}
			parts[i] = fmt.Sprintf("%d. %q (%s, %s, %s)", i+1, clipRunes(handoffLine(e.name), 40), handoffLine(e.branch), status, count(e.changedFiles, "file"))
		}
		lines = append(lines, clipRunes("suggested merge order: "+strings.Join(parts, "; "), maxHandoffOrderLine))
	}
	if len(lines) == 0 {
		return baseText
	}
	return baseText + "\n\n" + uamDataPrefix + strings.Join(lines, "\n")
}

// handoffLine collapses s onto one sanitized line so names, commands, or file
// paths cannot inject line breaks or control characters into a hand-off note.
func handoffLine(s string) string {
	return strings.Join(strings.Fields(displaytext.Sanitize(s)), " ")
}
