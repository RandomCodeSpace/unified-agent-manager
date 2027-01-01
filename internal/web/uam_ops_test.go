package web

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

func uamReadCall(t *testing.T, conv *agenttest.Conversation, args string) agentapi.HostToolResult {
	t.Helper()
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, Arguments: json.RawMessage(args)})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func uamReadJSON(t *testing.T, conv *agenttest.Conversation, args string, value any) {
	t.Helper()
	res := uamReadCall(t, conv, args)
	if res.Failed || !strings.HasPrefix(res.Text, uamDataPrefix) || len(res.Text) > uamMaxBytes {
		t.Fatalf("read %s: %+v", args, res)
	}
	if err := json.Unmarshal([]byte(strings.TrimPrefix(res.Text, uamDataPrefix)), value); err != nil {
		t.Fatal(err)
	}
}

type uamTestPage struct {
	Rows []map[string]any `json:"rows"`
	More int              `json:"more"`
	Next string           `json:"next"`
	Note map[string]any   `json:"note"`
}

func TestUAMReadProjectScope(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	other, _ := createSession(t, m, prov)
	var page uamTestPage
	uamReadJSON(t, conv, `{"op":"projects"}`, &page)
	if len(page.Rows) != 1 || page.Rows[0]["id"] != caller.ProjectID {
		t.Fatalf("projects: %+v", page)
	}
	for _, mode := range []store.Mode{store.ModeSafe, store.ModeAssisted} {
		setSession(m, caller.ID, func(s *webSession) { s.mode = mode })
		for _, args := range []string{
			fmt.Sprintf(`{"op":"tasks","args":{"project":%q}}`, other.ProjectID),
			fmt.Sprintf(`{"op":"task","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"changes","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"search","args":{"query":"x","project":%q}}`, other.ProjectID),
		} {
			if res := uamReadCall(t, conv, args); !res.Failed || !strings.Contains(res.Text, "requires Allow all") {
				t.Fatalf("%s read escaped project: %+v", mode, res)
			}
		}
	}
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
	uamReadJSON(t, conv, `{"op":"projects"}`, &page)
	if len(page.Rows) != 3 { // and No Project
		t.Fatalf("Yolo projects: %+v", page)
	}
	var row uamTaskRow
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"task","args":{"id":%q}}`, other.ID), &row)
	if row.ID != other.ID {
		t.Fatalf("Yolo task: %+v", row)
	}
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"tasks","args":{"project":%q}}`, other.ProjectID), &page)
	if len(page.Rows) != 1 || page.Rows[0]["id"] != other.ID {
		t.Fatalf("Yolo tasks: %+v", page)
	}
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"changes","args":{"id":%q}}`, other.ID), &page)
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, other.ID), &page)
	setSession(m, caller.ID, func(s *webSession) { s.modeChange.unknown = true })
	if res := uamReadCall(t, conv, fmt.Sprintf(`{"op":"task","args":{"id":%q}}`, other.ID)); !res.Failed {
		t.Fatal("unknown permission mode allowed cross-project read")
	}
}

func TestUAMPeersAndLaunchPermissions(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	other, _ := createSession(t, m, prov)
	tagAll(m)
	setModeOf(m, other.ID, store.ModeSafe, false)
	_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(true)})
	noErr(t, err)
	check := func(wantPeer, launch bool) {
		t.Helper()
		var page uamTestPage
		uamReadJSON(t, conv, `{"op":"peers"}`, &page)
		if wantPeer {
			if len(page.Rows) != 1 || page.Rows[0]["id"] != other.ID || page.Rows[0]["project"] != other.ProjectID {
				t.Fatalf("peers = %+v", page)
			}
		} else if len(page.Rows) != 0 {
			t.Fatalf("unexpected peers = %+v", page)
		}
		var sense map[string]any
		uamReadJSON(t, conv, `{"op":"sense"}`, &sense)
		if sense["thread_messages"] != true || sense["allow_all_launch"] != launch {
			t.Fatalf("messaging = %v, launch = %v", sense["thread_messages"], sense["allow_all_launch"])
		}
	}
	// The tag names the peers, whatever the permissions and the Projects are.
	setModeOf(m, caller.ID, store.ModeSafe, false)
	check(true, false)
	setModeOf(m, other.ID, store.ModeYolo, false)
	check(true, false)
	setModeOf(m, caller.ID, store.ModeYolo, true)
	check(true, false)
	untag(m, caller.ID)
	check(false, false)
	tagAll(m)
	setModeOf(m, caller.ID, store.ModeYolo, false)
	check(true, true)
	setSession(m, caller.ID, func(s *webSession) { s.origin.spawnedBy = "parent" })
	check(true, true) // a started Thread too
	setSession(m, caller.ID, func(s *webSession) { s.origin.spawnedBy = ""; s.budget.limit.Credits = 10 })
	setSession(m, other.ID, func(s *webSession) { s.budget.limit.Reached = true })
	check(false, false)
	setSession(m, other.ID, func(s *webSession) { s.budget.limit.Reached = false; s.stage = StageSettled })
	check(false, false)

	call := agentapi.HostToolCall{TaskID: caller.ID, Name: uamToolName, AgentID: "sub", Arguments: json.RawMessage(`{"op":"peers"}`)}
	if r := conv.Request().CallTool(t.Context(), call); !r.Failed || !strings.Contains(r.Text, "subagent") {
		t.Fatalf("subagent peers = %+v", r)
	}
	_, err = m.UpdateSettings(SettingsPatch{ThreadMessages: new(false)})
	noErr(t, err)
	if r := uamReadCall(t, conv, `{"op":"peers"}`); !r.Failed || !strings.Contains(r.Text, whyMessagesOff) {
		t.Fatalf("disabled peers = %+v", r)
	}
}

func TestUAMOperationContract(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	props := uamTool.Parameters["properties"].(map[string]any)
	ops := props["op"].(map[string]any)["enum"].([]string)
	if !slices.Equal(slices.Sorted(slices.Values(ops)), slices.Sorted(maps.Keys(uamShapes))) {
		t.Fatalf("advertised operations = %v", ops)
	}
	args := props["args"].(map[string]any)["description"].(string)
	help := uamReadCall(t, conv, `{"op":"missing"}`)
	for _, op := range ops {
		shape := uamShapes[op]
		short := shape
		if op == "routine" { // every request carries the definition
			short = uamRoutineHelp
		}
		if !strings.Contains(args, op+" "+short) || !help.Failed || !strings.Contains(help.Text, op+" "+short) {
			t.Errorf("missing argument help for %s %s", op, shape)
		}
		bad := uamReadCall(t, conv, fmt.Sprintf(`{"op":%q,"args":{"unexpected":1}}`, op))
		if !bad.Failed || !strings.Contains(bad.Text, "unknown field") || !strings.HasSuffix(bad.Text, "args: "+shape) {
			t.Errorf("%s accepted unknown arguments or returned the wrong help: %+v", op, bad)
		}
	}
}

func TestUAMReadStrictArguments(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	for _, tc := range []struct{ args, want string }{
		{`{"op":"send"}`, `history {"id": "thread ID", "cursor"?: string}`},
		{`{"op":"search","args":{"query":" "}}`, "query is required"},
		{`{"op":"search","args":{"q":"x"}}`, `"query": string`},
		{`{"op":"history","args":{}}`, "id is required"},
		{`{"op":"history","args":[]}`, "JSON object"},
		{`{"op":"sense","oops":true}`, `unknown field "oops"`},
		{`{"op":"sense","args":{"project":"elsewhere"}}`, `args: {}`},
		{`{"op":"projects","args":{"limit":200}}`, `args: {"cursor"?: string}`},
		{`{"op":"tasks","args":{"projet":"elsewhere"}}`, `"project"?`},
		{`{"op":"tasks","args":{"stage":"deleted"}}`, "stage must be"},
		{`{"op":"tasks","args":{"state":"finished"}}`, "state must be"},
		{`{"op":"task","args":{"id":"a","cursor":"b"}}`, `args: {"id": "thread ID"}`},
		{`{"op":"changes","args":{}}`, "id is required"},
		{`{"op":"who_touched","args":{}}`, "path is required"},
		{`{"op":"sense","args":null}`, "JSON object"},
		{`{"op":"sense","args":[]}`, "JSON object"},
		{`{"op":"sense"} {"op":"projects"}`, "one JSON object"},
	} {
		t.Run(tc.args, func(t *testing.T) {
			res := uamReadCall(t, conv, tc.args)
			if !res.Failed || !strings.Contains(res.Text, tc.want) {
				t.Fatalf("result %+v; want %q", res, tc.want)
			}
		})
	}
}

func TestUAMReadSenseFiltersAndPaging(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	// A page also ends at 16 KiB: the folder and the time are fixed, so that
	// the rows of 50 Threads fit whatever this machine's paths and clock are.
	at := time.Date(2026, 12, 23, 8, 0, 0, 0, time.UTC)
	m.mu.Lock()
	for i := 0; i < 57; i++ {
		s := newSession(fmt.Sprintf("row-%03d", i), prov.Name(), fmt.Sprintf("Task %d", i), "/work", "", at)
		s.projectID = caller.ProjectID
		s.stage = StageArchived
		s.base = StateCompleted
		m.sessions[s.id] = s
	}
	own := m.sessions[caller.ID]
	own.usage.context = &agentapi.Context{Used: 150, Limit: 1000}
	own.model = "model-a"
	m.mu.Unlock()
	var sense struct {
		Model    string
		Context  agentapi.Context
		Siblings int
	}
	uamReadJSON(t, conv, `{"op":"sense"}`, &sense)
	if sense.Model != "model-a" || sense.Context.Used != 150 || sense.Siblings != 0 {
		t.Fatalf("sense: %+v", sense)
	}
	var page uamTestPage
	args := `{"op":"tasks","args":{"stage":"archived","state":"completed"}}`
	uamReadJSON(t, conv, args, &page)
	if len(page.Rows) != 50 || page.More != 7 || page.Next != "row-049" {
		t.Fatalf("first page: rows %d more %d next %s", len(page.Rows), page.More, page.Next)
	}
	next := page.Next
	page = uamTestPage{}
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"tasks","args":{"stage":"archived","state":"completed","cursor":%q}}`, next), &page)
	if len(page.Rows) != 7 || page.More != 0 || page.Next != "" || page.Rows[0]["id"] != "row-050" {
		t.Fatalf("last page: %+v", page)
	}
}

