package web

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A turn that changed the todo list keeps it as it left it. Its counts go
// on the turn's timing, which the turn's end writes anyway; its rows, too
// many for the Thread's record, go to an append-only record beside the Task's
// uploads, one TurnTodos a line, read when a reply's foot opens them.
const (
	turnTodosFile = "turn-todos.jsonl"
	// todosFile keeps the whole live list as the last turn that changed it
	// left it, for a Task whose conversation is closed.
	todosFile = "todos.json"
	// maxSnapshotTodos bounds the rows a snapshot keeps; its counts count
	// all in scope.
	maxSnapshotTodos       = 50
	maxSnapshotAgentRunes  = 64
	maxSnapshotPromptRunes = 200
	// Past maxTurnTodosBytes flush rewrites the file with at most
	// keptTurnTodosBytes of the newest records of turns the Task holds.
	maxTurnTodosBytes  = 4 << 20
	keptTurnTodosBytes = 2 << 20
	// maxTurnTodosLine bounds a line a read takes; a record is far smaller.
	maxTurnTodosLine = 1 << 20
)

// snapshotRank orders a snapshot's rows: blocked, in progress and pending
// before done.
var snapshotRank = map[string]int{agentapi.TodoBlocked: 0, agentapi.TodoInProgress: 1, agentapi.TodoPending: 2, agentapi.TodoDone: 3}

// threadTodos is what the todo snapshots of a Thread's turns start from.
type threadTodos struct {
	// base is the todo list as the running or last turn found it.
	base TodoView
	// promptBase is the list as the last ended turn with an owner prompt
	// found it; nil before one ends. The turns the provider begins on its
	// own after it keep their list against it.
	promptBase *TodoView
	// unsaved are the snapshots of ended turns that flush has yet to append
	// to the Task's turn-todos.jsonl.
	unsaved []TurnTodos
}

// snapshotTodosLocked keeps the todo list as the ending turn left it, for
// flush to append, and returns its counts for the turn's timing. Its scope
// is the rows the turn created or changed (against todos.base, as todosTouched
// compares): an open row an earlier turn left stays in the strip and the
// reader, not in each later turn's card. A turn that did not touch the
// list, a list not known and an empty scope keep nothing and count zero.
//
// A turn the provider began on its own (a background subagent's result, an
// autopilot continuation) is its prompt's work, shown in the prompt's turn:
// its scope is the rows changed since that prompt's turn started, so its
// list is the whole turn's as it stands now, not the part it changed.
func (m *Manager) snapshotTodosLocked(s *webSession, timing TurnTiming) TodoCounts {
	v, base, touched := s.turn.activity.Todos, s.todos.base, s.turn.activity.Todos.Touched
	switch {
	case timing.UserItemID != "":
		s.todos.promptBase = &base
	case s.todos.promptBase != nil:
		base = *s.todos.promptBase
		touched = todosTouched(base, v)
	}
	if !v.Known || !touched {
		return TodoCounts{}
	}
	was := make(map[string]agentapi.Todo, len(base.Todos))
	for _, t := range base.Todos {
		was[t.ID] = t
	}
	since := latestTodoChange(base.Todos)
	changed := func(t agentapi.Todo) bool {
		if !base.Known {
			return t.ChangedAt.After(since)
		}
		b, ok := was[t.ID]
		return !ok || b.Status != t.Status || b.Title != t.Title
	}
	var rows []agentapi.Todo
	for _, t := range v.Todos {
		if changed(t) {
			rows = append(rows, t)
		}
	}
	if len(rows) == 0 {
		return TodoCounts{}
	}
	slices.SortStableFunc(rows, func(a, b agentapi.Todo) int {
		if r := cmp.Compare(snapshotRank[a.Status], snapshotRank[b.Status]); r != 0 || a.Status != agentapi.TodoDone {
			return r
		}
		return b.ChangedAt.Compare(a.ChangedAt)
	})
	counts := todoCounts(rows)
	if len(rows) > maxSnapshotTodos {
		rows, counts.Omitted = rows[:maxSnapshotTodos], len(rows)-maxSnapshotTodos
	}
	rec := TurnTodos{TimingID: timing.ID, EndedAt: timing.EndedAt, Intent: s.turn.intent, Prompt: turnPromptLocked(s, timing), Todos: make([]snapshotTodo, len(rows)), Counts: counts}
	for i, t := range rows {
		rec.Todos[i].Todo = t
		if sa := s.subagents.index[t.AgentID]; t.AgentID != "" && sa != nil {
			rec.Todos[i].Agent = clipRunes(sa.Name, maxSnapshotAgentRunes)
		}
	}
	s.todos.unsaved = append(s.todos.unsaved, rec)
	return counts
}

