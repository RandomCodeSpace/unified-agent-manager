package web

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Turn evidence: what a Task's turns did, read from its items by fixed
// rules, never a model. The finish card, the outcome line and "Since you
// left" all read it here, so they never disagree. It leans towards
// under-claiming: anything unclear reads "Not verified".
//
// Items are noted as they arrive live or from the provider's record
// (turn.noteEvidence), so the evidence covers the whole turn however much of the
// transcript is held. Checks are the main agent's and the subagents'; the
// rest (the final message, commands, "Since you left") is the main agent's.
// Edits, the main agent's and the subagents', are the Task's edits
// (task_changes.go).

const (
	// maxActivity bounds the items a Task's evidence remembers.
	maxActivity = 20000
	// maxCheckCommand bounds a check's command as kept and shown.
	maxCheckCommand = 4 << 10
)

// commandTools are the tools that run a shell command.
var commandTools = map[string]bool{"bash": true, "shell": true, "powershell": true}

// activity is what the evidence keeps of one item, keyed by itemKey.
type activity struct {
	at, ended time.Time
	kind      agentapi.ItemKind
	// agent is the subagent whose item it is, "" for the main agent's.
	agent string
	// text marks an assistant message with text.
	text     bool
	question bool
	shell    bool
	status   agentapi.ToolStatus
	// command is a check's command line; checks are the checks it runs,
	// nil for a command that runs none.
	command string
	checks  []checkRun
	exit    *int
	counts  *feature.TestCounts
	// partial is set when the output was cut, so its counts are partial.
	partial bool
	output  bool
}

// startsTurn reports whether it is an ordinary prompt to the main agent,
// which starts a turn: neither a steer nor an automatic continuation, which
// join the running one.
func startsTurn(it agentapi.Item) bool {
	return it.AgentID == "" && it.Kind == agentapi.ItemUser && it.Delivery != agentapi.DeliverySteer && it.Delivery != agentapi.DeliveryAutopilot
}

// activityOf is what the evidence keeps of one item. It reads the item
// alone, so a long record's items are read before mu is taken (notesOf).
func activityOf(it agentapi.Item) activity {
	a := activity{at: it.Time, ended: it.EndedAt, kind: it.Kind, agent: it.AgentID}
	switch it.Kind {
	case agentapi.ItemAssistant:
		a.text = strings.TrimSpace(it.Text) != ""
	case agentapi.ItemTool:
		tc := it.Tool
		if tc == nil {
			break
		}
		name := strings.ToLower(tc.Name)
		// A command the budget denied never ran: it is neither run nor failed.
		a.status, a.question, a.shell = tc.Status, name == "ask_user", commandTools[name] && !budgetStopped(tc)
		if !a.shell {
			break
		}
		command := toolCommand(tc)
		if a.checks = commandChecks(command); a.checks != nil {
			a.command = clampText(command, maxCheckCommand)
		}
		if tc.Status != agentapi.ToolCompleted && tc.Status != agentapi.ToolFailed {
			break
		}
		a.exit, a.output = exitOf(tc), tc.Output != ""
		if a.checks != nil {
			if counts, whole, ok := spilledCounts(it.ID, tc); ok {
				a.counts, a.partial = counts, !whole
			} else {
				a.counts = feature.CountTests(tc.Output)
				a.partial = it.Clipped || strings.Contains(tc.Output, feature.Truncated)
				if a.counts == nil && testRuns(a.checks) > 0 && saidFailedRE.MatchString(tc.Output) {
					a.counts = &feature.TestCounts{Failed: 1, Label: "reported failures", Uncounted: true}
				}
			}
		}
	}
	return a
}

// noteEvidence records the evidence a of the item with key.
func (turn *threadTurn) noteEvidence(key string, a activity) {
	// An item keeps the time it began, as the held transcript does.
	if prev, ok := turn.evidence[key]; ok && !prev.at.IsZero() && prev.at.Before(a.at) {
		a.at = prev.at
	}
	if turn.evidence == nil {
		turn.evidence = map[string]activity{}
	}
	turn.evidence[key] = a
	if len(turn.evidence) > maxActivity {
		ids := slices.Collect(maps.Keys(turn.evidence))
		slices.SortFunc(ids, func(x, y string) int { return turn.evidence[x].at.Compare(turn.evidence[y].at) })
		for _, id := range ids[:len(ids)-maxActivity*9/10] {
			delete(turn.evidence, id)
		}
	}
}

