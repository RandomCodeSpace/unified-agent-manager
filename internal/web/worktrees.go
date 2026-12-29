package web

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Where a new Thread runs (PlaceRequest.Mode).
const (
	placeCurrent  = "current"
	placeBranch   = "branch"
	placeWorktree = "worktree"
	// placeSwitch checks out an existing branch in the Project's folder.
	placeSwitch = "switch"
)

// threadFolder is what is checked out in a Thread's folder (its workdir).
type threadFolder struct {
	// place is the branch or worktree the Thread started in, nil on the
	// Project's current branch; branch is the branch checked out in workdir,
	// as last read (refreshBranches), not persisted.
	place  *store.WebPlace
	branch string
	// branchSeq counts this Thread's branch switches; a branch read taken
	// before the latest one is not applied.
	branchSeq uint64
	// checkout is workdir's Git checkout once located (checkout.go).
	checkout checkoutLocation
	// setup is the setup command running in the Thread's new worktree
	// (worktree_setup.go); the Thread is starting while it does.
	setup *worktreeSetup
	// linkOpens is the branch the Thread's branch link opens, as read for
	// branch linkFor when the Thread was last opened (checkBranchLink).
	linkFor, linkOpens string
	// note is a pending uam place: note delivered before the next turn after
	// this Thread's shared folder switched branch; not persisted.
	note string
	// noteFor is the branch note says the folder is on ("" for
	// noBranchNote); toldBranch is the one the agent's instructions or last
	// delivered note named. Neither is persisted.
	noteFor, toldBranch string
	// mergeRequest is the branch's merge request as last read
	// (noteGitLabState); not persisted.
	mergeRequest MergeRequestState
}

// PlaceRequest is where a new Thread runs (CreateRequest.Place): on the
// Project's current branch, on a new branch made in the Project's folder,
// on an existing branch the folder switches to, or on a new branch in a new
// git worktree started from Base ("" is origin's default branch, worktreeSource),
// or in a new git worktree on an existing Branch. It is also the body of
// POST /api/sessions/{id}/git/branch (modes branch and switch).
type PlaceRequest struct {
	Mode string `json:"mode"`
	Base string `json:"base,omitempty"`
	// Branch is the branch mode switch checks out: a local one, or with
	// Remote a remote-tracking one ("origin/main"), which a new local
	// branch of the same name then tracks. A worktree checks Branch out the
	// same way, fetched first when Remote; without Branch, Remote starts its
	// new branch from origin's copy of its base branch, fetched first.
	Branch string `json:"branch,omitempty"`
	Remote bool   `json:"remote,omitempty"`
	// About is what the Thread is for, in the owner's words: the first
	// message of a Thread the browser creates before it sends that message.
	// It only names the branch a place makes (workName).
	About string `json:"about,omitempty"`
	// here has a worktree without a base start from the Project's folder when
	// that has commits origin's default branch lacks: the agent that asks for
	// the Thread works there, and writes of what it sees.
	here bool
}

// WorktreeInfo is the worktree a Thread runs in and the branch made for it,
// or the existing branch the owner chose (Existing).
type WorktreeInfo struct {
	Path     string `json:"path"`
	Branch   string `json:"branch"`
	Existing bool   `json:"existing,omitempty"`
	// Base is the branch the worktree's branch started from, when known.
	Base string `json:"base,omitempty"`
	// SizeBytes is its size on disk once measured in the background.
	SizeBytes int64 `json:"size_bytes,omitempty"`
}

// checkPlace refuses a malformed place before anything is made.
func checkPlace(p *PlaceRequest) error {
	if p == nil {
		return nil
	}
	if p.Mode != placeSwitch && p.Mode != placeWorktree && (p.Branch != "" || p.Remote) {
		return newError(http.StatusBadRequest, "branch is only for switching the folder's branch or a new worktree")
	}
	switch p.Mode {
	case "", placeCurrent, placeBranch, placeSwitch:
		if p.Base != "" {
			return newError(http.StatusBadRequest, "base is only for a new worktree")
		}
		if p.Mode == placeSwitch && !validBase(p.Branch) {
			return newError(http.StatusBadRequest, "branch must be a branch name")
		}
	case placeWorktree:
		if p.Base != "" && !validBase(p.Base) {
			return newError(http.StatusBadRequest, "base must be a branch or commit name")
		}
		if p.Branch != "" && (p.Base != "" || !validBase(p.Branch)) {
			return newError(http.StatusBadRequest, "branch must be a branch name, without a base")
		}
	default:
		return newError(http.StatusBadRequest, "place mode must be current, branch, switch or worktree")
	}
	return nil
}

