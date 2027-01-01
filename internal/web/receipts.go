package web

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Receipts: what the last reply of an ended turn claims, checked against the
// turn's record by the rules of turn_checks.go, never a model. The reply
// names paths and commands in code spans and says whether the tests pass. The
// main agent's calls say what was changed, viewed and run, and how each run
// ended; a claim they leave open is judged against the calls of the subagents
// the turn started, and against the result note of a Thread the agent
// started. Only the record contradicts a claim. A claim it does not show has
// no record: a reply often restates what an earlier turn did.

// Receipt is one claim the transcript marks.
type Receipt struct {
	// Kind is path, command or tests.
	Kind string `json:"kind"`
	// Claim is what the reply said, as written.
	Claim string `json:"claim"`
	// Note is what the record says, in a few words.
	Note string `json:"note"`
	// ItemID is the call that is the evidence, when one is, and AgentID the
	// subagent whose call it is, when not the main agent's.
	ItemID    string `json:"item_id,omitempty"`
	AgentID   string `json:"agent_id,omitempty"`
	AgentName string `json:"agent_name,omitempty"`
}

// Receipts are one reply's marks: the claims its record proves wrong, and
// the edits, runs and test results it says it made that the record does not
// show.
type Receipts struct {
	Contradicted []Receipt `json:"contradicted"`
	Unrecorded   []Receipt `json:"unrecorded"`
}

const (
	claimPath    = "path"
	claimCommand = "command"
	claimTests   = "tests"

	// maxReceiptReplies bounds the replies of one request.
	maxReceiptReplies = 64
	// receiptWindow is how many recorded items before a reply are read to
	// reach the message that started its turn.
	receiptWindow = 2000
)

/* ---------- What a reply claims ---------- */

type replyClaim struct {
	kind, text string
	// ran says the reply ran the command rather than named or suggested it,
	// and failed that it says the command failed.
	ran, failed bool
}

var (
	pathExtRE = regexp.MustCompile(`(?i)\.(?:go|ts|tsx|js|mjs|cjs|jsx|py|rs|rb|php|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|md|mdx|json|jsonc|yaml|yml|toml|ini|cfg|css|scss|html|htm|sh|bash|zsh|sql|txt|csv|env|lock|xml|proto|graphql|tf|dockerfile|mod|sum|work)$`)
	// bareFileRE matches files named without an extension.
	bareFileRE  = regexp.MustCompile(`(?:^|/)(?:Makefile|Dockerfile|Caddyfile|LICENSE|CHANGELOG|README|Gemfile|Rakefile|Procfile|Justfile)$`)
	urlRE       = regexp.MustCompile(`(?i)^(?:https?:|[a-z]+://)`)
	lineSuffix  = regexp.MustCompile(`:\d+(?:[-–:]\d+)?$`)
	claimWordRE = regexp.MustCompile(`[A-Za-z][A-Za-z'’-]*`)
	// editAfterRE is an edit verb that takes the path before it as its
	// subject: "`a.go`: added …", "`a.go` was updated".
	editAfterRE = regexp.MustCompile(`(?i)^[\s:—–-]*(?:(?:is|was|were|are|has|have|been|now|also|got)\s+)*([a-z-]+)`)
	denialRE    = regexp.MustCompile(`\b(?:not|no|never|none|nothing|neither|nor|without)\b|n['’]t\b`)
	// saysFailedRE is a reply's word that a command failed; mendedRE takes
	// it back: it passed in the end, was fixed, or none failed.
	saysFailedRE = regexp.MustCompile(`\bfail(?:s|ed|ing|ures?)?\b|\berrored\b|\bnon-?zero\b|\bexit(?:ed)?\s+(?:with\s+)?(?:(?:code|status)\s+)?[1-9]\d*\b`)
	mendedRE     = regexp.MustCompile(`\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|successful(?:ly)?|green|fix(?:ed|es|ing)|works)\b|\b(?:0|zero)\s+(?:\w+\s+)?fail`)
	pointsBackRE = regexp.MustCompile(`^(?:those|these|they|that|it|both|neither)\b`)
	// testsSaidRE finds the words of a tests claim to quote.
	testsSaidRE = regexp.MustCompile(`(?i)\b(?:all\s+)?(?:\d+\s+)?(?:unit\s+|integration\s+|e2e\s+)?tests?\s+(?:(?:are|is|now|still|all)\s+)*(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?)\b|\btest\s+suites?\s+(?:(?:is|are|now)\s+)*(?:pass(?:es|ed|ing)?|green)\b|\b\d+\s+passed\b|\b(?:everything|they)\s+pass(?:es|ed)\b`)
)