// toolCommand is the command line a shell tool call ran.
func toolCommand(tc *agentapi.ToolCall) string {
	var in struct {
		Command string `json:"command"`
	}
	if json.Unmarshal([]byte(tc.Input), &in) != nil {
		return ""
	}
	return in.Command
}

var exitLineRE = regexp.MustCompile(`(?:exited|completed) with exit code (\d+)>?\s*$`)

// exitOf is a shell call's exit code: the provider's, else the one its
// shell tool appends to the output ("<shellId: 0 completed with exit code
// 1>"); nil when neither says.
func exitOf(tc *agentapi.ToolCall) *int {
	if tc.ExitCode != nil {
		return tc.ExitCode
	}
	if m := exitLineRE.FindStringSubmatch(strings.TrimRightFunc(tc.Output, unicode.IsSpace)); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil {
			return &n
		}
	}
	return nil
}

/* ---------- One turn ---------- */

// EvidenceCheck is one command of a turn that runs checks.
type EvidenceCheck struct {
	ItemID string `json:"item_id"`
	// Kinds are the checks it runs: test, build, lint, vet, typecheck.
	Kinds   []string `json:"kinds"`
	Command string   `json:"command"`
	// Outcome is pass, fail, unclear or running: the worst of its checks.
	Outcome string `json:"outcome"`
	Exit    *int   `json:"exit,omitempty"`
	// Counts is what its output counted ("2 packages ok").
	Counts string `json:"counts,omitempty"`
	TookMS *int64 `json:"took_ms,omitempty"`
	// Note says why the outcome is unclear, or how it passed.
	Note      string `json:"note,omitempty"`
	HasOutput bool   `json:"has_output"`
	// AgentID is the subagent that ran it, "" for the main agent; AgentName
	// is its name when the Task holds its record.
	AgentID   string `json:"agent_id,omitempty"`
	AgentName string `json:"agent_name,omitempty"`

	at       time.Time
	outcomes map[string]string
}

// EvidenceClaim is one sentence of a turn's final message that claims what
// evidence should back.
type EvidenceClaim struct {
	Text     string `json:"text"`
	Verified bool   `json:"verified"`
	// Detail is what backs it ("go test ./... · exit 0"), or "Not verified ·
	// why".
	Detail string `json:"detail"`
}

// TurnFile is one file the turn's edit tools changed, relative to the
// repository as Changes lists it, with its line counts when Changes lists
// it.
type TurnFile struct {
	Path      string `json:"path"`
	Additions *int   `json:"additions,omitempty"`
	Deletions *int   `json:"deletions,omitempty"`
	// abs is the edited path, absolute, for matching the turn's native rows.
	abs string
}

// TurnEvidence is GET /api/sessions/{id}/evidence: the evidence of the
// Task's latest turn and, when asked, what changed since a look.
type TurnEvidence struct {
	Checks []EvidenceCheck `json:"checks"`
	Claims []EvidenceClaim `json:"claims"`
	Files  []TurnFile      `json:"files"`
	// Contradicted is set when the record proves a claim of the turn's last
	// reply wrong (Receipts).
	Contradicted bool          `json:"contradicted,omitempty"`
	Since        *SinceSummary `json:"since,omitempty"`
}

// turnFacts is a turn's evidence as the locked session holds it.
type turnFacts struct {
	start time.Time
	// checks are the main agent's and the subagents'.
	checks []EvidenceCheck
	// final is the turn's last main-agent message with text, finalID its ID.
	final, finalID string
	// edits are the paths the turn's edit tools touched, as they gave them,
	// with when each was last touched, in that order.
	edits  []turnEdit
	failed int
	// commands counts the turn's main-agent shell commands.
	commands int
}

