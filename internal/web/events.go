package web

import (
	"encoding/json"
	"net/http"
	"sync/atomic"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Subscriber bounds. A browser that cannot keep up is disconnected and
// resynchronizes from a fresh snapshot when it reconnects; the provider side
// never waits for it and its backlog never grows past these limits.
const subscriberQueue = 256

var subscriberBytes = 32 << 20

// Subscriber is one event-stream connection. It only observes: dropping it
// never affects providers.
type Subscriber struct {
	session       string
	compact       bool
	detail        bool
	agent         string
	bodies        map[string]bool
	toolDeltas    bool // opted in to tool_output frames; older clients receive full items
	recentHistory bool // snapshots and history frames contain only the newest page
	ch            chan []byte
	queued        atomic.Int64
	gone          chan struct{}
	dropped       bool // guarded by Manager.mu
	// page names the browser tab the stream belongs to, and viewing the
	// Task that tab shows while it is visible ("" otherwise); both guarded
	// by Manager.mu (notePage, SetViewing).
	page    string
	viewing string
}

// Frames returns the queue of encoded events for this subscriber.
func (s *Subscriber) Frames() <-chan []byte { return s.ch }

// Gone is closed when the subscriber was dropped (queue overflow or service
// shutdown).
func (s *Subscriber) Gone() <-chan struct{} { return s.gone }

// Sent records that one queued frame was written.
func (s *Subscriber) Sent(frame []byte) { s.queued.Add(-int64(len(frame))) }

type snapshotEvent struct {
	Seq        uint64       `json:"seq"`
	Projects   []Project    `json:"projects"`
	Settings   Settings     `json:"settings"`
	Usage      AccountUsage `json:"usage"`
	ModelCalls ModelCalls   `json:"model_calls"`
	// Sessions are written by encodeFrame through summaries' cache, as
	// "sessions", the payload's first member.
	Sessions  []SessionSummary `json:"-"`
	summaries *summaryJSON
	Session   *SessionDetail `json:"session"`
	// MessagePairs are the pairs of Threads that message each other
	// (messages.go).
	MessagePairs []store.WebMessagePair `json:"message_pairs"`
	// MessageOutcomes are the messages dropped pairs did not deliver.
	MessageOutcomes []store.WebPeerMessage `json:"message_outcomes"`
	// SaveError is why saving the Threads failed, until a save succeeds.
	SaveError string `json:"save_error,omitempty"`
}

type modelCallsEvent struct {
	Seq        uint64     `json:"seq"`
	ModelCalls ModelCalls `json:"model_calls"`
}

type saveStatusEvent struct {
	Seq       uint64 `json:"seq"`
	SaveError string `json:"save_error,omitempty"`
}

type usageEvent struct {
	Seq   uint64       `json:"seq"`
	Usage AccountUsage `json:"usage"`
}

type settingsEvent struct {
	Seq      uint64   `json:"seq"`
	Settings Settings `json:"settings"`
}

type sessionEvent struct {
	Seq     uint64         `json:"seq"`
	Session SessionSummary `json:"session"`
}

type sessionRemovedEvent struct {
	Seq       uint64 `json:"seq"`
	SessionID string `json:"session_id"`
}

type projectEvent struct {
	Seq     uint64  `json:"seq"`
	Project Project `json:"project"`
}

type projectRemovedEvent struct {
	Seq       uint64 `json:"seq"`
	ProjectID string `json:"project_id"`
}

// itemEvent and deltaEvent carry agent_id for subagent items so a browser
// can route them without looking inside the item.
type itemEvent struct {
	Seq       uint64        `json:"seq"`
	SessionID string        `json:"session_id"`
	AgentID   string        `json:"agent_id,omitempty"`
	Item      agentapi.Item `json:"item"`
	Append    bool          `json:"append,omitempty"` // new item, rather than an update to an unloaded older item
}

type deltaEvent struct {
	Seq       uint64            `json:"seq"`
	SessionID string            `json:"session_id"`
	AgentID   string            `json:"agent_id,omitempty"`
	ItemID    string            `json:"item_id"`
	Kind      agentapi.ItemKind `json:"kind"`
	Text      string            `json:"text"`
}

type toolOutputEvent struct {
	Seq       uint64 `json:"seq"`
	SessionID string `json:"session_id"`
	AgentID   string `json:"agent_id,omitempty"`
	ItemID    string `json:"item_id"`
	Text      string `json:"text"`
}

type trimmedItem struct {
	ID      string `json:"id"`
	AgentID string `json:"agent_id,omitempty"`
}

type itemsTrimmedEvent struct {
	Seq       uint64        `json:"seq"`
	SessionID string        `json:"session_id"`
	Items     []trimmedItem `json:"items"`
}

type subagentEvent struct {
	Seq       uint64            `json:"seq"`
	SessionID string            `json:"session_id"`
	Subagent  agentapi.Subagent `json:"subagent"`
}

type steeredPeerEvent struct {
	Seq       uint64            `json:"seq"`
	SessionID string            `json:"session_id"`
	Peer      store.SteeredPeer `json:"peer"`
	Evicted   string            `json:"evicted,omitempty"`
}

type childThreadEvent struct {
	Seq       uint64               `json:"seq"`
	SessionID string               `json:"session_id"`
	Thread    store.WebChildThread `json:"thread"`
	Evicted   string               `json:"evicted,omitempty"`
}

type turnTimingEvent struct {
	Seq        uint64     `json:"seq"`
	SessionID  string     `json:"session_id"`
	TurnTiming TurnTiming `json:"turn_timing"`
}

type backgroundTasksEvent struct {
	Seq             uint64                   `json:"seq"`
	SessionID       string                   `json:"session_id"`
	BackgroundTasks agentapi.BackgroundTasks `json:"background_tasks"`
}

// schedulesEvent replaces the Task's native schedules; null releases them.
type schedulesEvent struct {
	Seq       uint64                     `json:"seq"`
	SessionID string                     `json:"session_id"`
	Schedules *agentapi.ScheduleSnapshot `json:"schedules"`
}

type mcpStatusEvent struct {
	Seq       uint64                     `json:"seq"`
	SessionID string                     `json:"session_id"`
	MCPStatus agentapi.MCPStatusSnapshot `json:"mcp_status"`
}

type turnActivityEvent struct {
	Seq          uint64       `json:"seq"`
	SessionID    string       `json:"session_id"`
	TurnActivity TurnActivity `json:"turn_activity"`
}

type interactionEvent struct {
	Seq         uint64               `json:"seq"`
	SessionID   string               `json:"session_id"`
	Interaction agentapi.Interaction `json:"interaction"`
}

type submissionEvent struct {
	Seq        uint64     `json:"seq"`
	SessionID  string     `json:"session_id"`
	Submission Submission `json:"submission"`
}

// historyEvent reports a Task's transcript state. Items (main agent) and
// Subagents replace what the browser shows; subagent items are fetched per
// subagent as usual.
type historyEvent struct {
	Seq           uint64              `json:"seq"`
	SessionID     string              `json:"session_id"`
	History       string              `json:"history"`
	HistoryReason string              `json:"history_reason,omitempty"`
	Truncated     bool                `json:"history_truncated"`
	Items         []agentapi.Item     `json:"items"`
	Subagents     []agentapi.Subagent `json:"subagents"`
	Before        *string             `json:"history_before,omitempty"`
}

type queueEvent struct {
	Seq       uint64         `json:"seq"`
	SessionID string         `json:"session_id"`
	Queue     []QueuedPrompt `json:"queue"`
	Paused    bool           `json:"paused"`
}

// appendSessions appends the snapshot's sessions, reusing the encodings of
// those unchanged since an earlier snapshot, with room for reserve more bytes.
func (e snapshotEvent) appendSessions(dst []byte, reserve int) ([]byte, error) {
	if e.summaries == nil {
		raw, err := json.Marshal(e.Sessions)
		return append(dst, raw...), err
	}
	return e.summaries.appendJSON(dst, e.Sessions, reserve)
}

func encodeFrame(event string, payload any) ([]byte, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	frame := []byte("event: ")
	frame = append(frame, event...)
	frame = append(frame, "\ndata: "...)
	// A snapshot, compact ones embedding it, is an object: its sessions go
	// first, spliced in, as json.Marshal would revalidate them.
	if snapshot, ok := payload.(interface {
		appendSessions([]byte, int) ([]byte, error)
	}); ok && len(data) >= 2 && data[0] == '{' {
		frame = append(frame, `{"sessions":`...)
		if frame, err = snapshot.appendSessions(frame, len(data)+3); err != nil {
			return nil, err
		}
		if data = data[1:]; data[0] != '}' {
			frame = append(frame, ',')
		}
	}
	frame = append(frame, data...)
	frame = append(frame, "\n\n"...)
	return frame, nil
}

// Subscribe registers a subscriber and returns it with its snapshot frame.
// Registration and snapshot capture happen under one lock, so the subscriber sees
// every later event exactly once and nothing between the two. Subscribing to
// a session views it, as Detail does.
func (m *Manager) Subscribe(sessionID string) (*Subscriber, []byte, error) {
	return m.subscribe(sessionID, false)
}

func (m *Manager) subscribe(sessionID string, toolDeltas bool) (*Subscriber, []byte, error) {
	return m.subscribeHistory(sessionID, toolDeltas, false)
}

func (m *Manager) subscribeHistory(sessionID string, toolDeltas, recentHistory bool) (*Subscriber, []byte, error) {
	return m.subscribeView(sessionID, toolDeltas, recentHistory, false)
}

func (m *Manager) subscribeView(sessionID string, toolDeltas, recentHistory, compact bool) (*Subscriber, []byte, error) {
	sub, payload, err := m.captureSubscription(sessionID, toolDeltas, recentHistory, compact)
	if err != nil {
		return nil, nil, err
	}
	frame, err := encodeFrame("snapshot", payload)
	if err != nil {
		m.Unsubscribe(sub)
		return nil, nil, err
	}
	return sub, frame, nil
}

// Capture and register together so every later event is queued after the
// snapshot's sequence. The payload owns its mutable fields before encoding.
func (m *Manager) captureSubscription(sessionID string, toolDeltas, recentHistory, compact bool) (*Subscriber, any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, nil, errShuttingDown
	}
	m.refreshBranchesLaterLocked()
	var detail *SessionDetail
	if sessionID != "" {
		s := m.sessions[sessionID]
		if s == nil {
			return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
		}
		m.viewHistoryLocked(s)
		if s.unseenEnd && s.stage == StageActive {
			// Read now, across a restart too; opening is not Task activity,
			// so updated_at stays. Only an active Task counts, so viewing a
			// settled or archived one writes nothing.
			m.dirty[s.id] = struct{}{}
		}
		s.unseenEnd = false
		m.recordAttentionLocked()
		var d SessionDetail
		switch {
		case compact:
			d = m.detailControlsLocked(s)
		case recentHistory:
			d = recentDetail(m.detailLocked(s))
		default:
			d = m.detailLocked(s)
		}
		detail = &d
	}
	snapshot := snapshotEvent{Seq: m.seq, Projects: m.projectsLocked(), Settings: snapshotSettings(m.settings), Usage: m.accountUsageLocked(), ModelCalls: m.modelCallsLocked(), Sessions: m.summariesLocked(), summaries: &m.summaryJSON, MessagePairs: m.pairListLocked(), MessageOutcomes: m.outcomeListLocked(), SaveError: m.saveError}
	for i := range snapshot.Sessions {
		snapshot.Sessions[i] = snapshotSummary(snapshot.Sessions[i])
	}
	var payload any = snapshot
	if compact {
		var d *compactSessionDetail
		if detail != nil {
			projected := m.compactDetailLocked(m.sessions[sessionID], *detail)
			projected = snapshotCompactDetail(projected)
			d = &projected
		}
		payload = struct {
			snapshotEvent
			Representation string                `json:"representation"`
			Epoch          string                `json:"epoch"`
			DetailStream   bool                  `json:"detail_stream"`
			Session        *compactSessionDetail `json:"session"`
		}{snapshot, compactRepresentation, m.epoch, true, d}
	} else if detail != nil {
		d := snapshotDetail(*detail)
		snapshot.Session = &d
		payload = snapshot
	}
	sub := &Subscriber{session: sessionID, compact: compact, toolDeltas: toolDeltas, recentHistory: recentHistory, ch: make(chan []byte, subscriberQueue), gone: make(chan struct{})}
	m.addSubLocked(sub)
	return sub, payload, nil
}

