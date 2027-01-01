package web

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The task and turn scopes of Changes, and the Task's cached total
// (SessionSummary.Diff).
//
// A Task's edits are the files its edit tools touched (editedPaths: create,
// write, edit and apply_patch, main agent and subagents, calls that did not
// complete left out), collected as items arrive live or from the provider's
// record and kept when the transcript is trimmed or evicted. Its latest turn
// starts at the latest ordinary prompt to the main agent (startsTurn), so
// steers join the running turn. The turn's edits are those touched at or
// after that prompt's time. The task scope also holds the files a native
// Task's session tracking lists (sessionPaths), its shell writes included,
// marked SessionTracked unless an edit tool touched them too. Each scope
// lists the files of the working-tree listing (compared with HEAD) among
// those files: a file someone else also changed shows those changes too, and
// one changed back or committed drops out. The task scope's Others are the
// folder's remaining changed files, attributed to no one.

const (
	taskLabel    = "Files this thread's edit tools touched or its session tracking listed, compared with how they were when the thread started, its commits included. Changes made to them by anything else show too."
	turnLabel    = "Files the agent edited in its latest turn, compared with how they were when the thread started."
	partialEdits = "edits from before this thread's history was read may be missing"
)

var errScope = newError(http.StatusBadRequest, "scope must be %q, %q, %q or %q", ScopeTask, ScopeTurn, ScopeWorkspace, ScopeSession)

// diffDelay batches a burst of edits into one recount of the Task's total.
var diffDelay = time.Second

// threadChangedFiles is what uam knows of the files a Thread changed.
type threadChangedFiles struct {
	// edits maps each file the Task's edit tools touched, as the tool gave
	// its path, to when it was last touched. It outlives a trimmed or evicted
	// transcript. editsKnown is set once the whole record passed through it.
	edits      map[string]time.Time
	editsKnown bool
	// editsCut is set once the record was read that is too long to be read
	// whole: only its newest part passed through edits.
	editsCut bool
	// created are the paths among edits that a call of the Task created,
	// as the tool gave them, with when it last did: the only files a revert
	// may remove.
	created map[string]time.Time
	// diff is the cached task-scope total; diffRunning and diffDirty schedule
	// its recount.
	diff                   *DiffStat
	diffUnsaved            int // diff's files not all committed (taskListing.unsaved)
	diffRunning, diffDirty bool
	// native is set when the provider has tracked the changes of the
	// conversation from its start (Capabilities.SessionDiffNeedsTracking).
	native bool
	// An on-demand native read started before later activity cannot restore
	// the now-unknown total after that activity invalidates it.
	nativeRevision uint64
	// nativePaths are the files the latest native read listed: with edits,
	// the Thread's own files the Settle guard checks (git_pending.go). They
	// persist, with when a read first listed them, for a closed Thread.
	nativePaths   []string
	nativePathsAt time.Time
	// changedAt is when files last changed or may have: a tool or a turn ended.
	changedAt time.Time
	// toldAt is when the pages were last told so (files_event.go).
	toldAt time.Time
	// idleToolEdits counts tool results that landed while no turn ran: a
	// turn's native capture still in flight reads again after them
	// (turn_changes.go).
	idleToolEdits uint64
	// undos are the reverts that can be undone, the newest last
	// (revert_undo.go); not persisted.
	undos []*revertUndo
}

// nativePathsRecord is the native paths as stored; nil before a read. The
// caller holds mu.
func (files *threadChangedFiles) nativePathsRecord() *store.WebNativePaths {
	if files.nativePaths == nil {
		return nil
	}
	return &store.WebNativePaths{Paths: slices.Clone(files.nativePaths), At: files.nativePathsAt}
}

// invalidateNativeDiff marks what was read of the files before now as stale:
// a native read no longer records native paths, and a list of the folder's
// files answers no more questions. Even a failed tool can have committed
// partial edits. The caller holds Manager.mu.
func (files *threadChangedFiles) invalidateNativeDiff() {
	files.changedAt = time.Now()
	if files.native {
		files.nativeRevision++
	}
}

