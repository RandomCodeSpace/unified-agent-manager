package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Settle, Archive and Delete remove a Thread's worktree and keep its branch;
// git refuses a worktree with changes, which then stays until the owner
// removes it in Settings → Worktrees, or its work is merged and nothing is
// left there to lose. Using the Thread again recreates it from the branch. A
// branch uam made goes too once its work is proven merged (branch_sweep.go);
// using the Thread again starts the branch from where that work is. A deleted
// Thread also loses it when another branch has its commits (deleteMergedBranch).
const (
	// removedLogFile keeps the last worktrees removed on settling.
	removedLogFile      = "web-worktrees-removed.json"
	maxRemovedLog       = 20
	codeWorktreeUnsaved = "worktree_unsaved"
)

// RemovedWorktree is a worktree removed on its own when its Thread settled,
// was archived or deleted. BranchRemoved says its branch was deleted with
// it, its work proven merged.
type RemovedWorktree struct {
	Path          string    `json:"path"`
	Branch        string    `json:"branch"`
	BranchRemoved bool      `json:"branch_removed,omitempty"`
	ProjectID     string    `json:"project_id,omitempty"`
	TaskID        string    `json:"task_id,omitempty"`
	Thread        string    `json:"thread,omitempty"`
	SizeBytes     int64     `json:"size_bytes,omitempty"`
	At            time.Time `json:"at"`
}

// worktreeState is the Manager's worktree bookkeeping: ops serialises
// removing and recreating, sweeping the hourly clean-up (kickFinishedWork),
// settling its settling, and remotes the deletions on origin; logging guards
// the log of removals and its file, and is never taken while holding mu; the
// rest is under mu.
type worktreeState struct {
	ops       sync.Mutex
	sweeping  sync.Mutex
	settling  sync.Mutex
	remotes   sync.Mutex
	logging   sync.Mutex
	sizes     map[string]worktreeSize
	queue     []string
	measuring bool
	removed   []RemovedWorktree
	loaded    bool
	// unreadable is set when the removed log could not be read: the file is
	// kept as it is, not overwritten with only this run's removals.
	unreadable bool
	// keep counts the Threads being made in each worktree (Run again);
	// removal on settling leaves those.
	keep map[string]int
	// held counts the Terminal's commands by the folder they run in, its path
	// without links. It can be below a worktree (HoldFolder).
	held map[string]int
	// ports holds the first port of every range a worktree has
	// (freePortsLocked).
	ports map[int]bool
	// unproven holds the Threads already counted as kept for want of a proof.
	unproven map[string]bool
	// asked is what the host last said about each branch, by repository and
	// name (askHosts).
	asked map[string]hostAnswer
	// askTime replaces hostAskTime (tests).
	askTime time.Duration
	// last is the last list that was read, without its sizes.
	last *Worktrees
}

// removeWorktree removes the worktree at path and keeps its branch. It refuses
// one whose commits would go with it (commitsAtRisk); branch is "" for a
// worktree of no Thread. Without force git refuses one with changed or
// untracked files, and this one with ignored files to keep, those not in
// prepared. The caller holds the worktree (beginWrite), from before its last look
// at the files.
func removeWorktree(ctx context.Context, path, branch string, force bool, prepared map[store.WebPreparedFile]bool) error {
	git, err := lookGit()
	if err != nil {
		return err
	}
	common, code, stderr, err := runGit(ctx, git, path, 4096, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return err
	}
	if code != 0 {
		return newError(http.StatusConflict, "%s is not a git worktree: %s", path, gitMessage(stderr))
	}
	if err := commitsAtRisk(ctx, path, branch); err != nil {
		return err
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	} else if ignored, err := ignoredToKeep(ctx, git, path, prepared); err != nil {
		return err
	} else if n := len(ignored); n > 0 {
		return newError(http.StatusConflict, "%d ignored %s would be lost", n, feature.Plural(n, "file or folder", "files or folders"))
	}
	if _, err := runGitWrite(ctx, strings.TrimSpace(string(common)), nil, append(args, path)...); err != nil {
		return gitFailed("Could not remove the worktree", err)
	}
	return nil
}

