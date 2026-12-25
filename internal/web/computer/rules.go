package computer

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	// maxCommand is what the owner can still read on the question.
	maxCommand = 8 << 10
	maxRules   = 200
)

// A rule allows one command, or with `*` and `**` a family of them
// (docs/guide/my-computer.md "Allowed commands"). A command that a rule does not
// surely mean gets the question: so each doubt below is a "no".
//
// PowerShell takes some characters outside ASCII as a space, a dash or a quote.
// None of them is ever part of a wildcard.
const (
	quotes = `"'“”„‟‘’‚‛`
	// wordChar is a character of an argument without quotes. What separates
	// commands, starts another one or hides a part of the text is not one, nor is
	// a bracket: PowerShell can start a new argument after it.
	wordChar = "[^\\s\\p{Z}\\p{C};|&<>(){}`" + quotes + "\\[\\]]"
	textChar = "(?:" + wordChar + "|[ \\[\\]])"
	quoted   = `"` + textChar + `+"|'` + textChar + `+'`
)

var (
	wildcard = regexp.MustCompile(`\*\*?`)
	// programWildcard is a wildcard where the name of a program or a cmdlet stands.
	programWildcard = regexp.MustCompile("(?:^|[;|&({\n])\\s*(?:\\.\\s+)?(?:[\"'][^\"']*|\\S*)\\*")
	// restLost starts a comment, options from a variable, or a text that PowerShell
	// does not read.
	restLost = regexp.MustCompile(`(?:^|[^\w/])[#@]|--%`)
	// variablePath is a variable that starts a path. Any other one can be empty,
	// and then the argument after it takes its place.
	variablePath = regexp.MustCompile(`^\$[A-Za-z_]\w*(?::\w+)?[\\/]`)
)

// hidden is a character that the owner cannot see, or that looks like a space.
func hidden(r rune) bool {
	return r != '\n' && r != '\t' && r != ' ' && (unicode.Is(unicode.C, r) || unicode.Is(unicode.Z, r))
}

// checkText refuses a command or a rule that the owner cannot read whole.
func checkText(what, text string) error {
	switch i := strings.IndexFunc(text, hidden); {
	case strings.TrimSpace(text) == "":
		return fmt.Errorf("give the %s", what)
	case len(text) > maxCommand:
		return fmt.Errorf("the %s is longer than %d KB, so the owner cannot read all of it", what, maxCommand>>10)
	case i >= 0:
		return fmt.Errorf("the %s has a character that the owner cannot see: %U", what, []rune(text[i:])[0])
	}
	return nil
}

// checkRule refuses a rule that allows any program.
func checkRule(r store.WebComputerRule) error {
	if err := checkText("rule", r.Text); err != nil {
		return err
	}
	if !r.Exact && programWildcard.MatchString(r.Text) {
		return errors.New("a rule must name the program: * cannot stand for the first word of a command")
	}
	return nil
}

// allowing is the rule that allows the whole command.
func allowing(rules []store.WebComputerRule, command string) (store.WebComputerRule, bool) {
	i := slices.IndexFunc(rules, func(r store.WebComputerRule) bool { return matches(r, command) })
	if i < 0 {
		return store.WebComputerRule{}, false
	}
	return rules[i], true
}

func matches(r store.WebComputerRule, command string) bool {
	if r.Text == command {
		return true
	}
	stars := wildcard.FindAllStringIndex(r.Text, -1)
	if r.Exact || len(stars) == 0 || checkRule(r) != nil {
		return false
	}
	var kinds []star
	var pattern strings.Builder
	pattern.WriteString(`\A`)
	end, inWord := 0, false
	for _, at := range stars {
		pattern.WriteString(regexp.QuoteMeta(r.Text[end:at[0]]))
		end = at[1]
		before, after := r.Text[:at[0]], r.Text[at[1]:]
		k := star{many: at[1]-at[0] == 2}
		k.starts = before != "" && strings.ContainsAny(before[len(before)-1:], " \t\n\"',;:|&({[]=")
		// Inside the quotes of the rule, a quote of the command would end them.
		inside := strings.Count(before, `"`)%2 == 1 || strings.Count(before, "'")%2 == 1
		k.alone = !inside && strings.HasSuffix(before, " ") && (after == "" || after[0] == ' ')
		kinds = append(kinds, k)
		switch {
		case k.many && inside:
			pattern.WriteString("(" + textChar + "+)")
		case k.many:
			pattern.WriteString("((?:" + textChar + "|" + quoted + ")+)")
		case k.alone:
			pattern.WriteString("(" + wordChar + "+|" + quoted + ")")
		default:
			inWord = true
			pattern.WriteString("(" + wordChar + "+)")
		}
	}
	pattern.WriteString(regexp.QuoteMeta(r.Text[end:]) + `\z`)
	re, err := regexp.Compile(pattern.String())
	if err != nil {
		return false
	}
	found := re.FindStringSubmatch(command)
	if found == nil {
		return false
	}
	// A program can read \" as a quote inside its argument, which then goes on over
	// the rest of the rule.
	for _, q := range []string{`\"`, `\'`} {
		if strings.Count(command, q) > strings.Count(r.Text, q) {
			return false
		}
	}
	// A rule for a folder is not for the folders above it.
	if inWord && strings.Count(command, "..") > strings.Count(r.Text, "..") {
		return false
	}
	for i, text := range found[1:] {
		if kinds[i].many {
			if end := strings.TrimSpace(text); strings.HasSuffix(end, ",") || strings.HasSuffix(end, ":") || restLost.MatchString(text) {
				return false
			}
		} else if !argument(strings.Trim(text, `"'`), kinds[i]) {
			return false
		}
	}
	return true
}

// star is one wildcard of a rule: many is **, starts is one at the start of an
// argument, and alone one that is the whole argument.
type star struct{ many, starts, alone bool }

// argument reports whether text, for a *, is surely one argument and no option.
func argument(text string, k star) bool {
	// http://localhost:* is not for http://localhost:1@example.com.
	if !k.alone && strings.Contains(text, "@") {
		return false
	}
	for i, item := range strings.Split(text, ",") {
		// Behind a comma the next argument is a part of the list, also an option of the rule.
		if item == "" {
			return false
		}
		// An option, a comment, or options from a variable.
		if first := []rune(item)[0]; (i > 0 || k.starts) && (strings.ContainsRune("-/#@", first) || unicode.Is(unicode.Pd, first)) {
			return false
		}
		rest := variablePath.ReplaceAllString(item, "")
		if strings.Contains(rest, "$") || rest != item && strings.HasSuffix(item, `\`) {
			return false
		}
	}
	return true
}