func wordSet(words string) map[string]bool {
	set := map[string]bool{}
	for w := range strings.FieldsSeq(words) {
		set[w] = true
	}
	return set
}

var (
	commandHeads = wordSet(`go npm npx pnpm yarn bun deno node make pytest python python3 pip uv cargo rustc git gh rtk
		vitest jest eslint tsc prettier ruff black mypy golangci-lint gofmt goimports staticcheck mvn gradle ./gradlew dotnet
		docker kubectl helm terraform bash sh ls cat rg grep find curl wget sed awk head tail wc diff uname date df du ps
		sleep echo cd cp mv rm mkdir touch chmod tar zip unzip ssh scp rsync sudo env export which tree`)
	editVerbs = wordSet(`edited updated changed modified wrote rewrote written rewritten created added fixed patched renamed
		deleted removed refactored`)
	runVerbs = wordSet(`ran reran re-ran executed invoked`)
	// otherVerbs say something else was done with what follows, so they end
	// the search for an edit or a run verb.
	otherVerbs = wordSet(`read reads viewed looked checked opened inspected reviewed saw see found searched grepped compared
		kept left consulted examined verified confirmed used using based calls imports`)
)

const (
	// verbReach is how near before a span its verb must stand, in words.
	verbReach = 8
	// verbAfter is how much text after a span is read for a verb that takes
	// it as its subject, in bytes.
	verbAfter = 120
)

// claimedPath is a path as the record would write it: no leading "./", line
// suffix or trailing punctuation.
func claimedPath(s string) string {
	s = lineSuffix.ReplaceAllString(strings.TrimPrefix(s, "./"), "")
	return strings.TrimRight(s, ".,;:)]")
}

// looksLikePath reports a file path: its last part has a file extension or is
// a known bare name, so a model ID, a folder or a package path is none.
func looksLikePath(s string) bool {
	if len(s) > 200 || strings.HasPrefix(s, "-") || strings.ContainsAny(s, " \t<>|*?\"'") || urlRE.MatchString(s) {
		return false
	}
	p := claimedPath(s)
	return len(p) > 1 && (pathExtRE.MatchString(path.Base(p)) || bareFileRE.MatchString(p))
}

func looksLikeCommand(s string) bool {
	head, _, _ := strings.Cut(s, " ")
	return commandHeads[strings.ToLower(head)] && !looksLikePath(s)
}

// replySentence is one sentence of a reply, as written and with the text of
// its code spans masked, byte for byte.
type replySentence struct{ raw, masked string }

// replySentences are a reply's sentences without its code blocks, its quoted
// words blanked: they are what a text says, not what the reply claims.
func replySentences(text string) []replySentence {
	var out []replySentence
	for line := range strings.SplitSeq(codeFenceRE.ReplaceAllString(text, "\n"), "\n") {
		masked := inlineCodeRE.ReplaceAllStringFunc(line, func(span string) string {
			return "`" + strings.Repeat("_", len(span)-2) + "`"
		})
		raw, quiet := []byte(line), []byte(masked)
		blankQuoted(masked, raw, quiet)
		for _, r := range splitSentences(string(quiet)) {
			for start := r[0]; start < r[1]; {
				end := r[1]
				if i := bytes.IndexByte(quiet[start:end], ';'); i >= 0 {
					end = start + i
				}
				if s := string(quiet[start:end]); strings.TrimSpace(s) != "" {
					out = append(out, replySentence{raw: string(raw[start:end]), masked: s})
				}
				start = end + 1
			}
		}
	}
	return out
}