// kickWorktreeRemoveLocked removes s's worktree in the background, as its
// Thread settled, was archived or deleted. One with changes, or not on the
// Thread's branch (offBranch), is kept. The branch goes with it when its work
// is proven merged, by the refs on disk or one question to the host
// (askAbout), which the sweep that settles a Thread has asked already. A
// deleted Thread can never use its branch again, so that one also goes when
// its upstream still has the work (removeThreadBranch).
func (m *Manager) kickWorktreeRemoveLocked(s *webSession) {
	if m.closed || s.folder.place == nil || s.folder.place.Worktree == "" {
		return
	}
	put := threadPutAway{place: *s.folder.clonedPlace(), deleted: s.removed}
	if !put.deleted {
		put.place.PortBase = 0 // the Thread has its ports, and can have others by then
	}
	if p := m.projects[s.projectID]; p != nil && !put.place.Existing {
		put.dir = p.Dir
	}
	if s.ship.current != nil {
		put.updated = slices.Clone(s.ship.current.Updated)
	}
	put.log = RemovedWorktree{ProjectID: s.projectID, TaskID: s.id, Thread: clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)}
	asked := s.stage == StageSettled && s.settle.by == settledByMerged
	m.wg.Add(1)
	go func() {
		defer log.Recover("worktree remove", &m.mu)
		defer m.wg.Done()
		defer m.deleteRemoteBranches()
		if put.dir != "" {
			if put.deleted && strings.HasPrefix(put.place.Branch, legacyBranchPrefix) && ownBranch(&put.place) != "" {
				// The last Thread that says so is gone (madeBranch).
				m.recordBranch(repoOf(m.ctx, put.dir), put.place.Branch)
			}
			if !asked {
				m.askAbout(m.ctx, put.dir, put.place.Branch) // before the lock: it can take a while
			}
		}
		if m.removeThreadWorktree(put) || put.dir == "" {
			return
		}
		// Settling removed the worktree earlier; the branch is all that is left.
		m.removeLandedBranch(put.dir, put.place.Branch)
	}()
}

// threadPutAway is what removeThreadWorktree needs of a Thread put away, as it
// was then.
type threadPutAway struct {
	place store.WebPlace
	// dir is its Project's folder, "" when its branch is not uam's to take.
	dir     string
	deleted bool
	// updated are the heads the host replaced for its Ship.
	updated []string
	// log says whose worktree it was, for the log of removals.
	log RemovedWorktree
}

// removeThreadWorktree removes the worktree of a Thread put away, and the
// branch with it when that is proven merged now. It reports whether the folder
// was there.
func (m *Manager) removeThreadWorktree(put threadPutAway) bool {
	path, branch := put.place.Worktree, put.place.Branch
	m.measureOnce(path)
	// Ask before the lock: other worktrees need not wait for the network.
	var upstream string
	if put.deleted && put.dir != "" {
		upstream = remoteUpstreamTip(m.ctx, put.dir, branch)
	}
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	if info, err := lstatInParent(path); err != nil || !info.IsDir() {
		if !errors.Is(err, fs.ErrNotExist) {
			m.logThread(put.log.TaskID, "worktree and branch kept", "reason", "its folder cannot be read")
			return true
		}
		m.mu.Lock()
		m.forgetWorktreeLocked(path, put.place.PortBase) // it may have been removed by hand
		m.mu.Unlock()
		return put.deleted && m.removeThreadBranch(put.dir, path, branch, upstream)
	}
	var repo *gitRepo
	if put.dir != "" {
		repo, _, _ = openRepo(m.ctx, put.dir)
	}
	proof := mergeProof{kept: "UAM did not make it, or its project is gone"}
	if repo != nil && m.madeBranch(repo.common, branch) {
		// Read while the worktree is there: its HEAD's reflog goes with it.
		// What the sweep read before can be old: a commit made since then
		// would go too.
		m.mu.Lock()
		prepared := m.preparedAtLocked(path, &put.place)
		m.mu.Unlock()
		proof = branchProof(m.ctx, path, true, prepared, branch, readDefaultBranch(m.ctx, put.dir), m.hostSaid(repo.common, branch), put.updated...)
	}
	removed, ok := m.takeWorktree(path, branch, &put.place)
	if !ok {
		return true
	}
	removed.ProjectID, removed.TaskID, removed.Thread = put.log.ProjectID, put.log.TaskID, put.log.Thread
	m.logThread(removed.TaskID, "worktree removed", "path", path, "reason", "the thread is put away")
	removed.BranchRemoved = proof.tip != "" && m.takeMergedBranch(repo, branch, proof) ||
		put.deleted && m.removeThreadBranch(put.dir, path, branch, upstream)
	if !removed.BranchRemoved {
		m.logThread(put.log.TaskID, "branch kept", "branch", branch, "reason", cmp.Or(proof.kept, "it is needed, or git refused"))
	}
	m.logRemoved(removed)
	return true
}