type turnEdit struct {
	path string
	at   time.Time
}

// sortedEvidence lists the IDs of the evidence that keep, in time order.
func (turn *threadTurn) sortedEvidence(keep func(activity) bool) []string {
	var ids []string
	for id, a := range turn.evidence {
		if keep(a) {
			ids = append(ids, id)
		}
	}
	slices.SortFunc(ids, func(x, y string) int {
		return cmp.Or(turn.evidence[x].at.Compare(turn.evidence[y].at), strings.Compare(x, y))
	})
	return ids
}

// evidenceCheck is the check row of a, a command that runs checks, kept
// under key.
func (s *webSession) evidenceCheck(key string, a activity) EvidenceCheck {
	// The key less its itemKey prefix is the item's own ID.
	c := EvidenceCheck{ItemID: strings.TrimPrefix(key, itemKey(a.agent, "")), AgentID: a.agent, Command: a.command, Exit: a.exit, HasOutput: a.output, at: a.at, outcomes: map[string]string{}}
	if sa := s.subagents.index[a.agent]; sa != nil {
		c.AgentName = sa.Name
	}
	if a.counts != nil && slices.ContainsFunc(a.checks, func(r checkRun) bool { return r.kind == checkTest }) {
		c.Counts = a.counts.Label
	}
	if !a.ended.IsZero() && !a.ended.Before(a.at) {
		ms := a.ended.Sub(a.at).Milliseconds()
		c.TookMS = &ms
	}
	c.Outcome = outcomePass
	for _, run := range a.checks {
		outcome, note := a.result(run)
		if !slices.Contains(c.Kinds, run.kind) {
			c.Kinds = append(c.Kinds, run.kind)
			c.outcomes[run.kind], _ = a.outcomeOf(run.kind)
		}
		if checkRank[outcome] > checkRank[c.Outcome] || c.Note == "" && outcome == c.Outcome {
			c.Outcome, c.Note = outcome, note
		}
	}
	return c
}

// turnFacts gathers the evidence of s's latest turn; ok is false before
// any turn began.
func (s *webSession) turnFacts() (f turnFacts, ok bool) {
	if s.turn.start.IsZero() {
		return f, false
	}
	f.start = s.turn.start
	inTurn := func(a activity) bool { return !a.at.Before(s.turn.start) }
	finalID := ""
	for _, key := range s.turn.sortedEvidence(inTurn) {
		a := s.turn.evidence[key]
		main := a.agent == ""
		if a.text && main {
			finalID = key
		}
		if !a.shell {
			continue
		}
		if main {
			f.commands++
			if a.status == agentapi.ToolFailed || a.exit != nil && *a.exit != 0 {
				f.failed++
			}
		}
		if a.checks == nil {
			continue
		}
		f.checks = append(f.checks, s.evidenceCheck(key, a))
	}
	if i, held := s.items.index[itemKey("", finalID)]; finalID != "" && held {
		f.final, f.finalID = s.items.all[i].Text, s.items.all[i].ID
	}
	for p, at := range s.files.edits {
		if !at.Before(s.turn.start) {
			f.edits = append(f.edits, turnEdit{p, at})
		}
	}
	slices.SortFunc(f.edits, func(x, y turnEdit) int { return cmp.Or(x.at.Compare(y.at), strings.Compare(x.path, y.path)) })
	return f, true
}

// files counts the distinct files of the turn's edits in workdir.
func (f turnFacts) files(workdir string) int {
	seen := map[string]bool{}
	for _, e := range f.edits {
		p := e.path
		if !filepath.IsAbs(p) {
			p = filepath.Join(workdir, p)
		}
		seen[filepath.Clean(p)] = true
	}
	return len(seen)
}

// tests is the result of the main agent's last test run in the turn: pass,
// fail, or "" when it ran none or that run's result is unclear.
func (f turnFacts) tests() string {
	for i := len(f.checks) - 1; i >= 0; i-- {
		if f.checks[i].AgentID != "" {
			continue
		}
		if outcome, ok := f.checks[i].outcomes[checkTest]; ok {
			if outcome == outcomePass || outcome == outcomeFail {
				return outcome
			}
			return ""
		}
	}
	return ""
}

