package web

import (
	"cmp"
	"context"
	"fmt"
	"path"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

const gitGuardLead = "uam git guard: "

// shellWrappers run the command named in their own arguments, find the one
// after a findRuns option, and shellNames run the script after -c; the
// guards read that command.
var (
	shellWrappers = []string{"env", "command", "builtin", "exec", "nice", "ionice", "nohup", "setsid", "stdbuf", "sudo", "doas", "time", "timeout", "xargs", "flock", "taskset", "prlimit", "chrt", "unbuffer"}
	shellNames    = []string{"sh", "bash", "rbash", "dash", "zsh", "ksh"}
	findRuns      = []string{"-exec", "-execdir", "-ok", "-okdir"}
)

type wrapperSpec struct {
	shortVal string
	longVal  []string
	pos      int
}

// wrapperSpecs describes how wrappers whose positional arguments precede their
// command consume options and positional words.
var wrapperSpecs = map[string]wrapperSpec{
	"flock":    {shortVal: "wE", longVal: []string{"--timeout", "--wait", "--conflict-exit-code"}, pos: 1},
	"timeout":  {shortVal: "ks", longVal: []string{"--kill-after", "--signal"}, pos: 1},
	"taskset":  {pos: 1},
	"chrt":     {shortVal: "TPD", longVal: []string{"--sched-runtime", "--sched-period", "--sched-deadline"}, pos: 1},
	"prlimit":  {shortVal: "po", longVal: []string{"--pid", "--output"}},
	"ionice":   {shortVal: "cn", longVal: []string{"--class", "--classdata"}},
	"nice":     {shortVal: "n", longVal: []string{"--adjustment"}},
	"setsid":   {},
	"stdbuf":   {shortVal: "ioe", longVal: []string{"--input", "--output", "--error"}},
	"unbuffer": {},
}

// walkShellCalls gives fn each command of a shell call, and of the keys a
// write_bash call sends to a running shell, until fn refuses one.
func walkShellCalls(use agentapi.ToolUse, fn func(words []string, assigns []*syntax.Assign) string) string {
	command, _ := use.Args["command"].(string)
	if use.Tool == "write_bash" {
		input, _ := use.Args["input"].(string)
		command = strings.ReplaceAll(input, "{enter}", "\n")
	} else if permissionToolKind(use.Tool) != "shell" {
		return ""
	}
	return walkShellScript(command, 2, fn)
}

// walkShellScript is walkShellCalls for one script; it follows the script
// of a literal sh -c call depth levels down.
func walkShellScript(script string, depth int, fn func(words []string, assigns []*syntax.Assign) string) string {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(script), "")
	if err != nil {
		return ""
	}
	deny := ""
	syntax.Walk(f, func(n syntax.Node) bool {
		if c, ok := n.(*syntax.CallExpr); ok && deny == "" {
			words := make([]string, len(c.Args))
			for i, w := range c.Args {
				words[i] = glabLiteral(w.Parts)
			}
			words, script := unwrapShellCall(words)
			if script == 0 {
				script = shellScriptAt(words)
			}
			if script > 0 && depth > 0 {
				// Keep literal commands on either side of an expansion,
				// just as the permission check reads the script.
				arg := c.Args[len(c.Args)-len(words)+script]
				for _, inner := range wordTexts(arg.Parts, nil, new(bool)) {
					if deny = walkShellScript(inner, depth-1, fn); deny != "" {
						break
					}
				}
			} else {
				deny = fn(words, c.Assigns)
			}
		}
		return deny == ""
	})
	return deny
}

// wrapperCommandAt returns the index of the command a wrapper in wrapperSpecs
// runs after skipping its options and leading positional arguments, or
// len(words) when none follows. For flock <file> -c <script> (or --command),
// script is the index of the shell script word.
func wrapperCommandAt(words []string) (next, script int) {
	base := path.Base(words[0])
	spec, ok := wrapperSpecs[base]
	if !ok {
		return 0, 0
	}
	i := 1
	for i < len(words) {
		w := words[i]
		if w == "--" {
			i++
			break
		}
		if len(w) < 2 || w[0] != '-' {
			break
		}
		if w[1] == '-' {
			name, _, inline := strings.Cut(w, "=")
			i++
			if !inline && slices.Contains(spec.longVal, name) && i < len(words) {
				i++
			}
			continue
		}
		i++
		if spec.shortVal != "" {
			if j := strings.IndexAny(w[1:], spec.shortVal); j >= 0 && j == len(w)-2 && i < len(words) {
				i++
			}
		}
	}
	i += spec.pos
	if i >= len(words) {
		return len(words), 0
	}
	if base == "flock" && (words[i] == "-c" || words[i] == "--command") {
		if i+1 < len(words) {
			return len(words), i + 1
		}
		return len(words), 0
	}
	return i, 0
}

