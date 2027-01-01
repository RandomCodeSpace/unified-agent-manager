package web

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const maxDetailBodies = 8
const maxDetailWindowItems = 150
const maxDetailWindowBytes = 4 << 20

const msgInvalidBodyRef = "invalid body reference"

type bodyRef [2]string

type detailBarrier struct {
	Seq       uint64 `json:"seq"`
	Epoch     string `json:"epoch"`
	SessionID string `json:"session_id"`
}
type itemBody struct {
	detailBarrier
	AgentID string        `json:"agent_id"`
	Item    agentapi.Item `json:"item"`
}

// bodyNotice says of one body that it is gone, or that the browser has it.
type bodyNotice struct {
	detailBarrier
	AgentID string `json:"agent_id"`
	ItemID  string `json:"item_id"`
}
type bodyDeltaEvent struct {
	detailBarrier
	AgentID string            `json:"agent_id"`
	ItemID  string            `json:"item_id"`
	Kind    agentapi.ItemKind `json:"kind"`
	Text    string            `json:"text"`
}
type detailSnapshot struct {
	detailBarrier
	AgentID          string           `json:"agent_id,omitempty"`
	Subagent         *compactSubagent `json:"subagent,omitempty"`
	Items            []compactItem    `json:"items,omitempty"`
	Before           *string          `json:"before,omitempty"`
	HistoryTruncated bool             `json:"history_truncated,omitempty"`
	After            *string          `json:"after,omitempty"`
	Range            bool             `json:"range,omitempty"`
	RangeReset       bool             `json:"range_reset,omitempty"`
	Archive          bool             `json:"archive,omitempty"`
}
type detailPage struct {
	detailBarrier
	AgentID string        `json:"agent_id"`
	Items   []compactItem `json:"items"`
	Before  string        `json:"before"`
	After   string        `json:"after"`
	Scope   string        `json:"scope,omitempty"`
	Archive bool          `json:"archive,omitempty"`
}

type initialDetailFrame struct {
	event   string
	payload any
	// fallback is sent instead of a payload too large for one frame.
	fallback any
}

func cloneBody(it agentapi.Item) agentapi.Item {
	if it.SubagentMessage != nil {
		from := *it.SubagentMessage
		it.SubagentMessage = &from
	}
	if it.Completion != nil {
		c := *it.Completion
		if c.Blocker != nil {
			b := *c.Blocker
			c.Blocker = &b
		}
		it.Completion = &c
	}
	if it.Tool != nil {
		t := *it.Tool
		t.FileEdits = slices.Clone(it.Tool.FileEdits)
		it.Tool = &t
	}
	it.Images = slices.Clone(it.Images)
	it.Attachments = slices.Clone(it.Attachments)
	return it
}
func validDetailID(id string, empty bool) bool {
	return (empty || id != "") && len(id) <= 4096 && utf8.ValidString(id) && !strings.ContainsFunc(id, unicode.IsControl)
}
func parseDetailInterest(r *http.Request) (string, string, []bodyRef, error) {
	q := r.URL.Query()
	id, agent := q.Get("session"), q.Get("agent")
	if !validDetailID(id, false) || !validDetailID(agent, true) || len(q["session"]) != 1 || len(q["agent"]) > 1 || len(r.URL.RawQuery) > 65536 {
		return "", "", nil, newError(400, "invalid detail interest")
	}
	raw := q["item"]
	if len(raw) > maxDetailBodies {
		return "", "", nil, newError(400, "too many detail bodies")
	}
	refs := make([]bodyRef, 0, len(raw))
	seen := map[bodyRef]bool{}
	for _, encoded := range raw {
		var tuple []json.RawMessage
		var pair bodyRef
		if json.Unmarshal([]byte(encoded), &tuple) != nil || (len(tuple) != 2 && len(tuple) != 3) {
			return "", "", nil, newError(400, msgInvalidBodyRef)
		}
		if len(tuple) == 3 {
			var covered uint64
			if strings.TrimSpace(string(tuple[2])) == "null" || json.Unmarshal(tuple[2], &covered) != nil || covered > 1<<53-1 {
				return "", "", nil, newError(400, "invalid covered sequence")
			}
		}
		if strings.TrimSpace(string(tuple[0])) == "null" || json.Unmarshal(tuple[0], &pair[0]) != nil || json.Unmarshal(tuple[1], &pair[1]) != nil || !validDetailID(pair[0], true) || !validDetailID(pair[1], false) {
			return "", "", nil, newError(400, msgInvalidBodyRef)
		}
		ref := bodyRef{pair[0], pair[1]}
		if seen[ref] {
			return "", "", nil, newError(400, "duplicate body reference")
		}
		seen[ref] = true
		refs = append(refs, ref)
	}
	if agent == "" && len(refs) == 0 {
		return "", "", nil, newError(400, "detail interest is empty")
	}
	return id, agent, refs, nil
}