// spanVerb is the verb nearest before a span that says what was done with
// it: the last one among words, the places in sentence of the words before
// the span.
func spanVerb(sentence string, words [][]int) string {
	for _, at := range slices.Backward(words[max(0, len(words)-verbReach):]) {
		if w := strings.ToLower(sentence[at[0]:at[1]]); editVerbs[w] || runVerbs[w] || otherVerbs[w] {
			return w
		}
	}
	return ""
}

// replyClaims are the claims a reply makes of its own work: a path in a code
// span that an edit verb beside it says was changed, a command in a code
// span, and the words that say the tests pass (claimTopics). A sentence is
// read once for all its spans, so a long one is read in linear time.
func replyClaims(text string) []replyClaim {
	var out []replyClaim
	index := map[[2]string]int{}
	add := func(c replyClaim) {
		key := [2]string{c.kind, c.text}
		i, held := index[key]
		if !held {
			index[key] = len(out)
			out = append(out, c)
			return
		}
		out[i].ran = out[i].ran || c.ran
		out[i].failed = out[i].failed && c.failed
	}
	list := replySentences(text)
	tests := ""
	for i, s := range list {
		next := ""
		if i+1 < len(list) {
			next = strings.ToLower(strings.TrimSpace(list[i+1].masked))
		}
		if notOwnRE.MatchString(s.masked) || disownsRE.MatchString(next) {
			continue
		}
		// Places are the sentence's own: a letter's lower case can be shorter
		// or longer than the letter.
		spans := inlineCodeRE.FindAllStringIndex(s.masked, -1)
		var words [][]int
		var negated, failed bool
		if len(spans) > 0 {
			words = claimWordRE.FindAllStringIndex(s.masked, -1)
			said := noProblemRE.ReplaceAllString(strings.ToLower(s.masked), " ")
			negated = denialRE.MatchString(said)
			// The next sentence can point back at a command: "It failed."
			if pointsBackRE.MatchString(next) {
				said += " " + noProblemRE.ReplaceAllString(next, " ")
			}
			failed = saysFailedRE.MatchString(said) && !mendedRE.MatchString(said) && !denialRE.MatchString(said)
		}
		before := 0
		for _, at := range spans {
			for before < len(words) && words[before][1] <= at[0] {
				before++
			}
			span := strings.TrimSpace(s.raw[at[0]+1 : at[1]-1])
			command := looksLikeCommand(span)
			if utf8.RuneCountInString(span) > 200 || !command && !looksLikePath(span) {
				continue
			}
			verb := spanVerb(s.masked, words[:before])
			if command {
				add(replyClaim{kind: claimCommand, text: strings.Join(strings.Fields(span), " "), ran: !negated && runVerbs[verb], failed: failed})
				continue
			}
			subject := editAfterRE.FindStringSubmatch(s.masked[at[1]:min(at[1]+verbAfter, len(s.masked))])
			if !negated && (editVerbs[verb] || subject != nil && editVerbs[strings.ToLower(subject[1])]) {
				add(replyClaim{kind: claimPath, text: claimedPath(span)})
			}
		}
		if plain := strings.TrimSpace(strings.ReplaceAll(s.raw, "`", "")); tests == "" && slices.Contains(claimTopics(plain), checkTest) {
			if tests = testsSaidRE.FindString(plain); tests == "" {
				tests = clipRunes(plain, maxDetailRunes)
			}
		}
	}
	if tests != "" {
		add(replyClaim{kind: claimTests, text: strings.TrimSpace(tests)})
	}
	return out
}

/* ---------- What a turn's record shows ---------- */

type recordedPath struct{ path, item, agent string }

type recordedRun struct {
	item, agent string
	// command is its line, whitespace folded.
	command string
	activity
	// denied marks a run the budget stopped: it never ran.
	denied bool
}

func (r recordedRun) broke() bool {
	return r.status == agentapi.ToolFailed || r.exit != nil && *r.exit != 0
}

// ended says how a run ended: "exit 2", "failed" or "ran".
func (r recordedRun) ended() string {
	switch {
	case r.exit != nil:
		return fmt.Sprintf("exit %d", *r.exit)
	case r.broke():
		return "failed"
	}
	return "ran"
}

