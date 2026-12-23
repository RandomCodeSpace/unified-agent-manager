package web

import (
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"
)

// maxHeldText is the longest text a variable is followed with.
const maxHeldText = 4096

// The texts a script gives its own variables and command substitutions, for
// shellWords. Each is read as every text it can hold; one the script makes
// in a way that is not followed here is built, and a word with it is unread.

// gather adds to held what the script f gives its variables, wherever it
// does: a loop or a function can use one before the line that sets it. A $1
// holds what a function, set or a script of its own is given. joined are
// the texts put together with +=, and built where xargs is sent one.
func gather(f *syntax.File, held map[string][]string, home string) (joined []string) {
	hold := func(name string, texts ...string) {
		for _, t := range texts {
			// The shell puts the home folder for a leading ~.
			if rest, tilde := strings.CutPrefix(t, "~"); tilde && home != "" && (rest == "" || rest[0] == '/') {
				t = home + rest
			}
			if len(t) > maxHeldText {
				t = built
			}
			if (strings.Contains(t, built) || !strings.Contains(t, computed)) && !slices.Contains(held[name], t) && len(held[name]) <= maxTexts {
				held[name] = append(slices.Clip(held[name]), t)
			}
		}
	}
	read := func(w *syntax.Word) []string { return wordTexts(w.Parts, held, new(bool)) }
	place := func(first int, args []*syntax.Word) {
		for i, arg := range args {
			for _, name := range []string{strconv.Itoa(first + i), "@", "*"} {
				hold(name, read(arg)...)
			}
		}
	}
	// send gives the commands of n text of the script: a read holds a part
	// of it, and xargs makes words of it.
	send := func(n syntax.Node, texts []string) {
		if !spells(texts) {
			return
		}
		syntax.Walk(n, func(n syntax.Node) bool {
			if call, ok := n.(*syntax.CallExpr); ok && len(call.Args) > 0 {
				switch call.Args[0].Lit() {
				case "read", "mapfile", "readarray":
					for _, arg := range call.Args[1:] {
						hold(arg.Lit(), built)
					}
				case "xargs":
					joined = append(joined, texts...)
				}
			}
			return true
		})
	}
	takesArgs, looped := map[string]bool{"set": true}, map[*syntax.Assign]bool{}
	syntax.Walk(f, func(n syntax.Node) bool {
		switch n := n.(type) {
		case *syntax.FuncDecl:
			if n.Name != nil {
				takesArgs[n.Name.Value] = true
			}
		case *syntax.ForClause, *syntax.WhileClause:
			syntax.Walk(n, func(n syntax.Node) bool {
				if a, ok := n.(*syntax.Assign); ok {
					looped[a] = true
				}
				return true
			})
		}
		return true
	})
	syntax.Walk(f, func(n syntax.Node) bool {
		switch n := n.(type) {
		case *syntax.Assign:
			if n.Name == nil {
				break
			}
			name := n.Name.Value
			if n.Array != nil {
				for _, elem := range n.Array.Elems {
					if elem.Value != nil {
						hold(name, read(elem.Value)...)
					}
				}
			}
			if n.Value == nil {
				break
			}
			values, grows := read(n.Value), n.Append
			syntax.Walk(n.Value, func(n syntax.Node) bool {
				p, ok := n.(*syntax.ParamExp)
				grows = grows || ok && p.Param != nil && p.Param.Value == name
				return true
			})
			// Text added again and again can grow into any name, unless a
			// space keeps the pieces apart.
			if looped[n] && grows && slices.ContainsFunc(values, func(t string) bool { return spells([]string{t}) && !strings.ContainsAny(t, " \t\n") }) {
				hold(name, built)
			}
			if !n.Append {
				hold(name, values...)
				break
			}
			for _, old := range append(slices.Clone(held[name]), "") {
				for _, t := range values {
					if hold(name, old+t); len(joined) <= maxTexts {
						joined = append(joined, strings.ReplaceAll(old+t, built, computed))
					}
				}
			}
		case *syntax.WordIter:
			for _, item := range n.Items {
				for _, t := range read(item) {
					hold(n.Name.Value, append(strings.Fields(t), t)...)
				}
			}
		case *syntax.BinaryCmd:
			if n.Op == syntax.Pipe || n.Op == syntax.PipeAll {
				send(n.Y, printed(held, n.X))
			}
		case *syntax.Stmt:
			for _, r := range n.Redirs {
				if w := sentWord(r); w != nil {
					send(n, read(w))
				}
			}
		case *syntax.CallExpr:
			call := make([]string, len(n.Args), len(n.Args)+1)
			for i, w := range n.Args {
				call[i] = w.Lit()
			}
			switch {
			case len(call) == 0:
			case takesArgs[call[0]]:
				// set takes its values after --, or with no option before.
				place(1, n.Args[max(1, slices.Index(call, "--")+1):])
			case call[0] == "printf" && len(call) > 2 && call[1] == "-v":
				hold(call[2], built)
			}
			if i := slices.IndexFunc(call, func(w string) bool { return slices.Contains(shellNames, path.Base(w)) }); i >= 0 {
				if script := shellScriptAt(call[i:]); script > 0 {
					place(0, n.Args[i+script+1:])
				}
			}
		}
		return true
	})
	return joined
}