// unwrapShellCall returns the command a wrapper such as timeout, flock, env
// or xargs runs, and for flock <file> -c <script> the script index in the
// returned slice.
func unwrapShellCall(words []string) ([]string, int) {
	for len(words) > 0 {
		if next, script := wrapperCommandAt(words); script > 0 {
			return words, script
		} else if next > 0 {
			if next >= len(words) {
				return words, 0
			}
			words = words[next:]
			continue
		}
		break
	}
	if len(words) == 0 {
		return words, 0
	}
	reads := func(w string) bool {
		b := path.Base(w)
		return b == "git" || b == "gh" || b == "glab" || slices.Contains(shellNames, b)
	}
	find, wrapper := path.Base(words[0]) == "find", slices.Contains(shellWrappers, path.Base(words[0]))
	for i := 1; i < len(words) && (find || wrapper); i++ {
		_, isSpec := wrapperSpecs[path.Base(words[i])]
		switch {
		case wrapper && reads(words[i]):
			return words[i:], 0
		case (wrapper && isSpec) || (find && slices.Contains(findRuns, words[i-1])):
			if inner, script := unwrapShellCall(words[i:]); script > 0 || len(inner) > 0 && reads(inner[0]) {
				return inner, script
			}
		}
	}
	return words, 0
}

// shellScriptAt is where the script of a literal sh -c <script> call
// stands in words, else 0.
func shellScriptAt(words []string) int {
	if len(words) == 0 || !slices.Contains(shellNames, path.Base(words[0])) {
		return 0
	}
	c := false
	for i := 1; i < len(words); i++ {
		w := words[i]
		switch {
		case w == "--" || w == "-":
			if c && i+1 < len(words) {
				return i + 1
			}
			return 0
		case w == "--rcfile" || w == "--init-file":
			i++
		case strings.HasPrefix(w, "--"):
			continue
		case len(w) > 1 && (w[0] == '-' || w[0] == '+'):
			c = c || w[0] == '-' && strings.Contains(w, "c")
			if strings.ContainsAny(w, "oO") {
				i++ // -o and -O take an option name, even after -c.
			}
		case c:
			return i
		default:
			return 0 // a script file, followed by its arguments
		}
	}
	return 0
}

// The main agent in Allow all can target other folders. It still follows
// the branch, shared checkout and destructive command rules.
type gitGuard struct {
	worktree, specs, folder string
	across, readAcross      bool
	shared                  func(dir string) bool
	otherCheckout           func(dir string) bool
}

// gitGuardToolUse checks direct Git calls. It cannot interpret every shell command.
func gitGuardToolUse(use agentapi.ToolUse, g gitGuard) string {
	return walkShellCalls(use, func(words []string, assigns []*syntax.Assign) string {
		sub, args := gitSubcommand(words)
		// A literal git -C /path command can act on an independent checkout.
		// Keep the caller's protections for relative paths, overrides and unknown targets.
		other := g.across && g.otherCheckout != nil && len(assigns) == 0 && len(words)-len(args) == 4 &&
			words[1] == "-C" && path.IsAbs(words[2]) && gitSharedCall(sub, args) != "" && g.otherCheckout(words[2])
		if g.worktree != "" && !other {
			if !g.across && (!g.readAcross || !gitInspection(words, assigns)) {
				if deny := gitScopeCall(words, assigns, use.Workdir, g.worktree, g.specs); deny != "" {
					return deny
				}
			}
			if gitChangesBranch(sub, args) {
				return gitGuardLead + "this thread's worktree stays on its own branch. Use a separate checkout for another branch. To bring a file back, use git restore <file>."
			}
		}
		if deny := gitGuardCall(words); deny != "" {
			if g.across {
				switch sub {
				case "reset", "restore", "branch", "worktree":
					return deny + " Inspect what would be lost. If the owner's goal requires it, use uam_request_approval for a supported action. Respect a refusal."
				}
			}
			return deny
		}
		// Look up other Threads only for commands that could take their work.
		if deny := gitSharedCall(sub, args); deny != "" && g.shared != nil {
			if !other && g.worktree == "" && g.shared(g.folder) {
				return deny
			}
			if g.across {
				return gitTargets(words, assigns, cmp.Or(use.Workdir, g.folder), func(_, value, target string) string {
					if target = gitTargetDir(value, target); target != "" && g.shared(target) {
						return deny
					}
					return ""
				})
			}
		}
		return ""
	})
}