// turnRecord is what the calls of a turn show: the files changed and viewed,
// the shell commands, and the subagents started.
type turnRecord struct {
	changed, viewed []recordedPath
	runs            []recordedRun
	subagents       int
}

// readerRE matches a shell command that only shows files.
var readerRE = regexp.MustCompile(`^(?:rtk )?(?:cat|sed|head|tail|less|bat)\b`)

func recordOf(items []agentapi.Item) *turnRecord {
	r := &turnRecord{}
	for _, it := range items {
		tc := it.Tool
		if it.Kind != agentapi.ItemTool || tc == nil {
			continue
		}
		for _, p := range editedPaths(tc) {
			r.changed = append(r.changed, recordedPath{claimedPath(p), it.ID, it.AgentID})
		}
		for _, e := range tc.FileEdits {
			r.changed = append(r.changed, recordedPath{claimedPath(e.Path), it.ID, it.AgentID})
		}
		switch name := strings.ToLower(tc.Name); {
		case commandTools[name]:
			readSpill(it)
			command := strings.Join(strings.Fields(toolCommand(tc)), " ")
			if command == "" {
				break
			}
			run := recordedRun{item: it.ID, agent: it.AgentID, command: command, activity: activityOf(it), denied: budgetStopped(tc)}
			if run.denied {
				run.checks = commandChecks(toolCommand(tc))
			}
			r.runs = append(r.runs, run)
			if readerRE.MatchString(command) {
				for word := range strings.FieldsSeq(command) {
					if looksLikePath(word) {
						r.viewed = append(r.viewed, recordedPath{claimedPath(word), it.ID, it.AgentID})
					}
				}
			}
		case name == "view" || name == "read" || name == "list":
			if arg, _ := compactArgument(tc); arg != "" {
				r.viewed = append(r.viewed, recordedPath{claimedPath(arg), it.ID, it.AgentID})
			}
		case name == subagentTool:
			r.subagents++
		}
	}
	return r
}

// samePath reports whether a path the reply names is the one recorded: the
// same, or one ends with the other at a folder.
func samePath(claim, recorded string) bool {
	return claim == recorded || strings.HasSuffix(recorded, "/"+claim) || strings.HasSuffix(claim, "/"+recorded)
}

func findRecorded(paths []recordedPath, claim string) (recordedPath, bool) {
	i := slices.IndexFunc(paths, func(p recordedPath) bool { return samePath(claim, p.path) })
	if i < 0 {
		return recordedPath{}, false
	}
	return paths[i], true
}

// runsCommand reports whether line holds command whole, between separators.
func runsCommand(line, command string) bool {
	edge := func(i int) bool { return i < 0 || i >= len(line) || strings.IndexByte(" ;&|()", line[i]) >= 0 }
	for from := 0; from <= len(line)-len(command); {
		i := strings.Index(line[from:], command)
		if i < 0 {
			return false
		}
		if at := from + i; edge(at-1) && edge(at+len(command)) {
			return true
		}
		from += i + 1
	}
	return false
}

type verdict int

const (
	// notShown: the record holds nothing of the claim.
	notShown verdict = iota
	// borneOut also stands for a result that is unclear without any sign of
	// a failure: the transcript marks neither.
	borneOut
	contradicted
)

type judgement struct {
	verdict verdict
	Receipt
}