// lstatInParent is os.Lstat of path, which cannot name a place outside its
// parent folder.
func lstatInParent(path string) (fs.FileInfo, error) {
	parent, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	defer func() { _ = parent.Close() }()
	return parent.Lstat(filepath.Base(path))
}

// removeThreadBranch deletes branch, which uam made for a Thread now deleted,
// in the repository of the Project in dir, once the Thread's worktree at
// path is gone and no other Thread has it (deleteMergedBranch), and says
// whether it did.
func (m *Manager) removeThreadBranch(dir, path, branch, upstream string) bool {
	m.mu.Lock()
	shared := len(m.worktreeThreadsLocked()[path]) > 0 || m.worktrees.keep[path] > 0
	m.mu.Unlock()
	common := repoOf(m.ctx, dir)
	if shared || common == "" {
		return false
	}
	// A folder deleted by hand is still registered until pruned, and holds the branch.
	_, _ = runGitWrite(m.ctx, common, nil, "worktree", "prune")
	return m.deleteMergedBranch(m.ctx, common, branch, upstream)
}

// remoteUpstreamTip asks the upstream itself. A tracking ref can still be
// there long after the branch on the remote went away or moved.
func remoteUpstreamTip(ctx context.Context, dir, branch string) string {
	ctx, cancel := context.WithTimeout(ctx, remoteDeleteTime)
	defer cancel()
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return ""
	}
	up, code := gitAnswer(ctx, repo)("for-each-ref", "--format=%(upstream:remotename)%00%(upstream:remoteref)", "refs/heads/"+branch)
	remote, ref, ok := strings.Cut(up, "\x00")
	if code != 0 || !ok || !strings.HasPrefix(ref, "refs/heads/") || !slices.Contains(remoteNames(ctx, repo), remote) {
		return ""
	}
	tips, _, err := lsRemote(ctx, repo.top, remote, ref)
	if err != nil {
		return ""
	}
	return tips[ref]
}

// deleteMergedBranch takes only a commit still held by a local branch or
// confirmed by the remote (remoteUpstreamTip). git branch -d would trust a
// stale tracking ref, and could take a newer commit than the one we checked.
// The caller holds worktrees.ops.
func (m *Manager) deleteMergedBranch(ctx context.Context, common, branch, upstream string) bool {
	if !m.madeBranch(common, branch) || m.branchNeeded(branch) {
		return false
	}
	git, err := lookGit()
	if err != nil {
		return false
	}
	repo := &gitRepo{git: git, top: common, common: common} // the refs need no checkout
	tip := branchTip(ctx, repo, branch)
	answer := gitAnswer(ctx, repo)
	if tip == "" {
		return false
	}
	if tip != upstream {
		target, code := answer("for-each-ref", "--format=%(upstream)", "refs/heads/"+branch)
		if code == 0 && target == "" {
			target, code = answer("symbolic-ref", "--quiet", "HEAD")
		}
		if code != 0 || !strings.HasPrefix(target, "refs/heads/") || target == "refs/heads/"+branch {
			return false
		}
		if _, code := answer("merge-base", "--is-ancestor", tip, target); code != 0 {
			return false
		}
	}
	moves, code := branchMoves(answer, branch)
	held, replaced := reflogCommits(moves, false)
	moved := movedSince(held, tip) // nothingLost sorts held
	if code != 0 || !nothingLost(answer, branch, held, []string{tip}, replaced) {
		return false
	}
	if err := m.deleteMadeBranch(ctx, repo, branch, tip); err != nil {
		log.Info("branch kept", "branch", branch, "error", err)
		return false
	}
	m.count("merged_removed")
	log.Info("merged branch removed", "branch", branch)
	if moved {
		m.leaveRemote(repo, branch, tip)
	}
	return true
}

