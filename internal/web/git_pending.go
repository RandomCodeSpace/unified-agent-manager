package web

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Unsaved git work (docs/guide/threads.md): for each repository holding a Task's
// directory, one cached read of how many tracked files have changes not
// committed (untracked files left out) and how many commits are on no
// remote. Tasks in one repository share it: it is the folder's indicator;
// Settle, Archive and the quiet-Task sweep check a Thread's own work
// instead (putAwayWork). It is read again with the
// Projects' branches: when a turn ends, after Commit, Pull and Init, when a
// page loads past the branch TTL, and after Push.

// GitPending is a repository's unsaved work.
type GitPending = feature.GitPending

// maxPendingStatus bounds the status output a count reads; past it the
// count is of the files read.
const maxPendingStatus = 4 << 20

// pendingDirsLocked returns the directories whose unsaved work is read with
// the Projects ids: each Project's directory and the directory of each of
// its Tasks. The caller holds mu.
func (m *Manager) pendingDirsLocked(ids []string) []string {
	projects := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		projects[id] = struct{}{}
	}
	seen := map[string]bool{}
	var dirs []string
	add := func(dir string) {
		if dir != "" && !seen[dir] {
			seen[dir] = true
			dirs = append(dirs, dir)
		}
	}
	for id := range projects {
		if p := m.projects[id]; p != nil && !p.Scratch { // No Project's root is in no repository
			add(p.Dir)
		}
	}
	for _, s := range m.sessions {
		if _, ok := projects[s.projectID]; ok && !s.removed {
			add(s.workdir)
		}
	}
	return dirs
}

// kickGitPendingLocked reads the unsaved work of the repositories holding
// dirs in the background. The caller holds mu.
func (m *Manager) kickGitPendingLocked(dirs []string) {
	if m.closed || len(dirs) == 0 {
		return
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("pending work refresh", &m.mu)
		defer m.wg.Done()
		m.refreshGitPending(m.ctx, dirs...)
	}()
}

