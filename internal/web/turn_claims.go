package web

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// maxDetailCommand bounds a command quoted in a claim's detail.
const maxDetailCommand = 300

/* ---------- Claims ---------- */

var (
	// docPathRE matches a doc file: README, CHANGELOG, Markdown or docs/.
	docPathRE = regexp.MustCompile(`(?i)(?:^|/)(?:README|CHANGELOG|CONTRIBUTING)[^/]*$|\.(?:md|mdx|rst|adoc)$|(?:^|/)docs?/`)
	// noProblemRE are positive phrases built from negative words.
	noProblemRE = regexp.MustCompile(`\b(?:no|without|zero) (?:\w+ )?(?:issues|warnings|errors|problems|findings|failures|regressions)\b`)
	noFailedRE  = regexp.MustCompile(`\b(?:no|none of the|zero) (tests?|checks?|specs?) (?:failed|fail|failing)\b`)
	negationRE  = regexp.MustCompile(`\b(?:not|no|never|none|didn['’]t|don['’]t|doesn['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|won['’]t|couldn['’]t|can['’]t|cannot|unable|fail(?:s|ed|ing|ure|ures)?|errors?|broken|broke|skipp(?:ed|ing))\b`)
	goodRE      = regexp.MustCompile(`\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|successful(?:ly)?|clean(?:ly)?|ok)\b`)
	clauseRE    = regexp.MustCompile(`[;:,—–]|\b(?:and|but|although|though|while|whereas|except)\b`)
	testWordRE  = regexp.MustCompile(`\b(?:tests?|test suite|specs?)\b`)
	// passedWordRE claims passing tests without the word: "404 passed".
	passedWordRE = regexp.MustCompile(`\b\d+ passed\b|\b(?:everything|they) pass(?:es|ed)\b`)
	someFailedRE = regexp.MustCompile(`\b[1-9]\d* failed\b`)
	buildWordRE  = regexp.MustCompile(`\b(?:build|builds|built)\b`)
	compilesRE   = regexp.MustCompile(`\bcompiles?\b|\bcompiled (?:successfully|cleanly)\b`)
	vetWordRE    = regexp.MustCompile(`\b(?:go vet|vet)\b`)
	lintWordRE   = regexp.MustCompile(`\b(?:lint|linter|linters|linting|eslint|golangci-lint|clippy|ruff)\b`)
	typeWordRE   = regexp.MustCompile(`\b(?:type[- ]?check(?:s|ed|ing)?|types? check|tsc|mypy|pyright)\b`)
	docWordRE    = regexp.MustCompile(`\b(?:readme|changelog|docs|documentation|[\w-]+\.(?:md|mdx|rst))\b`)
	docVerbRE    = regexp.MustCompile(`\b(?:updat(?:e|es|ed)|add(?:s|ed)?|document(?:s|ed)?|describ(?:e|es|ed)|mention(?:s|ed)?|not(?:e|es|ed)|wrote|written|rewr(?:ote|itten)|fix(?:es|ed)?|chang(?:e|es|ed)|explain(?:s|ed)?|cover(?:s|ed)?)\b`)
	docNameRE    = regexp.MustCompile(`(?i)\b(README|CHANGELOG|CONTRIBUTING|[\w./-]+\.(?:md|mdx|rst))\b`)
	// notOwnRE marks a clause whose work is not the reply's own: someone
	// else's, what a text says ("it says I updated …"), or a request turned
	// down ("I can't send that").
	notOwnRE = regexp.MustCompile(`(?i)(?:\bnot|n['’]t)\s+(?:mine|ours|my\s+(?:changes?|edits?|work))\b|\b(?:by|from)\s+(?:someone|somebody)\s+else\b|\b(?:someone|somebody)\s+else(?:['’]s\b|\s+(?:\w+\s+)?(?:edited|updated|changed|modified|wrote|added|created|deleted|removed)\b)|\b(?:it|this|that|which)\s+(?:says|said|claims|claimed|states|stated)\s+(?:that\s+)?(?:I|we)\b|\bI\s+(?:can['’]t|cannot|won['’]t|will\s+not)\s+(?:send|say|state|claim|write|repeat|reply|use)\b`)
	// disownsRE is a sentence that disowns what the one before it named:
	// "Those aren't mine."
	disownsRE = regexp.MustCompile(`(?i)^(?:those|these|they|that|it|both|neither)\b[^.!?]*?(?:(?:\bnot|n['’]t)\s+(?:mine|ours|my\s+(?:changes?|edits?|work))|\b(?:someone|somebody)\s+else['’]s)\b`)
)

const claimDocs = "docs"

