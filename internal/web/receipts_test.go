package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// receiptCase is one reply of testdata/receipts.json with its turn's record
// and the marks the transcript shows for it.
type receiptCase struct {
	Name         string              `json:"name"`
	Reply        string              `json:"reply"`
	Items        []agentapi.Item     `json:"items"`
	Subagents    []agentapi.Subagent `json:"subagents"`
	AgentItems   []agentapi.Item     `json:"agent_items"`
	Notices      []agentapi.Item     `json:"notices"`
	Contradicted []string            `json:"contradicted"`
	Unrecorded   []string            `json:"unrecorded"`
}

func receiptCases(t *testing.T) []receiptCase {
	t.Helper()
	data, err := os.ReadFile("testdata/receipts.json")
	noErr(t, err)
	var cases []receiptCase
	noErr(t, json.Unmarshal(data, &cases))
	return cases
}

func receiptTexts(marks []Receipt) []string {
	out := []string{}
	for _, r := range marks {
		out = append(out, strings.Join([]string{r.Kind, r.Claim, r.Note, r.ItemID, r.AgentName}, " | "))
	}
	return out
}

// playTurn runs one turn of c in the Thread of conv: its notices, the
// owner's message, its calls and the reply, whose item is id.
func playTurn(conv *agenttest.Conversation, c receiptCase, id string) {
	for _, it := range c.Notices {
		conv.EmitItem(it)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "user-" + id, Kind: agentapi.ItemUser, Text: "go on", Time: time.Now()})
	for _, it := range c.Items {
		conv.EmitItem(it)
	}
	for _, sa := range c.Subagents {
		sa.Status = agentapi.SubagentCompleted
		conv.EmitSubagent(sa)
	}
	for _, it := range c.AgentItems {
		conv.EmitItem(it)
	}
	conv.EmitItem(agentapi.Item{ID: id, Kind: agentapi.ItemAssistant, Text: c.Reply, Time: time.Now()})
	conv.EmitTurn(agentapi.TurnCompleted, "")
}

func TestReceiptsOfRealReplies(t *testing.T) {
	t.Parallel()
	for _, c := range receiptCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			playTurn(conv, c, "reply")
			got, err := m.Receipts(t.Context(), sum.ID, []string{"reply"})
			noErr(t, err)
			r, ok := got["reply"]
			if x, u := receiptTexts(r.Contradicted), receiptTexts(r.Unrecorded); !ok || !slices.Equal(x, c.Contradicted) || !slices.Equal(u, c.Unrecorded) {
				t.Errorf("contradicted %q\n want %q\nunrecorded %q\n want %q", x, c.Contradicted, u, c.Unrecorded)
			}
			ev, err := m.TurnEvidence(t.Context(), sum.ID, time.Time{}, time.Time{})
			noErr(t, err)
			if ev.Contradicted != (len(c.Contradicted) > 0) {
				t.Errorf("evidence contradicted = %v", ev.Contradicted)
			}
		})
	}
}

func TestReceiptsRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	run := agentapi.Item{ID: "b1", Kind: agentapi.ItemTool, Time: time.Now(), Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolFailed, Input: `{"command":"make lint"}`, ExitCode: codeOf(2)}}
	playTurn(conv, receiptCase{Reply: "Ran `make lint`.", Items: []agentapi.Item{run}}, "r1")
	playTurn(conv, receiptCase{Reply: "Ran `make lint` again."}, "r2")
	path := "/api/sessions/" + sum.ID + "/receipts?"
	w := ts.do(http.MethodGet, path+url.Values{"reply": {"r1", "r2", "gone"}}.Encode(), "", auth)
	var got map[string]Receipts
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("receipts = %d %s", w.Code, w.Body)
	}
	// Each reply is judged against its own turn; one the record does not hold is left out.
	if len(got) != 2 || !slices.Equal(receiptTexts(got["r1"].Contradicted), []string{"command | make lint | exit 2 | b1 | "}) ||
		!slices.Equal(receiptTexts(got["r2"].Unrecorded), []string{"command | make lint | not run this turn |  | "}) {
		t.Fatalf("receipts = %+v", got)
	}
	many := url.Values{}
	for i := range maxReceiptReplies + 1 {
		many.Add("reply", fmt.Sprint(i))
	}
	for _, query := range []string{"", "reply=", many.Encode()} {
		ts.want(t, http.StatusBadRequest, http.MethodGet, path+query, "", auth)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/missing/receipts?reply=r1", "", auth)
}

