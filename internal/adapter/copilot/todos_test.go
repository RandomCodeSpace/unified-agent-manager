package copilot

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func todoRow(id, title, status string) rpc.PlanSQLTodosRow {
	return rpc.PlanSQLTodosRow{ID: &id, Title: &title, Status: &status}
}

// todoLists returns the todo lists emitted after the first n events.
func todoLists(h webHarness, n int) []agentapi.TodoList {
	var out []agentapi.TodoList
	for _, e := range h.sink.all()[n:] {
		if e.Kind == agentapi.EventTodos {
			out = append(out, *e.Todos)
		}
	}
	return out
}

func (s *fakeSession) setTodos(rows ...rpc.PlanSQLTodosRow) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.todoRows = rows
}

func (s *fakeSession) todoReadCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.todoReads
}

// todosChanged is a session.todos_changed by agentID ("" for the main
// agent) at second sec.
func todosChanged(id, agentID string, sec int64) copilot.SessionEvent {
	e := ev(id, &rpc.SessionTodosChangedData{})
	if agentID != "" {
		e.AgentID = &agentID
	}
	e.Timestamp = time.Unix(sec, 0)
	return e
}

func TestSubagentStartHookOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	sink := &recSink{}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "conv-2", Workdir: "/work", Events: sink}); err != nil {
		t.Fatal(err)
	}
	for name, hooks := range map[string]*copilot.SessionHooks{"create": h.fc.create[0].Hooks.Handlers, "resume": h.fc.resume[0].Hooks.Handlers} {
		if hooks == nil || hooks.OnPreToolUse == nil || hooks.OnSubagentStart == nil {
			t.Fatalf("%s hooks = %+v", name, hooks)
		}
		out, err := hooks.OnSubagentStart(copilot.SubagentStartHookInput{AgentName: "general-purpose"}, copilot.HookInvocation{SessionID: "s"})
		if err != nil || out == nil || out.AdditionalContext != subagentSystem+"\n\n"+noAttribution {
			t.Fatalf("%s subagent start = %+v, %v", name, out, err)
		}
	}
	for _, rule := range []string{"Keep your own row in the session's `todos` table with the sql tool", "set it to done right when you finish", "not in Markdown files in the project",
		"Do the work yourself: do not start uam threads (uam_create_task)"} {
		if !strings.Contains(subagentSystem, rule) {
			t.Errorf("subagentSystem lacks %q", rule)
		}
	}
	// The owner's git rules reach subagents started afterwards.
	h.p.SetGitRules("Commit messages:\nBe brief.", false)
	if out, err := h.fc.create[0].Hooks.Handlers.OnSubagentStart(copilot.SubagentStartHookInput{}, copilot.HookInvocation{}); err != nil || !strings.HasSuffix(out.AdditionalContext, "\n\nCommit messages:\nBe brief.") {
		t.Fatalf("subagent start after SetGitRules = %+v, %v", out, err)
	}
}

func TestWebTodosDebounceCoalescesReadsOneAtATime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		// A new conversation has no list to read on opening.
		if n := h.fs.todoReadCount(); n != 0 {
			t.Fatalf("reads on create = %d", n)
		}
		h.fs.setTodos(todoRow("a", "Write the page", "in_progress"))
		n := len(h.sink.all())
		for i := range 3 {
			h.fs.onEvent(todosChanged("c"+string(rune('0'+i)), "", 100))
		}
		waitFor(t, "the todo list", func() bool { return len(todoLists(h, n)) == 1 })
		if reads := h.fs.todoReadCount(); reads != 1 {
			t.Fatalf("a burst made %d reads", reads)
		}
		if got := todoLists(h, n)[0]; !got.Known || len(got.Todos) != 1 || got.Todos[0].Status != agentapi.TodoInProgress {
			t.Fatalf("list = %+v", got)
		}

		// Changes during a read ask for one more read, not one each.
		entered, release := make(chan struct{}, 4), make(chan struct{})
		h.fs.mu.Lock()
		h.fs.todoHook = func() {
			entered <- struct{}{}
			<-release
		}
		h.fs.mu.Unlock()
		h.fs.onEvent(todosChanged("d1", "", 101))
		<-entered
		h.fs.onEvent(todosChanged("d2", "", 102))
		time.Sleep(2 * todosDebounce)
		h.fs.onEvent(todosChanged("d3", "", 103))
		time.Sleep(2 * todosDebounce)
		close(release)
		waitFor(t, "the second read", func() bool { return h.fs.todoReadCount() == 3 })
		time.Sleep(2 * todosDebounce)
		if reads := h.fs.todoReadCount(); reads != 3 {
			t.Fatalf("reads = %d, want the first, the one in flight and one more", reads)
		}
		// The same list again is not emitted again.
		if got := todoLists(h, n); len(got) != 1 {
			t.Fatalf("unchanged reads emitted %+v", got)
		}
	})
}