// ItemBody returns one item whole: read from the provider's record when it
// is not retained, or retained clipped, and the record can be paged.
func (m *Manager) ItemBody(id, agent, item string) (itemBody, error) {
	if !validDetailID(agent, true) || !validDetailID(item, false) {
		return itemBody{}, newError(400, msgInvalidBodyRef)
	}
	var fresh *archiveWindow
	var waited bool
	for {
		m.mu.Lock()
		s := m.sessions[id]
		if s == nil {
			m.mu.Unlock()
			return itemBody{}, newError(404, msgSessionNotFound)
		}
		s.history.usedAt = m.now()
		it, _, read, err := m.itemBodyLocked(s, agent, item, fresh)
		// After a restart a browser can still show a transcript the service
		// has not read yet: the item is looked up again once it is read.
		var loading <-chan struct{}
		if err != nil && !waited && s.conv == nil && s.opening == nil && !s.history.recordOnly {
			m.viewHistoryLocked(s)
			if s.history.state == HistoryLoading {
				loading = s.history.done
			}
		}
		body := itemBody{detailBarrier{m.seq, m.epoch, id}, agent, cloneBody(it)}
		m.mu.Unlock()
		if loading != nil {
			waited = true
			<-loading
			continue
		}
		switch {
		case err != nil:
			return itemBody{}, err
		case read == nil || fresh != nil && it.ID != "":
			return body, nil
		case fresh != nil:
			return itemBody{}, newError(http.StatusConflict, msgHistoryChanged)
		}
		if fresh, err = m.readArchive(read); err != nil {
			// A retained copy, clipped, is still its body.
			if it.ID != "" {
				return body, nil
			}
			return itemBody{}, err
		}
	}
}
func (s *Server) handleItemBody(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.ItemBody(r.PathValue("id"), r.URL.Query().Get("agent_id"), r.PathValue("item_id")))
}

func decodeAgentBoundary(cursor string) (string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(cursor, archiveCursorPrefix))
	if err != nil || !validDetailID(string(raw), false) {
		return "", newError(400, "invalid agent boundary")
	}
	return string(raw), nil
}

// Match the browser historyWindow accounting; wire escaping is not retained
// string memory. One indivisible oversized item still makes forward progress.
func compactWindowFits(items []agentapi.Item) bool {
	if len(items) > maxDetailWindowItems {
		return false
	}
	if len(items) <= 1 {
		return true
	}
	size := 0
	for _, it := range items {
		size += compactItemBytes(projectItem(it))
		if size > maxDetailWindowBytes {
			return false
		}
	}
	return true
}