// relativeTo is p relative to dir when it is inside it.
func relativeTo(p, dir string) string {
	if !filepath.IsAbs(p) {
		return filepath.ToSlash(filepath.Clean(p))
	}
	if rel, err := filepath.Rel(dir, p); err == nil && filepath.IsLocal(rel) {
		return filepath.ToSlash(rel)
	}
	return p
}

/* ---------- The route ---------- */

// TurnEvidence is the evidence of Task id's latest turn and, when since is
// set, what changed in it between since and until (zero: now).
func (m *Manager) TurnEvidence(ctx context.Context, id string, since, until time.Time) (TurnEvidence, error) {
	s, err := m.lookup(id)
	if err != nil {
		return TurnEvidence{}, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return TurnEvidence{}, err
	}
	out := TurnEvidence{Checks: []EvidenceCheck{}, Claims: []EvidenceClaim{}, Files: []TurnFile{}}
	m.mu.Lock()
	if until.IsZero() {
		until = m.now()
	}
	if !since.IsZero() {
		out.Since = s.sinceYouLeft(since, until)
	}
	facts, ok := s.turnFacts()
	workdir, realWorkdir, edits := s.workdir, s.realWorkdir, maps.Clone(s.files.edits)
	timing, native, queued, nativeOK := s.latestTurnChangesLocked()
	path := filepath.Join(m.taskUploadDir(s.id), turnChangesFile)
	m.mu.Unlock()
	if !ok {
		return out, nil
	}
	out.Checks = append(out.Checks, facts.checks...)
	for i := range out.Checks {
		out.Checks[i].Command = strings.TrimSpace(out.Checks[i].Command)
	}
	out.Claims = facts.judgeClaims(workdir)
	if facts.finalID != "" {
		marks, err := m.Receipts(ctx, id, []string{facts.finalID})
		if err != nil {
			return TurnEvidence{}, err
		}
		out.Contradicted = len(marks[facts.finalID].Contradicted) > 0
	}
	out.Files = m.turnFiles.files(ctx, workdir, edits, facts)
	if nativeOK && !queued {
		native, nativeOK = m.readTurnChanges(path, timing.ID)
		nativeOK = nativeOK && native.EndedAt.Equal(timing.EndedAt)
	}
	if nativeOK {
		withTurnDelta(out.Files, native, workdir, realWorkdir)
	}
	return out, nil
}

// latestTurnChangesLocked finds the native changes of the turn turnFacts
// describes: the timing of the owner's latest message, when its counts are
// available. queued says rec holds them; otherwise they are on disk.
func (s *webSession) latestTurnChangesLocked() (timing TurnTiming, rec TurnChanges, queued, ok bool) {
	i := len(s.turn.timings) - 1
	for i >= 0 && s.turn.timings[i].UserItemID == "" {
		i--
	}
	if i < 0 {
		return timing, rec, false, false
	}
	timing = s.turn.timings[i]
	j, held := s.items.index[itemKey("", timing.UserItemID)]
	if !held || !s.items.all[j].Time.Equal(s.turn.start) || timing.Changes == nil || timing.Changes.Status != "available" {
		return timing, rec, false, false
	}
	if k := slices.IndexFunc(s.turn.unsavedChanges, func(r TurnChanges) bool { return r.TimingID == timing.ID }); k >= 0 {
		return timing, cloneTurnChanges(s.turn.unsavedChanges[k : k+1])[0], true, true
	}
	return timing, rec, false, true
}

