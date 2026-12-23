package web

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const gitGuardLead = "uam git guard: "

// elsewhere is how a git command names another checkout to the guard.
const elsewhere = "git -C <its full path> switch <branch>"

// shellWrappers run the command named in their own arguments, find the one
// after a findRuns option, and shellNames run the script after -c; the
// guards read that command.
var (
	shellWrappers = []string{"env", "command", "builtin", "exec", "nice", "ionice", "nohup", "setsid", "stdbuf", "sudo", "doas", "time", "timeout", "xargs", "flock", "taskset", "prlimit", "chrt", "unbuffer"}
	shellNames    = feature.ShellNames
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

// shellCall is one command of a script: its words, the variables set for it
// as NAME=value, and the folder it runs in, which moved says the script
// changed to. A folder the script does not spell out leaves dir as it was.
// left is the work the script may still take to read.
type shellCall struct {
	words, env []string
	dir, back  string
	moved      bool
	left       *int
}

// walkShellCalls gives fn each command of a shell call that starts in dir,
// and of the keys a write_bash call sends to a running shell, until fn
// refuses one. A script over maxReading is not read to its end.
func walkShellCalls(use agentapi.ToolUse, dir string, fn func(shellCall) string) string {
	left := maxReading
	return walkShellScript(shellText(use), 2, shellCall{dir: dir, back: dir, left: &left}, fn)
}

// shellText is the text a shell reads of a shell call, or of the keys a
// write_bash call sends to one; "" for another tool.
func shellText(use agentapi.ToolUse) string {
	text, _ := use.Args["command"].(string)
	if use.Tool == "write_bash" {
		input, _ := use.Args["input"].(string)
		return strings.ReplaceAll(input, "{enter}", "\n")
	} else if permissionToolKind(use.Tool) != "shell" {
		return ""
	}
	return text
}

// shellPart is text a shell reads as one script; file is nil when it does
// not parse.
type shellPart struct {
	text string
	file *syntax.File
}

// shellParts are text whole, or its lines that parse and the others when it
// does not: a shell runs the lines before and, at a prompt, after one it
// cannot read. read is false when that takes more steps than are left.
func shellParts(text string, left *int) (parts []shellPart, read bool) {
	parser := syntax.NewParser(syntax.Variant(syntax.LangBash))
	parse := func(text string) *syntax.File {
		if f, err := parser.Parse(strings.NewReader(text), ""); err == nil {
			return f
		}
		return nil
	}
	if *left -= len(text); *left < 0 {
		return nil, false
	}
	if f := parse(text); f != nil {
		return []shellPart{{text, f}}, true
	}
	var lines, others []string
	for line := range strings.SplitSeq(text, "\n") {
		if *left -= lineSteps; *left < 0 {
			return nil, false
		}
		if strings.TrimSpace(line) == "" {
			continue
		}
		if parse(line) != nil {
			lines = append(lines, line)
		} else {
			others = append(others, line)
		}
	}
	if text := strings.Join(lines, "\n"); text != "" {
		parts = append(parts, shellPart{text, parse(text)})
	}
	if len(others) > 0 {
		parts = append(parts, shellPart{strings.Join(others, "\n"), nil})
	}
	return parts, true
}

// keysWithLine is a write_bash call with the text earlier calls left on its
// shell's line put before its own, and the text it leaves there itself.
func (s *webSession) keysWithLine(use agentapi.ToolUse) (_ agentapi.ToolUse, shell, left string) {
	if use.Tool != "write_bash" {
		return use, "", ""
	}
	shell, _ = use.Args["shellId"].(string)
	input, _ := use.Args["input"].(string)
	use.Args = maps.Clone(use.Args)
	use.Args["input"] = s.unfinished[shell] + input
	left = shellText(use)
	if _, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(left), ""); !syntax.IsIncomplete(err) {
		left = left[strings.LastIndexByte(left, '\n')+1:]
	}
	return use, shell, left[max(0, len(left)-4096):]
}