func TestWebTodosAttributeOnlyAWindowOfOneAgent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		n := len(h.sink.all())
		read := func(rows ...rpc.PlanSQLTodosRow) agentapi.TodoList {
			t.Helper()
			h.fs.setTodos(rows...)
			want := len(todoLists(h, n)) + 1
			waitFor(t, "a todo list", func() bool { return len(todoLists(h, n)) == want })
			return todoLists(h, n)[want-1]
		}

		// One subagent wrote: its rows are its own, at the latest change.
		h.fs.onEvent(todosChanged("e1", "agent-1", 100))
		h.fs.onEvent(todosChanged("e2", "agent-1", 102))
		got := read(todoRow("a", "Page A", "in_progress"))
		if a := got.Todos[0]; a.AgentID != "agent-1" || !a.ChangedAt.Equal(time.Unix(102, 0)) {
			t.Fatalf("one agent's row = %+v", a)
		}

		// Two agents in a window: a new row gets no owner; a row seen before
		// keeps its own, and its time moves only with its status.
		h.fs.onEvent(todosChanged("e3", "agent-2", 110))
		h.fs.onEvent(todosChanged("e4", "", 111))
		got = read(todoRow("a", "Page A, renamed", "in_progress"), todoRow("b", "Page B", "pending"))
		if a, b := got.Todos[0], got.Todos[1]; a.AgentID != "agent-1" || !a.ChangedAt.Equal(time.Unix(102, 0)) || a.Title != "Page A, renamed" || b.AgentID != "" || !b.ChangedAt.Equal(time.Unix(111, 0)) {
			t.Fatalf("two agents' rows = %+v", got.Todos)
		}

		// The main agent alone: no tag either.
		h.fs.onEvent(todosChanged("e5", "", 120))
		got = read(todoRow("a", "Page A, renamed", "done"), todoRow("b", "Page B", "pending"), todoRow("c", "README", "pending"))
		if a, c := got.Todos[0], got.Todos[2]; a.AgentID != "agent-1" || !a.ChangedAt.Equal(time.Unix(120, 0)) || c.AgentID != "" || !c.ChangedAt.Equal(time.Unix(120, 0)) {
			t.Fatalf("main agent's rows = %+v", got.Todos)
		}
	})
}

func TestWebTodosMapCleanAndBoundRows(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		n := len(h.sink.all())
		unknown, note, noStatus := "archived", "  needs \x1b[31msign-in\n ", rpc.PlanSQLTodosRow{ID: copilot.String("n"), Title: copilot.String("No status")}
		blocked := todoRow("b", " Blocked \x1b[1mrow ", "blocked")
		blocked.Description = &note
		pending := todoRow("p", "Pending", "pending")
		pending.Description = &note
		// Past maxTodos rows the oldest done ones go: the open rows and the latest done stay.
		var rows []rpc.PlanSQLTodosRow
		for i := range maxTodos {
			rows = append(rows, todoRow("r"+strings.Repeat("x", i), "Row", "done"))
		}
		rows = append(rows, blocked, pending, noStatus, todoRow("u", "Unknown", unknown), rpc.PlanSQLTodosRow{Title: copilot.String("No id")}, todoRow("b", "Duplicate", "done"), todoRow("long", strings.Repeat("é", 300), "done"))
		h.fs.setTodos(rows...)
		h.fs.onEvent(todosChanged("e1", "", 100))
		waitFor(t, "the todo list", func() bool { return len(todoLists(h, n)) == 1 })
		got := todoLists(h, n)[0].Todos
		if len(got) != maxTodos || got[0].ID != "r"+strings.Repeat("x", 5) {
			t.Fatalf("rows = %d, first %q", len(got), got[0].ID)
		}
		got = got[len(got)-5:]
		if b := got[0]; b.Title != "Blocked row" || b.Status != agentapi.TodoBlocked || b.Note != "needs sign-in" {
			t.Fatalf("blocked = %+v", b)
		}
		// Every row keeps its description, cleaned as the blocked reason is.
		if p := got[1]; p.Note != "needs sign-in" || got[2].Status != agentapi.TodoPending || got[3].Status != agentapi.TodoPending || got[4].ID != "long" {
			t.Fatalf("rows = %+v", got[:5])
		}
		if title := got[4].Title; title != strings.Repeat("é", maxTodoTitleRunes) {
			t.Fatalf("long title = %d runes", len([]rune(title)))
		}
	})
}