// withTurnDelta replaces each file's line counts, which compare it with
// HEAD, by the turn's own native change of it. A file the native rows do
// not list gets no counts.
func withTurnDelta(files []TurnFile, rec TurnChanges, workdir, realWorkdir string) {
	byPath := map[string]agentapi.NativeTurnFile{}
	for _, f := range rec.Files {
		p := filepath.Clean(f.Path)
		byPath[p] = f
		if rel, err := filepath.Rel(realWorkdir, p); realWorkdir != "" && err == nil && filepath.IsLocal(rel) {
			byPath[filepath.Join(workdir, rel)] = f
		}
	}
	for i := range files {
		n, found := byPath[files[i].abs]
		if !found {
			files[i].Additions, files[i].Deletions = nil, nil
			continue
		}
		a, d := int(n.Additions), int(n.Deletions)
		files[i].Additions, files[i].Deletions = &a, &d
	}
}

// turnFilesCache keeps recent turnFiles results by turnFilesKey, so a
// reread of a turn's evidence forks no git while nothing it reads changed.
type turnFilesCache struct {
	mu      sync.Mutex
	entries map[string]turnFilesEntry
}

type turnFilesEntry struct {
	files []TurnFile
	at    time.Time
}

const (
	// turnFilesMaxAge bounds what the key cannot see: a nested .gitignore,
	// or the untracked files whose line counts share untrackedBudget.
	turnFilesMaxAge  = 5 * time.Second
	turnFilesEntries = 64
	// racyStamp is longer than file timestamps' granularity: a file changed
	// within it may change again with the same stamp.
	racyStamp = 100 * time.Millisecond
)

func (c *turnFilesCache) files(ctx context.Context, workdir string, edits map[string]time.Time, facts turnFacts) []TurnFile {
	key, ok := turnFilesKey(workdir, facts, time.Now())
	if ok {
		c.mu.Lock()
		e, hit := c.entries[key]
		c.mu.Unlock()
		if hit && time.Since(e.at) < turnFilesMaxAge {
			return cloneTurnFiles(e.files)
		}
	}
	at := time.Now()
	files := turnFiles(ctx, workdir, edits, facts)
	// Keep it only when nothing it read changed while git read it.
	if after, same := turnFilesKey(workdir, facts, time.Now()); ok && same && after == key && ctx.Err() == nil {
		c.mu.Lock()
		if len(c.entries) >= turnFilesEntries {
			maps.DeleteFunc(c.entries, func(_ string, e turnFilesEntry) bool { return time.Since(e.at) >= turnFilesMaxAge })
		}
		if len(c.entries) >= turnFilesEntries || c.entries == nil {
			c.entries = map[string]turnFilesEntry{}
		}
		c.entries[key] = turnFilesEntry{files: cloneTurnFiles(files), at: at}
		c.mu.Unlock()
	}
	return files
}

func cloneTurnFiles(files []TurnFile) []TurnFile {
	out := slices.Clone(files)
	for i := range out {
		out[i].Additions, out[i].Deletions = snapshotValue(out[i].Additions), snapshotValue(out[i].Deletions)
	}
	return out
}

