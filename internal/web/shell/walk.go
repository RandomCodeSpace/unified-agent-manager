package shell

import (
	"path"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// wrappers run the command named in their own arguments, find the one
// after a findRuns option, and shellNames run the script after -c; the
// guards read that command.
var (
	wrappers   = []string{"env", "command", "builtin", "exec", "nice", "ionice", "nohup", "setsid", "stdbuf", "sudo", "doas", "time", "timeout", "xargs", "flock", "taskset", "prlimit", "chrt", "unbuffer"}
	shellNames = feature.ShellNames
	findRuns   = []string{"-exec", "-execdir", "-ok", "-okdir"}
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

// Call is one command of a script: its Words, the variables set for it as
// NAME=value, and the folder it runs in, which Moved says the script changed
// to. A folder the script does not spell out leaves Dir as it was. A word that
// only the shell knows is "".
type Call struct {
	Words, Env []string
	Dir        string
	Moved      bool

	back string
	// left is the work the script may still take to read.
	left *int
	// enter is the folder that cd target leads to from dir.
	enter func(dir, target string) string
}

// Walk gives fn each command of script, which starts in dir, until fn refuses
// one, and returns that refusal. It reads the command that a wrapper such as
// env or xargs runs, and the script of a literal sh -c. enter is the folder that
// cd target leads to from dir; it is nil only for a script that changes no
// folder. A script over maxReading is not read to its end.
func Walk(script, dir string, enter func(dir, target string) string, fn func(Call) string) string {
	left := maxReading
	return walk(script, 2, Call{Dir: dir, back: dir, left: &left, enter: enter}, fn)
}

// parseText is text parsed whole, or its lines that parse when it does not: a
// shell runs the lines before the one it cannot read. It is nil when that takes
// more steps than are left.
func parseText(text string, left *int) *syntax.File {
	parser := syntax.NewParser(syntax.Variant(syntax.LangBash))
	parse := func(text string) *syntax.File {
		if f, err := parser.Parse(strings.NewReader(text), ""); err == nil {
			return f
		}
		return nil
	}
	if !spend(left, len(text)) {
		return nil
	}
	if f := parse(text); f != nil {
		return f
	}
	var lines []string
	for line := range strings.SplitSeq(text, "\n") {
		if !spend(left, lineSteps) {
			return nil
		}
		if parse(line) != nil {
			lines = append(lines, line)
		}
	}
	return parse(strings.Join(lines, "\n"))
}

// walk is Walk for one script that starts as at says; it follows the script of
// a literal sh -c call depth levels down.
func walk(script string, depth int, at Call, fn func(Call) string) string {
	deny := ""
	read := func(c *syntax.CallExpr) {
		words := make([]string, len(c.Args))
		for i, w := range c.Args {
			words[i] = Literal(w.Parts)
			if words[i] == "" && slices.Contains(words[:i], "push") && startsWithColon(w.Parts) {
				words[i] = ":$" // it deletes a branch, whatever its name is
			}
		}
		if at.changes(words, c.Assigns) {
			return
		}
		call := at
		for _, a := range c.Assigns {
			call.Env = append(slices.Clip(call.Env), assignText(a))
		}
		if text := envScript(words); text != "" && depth > 0 {
			deny = walk(text, depth-1, call, fn)
			return
		}
		inner, script := unwrap(words)
		if script == 0 {
			script = scriptAt(inner)
		}
		// What env sets for the command it runs.
		for i, w := range words[:len(words)-len(inner)] {
			switch name, value, _ := strings.Cut(w, "="); {
			case IsGitEnv(name):
				call.Env = append(slices.Clip(call.Env), w)
			case name == "--chdir":
				call.cd(value)
			case w == "-C" && i+1 < len(words):
				call.cd(words[i+1])
			}
		}
		if call.Words = inner; script == 0 || depth == 0 {
			deny = fn(call)
			return
		}
		// Keep literal commands on either side of an expansion.
		arg := c.Args[len(c.Args)-len(inner)+script]
		for _, text := range wordTexts(arg.Parts, at.left) {
			if deny == "" {
				deny = walk(text, depth-1, call, fn)
			}
		}
	}
	if file := parseText(script, at.left); file != nil {
		// A shell of its own (a subshell, a pipe) leaves the folder and
		// variables of the one around it alone.
		var around []*Call
		syntax.Walk(file, func(n syntax.Node) bool {
			var keep *Call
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
func (c *Call) changes(words []string, assigns []*syntax.Assign) bool {
	if len(words) == 0 {
		for _, a := range assigns {
			if a.Name != nil && a.Value != nil && IsGitEnv(a.Name.Value) {
				c.Env = append(slices.Clip(c.Env), assignText(a))
			}
		}
		return true
	}
	target := slices.IndexFunc(words[1:], func(w string) bool { return w == "-" || !strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "+") })
	switch words[0] {
	case "unset":
		c.Env = slices.DeleteFunc(slices.Clone(c.Env), func(e string) bool {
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
func (c *Call) cd(target string) {
	if target == "" {
		return // the shell computes it
	}
	next := c.back
	if target != "-" {
		next = c.enter(c.Dir, target)
	}
	c.Dir, c.back, c.Moved = next, c.Dir, true
}

// assignText is a as NAME=value, the value empty when the shell computes it.
func assignText(a *syntax.Assign) string {
	if a.Name == nil || a.Value == nil {
		return ""
	}
	return a.Name.Value + "=" + Literal(a.Value.Parts)
}

// envSplits reports the option of env that splits a text into a command.
func envSplits(arg string) bool {
	return strings.HasPrefix(arg, "--sp") || len(arg) > 1 && arg[0] == '-' && arg[1] != '-' && strings.Contains(arg, "S")
}

// envScript is the text env -S runs as a command, the words after it added;
// "" for another command.
func envScript(words []string) string {
	e := slices.IndexFunc(words, func(w string) bool { return path.Base(w) == "env" })
	if e < 0 || e > 0 && !slices.Contains(wrappers, path.Base(words[0])) {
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

// unwrap returns the command a wrapper such as timeout, flock, env
// or xargs runs, and for flock <file> -c <script> the script index in the
// returned slice.
func unwrap(words []string) ([]string, int) {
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
		return b == "git" || slices.Contains(shellNames, b)
	}
	find, wrapper := path.Base(words[0]) == "find", slices.Contains(wrappers, path.Base(words[0]))
	for i := 1; i < len(words) && (find || wrapper); i++ {
		_, isSpec := wrapperSpecs[path.Base(words[i])]
		switch {
		case wrapper && reads(words[i]):
			return words[i:], 0
		case (wrapper && isSpec) || (find && slices.Contains(findRuns, words[i-1])):
			if inner, script := unwrap(words[i:]); script > 0 || len(inner) > 0 && reads(inner[0]) {
				return inner, script
			}
		}
	}
	return words, 0
}

// scriptAt is where the script of a literal sh -c <script> call
// stands in words, else 0.
func scriptAt(words []string) int {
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

// GitScopeEnv are the environment variables that point git at another
// repository or working tree.
var GitScopeEnv = []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"}

// IsGitEnv reports a variable that points git at another repository or
// gives it a setting.
func IsGitEnv(name string) bool {
	return slices.Contains(GitScopeEnv, name) || strings.HasPrefix(name, "GIT_CONFIG_KEY_") || name == "GIT_CONFIG_PARAMETERS"
}