// headBranch is the branch checked out in the worktree at path, "" for none
// or when git cannot tell. Unlike readBranch it waits as long as ctx does.
func headBranch(ctx context.Context, path string) string {
	git, err := lookGit()
	if err != nil {
		return ""
	}
	out, code, _, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || code != 0 {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// markBranchRemoved records on the Threads of the repository repo (a common
// git directory) whose place is branch that uam deleted it
// (store.WebPlace.BranchRemoved), and the branch its work was merged into when
// that is not the default one.
func (m *Manager) markBranchRemoved(repo, branch, into, deferred string) {
	m.mu.Lock()
	var dirs []string
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && !s.removed && s.folder.place != nil && s.folder.place.Branch == branch && !s.folder.place.Existing {
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	same := map[string]bool{}
	for _, dir := range dirs {
		same[dir] = repoOf(m.ctx, dir) == repo
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && same[p.Dir] && !s.removed && s.folder.place != nil && s.folder.place.Branch == branch && !s.folder.place.Existing {
			before := m.summaryLocked(s)
			s.folder.place.BranchRemoved, s.folder.place.MergedInto = true, into
			s.folder.place.DeferredHead = deferred
			m.changedLocked(s, before)
		}
	}
}

// kickForkWorktreesRemoveLocked removes in the background the worktrees and
// branches made for branch requests that were dismissed or lost their
// source. One a Thread uses, with changes, or not on its branch (offBranch)
// is kept, and so is a branch with commits since the fork's start.
func (m *Manager) kickForkWorktreesRemoveLocked(forks []store.WebFork) {
	for _, fork := range forks {
		if m.closed || fork.Place == nil || fork.Place.Worktree == "" {
			continue
		}
		path, branch, dir, start, prepared := fork.Place.Worktree, fork.Place.Branch, fork.Workdir, fork.Start, preparedSet(fork.Place)
		m.wg.Add(1)
		go func() {
			defer log.Recover("branch request worktree remove", &m.mu)
			defer m.wg.Done()
			m.worktrees.ops.Lock()
			defer m.worktrees.ops.Unlock()
			if info, err := os.Lstat(path); err != nil || !info.IsDir() {
				return
			}
			m.mu.Lock()
			inUse := m.worktrees.keep[path] > 0 || len(m.worktreeThreadsLocked()[path]) > 0
			m.mu.Unlock()
			if inUse {
				return
			}
			end, err := m.beginWrite(path)
			if err == nil {
				defer end()
				err = removeWorktree(m.ctx, path, branch, false, prepared)
			}
			if err != nil {
				log.Info("branch request worktree kept", "path", path, "error", err)
				return
			}
			log.Info("branch request worktree removed", "path", path)
			m.mu.Lock()
			m.forgetWorktreeLocked(path, fork.Place.PortBase)
			m.mu.Unlock()
			repo, _, err := openRepo(m.ctx, dir)
			if err != nil || repo == nil || m.branchNeeded(branch) {
				return
			}
			tip := branchTip(m.ctx, repo, branch)
			if ahead := commitsSince(m.ctx, dir, start, tip); ahead != "0" {
				log.Info("branch request branch kept: it has commits since the fork or they could not be counted", "branch", branch, "commits", ahead)
				return
			}
			if err := m.deleteMadeBranch(m.ctx, repo, branch, tip); err != nil {
				log.Warn("branch request branch not removed", "branch", branch, "error", err)
			}
		}()
	}
}

// commitsSince counts the commits on branch since start in the repository
// at dir, or says why it could not.
func commitsSince(ctx context.Context, dir, start, branch string) string {
	git, err := lookGit()
	if err != nil || start == "" {
		return "unknown"
	}
	out, code, stderr, err := runGit(ctx, git, dir, 4096, "rev-list", "--count", "--end-of-options", start+".."+branch)
	if err != nil {
		return "unknown: " + shortError(err)
	}
	if code != 0 {
		return "unknown: " + gitMessage(stderr)
	}
	return strings.TrimSpace(string(out))
}

// RemoveWorktree removes a listed worktree on the owner's word. One with
// changes needs force; one whose commits would go with it (commitsAtRisk) is
// refused also then, and so is one whose Thread is working; the open
// conversation of its Thread is closed first, and its next use recreates
// the worktree from the branch.
func (m *Manager) RemoveWorktree(ctx context.Context, path string, force bool) error {
	listed := m.allWorktreeDirs(ctx)
	at := slices.Index(listed, path)
	if at < 0 {
		return newError(http.StatusNotFound, "worktree not found")
	}
	path = listed[at]
	real := resolvedPath(path)
	m.mu.Lock()
	users := slices.Clone(m.worktreeThreadsLocked()[path])
	var branch string
	if len(users) > 0 && users[0].folder.place != nil {
		branch = users[0].folder.place.Branch
	}
	m.mu.Unlock()
	// Held in ID order, so two removals cannot wait on each other.
	slices.SortFunc(users, func(a, b *webSession) int { return strings.Compare(a.id, b.id) })
	for _, s := range users {
		s.op.Lock()
		defer s.op.Unlock()
	}
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	m.mu.Lock()
	// A rerun may have joined while we waited for the original users.
	current := m.worktreeThreadsLocked()[path]
	if m.worktreeReservedLocked(path, real) || slices.ContainsFunc(current, func(s *webSession) bool { return !slices.Contains(users, s) }) {
		m.mu.Unlock()
		return newError(http.StatusConflict, "the worktree is in use. Try again when it is free.")
	}
	for _, s := range users {
		if err := s.settleableLocked(); err != nil {
			m.mu.Unlock()
			return newError(http.StatusConflict, "“%s” is working in this worktree. Wait for it to finish.", clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title, "The thread")), maxNameRunes))
		}
	}
	var convs []agentapi.Conversation
	for _, s := range users {
		if s.conv != nil {
			before := m.summaryLocked(s)
			convs = append(convs, m.suspendLocked(s, false, "the owner removes the worktree"))
			m.changedLocked(s, before)
		}
	}
	prepared := m.preparedAtLocked(path, nil)
	m.mu.Unlock()
	for _, conv := range convs {
		if conv != nil {
			m.closeConversation(conv)
		}
	}
	end, err := m.beginWrite(path)
	if err != nil {
		return err
	}
	defer end()
	// Before the files, also with force: the owner's word on those does not
	// cover commits that are on no branch.
	if err := commitsAtRisk(ctx, path, branch); err != nil {
		return err
	}
	var common, left string
	if !force {
		if _, uncommitted, _ := worktreePending(ctx, path, prepared); uncommitted.Total > 0 || uncommitted.Incomplete {
			n := strconv.Itoa(uncommitted.Total)
			message := n + " " + feature.Plural(uncommitted.Total, "file is", "files are") + " not committed and would be lost."
			switch {
			case uncommitted.Total == 0:
				message = "UAM could not read what is not committed in this worktree. All of its files would be lost."
			case uncommitted.Incomplete:
				message = "At least " + message + " UAM could not read all of them."
			}
			return &Error{Status: http.StatusConflict, Code: codeWorktreeUnsaved, Refs: []string{n}, Uncommitted: uncommitted, Message: message}
		}
		// A worktree no Thread has leaves a branch nothing will use again.
		if len(users) == 0 {
			common, left = repoOf(ctx, path), headBranch(ctx, path)
		}
	}
	if err := removeWorktree(ctx, path, branch, force, prepared); err != nil {
		return err
	}
	if common != "" && left != "" {
		m.deleteMergedBranch(ctx, common, left, "")
	}
	m.mu.Lock()
	m.forgetWorktreeLocked(path, 0)
	m.mu.Unlock()
	log.Info("web worktree removed by the owner", "path", path)
	return nil
}