// gitCheckout returns the canonical top of the checkout, or "" when unknown.
func gitCheckout(ctx context.Context, folder string) string {
	if git, err := execpath.Resolve("git"); err == nil {
		return repoTop(ctx, git, folder)
	}
	return ""
}

// An unfinished Thread holds its shared folder. Even an idle Thread's own
// worktree must stay on the branch UAM tracks for it.
func (m *Manager) sharesFolder(ctx context.Context, s *webSession, folder string) bool {
	top := cmp.Or(gitCheckout(ctx, folder), realPath(folder))
	return len(m.tasksIn(top, func(o *webSession) bool {
		return o != s && (o.holdsFolderLocked() || o.place != nil && o.place.Worktree == top)
	})) > 0
}

// gitChangesBranch reports a switch, or a checkout that git reads as one:
// it makes a branch or detaches, or names one thing and no path after --.
func gitChangesBranch(sub string, args []string) bool {
	if sub != "checkout" {
		return sub == "switch"
	}
	opts := gitOptions(args)
	if len(opts) != len(args) || shortFlag(opts, 'p', "bB") || longOption(opts, "--patch") || longOption(opts, "--ours") || longOption(opts, "--theirs") {
		return false
	}
	if shortOption(opts, 'b') || shortOption(opts, 'B') || longOption(opts, "--detach") || longOption(opts, "--orphan") {
		return true
	}
	named := 0
	for _, a := range opts {
		if a == "-" || !strings.HasPrefix(a, "-") {
			named++
		}
	}
	return named == 1
}

// gitSharedCall refuses, in a folder another unfinished Thread works in, the
// git commands that commit or stash its edits or move the branch under it.
func gitSharedCall(sub string, args []string) string {
	const lead = gitGuardLead + "another thread is working in this folder. "
	opts := gitCommandOptions(sub, args)
	// With paths, add -u stages only what they name.
	paths := len(args) > len(opts)+1 || slices.ContainsFunc(opts, func(a string) bool { return !strings.HasPrefix(a, "-") })
	switch {
	case sub == "commit" && (shortFlag(opts, 'a', commitValued) || longOption(opts, "--all")),
		sub == "add" && !paths && (shortOption(opts, 'u') || longOption(opts, "--update")):
		return lead + "Commit only your own files: git add <file>..., then git commit without -a; -a and add -u take in its edits too."
	case sub == "stash" && (len(args) == 0 || strings.HasPrefix(args[0], "-") || args[0] == "push" || args[0] == "save") && len(opts)+1 >= len(args):
		return lead + "A stash without paths takes its edits too: use git stash push -m <unique tag> -- <file>..., or commit your own files."
	case gitChangesBranch(sub, args):
		return lead + "Changing the branch here moves it too: stay on this branch or use a separate checkout. To bring a file back, use git restore <file>."
	}
	return ""
}

// noPushToolUse refuses shell calls running git push, gh pr create or glab mr
// create for a Thread whose branch is merged by the Thread that started it.
func noPushToolUse(use agentapi.ToolUse, branch string) string {
	if branch == "" {
		return ""
	}
	return walkShellCalls(use, func(words []string, _ []*syntax.Assign) string {
		return noPushCall(words, branch)
	})
}

func noPushCall(words []string, branch string) string {
	if len(words) == 0 {
		return ""
	}
	refuse := func() string {
		return fmt.Sprintf("uam: this thread's branch %s is merged by the thread that started it, so it is not pushed; commit and say what you committed.", branch)
	}
	if sub, _ := gitSubcommand(words); sub == "push" {
		return refuse()
	}
	switch path.Base(words[0]) {
	case "gh":
		if hasTwoSubcommands(words[1:], "pr", "create") || hasTwoSubcommands(words[1:], "pr", "new") {
			return refuse()
		}
	case "glab":
		if hasTwoSubcommands(words[1:], "mr", "create") || hasTwoSubcommands(words[1:], "mr", "new") {
			return refuse()
		}
	}
	return ""
}