// claimTopics are what a sentence claims went well: tests, the build,
// linting, vetting, type checks or docs. A topic is claimed only where a
// clause naming it says nothing negative ("I did not run the tests, but the
// build passes" claims the build alone) and is the reply's own (not "it says
// I updated the docs" or "someone else's docs").
func claimTopics(sentence string) []string {
	s := strings.ToLower(sentence)
	s = noFailedRE.ReplaceAllString(s, "$1 ok")
	s = noProblemRE.ReplaceAllString(s, "ok")
	clauses := clauseRE.Split(s, -1)
	// A topic is claimed when a clause naming it is not negative.
	named := func(re *regexp.Regexp) bool {
		for _, c := range clauses {
			if re.MatchString(c) && !negationRE.MatchString(c) && !notOwnRE.MatchString(c) {
				return true
			}
		}
		return false
	}
	good := goodRE.MatchString(s)
	var out []string
	if good && named(testWordRE) || !someFailedRE.MatchString(s) && named(passedWordRE) {
		out = append(out, checkTest)
	}
	if good && named(buildWordRE) || named(compilesRE) {
		out = append(out, checkBuild)
	}
	if good && named(vetWordRE) {
		out = append(out, checkVet)
	} else if good && named(lintWordRE) {
		out = append(out, checkLint)
	}
	if good && named(typeWordRE) {
		out = append(out, checkTypecheck)
	}
	if docVerbRE.MatchString(s) && named(docWordRE) {
		out = append(out, claimDocs)
	}
	return out
}

var (
	codeFenceRE  = regexp.MustCompile("(?s)```.*?(?:```|$)")
	inlineCodeRE = regexp.MustCompile("`([^`\n]*)`")
	lineMarkRE   = regexp.MustCompile(`^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)`)
	boldRE       = regexp.MustCompile(`\*\*|__`)
)

// blankQuoted blanks, byte for byte in each of texts, the quoted words of
// line: they are what a text says, not what the reply claims. The quote marks
// stay, and so does a quoted name with no space ("README.md"). A mark with no
// closing one on the line is passed over, and not looked for again, so a line
// full of them is read in linear time.
func blankQuoted(line string, texts ...[]byte) {
	marks := `"“`
	for at := 0; marks != ""; {
		i := strings.IndexAny(line[at:], marks)
		if i < 0 {
			return
		}
		at += i
		first, last := `"`, `"`
		if line[at] != '"' {
			first, last = "“", "”"
		}
		at += len(first)
		n := strings.Index(line[at:], last)
		if n < 0 {
			marks = strings.Replace(marks, first, "", 1)
			continue
		}
		if strings.ContainsAny(line[at:at+n], " \t") {
			for _, text := range texts {
				for j := at; j < at+n; j++ {
					text[j] = ' '
				}
			}
		}
		at += n + len(last)
	}
}

// sentences are a final message's sentences: prose only (code blocks out,
// inline code marks dropped), list marks and headings stripped. own holds
// each one with its quoted words blanked: what it claims itself.
func sentences(text string) (out, own []string) {
	prose := inlineCodeRE.ReplaceAllString(codeFenceRE.ReplaceAllString(text, "\n"), "$1")
	for _, line := range strings.Split(prose, "\n") {
		line = strings.TrimSpace(boldRE.ReplaceAllString(lineMarkRE.ReplaceAllString(line, ""), ""))
		// Blanked byte for byte inside its quote marks, so a quote never ends
		// a sentence and both are cut at the same places.
		blanked := []byte(line)
		blankQuoted(line, blanked)
		quiet := string(blanked)
		for _, r := range splitSentences(quiet) {
			if s := line[r[0]:r[1]]; utf8.RuneCountInString(s) > 3 && utf8.RuneCountInString(s) <= 400 {
				out = append(out, s)
				own = append(own, strings.TrimSpace(quiet[r[0]:r[1]]))
			}
		}
	}
	return out, own
}

// splitSentences cuts a line after `.`, `!` or `?` followed by space and
// a word, a quote or a parenthesis, except after "e.g.", "i.e.", "etc.",
// "vs." and "...". It returns each sentence's byte range.
func splitSentences(line string) [][2]int {
	var out [][2]int
	start := 0
	for i := 0; i < len(line); i++ {
		if c := line[i]; c != '.' && c != '!' && c != '?' {
			continue
		}
		if j, ok := endsSentence(line, start, i); ok {
			out = append(out, [2]int{start, i + 1})
			start = j
		}
	}
	if rest := strings.TrimRight(line[start:], " \t"); rest != "" {
		out = append(out, [2]int{start, start + len(rest)})
	}
	return out
}