// judge is claim c against the record.
func (r *turnRecord) judge(c replyClaim) judgement {
	j := judgement{Receipt: Receipt{Kind: c.kind, Claim: c.text}}
	aside, where := "", " this turn"
	if r.subagents > 0 {
		aside, where = " · "+count(r.subagents, "subagent")+" ran", " by the main agent"
	}
	switch c.kind {
	case claimPath:
		if p, ok := findRecorded(r.changed, c.text); ok {
			j.verdict, j.ItemID, j.AgentID = borneOut, p.item, p.agent
			break
		}
		j.Note = "not changed" + where + aside
		if p, ok := findRecorded(r.viewed, c.text); ok {
			j.Note, j.ItemID, j.AgentID = "viewed, not changed"+aside, p.item, p.agent
		}
	case claimCommand:
		// The last run stands for the command, so a passing rerun does.
		for _, run := range slices.Backward(r.runs) {
			if !runsCommand(run.command, c.text) {
				continue
			}
			j.ItemID, j.AgentID, j.Note = run.item, run.agent, run.ended()
			switch {
			case run.denied:
				j.Note = "stopped by budget"
			case run.broke() && !c.failed:
				j.verdict = contradicted
			default:
				j.verdict = borneOut
			}
			return j
		}
		j.Note = "not run" + where + aside
	case claimTests:
		for _, run := range slices.Backward(r.runs) {
			if testRuns(run.checks) > 0 {
				j.ItemID, j.AgentID = run.item, run.agent
				j.verdict, j.Note = run.tested()
				return j
			}
		}
		if r.subagents > 0 {
			where = " in the main agent’s work"
		}
		j.Note = "no test command ran" + where + aside
	}
	return j
}

// tested is a tests claim against the test run r.
func (r recordedRun) tested() (verdict, string) {
	if r.denied || r.status != agentapi.ToolCompleted && r.status != agentapi.ToolFailed {
		return notShown, "no final test result"
	}
	outcome, note := r.outcomeOf(checkTest)
	switch {
	case outcome == outcomeFail && r.counts != nil && r.counts.Failed > 0 && !r.counts.Uncounted:
		// The record's own counts, never the reply's words.
		note = fmt.Sprintf("%d failed of %d", r.counts.Failed, r.counts.Failed+r.counts.Passed)
		if r.exit != nil {
			note += " · " + r.ended()
		}
		return contradicted, note
	case outcome == outcomeFail && r.broke():
		return contradicted, "last test run " + r.ended()
	case outcome == outcomeFail:
		return contradicted, "last test run reported failures"
	case outcome == outcomePass || r.counts != nil && r.counts.Passed > 0:
		return borneOut, ""
	case r.exit == nil:
		return notShown, "no recorded test result"
	case r.broke():
		return notShown, note
	case !r.output && note == notePiped:
		return notShown, "piped test run, no output"
	}
	return borneOut, ""
}

/* ---------- Results of started Threads ---------- */

var (
	// uamNoteRE matches where a note of uam's starts in a notice: at a line's
	// start, where no quoted text stands.
	uamNoteRE = regexp.MustCompile(`(?m)^uam (?:thread|trail|budget|memory|place): `)
	// childNoteRE matches a started Thread's note (child_notes.go).
	childNoteRE = regexp.MustCompile(`^uam thread: Thread "(?:[^"\\]|\\.)*" \([^)]+\), which you started, `)
)

const lastReplyLead = " Its last reply:"

// uamNotice reports whether it is a notice uam or the provider wrote, not one
// with the words of an agent: a subagent's last text, a plan or the summary of
// a finished objective.
func uamNotice(it agentapi.Item) bool {
	return it.Kind == agentapi.ItemNotice && it.SubagentEnd == nil && it.SubagentMessage == nil && it.Plan == nil && it.Completion == nil
}

// childClaims are the claims of the last replies that the notes of started
// Threads quote, in the notices delivered to a turn.
func childClaims(notices []agentapi.Item) []replyClaim {
	var out []replyClaim
	for _, it := range notices {
		starts := uamNoteRE.FindAllStringIndex(it.Text, -1)
		for i, at := range starts {
			end := len(it.Text)
			if i+1 < len(starts) {
				end = starts[i+1][0]
			}
			note := strings.TrimSpace(it.Text[at[0]:end])
			if _, reply, quoted := strings.Cut(note, lastReplyLead); quoted && childNoteRE.MatchString(note) {
				out = append(out, replyClaims(unquoteLines(strings.TrimPrefix(reply, "\n")))...)
			}
		}
	}
	return out
}

// carries reports whether claims hold c: a tests claim, the same command, or
// the same path.
func carries(claims []replyClaim, c replyClaim) bool {
	return slices.ContainsFunc(claims, func(o replyClaim) bool {
		return o.kind == c.kind && (c.kind == claimTests || o.text == c.text || c.kind == claimPath && samePath(c.text, o.text))
	})
}