// hasTwoSubcommands reports whether args starts with first followed by second,
// skipping -R/--repo flags accepted by gh and glab.
func hasTwoSubcommands(args []string, first, second string) bool {
	skip := func(i int) int {
		for i < len(args) {
			if args[i] == "-R" || args[i] == "--repo" {
				i += 2
			} else if strings.HasPrefix(args[i], "--repo=") || (strings.HasPrefix(args[i], "-R") && len(args[i]) > 2) {
				i++
			} else {
				break
			}
		}
		return i
	}
	i := skip(0)
	if i >= len(args) || args[i] != first {
		return false
	}
	i = skip(i + 1)
	return i < len(args) && args[i] == second
}

func gitSubcommand(words []string) (string, []string) {
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return "", nil
	}
	i := 1
	for i < len(words) && strings.HasPrefix(words[i], "-") {
		if gitGlobalTakesValue(words[i]) {
			i++
		}
		i++
	}
	if i >= len(words) {
		return "", nil
	}
	return words[i], words[i+1:]
}

func isBlanketPath(a string) bool {
	return a == "." || a == "./" || a == "*" || a == ":/"
}

// gitOptions is the part of args before --, where git reads options.
func gitOptions(args []string) []string {
	if sep := slices.Index(args, "--"); sep >= 0 {
		return args[:sep]
	}
	return args
}

// shortOption reports flag in a short option group of opts (-f, -fd).
func shortOption(opts []string, flag byte) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		return len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.IndexByte(a[1:], flag) >= 0
	})
}

// commitValued are the short options of git commit that take a value.
const commitValued = "mCcFtuS"

// gitCommandOptions skips separate commit option values before looking
// for flags or the end of options. -u and -S only take attached values.
func gitCommandOptions(sub string, args []string) []string {
	if sub != "commit" {
		return gitOptions(args)
	}
	var opts []string
	for i := 0; i < len(args) && args[i] != "--"; i++ {
		a := args[i]
		opts = append(opts, a)
		switch a {
		case "--message", "--reuse-message", "--reedit-message", "--file", "--template":
			i++
		default:
			if len(a) < 2 || a[0] != '-' || a[1] == '-' {
				continue
			}
			if j := strings.IndexAny(a, commitValued); j == len(a)-1 && a[j] != 'u' && a[j] != 'S' {
				i++
			}
		}
	}
	return opts
}

// shortFlag is shortOption for a command whose short options in valued take
// a value: the text after one is that value (-m"fix a" has no -a, -bfix no
// -f).
func shortFlag(opts []string, flag byte, valued string) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		if i := strings.IndexAny(a, valued); i > 0 {
			a = a[:i]
		}
		return shortOption([]string{a}, flag)
	})
}

// longOption reports the long option name in opts, with or without a
// value, or shortened: git takes any prefix that names one option.
func longOption(opts []string, name string) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		a, _, _ = strings.Cut(a, "=")
		return len(a) > 2 && strings.HasPrefix(name, a)
	})
}