// walkShellScript is walkShellCalls for one script that starts as at says;
// it follows the script of a literal sh -c call depth levels down.
func walkShellScript(script string, depth int, at shellCall, fn func(shellCall) string) string {
	deny := ""
	read := func(c *syntax.CallExpr) {
		words := make([]string, len(c.Args))
		for i, w := range c.Args {
			words[i] = glabLiteral(w.Parts)
			if words[i] == "" && slices.Contains(words[:i], "push") && startsWithColon(w.Parts) {
				words[i] = ":$" // it deletes a branch, whatever its name is
			}
		}
		if at.changes(words, c.Assigns) {
			return
		}
		call := at
		for _, a := range c.Assigns {
			call.env = append(slices.Clip(call.env), assignText(a))
		}
		if text := envScript(words); text != "" && depth > 0 {
			deny = walkShellScript(text, depth-1, call, fn)
			return
		}
		inner, script := unwrapShellCall(words)
		if script == 0 {
			script = shellScriptAt(inner)
		}
		// What env sets for the command it runs.
		for i, w := range words[:len(words)-len(inner)] {
			switch name, value, _ := strings.Cut(w, "="); {
			case isGitEnv(name):
				call.env = append(slices.Clip(call.env), w)
			case name == "--chdir":
				call.cd(value)
			case w == "-C" && i+1 < len(words):
				call.cd(words[i+1])
			}
		}
		if call.words = inner; script == 0 || depth == 0 {
			deny = fn(call)
			return
		}
		// Keep literal commands on either side of an expansion, just as the
		// permission check reads the script.
		arg := c.Args[len(c.Args)-len(inner)+script]
		for _, text := range (&shellValues{left: at.left}).wordTexts(arg.Parts, new(bool)) {
			if deny == "" {
				deny = walkShellScript(text, depth-1, call, fn)
			}
		}
	}
	parts, _ := shellParts(script, at.left)
	for _, part := range parts {
		if part.file == nil {
			continue
		}
		// A shell of its own (a subshell, a pipe) leaves the folder and
		// variables of the one around it alone.
		var around []*shellCall
		syntax.Walk(part.file, func(n syntax.Node) bool {
			var keep *shellCall
			own := false
			switch n := n.(type) {
			case nil:
				if keep, around = around[len(around)-1], around[:len(around)-1]; keep != nil {
					at = *keep
				}
				return true
			case *syntax.Subshell, *syntax.CmdSubst, *syntax.ProcSubst:
				own = true
			case *syntax.Stmt:
				own = n.Background
			case *syntax.BinaryCmd:
				own = n.Op == syntax.Pipe || n.Op == syntax.PipeAll
			case *syntax.DeclClause:
				at.changes(nil, n.Args)
			case *syntax.CallExpr:
				*at.left -= callSteps * (1 + len(n.Args))
			}
			if own {
				before := at
				keep = &before
			}
			if c, ok := n.(*syntax.CallExpr); ok && deny == "" {
				read(c)
			}
			if *at.left--; deny == "" && *at.left >= 0 {
				around = append(around, keep)
				return true
			}
			return false
		})
	}
	return deny
}

// changes follows a command that changes the folder or the git variables of
// the shell itself, and reports whether it is one.
func (c *shellCall) changes(words []string, assigns []*syntax.Assign) bool {
	if len(words) == 0 {
		for _, a := range assigns {
			if a.Name != nil && a.Value != nil && isGitEnv(a.Name.Value) {
				c.env = append(slices.Clip(c.env), assignText(a))
			}
		}
		return true
	}
	target := slices.IndexFunc(words[1:], func(w string) bool { return w == "-" || !strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "+") })
	switch words[0] {
	case "unset":
		c.env = slices.DeleteFunc(slices.Clone(c.env), func(e string) bool {
			name, _, _ := strings.Cut(e, "=")
			return slices.Contains(words[1:], name)
		})
	case "popd":
		c.cd("-")
	case "cd", "pushd":
		if target >= 0 {
			c.cd(words[target+1])
		} else if words[0] == "cd" {
			c.cd("~")
		} else {
			c.cd("-")
		}
	default:
		return false
	}
	return true
}

// cd moves c to target, read from its folder; "-" is the folder before.
func (c *shellCall) cd(target string) {
	if target == "" {
		return // the shell computes it
	}
	next := c.back
	if target != "-" {
		if next = gitTargetDir(target, ""); next == "" {
			next = resolvedPath(rawJoin(c.dir, target))
		}
	}
	c.dir, c.back, c.moved = next, c.dir, true
}

// assignText is a as NAME=value, the value empty when the shell computes it.
func assignText(a *syntax.Assign) string {
	if a.Name == nil || a.Value == nil {
		return ""
	}
	return a.Name.Value + "=" + glabLiteral(a.Value.Parts)
}

// envSplits reports the option of env that splits a text into a command.
func envSplits(arg string) bool {
	return strings.HasPrefix(arg, "--sp") || len(arg) > 1 && arg[0] == '-' && arg[1] != '-' && strings.Contains(arg, "S")
}