// validBase keeps a base name git will read as a revision, never as an
// option or several arguments; git itself says whether it exists.
func validBase(base string) bool {
	return base != "" && len(base) <= 255 && utf8.ValidString(base) && !strings.HasPrefix(base, "-") &&
		strings.IndexFunc(base, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) < 0
}

// makePlace makes the branch, or the branch and the worktree, a new Thread
// of the Project in dir asked for, and returns the Thread's folder, its
// place, and the function that takes them back if the Thread is not made.
// Without a place the Thread runs in dir as it is. A branch it makes is
// named from text (workName). A No Project Thread runs in a new folder of
// its own (scratchFolder), never on a branch or in a worktree.
func (m *Manager) makePlace(ctx context.Context, project Project, req *PlaceRequest, text string, typed bool) (string, *store.WebPlace, func() error, error) {
	none := func() error { return nil }
	// Only a branch switch can leave the Project folder on another branch.
	folderUndo := func(undo func()) func() error {
		return func() error {
			undo()
			return nil
		}
	}
	if project.Scratch {
		if req != nil && req.Mode != "" && req.Mode != placeCurrent {
			return "", nil, none, newError(http.StatusBadRequest, "No Project has no branches or worktrees")
		}
		dir, undo, err := m.scratchFolder()
		if err != nil {
			return "", nil, none, err
		}
		return dir, nil, folderUndo(undo), nil
	}
	if req == nil || req.Mode == "" || req.Mode == placeCurrent {
		return project.Dir, nil, none, nil
	}
	repo, reason, err := openRepo(ctx, project.Dir)
	if err != nil {
		return "", nil, none, err
	}
	if repo == nil {
		return "", nil, none, newError(http.StatusConflict, "%s", reason)
	}
	if !repo.hasHead {
		return "", nil, none, newError(http.StatusConflict, "the repository has no commits yet; a new branch needs one")
	}
	if req.Mode == placeSwitch {
		_, undo, err := m.switchFolder(ctx, repo, req.Branch, req.Remote)
		if err != nil {
			return "", nil, none, err
		}
		return project.Dir, nil, undo, nil
	}
	if req.Mode == placeWorktree && req.Branch != "" {
		dir, place, undo, err := m.existingWorktree(ctx, project, repo, req.Branch, req.Remote)
		return dir, place, folderUndo(undo), err
	}
	// Named before any lock is taken: the Utility model may be asked.
	if !typed && req.About != "" {
		text = req.About
	}
	name := m.workName(ctx, project.ID, text, typed)
	if req.Mode == placeWorktree {
		// Before any lock: a fetch can take a while.
		source, err := m.worktreeSource(ctx, repo, req)
		if err != nil {
			return "", nil, none, err
		}
		dir, place, undo, err := m.makeNewWorktree(ctx, project, repo, name, source)
		return dir, place, folderUndo(undo), err
	}
	branch, err := freeBranch(ctx, repo, m.branchPrefix(project.ID), name)
	if err != nil {
		return "", nil, none, err
	}
	return m.makeBranch(ctx, project, repo, branch)
}

// beforeMakeWorktree is a test hook that runs between freeBranch and
// makeWorktree, simulating another process taking the chosen branch name.
var beforeMakeWorktree func(branch string)