// itemNote is what one item adds to a Task's evidence, edits and turn
// start. noteOf reads it from the item alone, which is the costly part (it
// parses the command and its output), so a provider's record is read before
// mu is taken (notesOf) and only merged under it.
type itemNote struct {
	// key is the item's evidence key, "" for an item without an ID.
	key      string
	activity activity
	// starts marks a prompt that starts a turn. at is when that prompt was
	// sent; for any other item, when its edit of paths completed.
	starts bool
	at     time.Time
	paths  []string
	// created are the paths among them that the call created (createdPaths).
	created []string
}

func noteOf(it agentapi.Item) itemNote {
	n := itemNote{starts: startsTurn(it), at: it.Time}
	if it.ID != "" {
		n.key, n.activity = itemKey(it.AgentID, it.ID), activityOf(it)
	}
	if n.starts || it.Tool == nil || it.Tool.Status != agentapi.ToolCompleted {
		return n
	}
	n.paths, n.created = editedPaths(it.Tool), createdPaths(it.Tool)
	if it.EndedAt.After(n.at) {
		n.at = it.EndedAt
	}
	return n
}

// notesOf reads a provider record's items. It takes no lock.
func notesOf(items []agentapi.Item) []itemNote {
	notes := make([]itemNote, len(items))
	for i, it := range items {
		readSpill(it)
		notes[i] = noteOf(it)
	}
	return notes
}

// noteEdits records it in s's evidence, edits and turn start and reports
// whether an edit completed, so the total needs a recount. An edit counts
// once it completed, at when it ended: one still running may yet fail.
func (s *webSession) noteEdits(it agentapi.Item) bool {
	if tc := it.Tool; it.Kind == agentapi.ItemTool && it.ID != "" && tc != nil && tc.Status == agentapi.ToolRunning {
		key := itemKey(it.AgentID, it.ID)
		if st := s.items.outputs[key]; st != nil {
			if st.running.status != agentapi.ToolRunning || st.name != tc.Name || st.input != tc.Input {
				st.name, st.input, st.running = tc.Name, tc.Input, activityOf(it)
			}
			a := st.running
			a.at, a.ended = it.Time, it.EndedAt
			s.turn.noteEvidence(key, a)
			return false
		}
	}
	return s.note(noteOf(it))
}

// inheritedOnly reports a branch (fork) of a Thread that has run no turn of
// its own: every edit its record holds is its source's.
func (s *webSession) inheritedOnly() bool { return s.origin.fork != nil && len(s.turn.timings) == 0 }

func (s *webSession) note(n itemNote) bool {
	if n.key != "" {
		s.turn.noteEvidence(n.key, n.activity)
	}
	if n.starts {
		if n.at.After(s.turn.start) {
			s.turn.start = n.at
		}
		return false
	}
	projectEdit := false
	for _, p := range n.paths {
		if s.isPlanPath(p) {
			continue
		}
		projectEdit = true
		if last, ok := s.files.edits[p]; !ok || n.at.After(last) {
			if s.files.edits == nil {
				s.files.edits = map[string]time.Time{}
			}
			s.files.edits[p] = n.at
		}
	}
	for _, p := range n.created {
		if !s.isPlanPath(p) {
			if s.files.created == nil {
				s.files.created = map[string]time.Time{}
			}
			s.files.created[p] = n.at
		}
	}
	return projectEdit
}

// noteHistoryLocked records a provider record's edits from notes, its items'
// notes read outside mu (notesOf); whole says the record was read, which
// makes the edits complete unless it was truncated.
func (m *Manager) noteHistoryLocked(s *webSession, h agentapi.History, notes []itemNote, whole bool) {
	changed := false
	for _, n := range notes {
		changed = s.note(n) || changed
	}
	if whole {
		s.files.editsKnown = s.files.editsKnown || !h.Truncated
		s.files.editsCut = h.Truncated
	}
	// A complete record can also show that none of the previous
	// report's files remain.
	if changed || whole && !h.Truncated && s.listCache.diff != nil {
		m.kickDiffLocked(s)
	}
	if changed {
		m.tellFilesLocked(s)
	}
}

// kickDiffLocked recounts s's total in the background, after diffDelay,
// once more if it is kicked again meanwhile. Every Task's total is its task
// scope (its edits in the Git listing), native changes or not, so it stays
// known while a turn runs.
func (m *Manager) kickDiffLocked(s *webSession) {
	if m.closed || s.removed {
		return
	}
	if len(s.files.edits) == 0 && len(s.files.nativePaths) == 0 && s.files.diff == nil && (s.listCache.diff == nil || !s.files.editsKnown) {
		return
	}
	if s.files.diffRunning {
		s.files.diffDirty = true
		return
	}
	s.files.diffRunning = true
	m.wg.Add(1)
	go m.recountDiff(s)
}

