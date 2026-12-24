package web

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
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
	// maxBranchRefs caps GET /api/projects/{id}/branches.
	maxBranchRefs    = 500
	codeBranchBusy   = "branch_busy"
	codeBranchDirty  = "branch_dirty"
	codeSharedFolder = "shared_folder"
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

// defaultWorktreesDir is ~/.uam/worktrees, or worktreeRoot when set.
func (m *Manager) defaultWorktreesDir() (string, error) {
	if m.worktreeRoot != "" {
		return m.worktreeRoot, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", newError(http.StatusConflict, "the server has no home directory for worktrees")
	}
	return filepath.Join(home, ".uam", "worktrees"), nil
}

// worktreeRoots are the folders earlier versions put Thread worktrees in:
// ~/.uam/worktrees and the ones a setting named. New worktrees go where the
// Copilot CLI puts its own (worktreePath).
func (m *Manager) worktreeRoots() []string {
	var roots []string
	if dir, err := m.defaultWorktreesDir(); err == nil {
		roots = append(roots, dir)
	}
	m.mu.Lock()
	roots = append(roots, m.oldWorktreeRoots...)
	m.mu.Unlock()
	slices.Sort(roots)
	return slices.Compact(roots)
}

// inGitRepo reports whether dir, or its nearest existing parent, is in a
// git repository.
func inGitRepo(ctx context.Context, dir string) bool {
	git, err := lookGit()
	if err != nil {
		return false
	}
	for {
		if _, err := os.Stat(dir); err == nil { // #nosec G703 -- read-only probe of a folder the owner named.
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
	_, code, _, err := runGit(ctx, git, dir, 4096, "rev-parse", "--git-dir")
	return err == nil && code == 0
}

// makePlace makes the branch, or the branch and the worktree, a new Thread
// of the Project in dir asked for, and returns the Thread's folder, its
// place, and the function that takes them back if the Thread is not made.
// Without a place the Thread runs in dir as it is. A branch it makes is
// named from text (workName). A No Project Thread runs in a new folder of
// its own (scratchFolder), never on a branch or in a worktree.
func (m *Manager) makePlace(ctx context.Context, project Project, req *PlaceRequest, text string, typed bool) (string, *store.WebPlace, func(), error) {
	none := func() {}
	if project.Scratch {
		if req != nil && req.Mode != "" && req.Mode != placeCurrent {
			return "", nil, none, newError(http.StatusBadRequest, "No Project has no branches or worktrees")
		}
		dir, undo, err := m.scratchFolder()
		if err != nil {
			return "", nil, none, err
		}
		return dir, nil, undo, nil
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
		return m.existingWorktree(ctx, project, repo, req.Branch, req.Remote)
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
		return m.makeNewWorktree(ctx, project, repo, name, source)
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

// checkSwitch refuses switching the branch of repo's working tree, which
// every Thread in the folder shares, while one of them has not finished
// (busyThreads), and, for an existing branch, while tracked files there are
// not committed; a new branch takes those changes along.
func (m *Manager) checkSwitch(ctx context.Context, repo *gitRepo, existing bool) error {
	if ids, names := m.busyThreads(repo.top); len(ids) > 0 {
		who := "“" + names[0] + "”"
		if len(names) > 1 {
			who += fmt.Sprintf(" and %d other %s", len(names)-1, plural(len(names)-1, "thread", "threads"))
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
		return &Error{Status: http.StatusConflict, Code: codeBranchDirty, Refs: []string{strconv.Itoa(n)}, Message: fmt.Sprintf("%d %s not committed", n, plural(n, "file", "files"))}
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

// switchFolder checks out the existing branch name in repo's working tree
// (checkSwitch): a local branch, or with remote a remote-tracking one,
// which a new local branch of the same name then tracks. It returns the
// checked-out local branch name and the function that switches back and
// deletes the branch it made.
func (m *Manager) switchFolder(ctx context.Context, repo *gitRepo, name string, remote bool) (string, func(), error) {
	none := func() {}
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
	args := []string{"switch", "--no-guess", local}
	if create {
		args = []string{"switch", "--track", "-c", local, name}
	}
	if _, err := runGitWrite(ctx, repo.top, nil, args...); err != nil {
		return "", none, gitFailed("Could not switch the branch", err)
	}
	log.Info("web project folder switched branch", "branch", local, "created", create)
	undo := func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), gitWriteTimeout)
		defer cancel()
		if previous != "" {
			if _, err := runGitWrite(ctx, repo.top, nil, "switch", previous); err != nil {
				log.Warn("web project folder left on the switched branch", "branch", local, "error", err)
				return
			}
		}
		if create {
			_, _ = runGitWrite(ctx, repo.top, nil, "branch", "-D", local)
		}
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

// makeBranch switches the Project's folder to branch, a new branch from
// HEAD, under the rules of checkSwitch.
func (m *Manager) makeBranch(ctx context.Context, project Project, repo *gitRepo, branch string) (string, *store.WebPlace, func(), error) {
	none := func() {}
	if err := m.checkSwitch(ctx, repo, false); err != nil {
		return "", nil, none, err
	}
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", nil, none, err
	}
	defer end()
	previous, _ := readBranch(ctx, repo.top)
	if _, err := runGitWrite(ctx, repo.top, nil, "switch", "--no-track", "-c", branch); err != nil {
		return "", nil, none, gitFailed("Could not make the new branch", err)
	}
	log.Info("web thread branch made", "project", project.ID, "branch", branch)
	m.recordBranch(repo.common, branch)
	tip := branchTip(ctx, repo, branch)
	undo := func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), gitWriteTimeout)
		defer cancel()
		if previous != "" {
			if _, err := runGitWrite(ctx, repo.top, nil, "switch", previous); err != nil {
				log.Warn("web thread branch left checked out", "branch", branch, "error", err)
				return
			}
		}
		_ = m.deleteMadeBranch(ctx, repo, branch, tip)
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
	if _, err := os.Stat(workdir); err != nil {
		undo()
		return "", nil, none, newError(http.StatusConflict, "the folder %s is not on %s, so no worktree was made. Pick a branch that has the folder", strings.TrimSuffix(strings.TrimSpace(string(prefix)), "/"), clipRunes(displaytext.Sanitize(cmp.Or(place.Base, branch, start)), maxDetailRunes))
	}
	place.Worktree = path
	m.prepareWorktree(ctx, project, workdir, &place)
	return workdir, &place, undo, nil
}

// branchWorktree makes the worktree of a branch of a Thread that runs in its
// own worktree (source): a new branch at the source worktree's HEAD, with
// its uncommitted tracked changes and its untracked, not ignored files, so
// the branch continues from what the conversation saw. The source is only
// read; one with changes inside submodules or nested repositories is
// refused, as they cannot be carried. A source worktree uam removed, which
// held no changes, starts the branch from the source's branch, or from the
// branch that has its work when that one went with it (mergedStart). It returns
// the branch's folder, its place, the commit it starts at and the function
// that takes them back.
func (m *Manager) branchWorktree(ctx context.Context, project Project, source store.WebPlace, hint string) (string, *store.WebPlace, string, func(), error) {
	none := func() {}
	repo, reason, err := openRepo(ctx, project.Dir)
	if err != nil {
		return "", nil, "", none, err
	}
	if repo == nil {
		return "", nil, "", none, newError(http.StatusConflict, "%s", reason)
	}
	dir, rev := source.Worktree, "HEAD"
	_, statErr := os.Stat(source.Worktree)
	if errors.Is(statErr, fs.ErrNotExist) {
		dir, rev = repo.top, source.Branch
		// A branch removed once its work was merged: another holds it.
		if !refExists(ctx, repo, "refs/heads/"+source.Branch) {
			rev = cmp.Or(mergedStart(ctx, repo, source.MergedInto), rev)
		}
	} else if statErr != nil {
		return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree: %s", shortError(statErr))
	}
	out, code, stderr, err := runGit(ctx, repo.git, dir, 4096, "rev-parse", "--verify", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", nil, "", none, err
	}
	if code != 0 {
		return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree's commit: %s", gitMessage(stderr))
	}
	start := strings.TrimSpace(string(out))
	if statErr == nil {
		paths, err := uncarried(ctx, repo.git, source.Worktree)
		if err != nil {
			return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree's changes: %s", shortError(err))
		}
		if len(paths) > 0 {
			return "", nil, "", none, newError(http.StatusConflict, "Branch from here can't carry changes inside submodules or nested repositories: %s", clipRunes(displaytext.Sanitize(strings.Join(paths, ", ")), maxDetailRunes))
		}
	}
	folder, place, undo, err := m.makeNewWorktree(ctx, project, repo, givenName(hint), worktreeSource{start: start})
	if err != nil {
		return "", nil, "", none, err
	}
	place.Base = source.Base
	if statErr == nil {
		if err := copyWorktreeState(ctx, repo.git, source.Worktree, place.Worktree); err != nil {
			undo()
			return "", nil, "", none, newError(http.StatusConflict, "could not copy the worktree's uncommitted files to the branch: %s", shortError(err))
		}
	}
	return folder, place, start, undo, nil
}

// uncarried lists what copyWorktreeState cannot carry from the worktree
// dir: submodules with changes and untracked nested repositories.
func uncarried(ctx context.Context, git, dir string) ([]string, error) {
	raw, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes, "diff", "HEAD", "--raw", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=none")
	if err == nil && code != 0 {
		err = fmt.Errorf("git diff: %s", gitMessage(stderr))
	}
	if err != nil {
		return nil, err
	}
	others, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes, "ls-files", "-z", "--others", "--exclude-standard")
	if err == nil && code != 0 {
		err = fmt.Errorf("git ls-files: %s", gitMessage(stderr))
	}
	if err != nil {
		return nil, err
	}
	if len(raw) >= maxStatusBytes || len(others) >= maxStatusBytes {
		return nil, errors.New("too many changed files")
	}
	var paths []string
	// Each change is ":<old mode> <new mode> <old id> <new id> <status>" and its path.
	fields := strings.Split(string(raw), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if modes := strings.Fields(fields[i]); len(modes) > 1 && (modes[0] == ":160000" || modes[1] == "160000") {
			paths = append(paths, fields[i+1])
		}
	}
	// git lists an untracked nested repository as its folder.
	for name := range strings.SplitSeq(string(others), "\x00") {
		if strings.HasSuffix(name, "/") {
			paths = append(paths, name)
		}
	}
	return paths, nil
}

// copyWorktreeState copies the uncommitted tracked changes and the untracked,
// not ignored files of the worktree from into the worktree to, at the same
// commit. from is only read.
func copyWorktreeState(ctx context.Context, git, from, to string) error {
	patch, err := os.CreateTemp("", "uam-branch-*.patch")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(patch.Name()) }()
	if err := patch.Close(); err != nil {
		return err
	}
	// Fixed prefixes, no external diff or textconv: a patch git apply takes
	// whatever the repository's diff settings are. uncarried refused
	// submodule changes first.
	_, code, stderr, err := runGit(ctx, git, from, 4096, "diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
		"--src-prefix=a/", "--dst-prefix=b/", "--ignore-submodules=all", "--output="+patch.Name(), "HEAD")
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("git diff: %s", gitMessage(stderr))
	}
	if info, err := os.Stat(patch.Name()); err != nil {
		return err
	} else if info.Size() > 0 {
		if _, err := runGitWrite(ctx, to, nil, "apply", "--binary", "--whitespace=nowarn", patch.Name()); err != nil {
			return err
		}
	}
	out, code, stderr, err := runGit(ctx, git, from, maxStatusBytes, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("git ls-files: %s", gitMessage(stderr))
	}
	if len(out) >= maxStatusBytes {
		return errors.New("too many untracked files")
	}
	src, err := os.OpenRoot(from)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	dst, err := os.OpenRoot(to)
	if err != nil {
		return err
	}
	defer func() { _ = dst.Close() }()
	for name := range strings.SplitSeq(string(out), "\x00") {
		// A nested repository, listed as its folder, was refused by uncarried.
		if name == "" || strings.HasSuffix(name, "/") {
			continue
		}
		if err := copyUntracked(src, dst, filepath.FromSlash(name)); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

// copyUntracked copies the file or symlink name from src to dst; a file gone
// since it was listed is skipped.
func copyUntracked(src, dst *os.Root, name string) error {
	info, err := src.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := dst.MkdirAll(filepath.Dir(name), 0o750); err != nil {
		return err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		target, err := src.Readlink(name)
		if err != nil {
			return err
		}
		return dst.Symlink(target, name)
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	return copyRegular(src, dst, name, name, info.Mode().Perm(), io.Discard)
}

// copyRegular copies the content of the file name in src to target, a new file
// in dst whose folder exists, and to hash.
func copyRegular(src, dst *os.Root, name, target string, perm fs.FileMode, hash io.Writer) error {
	in, err := src.Open(name)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := dst.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(io.MultiWriter(out, hash), in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

// placeInstructionsLocked tells the agent of a Thread on a branch uam made
// where it works and how its work leaves: push its own branch and open the
// pull or merge request into the base, as the Copilot CLI's own worktree
// flow does, so it never has to ask which branch to push. In a worktree it
// also names the ports that are its own. "" elsewhere, or when a shared
// folder is on another branch; noBranchNote while it reads as on none.
func (m *Manager) placeInstructionsLocked(s *webSession) string {
	note := m.branchInstructionsLocked(s)
	if note != "" && s.folder.place.PortBase != 0 {
		note += fmt.Sprintf(" Use ports %d-%d for servers you start.", s.folder.place.PortBase, s.folder.place.PortBase+portsPerWorktree-1)
	}
	return note
}

func (m *Manager) branchInstructionsLocked(s *webSession) string {
	p := s.folder.place
	if p == nil || p.Branch == "" || (p.Mode != placeWorktree && p.Mode != placeBranch) {
		return ""
	}
	// A shared folder names the branch only while it is read to be on it.
	if p.Mode == placeBranch && s.folder.branch != p.Branch {
		if s.folder.branch == "" {
			return noBranchNote
		}
		return ""
	}
	where := "the Project's folder"
	if p.Mode == placeWorktree {
		where = "a git worktree of the Project's repository"
		if project := m.projects[s.projectID]; project != nil {
			where += " (main checkout " + project.Dir + ")"
		}
	}
	if branch, base := m.mergesIntoCreatorLocked(s); branch != "" {
		return fmt.Sprintf("uam place: you work in %s on the branch %s, started from %s, the branch of the Thread that started you, made for this Thread. Commit there. Do not push, open a pull or merge request, merge or switch branches, even when your first message asks: that Thread merges %s into %s and pushes it. Say in your reply what you committed.",
			where, branch, base, branch, base)
	}
	if p.Existing {
		return fmt.Sprintf("uam place: you work in %s on the existing branch %s the owner chose. Commit there. When the owner asks you to push, run `git push -u origin HEAD`: that pushes %s. When the owner asks for a pull or merge request, open it from %s into the repository's default branch, following the git rules above. Do not switch branches unless the owner asks for exactly that, and do not ask which branch to push.",
			where, p.Branch, p.Branch, p.Branch)
	}
	base, into := "", "the repository's default branch"
	if p.Base != "" {
		base, into = ", started from "+p.Base, p.Base
	}
	push := "git push -u origin HEAD"
	if p.Mode == placeBranch {
		push = "git push -u origin " + p.Branch
	}
	return fmt.Sprintf("uam place: you work in %s on the branch %s%s, made for this Thread. Commit there. When the owner asks you to push, run `%s`: that pushes %s, never the base branch. When the owner asks for a pull or merge request, open it from %s into %s, following the git rules above. Do not push to %s, merge into it or switch branches unless the owner asks for exactly that, and do not ask which branch to push.",
		where, p.Branch, base, push, p.Branch, p.Branch, into, into)
}

// noBranchNote replaces branch place instructions and notes while a shared
// folder's branch reads as none: a detached HEAD, or git could not tell.
const noBranchNote = "uam place: the Project's folder is not on a branch right now. Check the current branch with git before committing or pushing."

// branchSwitchNote builds a uam place: note for a Thread whose shared Project
// folder moved to newBranch from its recorded placeBranch, or else from
// oldBranch. "" when the folder did not leave a known branch.
func branchSwitchNote(oldBranch, newBranch string, oldPlace *store.WebPlace) string {
	if oldPlace != nil && oldPlace.Mode == placeBranch && oldPlace.Branch != "" && oldPlace.Branch != newBranch {
		return fmt.Sprintf("uam place: the Project's folder was switched from %s to branch %s. You are no longer on %s; check the current branch before committing or pushing, and do not push %s unless the owner asks for exactly that.",
			oldPlace.Branch, newBranch, oldPlace.Branch, newBranch)
	}
	if oldBranch != "" && oldBranch != newBranch {
		// True whoever switched, this Thread's own agent included.
		return fmt.Sprintf("uam place: the Project's folder is now on branch %s (was %s); check the branch before committing or pushing.", newBranch, oldBranch)
	}
	return ""
}

// applyBranchLocked updates s's observed branch. When s shares its Project
// folder and that folder moved off s's branch, any stale placeBranch is
// cleared and a uam place: note is queued for s's next turn.
func (m *Manager) applyBranchLocked(s *webSession, branch string) {
	if s.removed {
		return
	}
	// No branch name is a detached HEAD, a git error or a timeout, not a
	// switch: the place and its note stay for when the folder is back.
	if branch == "" || s.folder.place != nil && s.folder.place.Worktree != "" {
		if s.folder.branch == branch {
			return
		}
		before := m.summaryLocked(s)
		s.folder.branch = branch
		m.changedLocked(s, before)
		return
	}
	before := m.summaryLocked(s)
	oldBranch, oldPlace := s.folder.branch, s.folder.place
	placeCleared := false
	if s.folder.place != nil && s.folder.place.Mode == placeBranch && s.folder.place.Branch != branch {
		s.folder.place = nil
		placeCleared = true
	}
	if s.stage != StageArchived {
		if note := branchSwitchNote(oldBranch, branch, oldPlace); note != "" {
			s.folder.note, s.folder.noteFor = note, branch
		}
	}
	branchChanged := s.folder.branch != branch
	s.folder.branch = branch
	if branchChanged || placeCleared {
		m.changedLocked(s, before)
	}
}

// takePromptNotes returns the uam notes waiting for s's next turn: a live
// branch check for shared-folder Threads (catching switches before the
// background refresh lands), a worktree setup that did not work, what a
// restart cut and any waiting child notes.
func (m *Manager) takePromptNotes(s *webSession) string {
	m.mu.Lock()
	checkLive := !s.removed && (s.folder.place == nil || s.folder.place.Worktree == "") && (s.folder.branch != "" || s.folder.checkout.Root != "" || s.folder.note != "" || s.folder.toldBranch != "" || s.folder.place != nil && s.folder.place.Mode == placeBranch)
	workdir, seq := s.workdir, s.folder.branchSeq
	m.mu.Unlock()
	live, branch := false, ""
	if checkLive && workdir != "" {
		read, noGit := readBranch(m.ctx, workdir)
		m.mu.Lock()
		// A switch while git ran is newer than this read, and its note stands.
		if live = s.folder.branchSeq == seq; live {
			branch = read
			if noGit == "" {
				m.applyBranchLocked(s, branch)
			}
		}
	} else {
		m.mu.Lock()
	}
	// A refresh can land between the live read and here: the note says
	// where the live read found the folder, or is dropped when the agent was told that.
	note, about := s.folder.note, s.folder.noteFor
	switch {
	case !live || note != "" && about == branch:
	case branch == "":
		if note != "" || s.folder.toldBranch != "" {
			note, about = noBranchNote, ""
		}
	case s.folder.toldBranch == branch:
		note = ""
	case s.folder.place != nil && s.folder.place.Mode == placeBranch && s.folder.place.Branch == branch:
		note, about = m.placeInstructionsLocked(s), branch
	default:
		note, about = branchSwitchNote(s.folder.toldBranch, branch, nil), branch
	}
	s.folder.note, s.folder.noteFor = "", ""
	if note != "" {
		s.folder.toldBranch = about
	}
	setup, restart := m.takeSetupNoteLocked(s), s.resume.note
	s.resume.note = ""
	m.mu.Unlock()
	child := m.takeChildNotes(s)
	return strings.Join(slices.DeleteFunc([]string{restart, note, setup, child}, func(n string) bool { return n == "" }), "\n\n")
}

// sharedFolderThreads returns the sorted names of other active Threads that
// share the folder or git checkout root top with s. An empty top fails closed.
func (m *Manager) sharedFolderThreads(ctx context.Context, top string, isRepo bool, s *webSession) ([]string, error) {
	if top == "" {
		return nil, newError(http.StatusConflict, "could not determine the thread's folder")
	}
	type candidate struct {
		s        *webSession
		workdir  string
		root     string
		worktree string
	}
	m.mu.Lock()
	own := s.workdir
	cands := make([]candidate, 0, len(m.sessions))
	for _, o := range m.sessions {
		if o == s || o.removed || o.stage != StageActive {
			continue
		}
		wt := ""
		if o.folder.place != nil {
			wt = o.folder.place.Worktree
		}
		cands = append(cands, candidate{s: o, workdir: o.workdir, root: o.folder.checkout.Root, worktree: wt})
	}
	m.mu.Unlock()
	topReal, ownReal := realPath(top), realPath(own)
	var shared []*webSession
	for _, c := range cands {
		dirReal := ""
		if c.workdir != "" {
			dirReal = realPath(c.workdir)
		}
		var same bool
		switch {
		case dirReal != "" && dirReal == ownReal:
			same = true
		case isRepo && c.root == topReal:
			same = true
		case isRepo && c.root != "":
			// A cached root inside top's tree may predate a subfolder
			// becoming its own repository: read it again, failing closed.
			if dirReal == "" || !inDir(topReal, dirReal) {
				break
			}
			repo, reason, err := openRepo(ctx, c.workdir)
			switch {
			case err != nil:
				return nil, err
			case repo != nil:
				same = realPath(repo.top) == topReal
			case reason != noWorkTree:
				return nil, errors.New(reason)
			}
		case isRepo && c.worktree != "":
			same = realPath(c.worktree) == topReal
		case dirReal != "":
			same = inDir(topReal, dirReal) || inDir(dirReal, topReal)
		}
		if same {
			shared = append(shared, c.s)
		}
	}
	if len(shared) == 0 {
		return nil, nil
	}
	names := make([]string, 0, len(shared))
	m.mu.Lock()
	for _, o := range shared {
		names = append(names, clipRunes(displaytext.Sanitize(firstNonEmpty(o.name, o.title, "A thread")), maxNameRunes))
	}
	m.mu.Unlock()
	slices.Sort(names)
	return names, nil
}

func formatSharedThreads(names []string) string {
	switch len(names) {
	case 0:
		return "another active thread shares this folder"
	case 1:
		return fmt.Sprintf("“%s” shares this folder", names[0])
	case 2:
		return fmt.Sprintf("“%s” and 1 other active thread share this folder", names[0])
	default:
		return fmt.Sprintf("“%s” and %d other active threads share this folder", names[0], len(names)-1)
	}
}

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
			return worktreeSource{}, gitFailed("Could not fetch origin/"+base+", so no worktree was made. Pick Local to start from the branch of the project's folder, or fix what git reports and send again", err)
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

// makeWorktreesFolder makes dir, the worktrees folder inside a repository,
// and has the repository ignore it. The repository's content or an agent
// can put anything at that name, so only a real folder is used: a link
// there would place the worktree, and what uam later removes, wherever it
// points.
func makeWorktreesFolder(dir string) error {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return newError(http.StatusConflict, "could not make the worktrees folder: %s", shortError(err))
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return newError(http.StatusConflict, "%s is not a folder, so no worktree goes there. Remove it, or set worktreePathTemplate in Copilot's settings", dir)
	}
	ignoreWorktreesFolder(dir)
	return nil
}

// ignoreWorktreesFolder keeps the repository's own git from listing dir, the
// worktrees folder inside it, as untracked: a .gitignore of its own that
// ignores everything in it, written once and never over the owner's. The
// exclusive create follows no link left at that name.
func ignoreWorktreesFolder(dir string) {
	f, err := os.OpenFile(filepath.Join(dir, ".gitignore"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- the worktrees folder uam just made
	if err != nil {
		if !errors.Is(err, fs.ErrExist) {
			log.Warn("worktrees folder not ignored", "error", err)
		}
		return
	}
	_, err = f.WriteString("*\n")
	if cerr := f.Close(); err != nil || cerr != nil {
		log.Warn("worktrees folder not ignored", "error", cmp.Or(err, cerr))
	}
}

// worktreePath is where the worktree of branch goes, as the Copilot CLI
// places its own: by the owner's worktreePathTemplate ({repoPath},
// {repo}, {branch}, {branchSlug}, leading ~), else
// <repository>/.worktrees/<branchSlug> inside the repository. For a branch
// uam made (made), branchSlug is worktreeFolderPrefix and the branch without
// legacyBranchPrefix, whatever the branch prefix, so uam/x keeps uam-x and
// worktreeDirs finds every one.
func worktreePath(template, top, branch string, made bool) (string, error) {
	branchSlug := strings.ReplaceAll(branch, "/", "-")
	if made {
		branchSlug = worktreeFolderPrefix + strings.ReplaceAll(strings.TrimPrefix(branch, legacyBranchPrefix), "/", "-")
	}
	if template == "" {
		return filepath.Join(top, worktreesFolder, branchSlug), nil
	}
	path := template
	if rest, ok := strings.CutPrefix(path, "~"); ok && (rest == "" || rest[0] == '/') {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", newError(http.StatusConflict, "the server has no home directory for worktrees")
		}
		path = home + rest
	}
	path = strings.NewReplacer("{repoPath}", top, "{repo}", filepath.Base(top), "{branchSlug}", branchSlug, "{branch}", branch).Replace(path)
	if !filepath.IsAbs(path) {
		return "", newError(http.StatusConflict, "the Copilot setting worktreePathTemplate %q is not an absolute path or ~/…", clipRunes(displaytext.Sanitize(template), maxDetailRunes))
	}
	return filepath.Clean(path), nil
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