// Keep these charges aligned with web/src/lib/historyWindow.ts. Count typed
// wire fields directly so admission does not serialize/copy large chat bodies.
func compactItemBytes(it compactItem) int {
	field := func(key string, bytes int) int { return 32 + 2*len(key) + bytes }
	str := func(key, value string, optional bool) int {
		if optional && value == "" {
			return 0
		}
		units := 0
		for _, r := range value {
			units++
			if r > 0xffff {
				units++
			}
		}
		return field(key, 24+2*units)
	}
	size := 64 + str("id", it.ID, false) + str("kind", string(it.Kind), false) + str("time", it.Time.Format(time.RFC3339Nano), false)
	size += str("text", it.Text, true) + str("agent_id", it.AgentID, true) + str("delivery", it.Delivery, true) + str("images_note", it.ImagesNote, true)
	if !it.EndedAt.IsZero() {
		size += str("ended_at", it.EndedAt.Format(time.RFC3339Nano), false)
	}
	if it.Compact != nil {
		size += field("compact", 64+field("has_reasoning", 4)+field("has_text", 4))
	}
	if e := it.SubagentEnd; e != nil {
		size += field("subagent_end", 64+str("id", e.ID, false)+str("name", e.Name, true)+field("failed", 4))
	}
	if from := it.SubagentMessage; from != nil {
		size += field("subagent_message", 64+str("id", from.ID, false)+field("thread", 4))
	}
	if c := it.Completion; c != nil {
		completion := 64 + str("decision", string(c.Decision), false) + str("user_item_id", c.UserItemID, true) + str("summary", c.Summary, true) + str("reason", c.Reason, true)
		if b := c.Blocker; b != nil {
			completion += field("blocker", 64+str("kind", b.Kind, false)+str("reason", b.Reason, false)+field("resumable", 4))
		}
		size += field("completion", completion)
	}
	if t := it.Tool; t != nil {
		tool := 64 + str("name", t.Name, false) + str("status", string(t.Status), false)
		tool += str("title", t.Title, true) + str("input", t.Input, true) + str("output", t.Output, true) + str("progress", t.Progress, true) + str("display_arg", t.DisplayArg, true) + str("path", t.Path, true) + str("test_tool", t.TestTool, true)
		tool += field("has_input", 4) + field("has_output", 4)
		if t.BudgetStopped {
			tool += field("budget_stopped", 4)
		}
		if t.Tests != nil {
			tool += field("tests", 64+field("passed", 8)+field("failed", 8))
		}
		tool += str("edit_event_id", t.EditEventID, true)
		if t.FileEditsTruncated {
			tool += field("file_edits_truncated", 4)
		}
		if len(t.FileEdits) > 0 {
			list := 32
			for _, edit := range t.FileEdits {
				value := 64 + str("path", edit.Path, false) + str("kind", edit.Kind, false) + str("diff_status", edit.DiffStatus, false)
				if edit.Additions != 0 {
					value += field("additions", 8)
				}
				if edit.Deletions != 0 {
					value += field("deletions", 8)
				}
				list += 8 + value
			}
			tool += field("file_edits", list)
		}
		if len(t.Tail) > 0 {
			list := 32
			for _, line := range t.Tail {
				list += 8 + 64 + str("text", line.Text, false)
				if line.Err {
					list += field("err", 4)
				}
			}
			tool += field("tail", list)
		}
		if len(t.FilePaths) > 0 {
			list := 32
			for _, path := range t.FilePaths {
				list += 8 + str("", path, false) - field("", 0)
			}
			tool += field("file_paths", list)
		}
		size += field("tool", tool)
	}
	if len(it.Attachments) > 0 {
		list := 32
		for _, a := range it.Attachments {
			attachment := 64 + str("id", a.ID, true) + str("name", a.Name, false) + str("mime", a.MIME, false)
			if a.Size != 0 {
				attachment += field("size", 8)
			}
			if a.NotNative {
				attachment += field("not_native", 4)
			}
			list += 8 + attachment
		}
		size += field("attachments", list)
	}
	if len(it.Images) > 0 {
		list := 32
		for _, image := range it.Images {
			list += 8 + 64 + str("id", image.ID, false) + str("mime", image.MIME, false) + field("size", 8) + str("name", image.Name, true)
		}
		size += field("images", list)
	}
	return size
}

// detailOpening is what one subscribeDetailWindow call sends first, all of it
// read at one barrier.
type detailOpening struct {
	s        *webSession
	barrier  detailBarrier
	snapshot detailSnapshot
	// pages are the subagent's items before the snapshot's, newest first.
	pages []initialDetailFrame
	// bodies are the keys of the held items whose changes follow.
	bodies map[string]bool
}

// Capture immutable resource values and register at one barrier. The handler
// serializes one resource at a time outside the lock; live frames queue after it.
func (m *Manager) subscribeDetailWindow(id, agent string, refs []bodyRef, before, until, epoch string, known map[bodyRef]uint64) (*Subscriber, []initialDetailFrame, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, nil, errShuttingDown
	}
	s := m.sessions[id]
	if s == nil {
		return nil, nil, newError(404, msgSessionNotFound)
	}
	barrier := detailBarrier{m.seq, m.epoch, id}
	o := detailOpening{s: s, barrier: barrier, snapshot: detailSnapshot{detailBarrier: barrier, AgentID: agent}, bodies: make(map[string]bool, len(refs))}
	if agent != "" {
		if err := m.openAgentLocked(&o, before, until); err != nil {
			return nil, nil, err
		}
	} else if before != "" || until != "" {
		return nil, nil, newError(400, "agent boundary requires an agent")
	}

	frames := append([]initialDetailFrame{{"detail_snapshot", o.snapshot, nil}}, o.pages...)
	if epoch != m.epoch {
		known = nil // the numbers of a service that ran before
	}
	for _, ref := range refs {
		frames = append(frames, m.bodyFrameLocked(&o, ref, known))
	}
	frames = append(frames, initialDetailFrame{"detail_ready", barrier, nil})
	sub := &Subscriber{session: id, compact: true, detail: true, agent: agent, bodies: o.bodies, ch: make(chan []byte, subscriberQueue), gone: make(chan struct{})}
	s.history.usedAt = m.now()
	m.addSubLocked(sub)
	return sub, frames, nil
}