func TestWebTodosReadFailureMarksTheListUnknown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		n := len(h.sink.all())
		h.fs.setTodos(todoRow("a", "Step", "pending"))
		h.fs.onEvent(todosChanged("e1", "", 100))
		waitFor(t, "the todo list", func() bool { return len(todoLists(h, n)) == 1 })
		h.fs.mu.Lock()
		h.fs.todosErr = errors.New("offline")
		h.fs.mu.Unlock()
		h.fs.onEvent(todosChanged("e2", "", 101))
		waitFor(t, "the unknown list", func() bool { return len(todoLists(h, n)) == 2 })
		h.fs.onEvent(todosChanged("e3", "", 102))
		waitFor(t, "a third read", func() bool { return h.fs.todoReadCount() == 3 })
		h.fs.mu.Lock()
		h.fs.todosErr = nil
		h.fs.mu.Unlock()
		h.fs.onEvent(todosChanged("e4", "", 103))
		waitFor(t, "the known list", func() bool { return len(todoLists(h, n)) == 3 })
		got := todoLists(h, n)
		if got[1].Known || len(got[1].Todos) != 1 || !got[2].Known || !got[2].Todos[0].Equal(got[0].Todos[0]) {
			t.Fatalf("lists = %+v", got)
		}
	})
}

func TestWebOpenResumeReadsTheTodosOnce(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fc := &fakeClient{todos: []rpc.PlanSQLTodosRow{todoRow("a", "Left open", "in_progress")}}
		p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
		t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
		sink := &recSink{}
		conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", ConversationID: "conv-1", Workdir: "/work", Events: sink})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = conv.Close(context.Background()) }()
		h := webHarness{p: p, fc: fc, fs: fc.sessions[0], conv: conv, sink: sink}
		waitFor(t, "the read on resume", func() bool { return h.fs.todoReadCount() == 1 })
		waitFor(t, "the list", func() bool { return len(todoLists(h, 0)) == 1 })
		time.Sleep(2 * todosDebounce)
		// A row first seen on opening has no owner and no time of change.
		if got := todoLists(h, 0); h.fs.todoReadCount() != 1 || len(got) != 1 || !got[0].Known || len(got[0].Todos) != 1 || !got[0].Todos[0].Equal(agentapi.Todo{ID: "a", Title: "Left open", Status: agentapi.TodoInProgress}) {
			t.Fatalf("reads %d, lists %+v", h.fs.todoReadCount(), got)
		}
	})
}

