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
// "" for none; repos are the specs repos of every Project. strict, for a
// Thread whose Project has a specs repo, refuses every GIT_ variable, git
// -c, --git-dir and --work-tree, and env -C or GIT_ assignments around git.
type specsShell struct {
	dir, own string
	repos    []string
	strict   bool
}

// specsGitDeny refuses the shell calls of use that would reach past own in a
// specs repo: a cd into one, a git command run there anywhere but own, an
// option or command specsGitRules does not list, a changed path outside own,
// and git pointed there by --git-dir, --work-tree, -c core.worktree, env -C
// or a GIT_ variable. cd is followed through each command line. dir is
// where the shell stands.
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
	return sh.script(command, 2)
}

func (sh *specsShell) script(src string, depth int) string {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(src), "")
	if err != nil {
		return ""
	}
	deny := ""
	syntax.Walk(f, func(n syntax.Node) bool {
		switch x := n.(type) {
		case *syntax.DeclClause:
			for _, a := range x.Args {
				if deny == "" {
					deny = sh.assign(a.Name, a.Value)
				}
			}
		case *syntax.CallExpr:
			for _, a := range x.Assigns {
				if deny == "" {
					deny = sh.assign(a.Name, a.Value)
				}
			}
			if deny == "" {
				words := make([]string, len(x.Args))
				for i, w := range x.Args {
					words[i] = glabLiteral(w.Parts)
				}
				deny = sh.call(words, depth)
			}
		}
		return deny == ""
	})
	return deny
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

// assign refuses a GIT_ variable set or exported: any, for a strict shell,
// else one that points into a specs repo.
func (sh *specsShell) assign(name *syntax.Lit, value *syntax.Word) string {
	if name == nil || !strings.HasPrefix(name.Value, "GIT_") {
		return ""
	}
	if sh.strict {
		return "uam scope: this Project keeps its specs in a specs repo, so its Threads do not set " + name.Value + "; use " + sh.use() + "."
	}
	if value != nil && sh.inRepo(sh.at(sh.dir, glabLiteral(value.Parts))) {
		return "uam scope: " + name.Value + " may not point into a specs repo; use " + sh.use() + "."
	}
	return ""
}

// call reads one command's words.
func (sh *specsShell) call(words []string, depth int) string {
	if len(words) == 0 {
		return ""
	}
	switch path.Base(words[0]) {
	case "cd", "pushd":
		target := "~"
		for _, w := range words[1:] {
			if !strings.HasPrefix(w, "-") || w == "-" {
				target = w
				break
			}
		}
		if target == "-" {
			sh.dir = ""
			return ""
		}
		sh.dir = sh.at(sh.dir, target)
		if sh.inRepo(sh.dir) {
			return "uam scope: do not cd into a specs repo; run git there with " + sh.use() + "."
		}
		return ""
	case "popd":
		sh.dir = ""
		return ""
	}
	if i := shellScriptAt(words); i > 0 && depth > 0 {
		inner := *sh
		return inner.script(words[i], depth-1)
	}
	git := unwrapShellCall(words)
	isGit := len(git) > 0 && path.Base(git[0]) == "git"
	prefix := words
	if isGit {
		prefix = words[:len(words)-len(git)]
	}
	envDir, deny := sh.env(prefix, isGit)
	if deny != "" || !isGit {
		return deny
	}
	cwd := sh.dir
	if envDir != "" {
		cwd = sh.at(cwd, envDir)
	}
	return sh.git(git, cwd)
}

// env reads the env command among prefix, the words up to the git command
// a wrapper runs, or all of them for another command: its -C folder, and a
// refusal for a GIT_ assignment or, for a strict shell running git, any -C.
func (sh *specsShell) env(prefix []string, git bool) (string, string) {
	at := slices.IndexFunc(prefix, func(w string) bool { return path.Base(w) == "env" })
	if at < 0 {
		return "", ""
	}
	dir := ""
scan:
	for i := at + 1; i < len(prefix); i++ {
		w := prefix[i]
		name, value, assign := strings.Cut(w, "=")
		switch {
		case w == "-C" || w == "--chdir":
			if i+1 < len(prefix) {
				i++
				dir = prefix[i]
			}
		case strings.HasPrefix(w, "--chdir="):
			dir = strings.TrimPrefix(w, "--chdir=")
		case strings.HasPrefix(w, "-C"):
			dir = w[2:]
		case w == "-u" || w == "--unset":
			i++
		case assign && !strings.HasPrefix(w, "-") && strings.HasPrefix(name, "GIT_"):
			if sh.strict {
				return "", "uam scope: this Project keeps its specs in a specs repo, so its Threads do not set " + name + "; use " + sh.use() + "."
			}
			if sh.inRepo(sh.at(sh.dir, value)) {
				return "", "uam scope: " + name + " may not point into a specs repo; use " + sh.use() + "."
			}
		case !assign && !strings.HasPrefix(w, "-"):
			break scan
		}
	}
	if dir != "" && git && sh.strict {
		return "", "uam scope: run git with " + sh.use() + ", not env -C."
	}
	return dir, ""
}

// git reads a git command that runs in cwd, "" when unknown.
func (sh *specsShell) git(words []string, cwd string) string {
	other, i := "", 1
	for ; i < len(words) && strings.HasPrefix(words[i], "-"); i++ {
		flag, value, inline := strings.Cut(words[i], "=")
		if !inline && gitGlobalTakesValue(flag) && i+1 < len(words) {
			i++
			value = words[i]
		}
		switch {
		case flag == "-C":
			if value == "" && sh.strict {
				return "uam scope: name the folder of git -C as plain text."
			}
			cwd = sh.at(cwd, value)
		case sh.strict && (flag == "-c" || flag == "--git-dir" || flag == "--work-tree" || flag == "--config-env"):
			return "uam scope: this Project keeps its specs in a specs repo, so its Threads run git without " + flag + "."
		case flag == "--git-dir" || flag == "--work-tree":
			if sh.inRepo(sh.at(cwd, value)) {
				return "uam scope: git " + flag + " may not point into a specs repo; use " + sh.use() + "."
			}
			other = flag
		case flag == "-c":
			if key, v, ok := strings.Cut(value, "="); ok && strings.EqualFold(key, "core.worktree") && sh.inRepo(sh.at(cwd, v)) {
				return "uam scope: git -c core.worktree may not point into a specs repo."
			}
			other = flag
		case flag != "--no-pager" && flag != "-P":
			other = flag
		}
	}
	if cwd == "" {
		return "uam scope: after that cd, uam cannot tell whether git runs in a specs repo; run it with " + sh.use() + " or an absolute -C."
	}
	if !sh.inRepo(cwd) {
		return ""
	}
	switch {
	case sh.own == "":
		return "uam scope: " + cwd + " is in a specs repo this Project does not use; leave it to the Projects that do."
	case !withinDir(sh.own, cwd):
		return "uam scope: " + cwd + " is in the specs repo but outside this Project's folder there; run git with -C " + sh.own + "."
	case other != "":
		return "uam scope: in the specs repo, run git with -C " + sh.own + " and no other option before the command, not " + other + "."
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