func TestUAMReadBytePagingKeepsAllRows(t *testing.T) {
	t.Parallel()
	// Valid paths with JSON escapes hit the byte limit before the row limit.
	var rows []uamRow
	for i := 0; i < 20; i++ {
		key := fmt.Sprintf("file-%02d-%s", i, strings.Repeat("<", 1000))
		rows = append(rows, uamRow{key, map[string]any{"path": key}})
	}
	cursor := ""
	seen := map[string]bool{}
	for i := 0; i < 20; i++ {
		text, err := uamPage(rows, cursor, nil)
		if err != nil || len(text) > uamMaxBytes {
			t.Fatalf("page: %d bytes, %v", len(text), err)
		}
		var page uamTestPage
		if err := json.Unmarshal([]byte(strings.TrimPrefix(text, uamDataPrefix)), &page); err != nil {
			t.Fatal(err)
		}
		for _, r := range page.Rows {
			key := r["path"].(string)
			if seen[key] {
				t.Fatal("repeated row")
			}
			seen[key] = true
		}
		if page.More == 0 {
			break
		}
		if page.Next == cursor || page.Next == "" {
			t.Fatal("paging made no progress")
		}
		cursor = page.Next
	}
	if len(seen) != len(rows) {
		t.Fatalf("read %d of %d rows", len(seen), len(rows))
	}
}

