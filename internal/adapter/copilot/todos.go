package copilot

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// The agents keep the todo list in the session's SQL `todos` table with the
// sql tool (taskSystem and subagentSystem ask them to). session.todos_changed
// says a statement changed it and which agent ran it, without the rows, so
// they are read through the experimental plan RPCs.
const (
	// todosDebounce gathers the changes of a burst into one read.
	todosDebounce = 250 * time.Millisecond
	// A list keeps its latest maxTodos rows (agentapi.RecentTodos), its
	// texts these rune counts.
	maxTodos          = 200
	maxTodoTitleRunes = 200
	maxTodoNoteRunes  = 300
	// todosTurnWait bounds how long a turn's end waits for the read of the
	// list it left.
	todosTurnWait = time.Second
)

// todoReads is the conversation's todo list and the reads that keep it.
type todoReads struct {
	// last is the list last emitted; nil before the first.
	last *agentapi.TodoList
	// rows are the last read's rows by id, with their owner and the time
	// their status last changed.
	rows map[string]agentapi.Todo
	// pending holds the changes since the last read started; flight those
	// since the running read started, which it may or may not see.
	pending, flight todoWindow
	timer           *time.Timer
	// reading is set while a read runs; again asks it for one more.
	reading, again bool
	// held is a turn's end waiting for the read of the list it left, and
	// release emits it if that read stalls (emitTurnEndLocked).
	held    *agentapi.Turn
	release *time.Timer
}

// todoWindow is the agents that changed the list in a span ("" for the
// main agent) and the time of the latest change.
type todoWindow struct {
	agents map[string]bool
	at     time.Time
}

func (w *todoWindow) add(agentID string, at time.Time) {
	if w.agents == nil {
		w.agents = map[string]bool{}
	}
	w.agents[agentID] = true
	if at.After(w.at) {
		w.at = at
	}
}

// owner is the agent a row first seen after the window wrote: the only one
// that changed the list in it, else none rather than a guess.
func (w todoWindow) owner() string {
	if len(w.agents) != 1 {
		return ""
	}
	for id := range w.agents {
		return id
	}
	return ""
}

// observeTodosLocked schedules a read of the list for session.todos_changed
// and reports whether ev was one. Reads wait todosDebounce after the first
// change they gather.
func (c *conversation) observeTodosLocked(ev copilot.SessionEvent, agentID string) bool {
	if _, ok := ev.Data.(*rpc.SessionTodosChangedData); !ok {
		return false
	}
	t := &c.todos
	t.pending.add(agentID, ev.Timestamp)
	if t.reading {
		t.flight.add(agentID, ev.Timestamp)
	}
	if t.timer == nil {
		t.timer = time.AfterFunc(todosDebounce, func() {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.todos.timer = nil
			c.checkTodosLocked()
		})
	}
	return true
}

// checkTodosLocked reads the list on its own goroutine, as checkTasksLocked
// reads the task list: one read at a time; asking during it adds one more.
func (c *conversation) checkTodosLocked() {
	t := &c.todos
	switch {
	case c.closed || c.sess == nil:
	case t.reading:
		t.again = true
	default:
		t.reading = true
		go c.readTodos(c.sess)
	}
}

func (c *conversation) readTodos(sess sdkSession) {
	defer log.Recover("copilot todos read", &c.mu, &c.p.mu)
	for {
		c.mu.Lock()
		t := &c.todos
		t.flight, t.pending = t.pending, todoWindow{}
		// A turn end held before this read started waits for its list.
		held := t.held
		c.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), webTasksTimeout)
		res, err := sess.ReadTodos(ctx)
		cancel()
		c.mu.Lock()
		switch {
		case c.closed:
		case err != nil:
			log.Debug("copilot todo read failed", "session", c.id, "error", errText(err))
			if t.last != nil && t.last.Known {
				list := *t.last
				list.Known = false
				c.emitTodosLocked(list)
			}
		default:
			c.emitTodosLocked(t.apply(res.Rows, res.Dependencies))
		}
		if held != nil && t.held == held {
			c.releaseTurnLocked()
		}
		t.flight = todoWindow{}
		again := t.again && !c.closed
		t.reading, t.again = again, false
		c.mu.Unlock()
		if !again {
			return
		}
	}
}