// turnFilesKey is what turnFiles' result depends on, read without git: the
// turn's edits and the stamps (size, time, mode) of its edited files and of
// the git files that hold HEAD, the index, the configuration and the
// ignores. ok is false when the repository is not where git looks unaided,
// or a file changed within racyStamp of now.
func turnFilesKey(workdir string, facts turnFacts, now time.Time) (string, bool) {
	for _, env := range []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG_PARAMETERS"} {
		if os.Getenv(env) != "" {
			return "", false
		}
	}
	top, gitdir, common, ok := gitDirs(workdir)
	if !ok {
		return "", false
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s\x00%d\x00", workdir, facts.start.UnixNano())
	stamp := func(p string) bool {
		fi, err := os.Stat(p) // #nosec G703 -- read-only stat of the session's own git metadata and edited files to build a cache key.
		if err != nil {
			fmt.Fprintf(&b, "%s\x00-\x00", p)
			return true
		}
		fmt.Fprintf(&b, "%s\x00%d\x00%d\x00%d\x00", p, fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
		return now.Sub(fi.ModTime()) >= racyStamp
	}
	files := []string{filepath.Join(gitdir, "HEAD"), filepath.Join(gitdir, "index"), filepath.Join(gitdir, "config.worktree"), filepath.Join(common, "config"), filepath.Join(common, "packed-refs"),
		filepath.Join(common, "reftable", "tables.list"), filepath.Join(common, "info", "exclude"), filepath.Join(top, ".gitignore")}
	if head, err := os.ReadFile(files[0]); err == nil {
		if ref, symbolic := strings.CutPrefix(strings.TrimSpace(string(head)), "ref: "); symbolic && filepath.IsLocal(ref) {
			files = append(files, filepath.Join(common, ref))
		}
	}
	for _, e := range facts.edits {
		p := e.path
		if !filepath.IsAbs(p) {
			p = filepath.Join(workdir, p)
		}
		fmt.Fprintf(&b, "%s\x00%d\x00", e.path, e.at.UnixNano())
		files = append(files, p)
	}
	for _, p := range files {
		if !stamp(p) {
			return "", false
		}
	}
	return b.String(), true
}

// gitDirs finds the repository holding dir as git does unaided: the work
// tree's top, its git directory and their common one.
func gitDirs(dir string) (top, gitdir, common string, ok bool) {
	for dir = filepath.Clean(dir); ; dir = filepath.Dir(dir) {
		dotgit := filepath.Join(dir, ".git")
		fi, err := os.Stat(dotgit)
		if err == nil {
			gitdir = dotgit
			if !fi.IsDir() {
				raw, err := os.ReadFile(dotgit)
				link, linked := strings.CutPrefix(strings.TrimSpace(string(raw)), "gitdir: ")
				if err != nil || !linked {
					return "", "", "", false
				}
				if gitdir = link; !filepath.IsAbs(link) {
					gitdir = filepath.Join(dir, link)
				}
			}
			common = gitdir
			if raw, err := os.ReadFile(filepath.Join(gitdir, "commondir")); err == nil { // #nosec G304 G703 -- git worktree's own commondir file inside the session's repository.
				if common = strings.TrimSpace(string(raw)); !filepath.IsAbs(common) {
					common = filepath.Join(gitdir, common)
				}
			}
			return dir, gitdir, common, true
		}
		if filepath.Dir(dir) == dir {
			return "", "", "", false
		}
	}
}

// turnFiles lists the turn's edited files as Changes names them, relative
// to the repository, with the line counts of those it lists; relative to
// workdir without git.
func turnFiles(ctx context.Context, workdir string, edits map[string]time.Time, facts turnFacts) []TurnFile {
	l, err := listTaskChanges(ctx, workdir, edits, nil, facts.start, time.Time{})
	listed := map[string]ChangedFile{}
	for _, f := range l.turn {
		listed[f.Path] = f
	}
	name := func(p string) string { return relativeTo(p, workdir) }
	if err == nil && l.repo != nil {
		inRepo := newRepoPaths(l.repo.top, workdir)
		name = func(p string) string {
			names := append(inRepo.written(p), filepath.Clean(p))
			for _, rel := range names {
				if _, ok := listed[rel]; ok {
					return rel
				}
			}
			return names[0]
		}
	}
	out := []TurnFile{}
	seen := map[string]bool{}
	for _, e := range facts.edits {
		rel := name(e.path)
		if seen[rel] {
			continue
		}
		seen[rel] = true
		f := TurnFile{Path: rel, abs: filepath.Clean(e.path)}
		if !filepath.IsAbs(e.path) {
			f.abs = filepath.Join(workdir, e.path)
		}
		if c, ok := listed[rel]; ok {
			f.Additions, f.Deletions = &c.Additions, &c.Deletions
		}
		out = append(out, f)
	}
	return out
}

func (s *Server) handleTurnEvidence(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var since, until time.Time
	for _, p := range []struct {
		name string
		at   *time.Time
	}{{"since", &since}, {"until", &until}} {
		if v := q.Get(p.name); v != "" {
			t, err := time.Parse(time.RFC3339Nano, v)
			if err != nil {
				writeError(w, http.StatusBadRequest, p.name+" must be an RFC 3339 time")
				return
			}
			*p.at = t
		}
	}
	respond(w, http.StatusOK)(s.m.TurnEvidence(r.Context(), r.PathValue("id"), since, until))
}
