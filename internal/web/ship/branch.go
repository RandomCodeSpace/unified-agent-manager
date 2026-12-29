package ship

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Request is a Ship's request, as far as the branch here has to follow it.
type Request struct {
	// Branch goes into Base, and Head is the newest commit of the request.
	Branch, Base, Head string
	// UpdateOf is the head that uam last asked the host to bring up to date with
	// Base, and Updated are the ones the host did.
	UpdateOf string
	Updated  []string
	// Accepted is the head whose commits of others the owner accepted.
	Accepted string
}

// Relation is how the branch here stands to the head of the request.
type Relation int

const (
	// Moved is a head that origin's branch does not have any more: the next read
	// of the request has the new one.
	Moved Relation = iota
	// Same is the same commit.
	Same
	// Foreign is a head with commits that are not this Thread's.
	Foreign
	// Unpushed is a branch with commits that the request does not have.
	Unpushed
	// Dropped is a branch with commits that the host left out as it updated the
	// request.
	Dropped
	// Behind is a branch that can go to the head and loses no commit.
	Behind
)

// Standing is what Follow found.
type Standing struct {
	Relation Relation
	// Here is the commit that is checked out here.
	Here string
	// Commits counts those of others (Foreign), or those left out (Dropped).
	Commits int
	// OnOrigin is set when origin's branch has the commits of an Unpushed one: the
	// host can still have to take them into the request.
	OnOrigin bool
	// Updated is set when the head of a Behind one is the host's update of UpdateOf.
	Updated bool
}

// Follow finds out how the branch here stands to the head of r. It brings the
// commits of the two branches from origin, but moves nothing here.
func (g *Git) Follow(r Request) (Standing, error) {
	is := Standing{Here: g.Head()}
	if g.err != nil {
		return Standing{}, g.err
	}
	if is.Here == r.Head {
		is.Relation = Same
		return is, nil
	}
	// The commits only: origin/<branch> stays what this checkout has seen,
	// which is what git push --force-with-lease goes by.
	if _, err := g.remote("fetch", "--no-tags", "--refmap=", "origin", "refs/heads/"+r.Branch); err != nil {
		return Standing{}, err
	}
	if !g.has(r.Head) {
		return is, g.err
	}
	theirs, err := g.theirs(r, is.Here)
	if err != nil {
		return Standing{}, err
	}
	switch {
	case theirs > 0:
		is.Relation, is.Commits = Foreign, theirs
	case g.ask("merge-base", "--is-ancestor", is.Here, r.Head):
		is.Relation = Behind
	case g.err != nil:
	case is.Here != r.UpdateOf:
		is.Relation = Unpushed
		is.OnOrigin = g.ask("merge-base", "--is-ancestor", is.Here, "FETCH_HEAD")
	default:
		is.Relation, is.Commits = g.rebase(r, is.Here)
		is.Updated = is.Relation == Behind
	}
	return is, g.err
}

// theirs counts the commits of the request's head that are not this Thread's.
// Its own are the ones this branch has or had, those the owner accepted, the
// base's, and what the host made of them when uam asked it to update the branch: a
// commit with the same patch, or a merge of the base that holds nothing but its two
// sides.
func (g *Git) theirs(r Request, here string) (int, error) {
	// HEAD also visits commits that the owner only looked at.
	if g.ask("merge-base", "--is-ancestor", r.Head, here) || slices.Contains(strings.Fields(g.out("reflog", "show", "--format=%H", "refs/heads/"+r.Branch)), r.Head) || g.err != nil {
		return 0, g.err
	}
	base := originRef(r.Base)
	if _, err := g.remote("fetch", "--no-tags", "origin", "+refs/heads/"+r.Base+":"+base); err != nil {
		return 0, err
	}
	args := append([]string{"rev-list", "--parents", r.Head, "--not", here, base}, r.Updated...)
	for _, known := range []string{r.UpdateOf, r.Accepted} {
		if known != "" {
			args = append(args, known)
		}
	}
	var commits [][]string
	fresh := map[string]bool{}
	for line := range strings.Lines(g.out(args...)) {
		if f := strings.Fields(line); len(f) > 0 {
			commits, fresh[f[0]] = append(commits, f), true
		}
	}
	if len(commits) == 0 || r.UpdateOf == "" {
		return len(commits), g.err
	}
	same := g.out("cherry", r.UpdateOf, r.Head)
	theirs := 0
	for _, c := range commits {
		switch {
		case len(c) == 2 && strings.Contains("\n"+same+"\n", "\n- "+c[0]+"\n"):
		case len(c) == 3 && !fresh[c[1]] && g.ask("merge-base", "--is-ancestor", c[2], base) && g.merges(c[1], c[2], c[0]):
		default:
			theirs++
		}
	}
	return theirs, g.err
}

