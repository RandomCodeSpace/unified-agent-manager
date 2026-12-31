package web

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Settings → Projects and worktrees says why each branch uam made is still here,
// by the same decision the clean-up takes (mergedWork), and lets the owner run
// that clean-up now, or delete one branch it cannot prove merged.

const (
	// branchReadsAtOnce bounds the branches the list reads at the same time.
	branchReadsAtOnce = 8
	// maxOwnerAsks bounds the branches the host is asked about on the owner's
	// click, who waits for it: more than an hourly sweep, which comes again.
	maxOwnerAsks = 100
	// keptMerged is the reason of one that is merged: it only waits.
	keptMerged = "merged: goes with the next clean-up"
)

// KeptBranch is a branch uam made, or one with a uam/ name that it does not
// know, that no listed worktree has checked out, and why it is still here.
type KeptBranch struct {
	ProjectID string `json:"project_id"`
	TaskID    string `json:"task_id,omitempty"`
	Thread    string `json:"thread,omitempty"`
	Stage     string `json:"stage,omitempty"`
	Branch    string `json:"branch"`
	Tip       string `json:"tip"`
	// Kept says why it stays, and URL is the open request it waits for.
	Kept string `json:"kept"`
	URL  string `json:"url,omitempty"`
	// Commits counts the ones that are on no other branch, tag or remote: what
	// deleting it loses. Pushed says that a copy is on origin, which stays.
	Commits int  `json:"commits"`
	Pushed  bool `json:"pushed,omitempty"`
	// Unavailable holds optionRemove while RemoveBranch would refuse it.
	Unavailable []string `json:"unavailable,omitempty"`
}

// CleanResult is what one clean-up on the owner's click removed, and how many
// branches of finished work stay.
type CleanResult struct {
	Worktrees int `json:"worktrees"`
	Branches  int `json:"branches"`
	Stay      int `json:"stay"`
	// Remote counts the copies on origin that are deleted now, in the
	// background.
	Remote int `json:"remote,omitempty"`
}

// RemoteBranches is what uam did about the copies on origin of the branches it
// deleted: how many it deleted, and those that stay there.
type RemoteBranches struct {
	Deleted int             `json:"deleted"`
	Refused []RefusedBranch `json:"refused,omitempty"`
}

type RefusedBranch struct {
	Branch string `json:"branch"`
	// Reason is why it stays: what uam, origin or its host says.
	Reason string `json:"reason"`
}

func (m *Manager) remoteBranches() RemoteBranches {
	out := RemoteBranches{Deleted: m.counted("remote_removed")}
	m.madeMu.Lock()
	defer m.madeMu.Unlock()
	for _, r := range m.remotes {
		if r.Refused != "" {
			out.Refused = append(out.Refused, RefusedBranch{r.Branch, r.Refused})
		}
	}
	return out
}

// stay is why the branch checked out in a worktree is still here.
type stay struct{ kept, url string }

// branchStays reads every branch uam made in the Projects' repositories: the
// ones in a worktree uam lists, by its path, and the others. It reads the refs
// on disk and what the host last said; nothing is fetched. folders are the
// worktrees uam lists (removableFolders).
func (m *Manager) branchStays(ctx context.Context, folders map[string]string) (worktrees map[string]stay, branches []KeptBranch) {
	forks, _ := m.forkBranches()
	worktrees = map[string]stay{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, branchReadsAtOnce)
	for _, repo := range m.projectRepos(ctx) {
		found, _, _ := m.uamBranches(ctx, repo.gitRepo)
		if len(found) == 0 {
			continue
		}
		def := readDefaultBranch(ctx, repo.top)
		for _, b := range found {
			slots <- struct{}{}
			wg.Go(func() {
				defer log.Recover("branch list", &m.mu, &mu)
				defer func() { <-slots }()
				work := m.mergedWork(ctx, repo.gitRepo, b, def, folders)
				host := m.hostSaid(repo.common, b.name)
				why := stay{kept: cmp.Or(work.proof.kept, keptMerged)}
				switch {
				case forks[b.name]:
					why.kept = "a branch request waits for it"
				case work.proof.unproven && host != nil && host.tip == b.tip:
					why.url = host.url
				case b.pushed && why.kept == unmerged(nil):
					// Neither the refs nor an answer about this commit say more.
					why.kept += ". UAM has not asked the Git host about its last commit yet"
				}
				if work.path != "" {
					mu.Lock()
					worktrees[work.path] = why
					mu.Unlock()
					return
				}
				e := KeptBranch{Branch: b.name, Tip: b.tip, Kept: why.kept, URL: why.url, Pushed: b.pushed}
				out, code := gitAnswer(ctx, repo.gitRepo)("rev-list", "--count", b.tip, "--not", "--exclude="+b.name, "--branches", "--remotes", "--tags")
				var err error
				// Not deletable when git could not tell what that would lose.
				if e.Commits, err = strconv.Atoi(out); code != 0 || err != nil || work.held || forks[b.name] {
					e.Unavailable = []string{optionRemove}
				}
				m.describeBranch(repo.projects, &e)
				mu.Lock()
				branches = append(branches, e)
				mu.Unlock()
			})
		}
	}
	wg.Wait()
	slices.SortFunc(branches, func(a, b KeptBranch) int {
		return cmp.Or(strings.Compare(a.ProjectID, b.ProjectID), strings.Compare(a.Branch, b.Branch))
	})
	return worktrees, branches
}