// openAgentLocked puts the subagent and its newest page in the snapshot, and
// what the browser shows before that page, from before to until, in pages.
func (m *Manager) openAgentLocked(o *detailOpening, before, until string) error {
	snapshot := &o.snapshot
	// A subagent only the record lists was read before the lock.
	sa, _, ok := m.subagentLocked(o.s, snapshot.AgentID, nil)
	if !ok {
		return newError(404, msgSubagentNotFound)
	}
	projected := o.s.compactSubagent(sa)
	snapshot.Subagent = &projected
	v := m.viewLocked(o.s, snapshot.AgentID, nil)
	page := v.page(len(v.items))
	snapshot.Items = page.Items
	snapshot.Before = &page.Before
	snapshot.After = &page.After
	snapshot.HistoryTruncated = v.truncated(o.s)
	snapshot.Archive = v.archived
	switch {
	case until != "":
		return o.addRange(v, before, until)
	case before != "":
		return o.addPagesFrom(v, before)
	}
	return nil
}

// addRange adds the pages from the item before to the item until. Without one
// of them, or when the range is too large, the browser starts again from the
// newest page.
func (o *detailOpening) addRange(v transcriptView, before, until string) error {
	if before == "" {
		return newError(400, "agent_until requires agent_before")
	}
	lower, err := decodeAgentBoundary(before)
	if err != nil {
		return err
	}
	upper, err := decodeAgentBoundary(until)
	if err != nil {
		return err
	}
	o.snapshot.Range = true
	first, last := v.indexOf(lower), v.indexOf(upper)
	if first >= 0 && last >= 0 && first > last {
		return newError(400, "agent window bounds are reversed")
	}
	if first < 0 || last < 0 || !compactWindowFits(v.items[first:last+1]) {
		o.snapshot.RangeReset = true
		o.snapshot.HistoryTruncated = v.lost()
		return nil
	}
	for end := last + 1; end > first; {
		part := compactPage(v.items[first:end], end-first)
		begin := end - len(part.Items)
		part.Before, part.After = v.head, ""
		if begin > 0 {
			part.Before = v.cursor(v.items[begin].ID)
		}
		if end < len(v.items) {
			part.After = v.cursor(v.items[end-1].ID)
		}
		o.addPage(v, part, "window")
		end = begin
	}
	return nil
}

// addPagesFrom adds the pages from the item before to the snapshot's, or from
// the oldest item when that one is gone.
func (o *detailOpening) addPagesFrom(v transcriptView, before string) error {
	boundary, err := decodeAgentBoundary(before)
	if err != nil {
		return err
	}
	start := v.indexOf(boundary)
	if start < 0 {
		start = 0
		o.snapshot.HistoryTruncated = v.lost()
	}
	for end := len(v.items) - len(o.snapshot.Items); end > start; {
		prior := v.page(end)
		o.addPage(v, prior, "")
		end -= len(prior.Items)
	}
	return nil
}

func (o *detailOpening) addPage(v transcriptView, page compactHistoryPage, scope string) {
	o.pages = append(o.pages, initialDetailFrame{"detail_page", detailPage{detailBarrier: o.barrier, AgentID: o.snapshot.AgentID, Items: page.Items, Before: page.Before, After: page.After, Scope: scope, Archive: v.archived}, nil})
}

// bodyFrameLocked is the body of the item ref; the changes of a held item
// follow it. known has, for each body that the browser holds, the number of the
// last frame that it includes: a body without a change since then is not sent
// again.
func (m *Manager) bodyFrameLocked(o *detailOpening, ref bodyRef, known map[bodyRef]uint64) initialDetailFrame {
	agent, item := ref[0], ref[1]
	key := itemKey(agent, item)
	// A body the record must provide was read before the lock, if at all.
	it, whole, _, err := m.itemBodyLocked(o.s, agent, item, nil)
	if err != nil || it.ID == "" {
		return initialDetailFrame{"body_unavailable", bodyNotice{o.barrier, agent, item}, nil}
	}
	if _, held := o.s.items.index[key]; held {
		o.bodies[key] = true
	}
	if whole {
		// A body too large for one frame is sent as retained.
		return initialDetailFrame{"body", itemBody{o.barrier, agent, cloneBody(it)}, itemBody{o.barrier, agent, clampItem(it, it.Time)}}
	}
	covered, holds := known[ref]
	changed, tracked := o.s.items.seq[key]
	if holds && covered <= m.seq && tracked && changed <= covered {
		return initialDetailFrame{"body_current", bodyNotice{o.barrier, agent, item}, nil}
	}
	return initialDetailFrame{"body", itemBody{o.barrier, agent, cloneBody(it)}, nil}
}