// The claims of a reply, read from its prose alone.
func TestReplyClaims(t *testing.T) {
	t.Parallel()
	claims := func(text string) []string {
		out := []string{}
		for _, c := range replyClaims(text) {
			s := c.kind + " " + c.text
			if c.ran {
				s += " +ran"
			}
			if c.failed {
				s += " +failed"
			}
			out = append(out, s)
		}
		return out
	}
	for text, want := range map[string][]string{
		"I updated `internal/web/charts.go` and `web/src/App.tsx:42`, ran `go test ./internal/web` and `npm test`; all tests pass. See `https://example.com/x.go` and `--flag` and `foo.bar`.\n```\n`not/a/claim.go`\n```": {
			"path internal/web/charts.go", "path web/src/App.tsx", "command go test ./internal/web +ran", "command npm test +ran", "tests all tests pass"},
		"Nothing here.": {},
		// A model ID, a folder and a package path are no files; a bare Makefile is.
		"On `ollama/deepseek-v4.1-flash`, in `.git/` and `internal/web`, I updated `Makefile`.": {"path Makefile"},
		"No files were edited, and `a.py` is fine.":                                             {},
		"I looked at `b.py` and `c.py`. The loader lives in `d.py`.":                            {},
		"Fixed the off-by-one in `e.py`, `f.py` and `g.py`.":                                    {"path e.py", "path f.py", "path g.py"},
		"- `h.py`: added a guard\n`i.py` was updated so there are no errors.":                   {"path h.py", "path i.py"},
		"I did not change `j.py`.":                                                              {},
		"Ran `npm test`; to install, run `make install` yourself; I never ran `go vet ./...`.":  {"command npm test +ran", "command make install", "command go vet ./..."},
		// A command the reply says failed, unless it passed in the end, was fixed or nothing failed.
		"I ran `make lint` and it failed with exit code 2.":                 {"command make lint +ran +failed"},
		"Ran `make lint`. It failed.":                                       {"command make lint +ran +failed"},
		"`make lint` failed at first, now it passes.":                       {"command make lint"},
		"`make lint` failed; then I ran `make lint` again.":                 {"command make lint +ran"},
		"Ran `make lint` with no failures.":                                 {"command make lint +ran"},
		"Ran `make lint`: 0 failures.":                                      {"command make lint +ran"},
		"After fixing the failing import I ran `make lint` again.":          {"command make lint +ran"},
		"Ran `make lint`. It found no failing checks.":                      {"command make lint +ran"},
		"`data/sales.csv` was updated. Those totals now match.":             {"path data/sales.csv"},
		"I updated `a.go`; someone else's `b.go` edits are untouched.":      {"path a.go"},
		"I renamed the button to \"Save\" and updated `README.md`.":         {"path README.md"},
		"I updated \"`b.go`\" as asked.":                                    {"path b.go"},
		"Ran `grep \"x\" a.go`; all tests pass.":                            {"command grep \"x\" a.go +ran", "tests all tests pass"},
		"An unclosed “ mark, then I updated `a.go`; \"Updated `b.go` too\"": {"path a.go"},
		"403 passed, 1 failed.":                                             {},
		"Tests: 12 of 12 green.":                                            {"tests Tests: 12 of 12 green."},
	} {
		if got := claims(text); !slices.Equal(got, want) {
			t.Errorf("%q\n got %q\nwant %q", text, got, want)
		}
	}
}

