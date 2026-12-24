package shell

import (
	"path"
	"slices"
	"strings"
	"testing"

	"mvdan.cc/sh/v3/syntax"
)

// calls are the commands of script, each as its folder, its variables and its
// words, the parts apart from each other by a bar.
func calls(script string) (out []string) {
	enter := func(dir, target string) string {
		if path.IsAbs(target) {
			return target
		}
		return path.Join(dir, target)
	}
	Walk(script, "/w", enter, func(c Call) string {
		dir := c.Dir
		if c.Moved {
			dir += " moved"
		}
		out = append(out, strings.Join([]string{dir, strings.Join(c.Env, ","), strings.Join(c.Words, ",")}, "|"))
		return ""
	})
	return out
}

// A command is read with the folder and the variables that it runs in, and in
// place of a wrapper the command that the wrapper runs.
func TestWalkReadsCommandsWithTheirFolderAndVariables(t *testing.T) {
	t.Parallel()
	for script, want := range map[string][]string{
		"ls -la 'a b'; pwd":                     {"/w||ls,-la,a b", "/w||pwd"},
		"cd x && git add . && cd - && ls":       {"/w/x moved||git,add,.", "/w moved||ls"},
		"(cd /y; ls); ls":                       {"/y moved||ls", "/w||ls"},
		"pushd x; ls; popd; ls":                 {"/w/x moved||ls", "/w moved||ls"},
		`cd "$X"; ls`:                           {"/w||ls"},
		"A=1 GIT_DIR=x git add .":               {"/w|A=1,GIT_DIR=x|git,add,."},
		"export GIT_DIR=x; git add .":           {"/w|GIT_DIR=x|git,add,."},
		"GIT_DIR=x; unset GIT_DIR; ls":          {"/w||ls"},
		"env GIT_DIR=x -C /y git add .":         {"/y moved|GIT_DIR=x|git,add,."},
		"timeout -k 5 10 git push":              {"/w||git,push"},
		"env -S 'git add' .":                    {"/w||git,add,."},
		"find . -exec git add {} +":             {"/w||git,add,{},+"},
		`flock /l -c "git push; ls"`:            {"/w||git,push", "/w||ls"},
		`bash -lc "cd x; $(echo git push)"; ls`: {"/w/x moved||git,push", "/w||echo,git,push", "/w||ls"},
		`sh -c "${CMD:-git push}"`:              {"/w||git,push", "/w||" + computed},
		`git push origin "$(ls)" :"$B"`:         {"/w||git,push,origin,,:$", "/w||ls"},
		"ls\nit's\n":                            {"/w||ls"},
	} {
		if got := calls(script); !slices.Equal(got, want) {
			t.Errorf("%q:\n got %q\nwant %q", script, got, want)
		}
	}
}

// The first refusal ends the reading and is the result.
func TestWalkEndsAtTheFirstRefusal(t *testing.T) {
	t.Parallel()
	read := 0
	got := Walk("a; b; c", "", nil, func(c Call) string {
		read++
		return map[string]string{"b": "no"}[c.Words[0]]
	})
	if got != "no" || read != 2 {
		t.Fatalf("refusal %q after %d commands", got, read)
	}
}

// Literal reads quotes and escapes as the shell does. Plain refuses also what
// the shell makes other words of.
func TestWords(t *testing.T) {
	t.Parallel()
	for word, want := range map[string]struct {
		text  string
		plain bool
	}{
		`a\ b'c d'"e\"f"`: {`a bc de"f`, true},
		`$'a\nb'`:         {"a\nb", true},
		`''`:              {"", true},
		`a*`:              {"a*", false},
		`{a,b}`:           {"{a,b}", false},
		`"a$B"`:           {"", false},
		`$(ls)`:           {"", false},
	} {
		f, err := syntax.NewParser().Parse(strings.NewReader("x "+word), "")
		if err != nil {
			t.Fatal(err)
		}
		w := f.Stmts[0].Cmd.(*syntax.CallExpr).Args[1]
		if got := Literal(w.Parts); got != want.text {
			t.Errorf("Literal(%s) = %q, want %q", word, got, want.text)
		}
		text, plain := Plain(w)
		if plain != want.plain || plain && text != want.text {
			t.Errorf("Plain(%s) = %q, %v; want %q, %v", word, text, plain, want.text, want.plain)
		}
	}
}

// A command near 64 KB takes a bounded amount of work to read.
func TestWalkReadsLargeCommandsWithBoundedWork(t *testing.T) {
	t.Parallel()
	const size = 64 << 10
	fill := func(unit string) string { return strings.Repeat(unit, size/len(unit)) }
	nest := func(open, inner, shut string) string {
		n := size / (len(open) + len(shut))
		return strings.Repeat(open, n) + inner + strings.Repeat(shut, n)
	}
	for name, text := range map[string]string{
		"lines before a parse error": fill("ls\n") + ")",
		"nested substitutions":       nest(`echo "$(`, "ls", `)"`),
		"nested loops":               nest("for a in b; do ", "ls", "; done"),
		"many words":                 "ls" + fill(" word1"),
		"many pipes":                 "ls" + fill(" | ls"),
		"many scripts":               fill(`sh -c "$(printf '%s ' "${a:-b}${c:-d}${e:-f}" x)"; `),
		"a script in scripts":        "sh -c " + nest(`"$(echo `, "ls", `)"`),
		"many choices":               fill(`sh -c "${a:-b}${c:-d}${e:-f}${g:-h}"; `),
	} {
		left := maxReading
		walk(text, 2, Call{left: &left}, func(Call) string { return "" })
		if used := maxReading - left; used > maxReading*11/10 {
			t.Errorf("%s took %d steps of %d", name, used, maxReading)
		}
	}
}