func TestUAMReadWhoTouched(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: caller.ProjectID, Name: "Earlier task"})
	if err != nil {
		t.Fatal(err)
	}
	other, _ := createSession(t, m, prov)
	at := time.Now().Add(-time.Minute).UTC()
	setSession(m, caller.ID, func(s *webSession) { s.files.edits = map[string]time.Time{"README.md": at}; s.files.editsKnown = true })
	setSession(m, sibling.ID, func(s *webSession) {
		s.files.edits = map[string]time.Time{filepath.Join(caller.Workdir, "README.md"): at}
		s.stage = StageSettled
		s.files.editsKnown = false
		s.assist.outcome = "Updated README.md"
	})
	setSession(m, other.ID, func(s *webSession) {
		s.files.edits = map[string]time.Time{filepath.Join(caller.Workdir, "README.md"): at}
	})
	var page uamTestPage
	uamReadJSON(t, conv, `{"op":"who_touched","args":{"path":"sub/../README.md"}}`, &page)
	if len(page.Rows) != 2 || page.Note["partial"] != true || !strings.Contains(page.Note["source"].(string), "shell") {
		t.Fatalf("who_touched: %+v", page)
	}
	for _, row := range page.Rows {
		if row["id"] == other.ID {
			t.Fatal("other project leaked")
		}
		if row["id"] == sibling.ID && (row["outcome"] != "Updated README.md" || row["stage"] != "settled" || row["last_edit"] != at.Format(time.RFC3339Nano)) {
			t.Fatalf("sibling: %+v", row)
		}
	}
	setSession(m, sibling.ID, func(s *webSession) { s.files.editsKnown = true })
	uamReadJSON(t, conv, `{"op":"who_touched","args":{"path":"missing.md"}}`, &page)
	if len(page.Rows) != 0 || page.Note["partial"] != false {
		t.Fatalf("empty result: %+v", page)
	}
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
	uamReadJSON(t, conv, `{"op":"who_touched","args":{"path":"README.md"}}`, &page)
	if len(page.Rows) != 3 {
		t.Fatalf("missed another project's edit: %+v", page)
	}
}