// makeNewWorktree picks a free branch name and adds a worktree on it under
// worktrees.ops (taken before mu, never under it), so concurrent Threads
// cannot pick the same name. If git still reports the branch exists (another
// process), it retries once with a fresh name.
func (m *Manager) makeNewWorktree(ctx context.Context, project Project, repo *gitRepo, name string, source worktreeSource) (string, *store.WebPlace, func(), error) {
	none := func() {}
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	prefix := m.branchPrefix(project.ID)
	for attempt := range 2 {
		branch, err := freeBranch(ctx, repo, prefix, name)
		if err != nil {
			return "", nil, none, err
		}
		if beforeMakeWorktree != nil {
			beforeMakeWorktree(branch)
		}
		workdir, place, undo, err := m.makeWorktree(ctx, project, repo, branch, source)
		if err == nil || attempt == 1 || !isBranchExistsError(err) {
			return workdir, place, undo, err
		}
	}
	return "", nil, none, newError(http.StatusConflict, "could not make the worktree")
}

func isBranchExistsError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "already exists") && strings.Contains(msg, "branch named")
}

// freeBranch is a new branch name no local or remote branch has yet:
// <prefix><name>, then <prefix><name>-2 to -9 while that is taken, then
// with random hex digits; unnamedWork and hex digits when name is "" (the
// text named nothing). The name is final: uam never renames it, as the
// Copilot CLI never renames the branches it makes for worktrees, and a new
// prefix setting or a renamed Thread leaves it as it is.
func freeBranch(ctx context.Context, repo *gitRepo, prefix, name string) (string, error) {
	if name != "" {
		for n := 1; n <= maxNameTail; n++ {
			branch := prefix + name
			if n > 1 {
				branch += "-" + strconv.Itoa(n)
			}
			if branchFree(ctx, repo, branch) {
				return branch, nil
			}
		}
	}
	for range 4 {
		var b [2]byte
		if _, err := rand.Read(b[:]); err != nil {
			return "", fmt.Errorf("generate branch name: %w", err)
		}
		branch := prefix + cmp.Or(name, unnamedWork) + "-" + hex.EncodeToString(b[:])
		if branchFree(ctx, repo, branch) {
			return branch, nil
		}
	}
	return "", newError(http.StatusConflict, "could not find a free branch name")
}

// branchFree reports whether no local branch and no remote's branch is
// named name, so a push cannot land on an older branch of that name.
func branchFree(ctx context.Context, repo *gitRepo, name string) bool {
	out, code, _, err := runGit(ctx, repo.git, repo.top, 4096, "for-each-ref", "--count=1", "--format=%(refname)", "refs/heads/"+name, "refs/remotes/*/"+name)
	return err == nil && code == 0 && strings.TrimSpace(string(out)) == ""
}

func refExists(ctx context.Context, repo *gitRepo, ref string) bool {
	_, code, _, err := runGit(ctx, repo.git, repo.top, 4096, "rev-parse", "--verify", "--quiet", ref)
	return err == nil && code == 0
}

// makeBranch switches the Project's folder to branch, a new branch from
// HEAD, under the rules of checkSwitch.
func (m *Manager) makeBranch(ctx context.Context, project Project, repo *gitRepo, branch string) (string, *store.WebPlace, func() error, error) {
	none := func() error { return nil }
	if err := m.checkSwitch(ctx, repo, false); err != nil {
		return "", nil, none, err
	}
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", nil, none, err
	}
	defer end()
	previous, _ := readBranch(ctx, repo.top)
	if err := switchBranch(ctx, repo.top, "--no-track", "-c", branch); err != nil {
		return "", nil, none, gitFailed("Could not make the new branch", err)
	}
	log.Info("web thread branch made", "project", project.ID, "branch", branch)
	m.recordBranch(repo.common, branch)
	tip := branchTip(ctx, repo, branch)
	undo := func() error {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), gitWriteTimeout)
		defer cancel()
		if previous != "" {
			if err := switchBranch(ctx, repo.top, previous); err != nil {
				log.Warn("web thread branch left checked out", "branch", branch, "error", err)
				return gitFailed("Could not switch the project folder back to "+previous, err)
			}
		}
		_ = m.deleteMadeBranch(ctx, repo, branch, tip)
		return nil
	}
	return project.Dir, &store.WebPlace{Mode: placeBranch, Branch: branch, Base: previous}, undo, nil
}