// refreshGitPending reads the unsaved work of the repositories holding dirs,
// each repository once, and publishes the Tasks whose count changed. Git
// runs outside mu.
func (m *Manager) refreshGitPending(ctx context.Context, dirs ...string) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return
	}
	m.pendingMu.Lock()
	defer m.pendingMu.Unlock()
	tops := make(map[string]string, len(dirs))
	var (
		wg sync.WaitGroup
		mu sync.Mutex
	)
	for _, dir := range dirs {
		wg.Go(func() {
			top := repoTop(ctx, git, dir)
			mu.Lock()
			tops[dir] = top
			mu.Unlock()
		})
	}
	wg.Wait()
	var unique []string
	for _, top := range tops {
		if top != "" && !slices.Contains(unique, top) {
			unique = append(unique, top)
		}
	}
	reads := make(map[string]*GitPending, len(unique))
	for _, top := range unique {
		wg.Go(func() {
			p := readGitPending(ctx, git, top)
			mu.Lock()
			reads[top] = p
			mu.Unlock()
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return // the caller is gone; this says nothing about the work
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pendingTop == nil {
		m.pendingTop, m.gitPending = map[string]string{}, map[string]*GitPending{}
	}
	changed := map[string]bool{}
	for dir, top := range tops {
		if m.pendingTop[dir] != top {
			changed[dir] = true
		}
	}
	for top, p := range reads {
		if p == nil {
			continue // git failed; the last read stands
		}
		if old := m.gitPending[top]; old == nil || *old != *p {
			changed[top] = true
		}
	}
	if len(changed) == 0 {
		return
	}
	var touched []*webSession
	var befores []SessionSummary
	for _, s := range m.sessions {
		if !s.removed && (changed[s.workdir] || changed[m.pendingTop[s.workdir]] || changed[tops[s.workdir]]) {
			touched = append(touched, s)
			befores = append(befores, m.summaryLocked(s))
		}
	}
	for dir, top := range tops {
		m.pendingTop[dir] = top
	}
	for top, p := range reads {
		if p != nil && changed[top] {
			m.gitPending[top] = p
		}
	}
	for i, s := range touched {
		m.changedLocked(s, befores[i])
	}
}

// repoTop is the real path of the git work tree holding dir, "" when there
// is none or git cannot tell.
func repoTop(ctx context.Context, git, dir string) string {
	out, code, _, err := runGit(ctx, git, dir, 4096, "rev-parse", "--show-toplevel")
	if err != nil || code != 0 {
		return ""
	}
	if top := strings.TrimSpace(string(out)); top != "" {
		return realPath(top)
	}
	return ""
}

// readGitPending counts top's unsaved work, nil when git fails.
func readGitPending(ctx context.Context, git, top string) *GitPending {
	status, code, _, err := runGit(ctx, git, top, maxPendingStatus, "status", "--porcelain=v2", "-z", "--untracked-files=no")
	if err != nil || code != 0 {
		return nil
	}
	p := &GitPending{Uncommitted: trackedChanges(status)}
	remotes, code, _, err := runGit(ctx, git, top, 64<<10, "remote")
	if err != nil || code != 0 {
		return nil
	}
	if len(strings.Fields(string(remotes))) == 0 {
		return p
	}
	// Before the first commit there is no HEAD and nothing to push.
	count, code, _, err := runGit(ctx, git, top, 4096, "rev-list", "--count", "HEAD", "--not", "--remotes")
	if err != nil {
		return nil
	}
	if code == 0 {
		p.Unpushed, _ = strconv.Atoi(strings.TrimSpace(string(count)))
	}
	return p
}

// trackedChanges counts the changed tracked files in git status
// --porcelain=v2 -z output: ordinary, renamed or copied, and unmerged entries.
// A rename's or copy's source path is its own NUL-ended field.
func trackedChanges(status []byte) (n int) {
	fields := strings.Split(string(status), "\x00")
	for i := 0; i < len(fields); i++ {
		switch kind, _, _ := strings.Cut(fields[i], " "); kind {
		case "2":
			i++ // the source path
			n++
		case "1", "u":
			n++
		}
	}
	return n
}

// maxUnsavedPaths is how many changed files a refusal over unsaved work
// names.
const maxUnsavedPaths = 3

// codeUnsavedWork classifies a refusal to settle or archive a Task that has
// unsaved work (putAwayWork).
const codeUnsavedWork = "unsaved_work"

// checkUnsaved refuses putting away the Task id while its own worktree is
// not on its branch (strayed) or it has unsaved work (putAwayWork), read
// now: the latter refusal carries the counts and the first changed files.
// The folder's cached count is read again too.
func (m *Manager) checkUnsaved(ctx context.Context, id string) (err error) {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			m.logThread(id, "thread stage not changed", "reason", feature.Reason(err))
		}
	}()
	m.mu.Lock()
	m.kickGitPendingLocked([]string{s.workdir})
	m.mu.Unlock()
	if err := m.strayed(ctx, s); err != nil {
		return err
	}
	p, files, own := m.putAwayWork(ctx, s)
	if p == nil {
		return nil
	}
	var paths []string
	for _, f := range files {
		if len(paths) < maxUnsavedPaths && (!own || !f.untracked) {
			paths = append(paths, clipRunes(displaytext.Sanitize(f.path), maxNameRunes))
		}
	}
	var parts []string
	if p.Uncommitted > 0 {
		parts = append(parts, fmt.Sprintf("%d not committed", p.Uncommitted))
	}
	if p.Unpushed > 0 {
		parts = append(parts, fmt.Sprintf("%d not pushed", p.Unpushed))
	}
	message := "This thread's own changes (" + strings.Join(parts, ", ") + ") are not saved anywhere else."
	if own {
		message = "This thread's worktree has unsaved git work (" + strings.Join(parts, ", ") + ") that is not saved anywhere else."
	}
	return &Error{Status: http.StatusConflict, Code: codeUnsavedWork, Pending: p, Refs: paths, Uncommitted: uncommittedList(files), Message: message}
}

// strayed is offBranch for s's own worktree: nil for a Thread without one.
func (m *Manager) strayed(ctx context.Context, s *webSession) error {
	m.mu.Lock()
	var path, branch string
	if s.folder.place != nil {
		path, branch = s.folder.place.Worktree, s.folder.place.Branch
	}
	m.mu.Unlock()
	return offBranch(ctx, path, branch)
}

// putAwayWork is the unsaved git work that keeps s from being settled or
// archived without force, read now, with its files that are in no commit; nil
// when there is none or git cannot tell. own reports that s runs in its own
// worktree: all the work there is its own, so the whole worktree counts,
// changed tracked files and commits on no remote. In a folder Threads share
// only s's own files count (uncommittedFiles). Commits there are no one
// Thread's and do not count.
func (m *Manager) putAwayWork(ctx context.Context, s *webSession) (p *GitPending, files []statusEntry, own bool) {
	m.mu.Lock()
	dir := s.workdir
	own = s.folder.place != nil && s.folder.place.Worktree != ""
	m.mu.Unlock()
	if own {
		git, err := execpath.Resolve("git")
		if err != nil {
			return nil, nil, own
		}
		top := repoTop(ctx, git, dir)
		if top == "" {
			return nil, nil, own
		}
		if p = readGitPending(ctx, git, top); p == nil || *p == (GitPending{}) {
			return nil, nil, own
		}
	}
	files, err := m.uncommittedFiles(ctx, s)
	if !own {
		if err != nil || len(files) == 0 {
			return nil, nil, own
		}
		p = &GitPending{Uncommitted: len(files)}
	}
	return p, files, own
}