// MergeDrivers selects the configured merge commands by name.
const MergeDrivers = "^merge\\..*\\.driver$"

// MergeTree asks git for a merge that can serve as proof of the contents.
// A custom driver can choose one side. Have git report a conflict instead
// when it needs that driver, so other files can still be checked as usual.
func MergeTree(drivers, a, b string) []string {
	var args []string
	for key := range strings.SplitSeq(drivers, "\x00") {
		if strings.Contains(key, "=") {
			return nil // git -c takes the first = as the end of the key
		}
		if key != "" {
			args = append(args, "-c", key+"=false")
		}
	}
	return append(args, "merge-tree", "--write-tree", a, b)
}

// merges reports whether a clean merge of a and b gives exactly the files of
// commit.
func (g *Git) merges(a, b, commit string) bool {
	drivers, _ := g.maybe("config", "-z", "--name-only", "--get-regexp", MergeDrivers)
	args := MergeTree(drivers, a, b)
	if args == nil {
		return false
	}
	said, clean := g.maybe(args...)
	tree, _, _ := strings.Cut(said, "\n")
	return clean && tree == g.out("rev-parse", "--verify", "--quiet", commit+"^{tree}")
}

// rebase checks both the patches and the resulting tree. git cherry
// ignores white space, which can change what a program does.
func (g *Git) rebase(r Request, here string) (Relation, int) {
	lost := strings.Count("\n"+g.out("cherry", r.Head, here), "\n+ ")
	merges := len(strings.Fields(g.out("rev-list", "--merges", r.Head+".."+here)))
	onto, ok := g.maybe("merge-base", r.Head, originRef(r.Base))
	if !ok || !g.merges(here, onto, r.Head) {
		// A merge has no patch of its own. Only the tree can show
		// whether the host kept its work.
		lost += merges
		if lost == 0 && r.Accepted != r.Head {
			return Foreign, 1
		}
	}
	if lost != 0 {
		return Dropped, lost
	}
	return Behind, 0
}

// Overwrites reports whether moving the checkout in the folder top from one commit
// to another would write a file where one is that git does not track here. git
// replaces an ignored one without a word. It is true too when git gave no answer.
func (g *Git) Overwrites(top, from, to string) bool {
	if g.err != nil {
		return true
	}
	out, ok := g.diff("diff", "--no-renames", "--name-only", "--diff-filter=A", "-z", from, to)
	if !ok || len(out) >= maxGitOutput {
		return true // a file past the end of the list would not be seen
	}
	for name := range strings.SplitSeq(strings.TrimSuffix(out, "\x00"), "\x00") {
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

// FetchCommit fetches the commit that origin's branch is at, and names it. It
// writes no ref, for a Ship of another worktree may fetch the same branch now.
func (g *Git) FetchCommit(branch string) (string, error) {
	ref := "refs/heads/" + branch
	out, err := g.remote("ls-remote", "--exit-code", "origin", ref)
	if err != nil {
		return "", err
	}
	if _, err := g.remote("fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ref); err != nil {
		return "", err
	}
	for line := range strings.Lines(out) {
		if f := strings.Fields(line); len(f) == 2 && f[1] == ref {
			return f[0], nil
		}
	}
	return "", fmt.Errorf("origin named no commit of %s", branch)
}