// makeWorktree adds a worktree (addWorktree) on branch, a new branch from
// source.
func (m *Manager) makeWorktree(ctx context.Context, project Project, repo *gitRepo, branch string, source worktreeSource) (string, *store.WebPlace, func(), error) {
	if !refExists(ctx, repo, source.start+"^{commit}") {
		return "", nil, func() {}, newError(http.StatusBadRequest, "%q is not a branch or commit of this repository", clipRunes(displaytext.Sanitize(source.start), maxDetailRunes))
	}
	workdir, place, undo, err := m.addWorktree(ctx, project, repo, store.WebPlace{Mode: placeWorktree, Branch: branch, Base: source.base}, []string{"--no-track", "-b", branch}, source.start)
	if err == nil && source.note != "" {
		place.CopyNote = strings.TrimSpace(source.note + " " + place.CopyNote)
	}
	return workdir, place, undo, err
}

// existingWorktree adds a worktree on name, an existing branch: a local
// one, or with remote a remote-tracking one ("origin/x"), fetched first,
// which a new local branch of the same name then tracks. uam never deletes
// that branch (WebPlace.Existing).
func (m *Manager) existingWorktree(ctx context.Context, project Project, repo *gitRepo, name string, remote bool) (string, *store.WebPlace, func(), error) {
	none := func() {}
	shown := clipRunes(displaytext.Sanitize(name), maxDetailRunes)
	if !remote {
		if !refExists(ctx, repo, "refs/heads/"+name) {
			return "", nil, none, newError(http.StatusBadRequest, "%q is not a branch of this repository", shown)
		}
		if at := checkedOutAt(ctx, repo, name); at != "" {
			return "", nil, none, newError(http.StatusConflict, "%s is checked out in %s; a worktree cannot check it out again. Pick “New branch from” instead.", shown, clipRunes(displaytext.Sanitize(at), maxDetailRunes))
		}
		return m.addWorktree(ctx, project, repo, store.WebPlace{Mode: placeWorktree, Branch: name, Existing: true}, nil, name)
	}
	local := remoteBranchName(ctx, repo, name)
	if !validBase(local) {
		return "", nil, none, newError(http.StatusBadRequest, "%q is not a remote branch of this repository", shown)
	}
	if refExists(ctx, repo, "refs/heads/"+local) {
		return "", nil, none, newError(http.StatusConflict, "a local branch %s already exists; choose it under Local", clipRunes(displaytext.Sanitize(local), maxDetailRunes))
	}
	remoteName := strings.TrimSuffix(name, "/"+local)
	if _, err := runGitWrite(ctx, repo.top, nil, "fetch", "--no-tags", remoteName, "+refs/heads/"+local+":refs/remotes/"+name); err != nil {
		return "", nil, none, gitFailed("Could not fetch "+shown+", so no worktree was made. Pick another branch, or fix what git reports and send again", err)
	}
	return m.addWorktree(ctx, project, repo, store.WebPlace{Mode: placeWorktree, Branch: local, Existing: true}, []string{"--track", "-b", local}, "refs/remotes/"+name)
}

// checkedOutAt is the folder of the worktree of repo that has branch
// checked out, "" when none has.
func checkedOutAt(ctx context.Context, repo *gitRepo, branch string) string {
	raw, code, _, err := runGit(ctx, repo.git, repo.top, maxStatusBytes, "worktree", "list", "--porcelain", "-z")
	if err != nil || code != 0 {
		return ""
	}
	path := ""
	for field := range strings.SplitSeq(string(raw), "\x00") {
		if p, ok := strings.CutPrefix(field, "worktree "); ok {
			path = p
		} else if field == "branch refs/heads/"+branch {
			return path
		}
	}
	return ""
}

