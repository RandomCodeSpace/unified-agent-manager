package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

func turnTodosPath(m *Manager, id string) string {
	return filepath.Join(m.taskUploadDir(id), turnTodosFile)
}

func lastTiming(t *testing.T, m *Manager, id string) TurnTiming {
	t.Helper()
	timings := detail(t, m, id).TurnTimings
	if len(timings) == 0 {
		t.Fatal("no turn timing")
	}
	return timings[len(timings)-1]
}

func snapshotIDs(rec TurnTodos) string {
	ids := make([]string, len(rec.Todos))
	for i, t := range rec.Todos {
		ids[i] = t.ID
	}
	return strings.Join(ids, ",")
}

func TestTurnTodosScopeCapAndCountsOnTheTiming(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	at := func(sec int64) time.Time { return time.Unix(sec, 0) }
	conv.EmitSubagent(agentapi.Subagent{ID: "sub-1", Name: "explore " + strings.Repeat("x", 80), Status: agentapi.SubagentRunning})
	found := []agentapi.Todo{
		{ID: "old", Title: "Done before", Status: agentapi.TodoDone, ChangedAt: at(5)},
		{ID: "x", Title: "Plan", Status: agentapi.TodoPending},
		{ID: "y", Title: "Build", Status: agentapi.TodoInProgress, AgentID: "sub-1", ChangedAt: at(6)},
	}
	conv.Emit(todosEvent(true, found...))

	// The rows the turn created or changed: blocked, in progress, pending,
	// then done rows newest first. A row the turn did not change, done or
	// still open, is out of scope.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventActivity, Activity: &agentapi.Activity{Intent: "Building the page"}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventActivity, Activity: &agentapi.Activity{}})
	left := []agentapi.Todo{
		found[0],
		{ID: "x", Title: "Plan", Status: agentapi.TodoDone, ChangedAt: at(30)},
		found[2],
		{ID: "z", Title: "Ship", Status: agentapi.TodoBlocked, Note: "needs sign-in", ChangedAt: at(35)},
		{ID: "w", Title: "Write", Status: agentapi.TodoDone, ChangedAt: at(40)},
	}
	conv.Emit(todosEvent(true, left...))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	first := lastTiming(t, m, sum.ID)
	if want := (TodoCounts{Total: 3, Done: 2, Blocked: 1}); first.Todo != want {
		t.Fatalf("timing counts = %+v, want %+v", first.Todo, want)
	}
	rec, err := m.TurnTodos(sum.ID, first.ID)
	noErr(t, err)
	if got := snapshotIDs(rec); got != "z,w,x" || rec.Counts != first.Todo || rec.Intent != "Building the page" || !rec.EndedAt.Equal(first.EndedAt) {
		t.Fatalf("snapshot = %s %+v", got, rec)
	}
	if z := rec.Todos[0]; z.Agent != "" || z.Note != "needs sign-in" {
		t.Fatalf("rows = %+v", rec.Todos[:2])
	}

	// Past maxSnapshotTodos rows the rest are counted; a cancelled turn
	// keeps its list too. The open rows of the turn before, blocked or in
	// progress, are not this turn's.
	conv.EmitTurn(agentapi.TurnWorking, "")
	more := append([]agentapi.Todo(nil), left...)
	for i := range 60 {
		more = append(more, agentapi.Todo{ID: fmt.Sprintf("p%02d", i), Title: "Row", Status: agentapi.TodoPending})
	}
	conv.Emit(todosEvent(true, more...))
	conv.Emit(cancelledTurn(""))
	second := lastTiming(t, m, sum.ID)
	if want := (TodoCounts{Total: 60, Pending: 60, Open: 60, Omitted: 60 - maxSnapshotTodos}); second.Todo != want {
		t.Fatalf("capped counts = %+v, want %+v", second.Todo, want)
	}
	rec, err = m.TurnTodos(sum.ID, second.ID)
	if err != nil || len(rec.Todos) != maxSnapshotTodos || !strings.HasPrefix(snapshotIDs(rec), "p00,p01,") || rec.Intent != "" {
		t.Fatalf("capped snapshot = %s %+v, %v", snapshotIDs(rec), rec.Counts, err)
	}

	// A turn that does not touch the list keeps nothing, nor does a failed
	// turn whose list is not known, nor a turn whose end is not known.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, more...))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, left...))
	conv.Emit(todosEvent(false, left...))
	conv.EmitTurn(agentapi.TurnFailed, "boom")
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, more...))
	conv.Exit("gone")
	timings := detail(t, m, sum.ID).TurnTimings
	if len(timings) != 5 || timings[4].State != "unknown" {
		t.Fatalf("timings = %+v", timings)
	}
	for _, timing := range timings[2:] {
		if _, err := m.TurnTodos(sum.ID, timing.ID); timing.Todo != (TodoCounts{}) || statusOf(err) != http.StatusNotFound {
			t.Fatalf("%s turn kept %+v, read %v", timing.State, timing.Todo, err)
		}
	}
}