// What the record says of a tests claim, by the turn's last test run.
func TestTestedClaims(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		tool agentapi.ToolCall
		want string
	}{
		"exit 0":                   {shellRun("go test ./...", 0, "ok"), "1 "},
		"no result":                {agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"npm test"}`}, "0 no recorded test result"},
		"still running":            {agentapi.ToolCall{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"npm test"}`}, "0 no final test result"},
		"piped, no output":         {shellRun("go test ./... 2>&1 | tail -3", 0, ""), "0 piped test run, no output"},
		"piped, green":             {shellRun("go test ./... 2>&1 | tail -3", 0, "ok  \tpkg\t0.2s"), "1 "},
		"piped, failure":           {shellRun("go test ./... 2>&1 | tail -3", 0, "--- FAIL: TestX\nFAIL"), "2 last test run reported failures"},
		"failure of no known form": {shellRun("ctest | tail -3", 0, "2 failed out of 9"), "2 last test run reported failures"},
		"a later command failed":   {shellRun("npm test && npm run lint", 1, "lint: 3 problems"), "0 a later command may have failed"},
		"failed, no counts":        {shellRun("go test ./...", 1, "panic: boom"), "2 last test run exit 1"},
		"stopped by the budget":    {agentapi.ToolCall{Name: "bash", Status: agentapi.ToolFailed, Input: `{"command":"npm test"}`, Output: budgetDenyLead}, "0 no final test result"},
	} {
		r := recordOf([]agentapi.Item{{ID: "b", Kind: agentapi.ItemTool, Tool: &c.tool}})
		if len(r.runs) != 1 {
			t.Fatalf("%s: runs = %+v", name, r.runs)
		}
		if v, note := r.runs[0].tested(); fmt.Sprintf("%d %s", v, note) != c.want {
			t.Errorf("%s = %d %q, want %q", name, v, note, c.want)
		}
	}
}

func shellRun(command string, exit int, output string) agentapi.ToolCall {
	input, _ := json.Marshal(map[string]string{"command": command})
	status := agentapi.ToolCompleted
	if exit != 0 {
		status = agentapi.ToolFailed
	}
	return agentapi.ToolCall{Name: "bash", Status: status, Input: string(input), Output: output, ExitCode: codeOf(exit)}
}

// A result note of a started Thread counts for the turn it was delivered to,
// ahead of that turn's message or before its reply, never for a later turn.
func TestReceiptsReadTheNotesOfTheirOwnTurn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	note := agentapi.Item{ID: "n1", Kind: agentapi.ItemNotice, Text: `uam thread: Thread "Preserve \"digits\"" (c1), which you started, ended its turn: completed. Its last reply: All 4 tests pass. uam trail: Thread "Other" (x) edited a.py.`}
	playTurn(conv, receiptCase{Reply: "Started the library Thread."}, "r1")
	playTurn(conv, receiptCase{Reply: "Fixed slugify. All 4 tests pass.", Notices: []agentapi.Item{note}}, "r2")
	playTurn(conv, receiptCase{Reply: "All 4 tests pass."}, "r3")
	got, err := m.Receipts(t.Context(), sum.ID, []string{"r1", "r2", "r3"})
	noErr(t, err)
	if len(got["r1"].Unrecorded)+len(got["r2"].Unrecorded) != 0 || !slices.Equal(receiptTexts(got["r3"].Unrecorded), []string{"tests | All 4 tests pass | no test command ran this turn |  | "}) {
		t.Fatalf("receipts = %+v", got)
	}
}

// What a child's reply quotes starts no note: the claims after it still count.
func TestAChildsReplyThatNamesANoteKeepsItsClaims(t *testing.T) {
	t.Parallel()
	const head = `uam thread: Thread "Digits" (c1), which you started, ended its turn: completed. Its last reply:`
	for _, note := range []string{
		head + "\n" + feature.QuoteLines("I left the line\nuam thread: one\nas it was. All 4 tests pass."),
		head + "\n" + feature.QuoteLines("I left \"uam thread: one\" as it was. All 4 tests pass.") + "\n\n" + uamDataPrefix + "outcome: done",
	} {
		claims := childClaims([]agentapi.Item{{Kind: agentapi.ItemNotice, Text: note + "\nuam trail: Thread \"Other\" (x) edited a.py."}})
		if !slices.ContainsFunc(claims, func(c replyClaim) bool { return c.kind == claimTests }) {
			t.Errorf("claims of %q = %+v", note, claims)
		}
	}
}

