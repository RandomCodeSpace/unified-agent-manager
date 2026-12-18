package web

import (
	"cmp"
	"maps"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A specs repo is one git repository that several Projects share, each in a
// folder of its own. The shell calls of a Thread are read for git commands
// that would reach past its own folder there. Like gitGuardToolUse it reads
// the command's text: it is a seatbelt, not a sandbox. A path built at run
// time, as with $(...) or a variable, and commands inside scripts are not
// seen; a folder or variable that an earlier command left in a shell that
// lives on between calls is not known either.

// specsGitRule is what one git command may take in a specs repo: options
// that must match exactly, options that take a value (the next word, or
// --name=value for a long one), and whether its other words are paths it
// changes, each of which must stay in the Thread's own folder.
type specsGitRule struct {
	flags, values []string
	paths         bool
}

// specsGitRules are the git commands allowed in a specs repo. Any other
// command, and any option not listed, including a shortened long option,
// is refused.
var specsGitRules = map[string]specsGitRule{
	"status":   {flags: []string{"-s", "--short", "-b", "--branch", "-sb", "--porcelain", "--porcelain=v1", "--porcelain=v2", "-uno", "--untracked-files=no"}},
	"diff":     {flags: []string{"--stat", "--cached", "--staged", "--name-only", "--name-status", "--no-color", "--check", "-w"}},
	"log":      {flags: []string{"--oneline", "--stat", "-p", "--name-only", "--name-status", "--no-color", "--graph", "--decorate"}, values: []string{"-n", "--max-count"}},
	"show":     {flags: []string{"--stat", "--name-only", "--name-status", "--oneline", "--no-color", "--no-patch", "-s"}},
	"ls-files": {flags: []string{"-m", "--modified", "-o", "--others", "-d", "--deleted", "-c", "--cached", "--exclude-standard"}},
	"blame":    {flags: []string{"-w", "-s"}, values: []string{"-L"}},
	"add":      {flags: []string{"-v", "--verbose", "-n", "--dry-run", "-f", "--force", "-N", "--intent-to-add"}, paths: true},
	"commit":   {flags: []string{"-s", "--signoff", "-q", "--quiet", "-v", "--verbose", "-n", "--no-verify", "-S"}, values: []string{"-m", "--message"}, paths: true},
	"rm":       {flags: []string{"-r", "--cached", "-f", "--force", "-q", "--quiet", "-n", "--dry-run"}, paths: true},
	"mv":       {flags: []string{"-f", "--force", "-n", "--dry-run", "-v", "--verbose", "-k"}, paths: true},
	"restore":  {flags: []string{"--staged", "-S", "--worktree", "-W", "-q", "--quiet"}, values: []string{"-s", "--source"}, paths: true},
}

// logCount is git log's -<number>.
var logCount = regexp.MustCompile(`^-[0-9]{1,6}$`)

// specsShell reads one shell call. dir is where the shell stands, "" once a
// cd went somewhere unknown; own is the Thread's folder in its specs repo,
// "" for none; repos are the specs repos of every Project. strict is a
// Thread whose Project has a specs repo. closed, for a strict Thread or a
// command that names or reaches a specs repo, allows only the shapes the
// guard fully models: git, cd, pushd and popd called directly or after a
// plain env NAME=value, with literal words, and no GIT_ variable. hasGit
// marks a script that contains git or an unreadable/dynamic command.
type specsShell struct {
	dir, own               string
	repos                  []string
	strict, closed, hasGit bool
}

// specsWrappers are the commands that run another command; around git, a
// shell, cd, env, export or an unreadable word they fail closed.
var specsWrappers = append(slices.Clone(shellWrappers), "find")

// specsCode are the commands whose words are code.
var specsCode = []string{"eval", "source", ".", "trap", "alias", "fc"}

// specsGitDeny refuses the shell calls of use that would reach past own in a
// specs repo: a cd into one, a git command run there anywhere but own, an
// option or command specsGitRules does not list, a changed path outside own,
// and git pointed there by --git-dir, --work-tree, -c core.worktree, env -C
// or a GIT_ variable. cd is followed through each command line. For a
// Thread whose Project has a specs repo, and for any command that reaches a
// specs repo, it fails closed (specsShell). dir is where the shell stands.
func specsGitDeny(use agentapi.ToolUse, dir, own string, repos []string) string {
	if len(repos) == 0 {
		return ""
	}
	command, _ := use.Args["command"].(string)
	if use.Tool == "write_bash" {
		input, _ := use.Args["input"].(string)
		command = strings.ReplaceAll(input, "{enter}", "\n")
	} else if permissionToolKind(use.Tool) != "shell" {
		return ""
	}
	sh := &specsShell{dir: resolvedPath(dir), own: own, repos: repos, strict: own != ""}
	sh.closed = sh.strict || slices.ContainsFunc(repos, func(r string) bool {
		return strings.Contains(command, r) || strings.Contains(command, filepath.Base(r))
	})
	return sh.script(command)
}

func (sh *specsShell) script(src string) string {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(src), "")
	if err != nil {
		if sh.closed || sh.tokenInRepo(src) {
			return "uam scope: uam cannot read this command, which touches a specs repo; run git there plainly with " + sh.use() + "."
		}
		return ""
	}
	sh.scan(f)
	deny := ""
	syntax.Walk(f, func(n syntax.Node) bool {
		switch x := n.(type) {
		case *syntax.FuncDecl:
			if sh.closed || sh.hasGit {
				deny = "uam scope: no shell functions in a command that touches a specs repo; run git plainly with " + sh.use() + "."
			}
		case *syntax.TimeClause:
			if x.Stmt != nil && (sh.closed || sh.hasGit) && stmtHasGuarded(x.Stmt) {
				deny = "uam scope: time around git, a shell or cd in a command that touches a specs repo; run git there plainly with " + sh.use() + "."
			}
		case *syntax.DeclClause:
			for _, a := range x.Args {
				if deny == "" {
					deny = sh.declAssign(a)
				}
			}
		case *syntax.CallExpr:
			words, lits := callWords(x.Args)
			for _, a := range x.Assigns {
				if deny == "" && a.Name != nil {
					deny = sh.assign(a.Name.Value, a.Value)
				}
			}
			if deny == "" {
				deny = sh.call(words, lits)
			}
		}
		return deny == ""
	})
	return deny
}

