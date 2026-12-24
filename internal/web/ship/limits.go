package ship

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/shell"
)

// Limits is what a Ship's click allows: its repository on the host, its branch, its
// base, the Thread's folder, and the folder a command runs in, which has to be that
// or a folder of the same repository below it.
type Limits struct{ Repo, Branch, Base, Folder, Cwd string }

// Allow reports whether command does nothing but commit, push the branch to
// origin by name and without force, and open its request into the base. Text
// the shell computes, a redirect, a variable, another program or an option not
// listed here makes it false, and the owner is asked as usual.
func (l Limits) Allow(command string) bool {
	if !l.inRepository() {
		return false
	}
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	return err == nil && len(f.Stmts) > 0 && !slices.ContainsFunc(f.Stmts, func(st *syntax.Stmt) bool { return !l.statement(st) })
}

// inRepository reports whether Cwd, its links resolved, is the Thread's folder
// or below it with no other repository on the way: there git add, commit and
// push are of that one, and its origin is another address.
func (l Limits) inRepository() bool {
	dir, err := filepath.EvalSymlinks(l.Cwd)
	if err != nil {
		return false
	}
	folder, err := filepath.EvalSymlinks(l.Folder)
	if err != nil || !filepath.IsAbs(dir) || !feature.InDir(folder, dir) {
		return false
	}
	for ; dir != folder; dir = filepath.Dir(dir) {
		// A bare one has no .git; git finds it by its HEAD.
		for _, mark := range []string{".git", "HEAD"} {
			if _, err := os.Lstat(filepath.Join(dir, mark)); !errors.Is(err, fs.ErrNotExist) {
				return false
			}
		}
	}
	return true
}

func (l Limits) statement(st *syntax.Stmt) bool {
	if st == nil || st.Background || st.Coprocess || st.Negated || len(st.Redirs) > 0 {
		return false
	}
	switch c := st.Cmd.(type) {
	case *syntax.BinaryCmd:
		return c.Op == syntax.AndStmt && l.statement(c.X) && l.statement(c.Y)
	case *syntax.CallExpr:
		words := make([]string, len(c.Args))
		for i, w := range c.Args {
			word, ok := shell.Plain(w)
			if !ok {
				return false
			}
			words[i] = word
		}
		return len(words) >= 2 && (len(c.Assigns) == 0 || markedCommit(c.Assigns, words)) && l.call(words)
	}
	return false
}

// markedCommit reports whether assigns before the call words is what uam itself
// puts before a git commit of a GitLab branch (markGitLabCommits). It names the
// commit in the branch's reflog, and changes nothing that git does.
func markedCommit(assigns []*syntax.Assign, words []string) bool {
	a := assigns[0]
	if len(assigns) != 1 || words[0] != "git" || words[1] != "commit" || a.Name == nil || a.Name.Value != "GIT_REFLOG_ACTION" || a.Append || a.Index != nil || a.Value == nil {
		return false
	}
	mark, ok := shell.Plain(a.Value)
	return ok && strings.HasPrefix(mark, feature.CommitMark)
}

func (l Limits) call(words []string) bool {
	text := func(string) bool { return true }
	is := func(want string) func(string) bool { return func(v string) bool { return v == want } }
	args := words[2:]
	switch words[0] + " " + words[1] {
	case "git add":
		_, _, ok := onlyFlags(args, nil, "-A", "--all", "-u", "--update", "-v")
		return ok
	case "git commit":
		// Its message, and nothing that reads another file or commit.
		_, _, ok := onlyFlags(args, map[string]func(string) bool{"-m": text, "--message": text, "-am": text}, "-a", "--all", "-s", "--signoff", "-S", "--gpg-sign", "-q", "--quiet")
		return ok
	case "git push":
		rest, _, ok := onlyFlags(args, nil, "-u", "--set-upstream", "-q", "--quiet")
		return ok && len(rest) == 2 && rest[0] == "origin" && slices.Contains([]string{l.Branch, "HEAD:" + l.Branch, "HEAD:refs/heads/" + l.Branch, l.Branch + ":" + l.Branch}, rest[1])
	}
	if len(args) == 0 || args[0] != "create" {
		return false
	}
	var flags map[string]func(string) bool
	var bare, into, from []string
	switch words[0] + " " + words[1] {
	case "gh pr":
		into, from = []string{"--base", "-B"}, []string{"--head", "-H"}
		// No --body-file: the file can be one that git leaves out of the
		// repository, and the text of a request is read by others.
		flags = map[string]func(string) bool{"--title": text, "-t": text, "--body": text, "-b": text}
		bare = []string{"--fill", "-f", "--fill-first", "--fill-verbose"}
	case "glab mr":
		into, from = []string{"--target-branch", "-b"}, []string{"--source-branch", "-s"}
		flags = map[string]func(string) bool{"--title": text, "-t": text, "--description": text, "-d": text}
		bare = []string{"--fill", "-f", "--yes", "-y", "--no-editor", "--squash-before-merge", "--remove-source-branch"}
	default:
		return false
	}
	for _, name := range into {
		flags[name] = is(l.Base)
	}
	for _, name := range from {
		flags[name] = is(l.Branch)
	}
	origin := []string{"--repo", "-R"}
	for _, name := range origin {
		flags[name] = is(l.Repo)
	}
	rest, given, ok := onlyFlags(args[1:], flags, bare...)
	// The repository and both branches by name: what the program would pick
	// instead can be the one a fork came from, another folder's branch or another
	// base.
	has := func(names []string) bool {
		return slices.ContainsFunc(names, func(n string) bool { return slices.Contains(given, n) })
	}
	return ok && len(rest) == 0 && l.Repo != "" && has(origin) && has(into) && has(from)
}

// onlyFlags splits args into the options given and the rest, and reports
// whether every option is a listed one: values' take a value it accepts, as
// the next word or after "=", bare ones none. After "--" all is the rest.
func onlyFlags(args []string, values map[string]func(string) bool, bare ...string) (rest, given []string, ok bool) {
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			return append(rest, args[i+1:]...), given, true
		}
		name, value, inline := strings.Cut(args[i], "=")
		accept := values[name]
		switch {
		case !strings.HasPrefix(args[i], "-"):
			rest = append(rest, args[i])
			continue
		case slices.Contains(bare, args[i]):
		case accept == nil:
			return nil, nil, false
		case !inline:
			if i++; i >= len(args) || !accept(args[i]) {
				return nil, nil, false
			}
		case !accept(value):
			return nil, nil, false
		}
		given = append(given, name)
	}
	return rest, given, true
}