// refreshBranchesLaterLocked re-reads stale Project branches without making
// a subscription wait for git; at most one such read runs, and what changed
// reaches the browsers as project and session events.
func (m *Manager) refreshBranchesLaterLocked() {
	if m.branchRefreshing {
		return
	}
	m.branchRefreshing = true
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		m.refreshBranches(m.ctx, false)
		m.mu.Lock()
		m.branchRefreshing = false
		m.mu.Unlock()
	}()
}

func (m *Manager) addSubLocked(sub *Subscriber) {
	m.subs[sub] = struct{}{}
	if m.sessionSubs == nil {
		m.sessionSubs = map[string]map[*Subscriber]struct{}{}
	}
	if m.sessionSubs[sub.session] == nil {
		m.sessionSubs[sub.session] = map[*Subscriber]struct{}{}
	}
	m.sessionSubs[sub.session][sub] = struct{}{}
}

// Unsubscribe removes a subscriber (its viewer left). It has no effect on
// the provider side.
func (m *Manager) Unsubscribe(sub *Subscriber) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.dropLocked(sub)
}

// DropSubscribers disconnects every event stream, for server shutdown.
func (m *Manager) DropSubscribers() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for sub := range m.subs {
		m.dropLocked(sub)
	}
}

func (m *Manager) dropLocked(sub *Subscriber) {
	if sub == nil || sub.dropped {
		return
	}
	sub.dropped = true
	delete(m.subs, sub)
	if set := m.sessionSubs[sub.session]; set != nil {
		delete(set, sub)
		if len(set) == 0 {
			delete(m.sessionSubs, sub.session)
		}
	}
	// The idle close counts from when the last viewer left.
	if s := m.sessions[sub.session]; s != nil {
		s.activeAt = m.now()
		if !s.historyRead {
			m.releaseClosedHistoryLocked(s)
		}
	}
	close(sub.gone)
}