// turnPromptLocked is the first line of the owner prompt behind timing, for
// a reader whose loaded history no longer holds it: the turn's own user item,
// else, for a turn the provider began on its own, the last owner prompt.
func turnPromptLocked(s *webSession, timing TurnTiming) string {
	if i, ok := s.items.index[timing.UserItemID]; ok && timing.UserItemID != "" {
		return clipRunes(firstLine(s.items.all[i].Text), maxSnapshotPromptRunes)
	}
	for _, it := range slices.Backward(s.items.all) {
		if it.Kind == agentapi.ItemUser && it.AgentID == "" && it.Delivery == "" {
			return clipRunes(firstLine(it.Text), maxSnapshotPromptRunes)
		}
	}
	return ""
}

// keptTodos is a Task's snapshots for flush to append, with the timings it
// holds, which a compaction keeps the records of.
type keptTodos struct {
	s       *webSession
	records []TurnTodos
	timings []TurnTiming
	// live is the whole list as it stands, written beside the records.
	live TodoView
}

// appendTurnTodos appends a Task's snapshots to its turn-todos.jsonl,
// owner-only, synced once, and compacts the file once it passes
// maxTurnTodosBytes; the same write replaces todos.json with the live list
// when it is known. flush calls it outside mu, before it writes the turn's
// counts; the snapshots stay queued, and readable, until it has appended
// them. A Task deleted meanwhile keeps nothing.
func (m *Manager) appendTurnTodos(k keptTodos) {
	failed, err := m.writeTurnTodos(m.store.Records(), k)
	if err != nil {
		log.Warn("keep the turn's todo list failed", "thread", k.s.id, "error", err)
	}
	m.finishTurnTodos(k, failed)
}

func (m *Manager) writeTurnTodos(records *store.Records, k keptTodos) (bool, error) {
	dir := m.taskUploadDir(k.s.id)
	var data []byte
	for _, r := range k.records {
		line, err := json.Marshal(r)
		if err != nil {
			continue
		}
		data = append(append(data, line...), '\n')
	}
	path := filepath.Join(dir, turnTodosFile)
	size, err := appendHistory(records, m.uploadRoot(), dir, path, data)
	failed := err != nil
	if err == nil && size > maxTurnTodosBytes {
		err = compactTurnTodos(records, path, k.timings)
	}
	if err == nil && k.live.Known {
		var live []byte
		if live, err = json.Marshal(k.live); err == nil {
			err = records.Write(filepath.Join(dir, todosFile), ".todos-*", live)
		}
	}
	return failed, err
}

func (m *Manager) finishTurnTodos(k keptTodos, failed bool) {
	m.mu.Lock()
	// Only flush, one at a time, takes from the queue's front.
	k.s.todos.unsaved = afterAppend(k.s.todos.unsaved, len(k.records), failed)
	removed := k.s.removed
	m.retryAppendLocked(k.s, failed)
	m.mu.Unlock()
	if removed {
		m.removeUploads(m.taskUploadDir(k.s.id))
	}
}

// maxQueuedTurnRecords bounds each queue of records a Task holds for flush
// while their appends keep failing.
const maxQueuedTurnRecords = 64

// afterAppend returns queue without the n records flush took from its front.
// Records whose append failed stay queued, and readable, for the next flush,
// the newest maxQueuedTurnRecords of them.
func afterAppend[T any](queue []T, n int, failed bool) []T {
	if !failed {
		return slices.Delete(queue, 0, n)
	}
	return slices.Delete(queue, 0, max(0, len(queue)-maxQueuedTurnRecords))
}

// retryAppendLocked has the next flush append s's records again after a
// failed append. It does not wake the flush: a disk that refuses writes is
// tried again with the next flush.
func (m *Manager) retryAppendLocked(s *webSession, failed bool) {
	if failed && !s.removed {
		m.dirty[s.id] = struct{}{}
	}
}

// appendPrivate appends data to path, owner-only, creating it and its
// directories, syncs it and returns its size. A last line a crash cut short
// is ended first, so data starts a line of its own.
func (m *Manager) appendPrivate(root, dir, path string, data []byte) (int64, error) {
	return appendHistory(m.store.Records(), root, dir, path, data)
}

func appendHistory(r *store.Records, root, dir, path string, data []byte) (int64, error) {
	if r != nil {
		return r.Append(path, data)
	}
	return appendPrivate(root, dir, path, data)
}
func appendPrivate(root, dir, path string, data []byte) (int64, error) {
	if err := privateDirs(root, dir); err != nil {
		return 0, err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_APPEND|os.O_CREATE, 0o600) // #nosec G304 -- UAM's own directory and file name.
	if err != nil {
		return 0, err
	}
	last := []byte{'\n'}
	if info, statErr := f.Stat(); statErr != nil {
		err = statErr
	} else if info.Size() > 0 {
		_, err = f.ReadAt(last, info.Size()-1)
	}
	if err == nil && last[0] != '\n' {
		data = append([]byte{'\n'}, data...)
	}
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	var size int64
	if err == nil {
		var info os.FileInfo
		if info, err = f.Stat(); err == nil {
			size = info.Size()
		}
	}
	return size, errors.Join(err, f.Close())
}

// compactTurnTodos rewrites path with the last record of each turn the
// Task still holds a timing for, newest first until keptTurnTodosBytes,
// in the turns' order.
func compactTurnTodos(records *store.Records, path string, timings []TurnTiming) error {
	return compactTurnRecords(records, path, timings, keptTurnTodosBytes, ".turn-todos-*")
}