func callWords(args []*syntax.Word) ([]string, []bool) {
	words, lits := make([]string, len(args)), make([]bool, len(args))
	for i, w := range args {
		words[i], lits[i] = literalWord(w)
	}
	return words, lits
}

// scan inspects f once before walking it: any literal path token that
// resolves into a specs repo (including through a symlink alias) closes the
// shell, and any git, unreadable command, eval or nested shell -c sets hasGit.
func (sh *specsShell) scan(f *syntax.File) {
	syntax.Walk(f, func(n syntax.Node) bool {
		switch x := n.(type) {
		case *syntax.DeclClause:
			if !sh.closed {
				for _, a := range x.Args {
					if a.Value != nil {
						if v, ok := literalWord(a.Value); ok && sh.tokenInRepo(v) {
							sh.closed = true
							break
						}
					}
				}
			}
		case *syntax.CallExpr:
			if !sh.closed {
				for _, a := range x.Assigns {
					if a.Value != nil {
						if v, ok := literalWord(a.Value); ok && sh.tokenInRepo(v) {
							sh.closed = true
							break
						}
					}
				}
			}
			words, lits := callWords(x.Args)
			if !sh.closed {
				for i, w := range words {
					if lits[i] && sh.tokenInRepo(w) {
						sh.closed = true
						break
					}
				}
			}
			if !sh.hasGit && len(words) > 0 {
				b := path.Base(words[0])
				if !lits[0] || slices.ContainsFunc(words, isGitWord) || b == "eval" || slices.Contains(shellNames, b) {
					sh.hasGit = true
				} else if _, ok := nestedShellC(words, lits); ok {
					sh.hasGit = true
				}
			}
		}
		return true
	})
}

// tokenInRepo reports whether text, or a path-like token inside it, resolves
// into one of sh.repos by path or file identity.
func (sh *specsShell) tokenInRepo(text string) bool {
	if !strings.ContainsAny(text, "/~") {
		return false
	}
	check := func(cand string) bool {
		cand = strings.Trim(cand, "\"';()&|")
		if cand == "" || !strings.ContainsAny(cand, "/~") {
			return false
		}
		return sh.inRepo(sh.at(sh.dir, cand))
	}
	for _, field := range strings.Fields(text) {
		if check(field) {
			return true
		}
		if _, rhs, ok := strings.Cut(field, "="); ok && check(rhs) {
			return true
		}
	}
	return false
}

