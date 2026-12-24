package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

var errNoShipRepo = errors.New("the thread's folder is in no repository")

// shipGitLimit bounds what a git command of a Ship may say.
const shipGitLimit = 1 << 20

// shipGit asks git about a Ship's branch. A command that did not run, was
// ended, or failed says nothing about the branch, so it is neither a yes nor a
// no: the first one is kept in err and no other runs. The caller uses nothing
// it read then, and the read of the request is tried again (shipRead).
type shipGit struct {
	run func(args ...string) ([]byte, int, string, error)
	err error
}

func (m *Manager) shipGit(ctx context.Context, repo *gitRepo) *shipGit {
	return &shipGit{run: func(args ...string) ([]byte, int, string, error) {
		if m.review.git != nil {
			return m.review.git(ctx, repo, args...)
		}
		return runGit(ctx, repo.git, repo.top, shipGitLimit, args...)
	}}
}

// maybe is what git said, and whether it did not answer with a plain no
// (exit 1).
func (g *shipGit) maybe(args ...string) (string, bool) {
	if g.err != nil {
		return "", false
	}
	out, code, stderr, err := g.run(args...)
	switch {
	case err != nil:
		g.err = err
	case len(out) >= shipGitLimit:
		g.err = fmt.Errorf("git %s said too much", args[0])
	case code == 0:
		return strings.TrimSpace(string(out)), true
	case code != 1:
		g.err = fmt.Errorf("git %s ended with %d: %s", args[0], code, gitMessage(stderr))
	}
	return "", false
}

// ask is git's answer to a question of yes or no.
func (g *shipGit) ask(args ...string) bool {
	_, yes := g.maybe(args...)
	return yes
}

// out is what git said where a no is no answer.
func (g *shipGit) out(args ...string) string {
	out, ok := g.maybe(args...)
	if !ok && g.err == nil {
		g.err = fmt.Errorf("git %s failed", args[0])
	}
	return out
}

// has reports whether the repository here has the commit, or the branch.
func (g *shipGit) has(commit string) bool {
	return g.ask("rev-parse", "--verify", "--quiet", commit+"^{commit}")
}

// shipFollow brings the branch here to the request's head when only the host
// has moved it: an update uam asked for, or commits of others the owner
// accepted. Commits of others it did not accept stop it there. It moves a
// clean checkout only, over no file git does not track and past no commit the
// head does not have. stale is what a round's message adds when files here
// kept it from moving. ok is false when nothing more is to be done now.
func (m *Manager) shipFollow(ctx context.Context, id string, ship *store.WebShip, at shipPlace) (stale string, ok bool, err error) {
	repo, _, err := openRepo(ctx, at.dir)
	if err != nil || repo == nil {
		return "", false, cmp.Or(err, errNoShipRepo)
	}
	git := m.shipGit(ctx, repo)
	local := git.out("rev-parse", "HEAD")
	if git.err != nil || local == ship.Head {
		return "", git.err == nil, git.err
	}
	// The commits only: origin/<branch> stays what this checkout has seen,
	// which is what git push --force-with-lease goes by.
	if _, err := runGitWrite(ctx, repo.top, nil, "fetch", "--no-tags", "--refmap=", "origin", "refs/heads/"+ship.Branch); err != nil {
		return "", false, err
	}
	if !git.has(ship.Head) {
		return "", false, git.err // without one the branch moved again; the next read has its new head
	}
	theirs, err := shipTheirs(ctx, git, repo, ship, local)
	if err != nil {
		return "", false, err
	}
	if theirs > 0 {
		m.shipNeedsYou(id, ship, fmt.Sprintf("%d new %s not from this thread", theirs, plural(theirs, "commit on the request is", "commits on the request are")))
		m.updateShip(id, ship, func(w *store.WebShip) { w.TheirHead, w.Theirs = w.Head, theirs })
		return "", false, nil
	}
	if !git.ask("merge-base", "--is-ancestor", local, ship.Head) {
		if git.err != nil {
			return "", false, git.err
		}
		if local != ship.UpdateOf {
			// GitLab has a push on the branch some seconds before the request
			// shows it.
			if git.ask("merge-base", "--is-ancestor", local, "FETCH_HEAD") && m.turnJustEnded(id) || git.err != nil {
				return "", false, git.err
			}
			m.shipRound(id, ship, shipRound{
				key: "push:" + local + ":" + ship.Head, state: shipFixing, reason: shipCommits, why: "does not have every commit",
				stuck: "this branch and " + ship.Ref + " do not have the same commits",
				text:  fmt.Sprintf("%s does not have the commits of this branch. If origin/%s has commits you do not, fetch and merge them.", upperFirst(ship.Ref), ship.Branch),
			})
			return "", false, nil
		}
		lost, err := shipLost(git, ship, local)
		if err != nil {
			return "", false, err
		}
		if lost > 0 {
			m.shipNeedsYou(id, ship, fmt.Sprintf("%d %s not in the request after its update", lost, plural(lost, "commit here is", "commits here are")))
			return "", false, nil
		}
		m.shipUpdated(id, ship) // also when the answer to it was lost
	}
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", false, nil // another Thread works in this repository
	}
	defer end()
	entries, truncated, err := repo.status(ctx)
	if err != nil {
		return "", false, err
	}
	stays := truncated || len(entries) > 0 || shipOverwrites(git, repo.top, local, ship.Head)
	if git.err != nil {
		return "", false, git.err
	}
	if stays {
		return fmt.Sprintf(" First bring this checkout to origin/%s, which is newer, without losing files that are not committed or that git ignores.", ship.Branch), true, nil
	}
	if now := git.out("rev-parse", "HEAD"); now != local {
		return "", false, git.err
	}
	// --keep refuses rather than lose a change to a tracked file.
	if _, err := runGitWrite(ctx, repo.top, nil, "reset", "--keep", ship.Head); err != nil {
		return "", false, err
	}
	_, err = runGitWrite(ctx, repo.top, nil, "update-ref", "refs/remotes/origin/"+ship.Branch, ship.Head)
	return "", err == nil, err
}