// removedLog is the worktrees removed on settling, newest first; empty, never
// nil, so the list serves [] rather than null.
func (m *Manager) removedLog() []RemovedWorktree {
	m.worktrees.logging.Lock()
	defer m.worktrees.logging.Unlock()
	m.loadRemovedLocked()
	return append([]RemovedWorktree{}, m.worktrees.removed...)
}

func (m *Manager) removedLogPath() string {
	return filepath.Join(filepath.Dir(m.store.Path()), removedLogFile)
}

// loadRemovedLocked reads the log of removals once. The caller holds
// worktrees.logging.
func (m *Manager) loadRemovedLocked() {
	if m.worktrees.loaded {
		return
	}
	m.worktrees.loaded = true
	data, err := m.store.Records().Read(m.removedLogPath())
	var list []RemovedWorktree
	if err == nil {
		err = json.Unmarshal(data, &list)
	}
	switch {
	case err == nil:
		m.worktrees.removed = list[:min(len(list), maxRemovedLog)]
	case !errors.Is(err, fs.ErrNotExist):
		m.worktrees.unreadable = true
		log.Warn("read the removed worktrees failed; the file is kept as it is", "error", err)
	}
	if m.worktrees.removed == nil {
		m.worktrees.removed = []RemovedWorktree{}
	}
}

// logRemoved records a removal on settling, keeping the newest
// maxRemovedLog.
func (m *Manager) logRemoved(r RemovedWorktree) {
	m.worktrees.logging.Lock()
	defer m.worktrees.logging.Unlock()
	m.loadRemovedLocked()
	list := append([]RemovedWorktree{r}, m.worktrees.removed...)
	m.worktrees.removed = list[:min(len(list), maxRemovedLog)]
	if m.worktrees.unreadable {
		return
	}
	data, err := json.Marshal(m.worktrees.removed)
	if err == nil {
		err = m.store.Records().Write(m.removedLogPath(), ".worktrees-*", data)
	}
	if err != nil {
		log.Warn("save the removed worktrees failed", "error", err)
	}
}

func (s *Server) handleRemoveWorktree(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.m.RemoveWorktree(r.Context(), body.Path, body.Force); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