// gitGuardCall checks one parsed command; quoted text such as a commit
// message is a single word, so it never matches.
func gitGuardCall(words []string) string {
	sub, args := gitSubcommand(words)
	if sub == "" {
		return ""
	}
	global := words[1 : len(words)-len(args)-1]
	for i := 0; i+1 < len(global); i++ {
		if global[i] == "-c" && strings.HasPrefix(strings.ToLower(global[i+1]), "alias.") {
			return gitGuardLead + "run the git command itself, not an alias set with -c alias.*: uam cannot read what an alias runs."
		}
	}
	opts := gitCommandOptions(sub, args)
	short := func(flag byte) bool { return shortOption(opts, flag) }
	long := func(name string) bool { return longOption(opts, name) }
	if long("--no-verify") || sub == "commit" && shortFlag(opts, 'n', commitValued) {
		return gitGuardLead + "--no-verify skips the checks the hooks run; fix what they report instead."
	}
	switch sub {
	case "add":
		if short('A') || long("--all") || slices.ContainsFunc(args, isBlanketPath) {
			return gitGuardLead + "stage explicit paths (git add <file>...), not everything: blanket staging sweeps in unrelated and secret files."
		}
	case "reset":
		if long("--hard") || long("--merge") {
			return gitGuardLead + "git reset --hard or --merge discards uncommitted work, including other Threads' in a shared folder; use git restore <file> for your own files, or commit first."
		}
	case "clean":
		if short('f') || long("--force") {
			return gitGuardLead + "git clean with force deletes untracked files with no undo; run git clean -n to preview, then remove named files."
		}
	case "checkout", "switch":
		if shortFlag(opts, 'f', "bBcC") || long("--force") || sub == "switch" && long("--discard-changes") {
			return gitGuardLead + "git " + sub + " with force discards uncommitted work; commit it first, or bring named files back with git restore <file>."
		}
		if sub == "checkout" && slices.ContainsFunc(args, isBlanketPath) {
			return gitGuardLead + "git checkout with ., ./, :/ or * discards all uncommitted work; pass explicit paths (git restore <file>...) instead."
		}
	case "restore":
		staged := short('S') || long("--staged")
		worktree := short('W') || long("--worktree")
		if (!staged || worktree) && slices.ContainsFunc(args, isBlanketPath) {
			return gitGuardLead + "git restore with ., ./, :/ or * discards all uncommitted work; pass explicit paths (git restore <file>...) instead."
		}
	case "branch":
		force := short('f') || long("--force")
		if short('D') || (short('d') || long("--delete")) && force {
			return gitGuardLead + "force-deleting a branch loses unmerged commits; use git branch -d <branch>, which refuses unmerged branches."
		}
		if short('M') || (short('m') || long("--move")) && force {
			return gitGuardLead + "force-renaming a branch overwrites the branch that has the new name; use git branch -m, which refuses when it exists."
		}
	case "update-ref":
		if short('d') {
			return gitGuardLead + "git update-ref -d deletes a ref with no check; use git branch -d <branch>, which refuses unmerged branches."
		}
	case "worktree":
		if len(opts) > 0 && opts[0] == "remove" && (short('f') || longOption(opts[1:], "--force")) {
			return gitGuardLead + "worktrees are uam's to remove; settle the thread or let the owner remove it in Settings instead of git worktree remove --force."
		}
	case "push":
		if short('f') || long("--force") || slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "+") }) {
			return gitGuardLead + "use git push --force-with-lease, which refuses to overwrite commits you have not seen, not --force, -f or a +refspec."
		}
		if short('d') || long("--delete") || long("--mirror") || long("--prune") || slices.ContainsFunc(args, func(a string) bool { return len(a) > 1 && a[0] == ':' }) {
			return gitGuardLead + "this push deletes branches on the remote (--delete, --mirror, --prune or a :branch refspec); push your own branch by name and leave removing remote branches to the owner."
		}
	case "stash":
		if gitGuardStash(args) {
			return gitGuardLead + "the stash stack is shared by every worktree of the repository: use git stash push -m <unique tag>, then git stash apply and drop by its ref, or make a WIP commit."
		}
	}
	return ""
}

// gitGlobalTakesValue reports a git option before the command whose value
// is the next word.
func gitGlobalTakesValue(word string) bool {
	switch word {
	case "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path", "--super-prefix":
		return true
	}
	return false
}

// Share the specs repository's read-only argument rules. A command name
// alone is insufficient: even git diff can write a file with --output.
func gitInspection(words []string, assigns []*syntax.Assign) bool {
	if len(words) == 0 || !isGitWord(words[0]) || slices.Contains(words, "") {
		return false
	}
	for _, a := range assigns {
		if a.Name == nil || !slices.Contains(gitScopeEnv, a.Name.Value) {
			return false
		}
	}
	for i := 1; i < len(words); i++ {
		switch words[i] {
		case "-C", "--git-dir", "--work-tree":
			i++
		case "--no-pager", "--no-optional-locks":
		case "status", "diff", "log", "show", "ls-files", "blame":
			return specsGitArgs(words[i], words[i+1:], "") == ""
		default:
			if !strings.HasPrefix(words[i], "--git-dir=") && !strings.HasPrefix(words[i], "--work-tree=") {
				return false
			}
		}
	}
	return false
}

// gitScopeEnv are the environment variables that point git at another
// repository or working tree.
var gitScopeEnv = []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"}

