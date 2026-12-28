package copilot

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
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
	for _, rule := range []string{"Do not write plans or step lists to Markdown files in the project",
		"Do the work yourself: do not start uam threads (uam_create_task)", "Stay in the Thread's Project unless your assignment names another", "Keep edits within scope."} {
		if !strings.Contains(subagentSystem, rule) {
			t.Errorf("subagentSystem lacks %q", rule)
		}
	}
	// uam keeps a subagent's row, so none is asked to spend a call on it.
	if strings.Contains(subagentSystem, "todos") {
		t.Error("subagentSystem asks for todo rows")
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
		h.fs.todoHook = func(context.Context) {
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
	s.todoHook = func(ctx context.Context) {
		entered <- struct{}{}
		select {
		case <-gate:
		case <-ctx.Done():
		}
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

// uam keeps a row for each subagent from its start and end events, whatever
// kind it is: no agent writes it. A subagent that writes to the todos table
// itself keeps its own rows alone.
func TestWebTodosHoldARowPerSubagent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		n := len(h.sink.all())
		start := func(id, call, kind, description string, sec int64) {
			task := ev("t"+id, &rpc.ToolExecutionStartData{ToolCallID: call, ToolName: taskTool, Arguments: map[string]any{"description": description, "prompt": "Do it", "agent_type": kind}})
			task.Timestamp = time.Unix(sec, 0)
			h.fs.onEvent(task)
			begin := agentEv("s"+id, id, &rpc.SubagentStartedData{ToolCallID: call, AgentName: kind})
			begin.Timestamp = time.Unix(sec, 0)
			h.fs.onEvent(begin)
		}
		at := func(e copilot.SessionEvent, sec int64) copilot.SessionEvent {
			e.Timestamp = time.Unix(sec, 0)
			return e
		}
		last := func() []agentapi.Todo {
			t.Helper()
			synctest.Wait()
			lists := todoLists(h, n)
			if len(lists) == 0 || !lists[len(lists)-1].Known {
				t.Fatalf("lists = %+v", lists)
			}
			return lists[len(lists)-1].Todos
		}
		start("a", "call-a", "explore", "Find the callers", 100)
		want := []agentapi.Todo{{ID: "subagent:a", Title: "Find the callers", Status: agentapi.TodoInProgress, AgentID: "a", ChangedAt: time.Unix(100, 0), CreatedAt: time.Unix(100, 0)}}
		if got := last(); !slices.EqualFunc(got, want, agentapi.Todo.Equal) {
			t.Fatalf("started = %+v", got)
		}
		start("b", "call-b", "general-purpose", "Write the fix", 101)
		h.fs.onEvent(at(agentEv("ea", "a", &rpc.SubagentCompletedData{ToolCallID: "call-a", AgentName: "explore"}), 110))
		h.fs.onEvent(at(agentEv("eb", "b", &rpc.SubagentFailedData{ToolCallID: "call-b", AgentName: "general-purpose", Error: "The model refused"}), 111))
		// The table's own rows come first, and a read keeps uam's.
		h.fs.setTodos(todoRow("plan", "Plan the work", "done"))
		h.fs.onEvent(todosChanged("c1", "", 112))
		time.Sleep(2 * todosDebounce)
		got := last()
		if len(got) != 3 || got[0].ID != "plan" ||
			got[1].Status != agentapi.TodoDone || !got[1].ChangedAt.Equal(time.Unix(110, 0)) ||
			got[2].Status != agentapi.TodoBlocked || got[2].Note != "The model refused" || got[2].AgentID != "b" {
			t.Fatalf("ended = %+v", got)
		}
		// One that writes its own rows gets none from uam.
		start("c", "call-c", "general-purpose", "Update the docs", 120)
		if got := last(); len(got) != 4 {
			t.Fatalf("before its own row = %+v", got)
		}
		h.fs.onEvent(at(agentEv("w", "c", &rpc.ToolExecutionStartData{ToolCallID: "sql-c", ToolName: "sql", Arguments: map[string]any{"query": "INSERT INTO todos (id, title) VALUES ('docs', 'Docs')"}}), 121))
		h.fs.onEvent(at(agentEv("we", "c", &rpc.ToolExecutionCompleteData{ToolCallID: "sql-c", Success: true}), 121))
		h.fs.setTodos(todoRow("plan", "Plan the work", "done"), todoRow("docs", "Docs", "in_progress"))
		h.fs.onEvent(todosChanged("c2", "c", 121))
		time.Sleep(2 * todosDebounce)
		if got := last(); len(got) != 4 || got[1].ID != "docs" || slices.ContainsFunc(got, func(t agentapi.Todo) bool { return t.ID == "subagent:c" }) {
			t.Fatalf("with its own row = %+v", got)
		}
		// Reading the table is no writing, nor is a failed statement, one on
		// another table or one that only names it.
		start("d", "call-d", "general-purpose", "Check the plan", 130)
		for i, sql := range []struct {
			query string
			ok    bool
		}{
			{"SELECT * FROM todos", true},
			{"INSERT INTO todos (id, title) VALUES ('docs', 'Docs')", false},
			{"INSERT INTO notes (text) VALUES ('update todos; insert into todos')", true},
			{`INSERT INTO notes (text) VALUES ("it''s for todos")`, true},
			{"UPDATE notes SET text = (SELECT title FROM todos LIMIT 1)", true},
			{"INSERT INTO todo_deps (todo_id, depends_on) VALUES ('a', 'b') -- insert into todos", true},
		} {
			call := fmt.Sprintf("sql-d%d", i)
			h.fs.onEvent(at(agentEv("r"+call, "d", &rpc.ToolExecutionStartData{ToolCallID: call, ToolName: "sql", Arguments: map[string]any{"query": sql.query}}), 131))
			h.fs.onEvent(at(agentEv("e"+call, "d", &rpc.ToolExecutionCompleteData{ToolCallID: call, Success: sql.ok}), 131))
			if got := last(); len(got) != 5 || got[4].ID != "subagent:d" {
				t.Fatalf("after %s = %+v", sql.query, got)
			}
		}
		// The list is right also when the read came before the call's end.
		h.fs.onEvent(at(agentEv("u", "d", &rpc.ToolExecutionStartData{ToolCallID: "sql-u", ToolName: "sql", Arguments: map[string]any{"query": "WITH x AS (SELECT 1) UPDATE OR IGNORE \"todos\" SET status = 'done' WHERE id = 'docs'"}}), 132))
		h.fs.onEvent(at(agentEv("ue", "d", &rpc.ToolExecutionCompleteData{ToolCallID: "sql-u", Success: true}), 132))
		if got := last(); len(got) != 4 {
			t.Fatalf("after its own update = %+v", got)
		}
	})
}

