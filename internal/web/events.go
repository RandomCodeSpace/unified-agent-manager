package web

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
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
	// Task that tab shows while it is visible ("" otherwise); visible is set
	// also while it shows none. All guarded by Manager.mu (notePage,
	// SetViewing).
	page    string
	viewing string
	visible bool
	// stream names the stream for POST /api/events/watch, "" when its
	// browser did not ask for one; order is the newest watch it applied.
	// Both guarded by Manager.mu, as is session once the stream is named.
	stream string
	order  uint64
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
	// Doing is what each Thread at work does now, by its ID (doing.go).
	Doing map[string]Doing `json:"doing"`
	// Sessions are written by encodeFrame through summaries' cache, as
	// "sessions", the payload's first member.
	Sessions  []SessionSummary `json:"-"`
	summaries *summaryJSON
	Session   *SessionDetail `json:"session"`
	// SaveError is why saving the Threads failed, until a save succeeds.
	SaveError string `json:"save_error,omitempty"`
	// Unreadable counts the saved entries of a newer version that this one
	// keeps but cannot use, such as "1 routine and 2 custom models".
	Unreadable string `json:"unreadable,omitempty"`
	// DiskLow is the disk that is nearly full, until there is space.
	DiskLow *DiskLow `json:"disk_low,omitempty"`
	// NextRuns are the routines' coming runs, soonest first.
	NextRuns []routines.NextRun `json:"next_runs,omitempty"`
	// Stream names this stream for POST /api/events/watch; absent unless
	// the stream was opened with watch=1.
	Stream string `json:"stream,omitempty"`
}

// threadEvent is the detail of the Thread a stream follows after POST
// /api/events/watch: a snapshot's session part, with its seq, the
// workspace state the stream already carries left out. Session is null for
// none.
type threadEvent struct {
	Seq            uint64 `json:"seq"`
	Representation string `json:"representation,omitempty"`
	Epoch          string `json:"epoch,omitempty"`
	DetailStream   bool   `json:"detail_stream,omitempty"`
	Session        any    `json:"session"`
}

type modelCallsEvent struct {
	Seq        uint64     `json:"seq"`
	ModelCalls ModelCalls `json:"model_calls"`
}

type saveStatusEvent struct {
	Seq       uint64 `json:"seq"`
	SaveError string `json:"save_error,omitempty"`
}

// providersEvent tells a browser to read GET /api/meta again: a provider is
// Starting, or has answered.
type providersEvent struct {
	Seq uint64 `json:"seq"`
}

type diskStatusEvent struct {
	Seq     uint64   `json:"seq"`
	DiskLow *DiskLow `json:"disk_low,omitempty"`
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
	// Replaced: the items are text a retry streams again, not old history
	// that was let go.
	Replaced bool `json:"replaced,omitempty"`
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
	return m.subscribeStream(sessionID, "", toolDeltas, recentHistory, compact)
}

// subscribeStream is subscribeView for a stream named stream ("" for none),
// which Watch can point at another Thread.
func (m *Manager) subscribeStream(sessionID, stream string, toolDeltas, recentHistory, compact bool) (*Subscriber, []byte, error) {
	sub, payload, err := m.captureSubscription(sessionID, stream, toolDeltas, recentHistory, compact)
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
func (m *Manager) captureSubscription(sessionID, stream string, toolDeltas, recentHistory, compact bool) (*Subscriber, any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, nil, errShuttingDown
	}
	m.refreshBranchesLaterLocked()
	var detail any
	if sessionID != "" {
		s := m.sessions[sessionID]
		if s == nil {
			return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
		}
		detail = m.streamDetailLocked(s, recentHistory, compact)
	}
	snapshot := snapshotEvent{Seq: m.seq, Projects: m.projectsLocked(), Settings: snapshotSettings(m.settings), Usage: m.accountUsageLocked(), ModelCalls: m.modelCallsLocked(), Doing: m.doingLocked(), Sessions: m.summariesLocked(), summaries: &m.summaryJSON, SaveError: m.saveError, Unreadable: m.store.Unreadable(), DiskLow: m.diskLow, NextRuns: m.nextRuns, Stream: stream}
	for i := range snapshot.Sessions {
		snapshot.Sessions[i] = snapshotSummary(snapshot.Sessions[i])
	}
	var payload any = snapshot
	if compact {
		d, _ := detail.(*compactSessionDetail)
		payload = struct {
			snapshotEvent
			Representation string                `json:"representation"`
			Epoch          string                `json:"epoch"`
			DetailStream   bool                  `json:"detail_stream"`
			Session        *compactSessionDetail `json:"session"`
		}{snapshot, compactRepresentation, m.epoch, true, d}
	} else if detail != nil {
		snapshot.Session = detail.(*SessionDetail)
		payload = snapshot
	}
	sub := &Subscriber{session: sessionID, stream: stream, compact: compact, toolDeltas: toolDeltas, recentHistory: recentHistory, ch: make(chan []byte, subscriberQueue), gone: make(chan struct{})}
	m.addSubLocked(sub)
	return sub, payload, nil
}