func TestUAMWhoTouchedOrder(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	at := time.Now()
	m.mu.Lock()
	for i := 0; i <= uamMaxRows; i++ {
		s := newSession(fmt.Sprintf("row-%03d", i), prov.Name(), "Task", caller.Workdir, "", at)
		s.projectID = caller.ProjectID
		s.files.nativePaths = []string{"README.md"}
		s.files.nativePathsAt = at.Add(time.Duration(i) * time.Minute)
		if i == uamMaxRows {
			s.files.edits = map[string]time.Time{"README.md": at}
		}
		m.sessions[s.id] = s
	}
	m.mu.Unlock()
	var ids []string
	cursor := ""
	for {
		var page uamTestPage
		uamReadJSON(t, conv, fmt.Sprintf(`{"op":"who_touched","args":{"path":"README.md","cursor":%q}}`, cursor), &page)
		for _, row := range page.Rows {
			ids = append(ids, row["id"].(string))
		}
		if page.Next == "" {
			break
		}
		if page.Next == cursor || len(ids) > uamMaxRows {
			t.Fatalf("paging did not advance: %d rows", len(ids))
		}
		cursor = page.Next
	}
	if len(ids) != uamMaxRows+1 {
		t.Fatalf("got %d rows", len(ids))
	}
	for i, id := range ids {
		if want := fmt.Sprintf("row-%03d", uamMaxRows-i); id != want {
			t.Fatalf("row %d = %s, want %s", i, id, want)
		}
	}
}

func TestUAMReadChanges(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	m, prov, _ := newTestManager(t)
	caller, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, repo)})
	if err != nil {
		t.Fatal(err)
	}
	setSession(m, caller.ID, func(s *webSession) {
		s.files.edits = map[string]time.Time{"tracked.txt": time.Now()}
		s.files.editsKnown = true
	})
	var page uamTestPage
	uamReadJSON(t, prov.Last(), fmt.Sprintf(`{"op":"changes","args":{"id":%q}}`, caller.ID), &page)
	if len(page.Rows) != 1 || page.Rows[0]["path"] != "tracked.txt" || page.Rows[0]["additions"] != float64(2) || page.Note["scope"] != ScopeTask {
		t.Fatalf("changes: %+v", page)
	}
}