// A turn the provider begins on its own after a prompt's turn (a background
// subagent's result) is that prompt's work: it keeps the whole list since
// the prompt's turn started, so the card of the visible turn shows it as it
// stands. The next prompt starts a scope of its own.
func TestTurnTodosFollowUpKeepsThePromptsList(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	at := func(sec int64) time.Time { return time.Unix(sec, 0) }
	row := func(id, status string, sec int64) agentapi.Todo {
		return agentapi.Todo{ID: id, Title: id, Status: status, ChangedAt: at(sec)}
	}
	conv.Emit(todosEvent(true, row("old", agentapi.TodoDone, 1)))

	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "  remove the skills\nand their tests"})
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true,
		row("old", agentapi.TodoDone, 1),
		row("scope", agentapi.TodoDone, 10),
		row("remove", agentapi.TodoInProgress, 11),
		row("sub", agentapi.TodoInProgress, 12),
		row("verify", agentapi.TodoPending, 0),
	))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	prompt := lastTiming(t, m, sum.ID)
	if want := (TodoCounts{Total: 4, Done: 1, InProgress: 2, Pending: 1, Open: 3}); prompt.UserItemID != "u1" || prompt.Todo != want {
		t.Fatalf("prompt timing = %+v", prompt)
	}

	// The subagent closes its row between the turns; the follow-up closes
	// the rest. Its list holds the row the prompt's turn closed too.
	conv.Emit(todosEvent(true,
		row("old", agentapi.TodoDone, 1),
		row("scope", agentapi.TodoDone, 10),
		row("remove", agentapi.TodoInProgress, 11),
		row("sub", agentapi.TodoDone, 20),
		row("verify", agentapi.TodoPending, 0),
	))
	done := todosEvent(true,
		row("old", agentapi.TodoDone, 1),
		row("scope", agentapi.TodoDone, 10),
		row("remove", agentapi.TodoDone, 30),
		row("sub", agentapi.TodoDone, 20),
		row("verify", agentapi.TodoDone, 31),
	)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(done)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	follow := lastTiming(t, m, sum.ID)
	if want := (TodoCounts{Total: 4, Done: 4}); follow.UserItemID != "" || follow.ID == prompt.ID || follow.Todo != want {
		t.Fatalf("follow-up timing = %+v", follow)
	}
	rec, err := m.TurnTodos(sum.ID, follow.ID)
	// Both records quote the prompt's first line, for a reader whose loaded
	// history no longer holds it.
	if err != nil || snapshotIDs(rec) != "verify,remove,sub,scope" || rec.Counts != follow.Todo || rec.Prompt != "remove the skills" {
		t.Fatalf("follow-up snapshot = %s %+v %q, %v", snapshotIDs(rec), rec.Counts, rec.Prompt, err)
	}
	// The prompt's own record stays as that part of the turn left it.
	if rec, err = m.TurnTodos(sum.ID, prompt.ID); err != nil || rec.Counts != prompt.Todo || rec.Prompt != "remove the skills" {
		t.Fatalf("prompt snapshot = %+v %q, %v", rec.Counts, rec.Prompt, err)
	}

	// A follow-up that finds the list as the prompt's turn left it and
	// changes nothing still keeps the turn's list; the next prompt's turn,
	// which changes nothing, keeps none.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if again := lastTiming(t, m, sum.ID); again.Todo != follow.Todo {
		t.Fatalf("idle follow-up kept %+v", again.Todo)
	}
	conv.EmitItem(agentapi.Item{ID: "u2", Kind: agentapi.ItemUser, Text: "thanks"})
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if next := lastTiming(t, m, sum.ID); next.UserItemID != "u2" || next.Todo != (TodoCounts{}) {
		t.Fatalf("next prompt's timing = %+v", next)
	}
	// Its follow-up has that prompt's scope: nothing changed since.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if last := lastTiming(t, m, sum.ID); last.Todo != (TodoCounts{}) {
		t.Fatalf("second prompt's follow-up kept %+v", last.Todo)
	}
}