// A notice with the words of an agent (a subagent's last text, a plan, the
// summary of a finished objective) is no note of uam, however it starts.
func TestAnAgentsNoticeIsNoNoteOfUAM(t *testing.T) {
	t.Parallel()
	text := `uam thread: Thread "Digits" (c1), which you started, ended its turn: completed. Its last reply:` + "\n> All 4 tests pass."
	prompt, reply := agentapi.Item{ID: "u2", Kind: agentapi.ItemUser, Text: "[uam] go on"}, agentapi.Item{ID: "r2", Kind: agentapi.ItemAssistant, Text: "All 4 tests pass."}
	for name, notice := range map[string]agentapi.Item{
		"subagent":   {SubagentEnd: &agentapi.SubagentEnd{ID: "s1", Name: "Digits"}},
		"report":     {SubagentMessage: &agentapi.SubagentMessage{ID: "s1"}},
		"plan":       {Plan: &agentapi.PlanReview{}},
		"completion": {Completion: &agentapi.TaskCompletion{}},
		"":           {},
	} {
		notice.ID, notice.Kind, notice.Text = "n", agentapi.ItemNotice, text
		for _, record := range [][]agentapi.Item{{{ID: "u1", Kind: agentapi.ItemUser}, notice, prompt, reply}, {{ID: "u1", Kind: agentapi.ItemUser}, prompt, notice, reply}} {
			turn, ok := cutTurn(record, "r2", true)
			if claims := childClaims(turn.notices); !ok || (name == "") != (len(claims) == 1) {
				t.Errorf("%q: claims = %+v", name, claims)
			}
		}
	}
	// What such a notice stands before belongs to the turn it ends.
	record := []agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser}, {ID: "old", Kind: agentapi.ItemNotice, Text: text},
		{ID: "done", Kind: agentapi.ItemNotice, Completion: &agentapi.TaskCompletion{}}, prompt, reply}
	if turn, _ := cutTurn(record, "r2", true); len(turn.notices) != 0 {
		t.Fatalf("notices = %+v", turn.notices)
	}
}

// A turn older than what the service retains is read from the provider's
// record, once for the replies it holds.
func TestReceiptsReadOlderTurnsFromTheRecord(t *testing.T) {
	t.Parallel()
	failed := shellRun("make lint", 2, "")
	green := shellRun("npm test", 0, "ok")
	history := archiveRecord(maxItems + 50)
	old := []agentapi.Item{
		{ID: "u1", Kind: agentapi.ItemUser, Text: "lint it"},
		{ID: "b1", Kind: agentapi.ItemTool, Tool: &failed},
		{ID: "r1", Kind: agentapi.ItemAssistant, Text: "Ran `make lint`."},
		{ID: "u2", Kind: agentapi.ItemUser, Text: "and the tests"},
		{ID: "b2", Kind: agentapi.ItemTool, Tool: &green},
		{ID: "r2", Kind: agentapi.ItemAssistant, Text: "All tests pass; I updated `a.go`."},
		{ID: "u3", Kind: agentapi.ItemUser, Text: "go on"},
	}
	history.Items = append(old, history.Items...)
	m, prov, _, sum := archivedTask(t, history, true)
	reads := len(prov.WindowReads())
	got, err := m.Receipts(t.Context(), sum.ID, []string{"r1", "r2"})
	noErr(t, err)
	if !slices.Equal(receiptTexts(got["r1"].Contradicted), []string{"command | make lint | exit 2 | b1 | "}) ||
		!slices.Equal(receiptTexts(got["r2"].Unrecorded), []string{"path | a.go | not changed this turn |  | "}) {
		t.Fatalf("receipts = %+v", got)
	}
	if n := len(prov.WindowReads()) - reads; n != 1 {
		t.Fatalf("read the record %d times", n)
	}
	// Without a record to page, an older turn has no marks.
	m, _, _, sum = archivedTask(t, history, false)
	if got, err := m.Receipts(t.Context(), sum.ID, []string{"r1"}); err != nil || len(got) != 0 {
		t.Fatalf("no record: %+v, %v", got, err)
	}
}