// streamDetailLocked views s for a stream and returns its detail as the
// stream's snapshot carries it, owning its mutable fields: a
// *compactSessionDetail when compact, a *SessionDetail otherwise.
func (m *Manager) streamDetailLocked(s *webSession, recentHistory, compact bool) any {
	m.viewHistoryLocked(s)
	if compact {
		d := snapshotCompactDetail(m.compactDetailLocked(s, m.detailControlsLocked(s)))
		return &d
	}
	d := m.detailLocked(s)
	if recentHistory {
		d = recentDetail(d)
	}
	d = snapshotDetail(d)
	return &d
}

// Watch points the stream named stream at Thread id ("" for none) and
// queues that Thread's detail on it as a thread frame, in order with the
// stream's other frames. From then on the stream carries the Thread's
// events in place of the one it followed; the workspace state it already
// carries is not sent again. A watch whose order is not above the newest the
// stream applied came late, after a newer one, and changes nothing.
func (m *Manager) Watch(stream, id string, order uint64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return errShuttingDown
	}
	var sub *Subscriber
	for candidate := range m.subs {
		if stream != "" && candidate.stream == stream {
			sub = candidate
			break
		}
	}
	if sub == nil {
		return newError(http.StatusGone, "event stream ended")
	}
	var s *webSession
	if id != "" {
		if s = m.sessions[id]; s == nil {
			return newError(http.StatusNotFound, msgSessionNotFound)
		}
	}
	if order <= sub.order {
		return nil
	}
	sub.order = order
	m.leaveSessionLocked(sub)
	sub.session = id
	m.addSubLocked(sub)
	event := threadEvent{Seq: m.seq}
	if sub.compact {
		event.Representation, event.Epoch, event.DetailStream = compactRepresentation, m.epoch, true
	}
	if s != nil {
		event.Session = m.streamDetailLocked(s, sub.recentHistory, sub.compact)
	}
	frame, err := encodeFrame("thread", event)
	if err != nil {
		m.dropLocked(sub)
		return err
	}
	m.queueLocked(sub, frame)
	return nil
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
	m.leaveSessionLocked(sub)
	close(sub.gone)
}

// leaveSessionLocked takes sub off the viewers of the session it follows.
func (m *Manager) leaveSessionLocked(sub *Subscriber) {
	if set := m.sessionSubs[sub.session]; set != nil {
		delete(set, sub)
		if len(set) == 0 {
			delete(m.sessionSubs, sub.session)
			m.dropFilesMarksLocked()
		}
	}
	// The idle close counts from when the last viewer left.
	if s := m.sessions[sub.session]; s != nil {
		s.activeAt = m.now()
		if !s.history.recordOnly {
			m.releaseClosedHistoryLocked(s)
		}
	}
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
		m.logLater(slog.LevelWarn, "encode web event failed", "event", event, "error", err)
		return
	}
	for sub := range subs {
		if accepts != nil && !accepts(sub) {
			continue
		}
		m.queueLocked(sub, frame)
	}
}

// queueLocked queues frame for sub without blocking, dropping a subscriber
// that cannot keep up.
func (m *Manager) queueLocked(sub *Subscriber, frame []byte) {
	if sub.queued.Load()+int64(len(frame)) > int64(subscriberBytes) {
		m.dropLocked(sub)
		return
	}
	select {
	case sub.ch <- frame:
		sub.queued.Add(int64(len(frame)))
	default:
		m.dropLocked(sub)
	}
}

