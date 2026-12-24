package ship

import (
	"fmt"
	"strings"
)

// maxGitOutput bounds what a git command of a Ship may say.
const maxGitOutput = 1 << 20

// Git asks git about a Ship's branch. A read that did not run, was ended, or
// failed says nothing about the branch, so it is neither a yes nor a no: the first
// one is kept (Err) and no other read runs. The caller uses nothing it read then,
// and asks again later with a new Git. A command that asks origin and fails is
// not kept: the method that made it gives back the error, and can be called again.
type Git struct {
	read   func(limit int, args ...string) (out []byte, code int, message string, err error)
	remote func(args ...string) (string, error)
	err    error
}

// NewGit is a Git for the repository that read and remote run in. read runs a
// command that changes nothing, and keeps limit bytes of its output. message is
// what git said of a failure, short and safe to show; err is set when git did not
// run to its end. remote runs a command that asks origin or fetches from it.
func NewGit(read func(limit int, args ...string) (out []byte, code int, message string, err error), remote func(args ...string) (string, error)) *Git {
	return &Git{read: read, remote: remote}
}

// Err is why a read gave no answer, nil while git answers.
func (g *Git) Err() error { return g.err }

// Branch is the branch that is checked out, "" for none.
func (g *Git) Branch() string {
	head, _ := g.maybe("symbolic-ref", "--quiet", "--short", "HEAD")
	return head
}

// Head is the commit that is checked out.
func (g *Git) Head() string { return g.out("rev-parse", "HEAD") }

// HasBase reports whether origin has the branch base, as far as is known here.
func (g *Git) HasBase(base string) bool { return g.has(originRef(base)) }

// HasWork reports whether the branch here has a commit that origin's base does
// not have.
func (g *Git) HasWork(base string) bool {
	return g.out("rev-list", "--count", originRef(base)+"..HEAD") != "0"
}

// InCommit reports whether commit is here and has all of the branch's commits.
func (g *Git) InCommit(commit string) bool {
	return g.has(commit) && g.ask("merge-base", "--is-ancestor", "HEAD", commit)
}

func originRef(branch string) string { return "refs/remotes/origin/" + branch }

// maybe is what git said, and whether it did not answer with a plain no
// (exit 1).
func (g *Git) maybe(args ...string) (string, bool) {
	if g.err != nil {
		return "", false
	}
	out, code, message, err := g.read(maxGitOutput, args...)
	switch {
	case err != nil:
		g.err = err
	case len(out) >= maxGitOutput:
		g.err = fmt.Errorf("git %s said too much", args[0])
	case code == 0:
		return strings.TrimSpace(string(out)), true
	case code != 1:
		g.err = fmt.Errorf("git %s ended with %d: %s", args[0], code, message)
	}
	return "", false
}

// ask is git's answer to a question of yes or no.
func (g *Git) ask(args ...string) bool {
	_, yes := g.maybe(args...)
	return yes
}

// out is what git said where a no is no answer.
func (g *Git) out(args ...string) string {
	out, ok := g.maybe(args...)
	if !ok && g.err == nil {
		g.err = fmt.Errorf("git %s failed", args[0])
	}
	return out
}

// has reports whether the repository here has the commit, or the branch.
func (g *Git) has(commit string) bool {
	return g.ask("rev-parse", "--verify", "--quiet", commit+"^{commit}")
}

// diff is the output of a git diff with args, cut at maxGitOutput bytes, and
// whether it ran. No command failed before it.
func (g *Git) diff(args ...string) (string, bool) {
	out, code, message, err := g.read(maxGitOutput, args...)
	if err == nil && code != 0 {
		err = fmt.Errorf("git diff ended with %d: %s", code, message)
	}
	g.err = err
	return string(out), err == nil
}