func TestSDKSessionReadTodosFallsBack(t *testing.T) {
	t.Parallel()
	type rpcReply struct {
		result string
		code   int
		errMsg string
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	var mu sync.Mutex
	var conns []net.Conn
	replies := map[string]rpcReply{
		"connect":        {result: fmt.Sprintf(`{"protocolVersion":%d}`, copilot.SDKProtocolVersion)},
		"session.create": {result: `{"sessionId":"s-1","workspacePath":"/ws"}`},
		"session.detach": {result: `{"success":true}`},
	}
	calls := map[string]int{}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			conns = append(conns, conn)
			mu.Unlock()
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				in := bufio.NewReader(c)
				for {
					body, err := readFrame(in)
					if err != nil {
						return
					}
					var req struct {
						ID     json.RawMessage `json:"id"`
						Method string          `json:"method"`
					}
					if json.Unmarshal(body, &req) != nil || len(req.ID) == 0 {
						continue
					}
					mu.Lock()
					calls[req.Method]++
					rep, ok := replies[req.Method]
					mu.Unlock()
					msg := map[string]any{"jsonrpc": "2.0", "id": req.ID}
					switch {
					case ok && rep.errMsg != "":
						msg["error"] = map[string]any{"code": rep.code, "message": rep.errMsg}
					case ok && rep.result != "":
						msg["result"] = json.RawMessage(rep.result)
					default:
						msg["result"] = json.RawMessage(`{}`)
					}
					if writeFrame(c, msg) != nil {
						return
					}
				}
			}(conn)
		}
	}()
	host, port, _ := net.SplitHostPort(ln.Addr().String())
	portNum, _ := strconv.Atoi(port)
	a := sdkClientAdapter{c: copilot.NewClient(&copilot.ClientOptions{Mode: copilot.ModeCodingAgent, Runtime: copilot.TCPConnection{Host: host, Port: portNum}})}
	if err := a.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() {
		mu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
		a.ForceStop()
	})
	rawSess, err := a.CreateSession(context.Background(), &copilot.CreateSessionOptions{SessionID: "s-1", Permissions: copilot.SessionPermissionOptions{OnRequest: copilot.PermissionHandler.ApproveAll}})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	s := rawSess.(sdkSessionAdapter)
	setReply := func(method string, rep rpcReply) {
		mu.Lock()
		defer mu.Unlock()
		replies[method] = rep
	}
	fallbackCount := func() int {
		mu.Lock()
		defer mu.Unlock()
		return calls["session.plan.readSqlTodos"]
	}

	ctx := context.Background()
	setReply("session.plan.readSqlTodosWithDependencies", rpcReply{result: `{"rows":[{"id":"a","title":"Step","status":"done"}],"dependencies":[{"todoId":"a","dependsOn":"b"}]}`})
	if res, err := s.ReadTodos(ctx); err != nil || len(res.Rows) != 1 || *res.Rows[0].ID != "a" || len(res.Dependencies) != 1 || res.Dependencies[0].DependsOn != "b" || fallbackCount() != 0 {
		t.Fatalf("ReadTodos = %+v, %v, fallbacks %d", res, err, fallbackCount())
	}
	// Only JSON-RPC -32601 (Method Not Found) falls back to readSqlTodos.
	setReply("session.plan.readSqlTodosWithDependencies", rpcReply{code: -32601, errMsg: "Method not found"})
	setReply("session.plan.readSqlTodos", rpcReply{result: `{"rows":[{"id":"b","title":"Other"}]}`})
	if res, err := s.ReadTodos(ctx); err != nil || len(res.Rows) != 1 || *res.Rows[0].ID != "b" || res.Rows[0].Status != nil || len(res.Dependencies) != 0 || fallbackCount() != 1 {
		t.Fatalf("fallback ReadTodos = %+v, %v, fallbacks %d", res, err, fallbackCount())
	}
	// Non--32601 RPC errors are surfaced rather than swallowed by fallback.
	setReply("session.plan.readSqlTodosWithDependencies", rpcReply{code: -32603, errMsg: "database locked"})
	if _, err := s.ReadTodos(ctx); err == nil || !strings.Contains(err.Error(), "database locked") || fallbackCount() != 1 {
		t.Fatalf("internal RPC error ReadTodos = %v, fallbacks %d", err, fallbackCount())
	}
	setReply("session.plan.readSqlTodosWithDependencies", rpcReply{code: -32601, errMsg: "Method not found"})
	setReply("session.plan.readSqlTodos", rpcReply{code: -32601, errMsg: "Method not found"})
	if _, err := s.ReadTodos(ctx); err == nil {
		t.Fatal("ReadTodos hid a failure")
	}
	// A failure that is not the CLI's answer is not retried another way.
	before := fallbackCount()
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	setReply("session.plan.readSqlTodos", rpcReply{result: `{"rows":[]}`})
	if _, err := s.ReadTodos(cancelled); err == nil || fallbackCount() != before {
		t.Fatalf("cancelled ReadTodos = %v, fallback reads %d", err, fallbackCount()-before)
	}
}

// turnEndOrder lists the turn states and todo lists ("todos") emitted
// after the first n events, in order.
func turnEndOrder(h webHarness, n int) []string {
	var out []string
	for _, e := range h.sink.all()[n:] {
		switch e.Kind {
		case agentapi.EventTodos:
			out = append(out, "todos")
		case agentapi.EventTurn:
			out = append(out, string(e.Turn.State))
		}
	}
	return out
}