func TestTurnTodosOneAppendNoSecondWriteAndReload(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	sub, _, err := m.Subscribe(sum.ID)
	noErr(t, err)
	defer m.Unsubscribe(sub)
	conv.EmitSubagent(agentapi.Subagent{ID: "sub-1", Name: "explore", Status: agentapi.SubagentRunning})
	conv.EmitTurn(agentapi.TurnWorking, "")
	frameOf(t, sub, "turn_timing") // the turn's start
	conv.Emit(todosEvent(true, agentapi.Todo{ID: "a", Title: "Page", Status: agentapi.TodoDone, AgentID: "sub-1", ChangedAt: time.Unix(10, 0)}, agentapi.Todo{ID: "b", Title: "README", Status: agentapi.TodoPending, ChangedAt: time.Unix(10, 0)}))
	noErr(t, m.flush())
	m.mu.Lock()
	s := m.sessions[sum.ID]
	revision := s.turn.timingRevision
	m.mu.Unlock()
	written := func() os.FileInfo {
		t.Helper()
		info, err := os.Stat(st.Path())
		noErr(t, err)
		return info
	}
	before := written()

	// The turn's end publishes its timing once, counts included, and the
	// same flush appends the rows and writes the counts.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	var published TurnTiming
	ended := frameOf(t, sub, "turn_timing")
	decodeField(t, ended, "turn_timing", &published)
	want := TodoCounts{Total: 2, Done: 1, Pending: 1, Open: 1}
	// The split's wire names; a stage with no rows is left out.
	if wire := string(ended.data["turn_timing"]); !strings.Contains(wire, `"todo":{"done":1,"total":2,"pending":1,"open":1}`) {
		t.Fatalf("turn_timing frame = %s", wire)
	}
	m.mu.Lock()
	revised := s.turn.timingRevision - revision
	m.mu.Unlock()
	if published.State != StateCompleted || published.Todo != want || revised != 1 {
		t.Fatalf("published %+v, revisions %d", published, revised)
	}
	noErr(t, m.flush())
	data, err := os.ReadFile(turnTodosPath(m, sum.ID))
	if err != nil || bytes.Count(data, []byte("\n")) != 1 {
		t.Fatalf("turn-todos.jsonl = %q, %v", data, err)
	}
	if info, err := os.Stat(turnTodosPath(m, sum.ID)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("turn-todos.jsonl mode = %v, %v", info, err)
	}
	once := written()
	if os.SameFile(before, once) {
		t.Fatal("the turn's end did not write sessions.json")
	}
	rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
	if timings := rec.Web.TurnTimings; len(timings) != 1 || timings[0].Todo != want {
		t.Fatalf("persisted timings = %+v", timings)
	}
	// Nothing is left for a second write.
	m.mu.Lock()
	_, dirty := m.dirty[sum.ID]
	queued := len(s.todos.unsaved)
	m.mu.Unlock()
	noErr(t, m.flush())
	if dirty || queued != 0 || !os.SameFile(once, written()) {
		t.Fatalf("a second write: dirty %v, queued %d", dirty, queued)
	}

	// After a restart the counts come back with the timing and the rows
	// from the file, subagent names included. A stray Task directory goes.
	noErr(t, m.Shutdown(context.Background()))
	stray := filepath.Join(m.uploadRoot(), mustUUID(t))
	noErr(t, os.MkdirAll(stray, 0o700))
	noErr(t, os.WriteFile(filepath.Join(stray, turnTodosFile), data, 0o600))
	m = startManager(t, st, agenttest.NewProvider("fake", allCaps))
	timing := lastTiming(t, m, sum.ID)
	if timing.Todo != want {
		t.Fatalf("reloaded counts = %+v", timing.Todo)
	}
	got, err := m.TurnTodos(sum.ID, timing.ID)
	if err != nil || snapshotIDs(got) != "b,a" || got.Todos[1].Agent != "explore" {
		t.Fatalf("reloaded snapshot = %+v, %v", got, err)
	}
	if _, err := os.Stat(stray); !os.IsNotExist(err) {
		t.Fatalf("stray turn todos survived the sweep: %v", err)
	}
	// Deleting the Task deletes its file.
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	if _, err := os.Stat(turnTodosPath(m, sum.ID)); !os.IsNotExist(err) {
		t.Fatalf("deleted Task's turn todos: %v", err)
	}
}

