package web

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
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
	changed, err := folderUncommitted(ctx, &gitRepo{git: git, top: top})
	if err != nil {
		return nil
	}
	unpushed, ok := readUnpushed(ctx, git, top)
	if !ok {
		return nil
	}
	return &GitPending{Uncommitted: changed, Unpushed: unpushed}
}

// readUnpushed counts the commits of top that are on no remote: none without a
// remote, as there is nowhere to push. It is not ok when git fails.
func readUnpushed(ctx context.Context, git, top string) (n int, ok bool) {
	remotes, code, _, err := runGit(ctx, git, top, 64<<10, "remote")
	if err != nil || code != 0 {
		return 0, false
	}
	if len(strings.Fields(string(remotes))) == 0 {
		return 0, true
	}
	count, code, _, err := runGit(ctx, git, top, 4096, "rev-list", "--count", "HEAD", "--not", "--remotes")
	if err != nil {
		return 0, false
	}
	if code != 0 {
		// Before the first commit there is no HEAD and nothing to push.
		_, head, _, err := runGit(ctx, git, top, 4096, "rev-parse", "--verify", "--quiet", "HEAD")
		return 0, err == nil && head != 0
	}
	n, _ = strconv.Atoi(strings.TrimSpace(string(count)))
	return n, true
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
	for _, f := range files.Files {
		if len(paths) < maxUnsavedPaths && (!own || f.Status != "untracked") {
			paths = append(paths, clipRunes(displaytext.Sanitize(f.Path), maxNameRunes))
		}
	}
	var parts []string
	switch {
	case files.Incomplete && p.Uncommitted > 0:
		parts = append(parts, fmt.Sprintf("at least %d not committed", p.Uncommitted))
	case p.Uncommitted > 0:
		parts = append(parts, fmt.Sprintf("%d not committed", p.Uncommitted))
	}
	unread := files.Incomplete && p.Uncommitted == 0
	if p.Unpushed > 0 {
		parts = append(parts, fmt.Sprintf("%d not pushed", p.Unpushed))
	}
	var message string
	switch {
	case unread:
		message = strings.Join(append([]string{"UAM could not read what is not committed here"}, parts...), "; ") + "."
	case own:
		message = "This thread's worktree has unsaved git work (" + strings.Join(parts, ", ") + ") that is not saved anywhere else."
	default:
		message = "This thread's own changes (" + strings.Join(parts, ", ") + ") are not saved anywhere else."
	}
	return &Error{Status: http.StatusConflict, Code: codeUnsavedWork, Pending: p, Refs: paths, Uncommitted: files, Message: message}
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
// when there is none. When it cannot be read, files says so (Incomplete). own
// reports that s runs in its own worktree: all the work there is its own, so the
// whole worktree counts, changed tracked files and commits on no remote. In a
// folder Threads share only s's own files count (uncommitted). Commits there are
// no one Thread's and do not count.
func (m *Manager) putAwayWork(ctx context.Context, s *webSession) (p *GitPending, files *feature.Uncommitted, own bool) {
	dir, own := m.gitFolder(s)
	if !own {
		if files = m.uncommitted(ctx, s); files.Total == 0 && !files.Incomplete {
			return nil, nil, own
		}
		return &GitPending{Uncommitted: files.Total}, files, own
	}
	git, err := execpath.Resolve("git")
	if err != nil || folderGone(dir) {
		return nil, nil, own
	}
	p, files = &GitPending{}, &feature.Uncommitted{Files: []feature.UncommittedFile{}}
	var commits sync.WaitGroup
	var known bool
	commits.Go(func() { p.Unpushed, known = readUnpushed(ctx, git, dir) })
	err = (&gitRepo{git: git, top: dir}).eachStatus(ctx, func(e statusEntry) {
		addUncommitted(files, e)
		if e.status != "untracked" {
			p.Uncommitted++
		}
	}, "all")
	commits.Wait()
	files.Incomplete = err != nil || !known
	if *p == (GitPending{}) && !files.Incomplete {
		return nil, nil, own
	}
	return p, files, own
}

// gitFolder is the folder to read the git work of s in: the root of its own
// worktree, as recorded, else the folder it shares with other Threads. A folder
// in the worktree can have another name by now.
func (m *Manager) gitFolder(s *webSession) (dir string, own bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.folder.place != nil && s.folder.place.Worktree != "" {
		return s.folder.place.Worktree, true
	}
	return s.workdir, false
}

func folderGone(dir string) bool {
	_, err := os.Stat(dir)
	return errors.Is(err, fs.ErrNotExist)
}

// uncommitted are the files of s that are in no commit, read now, new ones that
// git does not track included. In its own worktree that is every one; in a
// folder Threads share those its native session diff lists, where the provider
// keeps one, and those its edit tools touched.
func (m *Manager) uncommitted(ctx context.Context, s *webSession) *feature.Uncommitted {
	out := &feature.Uncommitted{Files: []feature.UncommittedFile{}}
	dir, own := m.gitFolder(s)
	if _, err := execpath.Resolve("git"); err != nil {
		return out
	}
	if !own && m.knowsEdits(s) && len(m.threadPaths(ctx, s)) == 0 {
		return out
	}
	repo, reason, err := openRepo(ctx, dir)
	if err == nil && reason == noWorkTree || folderGone(dir) {
		return out
	}
	var shared []statusEntry
	if repo != nil {
		err = repo.eachStatus(ctx, func(e statusEntry) {
			if own {
				addUncommitted(out, e)
			} else {
				shared = append(shared, e)
			}
		}, "all")
	}
	if repo == nil || err != nil {
		out.Incomplete = true
		log.Info("the files that are not committed could not be read", "thread", s.id, "reason", reason, "error", err)
	}
	// In a folder without changes it does not matter whose they would be.
	if len(shared) == 0 {
		return out
	}
	// What the provider tracked is saved at the end of each turn.
	if !m.readEdits(ctx, s) && !m.tracksFiles(s) {
		out.Incomplete = true
	}
	mine := map[string]bool{}
	names := newRepoPaths(repo.top, dir)
	for _, path := range m.threadPaths(ctx, s) {
		for _, name := range names.written(path) {
			mine[name] = true
		}
	}
	for _, e := range shared {
		if mine[e.path] || e.orig != "" && mine[e.orig] {
			addUncommitted(out, e)
		}
	}
	return out
}

// maxUncommittedFiles is how many files that are in no commit an answer names.
const maxUncommittedFiles = 200

// addUncommitted counts e, and names it when it is one of the first.
func addUncommitted(out *feature.Uncommitted, e statusEntry) {
	if out.Total++; len(out.Files) < maxUncommittedFiles {
		out.Files = append(out.Files, feature.UncommittedFile{Path: e.path, OldPath: e.orig, Status: e.status})
	}
}

// Uncommitted names the files of the Thread id that are in no commit, as Ship
// has the agent commit them and Settle leaves them behind.
func (m *Manager) Uncommitted(ctx context.Context, id string) (*feature.Uncommitted, error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	return m.uncommitted(ctx, s), nil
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