// sentWord is the text a redirection sends itself, nil for one that opens a
// file.
func sentWord(r *syntax.Redirect) *syntax.Word {
	if r.Op == syntax.WordHdoc {
		return r.Word
	}
	return r.Hdoc
}

// spells reports whether one of texts holds text of the script: a letter or
// digit, options and the signs of printf left out.
func spells(texts []string) bool {
	return slices.ContainsFunc(texts, func(t string) bool {
		return strings.Contains(t, built) || !strings.HasPrefix(t, "-") && strings.ContainsFunc(printfSigns.ReplaceAllString(t, ""), func(r rune) bool {
			return unicode.IsLetter(r) || unicode.IsDigit(r)
		})
	})
}

// printed are the texts stmts give out: what a lone echo, or a cat of a
// here-document, says; built when text of the script goes through another
// command; else computed, text from outside the script.
func printed(vars map[string][]string, stmts ...*syntax.Stmt) []string {
	if len(stmts) == 1 {
		redirs := stmts[0].Redirs
		if call, ok := stmts[0].Cmd.(*syntax.CallExpr); ok && len(call.Args) > 0 {
			switch name := call.Args[0].Lit(); {
			case name == "cat" && len(call.Args) == 1 && len(redirs) == 1 && redirs[0].Hdoc != nil:
				return wordTexts(redirs[0].Hdoc.Parts, nil, new(bool))
			case name == "echo" && len(redirs) == 0 && len(call.Args) > 1 && !strings.HasPrefix(call.Args[1].Lit(), "-"):
				parts := slices.Clone(call.Args[1].Parts)
				for _, arg := range call.Args[2:] {
					parts = append(append(parts, &syntax.Lit{Value: " "}), arg.Parts...)
				}
				return wordTexts(parts, vars, new(bool))
			}
		}
	}
	own := func(w *syntax.Word) bool { return w != nil && spells(wordTexts(w.Parts, vars, new(bool))) }
	text := computed
	for _, stmt := range stmts {
		syntax.Walk(stmt, func(n syntax.Node) bool {
			switch n := n.(type) {
			case *syntax.CmdSubst:
				return false // read with the word it is in
			case *syntax.CallExpr:
				if len(n.Args) > 0 && (n.Args[0].Lit() == "echo" || n.Args[0].Lit() == "printf") && slices.ContainsFunc(n.Args[1:], own) {
					text = built
				}
			case *syntax.Redirect:
				if own(sentWord(n)) {
					text = built
				}
			}
			return true
		})
	}
	return []string{text}
}

// paramTexts are the texts of a parameter expansion: computed, and those
// vars holds for its name or it gives itself (${a:-b}). One the shell
// changes (${a%x}) is changed the same way.
func paramTexts(p *syntax.ParamExp, vars map[string][]string) []string {
	if p.Param == nil || p.Length || p.Excl && p.Index != nil {
		return []string{computed}
	}
	values := vars[p.Param.Value]
	index, _ := p.Index.(*syntax.Word)
	own := p.Exp != nil && p.Exp.Op <= syntax.AssignUnsetOrNull
	switch plain := p.Slice == nil && p.Repl == nil && p.Exp == nil; {
	case own && p.Exp.Word != nil:
		return append(append(wordTexts(p.Exp.Word.Parts, vars, new(bool)), values...), computed)
	case len(values) == 0:
		return []string{computed}
	case p.Excl || p.Width || p.Names != 0 || p.Exp != nil && p.Exp.Op == syntax.OtherParamOps || index != nil && index.Lit() == "*" && len(values) > 1:
		return []string{built}
	case plain, own, p.Slice != nil && (p.Index != nil || p.Param.Value == "@"):
		return values
	}
	// Another expansion in it is not worked out.
	known, texts := true, []string{computed}
	syntax.Walk(p, func(n syntax.Node) bool {
		switch n.(type) {
		case *syntax.ParamExp, *syntax.CmdSubst:
			known = known && n == p
		}
		return true
	})
	one := *p
	one.Index, one.Param = nil, &syntax.Lit{Value: "v"}
	for _, value := range values {
		text, err := expand.Literal(&expand.Config{Env: expand.ListEnviron("v=" + value)}, &syntax.Word{Parts: []syntax.WordPart{&one}})
		if err != nil || !known || strings.Contains(value, built) {
			text = built
		}
		texts = append(texts, text)
	}
	return texts
}