// gitScopeCall refuses a git command whose -C, --git-dir, --work-tree,
// -c core.worktree or GIT_DIR-like assignment names a folder outside scope,
// the Thread's worktree; relative values are read from dir (scope when
// unknown), after any earlier -C. A value starting with ~ is taken as
// outside: the shell expands it to the home folder. A folder in specs, the
// Thread's Project folder in its specs repo ("" for none), is allowed.
func gitScopeCall(words []string, assigns []*syntax.Assign, dir, scope, specs string) string {
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return ""
	}
	scope = resolvedPath(scope)
	return gitTargets(words, assigns, cmp.Or(dir, scope), func(flag, value, target string) string {
		if target != "" && (withinOwnDir(scope, target) || specs != "" && withinDir(specs, target)) {
			return ""
		}
		return fmt.Sprintf("uam scope: git %s %s is outside this thread's worktree %s. Run git in your own worktree. Report additional work to your parent or main agent if delegated.", flag, value, scope)
	})
}

// gitTargets calls check with each folder a git command's -C, --git-dir,
// --work-tree, -c core.worktree or GIT_DIR-like assignment names, and
// returns its first refusal. target is the value read from dir, after any
// earlier -C, with its links resolved; it is "" for a value starting with
// ~, which the shell expands. Empty values are skipped.
func gitTargets(words []string, assigns []*syntax.Assign, dir string, check func(flag, value, target string) string) string {
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return ""
	}
	outside := func(flag, value string) string {
		if value == "" {
			return ""
		}
		target := ""
		if !strings.HasPrefix(value, "~") {
			target = resolvedPath(rawJoin(dir, value))
		}
		return check(flag, value, target)
	}
	for _, a := range assigns {
		if a.Name != nil && slices.Contains(gitScopeEnv, a.Name.Value) && a.Value != nil {
			if deny := outside(a.Name.Value+"=", glabLiteral(a.Value.Parts)); deny != "" {
				return deny
			}
		}
	}
	for i := 1; i < len(words) && strings.HasPrefix(words[i], "-"); i++ {
		flag, value, inline := strings.Cut(words[i], "=")
		if flag == "-c" && i+1 < len(words) {
			i++
			if key, v, ok := strings.Cut(words[i], "="); ok && strings.EqualFold(key, "core.worktree") {
				if deny := outside("-c core.worktree=", v); deny != "" {
					return deny
				}
			}
			continue
		}
		if flag != "-C" && flag != "--git-dir" && flag != "--work-tree" {
			if gitGlobalTakesValue(words[i]) {
				i++
			}
			continue
		}
		if !inline {
			if i+1 >= len(words) {
				return ""
			}
			i++
			value = words[i]
		}
		if deny := outside(flag, value); deny != "" {
			return deny
		}
		if flag == "-C" && value != "" {
			dir = resolvedPath(rawJoin(dir, value))
		}
	}
	return ""
}

// gitGuardStash reports a stash call that adds an unnamed entry or acts on
// the top entry, which may belong to another worktree.
func gitGuardStash(args []string) bool {
	named := slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "-m") || strings.HasPrefix(a, "--message") })
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return !named
	}
	refs := slices.ContainsFunc(args[1:], func(a string) bool { return !strings.HasPrefix(a, "-") })
	switch args[0] {
	case "push":
		return !named
	case "pop", "clear":
		return true
	case "apply", "drop":
		return !refs
	}
	return false
}

// Only static shell words are interpreted; expansions stay with the shell.
// The word is read as the shell reads it: quotes joined, an empty pair
// adding nothing, and escaping backslashes dropped.
func glabLiteral(parts []syntax.WordPart) string {
	var b strings.Builder
	for _, part := range parts {
		switch p := part.(type) {
		case *syntax.Lit:
			b.WriteString(shellUnescape(p.Value, ""))
		case *syntax.SglQuoted:
			b.WriteString(sglQuoted(p))
		case *syntax.DblQuoted:
			for _, q := range p.Parts {
				lit, ok := q.(*syntax.Lit)
				if !ok {
					return ""
				}
				b.WriteString(shellUnescape(lit.Value, "$`\"\\"))
			}
		default:
			return ""
		}
	}
	return b.String()
}

// sglQuoted is the text of a single-quoted part, the escapes of $'..' read
// as the shell reads them.
func sglQuoted(p *syntax.SglQuoted) string {
	if !p.Dollar {
		return p.Value
	}
	value, _, _ := expand.Format(nil, p.Value, nil)
	value, _, _ = strings.Cut(value, "\x00")
	return value
}

// shellUnescape drops the backslashes the shell drops from s: the one
// before a character of only, or before any character when only is "", and
// a backslash with the line break after it.
func shellUnescape(s, only string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			if s[i+1] == '\n' {
				i++
				continue
			}
			if only == "" || strings.IndexByte(only, s[i+1]) >= 0 {
				i++
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}