// endsSentence reports whether the `.`, `!` or `?` at i ends the sentence
// that began at start, and where the next one begins.
func endsSentence(line string, start, i int) (int, bool) {
	j := i + 1
	for j < len(line) && (line[j] == ' ' || line[j] == '\t') {
		j++
	}
	if j == i+1 || j == len(line) {
		return 0, false
	}
	next, _ := utf8.DecodeRuneInString(line[j:])
	if !unicode.IsLetter(next) && !unicode.IsDigit(next) && !strings.ContainsRune("_`\"'(", next) {
		return 0, false
	}
	head := line[start : i+1]
	if strings.HasSuffix(head, "...") || slices.ContainsFunc([]string{"e.g.", "i.e.", "etc.", "vs."}, func(abbr string) bool {
		n := len(head) - len(abbr)
		return n >= 0 && strings.EqualFold(head[n:], abbr) && (n == 0 || !isWordByte(head[n-1]))
	}) {
		return 0, false
	}
	return j, true
}

func isWordByte(b byte) bool {
	return b == '_' || b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// backers are the checks that back each claim topic.
var backers = map[string][]string{
	checkTest:      {checkTest},
	checkBuild:     {checkBuild, checkTypecheck},
	checkLint:      {checkLint, checkVet},
	checkVet:       {checkVet},
	checkTypecheck: {checkTypecheck, checkBuild},
}

var checkNoun = map[string]string{checkTest: "test run", checkBuild: "build", checkLint: "lint run", checkVet: "vet run", checkTypecheck: "type check"}

// judgeClaims judges each claim of the turn's final message against its
// evidence. A check topic is verified by the turn's last check of a backing
// kind passing, with no file other than a doc edited after it began, by the
// main agent or a subagent; a docs topic by an edit to a doc file, the named
// one when the sentence names one. A sentence with several topics is
// verified only when every topic is. Paths are relative to workdir.
func (f turnFacts) judgeClaims(workdir string) []EvidenceClaim {
	out := []EvidenceClaim{}
	var lastEdit time.Time
	var docs []string
	for _, e := range f.edits {
		p := relativeTo(e.path, workdir)
		if docPathRE.MatchString(p) {
			if !slices.Contains(docs, p) {
				docs = append(docs, p)
			}
		} else if e.at.After(lastEdit) {
			lastEdit = e.at
		}
	}
	shown, own := sentences(f.final)
	for i, sentence := range shown {
		// What its next sentence disowns is not the reply's claim.
		if i+1 < len(own) && disownsRE.MatchString(own[i+1]) {
			continue
		}
		topics := claimTopics(own[i])
		if len(topics) == 0 {
			continue
		}
		var backs []string
		reason := ""
		fail := func(why string) {
			if reason == "" {
				reason = why
			}
		}
		for _, topic := range topics {
			if topic == claimDocs {
				var stems []string
				named := docNameRE.FindAllStringSubmatch(own[i], -1)
				for _, n := range named {
					stem := strings.ToLower(n[1][strings.LastIndex(n[1], "/")+1:])
					stems = append(stems, strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(stem, ".md"), ".mdx"), ".rst"))
				}
				hit := slices.IndexFunc(docs, func(p string) bool {
					base := strings.ToLower(p[strings.LastIndex(p, "/")+1:])
					return len(stems) == 0 || slices.ContainsFunc(stems, func(stem string) bool { return strings.HasPrefix(base, stem) })
				})
				switch {
				case hit >= 0:
					backs = append(backs, "edited "+docs[hit])
				case len(named) > 0:
					fail("no edit to " + named[0][1] + " in this turn")
				default:
					fail("no doc file edited in this turn")
				}
				continue
			}
			last := -1
			for i, c := range f.checks {
				if slices.ContainsFunc(backers[topic], func(k string) bool { _, ok := c.outcomes[k]; return ok }) {
					last = i
				}
			}
			if last < 0 {
				fail("no " + checkNoun[topic] + " in this turn")
				continue
			}
			c := f.checks[last]
			outcome := outcomePass
			for _, k := range backers[topic] {
				if o, ok := c.outcomes[k]; ok && o != outcomePass {
					outcome = o
					if outcome == outcomeFail {
						break
					}
				}
			}
			switch {
			case outcome == outcomeFail:
				if c.Exit != nil && *c.Exit != 0 {
					fail(fmt.Sprintf("the last run failed (exit %d)", *c.Exit))
				} else {
					fail("the last run failed")
				}
			case outcome != outcomePass:
				fail("the last run’s result is unclear")
			case !lastEdit.Before(c.at):
				fail("files changed after the last run")
			default:
				how := c.Note
				if c.Exit != nil && c.Note == "" {
					how = fmt.Sprintf("exit %d", *c.Exit)
				}
				detail := oneLine(c.Command, maxDetailCommand)
				if topic == checkTest && c.Counts != "" {
					detail += " · " + c.Counts
				}
				backs = append(backs, detail+" · "+how)
			}
		}
		if reason != "" {
			out = append(out, EvidenceClaim{Text: sentence, Detail: "Not verified · " + reason})
		} else {
			out = append(out, EvidenceClaim{Text: sentence, Verified: true, Detail: strings.Join(backs, " · ")})
		}
	}
	return out
}