// scriptMayRunGit reports whether an inner shell script (from sh -c or eval)
// fails to parse, runs git, nests another shell or eval, runs an unreadable
// command, or references a specs repo.
func (sh *specsShell) scriptMayRunGit(src string) bool {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(src), "")
	if err != nil {
		return true
	}
	inner := specsShell{dir: sh.dir, repos: sh.repos}
	inner.scan(f)
	return inner.closed || inner.hasGit
}

func isGitWord(w string) bool { return path.Base(w) == "git" }

func isGuardedWord(w string, lit bool) bool {
	if !lit {
		return true
	}
	b := path.Base(w)
	switch b {
	case "git", "cd", "pushd", "popd", "env", "export", "declare", "typeset", "local", "readonly":
		return true
	}
	return slices.Contains(shellNames, b) || slices.Contains(specsCode, b) || slices.Contains(specsWrappers, b)
}

func isDirectDangerWord(w string, lit bool) bool {
	if !lit {
		return false
	}
	b := path.Base(w)
	return b == "git" || b == "eval" || slices.Contains(shellNames, b) || w == "-S" || strings.HasPrefix(w, "--split-string")
}

func stmtHasGuarded(s *syntax.Stmt) bool {
	found := false
	syntax.Walk(s, func(n syntax.Node) bool {
		if x, ok := n.(*syntax.CallExpr); ok && len(x.Args) > 0 {
			w, lit := literalWord(x.Args[0])
			if isGuardedWord(w, lit) {
				found = true
			}
		}
		return !found
	})
	return found
}

// shellHasC reports whether a shell invocation words (starting with sh/bash/...)
// passes -c (including bundled like -lc) or an unreadable option before its
// arguments, and the index of the script word if known (else -1).
func shellHasC(words []string, lits []bool) (int, bool) {
	if len(words) == 0 || !lits[0] || !slices.Contains(shellNames, path.Base(words[0])) {
		return -1, false
	}
	if i := shellScriptAt(words); i > 0 {
		return i, true
	}
	for i := 1; i < len(words); i++ {
		if !lits[i] {
			return -1, true
		}
		if !strings.HasPrefix(words[i], "-") && !strings.HasPrefix(words[i], "+") {
			break
		}
	}
	return -1, false
}

// flockHasC reports whether a flock invocation passes -c/--command to run a
// shell command string, and the index of the script word if literal (else -1).
func flockHasC(words []string, lits []bool) (int, bool) {
	if len(words) == 0 || !lits[0] || path.Base(words[0]) != "flock" {
		return -1, false
	}
	next, script := wrapperCommandAt(words)
	if script > 0 {
		if !lits[script] {
			return -1, true
		}
		return script, true
	}
	if next >= len(words) && slices.ContainsFunc(words[1:], func(w string) bool { return w == "-c" || w == "--command" }) {
		return -1, true
	}
	return -1, false
}

// nestedShellC finds sh/bash -c or flock <file> -c at any position in words
// and returns the index of its script word (-1 when unreadable or missing)
// and whether one was found.
func nestedShellC(words []string, lits []bool) (int, bool) {
	for i := range words {
		if idx, ok := shellHasC(words[i:], lits[i:]); ok {
			if idx >= 0 {
				return i + idx, true
			}
			return -1, true
		}
		if idx, ok := flockHasC(words[i:], lits[i:]); ok {
			if idx >= 0 {
				return i + idx, true
			}
			return -1, true
		}
	}
	return -1, false
}

// literalWord is w's text and whether it is plain text the shell does not
// change: quoting is read, but an expansion, a glob or a brace is not.
func literalWord(w *syntax.Word) (string, bool) {
	var b strings.Builder
	for _, part := range w.Parts {
		switch p := part.(type) {
		case *syntax.Lit:
			if strings.ContainsAny(p.Value, "*?[{") {
				return "", false
			}
			b.WriteString(shellUnescape(p.Value, ""))
		case *syntax.SglQuoted:
			b.WriteString(sglQuoted(p))
		case *syntax.DblQuoted:
			for _, q := range p.Parts {
				lit, ok := q.(*syntax.Lit)
				if !ok {
					return "", false
				}
				b.WriteString(shellUnescape(lit.Value, "$`\"\\"))
			}
		default:
			return "", false
		}
	}
	return b.String(), true
}