// uncommittedFiles are the files of s that are in no commit, read now, new
// ones that git does not track included. In its own worktree that is every
// one; in a folder Threads share those its native session diff lists, where
// the provider keeps one, and those its edit tools touched.
func (m *Manager) uncommittedFiles(ctx context.Context, s *webSession) ([]statusEntry, error) {
	m.mu.Lock()
	dir, own := s.workdir, s.folder.place != nil && s.folder.place.Worktree != ""
	m.mu.Unlock()
	var mine []string
	if !own {
		if mine = m.threadPaths(ctx, s); len(mine) == 0 {
			return nil, nil
		}
	}
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return nil, err
	}
	entries, _, err := repo.status(ctx)
	if err != nil || own {
		return entries, err
	}
	names := newRepoPaths(repo.top, dir)
	set := make(map[string]bool, len(mine))
	for _, path := range mine {
		for _, rel := range names.written(path) {
			set[rel] = true
		}
	}
	return slices.DeleteFunc(entries, func(e statusEntry) bool { return !set[e.path] && (e.orig == "" || !set[e.orig]) }), nil
}

// maxUncommittedFiles is how many files that are in no commit an answer names.
const maxUncommittedFiles = 200

func uncommittedList(files []statusEntry) *feature.Uncommitted {
	out := &feature.Uncommitted{Total: len(files), Files: []feature.UncommittedFile{}}
	for _, f := range files[:min(len(files), maxUncommittedFiles)] {
		out.Files = append(out.Files, feature.UncommittedFile{Path: f.path, OldPath: f.orig, Status: f.status})
	}
	return out
}

// Uncommitted names the files of the Thread id that are in no commit, as Ship
// has the agent commit them and Settle leaves them behind.
func (m *Manager) Uncommitted(ctx context.Context, id string) (*feature.Uncommitted, error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	files, err := m.uncommittedFiles(ctx, s)
	if err != nil {
		return nil, err
	}
	return uncommittedList(files), nil
}

func (s *Server) handleUncommitted(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Uncommitted(r.Context(), r.PathValue("id")))
}

// threadPaths lists the files s changed, as given: those its edit tools
// touched and those its native session diff lists (sessionPaths).
func (m *Manager) threadPaths(ctx context.Context, s *webSession) []string {
	m.mu.Lock()
	paths := slices.Collect(maps.Keys(s.files.edits))
	m.mu.Unlock()
	return append(paths, m.sessionPaths(ctx, s)...)
}

// kickSessionPathsLocked reads s's native session diff once in the
// background as a turn ends, so its session-tracked files (shell writes
// included) are saved before the conversation closes or uam restarts. A
// failed read is logged, as a warning unless the conversation was still busy;
// the last read stands.
func (m *Manager) kickSessionPathsLocked(s *webSession) {
	if !s.files.native || s.conv == nil || m.closed || s.removed {
		return
	}
	conv, gen, revision := s.conv, s.gen, s.files.nativeRevision
	m.wg.Add(1)
	go func() {
		defer log.Recover("session paths", &m.mu)
		defer m.wg.Done()
		release, err := m.readSlot(m.ctx)
		if err != nil {
			return
		}
		defer release()
		if _, err := m.readNativeDiff(m.ctx, s, conv, gen, revision); errors.Is(err, agentapi.ErrBusy) {
			log.Debug("read session-tracked files at turn end failed", "thread", s.id, "error", err)
		} else if err != nil {
			log.Warn("read session-tracked files at turn end failed", "thread", s.id, "error", err)
		}
	}()
}

// sessionPaths lists the files s's native session diff lists, for a native
// Task: read now while the conversation is open, else as last read. A
// closed conversation is not resumed for it.
func (m *Manager) sessionPaths(ctx context.Context, s *webSession) []string {
	m.mu.Lock()
	native, conv, gen, revision := s.files.native, s.conv, s.gen, s.files.nativeRevision
	m.mu.Unlock()
	if native && conv != nil {
		if files, err := m.readNativeDiff(ctx, s, conv, gen, revision); err == nil {
			var paths []string
			for _, f := range files {
				paths = append(paths, f.Path)
				if f.OldPath != "" {
					paths = append(paths, f.OldPath)
				}
			}
			return paths
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(s.files.nativePaths)
}