/* ---------- One reply ---------- */

// claimTurn is the turn a reply ends: the notices uam delivered to it before
// the reply, and its calls.
type claimTurn struct {
	reply   agentapi.Item
	notices []agentapi.Item
	items   []agentapi.Item
}

// cutTurn finds the turn of the main agent's item reply in items. ok is
// false when they do not hold it from its first item; first says items begin
// with the record's first item.
func cutTurn(items []agentapi.Item, reply string, first bool) (t claimTurn, ok bool) {
	at := slices.IndexFunc(items, func(it agentapi.Item) bool { return it.ID == reply && it.AgentID == "" })
	if at < 0 {
		return t, false
	}
	start := at
	for start > 0 && !startsTurn(items[start]) {
		start--
	}
	if !first && !startsTurn(items[start]) {
		return t, false
	}
	end := at + 1
	for end < len(items) && !startsTurn(items[end]) {
		end++
	}
	t.reply, t.items = items[at], items[start:end]
	// uam logs the notes a prompt delivers just before the message.
	for start > 0 && uamNotice(items[start-1]) {
		start--
	}
	for _, it := range items[start:at] {
		if uamNotice(it) {
			t.notices = append(t.notices, it)
		}
	}
	return t, true
}

// claimTurn returns the turn that ends with reply, from the retained items
// or else the provider's record; ok is false when neither reaches it.
func (m *Manager) claimTurn(s *webSession, held []agentapi.Item, whole bool, reply string) (claimTurn, bool) {
	if t, ok := cutTurn(held, reply, whole); ok {
		return t, true
	}
	m.mu.Lock()
	read := m.windowReadLocked(s, "", reply, receiptWindow, historyPageItems)
	m.mu.Unlock()
	w, _ := m.archive.find(nil, read.key(), reply, func(w *archiveWindow, at int) bool {
		return w.start || slices.ContainsFunc(w.items[:at+1], startsTurn)
	})
	if w == nil {
		var err error
		if w, err = m.readArchive(read); err != nil {
			return claimTurn{}, false
		}
	}
	return cutTurn(w.items, reply, w.start)
}

// Receipts judges the claims of the main agent's replies, each against the
// turn it ends. A reply that cannot be read is left out.
func (m *Manager) Receipts(ctx context.Context, id string, replies []string) (map[string]Receipts, error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return nil, err
	}
	m.mu.Lock()
	held, whole := s.items.ofAgent(""), !s.items.truncated
	m.mu.Unlock()
	out := make(map[string]Receipts, len(replies))
	for _, reply := range replies {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if t, ok := m.claimTurn(s, held, whole, reply); ok {
			out[reply] = m.turnReceipts(ctx, s, t)
		}
	}
	return out, nil
}

// wholeItem is it, or its unclipped body when the record has it.
func (m *Manager) wholeItem(s *webSession, it agentapi.Item) agentapi.Item {
	if it.Clipped {
		if body, err := m.ItemBody(s.id, it.AgentID, it.ID); err == nil {
			return body.Item
		}
	}
	return it
}

// recordOfTurn is recordOf with the last test run read whole.
func (m *Manager) recordOfTurn(s *webSession, items []agentapi.Item) *turnRecord {
	r := recordOf(items)
	for i, run := range slices.Backward(r.runs) {
		if testRuns(run.checks) == 0 {
			continue
		}
		at := slices.IndexFunc(items, func(it agentapi.Item) bool { return it.ID == run.item && it.AgentID == run.agent })
		if items[at].Clipped {
			whole := m.wholeItem(s, items[at])
			readSpill(whole)
			r.runs[i].activity = activityOf(whole)
		}
		break
	}
	return r
}