// at is value read from base, links resolved, with ~ as the home folder;
// "" when it cannot be known.
func (sh *specsShell) at(base, value string) string {
	if value == "" {
		return ""
	}
	if rest, ok := strings.CutPrefix(value, "~"); ok {
		home, err := os.UserHomeDir()
		if err != nil || rest != "" && rest[0] != '/' {
			return ""
		}
		return resolvedPath(home + rest)
	}
	if !filepath.IsAbs(value) && base == "" {
		return ""
	}
	return resolvedPath(rawJoin(base, value))
}

func (sh *specsShell) inRepo(p string) bool { return p != "" && inSpecsRepo(p, sh.repos) }

func (sh *specsShell) use() string { return "git -C " + cmp.Or(sh.own, "<folder>") }

// declAssign checks one argument of export, declare, typeset, local or readonly,
// including quoted or dynamic naked forms like export "GIT_DIR=..." or export "$X".
func (sh *specsShell) declAssign(a *syntax.Assign) string {
	if a.Name != nil {
		return sh.assign(a.Name.Value, a.Value)
	}
	if a.Value == nil {
		return ""
	}
	w, ok := literalWord(a.Value)
	if !ok {
		if sh.closed || sh.hasGit {
			return "uam scope: uam cannot read that export; run git plainly with " + sh.use() + "."
		}
		return ""
	}
	if strings.HasPrefix(w, "-") || strings.HasPrefix(w, "+") {
		return ""
	}
	name, val, hasEq := strings.Cut(w, "=")
	return sh.checkGitVar(name, val, hasEq, true)
}

// assign refuses a GIT_ variable set or exported: any in a closed shell or
// when git runs in the script, else one that points into a specs repo.
func (sh *specsShell) assign(name string, value *syntax.Word) string {
	if value == nil {
		return sh.checkGitVar(name, "", false, true)
	}
	v, ok := literalWord(value)
	return sh.checkGitVar(name, v, true, ok)
}

func (sh *specsShell) checkGitVar(name, val string, hasVal, lit bool) string {
	if !strings.HasPrefix(name, "GIT_") {
		return ""
	}
	if sh.closed || sh.hasGit {
		return "uam scope: do not set " + name + " here; a specs repo is near, so run git plainly with " + sh.use() + "."
	}
	if hasVal && (!lit || sh.inRepo(sh.at(sh.dir, val))) {
		return "uam scope: " + name + " may not point into a specs repo; use " + sh.use() + "."
	}
	return ""
}

// call reads one command's words; lits says which are plain text.
func (sh *specsShell) call(words []string, lits []bool) string {
	if len(words) == 0 {
		return ""
	}
	refuse := func(what string) string {
		return "uam scope: " + what + " in a command that touches a specs repo; run git there plainly with " + sh.use() + "."
	}
	if !lits[0] {
		if sh.closed || sh.hasGit {
			return refuse("uam cannot tell which command runs")
		}
		return ""
	}
	if scriptIdx, ok := nestedShellC(words, lits); ok {
		if sh.closed || scriptIdx < 0 || !lits[scriptIdx] || sh.scriptMayRunGit(words[scriptIdx]) {
			return refuse("a nested shell -c")
		}
	}
	name := path.Base(words[0])
	switch name {
	case "cd", "pushd":
		return sh.cd(words, lits)
	case "popd":
		sh.dir = ""
		return ""
	case "env":
		return sh.envCall(words, lits)
	case "git":
		return sh.git(words, lits, sh.dir)
	}
	if next, _ := wrapperCommandAt(words); next > 0 {
		if slices.Contains(lits[1:min(next, len(lits))], false) {
			if sh.closed || sh.hasGit {
				return refuse(name + " around git, a shell or cd")
			}
			return ""
		}
		if next >= len(words) {
			return ""
		}
		return sh.call(words[next:], lits[next:])
	}
	switch {
	case slices.Contains(specsCode, name):
		if sh.closed {
			return refuse(name)
		}
		if name == "eval" {
			if slices.Contains(lits[1:], false) || sh.scriptMayRunGit(strings.Join(words[1:], " ")) {
				return refuse(name)
			}
		} else if sh.hasGit {
			return refuse(name)
		}
	case slices.Contains(shellNames, name):
		if sh.closed {
			return refuse("a nested " + name)
		}
	case slices.Contains(specsWrappers, name):
		for i := 1; i < len(words); i++ {
			if (sh.closed || sh.hasGit) && isGuardedWord(words[i], lits[i]) || isDirectDangerWord(words[i], lits[i]) {
				return refuse(name + " around git, a shell or cd")
			}
		}
	default:
		if gitIdx := slices.IndexFunc(words, isGitWord); gitIdx > 0 {
			if slices.Contains(lits[:gitIdx], false) || sh.closed && slices.Contains(lits, false) {
				return refuse("a word uam cannot read")
			}
		}
	}
	return ""
}

