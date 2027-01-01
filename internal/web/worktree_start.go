package web

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// copilotWorktreeSettings reads the Copilot CLI's worktree settings for the
// repository at top. worktreeBaseRef comes from the repository's
// .github/copilot/settings.local.json, then its settings.json, then the
// user's settings.json in COPILOT_HOME, the CLI's own order.
// worktreePathTemplate comes from the user's file only: a repository must
// not choose where on disk its files are checked out. top "" reads the
// user's file only.
func (m *Manager) copilotWorktreeSettings(top string) (pathTemplate, baseRef string) {
	var files []string
	if top != "" {
		files = append(files, filepath.Join(top, ".github", "copilot", "settings.local.json"), filepath.Join(top, ".github", "copilot", "settings.json"))
	}
	user := ""
	if scope, err := m.configurationScope(""); err == nil {
		user = filepath.Join(scope.base, "settings.json")
		files = append(files, user)
	}
	for _, file := range files {
		var s struct {
			PathTemplate string `json:"worktreePathTemplate"`
			BaseRef      string `json:"worktreeBaseRef"`
		}
		// shortcut: plain JSON only; a file with comments is skipped like a missing one.
		b, err := os.ReadFile(file) // #nosec G304 -- the Copilot CLI's own settings files.
		if err != nil || json.Unmarshal(b, &s) != nil {
			continue
		}
		baseRef = cmp.Or(baseRef, s.BaseRef)
		if file == user {
			pathTemplate = s.PathTemplate
		}
	}
	return pathTemplate, baseRef
}

// The values of Copilot's worktreeBaseRef.
const (
	baseRefDefault = "defaultBranch"
	baseRefHead    = "head"
)

// worktreeBaseRef is Copilot's worktreeBaseRef for the repository holding dir,
// "" without one. It is "" too when git cannot tell within branchTimeout.
func (m *Manager) worktreeBaseRef(ctx context.Context, dir string) string {
	git, err := execpath.Resolve("git")
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, branchTimeout)
	defer cancel()
	top := repoTop(ctx, git, dir)
	if top == "" {
		return ""
	}
	_, baseRef := m.copilotWorktreeSettings(top)
	return baseRef
}

// worktreeSource is where a new worktree starts: the ref, and the branch
// recorded as its base ("" for a detached HEAD). note tells the owner that the
// ref may be old.
type worktreeSource struct{ start, base, note string }

// worktreeFetchTimeout is how long a new Thread waits for origin.
const worktreeFetchTimeout = 8 * time.Second

// worktreeSource finds where the new worktree of req starts. A base that is
// given is that ref, or with Remote origin's copy of it; "HEAD" is what the
// Project's folder has checked out. Without one it is origin's copy of its
// default branch, so that work starts from what is merged and not from what
// the folder happens to have; or what the folder has, when Copilot's
// worktreeBaseRef says "head", origin has no default branch that is known, or
// req.here needs it.
//
// Origin's copy is fetched first. When that fails, offline or for want of
// access, the Thread starts from the last copy that is here, and note says so.
// Without any copy it starts from what the folder has, or is refused when the
// owner asked for origin's.
func (m *Manager) worktreeSource(ctx context.Context, repo *gitRepo, req *PlaceRequest) (worktreeSource, error) {
	_, baseRef := m.copilotWorktreeSettings(repo.top)
	base, remote := req.Base, req.Remote
	if base == "" && baseRef != baseRefHead {
		def := readDefaultBranch(ctx, repo.top)
		copied := "refs/remotes/origin/" + def
		if def != "" && (remote || !req.here || refExists(ctx, repo, copied) && headIsIn(ctx, repo, copied)) {
			base, remote = def, true
		}
	}
	if base == "" || base == "HEAD" {
		// A detached HEAD records no base: the agent is then told the default branch.
		base, _ = readBranch(ctx, repo.top)
		if !remote {
			return worktreeSource{start: "HEAD", base: base}, nil
		}
	}
	if !remote {
		return worktreeSource{start: base, base: base}, nil
	}
	// shortcut: origin only; a repository whose branches track another remote starts from origin's copy.
	if base = strings.TrimPrefix(base, "origin/"); base == "" {
		return worktreeSource{}, newError(http.StatusBadRequest, "a worktree from the remote needs a base branch")
	}
	source := worktreeSource{start: "refs/remotes/origin/" + base, base: base}
	fetchCtx, cancel := context.WithTimeout(ctx, worktreeFetchTimeout)
	defer cancel()
	if err := fetchBranch(fetchCtx, repo.top, base); err != nil {
		if !refExists(ctx, repo, source.start+"^{commit}") {
			if !req.Remote {
				log.Warn("new worktree starts from the folder's commit: no copy of its base", "base", base, "error", err)
				here, _ := readBranch(ctx, repo.top)
				return worktreeSource{start: "HEAD", base: here, note: fmt.Sprintf("UAM could not fetch origin/%s and has no copy of it. This worktree starts from the commit of the Project folder.", base)}, nil
			}
			return worktreeSource{}, gitFailed("Could not fetch origin/"+base+", so no worktree was made. Choose a new worktree from the branch of the project's folder, or fix what git reports and send again", err)
		}
		log.Warn("new worktree starts from the last copy of its base", "base", base, "error", err)
		at, _ := gitAnswer(ctx, repo)("log", "-1", "--format=%h of %cs", source.start)
		source.note = fmt.Sprintf("UAM could not fetch origin/%s. This worktree starts from the last copy on this machine, commit %s.", base, at)
	}
	return source, nil
}

// headIsIn reports whether ref has every commit of what repo has checked out.
func headIsIn(ctx context.Context, repo *gitRepo, ref string) bool {
	_, code := gitAnswer(ctx, repo)("merge-base", "--is-ancestor", "HEAD", ref)
	return code == 0
}