func TestUAMReadLifecycleAndRegistration(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	if !slices.Contains(toolNames(conv.Request().Tools), uamToolName) {
		t.Fatal("fresh task has no read tool")
	}
	if _, err := m.Close(caller.ID); err != nil {
		t.Fatal(err)
	}
	mustSubmit(t, m, caller.ID, "resume", mustUUID(t), ModeSend, SubmissionAccepted)
	conv = prov.Last()
	if !slices.Contains(toolNames(conv.Request().Tools), uamToolName) {
		t.Fatal("resumed task has no read tool")
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Settle(caller.ID); err != nil {
		t.Fatal(err)
	}
	call := agentapi.HostToolCall{TaskID: caller.ID, Name: uamToolName, Arguments: json.RawMessage(`{"op":"sense"}`)}
	if res := m.uamCall(t.Context(), caller.ID, call); !res.Failed || !strings.Contains(res.Text, "settled") {
		t.Fatalf("settled: %+v", res)
	}
	call.TaskID = "different"
	if res := m.uamCall(t.Context(), caller.ID, call); !res.Failed || !strings.Contains(res.Text, "does not belong") {
		t.Fatalf("identity: %+v", res)
	}
	active, activeConv := createSession(t, m, prov)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	call.TaskID = active.ID
	if res := m.uamCall(ctx, active.ID, call); !res.Failed {
		t.Fatal("cancelled read returned data")
	}
	var sense map[string]any
	uamReadJSON(t, activeConv, `{"op":"sense"}`, &sense)
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.calls) != 0 {
		t.Fatal("read call leaked lifecycle registration")
	}
}

func TestUAMReadLongInvalidArgumentsStayBounded(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
	long := strings.Repeat("界", 7000)
	for _, tc := range []struct{ args, shape string }{
		{fmt.Sprintf(`{"op":"tasks",%q:true}`, long), ""},
		{fmt.Sprintf(`{"op":"tasks","args":{%q:true}}`, long), uamShapes["tasks"]},
		{fmt.Sprintf(`{"op":"tasks","args":{"project":%q}}`, long), uamShapes["tasks"]},
	} {
		result := uamReadCall(t, conv, tc.args)
		if !result.Failed || len(result.Text) > uamMaxBytes || !utf8.ValidString(result.Text) || !strings.Contains(result.Text, feature.Truncated) {
			t.Fatalf("invalid argument result: failed=%v, bytes=%d, valid UTF-8=%v", result.Failed, len(result.Text), utf8.ValidString(result.Text))
		}
		if tc.shape != "" && !strings.HasSuffix(result.Text, "; args: "+tc.shape) {
			t.Fatal("bounded error lost its argument shape")
		}
	}
}

// The search sets a timeout after the initial scope check and outside the manager lock.
type searchDeadlineContext struct {
	context.Context
	onDeadline func()
}

func (c searchDeadlineContext) Deadline() (time.Time, bool) {
	c.onDeadline()
	return c.Context.Deadline()
}

func TestUAMSearchRechecksScope(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, _ := createSession(t, m, prov)
	other, _ := createSession(t, m, prov)
	sessionStore(t, [2]string{other.ConversationID, "A redraw in another project."})
	ctx := searchDeadlineContext{t.Context(), func() {
		setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeSafe })
	}}
	for _, arg := range []string{fmt.Sprintf(`"project":%q`, other.ProjectID), fmt.Sprintf(`"id":%q`, other.ID)} {
		setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
		got, err := m.uamSearch(ctx, caller.ID, "", json.RawMessage(`{"query":"redraw",`+arg+`}`))
		if err == nil || !strings.Contains(err.Error(), "Allow all") || got != "" {
			t.Errorf("%s: returned %d bytes, err=%v", arg, len(got), err)
		}
	}
}

