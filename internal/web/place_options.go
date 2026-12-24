package web

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// maxBranchRefs caps GET /api/projects/{id}/branches.
const maxBranchRefs = 500

// BranchEntry is one branch a new worktree can start from: a local branch,
// or a remote-tracking one named with its remote ("origin/main").
type BranchEntry struct {
	Name      string    `json:"name"`
	Remote    bool      `json:"remote"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
	// Unavailable names what cannot be done with the branch now, so no menu
	// lists it for that: optionSwitch (the Project's folder cannot switch to
	// it) and optionWorktree (a new worktree cannot check it out).
	Unavailable []string `json:"unavailable,omitempty"`
}

// What a Project, a branch or a worktree can report as unavailable: the
// options the browser then leaves out. The service still refuses each one
// itself when asked.
const (
	// A new branch in the Project's folder, and the folder switched to an
	// existing branch.
	optionBranch = placeBranch
	optionSwitch = placeSwitch
	// A new worktree, and one started from origin's copy of the branch.
	optionWorktree       = placeWorktree
	optionWorktreeRemote = "worktree_remote"
	// Edit project's Detect from git remote.
	optionDetectLink = "detect_link"
	// Settings → Worktrees → Remove.
	optionRemove = "remove"
)

// projectUnavailable lists the options that cannot work for the Project in
// dir, whose folder is on branch ("" for none): without a repository with a
// work tree and a commit there is no branch to make or switch to and no
// worktree; a folder that is not on HEAD has no place in a new worktree;
// origin's copy needs an origin and a branch to name; a branch link is read
// from an origin uam can parse. nil when git could not tell: everything is
// then offered, and the option itself says why it fails.
func projectUnavailable(ctx context.Context, dir, branch string) []string {
	ctx, cancel := context.WithTimeout(ctx, branchTimeout)
	defer cancel()
	repo, _, err := openRepo(ctx, dir)
	if err != nil {
		return nil
	}
	var out []string
	remote, origin := "", false
	if repo == nil || !repo.hasHead {
		out = []string{optionBranch, optionSwitch, optionWorktree, optionWorktreeRemote}
	} else {
		// A folder on no branch still has origin's default branch to start from.
		if branch == "" {
			branch = readDefaultBranch(ctx, dir)
		}
		remote, origin = originRemoteURL(ctx, dir)
		// HEAD:./ is the Project's folder as HEAD has it.
		if _, code, _, err := runGit(ctx, repo.git, dir, 4096, "rev-parse", "--verify", "--quiet", "HEAD:./"); err == nil && code != 0 {
			out = append(out, optionWorktree, optionWorktreeRemote)
		} else if !origin || branch == "" {
			out = append(out, optionWorktreeRemote)
		}
	}
	if _, ok := branchLinkFromRemote(remote); !origin || !ok {
		out = append(out, optionDetectLink)
	}
	return out
}

// BranchList answers GET /api/projects/{id}/branches, most recently
// committed first. Reason says why it is empty or cut short. Busy and
// Uncommitted are what keeps the Project's folder from switching branch
// now (checkSwitch): the first Thread not finished there, and its changed
// tracked files.
type BranchList struct {
	Branches    []BranchEntry `json:"branches"`
	Reason      string        `json:"reason,omitempty"`
	Busy        *ThreadRef    `json:"busy,omitempty"`
	Uncommitted int           `json:"uncommitted"`
}

// ThreadRef names a Thread.
type ThreadRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ProjectBranches lists the branches of the Project's repository, local and
// remote-tracking, most recently committed first, and what keeps its folder
// from switching branch now.
func (m *Manager) ProjectBranches(ctx context.Context, projectID string) (BranchList, error) {
	dir, err := m.projectDir(projectID)
	if err != nil {
		return BranchList{}, err
	}
	out := BranchList{Branches: []BranchEntry{}}
	repo, reason, err := openRepo(ctx, dir)
	if err != nil {
		return out, err
	}
	if repo == nil {
		out.Reason = reason
		return out, nil
	}
	if ids, names := m.busyThreads(repo.top); len(ids) > 0 {
		out.Busy = &ThreadRef{ID: ids[0], Name: names[0]}
	}
	// Only a hint for the menu: the switch itself checks again.
	out.Uncommitted, _ = folderUncommitted(ctx, repo)
	raw, code, stderr, err := runGit(ctx, repo.git, repo.top, maxStatusBytes, "for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(committerdate:iso-strict)%00%(symref)%00%(worktreepath)%00%(upstream)%00%(HEAD)", "refs/heads", "refs/remotes")
	if err != nil {
		return out, err
	}
	if code != 0 {
		return out, newError(http.StatusBadGateway, "git for-each-ref failed: %s", gitMessage(stderr))
	}
	// Each local branch: checked out in the Project's folder (here), in
	// another worktree (elsewhere), and what it tracks.
	type local struct {
		here, elsewhere bool
		upstream        string
	}
	const fields = 6
	locals := map[string]local{}
	lines := strings.Split(string(raw), "\n")
	for _, line := range lines {
		if f := strings.Split(line, "\x00"); len(f) == fields {
			if name, ok := strings.CutPrefix(f[0], "refs/heads/"); ok {
				here := f[5] == "*"
				locals[name] = local{here: here, elsewhere: f[3] != "" && !here, upstream: f[4]}
			}
		}
	}
	remotes := remoteNames(ctx, repo)
	for _, line := range lines {
		f := strings.Split(line, "\x00")
		if len(f) != fields || f[2] != "" { // origin/HEAD points at a branch listed anyway
			continue
		}
		if len(out.Branches) == maxBranchRefs {
			out.Reason = fmt.Sprintf("showing the %d most recent branches", maxBranchRefs)
			break
		}
		name, isLocal := strings.CutPrefix(f[0], "refs/heads/")
		if !isLocal {
			name = strings.TrimPrefix(f[0], "refs/remotes/")
		}
		entry := BranchEntry{Name: clipRunes(displaytext.Sanitize(name), maxNameRunes), Remote: !isLocal}
		entry.UpdatedAt, _ = time.Parse(time.RFC3339, f[1])
		// The rules of existingWorktree and switchFolder. git checks a branch
		// out in one worktree only; a remote branch gets a local one of its
		// name, which must be new, or for a switch the one that tracks it.
		l, has := locals[name]
		if !isLocal {
			l, has = locals[withoutRemote(name, remotes)]
		}
		switch {
		case l.elsewhere, !isLocal && has && l.upstream != f[0]:
			entry.Unavailable = []string{optionSwitch, optionWorktree}
		case l.here, !isLocal && has:
			entry.Unavailable = []string{optionWorktree}
		}
		out.Branches = append(out.Branches, entry)
	}
	return out, nil
}

// projectDir is the folder of the Project id.
func (m *Manager) projectDir(id string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.projects[id]
	if p == nil {
		return "", errProjectNotFound
	}
	return p.Dir, nil
}

func (s *Server) handleProjectBranches(w http.ResponseWriter, r *http.Request) {
	list, err := s.m.ProjectBranches(r.Context(), r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}