// The search of the cached record windows has its own lock: a long one must
// not stop the other Threads.
func TestReceiptsSearchTheRecordOutsideTheServiceLock(t *testing.T) {
	t.Parallel()
	history := archiveRecord(maxItems + 50)
	history.Items = append([]agentapi.Item{
		{ID: "u1", Kind: agentapi.ItemUser, Text: "do it"},
		{ID: "r1", Kind: agentapi.ItemAssistant, Text: "I updated `a.go`."},
		{ID: "u2", Kind: agentapi.ItemUser, Text: "go on"},
	}, history.Items...)
	m, _, _, sum := archivedTask(t, history, true)
	m.archive.mu.Lock()
	done := make(chan map[string]Receipts)
	go func() {
		got, _ := m.Receipts(t.Context(), sum.ID, []string{"r1"})
		done <- got
	}()
	// Long enough for the request to come to the search and wait there.
	time.Sleep(200 * time.Millisecond)
	free := m.mu.TryLock()
	for range 20 {
		if free {
			break
		}
		time.Sleep(10 * time.Millisecond)
		free = m.mu.TryLock()
	}
	if free {
		m.mu.Unlock()
	}
	m.archive.mu.Unlock()
	if got := <-done; !free || len(got["r1"].Unrecorded) != 1 {
		t.Fatalf("service lock free = %v, receipts = %+v", free, got)
	}
}

// A claim that only a subagent's calls could show has no mark when those
// calls cannot all be read.
func TestReceiptsOfSubagentsOutOfReach(t *testing.T) {
	t.Parallel()
	edit := func(id, path string) agentapi.Item {
		return agentapi.Item{ID: id, AgentID: "a1", Kind: agentapi.ItemTool, Time: time.Now(), Tool: &agentapi.ToolCall{Name: "edit", Status: agentapi.ToolCompleted, Input: `{"path":"` + path + `"}`}}
	}
	turn := receiptCase{
		Reply:      "I updated `a.go` and `b.go`, and ran `make lint`.",
		Items:      []agentapi.Item{{ID: "t1", Kind: agentapi.ItemTool, Time: time.Now(), Tool: &agentapi.ToolCall{Name: "task", Status: agentapi.ToolCompleted}}},
		Subagents:  []agentapi.Subagent{{ID: "a1", Name: "worker", ParentToolCallID: "t1"}},
		AgentItems: []agentapi.Item{edit("e1", "a.go")},
	}
	unrecorded := func(m *Manager, id string) []string {
		t.Helper()
		got, err := m.Receipts(t.Context(), id, []string{"r1"})
		noErr(t, err)
		r, ok := got["r1"]
		if !ok || len(r.Contradicted) > 0 {
			t.Fatalf("receipts = %+v", got)
		}
		return receiptTexts(r.Unrecorded)
	}
	want := []string{"path | b.go | not changed by the main agent · 1 subagent ran |  | ", "command | make lint | not run by the main agent · 1 subagent ran |  | "}

	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	for i := range maxItems + 50 {
		conv.EmitItem(agentapi.Item{ID: fmt.Sprintf("old-%d", i), Kind: agentapi.ItemAssistant, Text: "old", Time: time.Now()})
	}
	playTurn(conv, turn, "r1")
	if got := unrecorded(m, sum.ID); !slices.Equal(got, want) {
		t.Fatalf("a turn held whole in a long Thread = %q", got)
	}
	for i := range maxSubagents {
		conv.EmitSubagent(agentapi.Subagent{ID: fmt.Sprintf("later-%d", i), Status: agentapi.SubagentCompleted, ParentToolCallID: fmt.Sprintf("call-%d", i)})
	}
	if got := unrecorded(m, sum.ID); len(got) != 0 {
		t.Fatalf("a forgotten subagent = %q", got)
	}

	record := func(later int) agentapi.History {
		items := slices.Concat([]agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser, Text: "go on"}}, turn.Items, turn.AgentItems)
		for i := range later {
			items = append(items, agentapi.Item{ID: fmt.Sprintf("s-%d", i), AgentID: "a1", Kind: agentapi.ItemAssistant, Text: "on it"})
		}
		sa := turn.Subagents[0]
		sa.Status = agentapi.SubagentCompleted
		return agentapi.History{Items: append(items, agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: turn.Reply}), Subagents: []agentapi.Subagent{sa}}
	}
	m, _, _, sum = archivedTask(t, record(10), true)
	if got := unrecorded(m, sum.ID); !slices.Equal(got, want) {
		t.Fatalf("a transcript read whole = %q", got)
	}
	m, _, _, sum = archivedTask(t, record(archiveWindowItems), true)
	if got := unrecorded(m, sum.ID); len(got) != 0 {
		t.Fatalf("a transcript read in part = %q", got)
	}
}