func TestUAMReadSearch(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: caller.ProjectID, Name: "Sibling"})
	if err != nil {
		t.Fatal(err)
	}
	other, _ := createSession(t, m, prov)
	t.Setenv("COPILOT_HOME", t.TempDir())
	var page uamTestPage
	uamReadJSON(t, conv, `{"op":"search","args":{"query":"redraw"}}`, &page)
	if len(page.Rows) != 0 || !strings.Contains(page.Note["reason"].(string), "unavailable") {
		t.Fatalf("no store: %+v", page)
	}
	sessionStore(t,
		[2]string{caller.ConversationID, "The redraw needed a second pass."},
		[2]string{sibling.ConversationID, "We fixed the redraw by replaying focus events."},
		[2]string{other.ConversationID, "A redraw in another project."},
	)
	page = uamTestPage{}
	uamReadJSON(t, conv, `{"op":"search","args":{"query":"redraw"}}`, &page)
	if len(page.Rows) != 2 || page.Note != nil {
		t.Fatalf("search: %+v", page)
	}
	for _, row := range page.Rows {
		if row["project"] != caller.ProjectID || !strings.Contains(row["snippet"].(string), "redraw") || row["name"] == "" || row["updated"] == "" {
			t.Fatalf("row: %+v", row)
		}
	}
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"search","args":{"query":"redraw","project":%q}}`, other.ProjectID), &page)
	if len(page.Rows) != 1 || page.Rows[0]["id"] != other.ID {
		t.Fatalf("Yolo search: %+v", page)
	}
	// A search that fails is a failed call with its reason.
	t.Setenv("COPILOT_HOME", "relative")
	if res := uamReadCall(t, conv, `{"op":"search","args":{"query":"redraw"}}`); !res.Failed || !strings.Contains(res.Text, "COPILOT_HOME must be an absolute directory") {
		t.Fatalf("failed search: %+v", res)
	}
}

func TestUAMReadHistory(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: caller.ProjectID, Name: "Sibling"})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	items := []agentapi.Item{
		{ID: "u0", Kind: agentapi.ItemUser, Text: "Fix the redraw", Time: at},
		{ID: "r0", Kind: agentapi.ItemReasoning, Text: "thinking"},
		{ID: "t0", Kind: agentapi.ItemTool, Text: "tool output"},
		{ID: "s0", Kind: agentapi.ItemAssistant, Text: "subagent reply", AgentID: "sub"},
		{ID: "a0", Kind: agentapi.ItemAssistant, Text: strings.Repeat("x", 3000)},
	}
	for i := 0; i < 55; i++ {
		items = append(items, agentapi.Item{ID: fmt.Sprintf("a%d", i+1), Kind: agentapi.ItemAssistant, Text: fmt.Sprintf("reply %d", i)})
	}
	setSession(m, sibling.ID, func(s *webSession) { s.items.all = items })
	var page uamTestPage
	args := fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, sibling.ID)
	uamReadJSON(t, conv, args, &page)
	if len(page.Rows) != 50 || page.More != 7 || page.Note["earlier_missing"] != false || page.Note["loading"] != false || page.Note["unavailable"] != nil {
		t.Fatalf("first page: rows %d more %d note %+v", len(page.Rows), page.More, page.Note)
	}
	long := page.Rows[1]["text"].(string)
	if page.Rows[0]["kind"] != "user" || page.Rows[0]["text"] != "Fix the redraw" || page.Rows[0]["time"] != at.Format(time.RFC3339Nano) ||
		page.Rows[1]["kind"] != "assistant" || len(long) > uamHistoryEntryBytes+len(feature.Truncated) || !strings.HasSuffix(long, feature.Truncated) {
		t.Fatalf("entries: %+v", page.Rows[:2])
	}
	next := page.Next
	page = uamTestPage{}
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"history","args":{"id":%q,"cursor":%q}}`, sibling.ID, next), &page)
	if len(page.Rows) != 7 || page.More != 0 || page.Rows[6]["text"] != "reply 54" {
		t.Fatalf("last page: %+v", page)
	}
	// The caller may read its own conversation, as with task and changes.
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, caller.ID), &page)
	// An active Thread whose record is not in memory starts reading it.
	setSession(m, sibling.ID, func(s *webSession) { s.conv, s.items.all, s.history.state, s.history.recordOnly = nil, nil, "", false })
	page = uamTestPage{}
	uamReadJSON(t, conv, args, &page)
	if len(page.Rows) != 0 || page.Note["loading"] != true {
		t.Fatalf("loading history: %+v", page)
	}
	var done <-chan struct{}
	setSession(m, sibling.ID, func(s *webSession) { done = s.history.done })
	<-done
	setSession(m, sibling.ID, func(s *webSession) { s.convID, s.items.all, s.history.state, s.history.recordOnly = "", nil, "", false })
	uamReadJSON(t, conv, args, &page)
	if !strings.Contains(fmt.Sprint(page.Note["unavailable"]), "no provider conversation") {
		t.Fatalf("unavailable active history: %+v", page)
	}
	// A closed Thread without a provider conversation reports why its history is unavailable.
	setSession(m, sibling.ID, func(s *webSession) {
		s.conv, s.items.all, s.convID, s.base, s.history.state, s.history.recordOnly = nil, nil, "", StateClosed, "", false
	})
	if res := uamReadCall(t, conv, args); !res.Failed || !strings.Contains(res.Text, "no provider conversation") {
		t.Fatalf("unavailable history: %+v", res)
	}
}