func (m *Manager) recountDiff(s *webSession) {
	defer log.Recover("diff recount", &m.mu)
	defer m.wg.Done()
	timer := time.NewTimer(diffDelay)
	defer timer.Stop()
	for {
		select {
		case <-m.ctx.Done():
			m.mu.Lock()
			s.files.diffRunning = false
			m.mu.Unlock()
			return
		case <-timer.C:
		}
		m.mu.Lock()
		s.files.diffDirty = false
		workdir, edits, tracked, start, since := s.workdir, maps.Clone(s.files.edits), slices.Clone(s.files.nativePaths), s.turn.start, s.changesSince()
		m.mu.Unlock()
		l, err := listTaskChanges(m.ctx, workdir, edits, tracked, start, since)
		m.mu.Lock()
		if err == nil {
			m.setDiffLocked(s, l.stat(), l.unsaved())
		}
		if !s.files.diffDirty || m.closed || s.removed {
			s.files.diffRunning = false
			m.mu.Unlock()
			return
		}
		m.mu.Unlock()
		timer.Reset(diffDelay)
	}
}

// setDiffLocked caches s's total and unsaved count and publishes the
// summary when either changed.
func (m *Manager) setDiffLocked(s *webSession, d *DiffStat, unsaved int) {
	if s.removed {
		return
	}
	if s.listCache.diff != nil || (d == nil) != (s.files.diff == nil) || d != nil && *d != *s.files.diff || unsaved != s.files.diffUnsaved {
		before := m.summaryLocked(s)
		s.listCache.diff = nil
		s.files.diff, s.files.diffUnsaved = d, unsaved
		m.changedLocked(s, before)
	}
	// Also when the total is unchanged: after a restart the card keeps a
	// count the empty cache does not.
	m.childFilesLocked(s, diffFiles(d))
}

// taskListing is the working-tree listing with the task and turn subsets,
// and the folder's other changed files.
type taskListing struct {
	all        Changes
	repo       *gitRepo
	base       string // the session base; "" when the subsets compare with HEAD
	prefix     string // the Thread's folder in the repository, "sub/"; "" at the top
	task, turn []ChangedFile
	others     []ChangedFile
}

// listTaskChanges lists the working tree's changes with the task and turn
// subsets: the task subset holds edits and tracked (session-tracked paths),
// the turn subset the edits at or after turnStart. With since set, the
// subsets compare those files with the session base (sessionBase) instead of
// HEAD, so files the Thread committed stay listed, marked Committed; without
// it they compare with HEAD alone. Others are the listing's files in the
// Thread's folder outside the task subset.
func listTaskChanges(ctx context.Context, workdir string, edits map[string]time.Time, tracked []string, turnStart, since time.Time) (taskListing, error) {
	all, repo, err := workspaceListing(ctx, workdir)
	l := taskListing{all: all, repo: repo, task: []ChangedFile{}, turn: []ChangedFile{}, others: []ChangedFile{}}
	if err != nil || repo == nil {
		return l, err
	}
	if rel, err := filepath.Rel(realPath(repo.top), realPath(workdir)); err == nil && rel != "." && filepath.IsLocal(rel) {
		l.prefix = filepath.ToSlash(rel) + "/"
	}
	names := newRepoPaths(repo.top, workdir)
	inTask, inTurn, edited := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for p, at := range edits {
		for _, rel := range names.written(p) {
			inTask[rel], edited[rel] = true, true
			inTurn[rel] = inTurn[rel] || !at.Before(turnStart)
		}
	}
	for _, p := range tracked {
		for _, rel := range names.of(p) {
			inTask[rel] = true
		}
	}
	files := all.Files
	if l.base = repo.sessionBase(ctx, since); l.base != "" {
		files = repo.withCommitted(ctx, l.base, files, slices.Sorted(maps.Keys(inTask)))
	}
	for _, f := range files {
		if inTurn[f.Path] {
			l.turn = append(l.turn, f)
		}
		if inTask[f.Path] {
			// A committed rename is the Thread's edit only when both paths are.
			f.SessionTracked = !edited[f.Path] || f.Committed != "" && f.OldPath != "" && !edited[f.OldPath]
			l.task = append(l.task, f)
		}
	}
	for _, f := range all.Files {
		if !inTask[f.Path] && strings.HasPrefix(f.Path, l.prefix) {
			l.others = append(l.others, f)
		}
	}
	return l, nil
}

