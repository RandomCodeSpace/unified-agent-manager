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

const (
	// maxHeldText is the longest text a variable is followed with.
	maxHeldText = 4096
	// maxReading bounds the work of reading one command, in steps of about
	// a tenth of a microsecond: the parts of the script, the text they give
	// and the names judged. A command over it counts as not read.
	maxReading = 200_000
	// lineSteps, changeSteps, nameSteps and callSteps are the steps of
	// parsing a line of its own, of an expansion that changes a text, of
	// judging a name by the files on disk, and of a word of a command the
	// git guard reads.
	lineSteps, changeSteps, nameSteps, callSteps = 150, 200, 250, 5
)

// shellValues are the texts a script gives its own variables, by name, and
// what its command substitutions print with them. Each is read as every text
// it can hold; one the script makes in a way that is not followed here is
// built, and a word with it is unread. left is the work the command may
// still take to read: all its values share it, and over it all are built.
type shellValues struct {
	texts   map[string][]string
	printed map[*syntax.CmdSubst][]string
	left    *int
}

// spend takes n steps, and reports whether the command is still read.
func (v *shellValues) spend(n int) bool {
	*v.left -= n
	return *v.left >= 0
}

// none are no values, for a text the shell expands nothing in.
func (v *shellValues) none() *shellValues { return &shellValues{left: v.left} }

// walk is syntax.Walk, a step for each node.
func (v *shellValues) walk(n syntax.Node, visit func(syntax.Node) bool) {
	syntax.Walk(n, func(n syntax.Node) bool { return (n == nil || v.spend(1)) && visit(n) })
}