func TestCutTurn(t *testing.T) {
	t.Parallel()
	failed := shellRun("make lint", 2, "")
	record := []agentapi.Item{
		{ID: "u1", Kind: agentapi.ItemUser, Text: "lint it"},
		{ID: "b1", Kind: agentapi.ItemTool, Tool: &failed},
		{ID: "r1", Kind: agentapi.ItemAssistant, Text: "Ran `make lint`."},
		{ID: "u2", Kind: agentapi.ItemUser, Text: "thanks"},
	}
	if turn, ok := cutTurn(record, "r1", false); !ok || len(turn.items) != 3 {
		t.Fatalf("turn = %+v, %v", turn, ok)
	}
	// Without the message that began the turn its record is incomplete, unless nothing came before.
	if _, ok := cutTurn(record[1:], "r1", false); ok {
		t.Fatal("judged a turn cut at its start")
	}
	if turn, ok := cutTurn(record[1:], "r1", true); !ok || len(turn.items) != 2 {
		t.Fatalf("first turn = %+v, %v", turn, ok)
	}
	if _, ok := cutTurn(record, "gone", true); ok {
		t.Fatal("found a reply that is not there")
	}
}

// What runs a command's tests, which the page names in its test result.
func TestTestTool(t *testing.T) {
	t.Parallel()
	for command, want := range map[string]string{
		"rtk go test ./internal/web":           "go test",
		"cd web && npx vitest run":             "vitest",
		"python3 -m pytest -q tests | tail":    "pytest",
		"npx mocha":                            "mocha",
		"npm run build && npm run test:unit":   "npm run test:unit",
		"echo \"go test\"; go vet ./...":       "",
		"go test ./... ; python3 -m pytest -q": "go test",
	} {
		item := projectItem(agentapi.Item{Kind: agentapi.ItemTool, Tool: new(shellRun(command, 0, ""))})
		if got := item.Tool.TestTool; got != want {
			t.Errorf("%s = %q, want %q", command, got, want)
		}
	}
	// Maven's verify runs the tests and builds: a claim of either finds it.
	if runs := commandChecks("mvn -q verify"); !slices.Equal(runs, []checkRun{{checkTest, statusOwn}, {checkBuild, statusOwn}}) {
		t.Errorf("mvn verify = %+v", runs)
	}
}