// Committed marks on ChangedFile.
const (
	committedAll  = "committed"
	committedPart = "partly"
)

// changesSince is when s's changes start: its creation, or an earlier edit
// (an imported or forked conversation). The caller holds Manager.mu.
func (s *webSession) changesSince() time.Time {
	since := s.createdAt
	for _, at := range s.files.edits {
		if !at.IsZero() && (since.IsZero() || at.Before(since)) {
			since = at
		}
	}
	return since
}

// sessionBase is the commit HEAD's first-parent history held at since (the
// newest committed then), or the empty tree when none is that old; "" when
// since is unset or the repository has no HEAD. Others' commits made after
// since on the same files count as the Thread's, as uncommitted edits do.
func (r *gitRepo) sessionBase(ctx context.Context, since time.Time) string {
	if since.IsZero() || !r.hasHead {
		return ""
	}
	second := strconv.FormatInt(since.Unix(), 10)
	out, code, _, err := runGit(ctx, r.git, r.top, 4096, "rev-list", "-20", "--first-parent", "--timestamp", "--before=@"+second, "HEAD")
	if err != nil || code != 0 {
		return ""
	}
	for line := range strings.Lines(string(out)) {
		at, commit, ok := strings.Cut(strings.TrimSpace(line), " ")
		if ok && (at != second || !r.writtenAfter(commit, since)) {
			return commit
		}
	}
	out, code, _, err = runGit(ctx, r.git, r.top, 4096, "hash-object", "-t", "tree", "/dev/null")
	if err != nil || code != 0 {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// writtenAfter reports whether commit came after t in t's own second, which
// is all a commit's time tells: its object file has the exact time. Git packs
// that file later, so without one the commit is old.
func (r *gitRepo) writtenAfter(commit string, t time.Time) bool {
	info, err := os.Stat(filepath.Join(r.common, "objects", commit[:2], commit[2:]))
	return err == nil && info.ModTime().After(t)
}

// committedSince maps each of paths that differs between base and HEAD to
// its status letter there.
func (r *gitRepo) committedSince(ctx context.Context, base string, paths []string) map[string]string {
	committed := map[string]string{}
	if len(paths) == 0 {
		return committed
	}
	args := append([]string{literalPathspecs, "diff", noExtDiff, noTextconv, noColor, "--no-renames", "--name-status", "-z", base, "HEAD", "--"}, paths...)
	out, code, _, err := runGit(ctx, r.git, r.top, maxStatusBytes, args...)
	if err != nil || code != 0 {
		return committed
	}
	fields := strings.Split(string(out), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if fields[i] != "" {
			committed[fields[i+1]] = fields[i][:1]
		}
	}
	return committed
}

// withCommitted adds to files (the listing against HEAD) those of paths
// committed since base, with their counts against base and their Committed
// mark; a committed file whose working copy is back as it was at base drops
// out.
func (r *gitRepo) withCommitted(ctx context.Context, base string, files []ChangedFile, paths []string) []ChangedFile {
	committed := r.committedSince(ctx, base, paths)
	if len(committed) == 0 {
		return files
	}
	names := slices.Sorted(maps.Keys(committed))
	args := append([]string{literalPathspecs, "diff", noExtDiff, noTextconv, noColor, "--no-renames", "--numstat", "-z", base, "--"}, names...)
	out, code, _, err := runGit(ctx, r.git, r.top, maxStatusBytes, args...)
	if err != nil || code != 0 {
		return files
	}
	type stat struct {
		add, del int
		binary   bool
	}
	stats := map[string]stat{}
	for _, rec := range strings.Split(string(out), "\x00") {
		parts := strings.SplitN(rec, "\t", 3)
		if len(parts) != 3 {
			continue
		}
		add, errA := strconv.Atoi(parts[0])
		del, errD := strconv.Atoi(parts[1])
		stats[parts[2]] = stat{add, del, errA != nil || errD != nil}
	}
	kept := make([]ChangedFile, 0, len(files)+len(committed))
	listed := map[string]bool{}
	for _, f := range files {
		listed[f.Path] = true
		if _, ok := committed[f.Path]; !ok {
			kept = append(kept, f)
			continue
		}
		st, ok := stats[f.Path]
		if !ok {
			continue // back as it was at base
		}
		if f.Status != "deleted" && committed[f.Path] == "A" {
			f.Status = "added"
		}
		f.Additions, f.Deletions, f.Binary, f.Committed = st.add, st.del, st.binary, committedPart
		kept = append(kept, f)
	}
	for _, p := range names {
		st, ok := stats[p]
		if listed[p] || !ok {
			continue
		}
		f := ChangedFile{Path: p, Status: statusName(committed[p][0], ' '), Additions: st.add, Deletions: st.del, Binary: st.binary, Committed: committedAll}
		kept = append(kept, f)
	}
	return r.pairRenames(ctx, base, kept)
}

// pairRenames lists a committed rename as one renamed row, as the working
// tree's listing does before the commit: an added file of files and a
// deleted one wholly committed, that git pairs on their content since base,
// become the added file's row, counted against the old path.
func (r *gitRepo) pairRenames(ctx context.Context, base string, files []ChangedFile) []ChangedFile {
	added, deleted := map[string]int{}, map[string]bool{}
	var paths []string
	for i, f := range files {
		switch {
		case f.Committed != "" && f.Status == "added":
			added[f.Path] = i
		case f.Committed == committedAll && f.Status == "deleted":
			deleted[f.Path] = true
		default:
			continue
		}
		paths = append(paths, f.Path)
	}
	if len(added) == 0 || len(deleted) == 0 {
		return files
	}
	paired := map[string]bool{}
	for path, st := range r.renamesFrom(ctx, base, paths) {
		if i, ok := added[path]; ok && deleted[st.orig] {
			paired[st.orig] = true
			f := &files[i]
			f.Status, f.OldPath, f.Additions, f.Deletions, f.Binary = "renamed", st.orig, st.additions, st.deletions, false
		}
	}
	return slices.DeleteFunc(files, func(f ChangedFile) bool { return f.Status == "deleted" && paired[f.Path] })
}

// stat totals the task subset; nil when it is empty or unknown.
func (l taskListing) stat() *DiffStat {
	if l.repo == nil || len(l.task) == 0 {
		return nil
	}
	d := &DiffStat{Files: len(l.task)}
	for _, f := range l.task {
		d.Additions += f.Additions
		d.Deletions += f.Deletions
	}
	return d
}

// unsaved counts the task files whose change is not all committed, which
// Settle's guard stops on (settleSuggestionLocked).
func (l taskListing) unsaved() int {
	n := 0
	for _, f := range l.task {
		if f.Committed != "committed" {
			n++
		}
	}
	return n
}

// gitChanges lists the workspace, task or turn scope, with the counts of
// all three, and refreshes the Task's cached total on the way.
func (m *Manager) gitChanges(ctx context.Context, id, scope string) (Changes, error) {
	s, err := m.lookup(id)
	if err != nil {
		return Changes{}, err
	}
	// Only the task scope lists session-tracked files: it reads them now; the
	// others take the last read, for the Task's total.
	var tracked []string
	if scope == ScopeTask {
		tracked = m.sessionPaths(ctx, s)
	}
	m.mu.Lock()
	workdir, edits, start, known, since := s.workdir, maps.Clone(s.files.edits), s.turn.start, s.files.editsKnown, s.changesSince()
	if scope != ScopeTask {
		tracked = slices.Clone(s.files.nativePaths)
	}
	var worktree, branch string
	if s.folder.place != nil {
		worktree, branch = s.folder.place.Worktree, s.folder.place.Branch
	}
	stage := s.stage
	created := maps.Clone(s.files.created)
	m.mu.Unlock()
	l, err := listTaskChanges(ctx, workdir, edits, tracked, start, since)
	out := l.all
	if err != nil {
		return out, err
	}
	if l.repo == nil && worktree != "" {
		if _, err := os.Stat(worktree); errors.Is(err, fs.ErrNotExist) {
			out.Reason = removedWorktreeReason(branch, stage)
		}
	}
	if scope != ScopeWorkspace {
		out.Scope, out.Label = scope, taskLabel
		if scope == ScopeTurn {
			out.Label = turnLabel
		}
	}
	if l.repo == nil {
		return out, nil
	}
	m.mu.Lock()
	m.setDiffLocked(s, l.stat(), l.unsaved())
	m.mu.Unlock()
	out.Counts = &ScopeCounts{Task: len(l.task), Turn: len(l.turn), Workspace: len(l.all.Files)}
	if scope != ScopeWorkspace {
		out.Files, out.Others = l.task, l.others
		if scope == ScopeTurn {
			out.Files, out.Others = l.turn, nil
		}
		if !known {
			out.Reason = joinReasons(out.Reason, partialEdits)
		}
		// As RevertChange decides: a file is reverted from the session base
		// when committed since, else from HEAD, which lacks a file of these
		// statuses; without either, only one the Thread created reverts.
		// And one behind a link that is newer than the edit can be another file.
		names := newRepoPaths(l.repo.top, workdir)
		mine, edited := names.created(created), names.edited(edits)
		for i, f := range out.Files {
			switch f.Status {
			case "untracked", "added", "renamed", "copied":
				out.Files[i].NoRevert = f.Committed == "" && !mine[f.Path]
			}
			if sure, ok := edited[f.Path]; ok && !sure {
				out.Files[i].NoRevert = true
			}
		}
		var committed []string
		for _, f := range out.Files {
			if f.Committed != "" {
				committed = append(committed, f.Path)
			}
		}
		out.Commits = l.repo.commitsSince(ctx, l.base, committed)
		l.repo.markWhitespace(ctx, l.base, out.Files)
	}
	out.Prefix = l.prefix
	digestFiles(l.repo.top, out.Files)
	return out, nil
}

// removedWorktreeReason says that a Thread's own worktree was removed, as
// settling does, and names its branch, in place of git's error about the
// missing folder. An active Thread's next open restores the worktree; the
// message names the control that makes the Thread active again.
func removedWorktreeReason(branch, stage string) string {
	reason := "This thread's worktree was removed."
	if branch != "" {
		reason += " It worked on branch " + branch + "."
	}
	switch stage {
	case StageActive:
		return reason + " Send a message to restore the worktree."
	case StageArchived:
		return reason + " Unarchive the thread and send a message to restore the worktree."
	}
	return reason + " Reopen the thread and send a message to restore the worktree."
}

// taskFileDiff is one file of the task or turn scope: compared with HEAD,
// or with the session base when the Thread's commits changed it.
func (m *Manager) taskFileDiff(ctx context.Context, id, scope, path string) (agentapi.FileDiff, error) {
	s, err := m.lookup(id)
	if err != nil {
		return agentapi.FileDiff{}, err
	}
	m.mu.Lock()
	workdir, edits, start, since := s.workdir, maps.Clone(s.files.edits), s.turn.start, s.changesSince()
	if scope == ScopeTask {
		if edits == nil { // maps.Clone of a Thread with no edit-tool edits
			edits = map[string]time.Time{}
		}
		for _, p := range s.files.nativePaths {
			if _, ok := edits[p]; !ok {
				edits[p] = time.Time{}
			}
		}
	}
	m.mu.Unlock()
	repo, reason, err := openRepo(ctx, workdir)
	if err != nil {
		return agentapi.FileDiff{}, err
	}
	if repo == nil {
		return agentapi.FileDiff{}, newError(http.StatusConflict, "%s", reason)
	}
	names := newRepoPaths(repo.top, workdir)
	for p, at := range edits {
		if (scope == ScopeTask || !at.Before(start)) && slices.Contains(names.written(p), path) {
			if base := repo.committedBase(ctx, since, path); base != "" {
				return repo.baseFileDiff(ctx, base, path)
			}
			return workspaceFileDiff(ctx, workdir, path)
		}
	}
	return agentapi.FileDiff{}, newError(http.StatusBadRequest, "path is not among the files this thread edited")
}

// markWhitespace marks the files that differ in white space alone from what
// they are compared with: base for a committed one, else HEAD. Such a file has
// as many lines added as removed, so git is asked about those files only.
func (r *gitRepo) markWhitespace(ctx context.Context, base string, files []ChangedFile) {
	for _, rev := range []string{"HEAD", base} {
		at := map[string]int{}
		for i, f := range files {
			if f.Additions > 0 && f.Additions == f.Deletions && f.OldPath == "" && (f.Committed != "") == (rev != "HEAD") {
				at[f.Path] = i
			}
		}
		if len(at) == 0 {
			continue
		}
		args := append([]string{literalPathspecs, "diff", noExtDiff, noTextconv, noColor, "--no-renames", "--ignore-all-space", "--numstat", "-z", rev, "--"}, slices.Sorted(maps.Keys(at))...)
		out, code, _, err := runGit(ctx, r.git, r.top, maxStatusBytes+1, args...)
		if err != nil || code != 0 || len(out) > maxStatusBytes {
			continue // of a cut answer no file is known to be missing
		}
		// git leaves such a file out, or counts 0 for it.
		for _, rec := range strings.Split(string(out), "\x00") {
			if parts := strings.SplitN(rec, "\t", 3); len(parts) == 3 && (parts[0] != "0" || parts[1] != "0") {
				delete(at, parts[2])
			}
		}
		for _, i := range at {
			files[i].OnlyWhitespace = true
		}
	}
}

const maxChangeCommits = 20

// commitsSince lists the commits after base on HEAD's history that touched
// paths, newest first, with how many of paths each touched.
func (r *gitRepo) commitsSince(ctx context.Context, base string, paths []string) []ChangeCommit {
	if base == "" || len(paths) == 0 {
		return nil
	}
	args := append([]string{literalPathspecs, "log", "--no-color", "-n", strconv.Itoa(maxChangeCommits), "--format=%x1e%h%x1f%s", "--name-only", base + "..HEAD", "--"}, paths...)
	out, code, _, err := runGit(ctx, r.git, r.top, maxStatusBytes, args...)
	if err != nil || code != 0 {
		return nil
	}
	var commits []ChangeCommit
	for _, rec := range strings.Split(string(out), "\x1e")[1:] {
		head, names, _ := strings.Cut(rec, "\n")
		hash, subject, _ := strings.Cut(head, "\x1f")
		c := ChangeCommit{Hash: hash, Subject: clipRunes(displaytext.Sanitize(subject), maxNameRunes)}
		for _, name := range strings.Split(names, "\n") {
			if name != "" {
				c.Files++
			}
		}
		commits = append(commits, c)
	}
	return commits
}

// committedBase is the session base when the Thread's commits changed path
// since it, else "".
func (r *gitRepo) committedBase(ctx context.Context, since time.Time, path string) string {
	base := r.sessionBase(ctx, since)
	if base == "" || len(r.committedSince(ctx, base, []string{path})) == 0 {
		return ""
	}
	return base
}

// baseFileDiff is path's working copy compared with base.
func (r *gitRepo) baseFileDiff(ctx context.Context, base, path string) (agentapi.FileDiff, error) {
	patch, code, stderr, err := runGit(ctx, r.git, r.top, maxDiffBytes+1, literalPathspecs, "diff", noExtDiff, noTextconv, noColor, "--no-renames", base, "--", path)
	if err != nil {
		return agentapi.FileDiff{}, err
	}
	if code != 0 {
		return agentapi.FileDiff{}, newError(http.StatusBadGateway, "git diff failed: %s", gitMessage(stderr))
	}
	diff := agentapi.FileDiff{Path: path, Status: "modified", Patch: clampText(string(patch), maxDiffBytes)}
	switch {
	case strings.Contains(diff.Patch, "\nnew file mode "):
		diff.Status = "added"
	case strings.Contains(diff.Patch, "\ndeleted file mode "):
		diff.Status = "deleted"
	}
	diff.Truncated = len(patch) > maxDiffBytes
	diff.Additions, diff.Deletions = countPatch(diff.Patch)
	diff.Binary = binaryPatch(diff.Patch)
	return diff, nil
}

// digestFiles sets each file's Digest (fileDigest), read without following a
// final symlink. A file that is gone gets "gone". It also marks the files whose
// revert can be undone.
func digestFiles(top string, files []ChangedFile) {
	root, err := os.OpenRoot(top)
	if err != nil {
		return
	}
	defer func() { _ = root.Close() }()
	left := int64(maxDigestBytes)
	for i := range files {
		files[i].Digest = fileDigest(root, files[i].Path, &left)
		files[i].Undoable = !files[i].NoRevert && undoable(root, files[i].Path)
	}
}

func joinReasons(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
}

// editedPaths lists the files one edit tool call (edit, create, write or
// apply_patch, in any case) touched; none for a call that only reads or
// failed. The paths come from the input's headers or path field alone, so an
// input clipped at its size limit, or framed loosely, still names the files
// before the cut; the paths are only matched against git's listing. This is
// the one reading of which files a call changed: Changes, the Task's total,
// the finish card and the outcome line use it. The outcome line's file count
// also takes the latest owner turn's native changes (outcomeOf).
func editedPaths(tool *agentapi.ToolCall) []string {
	if tool == nil || tool.Status == agentapi.ToolFailed {
		return nil
	}
	switch strings.ToLower(tool.Name) {
	case "apply_patch":
		return patchHeaderPaths(tool.Input)
	case "edit", "create", "write":
		if p := inputPath(tool.Input); p != "" {
			return []string{p}
		}
	}
	return nil
}

// createdPaths lists the files one completed call created: the path of a
// create call and a patch's Add File headers. Both tools refuse a path that
// exists (checked against Copilot CLI 1.0.116), so the file was not there
// before the call. A write call may replace a file, so it proves nothing.
func createdPaths(tool *agentapi.ToolCall) []string {
	if tool == nil || tool.Status != agentapi.ToolCompleted {
		return nil
	}
	switch strings.ToLower(tool.Name) {
	case "apply_patch":
		return patchPaths(tool.Input, "*** Add File: ")
	case "create":
		if p := inputPath(tool.Input); p != "" {
			return []string{p}
		}
	}
	return nil
}

// inputPathRE finds a path field in JSON clipped before it closes.
var inputPathRE = regexp.MustCompile(`"(?:path|file_path|filePath)"\s*:\s*("(?:[^"\\]|\\.)*")`)

// inputPath is the file an edit tool's JSON input names in its path,
// file_path or filePath field; "" when none, or when they disagree.
func inputPath(input string) string {
	var obj map[string]json.RawMessage
	if json.Unmarshal([]byte(input), &obj) != nil {
		// Clipped: the first path field before the cut.
		var p string
		if m := inputPathRE.FindStringSubmatch(input); m == nil || json.Unmarshal([]byte(m[1]), &p) != nil || !validResolvePath(p) {
			return ""
		}
		return p
	}
	path := ""
	for _, key := range []string{"path", "file_path", "filePath"} {
		if raw, ok := obj[key]; ok {
			var value string
			if json.Unmarshal(raw, &value) != nil || !validResolvePath(value) || (path != "" && path != value) {
				return ""
			}
			path = value
		}
	}
	return path
}

// patchHeaderPaths lists the files a patch's Add, Update, Delete and Move to
// headers name, in order. The input may be the patch itself, the patch as a
// JSON string, or a JSON object holding it as a string field. JSON clipped at
// the size limit has its escaped line breaks split and its cut last line
// dropped.
func patchHeaderPaths(input string) []string {
	return patchPaths(input, "*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: ")
}

// patchPaths lists the files the patch's headers with these prefixes name.
func patchPaths(input string, prefixes ...string) []string {
	patch := strings.TrimSpace(input)
	switch {
	case strings.HasPrefix(patch, `"`):
		var value string
		if json.Unmarshal([]byte(patch), &value) == nil {
			patch = value
		} else {
			patch = clippedLines(patch)
		}
	case strings.HasPrefix(patch, "{"):
		var obj map[string]json.RawMessage
		if json.Unmarshal([]byte(patch), &obj) != nil {
			patch = clippedLines(patch)
			break
		}
		for _, raw := range obj {
			var value string
			if json.Unmarshal(raw, &value) == nil && strings.Contains(value, "*** ") {
				patch = value
				break
			}
		}
	}
	var paths []string
	seen := map[string]bool{}
	for _, line := range strings.Split(patch, "\n") {
		line = strings.TrimSpace(line)
		for _, prefix := range prefixes {
			p, ok := strings.CutPrefix(line, prefix)
			if p = strings.TrimSpace(p); ok && validResolvePath(p) && !seen[p] && len(paths) < maxChangedFiles {
				seen[p] = true
				paths = append(paths, p)
			}
		}
	}
	return paths
}

// clippedLines splits clipped JSON text at its escaped line breaks and drops
// the last line, which the clip may have cut.
func clippedLines(text string) string {
	text = strings.ReplaceAll(text, `\n`, "\n")
	return text[:strings.LastIndexByte(text, '\n')+1]
}