// describeBranch names the newest Thread that has e's branch, in one of
// projects, and that Project: the first one when no Thread is left.
func (m *Manager) describeBranch(projects []string, e *KeptBranch) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var last *webSession
	for _, s := range m.sessions {
		if !s.removed && slices.Contains(projects, s.projectID) && s.folder.place != nil && s.folder.place.Branch == e.Branch && (last == nil || s.createdAt.After(last.createdAt)) {
			last = s
		}
	}
	e.ProjectID = projects[0]
	if last != nil {
		e.ProjectID, e.TaskID, e.Stage = last.projectID, last.id, stageName(last.stage)
		e.Thread = clipRunes(displaytext.Sanitize(firstNonEmpty(last.name, last.title)), maxNameRunes)
	}
}

// CleanMerged runs the hourly clean-up now, on the owner's click: it asks the
// host again, settles the Threads whose work is merged, and removes the merged
// branches and their worktrees. Their copies on origin follow in the
// background. The work goes on when the browser leaves.
func (m *Manager) CleanMerged() CleanResult {
	trees, branches, gone := m.allWorktreeDirs(m.ctx), m.branchNames(), m.counted("remote_removed")
	m.fetchMerged(true)
	m.settleLanded()
	// Waits for the removals the settling started, and finds what they left.
	m.removeLandedBranches()
	m.tellRemoteNow()
	out := CleanResult{Remote: m.retryRemoteBranches(gone)}
	m.kickRemoteBranches()
	left := m.allWorktreeDirs(m.ctx)
	for _, path := range trees {
		if !slices.Contains(left, path) {
			out.Worktrees++
		}
	}
	now := m.branchNames()
	m.mu.Lock()
	defer m.mu.Unlock()
	for key, name := range branches {
		if _, ok := now[key]; !ok {
			out.Branches++
		} else if !m.branchBusyLocked(name) {
			out.Stay++
		}
	}
	return out
}

// branchNames are the branches uam made that are there, by repository and name.
func (m *Manager) branchNames() map[string]string {
	names := map[string]string{}
	for _, repo := range m.projectRepos(m.ctx) {
		branches, _, _ := m.uamBranches(m.ctx, repo.gitRepo)
		for _, b := range branches {
			if b.made {
				names[repo.common+"\n"+b.name] = b.name
			}
		}
	}
	return names
}

// RemoveBranch deletes one listed branch on the owner's word, merged or not,
// and whoever made it, while it is at tip, the commit the owner saw. One that a Thread, a worktree
// or a branch request has, or that is the default branch, is refused. A copy on
// origin stays: it is the way back.
func (m *Manager) RemoveBranch(ctx context.Context, project, branch, tip string) error {
	dir, err := m.projectDir(project)
	if err != nil {
		return err
	}
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return newError(http.StatusConflict, "git could not read the project's folder")
	}
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	forks, ok := m.forkBranches()
	if !ok {
		return newError(http.StatusConflict, "the branch requests could not be read; try again")
	}
	branches, _, ok := m.uamBranches(ctx, repo)
	i := slices.IndexFunc(branches, func(b uamBranch) bool { return b.name == branch })
	switch {
	case !ok:
		return newError(http.StatusConflict, "git could not read the branches; try again")
	case i < 0:
		return newError(http.StatusNotFound, "branch not found")
	case branches[i].tip != tip:
		return newError(http.StatusConflict, "%s has changed since you looked at it. Look at it again.", branch)
	}
	work := m.mergedWork(ctx, repo, branches[i], readDefaultBranch(ctx, repo.top), removableFolders(m.allWorktreeDirs(ctx)))
	switch {
	case forks[branch]:
		return newError(http.StatusConflict, "a branch request waits for %s", branch)
	case work.path != "":
		return newError(http.StatusConflict, "%s is in a worktree. Remove the worktree first.", branch)
	case work.held:
		return newError(http.StatusConflict, "%s stays: %s", branch, work.proof.kept)
	}
	if err := m.deleteMadeBranch(ctx, repo, branch, tip); err != nil {
		log.Info("branch kept", "branch", branch, "error", err)
		return newError(http.StatusConflict, "git did not delete %s. Look at it again.", branch)
	}
	m.markBranchRemoved(repo.common, branch, "", "")
	return nil
}

func (s *Server) handleCleanMerged(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.CleanMerged())
}

func (s *Server) handleRemoveBranch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProjectID string `json:"project_id"`
		Branch    string `json:"branch"`
		Tip       string `json:"tip"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.m.RemoveBranch(r.Context(), body.ProjectID, body.Branch, body.Tip); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// finishedStay fills in why the worktree e, which no active Thread has, is
// still here.
func (e *WorktreeEntry) finishedStay(why stay) {
	if e.Stage != stageName(StageActive) {
		e.Kept, e.URL = why.kept, why.url
	}
}