// addWorktree adds the worktree of place.Branch where the Copilot CLI puts
// its own (worktreePath): git worktree add opts <path> start. The Thread's
// folder is the Project's folder inside it, as the Project may be a folder
// inside its repository. Its undo deletes the branch only when uam made it.
func (m *Manager) addWorktree(ctx context.Context, project Project, repo *gitRepo, place store.WebPlace, opts []string, start string) (string, *store.WebPlace, func(), error) {
	none := func() {}
	branch := place.Branch
	pathTemplate, _ := m.copilotWorktreeSettings(repo.top)
	prefix, code, stderr, err := runGit(ctx, repo.git, project.Dir, 4096, "rev-parse", "--show-prefix")
	if err != nil {
		return "", nil, none, err
	}
	if code != 0 {
		return "", nil, none, newError(http.StatusBadGateway, "git rev-parse failed: %s", gitMessage(stderr))
	}
	path, err := worktreePath(pathTemplate, repo.top, branch, !place.Existing)
	if err != nil {
		return "", nil, none, err
	}
	if pathTemplate == "" {
		if err := makeWorktreesFolder(filepath.Dir(path)); err != nil {
			return "", nil, none, err
		}
	} else if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", nil, none, newError(http.StatusConflict, "could not make the worktrees folder: %s", shortError(err))
	}
	if _, err := lstatInParent(path); !errors.Is(err, fs.ErrNotExist) {
		return "", nil, none, newError(http.StatusConflict, "the worktree folder %s already exists", path)
	}
	if _, err := runGitWrite(ctx, repo.top, nil, append(append([]string{"worktree", "add"}, opts...), path, start)...); err != nil {
		return "", nil, none, gitFailed("Could not make the worktree", err)
	}
	log.Info("web thread worktree made", "project", project.ID, "branch", branch)
	if !place.Existing {
		m.recordBranch(repo.common, branch)
	}
	tip := branchTip(ctx, repo, branch)
	undo := func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), gitWriteTimeout)
		defer cancel()
		if _, err := runGitWrite(ctx, repo.top, nil, "worktree", "remove", "--force", path); err != nil {
			log.Warn("web thread worktree not removed", "path", path, "error", err)
			return
		}
		m.mu.Lock()
		m.forgetWorktreeLocked(path, place.PortBase)
		m.mu.Unlock()
		if !place.Existing {
			_ = m.deleteMadeBranch(ctx, repo, branch, tip)
		}
	}
	workdir := filepath.Join(path, filepath.FromSlash(strings.TrimSpace(string(prefix))))
	// The Project's folder may be untracked, or not on the branch at all.
	if !worktreeDirectory(path, workdir) {
		undo()
		return "", nil, none, newError(http.StatusConflict, "the folder %s is not on %s, so no worktree was made. Pick a branch that has the folder inside the worktree", strings.TrimSuffix(strings.TrimSpace(string(prefix)), "/"), clipRunes(displaytext.Sanitize(cmp.Or(place.Base, branch, start)), maxDetailRunes))
	}
	place.Worktree = path
	m.prepareWorktree(ctx, project, workdir, &place)
	return workdir, &place, undo, nil
}

// worktreeDirectory checks the checkout before setup or an agent starts.
// The same Project path can be a link on another branch.
func worktreeDirectory(path, workdir string) bool {
	rel, err := filepath.Rel(path, workdir)
	if err != nil {
		return false
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	info, err := root.Stat(rel)
	return err == nil && info.IsDir()
}

// loadedPlace is a stored place, or nil when it is not one this version
// can act on. It is read without its repository, so a branch uam recorded
// in any repository counts as made, and so does one from before the record.
func (m *Manager) loadedPlace(p *store.WebPlace) *store.WebPlace {
	if p == nil {
		return nil
	}
	// A branch uam made, in either mode, or one the owner chose for a worktree.
	// The record goes with a branch that uam deleted as merged.
	made := strings.HasPrefix(p.Branch, legacyBranchPrefix) || m.recordedAnywhere(p.Branch) || p.BranchRemoved && store.ValidMadeBranch(p.Branch)
	if p.Mode == placeBranch && made || p.Mode == placeWorktree && (made || p.Existing) {
		clone := *p
		return &clone
	}
	return nil
}

// clonedPlace is a copy of place, nil for none.
func (folder *threadFolder) clonedPlace() *store.WebPlace {
	if folder.place == nil {
		return nil
	}
	clone := *folder.place
	return &clone
}