func TestTurnTodosRouteLastWinsReadOnlyAndArchived(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, agentapi.Todo{ID: "a", Title: "Step", Status: agentapi.TodoInProgress, ChangedAt: time.Unix(10, 0)}))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	timing := lastTiming(t, ts.m, sum.ID)
	auth := withCookie(ts)
	get := func(target string) (int, TurnTodos) {
		t.Helper()
		w := ts.do(http.MethodGet, target, "", auth)
		var rec TurnTodos
		if w.Code == http.StatusOK {
			noErr(t, json.Unmarshal(w.Body.Bytes(), &rec))
		}
		return w.Code, rec
	}
	route := "/api/sessions/" + sum.ID + "/turns/" + timing.ID + "/todos"
	// Before the flush it reads the queued record.
	if code, rec := get(route); code != http.StatusOK || snapshotIDs(rec) != "a" {
		t.Fatalf("queued = %d %+v", code, rec)
	}
	noErr(t, ts.m.flush())
	// The last whole record of the turn wins; a torn line does not.
	path := turnTodosPath(ts.m, sum.ID)
	later := TurnTodos{TimingID: timing.ID, EndedAt: timing.EndedAt, Intent: "later", Todos: []snapshotTodo{{Todo: agentapi.Todo{ID: "b", Title: "Other", Status: agentapi.TodoDone}}}, Counts: TodoCounts{Total: 1, Done: 1}}
	line, _ := json.Marshal(later)
	other, _ := json.Marshal(TurnTodos{TimingID: "elsewhere", Todos: []snapshotTodo{}})
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	noErr(t, err)
	_, _ = f.Write(append(append(append(line, '\n'), append(other, '\n')...), line[:len(line)/2]...))
	_ = f.Close()
	size := func() int64 {
		info, err := os.Stat(path)
		noErr(t, err)
		return info.Size()
	}
	was := size()
	if code, rec := get(route); code != http.StatusOK || rec.Intent != "later" || snapshotIDs(rec) != "b" {
		t.Fatalf("last wins = %d %+v", code, rec)
	}
	// Unknown turns and Tasks are not found; a turn the Task holds without
	// a record neither.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	for _, target := range []string{"/api/sessions/" + sum.ID + "/turns/elsewhere/todos", "/api/sessions/missing/turns/" + timing.ID + "/todos", "/api/sessions/" + sum.ID + "/turns/" + lastTiming(t, ts.m, sum.ID).ID + "/todos"} {
		if code, _ := get(target); code != http.StatusNotFound {
			t.Fatalf("GET %s = %d", target, code)
		}
	}
	// An archived Task still reads it, and reading changes nothing.
	if _, err := ts.m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	if code, rec := get(route); code != http.StatusOK || rec.Intent != "later" || size() != was {
		t.Fatalf("archived = %d %+v, size %d -> %d", code, rec, was, size())
	}
}