// Both turn snapshot files bind records by timing_id and keep only held turns.
func compactTurnRecords(records *store.Records, path string, timings []TurnTiming, limit int, pattern string) error {
	data, err := records.Read(path) // #nosec G304 -- UAM's own file.
	if err != nil {
		return err
	}
	last := map[string][]byte{}
	for line := range bytes.Lines(data) {
		var r struct {
			TimingID string `json:"timing_id"`
		}
		if bytes.HasSuffix(line, []byte("\n")) && json.Unmarshal(line, &r) == nil {
			last[r.TimingID] = line
		}
	}
	var kept [][]byte
	size := 0
	for _, t := range slices.Backward(timings) {
		line, ok := last[t.ID]
		if !ok {
			continue
		}
		if size+len(line) > limit {
			break
		}
		size += len(line)
		kept = append(kept, line)
	}
	slices.Reverse(kept)
	return records.Write(path, pattern, bytes.Join(kept, nil))
}

// TurnTodos returns the todo list as the turn timingID of Task id left it.
// It reads settled and archived Tasks alike, and changes nothing.
func (m *Manager) TurnTodos(id, timingID string) (TurnTodos, error) {
	s, err := m.lookup(id)
	if err != nil {
		return TurnTodos{}, err
	}
	m.mu.Lock()
	held := slices.ContainsFunc(s.turn.timings, func(t TurnTiming) bool { return t.ID == timingID })
	i := slices.IndexFunc(s.todos.unsaved, func(r TurnTodos) bool { return r.TimingID == timingID })
	var queued TurnTodos
	if i >= 0 {
		queued = s.todos.unsaved[i]
	}
	path := filepath.Join(m.taskUploadDir(s.id), turnTodosFile)
	m.mu.Unlock()
	switch {
	case !held:
	case i >= 0:
		return queued, nil
	default:
		if rec, ok := m.readTurnTodos(path, timingID); ok {
			return rec, nil
		}
	}
	return TurnTodos{}, newError(http.StatusNotFound, "no todo list was kept for that turn")
}

// readTurnTodos scans path for timingID's records: the last whole one
// wins.
func (m *Manager) readTurnTodos(path, timingID string) (TurnTodos, bool) {
	f, err := m.store.Records().Open(path) // #nosec G304 -- UAM's own file.
	if err != nil {
		return TurnTodos{}, false
	}
	defer func() { _ = f.Close() }()
	key, _ := json.Marshal(timingID)
	prefix := append([]byte(`{"timing_id":`), key...)
	var rec TurnTodos
	found := false
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, maxTurnTodosLine)
	for sc.Scan() {
		var r TurnTodos
		if bytes.HasPrefix(sc.Bytes(), prefix) && json.Unmarshal(sc.Bytes(), &r) == nil {
			rec, found = r, true
		}
	}
	return rec, found
}

func (s *Server) handleTurnTodos(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.TurnTodos(r.PathValue("id"), r.PathValue("timing_id")))
}

// TodoHistory returns every todo list kept for Task id: the live list, or
// the last one written when the conversation is closed, and the last
// record of each turn the Task still holds that changed the list, queued
// ones included, in the turns' order. It reads settled and archived Tasks
// alike, and changes nothing.
func (m *Manager) TodoHistory(id string) (TodoHistory, error) {
	s, err := m.lookup(id)
	if err != nil {
		return TodoHistory{}, err
	}
	m.mu.Lock()
	timings := slices.Clone(s.turn.timings)
	queued := slices.Clone(s.todos.unsaved)
	live := s.turn.activity.Todos
	dir := m.taskUploadDir(s.id)
	m.mu.Unlock()
	last := m.readAllTurnTodos(filepath.Join(dir, turnTodosFile))
	for _, r := range queued {
		last[r.TimingID] = r
	}
	h := TodoHistory{Turns: []TurnTodos{}}
	for _, t := range timings {
		if r, ok := last[t.ID]; ok {
			h.Turns = append(h.Turns, r)
		}
	}
	if live.Known {
		h.Live = &live
	} else if data, err := m.store.Records().Read(filepath.Join(dir, todosFile)); err == nil { // #nosec G304 -- UAM's own file.
		var v TodoView
		if json.Unmarshal(data, &v) == nil && v.Known {
			h.Live = &v
		}
	}
	return h, nil
}

// readAllTurnTodos reads path's last whole record of each turn.
func (m *Manager) readAllTurnTodos(path string) map[string]TurnTodos {
	last := map[string]TurnTodos{}
	f, err := m.store.Records().Open(path) // #nosec G304 -- UAM's own file.
	if err != nil {
		return last
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, maxTurnTodosLine)
	for sc.Scan() {
		var r TurnTodos
		if json.Unmarshal(sc.Bytes(), &r) == nil && r.TimingID != "" {
			last[r.TimingID] = r
		}
	}
	return last
}

func (s *Server) handleTodoHistory(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.TodoHistory(r.PathValue("id")))
}