// gather adds to v what the script f gives its variables, wherever it
// does: a loop or a function can use one before the line that sets it. A $1
// holds what a function, set or a script of its own is given. joined are
// the texts put together with +=, and built where xargs is sent one.
func (v *shellValues) gather(f *syntax.File, home string) (joined []string) {
	hold := func(name string, texts ...string) {
		for _, t := range texts {
			held := v.texts[name]
			if !v.spend(1 + len(held)) {
				return
			}
			// The shell puts the home folder for a leading ~.
			if rest, tilde := strings.CutPrefix(t, "~"); tilde && home != "" && (rest == "" || rest[0] == '/') {
				t = home + rest
			}
			if len(t) > maxHeldText {
				t = built
			}
			if (strings.Contains(t, built) || !strings.Contains(t, computed)) && !slices.Contains(held, t) && len(held) <= maxTexts {
				v.texts[name], v.printed = append(slices.Clip(held), t), nil
			}
		}
	}
	read := func(w *syntax.Word) []string { return v.wordTexts(w.Parts, new(bool)) }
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
		v.walk(n, func(n syntax.Node) bool {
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
	// loops says for each node around whether a loop is around it.
	loops := []bool{false}
	v.walk(f, func(n syntax.Node) bool {
		inLoop := loops[len(loops)-1]
		switch n := n.(type) {
		case nil:
			loops = loops[:len(loops)-1]
			return true
		case *syntax.FuncDecl:
			if n.Name != nil {
				takesArgs[n.Name.Value] = true
			}
		case *syntax.ForClause, *syntax.WhileClause:
			inLoop = true
		case *syntax.Assign:
			looped[n] = inLoop
		}
		loops = append(loops, inLoop)
		return true
	})
	v.walk(f, func(n syntax.Node) bool {
		switch n := n.(type) {
		case *syntax.ParamExp:
			// ${a:=b} sets a.
			if n.Param != nil && n.Exp != nil && n.Exp.Word != nil && (n.Exp.Op == syntax.AssignUnset || n.Exp.Op == syntax.AssignUnsetOrNull) {
				hold(n.Param.Value, read(n.Exp.Word)...)
			}
		case *syntax.Assign:
			if n.Name == nil {
				break
			}
			name := n.Name.Value
			if n.Array != nil {
				for _, elem := range n.Array.Elems {
					if elem.Value != nil && *v.left >= 0 {
						hold(name, read(elem.Value)...)
					}
				}
			}
			if n.Value == nil {
				break
			}
			values, grows := read(n.Value), n.Append
			v.walk(n.Value, func(n syntax.Node) bool {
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
			for _, old := range append(slices.Clone(v.texts[name]), "") {
				for _, t := range values {
					if !v.spend(1) {
						return false
					}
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
				send(n.Y, v.print(n.X))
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
			case call[0] == "printf" && len(call) > 2 && strings.HasPrefix(call[1], "-v"):
				name, format := call[1][2:], 2
				if name == "" {
					name, format = call[2], 3
				}
				if name == "" { // the script computes it, so it can be any
					v.spend(maxReading)
				}
				hold(name, v.format(n.Args[format:])...)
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

// format are the texts printf makes of its format and arguments: exact,
// with computed for one that is, else built.
func (v *shellValues) format(args []*syntax.Word) []string {
	calls := [][]string{nil}
	for _, arg := range args {
		var more [][]string
		for _, text := range v.wordTexts(arg.Parts, new(bool)) {
			for _, call := range calls {
				more = append(more, append(slices.Clip(call), text))
			}
		}
		if calls = more; len(calls) > maxTexts {
			return []string{built}
		}
	}
	var texts []string
	for _, call := range calls {
		if len(call) == 0 || strings.Contains(strings.Join(call, ""), built) || strings.Contains(call[0], computed) {
			return []string{built}
		}
		format, rest, text := call[0], call[1:], ""
		if strings.Contains(strings.Join(rest, ""), computed) {
			// A number the shell computes is text of its own.
			format = printfNumbers.ReplaceAllString(format, "%s")
		}
		// printf goes on with the format until it has used every argument.
		for {
			if !v.spend(changeSteps) {
				return []string{built}
			}
			part, used, err := expand.Format(nil, format, rest)
			if err != nil {
				return []string{built}
			}
			if text += part; used == 0 || used >= len(rest) {
				break
			}
			rest = rest[used:]
		}
		texts = append(texts, strings.TrimRight(text, "\n"))
	}
	return texts
}

// print are the texts stmts give out: what a lone echo or printf, or a cat
// of a here-document, says; built when text of the script goes through
// another command; else computed, text from outside the script.
func (v *shellValues) print(stmts ...*syntax.Stmt) []string {
	if len(stmts) == 1 {
		redirs := stmts[0].Redirs
		if call, ok := stmts[0].Cmd.(*syntax.CallExpr); ok && len(call.Args) > 0 {
			switch name := call.Args[0].Lit(); {
			case name == "cat" && len(call.Args) == 1 && len(redirs) == 1 && redirs[0].Hdoc != nil:
				return v.none().wordTexts(redirs[0].Hdoc.Parts, new(bool))
			case name == "echo" && len(redirs) == 0 && len(call.Args) > 1 && !strings.HasPrefix(call.Args[1].Lit(), "-"):
				parts := slices.Clone(call.Args[1].Parts)
				for _, arg := range call.Args[2:] {
					parts = append(append(parts, &syntax.Lit{Value: " "}), arg.Parts...)
				}
				return v.wordTexts(parts, new(bool))
			case name == "printf" && len(redirs) == 0 && len(call.Args) > 1 && !strings.HasPrefix(call.Args[1].Lit(), "-"):
				return v.format(call.Args[1:])
			}
		}
	}
	own := func(w *syntax.Word) bool { return w != nil && spells(v.wordTexts(w.Parts, new(bool))) }
	text := computed
	for _, stmt := range stmts {
		v.walk(stmt, func(n syntax.Node) bool {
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

// substituted is print for a command substitution, worked out once for the
// values as they are.
func (v *shellValues) substituted(c *syntax.CmdSubst) []string {
	texts, known := v.printed[c]
	if !known {
		texts = v.print(c.Stmts...)
		if v.printed == nil {
			v.printed = map[*syntax.CmdSubst][]string{}
		}
		v.printed[c] = texts
	}
	return texts
}

// paramTexts are the texts of a parameter expansion: computed, and those
// v holds for its name or it gives itself (${a:-b}). One the shell
// changes (${a%x}) is changed the same way.
func (v *shellValues) paramTexts(p *syntax.ParamExp) []string {
	if p.Param == nil || p.Length || p.Excl && p.Index != nil {
		return []string{computed}
	}
	values := v.texts[p.Param.Value]
	index, _ := p.Index.(*syntax.Word)
	own := p.Exp != nil && p.Exp.Op <= syntax.AssignUnsetOrNull
	switch plain := p.Slice == nil && p.Repl == nil && p.Exp == nil; {
	case own && p.Exp.Word != nil:
		return append(append(v.wordTexts(p.Exp.Word.Parts, new(bool)), values...), computed)
	case len(values) == 0:
		return []string{computed}
	case p.Excl || p.Width || p.Names != 0 || p.Exp != nil && p.Exp.Op == syntax.OtherParamOps:
		return []string{built}
	case plain && index != nil && index.Lit() == "*" && len(values) > 1:
		// One text of them all, a space between, unless the script says else.
		if len(v.texts["IFS"]) > 0 {
			return []string{built}
		}
		return append(slices.Clone(values), strings.Join(values, " "))
	case plain, own, p.Slice != nil && (p.Index != nil || p.Param.Value == "@"):
		return values
	}
	// Another expansion in it is not worked out.
	known, texts := true, []string{computed}
	v.walk(p, func(n syntax.Node) bool {
		switch n.(type) {
		case *syntax.ParamExp, *syntax.CmdSubst:
			known = known && n == p
		}
		return true
	})
	one := *p
	one.Index, one.Param = nil, &syntax.Lit{Value: "v"}
	for _, value := range values {
		if !v.spend(changeSteps + len(value)/8) {
			return []string{built}
		}
		text, err := expand.Literal(&expand.Config{Env: expand.ListEnviron("v=" + value)}, &syntax.Word{Parts: []syntax.WordPart{&one}})
		if err != nil || !known || strings.Contains(value, built) {
			text = built
		}
		texts = append(texts, text)
	}
	return texts
}

// wordTexts returns the texts the parts of a word stand for, one for each
// choice of its brace lists and of the values v holds for a $name; with
// more than maxTexts the word is built. A part the shell computes stands as
// computed, and one it makes from text of the script as that text or as
// built. glob is set when an unquoted part holds a wildcard.
func (v *shellValues) wordTexts(parts []syntax.WordPart, glob *bool) []string {
	texts := []string{""}
	for _, part := range parts {
		alts := []string{computed}
		switch p := part.(type) {
		case *syntax.Lit:
			for i := 0; i < len(p.Value); i++ {
				switch {
				case p.Value[i] == '\\':
					i++
				case p.Value[i] == '[' && !strings.Contains(p.Value[i:], "]"):
					// A [ with no ] after it is text.
				case strings.IndexByte(globChars, p.Value[i]) >= 0:
					*glob = true
				}
			}
			alts = []string{shellUnescape(p.Value, "")}
		case *syntax.SglQuoted:
			alts = []string{sglQuoted(p)}
		case *syntax.DblQuoted:
			alts = v.wordTexts(p.Parts, new(bool))
		case *syntax.ParamExp:
			alts = v.paramTexts(p)
		case *syntax.CmdSubst:
			alts = v.substituted(p)
		case *syntax.ExtGlob:
			alts = []string{built}
		case *syntax.BraceExp:
			if p.Sequence && !strings.ContainsAny(p.Elems[0].Lit(), "0123456789") {
				alts = []string{built}
			}
			if !p.Sequence && len(p.Elems) > 0 {
				alts = nil
				for _, elem := range p.Elems {
					alts = append(alts, v.wordTexts(elem.Parts, glob)...)
				}
			}
		}
		if len(texts)*len(alts) > maxTexts {
			return []string{built}
		}
		joined, size := make([]string, 0, len(texts)*len(alts)), 0
		for _, text := range texts {
			for _, alt := range alts {
				joined = append(joined, text+alt)
				size += len(text) + len(alt)
			}
		}
		if texts = joined; !v.spend(len(joined) + size/32) {
			return []string{built}
		}
	}
	return texts
}