// gateTodoReads makes each todo read report on entered, then wait for a
// value on gate.
func gateTodoReads(t *testing.T, s *fakeSession) (entered, gate chan struct{}) {
	entered, gate = make(chan struct{}, 8), make(chan struct{})
	s.mu.Lock()
	s.todoHook = func() {
		entered <- struct{}{}
		<-gate
	}
	s.mu.Unlock()
	t.Cleanup(func() { close(gate) })
	return entered, gate
}

func TestWebTurnEndWaitsForTheTodoRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		ctx := context.Background()
		order := func(n int, want ...string) {
			t.Helper()
			if got := turnEndOrder(h, n); !slices.Equal(got, want) {
				t.Fatalf("events = %v, want %v", got, want)
			}
		}
		// Nothing the reads have not seen: the turn ends at once.
		_ = h.conv.Send(ctx, agentapi.Prompt{Text: "hi"})
		n := len(h.sink.all())
		h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
		order(n, "completed")

		// A change no read has started on holds the end and reads at once,
		// past the debounce; the list goes first, then the turn.
		entered, gate := gateTodoReads(t, h.fs)
		h.fs.setTodos(todoRow("a", "Step", "done"))
		_ = h.conv.Send(ctx, agentapi.Prompt{Text: "again"})
		n = len(h.sink.all())
		h.fs.onEvent(todosChanged("t1", "", 100))
		h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
		<-entered
		order(n)
		gate <- struct{}{}
		waitFor(t, "the turn end", func() bool { return len(turnEndOrder(h, n)) == 2 })
		order(n, "todos", "completed")
		time.Sleep(2 * todosDebounce)
		if reads := h.fs.todoReadCount(); reads != 1 {
			t.Fatalf("reads = %d: the debounce read was not dropped", reads)
		}

		// A read running at the end may have missed a change: the end waits
		// for the read after it.
		_ = h.conv.Send(ctx, agentapi.Prompt{Text: "third"})
		n = len(h.sink.all())
		h.fs.onEvent(todosChanged("t2", "", 101))
		<-entered
		h.fs.setTodos(todoRow("a", "Step", "done"), todoRow("b", "Next", "pending"))
		h.fs.onEvent(ev("i3", &rpc.SessionIdleData{}))
		gate <- struct{}{}
		<-entered
		order(n, "todos")
		gate <- struct{}{}
		waitFor(t, "the turn end", func() bool { return len(turnEndOrder(h, n)) == 2 })
		order(n, "todos", "completed")
	})
}

func TestWebTurnEndIsReleasedByAStallTheNextTurnAndClose(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	entered, gate := gateTodoReads(t, h.fs)
	h.fs.setTodos(todoRow("a", "Step", "in_progress"))
	ends := 0
	hold := func() int {
		t.Helper()
		ends++
		n := len(h.sink.all())
		h.fs.onEvent(todosChanged("t"+strconv.Itoa(ends), "", 100))
		h.fs.onEvent(ev("i"+strconv.Itoa(ends), &rpc.SessionIdleData{}))
		<-entered
		if got := turnEndOrder(h, n); len(got) != 0 {
			t.Fatalf("the turn ended before its list was read: %v", got)
		}
		return n
	}

	// A stalled read lets the turn end go after todosTurnWait; its list
	// follows when it comes.
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "hi"})
	held := time.Now()
	n := hold()
	waitFor(t, "the released turn end", func() bool { return len(turnEndOrder(h, n)) == 1 })
	if waited := time.Since(held); waited < todosTurnWait*9/10 {
		t.Fatalf("released after %v", waited)
	}
	gate <- struct{}{}
	waitFor(t, "the late list", func() bool { return len(turnEndOrder(h, n)) == 2 })
	if got := turnEndOrder(h, n); !slices.Equal(got, []string{"completed", "todos"}) {
		t.Fatalf("events = %v", got)
	}

	// The next turn's start emits a held end first.
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "again"})
	n = hold()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "third"})
	if got := turnEndOrder(h, n); !slices.Equal(got, []string{"completed", "working"}) {
		t.Fatalf("events = %v", got)
	}
	gate <- struct{}{}

	// So does closing the conversation.
	n = hold()
	if err := h.conv.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if got := turnEndOrder(h, n); !slices.Equal(got, []string{"completed"}) {
		t.Fatalf("events = %v", got)
	}
}

