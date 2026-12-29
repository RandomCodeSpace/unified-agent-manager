package web

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	codeBranchBusy  = "branch_busy"
	codeBranchDirty = "branch_dirty"
)

// checkSwitch refuses switching the branch of repo's working tree, which
// every Thread in the folder shares, while one of them has not finished
// (busyThreads), and, for an existing branch, while tracked files there are
// not committed; a new branch takes those changes along.
func (m *Manager) checkSwitch(ctx context.Context, repo *gitRepo, existing bool) error {
	if ids, names := m.busyThreads(repo.top); len(ids) > 0 {
		who := "“" + names[0] + "”"
		if len(names) > 1 {
			who += fmt.Sprintf(" and %d other %s", len(names)-1, feature.Plural(len(names)-1, "thread", "threads"))
		}
		return &Error{Status: http.StatusConflict, Code: codeBranchBusy, Refs: ids, Message: who + " is working in this folder. Wait for it to finish."}
	}
	if !existing {
		return nil
	}
	n, err := folderUncommitted(ctx, repo)
	if err != nil {
		return err
	}
	if n > 0 {
		return &Error{Status: http.StatusConflict, Code: codeBranchDirty, Refs: []string{strconv.Itoa(n)}, Message: fmt.Sprintf("%d %s not committed", n, feature.Plural(n, "file", "files"))}
	}
	return nil
}

// folderUncommitted counts the tracked files changed in repo's working tree or
// index (trackedChanges); untracked files do not count.
func folderUncommitted(ctx context.Context, repo *gitRepo) (int, error) {
	out, code, stderr, err := runGit(ctx, repo.git, repo.top, maxPendingStatus, "status", "--porcelain=v2", "-z", "--untracked-files=no")
	if err != nil {
		return 0, err
	}
	if code != 0 {
		return 0, newError(http.StatusBadGateway, "git status failed: %s", gitMessage(stderr))
	}
	n, _ := trackedChanges(out, 0)
	return n, nil
}

// switchBranch lets git check for files it would overwrite as it switches.
// Its default is to replace ignored files, even on the way back after a
// Thread failed to open.
func switchBranch(ctx context.Context, dir string, args ...string) error {
	_, err := runGitWrite(ctx, dir, nil, append([]string{"switch", "--no-overwrite-ignore"}, args...)...)
	return err
}

// switchFolder checks out the existing branch name in repo's working tree
// (checkSwitch): a local branch, or with remote a remote-tracking one,
// which a new local branch of the same name then tracks. It returns the
// checked-out local branch name and the function that switches back and
// deletes the branch it made.
func (m *Manager) switchFolder(ctx context.Context, repo *gitRepo, name string, remote bool) (string, func() error, error) {
	none := func() error { return nil }
	shown := clipRunes(displaytext.Sanitize(name), maxDetailRunes)
	local, create := name, false
	if remote {
		if !refExists(ctx, repo, "refs/remotes/"+name) {
			return "", none, newError(http.StatusBadRequest, "%q is not a remote branch of this repository", shown)
		}
		if local = remoteBranchName(ctx, repo, name); !validBase(local) {
			return "", none, newError(http.StatusBadRequest, "%q is not a remote branch of this repository", shown)
		}
		if refExists(ctx, repo, "refs/heads/"+local) {
			upstream, code, _, err := runGit(ctx, repo.git, repo.top, 4096, "for-each-ref", "--format=%(upstream)", "refs/heads/"+local)
			if err != nil || code != 0 || strings.TrimSpace(string(upstream)) != "refs/remotes/"+name {
				return "", none, newError(http.StatusConflict, "a local branch %s already exists; choose it under Local", clipRunes(displaytext.Sanitize(local), maxDetailRunes))
			}
		} else {
			create = true
		}
	} else if !refExists(ctx, repo, "refs/heads/"+name) {
		return "", none, newError(http.StatusBadRequest, "%q is not a branch of this repository", shown)
	}
	previous, _ := readBranch(ctx, repo.top)
	if previous == local {
		return local, none, nil
	}
	if err := m.checkSwitch(ctx, repo, true); err != nil {
		return "", none, err
	}
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", none, err
	}
	defer end()
	args := []string{"--no-guess", local}
	if create {
		args = []string{"--track", "-c", local, name}
	}
	if err := switchBranch(ctx, repo.top, args...); err != nil {
		return "", none, gitFailed("Could not switch the branch", err)
	}
	log.Info("web project folder switched branch", "branch", local, "created", create)
	undo := func() error {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), gitWriteTimeout)
		defer cancel()
		if previous != "" {
			if err := switchBranch(ctx, repo.top, previous); err != nil {
				log.Warn("web project folder left on the switched branch", "branch", local, "error", err)
				return gitFailed("Could not switch the project folder back to "+previous, err)
			}
		}
		if create {
			_, _ = runGitWrite(ctx, repo.top, nil, "branch", "-D", local)
		}
		return nil
	}
	return local, undo, nil
}