// cd follows a cd or pushd to a plain folder; any other leaves the folder
// unknown. A cd into a specs repo is refused.
func (sh *specsShell) cd(words []string, lits []bool) string {
	target, known, opts := "~", true, true
	for i := 1; i < len(words); i++ {
		switch {
		case !lits[i]:
			known = false
		case opts && words[i] == "--":
			opts = false
			continue
		case opts && (words[i] == "-P" || words[i] == "-L"):
			continue
		case opts && (strings.HasPrefix(words[i], "-") || strings.HasPrefix(words[i], "+")):
			known = false
		default:
			target = words[i]
		}
		break
	}
	if !known {
		sh.dir = ""
		return ""
	}
	sh.dir = sh.at(sh.dir, target)
	if sh.inRepo(sh.dir) {
		return "uam scope: do not cd into a specs repo; run git there with " + sh.use() + "."
	}
	return ""
}

// envCall reads an env command. In a closed shell, only plain env NAME=value...
// with literal words, no options, no GIT_ name and no second env is allowed.
// Outside a closed shell, plain -C/--chdir to a literal folder outside every
// specs repo is also allowed; bundled flags, -S, chained env, GIT_ with git
// and unreadable words before git fail closed.
func (sh *specsShell) envCall(words []string, lits []bool) string {
	cwd, i := sh.dir, 1
	for ; i < len(words); i++ {
		if !lits[i] {
			if sh.closed || sh.hasGit {
				return "uam scope: env takes only plain words before git; run git plainly with " + sh.use() + "."
			}
			return ""
		}
		w := words[i]
		if strings.HasPrefix(w, "-") {
			if sh.closed {
				return "uam scope: env takes no options in a command that touches a specs repo; run git there plainly with " + sh.use() + "."
			}
			var dir string
			switch {
			case w == "-C" || w == "--chdir":
				if i+1 >= len(words) || !lits[i+1] {
					return "uam scope: env " + w + " needs a plain folder; run git plainly with " + sh.use() + "."
				}
				i++
				dir = words[i]
			case strings.HasPrefix(w, "--chdir="):
				dir = strings.TrimPrefix(w, "--chdir=")
			default:
				if sh.hasGit || w == "-S" || strings.HasPrefix(w, "--split-string") || (len(w) > 1 && w[1] != '-' && strings.ContainsAny(w[1:], "SC")) {
					return "uam scope: env " + w + " is not allowed before git; run git plainly with " + sh.use() + "."
				}
				for j := i + 1; j < len(words); j++ {
					if isGuardedWord(words[j], lits[j]) {
						return "uam scope: env " + w + " is not allowed here; run git plainly with " + sh.use() + "."
					}
				}
				return ""
			}
			cwd = sh.at(cwd, dir)
			if cwd == "" || sh.inRepo(cwd) {
				return "uam scope: env " + w + " may not point into a specs repo; use " + sh.use() + "."
			}
			continue
		}
		name, val, assign := strings.Cut(w, "=")
		if !assign {
			break
		}
		if strings.HasPrefix(name, "GIT_") {
			if sh.closed || sh.hasGit || sh.inRepo(sh.at(cwd, val)) {
				return "uam scope: do not set " + name + " here; a specs repo is near, so run git plainly with " + sh.use() + "."
			}
		}
	}
	if i == len(words) {
		return ""
	}
	if path.Base(words[i]) == "env" {
		return "uam scope: no env inside env in a command that touches a specs repo; run git there plainly with " + sh.use() + "."
	}
	sub := *sh
	sub.dir = cwd
	return sub.call(words[i:], lits[i:])
}