// shipTheirs counts the commits of the request's head that are not this
// Thread's. Its own are the ones this checkout has or had, those the owner
// accepted, the base's, and what the host made of them when uam asked it to
// update the branch: a commit with the same patch, or a merge of the base that
// holds nothing but its two sides.
func shipTheirs(ctx context.Context, git *shipGit, repo *gitRepo, ship *store.WebShip, local string) (int, error) {
	if git.ask("merge-base", "--is-ancestor", ship.Head, local) || slices.Contains(strings.Fields(git.out("reflog", "show", "--format=%H", "HEAD")), ship.Head) || git.err != nil {
		return 0, git.err
	}
	if err := fetchBranch(ctx, repo.top, ship.Base); err != nil {
		return 0, err
	}
	base := "refs/remotes/origin/" + ship.Base
	args := append([]string{"rev-list", "--parents", ship.Head, "--not", local, base}, ship.Updated...)
	for _, known := range []string{ship.UpdateOf, ship.Accepted} {
		if known != "" {
			args = append(args, known)
		}
	}
	var commits [][]string
	fresh := map[string]bool{}
	for line := range strings.Lines(git.out(args...)) {
		if f := strings.Fields(line); len(f) > 0 {
			commits, fresh[f[0]] = append(commits, f), true
		}
	}
	if len(commits) == 0 || ship.UpdateOf == "" {
		return len(commits), git.err
	}
	same := git.out("cherry", ship.UpdateOf, ship.Head)
	theirs := 0
	for _, c := range commits {
		switch {
		case len(c) == 2 && strings.Contains("\n"+same+"\n", "\n- "+c[0]+"\n"):
		case len(c) == 3 && !fresh[c[1]] && git.ask("merge-base", "--is-ancestor", c[2], base) && shipMerges(git, c[1], c[2], c[0]):
		default:
			theirs++
		}
	}
	return theirs, git.err
}

// shipMerges reports whether a clean merge of a and b gives exactly the files
// of commit.
func shipMerges(git *shipGit, a, b, commit string) bool {
	tree, clean := git.maybe("merge-tree", "--write-tree", a, b)
	return clean && firstLine(tree) == git.out("rev-parse", "--verify", "--quiet", commit+"^{tree}")
}

// shipLost counts the commits here that the updated head does not have: each
// one it left behind needs an equal patch there. A merge has none, so with one
// the head has to hold exactly what this branch and its new base give.
func shipLost(git *shipGit, ship *store.WebShip, local string) (int, error) {
	lost := strings.Count("\n"+git.out("cherry", ship.Head, local), "\n+ ")
	if n := len(strings.Fields(git.out("rev-list", "--merges", ship.Head+".."+local))); n > 0 {
		if onto, ok := git.maybe("merge-base", ship.Head, "refs/remotes/origin/"+ship.Base); !ok || !shipMerges(git, local, onto, ship.Head) {
			lost += n
		}
	}
	return lost, git.err
}

// shipOverwrites reports whether moving from one commit to another would
// write a file where one is that git does not track here, in the working tree
// top. git replaces an ignored one without a word.
func shipOverwrites(git *shipGit, top, from, to string) bool {
	if git.err != nil {
		return true
	}
	out, code, stderr, err := git.run("diff", "--no-renames", "--name-only", "--diff-filter=A", "-z", from, to)
	if err != nil || code != 0 {
		git.err = cmp.Or(err, fmt.Errorf("git diff ended with %d: %s", code, gitMessage(stderr)))
		return true
	}
	if len(out) >= shipGitLimit {
		return true // a file past the end of the list would not be seen
	}
	for name := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		if name == "" {
			continue
		}
		// A file where the path needs a folder is no ErrNotExist either.
		if _, err := os.Lstat(filepath.Join(top, name)); !errors.Is(err, fs.ErrNotExist) {
			return true
		}
	}
	return false
}

// fetchBranch fetches origin's branch, and nothing else, into dir's
// repository.
func fetchBranch(ctx context.Context, dir, branch string) error {
	_, err := runGitWrite(ctx, dir, nil, "fetch", "--no-tags", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	return err
}
