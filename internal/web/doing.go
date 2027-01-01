package web

import (
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// doingDelay is the least time between two doing frames, for all Threads
// together: a page with many Threads at work gets no more of them than a page
// with one. Tests shorten it.
var doingDelay = 2 * time.Second

// Doing is what a Thread does now, for its row in the list: the step of its
// phase, and how far its todo list is. A request that waits for the owner is
// the summary's Ask.
type Doing struct {
	// Kind, By, Tool and Detail are those of Phase; Kind is "" while the
	// Thread has no step to name. By is also PhaseBySubagent in a turn whose
	// only model calls are its subagents'.
	Kind   string           `json:"kind,omitempty"`
	By     string           `json:"by,omitempty"`
	Tool   string           `json:"tool,omitempty"`
	Detail string           `json:"detail,omitempty"`
	Todos  store.TodoCounts `json:"todos,omitzero"`
}

type doingEvent struct {
	Seq   uint64           `json:"seq"`
	Doing map[string]Doing `json:"doing"`
}

func doingOf(a TurnActivity) (d Doing) {
	d.Todos = a.Todos.Counts
	if p := a.Phase; p != nil && p.Kind != PhaseWaiting {
		d.Kind, d.By, d.Tool, d.Detail = p.Kind, p.By, p.Tool, p.Detail
		if d.By == "" && p.Kind == PhaseModel && p.Calls == p.Subagents {
			d.By = PhaseBySubagent
		}
	}
	return d
}

// doingLocked is what each Thread at work does now, by its ID.
func (m *Manager) doingLocked() map[string]Doing {
	all := map[string]Doing{}
	for id, s := range m.sessions {
		if d := doingOf(s.turn.activity); d != (Doing{}) && turnRunning(s.state()) {
			all[id] = d
		}
	}
	return all
}

// kickDoingLocked sends a doing frame doingDelay after the last one, once for
// any number of changes meanwhile.
func (m *Manager) kickDoingLocked() {
	if m.doing.timer == nil {
		m.doing.timer = time.AfterFunc(max(doingDelay-time.Since(m.doing.sent), doingDelay/20), m.flushDoing)
	}
}

// flushDoing sends what the Threads do now, even when it equals the last
// frame: a snapshot taken meanwhile may have said something else.
func (m *Manager) flushDoing() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.doing.timer, m.doing.sent = nil, time.Now()
	next := m.doingLocked()
	m.broadcastLocked("doing", "", func(seq uint64) any { return doingEvent{Seq: seq, Doing: next} })
}