// handleEvents streams events. The stream only observes: it ending, for any
// reason, has no effect on providers.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	// The cross-origin check in ServeHTTP skips GET, so the event streams
	// check the request origin here, as the event socket does.
	if otherOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	id := r.URL.Query().Get("session")
	if id != "" {
		if err := s.m.View(r.Context(), id); err != nil {
			writeFailure(w, err)
			return
		}
		s.m.checkBranchLinkSoon(id)
	}
	// watch=1 names the stream, so POST /api/events/watch can point it at
	// another Thread without the workspace state being sent again.
	var stream string
	if r.URL.Query().Get("watch") == "1" {
		stream = rand.Text()
	}
	sub, snapshot, err := s.m.subscribeStream(id, stream, r.URL.Query().Get("tool_output") == "delta", r.URL.Query().Get("history") == "recent", r.URL.Query().Get("view") == compactRepresentation)
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer s.m.Unsubscribe(sub)
	if page := r.URL.Query().Get("page"); validPageID(page) {
		s.m.notePage(sub, page)
	}
	if signInEnded(w, r) {
		return
	}
	rc := http.NewResponseController(w)
	h := w.Header()
	h.Set(headerContentType, "text/event-stream")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	write := func(frame []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(streamWriteWait))
		if _, err := w.Write(frame); err != nil { // #nosec G705 -- text/event-stream contains JSON-escaped data and fixed event names, never HTML.
			return false
		}
		return rc.Flush() == nil
	}
	if !write(append([]byte("retry: 2000\n\n"), snapshot...)) {
		return
	}
	s.streamEvents(r.Context(), sub, write)
}

// handleWatch is POST /api/events/watch with {"stream","session","order"}:
// the event stream named stream (its snapshot's "stream") follows Thread
// session from now on, none for "", and sends its detail as a thread frame.
// order rises with each watch a page sends, so a late one changes nothing.
func (s *Server) handleWatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stream  string `json:"stream"`
		Session string `json:"session"`
		Order   uint64 `json:"order"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if !validPageID(body.Stream) || body.Order == 0 {
		writeError(w, http.StatusBadRequest, "invalid stream or order")
		return
	}
	if body.Session != "" {
		if err := s.m.ViewWatch(r.Context(), body.Session); err != nil {
			writeFailure(w, err)
			return
		}
		s.m.checkBranchLinkSoon(body.Session)
	}
	if err := s.m.Watch(body.Stream, body.Session, body.Order); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// keepAliveFrame is the heartbeat of the main and detail streams.
var keepAliveFrame = feature.KeepAliveFrame

// streamEvents sends queued updates and heartbeats after the handler has sent
// its initial frames. The handler remains responsible for unsubscribing.
func (s *Server) streamEvents(ctx context.Context, sub *Subscriber, write func([]byte) bool) {
	ticker := time.NewTicker(s.heartbeat)
	defer ticker.Stop()
	var pending []byte
	for {
		// A continuously refilled queue must still honor cancellation and
		// heartbeats, including when a byte-boundary frame is held for later.
		select {
		case <-ctx.Done():
			return
		case <-sub.Gone():
			return
		case <-ticker.C:
			if !write(keepAliveFrame) {
				return
			}
		default:
		}
		frame := pending
		if frame == nil {
			select {
			case <-ctx.Done():
				return
			case <-sub.Gone():
				return
			case frame = <-sub.Frames():
			case <-ticker.C:
				if !write(keepAliveFrame) {
					return
				}
				continue
			}
		}
		frame, pending = drainStreamFrames(sub, frame)
		if !write(frame) {
			return
		}
	}
}

// Drain only frames already queued, without a timer or changes to their SSE
// encoding. Oversized individual frames remain valid and are written alone.
func drainStreamFrames(sub *Subscriber, first []byte) (batch, pending []byte) {
	const maxFrames, maxBytes = 32, 64 << 10
	batch = first
	sub.Sent(first)
	for count := 1; count < maxFrames && len(batch) < maxBytes; count++ {
		select {
		case next := <-sub.Frames():
			if len(next) > maxBytes-len(batch) {
				return batch, next // still counted as queued until the next write
			}
			if count == 1 {
				// Encoded frames are shared by subscribers. Own the batch's
				// backing array before appending, even if first has spare capacity.
				capacity := max(len(first)+len(next), min(maxBytes, maxFrames*len(first)))
				batch = append(make([]byte, 0, capacity), first...)
			}
			batch = append(batch, next...)
			sub.Sent(next)
		default:
			return batch, nil
		}
	}
	return batch, nil
}