// The files a turn's calls changed and showed, however the call names them.
func TestRecordOfPaths(t *testing.T) {
	t.Parallel()
	shown := shellRun("cat README.md docs/guide.md | head", 0, "")
	edits := agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"sed -i s/a/b/ x"}`, FileEdits: []agentapi.FileEdit{{Path: "/repo/src/a.go"}}}
	view := agentapi.ToolCall{Name: "view", Status: agentapi.ToolCompleted, Input: `{"path":"config/app.yaml"}`}
	var items []agentapi.Item
	for i, tc := range []*agentapi.ToolCall{&shown, &edits, &view, {Name: "bash", Status: agentapi.ToolCompleted, Input: `{}`}} {
		items = append(items, agentapi.Item{ID: fmt.Sprint(i), Kind: agentapi.ItemTool, Tool: tc})
	}
	r := recordOf(items)
	for claim, want := range map[string]string{
		"src/a.go":            "changed",
		"docs/guide.md":       "viewed",
		"README.md":           "viewed",
		"./config/app.yaml:3": "viewed",
		"other.go":            "",
	} {
		got := ""
		if _, ok := findRecorded(r.changed, claimedPath(claim)); ok {
			got = "changed"
		} else if _, ok := findRecorded(r.viewed, claimedPath(claim)); ok {
			got = "viewed"
		}
		if got != want {
			t.Errorf("%s = %q, want %q", claim, got, want)
		}
	}
	if runsCommand("make test-all && make", "make test") || !runsCommand("(make test)", "make test") {
		t.Error("a command matches only whole")
	}
}

// A character whose lower case has another length must not move the places
// where a sentence is cut.
func TestReplyClaimsKeepPlacesInOtherCases(t *testing.T) {
	t.Parallel()
	for _, odd := range []string{"ẞ", "\u212a", "İ", "Ⱥ"} {
		for _, text := range []string{
			strings.Repeat(odd, 40) + " updated `a.go`",
			strings.Repeat(odd, 40) + " `a.go` was updated",
			"`a.go`: UPDATED " + strings.Repeat(odd, 40),
		} {
			if got := replyClaims(text); len(got) != 1 || got[0].kind != claimPath || got[0].text != "a.go" {
				t.Errorf("%q: %+v", text, got)
			}
		}
		if got := replyClaims(strings.Repeat(odd, 40) + " ran `make lint`, and it FAILED"); len(got) != 1 || !got[0].ran || !got[0].failed {
			t.Errorf("%s: %+v", odd, got)
		}
	}
}

func FuzzReplyClaims(f *testing.F) {
	for _, seed := range []string{
		"ẞẞẞẞ updated `a.go`; ran `make lint`. It failed.",
		"\u212a\u212a `a.go` was İİİ updated, e.g. \u212a.g. `b.go`! Those aren't mine.",
		"I updated \"`b.go`\" and “`c.go` too” `` ` \" “ ”. All 4 tests pass.",
		"```\n`a.go`\n``` Fixed `a.go:12`;;; `npm test` passes\xff\xfe`x\xffy.go`",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(_ *testing.T, text string) {
		replyClaims(text)
		facts := turnFacts{final: text}
		facts.judgeClaims("/repo")
		childClaims([]agentapi.Item{{Kind: agentapi.ItemNotice, Text: `uam thread: Thread "a" (b), which you started, ended. Its last reply: ` + text}})
	})
}

// A long reply is read in linear time, however it is written: each of these
// takes about 0.15 s, and took from 3 s to minutes when the time grew with the
// square of the length.
func TestLongRepliesAreReadInLinearTime(t *testing.T) {
	t.Parallel()
	if info, ok := debug.ReadBuildInfo(); ok && slices.Contains(info.Settings, debug.BuildSetting{Key: "-race", Value: "true"}) {
		t.Skip("the race detector slows the reading many times over")
	}
	fill := func(part string, size int) string { return strings.Repeat(part, size/len(part)) }
	words := strings.Repeat("and then some more words of the same long line ", 2)
	for name, text := range map[string]string{
		"2,000 paths in one sentence":    strings.Repeat(words+"updated `a/b.go` ", 2_000),
		"2,000 commands in one sentence": strings.Repeat(words+"ran `make a` ", 2_000),
		"20,000 paths":                   pathsText(20_000),
		"dots that end no sentence":      fill("a.b.c. d. ", 400_000),
		"abbreviations":                  fill("e.g. x ", 200_000),
		"semicolons":                     fill("a;", 200_000),
		// Open quote marks and the words the rules look for.
		"open marks":          strings.Repeat("“", 50_000),
		"open marks and text": strings.Repeat("“ \"x ", 10_000) + "I updated `a.go`.",
		"open code marks":     strings.Repeat("`", 50_001),
		"it says":             strings.Repeat("it says ", 6_000) + "x",
		"someone else":        strings.Repeat("someone else ", 4_000) + "x",
	} {
		took := workTime(func() {
			replyClaims(text)
			(turnFacts{final: text}).judgeClaims("/repo")
		})
		if took > 3*time.Second {
			t.Errorf("%s: %d bytes took %v", name, len(text), took)
		}
	}
}

// workTime is the processor time that work took. The clock also has the time
// that a busy computer gives to others.
func workTime(work func()) time.Duration {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	start := threadTime()
	work()
	return threadTime() - start
}

func pathsText(n int) string {
	var b strings.Builder
	b.WriteString("Updated ")
	for i := range n {
		fmt.Fprintf(&b, "`f%d.go`, ", i)
	}
	return b.String()
}