// A subagent's row follows its state: a follow-up reopens it, a stop says
// who stopped it.
func TestSubagentTodo(t *testing.T) {
	t.Parallel()
	at := func(sec int64) time.Time { return time.Unix(sec, 0) }
	run := func(from, to int64) agentapi.SubagentRun {
		return agentapi.SubagentRun{StartedAt: at(from), EndedAt: at(to)}
	}
	for name, tc := range map[string]struct {
		in     agentapi.Subagent
		status string
		note   string
		sec    int64
		again  int
		title  string
	}{
		"running":       {agentapi.Subagent{Description: "Look", Status: agentapi.SubagentRunning}, agentapi.TodoInProgress, "", 1, 0, "Look"},
		"idle":          {agentapi.Subagent{Description: "Look", Status: agentapi.SubagentIdle, EndedAt: at(5)}, agentapi.TodoDone, "", 5, 0, "Look"},
		"running again": {agentapi.Subagent{Description: "Look", Status: agentapi.SubagentRunning, Runs: []agentapi.SubagentRun{run(1, 5), run(9, 0)}}, agentapi.TodoInProgress, "", 9, 1, "Look"},
		"stopped":       {agentapi.Subagent{Name: "looker", Status: agentapi.SubagentCancelled, Error: stopCauseUser, EndedAt: at(6)}, agentapi.TodoBlocked, stopCauseUser, 6, 0, "looker"},
		"ended early":   {agentapi.Subagent{Name: "looker", Status: agentapi.SubagentCancelled, EndedAt: at(6)}, agentapi.TodoBlocked, "Stopped before it finished.", 6, 0, "looker"},
		"failed":        {agentapi.Subagent{Name: "looker", Status: agentapi.SubagentFailed, EndedAt: at(7)}, agentapi.TodoBlocked, "Failed.", 7, 0, "looker"},
	} {
		tc.in.ID, tc.in.StartedAt = "x", at(1)
		want := agentapi.Todo{ID: "subagent:x", Title: tc.title, Status: tc.status, Note: tc.note, AgentID: "x", ChangedAt: at(tc.sec), CreatedAt: at(1), Reopened: tc.again}
		if got := subagentTodo(&tc.in); !got.Equal(want) {
			t.Errorf("%s = %+v, want %+v", name, got, want)
		}
	}
}

// A reopened conversation gets uam's rows for the subagents in its record;
// one whose subagent wrote its own row, as an earlier uam asked, does not
// show it twice.
func TestWebTodosOfRecordedSubagents(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fc := &fakeClient{}
		p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
		t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
		sink := &recSink{}
		conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s", ConversationID: "c", Workdir: "/work", Events: sink})
		if err != nil {
			t.Fatal(err)
		}
		fs := fc.sessions[0]
		fs.mu.Lock()
		fs.events = []copilot.SessionEvent{
			ev("t1", &rpc.ToolExecutionStartData{ToolCallID: "call-a", ToolName: taskTool, Arguments: map[string]any{"description": "Find the callers"}}),
			agentEv("s1", "a", &rpc.SubagentStartedData{ToolCallID: "call-a", AgentName: "explore"}),
			agentEv("e1", "a", &rpc.SubagentCompletedData{ToolCallID: "call-a", AgentName: "explore"}),
			ev("t2", &rpc.ToolExecutionStartData{ToolCallID: "call-b", ToolName: taskTool, Arguments: map[string]any{"description": "Write the fix"}}),
			agentEv("s2", "b", &rpc.SubagentStartedData{ToolCallID: "call-b", AgentName: "general-purpose"}),
			agentEv("w2", "b", &rpc.ToolExecutionStartData{ToolCallID: "sql-b", ToolName: "sql", Arguments: map[string]any{"query": "insert or replace into todos (id, title, status) values ('fix', 'Write the fix', 'done')"}}),
			agentEv("w3", "b", &rpc.ToolExecutionCompleteData{ToolCallID: "sql-b", Success: true}),
			agentEv("e2", "b", &rpc.SubagentCompletedData{ToolCallID: "call-b", AgentName: "general-purpose"}),
		}
		fs.todoRows = []rpc.PlanSQLTodosRow{todoRow("fix", "Write the fix", "done")}
		fs.mu.Unlock()
		if _, err := conv.History(context.Background()); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		lists := todoLists(webHarness{sink: sink}, 0)
		if len(lists) == 0 {
			t.Fatal("no list")
		}
		got := lists[len(lists)-1].Todos
		if len(got) != 2 || got[0].ID != "fix" || got[1].ID != "subagent:a" || got[1].Title != "Find the callers" || got[1].Status != agentapi.TodoDone {
			t.Fatalf("rows = %+v", got)
		}
	})
}