// git reads a git command that runs in cwd, "" when unknown.
func (sh *specsShell) git(words []string, lits []bool, cwd string) string {
	type gitPathCheck struct{ flag, value string }
	var checks []gitPathCheck
	other, i := "", 1
	for ; i < len(words) && (!lits[i] || strings.HasPrefix(words[i], "-")); i++ {
		if !lits[i] {
			return "uam scope: a git word uam cannot read in a command that touches a specs repo; run git there plainly with " + sh.use() + "."
		}
		flag, value, inline := strings.Cut(words[i], "=")
		if !inline && gitGlobalTakesValue(flag) && i+1 < len(words) {
			i++
			if !lits[i] {
				return "uam scope: name the value of git " + flag + " as plain text."
			}
			value = words[i]
		}
		switch {
		case flag == "-C":
			if value == "" {
				return "uam scope: name the folder of git -C as plain text."
			}
			cwd = sh.at(cwd, value)
		case sh.closed && flag != "--no-pager" && flag != "-P":
			return "uam scope: in a command that touches a specs repo, git takes no option before its command but -C, not " + flag + "."
		case flag == "--git-dir" || flag == "--work-tree":
			checks = append(checks, gitPathCheck{flag, value})
			other = flag
		case flag == "-c":
			if key, v, ok := strings.Cut(value, "="); ok && strings.EqualFold(key, "core.worktree") {
				checks = append(checks, gitPathCheck{"-c core.worktree", v})
			}
			other = flag
		case flag == "--config-env":
			if key, _, ok := strings.Cut(value, "="); ok && strings.EqualFold(key, "core.worktree") {
				return "uam scope: git --config-env core.worktree may not point into a specs repo."
			}
			other = flag
		case flag != "--no-pager" && flag != "-P":
			other = flag
		}
	}
	if cwd == "" {
		return "uam scope: after that cd, uam cannot tell whether git runs in a specs repo; run it with " + sh.use() + " or an absolute -C."
	}
	for _, c := range checks {
		if c.value == "" || sh.inRepo(sh.at(cwd, c.value)) {
			return "uam scope: git " + c.flag + " may not point into a specs repo; use " + sh.use() + "."
		}
	}
	if !sh.inRepo(cwd) {
		return ""
	}
	switch {
	case sh.own == "":
		return "uam scope: " + cwd + " is in a specs repo this Project does not use; leave it to the Projects that do."
	case !withinAt(sh.own, cwd):
		return "uam scope: " + cwd + " is in the specs repo but outside this Project's folder there; run git with -C " + sh.own + "."
	case other != "":
		return "uam scope: in the specs repo, run git with -C " + sh.own + " and no other option before the command, not " + other + "."
	case slices.Contains(lits[i:], false):
		return "uam scope: a git word uam cannot read in the specs repo; run git there plainly with " + sh.use() + "."
	case i >= len(words):
		return ""
	}
	return specsGitArgs(words[i], words[i+1:], sh.own)
}

// specsGitArgs refuses git sub with args in the specs folder own: a command
// or option specsGitRules does not list, and for a command that changes
// paths, a path that is not relative and inside own, or none at all.
func specsGitArgs(sub string, args []string, own string) string {
	rule, ok := specsGitRules[sub]
	if !ok {
		names := slices.Sorted(maps.Keys(specsGitRules))
		return "uam scope: in the specs repo, which other Projects share, git runs only " + strings.Join(names, ", ") + ". Ask the owner for anything else."
	}
	deny := func(what string) string {
		return "uam scope: in the specs repo, git " + sub + " " + what + ". Use only its listed options and name each path inside " + own + ", as in git -C " + own + " " + sub + " -- specs/."
	}
	paths, options := 0, true
	for j := 0; j < len(args); j++ {
		a := args[j]
		switch {
		case options && a == "--":
			options = false
		case options && strings.HasPrefix(a, "-") && a != "-":
			name, _, inline := strings.Cut(a, "=")
			switch {
			case slices.Contains(rule.flags, a), sub == "log" && logCount.MatchString(a):
			case inline && strings.HasPrefix(name, "--") && slices.Contains(rule.values, name):
			case !inline && slices.Contains(rule.values, a) && j+1 < len(args):
				j++
			default:
				return deny("may not use " + a)
			}
		case rule.paths:
			if strings.HasPrefix(a, ":") || !filepath.IsLocal(a) {
				return deny("may not name " + a)
			}
			paths++
		}
	}
	if rule.paths && paths == 0 {
		return deny("names no path")
	}
	return ""
}