func (s *Server) handleDetailEvents(w http.ResponseWriter, r *http.Request) {
	if otherOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	id, agent, refs, err := parseDetailInterest(r)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if len(r.URL.Query()["agent_before"]) > 1 || len(r.URL.Query()["agent_until"]) > 1 || (r.URL.Query().Has("agent_until") && r.URL.Query().Get("agent_until") == "") || len(r.URL.Query()["epoch"]) > 1 {
		writeFailure(w, newError(400, "invalid agent boundary"))
		return
	}
	known := map[bodyRef]uint64{}
	for i, encoded := range r.URL.Query()["item"] {
		var tuple []json.RawMessage
		_ = json.Unmarshal([]byte(encoded), &tuple)
		if len(tuple) == 3 {
			var seq uint64
			_ = json.Unmarshal(tuple[2], &seq)
			known[refs[i]] = seq
		}
	}
	s.m.warmDetailBodies(id, agent, refs)
	sub, initial, err := s.m.subscribeDetailWindow(id, agent, refs, r.URL.Query().Get("agent_before"), r.URL.Query().Get("agent_until"), r.URL.Query().Get("epoch"), known)
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer s.m.Unsubscribe(sub)
	if signInEnded(w, r) {
		return
	}
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	write := func(frame []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(streamWriteWait))
		if _, err := w.Write(frame); err != nil { // #nosec G705 -- text/event-stream contains JSON-escaped data and fixed event names, never HTML.
			return false
		}
		return rc.Flush() == nil
	}
	if !write([]byte("retry: 2000\n\n")) {
		return
	}
	for _, part := range initial {
		select {
		case <-sub.Gone():
			return
		case <-r.Context().Done():
			return
		default:
		}
		frame, err := encodeFrame(part.event, part.payload)
		if (err != nil || len(frame) > subscriberBytes) && part.fallback != nil {
			frame, err = encodeFrame(part.event, part.fallback)
		}
		if err != nil || len(frame) > subscriberBytes || !write(frame) {
			return
		}
	}
	s.streamEvents(r.Context(), sub, write)
}

func legacySubscriber(sub *Subscriber) bool { return !sub.compact && !sub.detail }
func compactMain(sub *Subscriber) bool      { return sub.compact && !sub.detail }
func compactAgent(agent string) func(*Subscriber) bool {
	return func(sub *Subscriber) bool {
		return sub.compact && ((!sub.detail && agent == "") || (sub.detail && sub.agent != "" && sub.agent == agent))
	}
}
func bodySubscriber(it agentapi.Item) func(*Subscriber) bool {
	key := itemKey(it.AgentID, it.ID)
	return func(sub *Subscriber) bool { return sub.detail && sub.bodies[key] }
}
func (m *Manager) publishCompactItemLocked(s *webSession, it agentapi.Item, appendItem bool) {
	m.broadcastFilteredLocked("item", s.id, compactAgent(it.AgentID), func(seq uint64) any {
		return struct {
			detailBarrier
			AgentID string      `json:"agent_id,omitempty"`
			Item    compactItem `json:"item"`
			Append  bool        `json:"append,omitempty"`
		}{detailBarrier{seq, m.epoch, s.id}, it.AgentID, projectItem(it), appendItem}
	})
}
func (m *Manager) publishBodyLocked(s *webSession, it agentapi.Item) {
	m.broadcastFilteredLocked("body", s.id, bodySubscriber(it), func(seq uint64) any { return itemBody{detailBarrier{seq, m.epoch, s.id}, it.AgentID, it} })
	if !it.Clipped || !settled(it) {
		return
	}
	watched := bodySubscriber(it)
	for sub := range m.subs {
		if sub.session == s.id && watched(sub) {
			m.refreshBodyLocked(s, it)
			return
		}
	}
}
func (m *Manager) publishBodyCurrentLocked(s *webSession, it agentapi.Item) {
	m.broadcastFilteredLocked("body_current", s.id, bodySubscriber(it), func(seq uint64) any {
		return bodyNotice{detailBarrier{seq, m.epoch, s.id}, it.AgentID, it.ID}
	})
}
func (m *Manager) publishBodyDeltaLocked(s *webSession, it agentapi.Item, text string, output bool) {
	name := "body_delta"
	if output {
		name = "body_output"
	}
	m.broadcastFilteredLocked(name, s.id, bodySubscriber(it), func(seq uint64) any {
		return bodyDeltaEvent{detailBarrier{seq, m.epoch, s.id}, it.AgentID, it.ID, it.Kind, text}
	})
}