func TestTurnTodosCompactionKeepsHeldTimingsNewestFirst(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	turn := func(title string) TurnTiming {
		t.Helper()
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.Emit(todosEvent(true, agentapi.Todo{ID: title, Title: title, Status: agentapi.TodoPending, ChangedAt: time.Now()}))
		conv.EmitTurn(agentapi.TurnCompleted, "")
		noErr(t, m.flush())
		return lastTiming(t, m, sum.ID)
	}
	first := turn("first")
	// Records of turns the Task no longer holds push the file past its
	// bound; the next append compacts it to the held ones.
	path := turnTodosPath(m, sum.ID)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	noErr(t, err)
	for i := range 5 {
		_, _ = fmt.Fprintf(f, "{\"timing_id\":\"gone-%d\",\"pad\":%q}\n", i, strings.Repeat("x", 1<<20))
	}
	_ = f.Close()
	second := turn("second")
	data, err := os.ReadFile(path)
	noErr(t, err)
	if len(data) > keptTurnTodosBytes || bytes.Contains(data, []byte("gone-")) || bytes.Count(data, []byte("\n")) != 2 {
		t.Fatalf("compacted to %d bytes, %d lines", len(data), bytes.Count(data, []byte("\n")))
	}
	for _, timing := range []TurnTiming{first, second} {
		if _, err := m.TurnTodos(sum.ID, timing.ID); err != nil {
			t.Fatalf("held turn %s lost: %v", timing.ID, err)
		}
	}

	// Past keptTurnTodosBytes the oldest held records go; a turn's last
	// record is the one kept.
	timings := []TurnTiming{{ID: "t1"}, {ID: "t2"}, {ID: "t3"}}
	big := strings.Repeat("x", 900<<10)
	var lines []string
	for _, id := range []string{"t1", "t2", "t3", "gone", "t3"} {
		lines = append(lines, fmt.Sprintf("{\"timing_id\":%q,\"pad\":%q}\n", id, big+id))
	}
	lines[4] = strings.Replace(lines[4], "x", "y", 1)
	path = filepath.Join(t.TempDir(), turnTodosFile)
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "")+`{"timing_id":"t1","torn`), 0o600))
	noErr(t, compactTurnTodos(path, timings))
	if data, _ := os.ReadFile(path); string(data) != lines[1]+lines[4] {
		t.Fatalf("compacted to %d bytes: %.40q", len(data), data)
	}
}