// apply maps a read's rows, in the provider's order, and remembers them. A
// row's owner is fixed when it is first seen; its ChangedAt moves to the
// latest change of the read's window when its status differs from the last
// read, and its Reopened count grows when it leaves done. Rows first seen
// by a read without changes, as on opening the conversation, get neither.
// Each row keeps the dependencies on other rows of the list, in the
// provider's order.
func (t *todoReads) apply(rows []rpc.PlanSQLTodosRow, deps []rpc.PlanSQLTodoDependency) agentapi.TodoList {
	list := agentapi.TodoList{Known: true, Todos: make([]agentapi.Todo, 0, len(rows))}
	seen := make(map[string]agentapi.Todo, len(list.Todos))
	for _, row := range rows {
		todo := todoOf(row)
		if _, dup := seen[todo.ID]; todo.ID == "" || dup {
			continue
		}
		if prev, ok := t.rows[todo.ID]; ok {
			todo.AgentID, todo.ChangedAt, todo.Reopened = prev.AgentID, prev.ChangedAt, prev.Reopened
			if prev.Status != todo.Status {
				todo.ChangedAt = t.flight.at
				if prev.Status == agentapi.TodoDone {
					todo.Reopened++
				}
			}
		} else {
			todo.AgentID, todo.ChangedAt = t.flight.owner(), t.flight.at
		}
		seen[todo.ID] = todo
		list.Todos = append(list.Todos, todo)
	}
	list.Todos, _ = agentapi.RecentTodos(list.Todos, maxTodos)
	at := make(map[string]int, len(list.Todos))
	for i, todo := range list.Todos {
		at[todo.ID] = i
	}
	for _, d := range deps {
		on := clipRuneCount(d.DependsOn, maxTodoTitleRunes)
		i, ok := at[clipRuneCount(d.TodoID, maxTodoTitleRunes)]
		if _, known := at[on]; !ok || !known || on == list.Todos[i].ID || slices.Contains(list.Todos[i].DependsOn, on) {
			continue
		}
		list.Todos[i].DependsOn = append(list.Todos[i].DependsOn, on)
	}
	t.rows = make(map[string]agentapi.Todo, len(list.Todos))
	for _, todo := range list.Todos {
		t.rows[todo.ID] = todo
	}
	return list
}

// todoOf maps a row: a missing or unknown status is pending, the column's
// default; its description is its note, a blocked row's the reason.
func todoOf(row rpc.PlanSQLTodosRow) agentapi.Todo {
	todo := agentapi.Todo{
		ID:        clipRuneCount(orEmpty(row.ID), maxTodoTitleRunes),
		Title:     clipRuneCount(strings.TrimSpace(displaytext.Sanitize(orEmpty(row.Title))), maxTodoTitleRunes),
		Status:    agentapi.TodoPending,
		Note:      clipRuneCount(strings.TrimSpace(displaytext.Sanitize(orEmpty(row.Description))), maxTodoNoteRunes),
		CreatedAt: todoTime(orEmpty(row.CreatedAt)),
	}
	switch status := orEmpty(row.Status); status {
	case agentapi.TodoInProgress, agentapi.TodoDone, agentapi.TodoBlocked:
		todo.Status = status
	}
	return todo
}

// todoTime reads a row's creation time: the session schema's default,
// SQLite's `YYYY-MM-DD HH:MM:SS` in UTC, or RFC 3339. Anything else is zero.
func todoTime(s string) time.Time {
	s = strings.TrimSpace(s)
	for _, layout := range []string{time.DateTime, time.RFC3339} {
		if at, err := time.Parse(layout, s); err == nil {
			return at.UTC()
		}
	}
	return time.Time{}
}

// emitTodosLocked emits list unless it is the one last emitted.
func (c *conversation) emitTodosLocked(list agentapi.TodoList) {
	t := &c.todos
	if t.last != nil && t.last.Known == list.Known && slices.EqualFunc(t.last.Todos, list.Todos, agentapi.Todo.Equal) {
		return
	}
	t.last = &list
	snapshot := list
	c.emitLocked(agentapi.Event{Kind: agentapi.EventTodos, Todos: &snapshot})
}

// emitTurnEndLocked emits a turn's end once the todo list is as the turn
// left it, so the Manager keeps that list with the turn. With changes no
// read has started on, or a read running that may have missed some, it
// holds the turn and reads at once, past the debounce; the read emits the
// list, then the turn. todosTurnWait releases it if the read stalls, and so
// do the next turn's start, Close and exitLocked. The read runs on its own
// goroutine: this runs on the SDK's event goroutine.
func (c *conversation) emitTurnEndLocked(turn agentapi.Turn) {
	t := &c.todos
	if len(t.pending.agents) == 0 && !t.reading {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventTurn, Turn: &turn})
		c.emitPhaseAfterTurnLocked()
		return
	}
	c.releaseTurnLocked()
	if t.timer != nil {
		t.timer.Stop()
		t.timer = nil
	}
	var release *time.Timer
	release = time.AfterFunc(todosTurnWait, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.todos.release == release {
			c.releaseTurnLocked()
		}
	})
	t.held, t.release = &turn, release
	c.checkTodosLocked()
}

// releaseTurnLocked emits the held turn end, if any.
func (c *conversation) releaseTurnLocked() {
	t := &c.todos
	if t.held == nil {
		return
	}
	turn := t.held
	t.release.Stop()
	t.held, t.release = nil, nil
	c.emitLocked(agentapi.Event{Kind: agentapi.EventTurn, Turn: turn})
	c.emitPhaseAfterTurnLocked()
}

// ReadTodos reads the session's todo rows through the experimental plan
// RPCs: with their dependencies, else, from a CLI without that method
// (-32601), the rows alone.
func (a sdkSessionAdapter) ReadTodos(ctx context.Context) (*rpc.PlanReadSQLTodosWithDependenciesResult, error) {
	res, err := a.s.RPC.Plan.ReadSqlTodosWithDependencies(ctx)
	if err == nil {
		return res, nil
	}
	if rpcErr, ok := errors.AsType[*copilot.RPCError](err); !ok || rpcErr.Code != -32601 {
		return nil, err
	}
	rows, err := a.s.RPC.Plan.ReadSqlTodos(ctx)
	if err != nil {
		return nil, err
	}
	return &rpc.PlanReadSQLTodosWithDependenciesResult{Rows: rows.Rows}, nil
}