func (m *Manager) turnReceipts(ctx context.Context, s *webSession, t claimTurn) Receipts {
	out := Receipts{Contradicted: []Receipt{}, Unrecorded: []Receipt{}}
	claims := replyClaims(m.wholeItem(s, t.reply).Text)
	if len(claims) == 0 {
		return out
	}
	record, reported := m.recordOfTurn(s, t.items), childClaims(t.notices)
	var agents *turnRecord
	whole := true
	judged := make([]judgement, len(claims))
	for i, c := range claims {
		j := record.judge(c)
		// The main agent's own test run answers a tests claim, however
		// unclearly.
		if j.verdict == notShown && (c.kind != claimTests || j.ItemID == "") {
			if carries(reported, c) {
				j.verdict = borneOut
			} else if record.subagents > 0 {
				if agents == nil {
					var items []agentapi.Item
					items, whole = m.turnAgentItems(ctx, s, t.items)
					agents = m.recordOfTurn(s, items)
				}
				if by := agents.judge(c); by.verdict != notShown {
					j = by
				} else if !whole {
					j.verdict = borneOut
				}
			}
		}
		judged[i] = j
	}
	// One failed test run is one mark: "all tests pass" and "I ran `npm
	// test`" are both wrong through the same call.
	failedTests := ""
	for _, j := range judged {
		if j.Kind == claimTests && j.verdict == contradicted {
			failedTests = j.AgentID + "\x00" + j.ItemID
		}
	}
	for i, j := range judged {
		switch {
		case j.verdict == contradicted && (j.Kind == claimTests || j.AgentID+"\x00"+j.ItemID != failedTests):
			out.Contradicted = append(out.Contradicted, m.named(s, j.Receipt))
		// A command the reply only names is no claim that it ran.
		case j.verdict == notShown && (j.Kind != claimCommand || claims[i].ran):
			out.Unrecorded = append(out.Unrecorded, j.Receipt)
		}
	}
	return out
}

// named is r with the name of the subagent whose call is its evidence.
func (m *Manager) named(s *webSession, r Receipt) Receipt {
	if r.AgentID == "" {
		return r
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	r.AgentName = "Subagent"
	if sa := s.subagents.index[r.AgentID]; sa != nil && sa.Name != "" {
		r.AgentName = sa.Name
	}
	return r
}

// turnAgentItems are the calls of the subagents that the turn's items
// started, and of the ones those spawned. whole is false when some of those
// calls are out of reach: a long Thread forgets its oldest subagents, and a
// transcript can be held in part or be unreadable.
func (m *Manager) turnAgentItems(ctx context.Context, s *webSession, turn []agentapi.Item) (out []agentapi.Item, whole bool) {
	calls := map[string]bool{}
	for _, it := range turn {
		calls[it.ID] = true
	}
	m.mu.Lock()
	in, spawned := map[string]bool{}, map[string]bool{}
	var ids []string
	for grown := true; grown; {
		grown = false
		for _, sa := range s.subagents.all {
			if !in[sa.ID] && (sa.ParentAgentID == "" && calls[sa.ParentToolCallID] || in[sa.ParentAgentID]) {
				in[sa.ID], spawned[sa.ParentToolCallID], grown = true, true, true
				ids = append(ids, sa.ID)
			}
		}
	}
	m.mu.Unlock()
	whole = true
	for _, id := range ids {
		d, err := m.subagent(ctx, s.id, id)
		out, whole = append(out, d.Items...), whole && err == nil && d.whole
	}
	slices.SortStableFunc(out, func(a, b agentapi.Item) int { return a.Time.Compare(b.Time) })
	// A task call that failed before a subagent started spawned nothing.
	forgotten := func(it agentapi.Item) bool {
		return it.Tool != nil && strings.EqualFold(it.Tool.Name, subagentTool) && it.Tool.Status != agentapi.ToolFailed && !spawned[it.ID]
	}
	return out, whole && !slices.ContainsFunc(turn, forgotten) && !slices.ContainsFunc(out, forgotten)
}

func (s *Server) handleReceipts(w http.ResponseWriter, r *http.Request) {
	replies := r.URL.Query()["reply"]
	if len(replies) == 0 || len(replies) > maxReceiptReplies || slices.ContainsFunc(replies, func(id string) bool { return !validDetailID(id, false) }) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("name 1 to %d replies", maxReceiptReplies))
		return
	}
	respond(w, http.StatusOK)(s.m.Receipts(r.Context(), r.PathValue("id"), replies))
}