// models lists the default provider's models the owner enabled, with their
// efforts and cost tier, and the model a new thread gets without one.
func TestUAMReadModels(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels([]agentapi.Model{{ID: "auto", Name: "Auto"}, {ID: "big", Name: "Big", Efforts: []string{"low", "high"}, CostTier: agentapi.CostHigh}, {ID: "hidden", Name: "Hidden"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	_, conv := createSession(t, m, prov)
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"hidden"}}}); err != nil {
		t.Fatal(err)
	}
	var got struct {
		Provider     string           `json:"provider"`
		DefaultModel string           `json:"default_model"`
		Models       []map[string]any `json:"models"`
	}
	uamReadJSON(t, conv, `{"op":"models"}`, &got)
	ids := []string{}
	for _, mo := range got.Models {
		ids = append(ids, mo["id"].(string))
	}
	if got.Provider != "fake" || got.DefaultModel != "auto" || !slices.Equal(ids, []string{"auto", "big"}) || got.Models[1]["cost_tier"] != agentapi.CostHigh || fmt.Sprint(got.Models[1]["efforts"]) != "[low high]" {
		t.Fatalf("models = %+v", got)
	}
}

func TestUAMDelegatedAccess(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	other, _ := createSession(t, m, prov)
	s := budgetSession(t, m, caller.ID)
	for _, tc := range []struct{ agent, parent, routine string }{
		{"sub", "", ""}, {"", "parent", ""}, {"", "", "schedule"}, {"sub", "parent", ""}, {"sub", "", "schedule"},
	} {
		setSession(m, caller.ID, func(s *webSession) { s.origin.spawnedBy, s.origin.routineID = tc.parent, tc.routine })
		call := func(raw string) agentapi.HostToolResult {
			t.Helper()
			r, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, AgentID: tc.agent, Arguments: json.RawMessage(raw)})
			noErr(t, err)
			return r
		}
		across := tc.routine == ""
		if r := call(`{"op":"projects"}`); r.Failed || strings.Contains(r.Text, other.ProjectID) != across || !strings.Contains(r.Text, caller.ProjectID) {
			t.Fatalf("%+v: %+v", tc, r)
		}
		for _, raw := range []string{
			fmt.Sprintf(`{"op":"tasks","args":{"project":%q}}`, other.ProjectID),
			fmt.Sprintf(`{"op":"task","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"changes","args":{"id":%q}}`, other.ID),
			fmt.Sprintf(`{"op":"search","args":{"query":"q","id":%q}}`, other.ID),
		} {
			if r := call(raw); r.Failed == across || !across && !strings.Contains(r.Text, "requires Allow all") {
				t.Errorf("%+v %s: %+v", tc, raw, r)
			}
		}
		if tc.agent != "" {
			for _, raw := range []string{`{"op":"rename","args":{"name":"taken"}}`, `{"op":"set_budget","args":{"credits":10}}`, `{"op":"archive"}`} {
				if r := call(raw); !r.Failed || !strings.Contains(r.Text, "a subagent cannot") {
					t.Fatalf("subagent management: %+v", r)
				}
			}
		}
		// Only a subagent cannot start one: a child has the rights of any Thread.
		if deny := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "task", AgentID: tc.agent}).Deny; (deny != "") != (tc.agent != "") {
			t.Fatalf("starts a subagent %+v: %q", tc, deny)
		}
	}
}