func TestTodoOfKeepsTheDescriptionAndCreationTime(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 8, 9, 30, 5, 0, time.UTC)
	for in, want := range map[string]time.Time{
		"2026-12-08 09:30:05":       at,
		" 2026-12-08 09:30:05\n":    at,
		"2026-12-08T09:30:05Z":      at,
		"2026-12-08T10:30:05+01:00": at,
		"":                          {},
		"yesterday":                 {},
		"2026-13-40 00:00:00":       {},
	} {
		if got := todoTime(in); !got.Equal(want) || got.Location() != time.UTC {
			t.Errorf("todoTime(%q) = %v, want %v", in, got, want)
		}
	}
	row := todoRow("a", "Step", "in_progress")
	row.Description, row.CreatedAt = copilot.String(" \x1b[1mRun "+strings.Repeat("é", 400)), copilot.String("2026-12-08 09:30:05")
	got := todoOf(row)
	if want := "Run " + strings.Repeat("é", maxTodoNoteRunes-4); got.Note != want || !got.CreatedAt.Equal(at) {
		t.Fatalf("row = %d runes of note, created %v", len([]rune(got.Note)), got.CreatedAt)
	}
	// A row with no creation time, or one that does not parse, has none.
	row.CreatedAt = copilot.String("soon")
	bad, none := todoOf(row), todoOf(todoRow("b", "Other", "pending"))
	if !bad.CreatedAt.IsZero() || !none.CreatedAt.IsZero() || none.Note != "" {
		t.Fatalf("created: bad %v, none %v, note %q", bad.CreatedAt, none.CreatedAt, none.Note)
	}
	// The creation time is part of the row: a list that differs only by it is emitted again.
	later := got
	later.CreatedAt = at.Add(time.Second)
	if !got.Equal(got) || got.Equal(later) || got.Equal(bad) {
		t.Fatal("Equal ignores the creation time")
	}
}

func TestTodoApplyKeepsDependenciesAndCountsReopens(t *testing.T) {
	t.Parallel()
	dep := func(id, on string) rpc.PlanSQLTodoDependency {
		return rpc.PlanSQLTodoDependency{TodoID: id, DependsOn: on}
	}
	var reads todoReads
	list := reads.apply(
		[]rpc.PlanSQLTodosRow{todoRow("check", "Check contrast", "done"), todoRow("fix", "Fix tokens", "in_progress"), todoRow("sum", "Summarise", "pending")},
		// A loop, a duplicate, a row on itself and a row not in the list.
		[]rpc.PlanSQLTodoDependency{dep("fix", "check"), dep("check", "fix"), dep("sum", "check"), dep("sum", "fix"), dep("sum", "check"), dep("sum", "sum"), dep("sum", "gone"), dep("gone", "sum")},
	)
	want := map[string][]string{"check": {"fix"}, "fix": {"check"}, "sum": {"check", "fix"}}
	for _, todo := range list.Todos {
		if !slices.Equal(todo.DependsOn, want[todo.ID]) || todo.Reopened != 0 {
			t.Fatalf("%s: depends on %v, reopened %d", todo.ID, todo.DependsOn, todo.Reopened)
		}
	}
	// Leaving done counts a reopen; other changes do not, and the count stays.
	rows := func(check string) []rpc.PlanSQLTodosRow {
		return []rpc.PlanSQLTodosRow{todoRow("check", "Check contrast", check), todoRow("fix", "Fix tokens", "done"), todoRow("sum", "Summarise", "pending")}
	}
	for i, step := range []struct {
		check string
		want  int
	}{{"in_progress", 1}, {"blocked", 1}, {"done", 1}, {"in_progress", 2}} {
		list = reads.apply(rows(step.check), nil)
		if got := list.Todos[0]; got.Reopened != step.want || len(got.DependsOn) != 0 {
			t.Fatalf("step %d (%s): %+v", i, step.check, got)
		}
		if list.Todos[1].Reopened != 0 {
			t.Fatalf("step %d: fix reopened %d", i, list.Todos[1].Reopened)
		}
	}
}