// envScript is the text env -S runs as a command, the words after it added;
// "" for another command.
func envScript(words []string) string {
	e := slices.IndexFunc(words, func(w string) bool { return path.Base(w) == "env" })
	if e < 0 || e > 0 && !slices.Contains(shellWrappers, path.Base(words[0])) {
		return ""
	}
	for i := e + 1; i < len(words) && (strings.HasPrefix(words[i], "-") || strings.Contains(words[i], "=")); i++ {
		if !envSplits(words[i]) {
			continue
		}
		_, text, _ := strings.Cut(words[i], map[bool]string{true: "=", false: "S"}[strings.HasPrefix(words[i], "--")])
		rest := words[i+1:]
		if text == "" && len(rest) > 0 {
			text, rest = rest[0], rest[1:]
		}
		for _, w := range rest {
			quoted, _ := syntax.Quote(w, syntax.LangBash)
			text += " " + quoted
		}
		return text
	}
	return ""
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
// the branch, shared checkout and destructive command rules. known reports
// a folder of a Project or of a Thread's worktree: a git command that a cd
// takes there is outside worktree, and one in a throwaway folder is not.
type gitGuard struct {
	worktree, folder   string
	across, readAcross bool
	shared, known      func(dir string) bool
	otherCheckout      func(dir string) bool
}

// gitGuardToolUse checks direct Git calls. It cannot interpret every shell command.
func gitGuardToolUse(use agentapi.ToolUse, g gitGuard) string {
	return walkShellCalls(use, cmp.Or(use.Workdir, g.folder, g.worktree), func(call shellCall) string {
		words := call.words
		sub, args := gitSubcommand(words)
		if g.worktree != "" && !g.across && (!g.readAcross || !gitInspection(call)) {
			if deny := gitScopeCall(call, g); deny != "" {
				return deny
			}
		}
		// The branch and the edits here are safe from a command that acts on
		// another checkout.
		shared := gitSharedCall(sub, args)
		other := shared != "" && g.actsElsewhere(call)
		if g.worktree != "" && !other && gitChangesBranch(sub, args) {
			return gitGuardLead + "this thread's worktree stays on its own branch. In another checkout, use " + elsewhere + ". To bring a file back here, use git restore <file>."
		}
		if deny := gitGuardCall(words, call.env); deny != "" {
			if g.across {
				switch sub {
				case "reset", "restore", "branch", "worktree":
					return deny + " Inspect what would be lost. If the owner's goal requires it, use uam_request_approval for a supported action. Respect a refusal."
				}
			}
			return deny
		}
		// Look up other Threads only for commands that could take their work.
		if deny := shared; deny != "" && g.shared != nil {
			folder := g.folder
			if call.moved {
				folder = call.dir
			}
			if !other && g.worktree == "" && g.shared(folder) {
				return deny
			}
			if g.across {
				return gitTargets(call, func(_, value, target string) string {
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

// actsElsewhere reports a git command in a checkout other than the Thread's
// own: a cd before it or its -C goes there, and it names no other repository
// or working tree.
func (g gitGuard) actsElsewhere(call shellCall) bool {
	if g.otherCheckout == nil {
		return false
	}
	named, folder := true, ""
	gitTargets(call, func(flag, value, target string) string {
		named, folder = named && (flag == gitMoved || flag == "-C"), gitTargetDir(value, target)
		return ""
	})
	return named && folder != "" && g.otherCheckout(folder)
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
	if len(args) > len(opts)+1 || shortFlag(opts, 'p', "bB") || longOption(opts, "--patch") || longOption(opts, "--ours") || longOption(opts, "--theirs") {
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
		return lead + "Changing the branch here moves it too: stay on this branch, or in a checkout no thread works in use " + elsewhere + ". To bring a file back, use git restore <file>."
	}
	return ""
}

// noPushToolUse refuses shell calls running git push, gh pr create or glab mr
// create for a Thread whose branch is merged by the Thread that started it.
func noPushToolUse(use agentapi.ToolUse, branch string) string {
	if branch == "" {
		return ""
	}
	return walkShellCalls(use, use.Workdir, func(call shellCall) string {
		return noPushCall(call.words, branch)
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

// isBlanketPath reports a path that names a whole folder, however it is
// spelled: ., ././, * or one of those from the top of the checkout.
func isBlanketPath(a string) bool {
	rest, top := strings.CutPrefix(a, ":/")
	if !top {
		rest, top = strings.CutPrefix(a, ":(top)")
	}
	if rest == "" {
		return top
	}
	rest = path.Clean(rest)
	return rest == "." || rest == "*"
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

// pushWords are the options of a git push, and its remote and refspecs, without
// the values of the options: a push option for GitLab can be any text.
func pushWords(args []string) (opts, refs []string) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--":
			return opts, append(refs, args[i+1:]...)
		case !strings.HasPrefix(a, "-"):
			refs = append(refs, a)
			continue
		case !strings.HasPrefix(a, "--") && strings.IndexByte(a, 'o') == len(a)-1,
			slices.Contains([]string{"--push-option", "--repo", "--receive-pack", "--exec", "--recurse-submodules"}, a):
			i++
		}
		opts = append(opts, a)
	}
	return opts, refs
}

// startsWithColon reports whether a word that the shell computes starts with a
// colon as written.
func startsWithColon(parts []syntax.WordPart) bool {
	if len(parts) == 0 {
		return false
	}
	if q, ok := parts[0].(*syntax.DblQuoted); ok {
		return startsWithColon(q.Parts)
	}
	lit, ok := parts[0].(*syntax.Lit)
	return ok && strings.HasPrefix(lit.Value, ":")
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
func gitGuardCall(words, env []string) string {
	sub, args := gitSubcommand(words)
	if sub == "" {
		return ""
	}
	settings := gitSettings(words[1:len(words)-len(args)-1], env)
	sets := func(prefix string) bool {
		return slices.ContainsFunc(settings, func(s string) bool { return strings.HasPrefix(s, prefix) })
	}
	if sets("alias.") {
		return gitGuardLead + "run the git command itself, not an alias set with -c alias.*: uam cannot read what an alias runs."
	}
	// Another folder of hooks is fine; one that holds none is --no-verify.
	if (slices.Contains(settings, "core.hookspath=") || slices.Contains(settings, "core.hookspath=/dev/null")) && slices.Contains([]string{"commit", "push", "merge", "rebase", "am"}, sub) {
		return gitGuardLead + "an empty core.hooksPath skips the checks the hooks run; use git " + sub + " without it and fix what they report."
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
		if short('f') || long("--force") || sets("clean.requireforce") && !short('n') && !long("--dry-run") {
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
		var refs []string
		opts, refs = pushWords(args)
		if shortFlag(opts, 'n', "o") || long("--dry-run") {
			return "" // it changes nothing
		}
		if shortFlag(opts, 'f', "o") || long("--force") || slices.ContainsFunc(refs, func(a string) bool { return strings.HasPrefix(a, "+") }) {
			return gitGuardLead + "use git push --force-with-lease, which refuses to overwrite commits you have not seen, not --force, -f or a +refspec."
		}
		if long("--mirror") || long("--prune") {
			return gitGuardLead + "git push --mirror and --prune delete every branch on the remote that is not here; push your own branch by name."
		}
		if shortFlag(opts, 'd', "o") || long("--delete") || slices.ContainsFunc(refs, func(a string) bool { return len(a) > 1 && a[0] == ':' }) {
			return pushDeletes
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

func isGitWord(w string) bool { return path.Base(w) == "git" }

// gitReadRule is what a git command that only reads may take: options that
// must match exactly, and options that take a value (the next word, or
// --name=value for a long one).
type gitReadRule struct{ flags, values []string }

var gitReadRules = map[string]gitReadRule{
	"status":   {flags: []string{"-s", "--short", "-b", "--branch", "-sb", "--porcelain", "--porcelain=v1", "--porcelain=v2", "-uno", "--untracked-files=no"}},
	"diff":     {flags: []string{"--stat", "--cached", "--staged", "--name-only", "--name-status", "--no-color", "--check", "-w"}},
	"log":      {flags: []string{"--oneline", "--stat", "-p", "--name-only", "--name-status", "--no-color", "--graph", "--decorate"}, values: []string{"-n", "--max-count"}},
	"show":     {flags: []string{"--stat", "--name-only", "--name-status", "--oneline", "--no-color", "--no-patch", "-s"}},
	"ls-files": {flags: []string{"-m", "--modified", "-o", "--others", "-d", "--deleted", "-c", "--cached", "--exclude-standard"}},
	"blame":    {flags: []string{"-w", "-s"}, values: []string{"-L"}},
}

// logCount is git log's -<number>.
var logCount = regexp.MustCompile(`^-[0-9]{1,6}$`)

// gitReads reports whether git sub with args only reads: a command of
// gitReadRules with no option it does not list, a shortened one included. A
// command name alone is insufficient: even git diff can write a file with
// --output.
func gitReads(sub string, args []string) bool {
	rule, ok := gitReadRules[sub]
	for i := 0; ok && i < len(args) && args[i] != "--"; i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") || a == "-" || slices.Contains(rule.flags, a) || sub == "log" && logCount.MatchString(a) {
			continue
		}
		name, _, inline := strings.Cut(a, "=")
		switch {
		case inline && strings.HasPrefix(name, "--") && slices.Contains(rule.values, name):
		case !inline && slices.Contains(rule.values, a) && i+1 < len(args):
			i++
		default:
			return false
		}
	}
	return ok
}

// gitInspection reports whether call is a git command that only reads.
func gitInspection(call shellCall) bool {
	words := call.words
	if len(words) == 0 || !isGitWord(words[0]) || slices.Contains(words, "") {
		return false
	}
	for _, e := range call.env {
		if name, _, _ := strings.Cut(e, "="); !slices.Contains(gitScopeEnv, name) {
			return false
		}
	}
	for i := 1; i < len(words); i++ {
		switch words[i] {
		case "-C", "--git-dir", "--work-tree":
			i++
		case "--no-pager", "--no-optional-locks":
		default:
			if !strings.HasPrefix(words[i], "--git-dir=") && !strings.HasPrefix(words[i], "--work-tree=") {
				return gitReads(words[i], words[i+1:])
			}
		}
	}
	return false
}

// gitScopeEnv are the environment variables that point git at another
// repository or working tree.
var gitScopeEnv = []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"}

// isGitEnv reports a variable that points git at another repository or
// gives it a setting.
func isGitEnv(name string) bool {
	return slices.Contains(gitScopeEnv, name) || strings.HasPrefix(name, "GIT_CONFIG_KEY_") || name == "GIT_CONFIG_PARAMETERS"
}

// gitSettings are the settings a git command is given for itself, by its
// options before the command or by env, in lower case.
func gitSettings(global, env []string) (settings []string) {
	for i, w := range global {
		if value, ok := strings.CutPrefix(w, "--config-env="); ok {
			settings = append(settings, strings.ToLower(value))
		} else if i > 0 && (global[i-1] == "-c" || global[i-1] == "--config-env") {
			settings = append(settings, strings.ToLower(w))
		}
	}
	for _, e := range env {
		if name, value, _ := strings.Cut(e, "="); isGitEnv(name) && !slices.Contains(gitScopeEnv, name) {
			for _, setting := range strings.Fields(value) {
				settings = append(settings, strings.ToLower(strings.Trim(setting, "'")))
			}
		}
	}
	return settings
}

// gitScopeCall refuses a git command whose -C, --git-dir, --work-tree,
// -c core.worktree or GIT_DIR-like variable names a folder outside g's
// worktree, or that a cd takes to one of UAM's other folders; relative
// values are read from the call's folder, after any earlier -C. A value
// starting with ~ is taken as outside: the shell expands it to the home
// folder.
func gitScopeCall(call shellCall, g gitGuard) string {
	scope := resolvedPath(g.worktree)
	return gitTargets(call, func(flag, value, target string) string {
		if target != "" && withinOwnDir(scope, target) ||
			flag == gitMoved && (g.known == nil || !g.known(target)) {
			return ""
		}
		return fmt.Sprintf("uam scope: git %s %s is outside this thread's worktree %s. Run git in your own worktree: git -C %s <command>. Report additional work to your parent or main agent if delegated.", flag, value, scope, scope)
	})
}

// gitMoved is the flag gitTargets gives for the folder a cd changed to.
const gitMoved = "in"

// gitTargets calls check with each folder a git command's -C, --git-dir,
// --work-tree, -c core.worktree or GIT_DIR-like variable names, and with the
// one a cd before it changed to when no -C follows and it does more than
// read there; it returns the first refusal. target is the value read from the call's folder, after any
// earlier -C, with its links resolved; it is "" for a value starting with
// ~, which the shell expands. Empty values are skipped.
func gitTargets(call shellCall, check func(flag, value, target string) string) string {
	words, dir := call.words, call.dir
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return ""
	}
	_, args := gitSubcommand(words)
	if call.moved && !slices.Contains(words[:len(words)-len(args)], "-C") && !gitInspection(call) {
		if deny := check(gitMoved, dir, dir); deny != "" {
			return deny
		}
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
	for _, e := range call.env {
		if name, value, _ := strings.Cut(e, "="); slices.Contains(gitScopeEnv, name) {
			if deny := outside(name+"=", value); deny != "" {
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