// broadcastLocked assigns the next sequence number and queues the event for
// matching subscribers without blocking. sessionID "" reaches everyone;
// otherwise only subscribers of that session. The payload is built and
// encoded only when someone will receive it.
func (m *Manager) broadcastLocked(event, sessionID string, build func(seq uint64) any) {
	m.broadcastFilteredLocked(event, sessionID, func(sub *Subscriber) bool { return !sub.detail }, build)
}

// A negotiated frame can have a legacy equivalent. Each uses the same global
// sequence counter; gaps are allowed, and snapshots still cover both.
func (m *Manager) broadcastFilteredLocked(event, sessionID string, accepts func(*Subscriber) bool, build func(seq uint64) any) {
	m.seq++
	if event == "session" || event == "session_removed" {
		m.recordAttentionLocked()
	}
	subs := m.subs
	if sessionID != "" {
		subs = m.sessionSubs[sessionID]
	}
	targets := 0
	for sub := range subs {
		if accepts == nil || accepts(sub) {
			targets++
		}
	}
	if targets == 0 {
		return
	}
	frame, err := encodeFrame(event, build(m.seq))
	if err != nil {
		log.Warn("encode web event failed", "event", event, "error", err)
		return
	}
	for sub := range subs {
		if accepts != nil && !accepts(sub) {
			continue
		}
		if sub.queued.Load()+int64(len(frame)) > int64(subscriberBytes) {
			m.dropLocked(sub)
			continue
		}
		select {
		case sub.ch <- frame:
			sub.queued.Add(int64(len(frame)))
		default:
			m.dropLocked(sub)
		}
	}
}
