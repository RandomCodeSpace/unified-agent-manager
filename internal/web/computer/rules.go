package computer

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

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
	// commands or the parts of a list, starts another command or hides a part of
	// the text is not one, nor is a bracket: PowerShell can start a new argument
	// after it.
	wordChar = "[^\\s\\p{Z}\\p{C};|&<>(){}`," + quotes + "\\[\\]]"
	lineChar = "(?:" + wordChar + "|[ \\[\\]])"
	// textChar is a character inside quotes.
	textChar = "(?:" + lineChar + "|,)"
	quoted   = `"` + textChar + `+"|'` + textChar + `+'`
)

var (
	// programWildcard is a wildcard where the name of a program or a cmdlet stands,
	// or in a statement that is not a command.
	programWildcard = regexp.MustCompile("(?:^|[;|&({\n])\\s*[$\\[][^;|&\n=]*\\*|" +
		"(?:(?:^|[;|&({\n])\\s*(?:[$\\[][^;|&\n]*=)?|=\\s|\\$\\S*=|(?i:\\b(?:return|throw|exit|in)\\s))\\s*(?:\\.\\s+)?(?:\"[^\"]*\"|'[^']*'|[^\\s\"'])*(?:\"[^\"]*|'[^']*)?\\*")
	// unclear can change how PowerShell reads the text after it, or is a quote
	// that looks like a different one.
	unclear = regexp.MustCompile("`|--%|@[\"']|[“”„‟‘’‚‛]")
	// restLost starts a comment, or options from a variable.
	restLost = regexp.MustCompile(`(?:^|[^\w/])[#@]`)
	// insideWord is the text before a # that is a part of an argument.
	insideWord = regexp.MustCompile(`[\w/]$`)
	// glued is the text before a wildcard that goes on with an option or with what
	// stands behind a closed quote or bracket, and variableName with the name of a
	// variable. PowerShell can start a new argument in there.
	glued        = regexp.MustCompile(`(?:(?:^|[\s,;|&(])(?:\p{Pd}(?:\w[^\s:]*)?|@\S*)|["')}\]][^\s,;|&(){}]*)$`)
	variableName = regexp.MustCompile(`\$[\w:.]*$`)
	// variablePath is a variable that starts a path. Any other one can be empty,
	// and then the argument after it takes its place.
	variablePath = regexp.MustCompile(`^\$[A-Za-z_]\w*(?::\w+)?[\\/]`)
	// PowerShell takes the quotes out of a word, so `."."` is `..` there.
	unquote = strings.NewReplacer(`"`, "", `'`, "")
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
	if r.Exact || !strings.Contains(r.Text, "*") {
		return nil
	}
	if programWildcard.MatchString(r.Text) {
		return errors.New("a rule must name the program: * cannot stand for the first word of a command")
	}
	_, err := wildcards(r.Text)
	return err
}

var errUnclear = errors.New("UAM cannot surely read this rule. A rule with * needs plain quotes that are closed, no backtick, and a space between an option and the *")

// wildcards finds the wildcards of a rule. It reads the quotes as PowerShell
// does, and refuses a rule in which that is not clear.
func wildcards(text string) ([]star, error) {
	if unclear.MatchString(text) {
		return nil, errUnclear
	}
	var found []star
	quote := byte(0)
	for i := 0; i < len(text); i++ {
		c, before, after := text[i], text[:i], text[i+1:]
		switch {
		case quote != 0 && c == quote:
			quote = 0
		case quote == 0 && (c == '"' || c == '\''):
			quote = c
		case quote == 0 && c == '#' && !insideWord.MatchString(before):
			return nil, errors.New("a rule with * cannot have a comment")
		case quote == '"' && c == '$' && after != "" && strings.ContainsAny(after[:1], "({"):
			return nil, errUnclear // quotes in there are not the ones out here
		case c == '*':
			k := star{at: i, end: i + 1, inside: quote != 0}
			if !k.inside && glued.MatchString(before) || variableName.MatchString(before) {
				return nil, errUnclear
			}
			if strings.HasPrefix(after, "*") {
				k.many, k.end, after = true, i+2, after[1:]
			}
			k.starts = strings.ContainsAny(before[len(before)-1:], " \t\n\"',;:|&({[]=")
			k.alone = !k.inside && strings.HasSuffix(before, " ") && (after == "" || after[0] == ' ')
			found = append(found, k)
			i = k.end - 1
		}
	}
	if quote != 0 {
		return nil, errUnclear
	}
	return found, nil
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
	if r.Exact || !strings.Contains(r.Text, "*") || checkRule(r) != nil {
		return false
	}
	stars, err := wildcards(r.Text)
	if err != nil {
		return false
	}
	var pattern strings.Builder
	pattern.WriteString(`\A`)
	end, inWord := 0, false
	for _, k := range stars {
		pattern.WriteString(regexp.QuoteMeta(r.Text[end:k.at]))
		end = k.end
		switch {
		case k.many && k.inside: // a quote of the command would end the ones of the rule
			pattern.WriteString("(" + textChar + "+)")
		case k.many:
			pattern.WriteString("((?:" + lineChar + "|" + quoted + ")+)")
		case k.alone:
			pattern.WriteString("(" + wordChar + "+|" + quoted + ")")
		default:
			pattern.WriteString("(" + wordChar + "+)")
		}
		inWord = inWord || !k.alone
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
	if strings.Contains(command, "--%") { // PowerShell does not read what follows
		return false
	}
	// A rule for a folder is not for the folders above it.
	if inWord && strings.Count(unquote.Replace(command), "..") > strings.Count(unquote.Replace(r.Text), "..") {
		return false
	}
	for i, text := range found[1:] {
		k, bare := stars[i], strings.Trim(text, `"'`)
		if !k.many {
			if !argument(bare, k) {
				return false
			}
			continue
		}
		// Only alone is ** any text: in a word or in quotes it stays there.
		if strings.HasSuffix(strings.TrimSpace(text), ":") || restLost.MatchString(text) || !k.alone && !staysThere(bare, k) {
			return false
		}
	}
	return true
}

// star is one wildcard of a rule, at the bytes at to end: many is **, inside is
// one in quotes, starts one at the start of an argument, and alone one that is
// the whole argument.
type star struct {
	at, end                     int
	many, inside, starts, alone bool
}

// argument reports whether text, for a *, is surely one argument and no option.
func argument(text string, k star) bool {
	// An option, a comment, or options from a variable.
	if first, _ := utf8.DecodeRuneInString(text); k.starts && (strings.ContainsRune("-/#@", first) || unicode.Is(unicode.Pd, first)) {
		return false
	}
	return staysThere(text, k)
}

// staysThere reports whether text, for a wildcard, cannot lead away from the
// words of the rule around it.
func staysThere(text string, k star) bool {
	// http://localhost:* is not for http://localhost:1@example.com.
	if !k.alone && strings.Contains(text, "@") {
		return false
	}
	rest := text
	if k.starts {
		rest = variablePath.ReplaceAllString(text, "")
	}
	return !strings.Contains(rest, "$") && (rest == text || !strings.HasSuffix(text, `\`))
}
