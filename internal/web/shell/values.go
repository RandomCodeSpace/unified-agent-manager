// Package shell reads the commands of a shell script as text: which programs
// run, with which words, in which folder. It runs nothing, reads no file and
// keeps no state. The rules about what a command may do are those of its
// callers, such as the git guard.
package shell

import (
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"
)

const (
	// maxReading bounds the work of reading one command, in steps of about
	// a tenth of a microsecond: the parts of the script and the text they
	// give. A command over it is not read to its end.
	maxReading = 200_000
	// lineSteps, formatSteps and callSteps are the steps of parsing a line
	// of its own, of one use of a printf format, and of a word of a command
	// the git guard reads.
	lineSteps, formatSteps, callSteps = 150, 200, 5
	// computed stands in a word's text for a part that only the shell knows:
	// a character no command holds. A word is read as at most maxTexts texts.
	computed = string(rune(0xfdd0))
	maxTexts = 128
)

// printfNumbers are the signs of printf that take a number.
var printfNumbers = regexp.MustCompile(`%[-+ #0-9.]*[di]`)

// spend takes n steps from left, and reports whether the command is still read.
func spend(left *int, n int) bool {
	*left -= n
	return *left >= 0
}

// formatTexts are the texts printf makes of its format and arguments.
func formatTexts(args []*syntax.Word, left *int) []string {
	calls := [][]string{nil}
	for _, arg := range args {
		var more [][]string
		for _, text := range wordTexts(arg.Parts, left) {
			for _, call := range calls {
				more = append(more, append(slices.Clip(call), text))
			}
		}
		if calls = more; len(calls) > maxTexts {
			return []string{computed}
		}
	}
	var texts []string
	for _, call := range calls {
		if len(call) == 0 || strings.Contains(call[0], computed) {
			return []string{computed}
		}
		format, rest, text := call[0], call[1:], ""
		if strings.Contains(strings.Join(rest, ""), computed) {
			// A number the shell computes is text of its own.
			format = printfNumbers.ReplaceAllString(format, "%s")
		}
		// printf goes on with the format until it has used every argument.
		for {
			if !spend(left, formatSteps) {
				return []string{computed}
			}
			part, used, err := expand.Format(nil, format, rest)
			if err != nil {
				return []string{computed}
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

// printedTexts are the texts stmts print: what a lone echo or printf, or a cat
// of a here-document, says; else computed.
func printedTexts(stmts []*syntax.Stmt, left *int) []string {
	if len(stmts) != 1 {
		return []string{computed}
	}
	redirs := stmts[0].Redirs
	if call, ok := stmts[0].Cmd.(*syntax.CallExpr); ok && len(call.Args) > 0 {
		switch name := call.Args[0].Lit(); {
		case name == "cat" && len(call.Args) == 1 && len(redirs) == 1 && redirs[0].Hdoc != nil:
			return wordTexts(redirs[0].Hdoc.Parts, left)
		case len(redirs) > 0 || len(call.Args) < 2 || strings.HasPrefix(call.Args[1].Lit(), "-"):
		case name == "echo":
			parts := slices.Clone(call.Args[1].Parts)
			for _, arg := range call.Args[2:] {
				parts = append(append(parts, &syntax.Lit{Value: " "}), arg.Parts...)
			}
			return wordTexts(parts, left)
		case name == "printf":
			return formatTexts(call.Args[1:], left)
		}
	}
	return []string{computed}
}

// wordTexts returns the texts the parts of a word stand for, more than one with
// a ${a:-b}. A part that only the shell knows stands as computed, and so does a
// word with more than maxTexts texts.
func wordTexts(parts []syntax.WordPart, left *int) []string {
	texts := []string{""}
	for _, part := range parts {
		alts := []string{computed}
		switch p := part.(type) {
		case *syntax.Lit:
			alts = []string{unescape(p.Value, "")}
		case *syntax.SglQuoted:
			alts = []string{quoted(p)}
		case *syntax.DblQuoted:
			alts = wordTexts(p.Parts, left)
		case *syntax.ParamExp:
			if p.Exp != nil && p.Exp.Op <= syntax.AssignUnsetOrNull && p.Exp.Word != nil {
				alts = append(wordTexts(p.Exp.Word.Parts, left), computed)
			}
		case *syntax.CmdSubst:
			alts = printedTexts(p.Stmts, left)
		}
		if len(texts)*len(alts) > maxTexts {
			return []string{computed}
		}
		var joined []string
		size := 0
		for _, text := range texts {
			for _, alt := range alts {
				joined = append(joined, text+alt)
				size += len(text) + len(alt)
			}
		}
		if texts = joined; !spend(left, len(joined)+size/32) {
			return []string{computed}
		}
	}
	return texts
}