func TestTodoHistoryMergesTurnsAndKeepsTheLastList(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createSession(t, ts.m, ts.prov)
	at := func(sec int64) time.Time { return time.Unix(sec, 0) }
	auth := withCookie(ts)
	get := func(id string) (int, TodoHistory) {
		t.Helper()
		w := ts.do(http.MethodGet, "/api/sessions/"+id+"/todos/history", "", auth)
		var h TodoHistory
		if w.Code == http.StatusOK {
			noErr(t, json.Unmarshal(w.Body.Bytes(), &h))
		}
		return w.Code, h
	}
	turnIDs := func(h TodoHistory) string {
		ids := make([]string, len(h.Turns))
		for i, r := range h.Turns {
			ids[i] = r.TimingID + ":" + snapshotIDs(r)
		}
		return strings.Join(ids, " ")
	}
	// A Task without a list: nothing kept, no live list.
	if code, h := get(sum.ID); code != http.StatusOK || h.Live != nil || len(h.Turns) != 0 {
		t.Fatalf("empty = %d %+v", code, h)
	}
	// Turn 1 keeps its record on disk, with the whole list beside it.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, agentapi.Todo{ID: "a", Title: "Plan", Status: agentapi.TodoDone, ChangedAt: at(10)}, agentapi.Todo{ID: "b", Title: "Build", Status: agentapi.TodoPending, ChangedAt: at(10)}))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	first := lastTiming(t, ts.m, sum.ID)
	noErr(t, ts.m.flush())
	livePath := filepath.Join(ts.m.taskUploadDir(sum.ID), todosFile)
	written, err := os.Stat(livePath)
	if err != nil || written.Mode().Perm() != 0o600 {
		t.Fatalf("todos.json = %v, %v", written, err)
	}
	// Turn 2's record stays queued; turn 3 does not touch the list.
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, agentapi.Todo{ID: "a", Title: "Plan", Status: agentapi.TodoDone, ChangedAt: at(10)}, agentapi.Todo{ID: "b", Title: "Build", Status: agentapi.TodoInProgress, ChangedAt: at(20)}))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	second := lastTiming(t, ts.m, sum.ID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	// A record of a turn the Task no longer holds is left out.
	f, err := os.OpenFile(turnTodosPath(ts.m, sum.ID), os.O_WRONLY|os.O_APPEND, 0)
	noErr(t, err)
	gone, _ := json.Marshal(TurnTodos{TimingID: "gone", Todos: []snapshotTodo{{Todo: agentapi.Todo{ID: "x", Title: "Lost", Status: agentapi.TodoDone}}}})
	_, _ = f.Write(append(gone, '\n'))
	_ = f.Close()
	code, h := get(sum.ID)
	if code != http.StatusOK || turnIDs(h) != first.ID+":b,a "+second.ID+":b" {
		t.Fatalf("history = %d %s %+v", code, turnIDs(h), h)
	}
	if h.Live == nil || !h.Live.Known || len(h.Live.Todos) != 2 || h.Live.Todos[1].Status != agentapi.TodoInProgress {
		t.Fatalf("live = %+v", h.Live)
	}
	// The flush of turn 2 replaces todos.json; the flush of turn 3 leaves it.
	noErr(t, ts.m.flush())
	replaced, err := os.Stat(livePath)
	if err != nil || os.SameFile(written, replaced) {
		t.Fatalf("todos.json after turn 2: %v, %v", replaced, err)
	}
	noErr(t, ts.m.flush())
	if again, err := os.Stat(livePath); err != nil || !os.SameFile(replaced, again) {
		t.Fatalf("todos.json rewritten without a change: %v, %v", again, err)
	}
	// With the list unknown the last list written stands in; without the file, nothing.
	conv.Emit(todosEvent(false))
	if _, h := get(sum.ID); h.Live == nil || !h.Live.Known || len(h.Live.Todos) != 2 || h.Live.Todos[1].Status != agentapi.TodoInProgress || h.Live.Counts != (TodoCounts{Total: 2, Done: 1, InProgress: 1, Open: 1}) {
		t.Fatalf("live from todos.json = %+v", h.Live)
	}
	noErr(t, os.Remove(livePath))
	if _, h := get(sum.ID); h.Live != nil || len(h.Turns) != 2 {
		t.Fatalf("live without todos.json = %+v", h)
	}
	// An archived Task still reads it; an unknown Task is not found.
	if _, err := ts.m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	if code, h := get(sum.ID); code != http.StatusOK || len(h.Turns) != 2 {
		t.Fatalf("archived = %d %+v", code, h)
	}
	if code, _ := get("missing"); code != http.StatusNotFound {
		t.Fatalf("missing Task = %d", code)
	}
}

// A write a crash cut short leaves a line without its newline; the next
// append starts a line of its own, so readers skip only the torn one.
func TestAppendPrivateEndsATornLine(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "task")
	path := filepath.Join(dir, "records.jsonl")
	if _, err := appendPrivate(root, dir, path, []byte(`{"a":1}`+"\n"+`{"b":`)); err != nil {
		t.Fatal(err)
	}
	size, err := appendPrivate(root, dir, path, []byte(`{"c":3}`+"\n"))
	noErr(t, err)
	want := `{"a":1}` + "\n" + `{"b":` + "\n" + `{"c":3}` + "\n"
	if data, _ := os.ReadFile(path); string(data) != want || size != int64(len(want)) {
		t.Fatalf("file = %q (size %d), want %q", data, size, want)
	}
}