// remoteBranchName is the remote-tracking branch name ("origin/feat/x")
// without its remote ("feat/x"), the longest remote name that fits; "" when
// none does.
func remoteBranchName(ctx context.Context, repo *gitRepo, name string) string {
	return withoutRemote(name, remoteNames(ctx, repo))
}

// remoteNames are the remotes of repo.
func remoteNames(ctx context.Context, repo *gitRepo) []string {
	out, code, _, err := runGit(ctx, repo.git, repo.top, 64<<10, "remote")
	if err != nil || code != 0 {
		return nil
	}
	return strings.Fields(string(out))
}

// withoutRemote is remoteBranchName among remotes.
func withoutRemote(name string, remotes []string) string {
	best := ""
	for _, r := range remotes {
		if strings.HasPrefix(name, r+"/") && len(r) > len(best) {
			best = r
		}
	}
	if best == "" {
		return ""
	}
	return name[len(best)+1:]
}

// busyThreads returns the IDs and names of the Threads in the repository
// or folder top that hold its branch (holdsFolderLocked), by name.
func (m *Manager) busyThreads(top string) (ids, names []string) {
	busy := m.tasksIn(top, func(s *webSession) bool { return s.holdsFolderLocked() })
	m.mu.Lock()
	slices.SortFunc(busy, func(a, b *webSession) int { return strings.Compare(a.name+a.title, b.name+b.title) })
	for _, s := range busy {
		ids = append(ids, s.id)
		names = append(names, clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title, "A thread")), maxNameRunes))
	}
	m.mu.Unlock()
	return ids, names
}

// holdsFolderLocked reports whether s keeps the folder it shares with other
// Threads from switching branch: it is active, not in a worktree of its
// own, and has not finished: working, starting, compacting, waiting for an
// answer or a permission, prompts queued, subagents or background tasks
// running.
func (s *webSession) holdsFolderLocked() bool {
	return s.stage == StageActive && (s.folder.place == nil || s.folder.place.Worktree == "") &&
		(s.settleableLocked() != nil || s.compaction.running && s.conv != nil)
}

// SwitchBranch switches the branch of the folder the started Thread id runs
// in, which every Thread there shares: to a new branch named from the key
// words of the Thread's name or title (mode branch), or to an existing branch
// (mode switch). The rules of checkSwitch hold, the Thread itself included.
func (m *Manager) SwitchBranch(ctx context.Context, id string, req PlaceRequest) (SessionSummary, error) {
	if req.Mode != placeBranch && req.Mode != placeSwitch {
		return SessionSummary{}, newError(http.StatusBadRequest, "mode must be branch or switch")
	}
	if err := checkPlace(&req); err != nil {
		return SessionSummary{}, err
	}
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	err = s.readOnlyLocked()
	own := s.folder.place != nil && s.folder.place.Worktree != ""
	project := Project{ID: s.projectID, Dir: s.workdir}
	hint := firstNonEmpty(s.name, s.title)
	m.mu.Unlock()
	switch {
	case err != nil:
		return SessionSummary{}, err
	case own:
		return SessionSummary{}, newError(http.StatusConflict, "a thread in its own worktree keeps its branch")
	}
	repo, reason, err := openRepo(ctx, project.Dir)
	switch {
	case err != nil:
		return SessionSummary{}, err
	case repo == nil:
		return SessionSummary{}, newError(http.StatusConflict, "%s", reason)
	case !repo.hasHead:
		return SessionSummary{}, newError(http.StatusConflict, "the repository has no commits yet; a new branch needs one")
	}
	var place *store.WebPlace
	var newBranch string
	if req.Mode == placeSwitch {
		if newBranch, _, err = m.switchFolder(ctx, repo, req.Branch, req.Remote); err != nil {
			return SessionSummary{}, err
		}
	} else {
		branch, err := freeBranch(ctx, repo, m.branchPrefix(project.ID), givenName(hint))
		if err != nil {
			return SessionSummary{}, err
		}
		if _, place, _, err = m.makeBranch(ctx, project, repo, branch); err != nil {
			return SessionSummary{}, err
		}
		newBranch = place.Branch
	}
	m.mu.Lock()
	before := m.summaryLocked(s)
	oldBranch, oldPlace := s.folder.branch, s.folder.place
	s.folder.branchSeq++
	// A branch uam made for the Thread names it only while the Thread is on it.
	if place != nil || s.folder.place != nil && s.folder.place.Mode == placeBranch {
		s.folder.place = place
	}
	s.folder.branch = newBranch
	if place != nil {
		s.folder.note, s.folder.noteFor = m.placeInstructionsLocked(s), newBranch
	} else if note := branchSwitchNote(oldBranch, newBranch, oldPlace); note != "" {
		s.folder.note, s.folder.noteFor = note, newBranch
	}
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.refreshBranches(ctx, true, project.ID)
	return m.Summary(id)
}

func (s *Server) handleSwitchBranch(w http.ResponseWriter, r *http.Request) {
	var req PlaceRequest
	if !decodeBody(w, r, &req) {
		return
	}
	sum, err := s.m.SwitchBranch(r.Context(), r.PathValue("id"), req)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sum)
}
