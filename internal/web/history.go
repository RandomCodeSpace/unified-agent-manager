package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const historySlotTimeout = 5 * time.Second

var (
	maxHistoryBytes       = 16 << 20
	maxCachedHistoryBytes = 64 << 20
)

// sharedEditsTimeout bounds all record reads of one loadSharedEdits.
var sharedEditsTimeout = 20 * time.Second

// threadHistory is how far uam read the conversation's record into the
// Thread's items and subagents.
type threadHistory struct {
	// state is HistoryLoaded once items and subagents hold the
	// conversation's record, HistoryLoading while it is read, and
	// HistoryUnavailable, with reason, when it could not be; "" until a
	// viewer asks. logged is the failure last warned about: the same one
	// again, as every look at a gone conversation, is a debug line.
	state, reason string
	logged        string
	// recordOnly marks a record read without opening the conversation: only
	// such a record is dropped when idle.
	recordOnly   bool
	recordFailed bool // the latest live record read failed
	// archiveGone is set once the record cannot page back from the oldest
	// retained items.
	archiveGone bool
	cancel      context.CancelFunc
	done        <-chan struct{}
	gen         uint64
	bytes       int
	// usedAt is when a viewer last asked for it, and failedAt when a read
	// last failed.
	usedAt, failedAt time.Time
}

// reported is the state a page gets. Nothing asked for the transcript yet
// means its conversation is opening, and the open reads the record.
func (history *threadHistory) reported() string { return cmp.Or(history.state, HistoryLoading) }

// viewHistoryLocked records that a viewer asked for s's transcript and, when
// the conversation is neither open nor opening and the transcript is not in
// memory, starts reading it without opening the conversation. Nothing is
// sent and the Task stays as it is: a failed read only reports why. A failed
// read is tried again once historyRetry passed.
func (m *Manager) viewHistoryLocked(s *webSession) {
	now := m.now()
	s.history.usedAt = now
	switch {
	case m.closed, s.removed, s.conv != nil, s.opening != nil, s.history.state == HistoryLoaded, s.history.state == HistoryLoading,
		s.history.state == HistoryUnavailable && now.Sub(s.history.failedAt) < historyRetry:
		return
	}
	prov := m.providers[s.provider]
	reader, _ := prov.(agentapi.HistoryReader)
	switch {
	case prov == nil:
		m.historyUnavailableLocked(s, fmt.Sprintf("provider %q is not available in this service", s.provider))
		return
	case reader == nil:
		m.historyUnavailableLocked(s, "this provider cannot show the transcript without opening the conversation")
		return
	case s.convID == "":
		m.historyUnavailableLocked(s, "this thread has no provider conversation")
		return
	}
	s.history.state, s.history.reason = HistoryLoading, ""
	convID, workdir := s.convID, s.workdir
	ctx, cancel := context.WithCancel(m.ctx)
	s.history.cancel = cancel
	s.history.done = ctx.Done()
	s.history.gen++
	gen := s.history.gen
	m.wg.Add(1)
	go func() {
		defer log.Recover("history read", &m.mu)
		defer m.wg.Done()
		defer cancel()
		h, err := m.readHistory(ctx, reader, convID, workdir)
		var notes []itemNote
		if err == nil {
			m.mu.Lock()
			current := !s.removed && s.history.gen == gen && s.history.state == HistoryLoading
			m.mu.Unlock()
			if current {
				for i := range h.Items {
					if h.Items[i].Kind == agentapi.ItemTool {
						m.keepImages(s, &h.Items[i])
					}
				}
			}
			notes = notesOf(h.Items)
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		// An open that finished meanwhile installed its own record.
		if s.removed || s.history.gen != gen || s.history.state != HistoryLoading {
			return
		}
		if errors.Is(err, agentapi.ErrConversationNotFound) && s.unusedLocked() {
			err = nil // no record, as nothing was sent yet
		}
		if err != nil {
			reason := historyFailure(err, convID)
			if reason == s.history.logged {
				m.threadLog.add(slog.LevelDebug, s.id, "read web task transcript failed", []any{"error", err})
			} else {
				s.history.logged = reason
				m.warnThread(s.id, "read web task transcript failed", "error", err)
			}
			m.historyUnavailableLocked(s, reason)
			return
		}
		m.installHistoryLocked(s, h, notes)
	}()
}

func historyFailure(err error, convID string) string {
	if errors.Is(err, agentapi.ErrConversationNotFound) {
		return fmt.Sprintf("provider conversation %s no longer exists", convID)
	}
	return "could not read the recorded transcript: " + shortError(err)
}

// readHistory reads a conversation's record through reader, at most
// maxHistoryReads at a time.
func (m *Manager) readHistory(ctx context.Context, reader agentapi.HistoryReader, convID, workdir string) (agentapi.History, error) {
	release, err := m.readSlot(ctx)
	if err != nil {
		return agentapi.History{}, err
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, openTimeout)
	defer cancel()
	return reader.ReadHistory(ctx, agentapi.ReadRequest{ConversationID: convID, Workdir: workdir})
}

// readSlot waits for one of the maxHistoryReads record read slots and
// returns its release.
func (m *Manager) readSlot(ctx context.Context) (func(), error) {
	waitCtx, waitCancel := context.WithTimeout(ctx, historySlotTimeout)
	defer waitCancel()
	select {
	case m.reads <- struct{}{}:
		return func() { <-m.reads }, nil
	case <-waitCtx.Done():
		return nil, newError(http.StatusServiceUnavailable, "history readers are busy or the request was cancelled; try again")
	}
}

// installHistoryLocked installs a record read without opening the
// conversation and sends it to viewers in one history event. Nothing of a
// conversation that is not open runs, so a subagent the record leaves running
// shows as cancelled, as it does when a conversation closes. notes are the
// record's, read outside mu (notesOf).
func (m *Manager) installHistoryLocked(s *webSession, h agentapi.History, notes []itemNote) {
	before := m.summaryLocked(s)
	s.history.recordFailed = false
	if len(s.items.all) == 0 {
		s.items.truncated = false
	}
	m.noteHistoryLocked(s, h, notes, true)
	for i := range h.Subagents {
		switch h.Subagents[i].Status {
		case agentapi.SubagentRunning:
			h.Subagents[i].Status = agentapi.SubagentCancelled
		case agentapi.SubagentIdle:
			h.Subagents[i].Status = agentapi.SubagentCompleted
		}
		h.Subagents[i] = h.Subagents[i].Snapshot()
	}
	// A subagent's transcript is read from the record when it is opened.
	var tails map[string]subagentTail
	s.history.archiveGone = false
	if m.pagerLocked(s) != nil {
		h.Items, tails = archiveSubagentItems(h.Items)
	}
	m.archive.forget(s.id)
	m.applyHistoryLocked(s, h, false)
	if tails != nil {
		s.subagents.archived, s.subagents.tails = true, tails
	}
	if h.Truncated {
		s.items.truncated = true
	}
	s.history.state, s.history.reason, s.history.recordOnly = HistoryLoaded, "", true
	m.rereadRewindLocked(s)
	m.publishHistoryLocked(s)
	if m.sessions[s.id] == s {
		m.enforceHistoryBudgetLocked(s)
	}
	m.changedLocked(s, before)
}

// historyUnavailableLocked records why s's transcript could not be read and
// tells viewers.
func (m *Manager) historyUnavailableLocked(s *webSession, reason string) {
	s.history.state, s.history.reason, s.history.failedAt = HistoryUnavailable, reason, m.now()
	m.publishHistoryLocked(s)
}

// openedHistoryLocked records the transcript state once s's conversation
// opened: the open read the provider's record, or could not, in which case a
// record already in memory still counts. The items are live from now on and
// are no longer dropped when idle.
func (m *Manager) openedHistoryLocked(s *webSession, withHistory bool, err error) {
	s.history.recordFailed = withHistory && err != nil
	switch {
	case withHistory && err == nil:
		s.history.state, s.history.reason = HistoryLoaded, ""
	case s.history.state == HistoryLoaded:
	case withHistory:
		s.history.state, s.history.reason = HistoryUnavailable, "could not read the recorded transcript: "+shortError(err)
	default:
		s.history.state, s.history.reason = HistoryUnavailable, "this provider does not report the recorded transcript"
	}
	s.history.recordOnly = false
	m.publishHistoryLocked(s)
}

// publishHistoryLocked sends s's transcript state, with its main-agent items
// and its subagents, to the viewers of s.
func (m *Manager) publishHistoryLocked(s *webSession) {
	m.boundHistoryLocked(s)
	m.broadcastFilteredLocked("history", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && !sub.recentHistory }, func(seq uint64) any {
		return historyEvent{Seq: seq, SessionID: s.id, History: s.history.reported(), HistoryReason: s.history.reason,
			Truncated: s.items.truncated, Items: s.items.ofAgent(""), Subagents: s.subagents.list()}
	})
	m.broadcastFilteredLocked("history", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && sub.recentHistory }, func(seq uint64) any {
		items := s.items.ofAgent("")
		page := historyPage(items, len(items))
		return historyEvent{Seq: seq, SessionID: s.id, History: s.history.reported(), HistoryReason: s.history.reason,
			Truncated: s.items.truncated, Items: page.Items, Subagents: s.subagents.list(), Before: &page.Before}
	})
	m.broadcastFilteredLocked("history", s.id, compactMain, func(seq uint64) any {
		v := m.viewLocked(s, "", nil)
		page := v.first()
		return struct {
			historyEvent
			Epoch           string            `json:"epoch"`
			Representation  string            `json:"representation"`
			Items           []compactItem     `json:"items"`
			Subagents       []compactSubagent `json:"subagents"`
			SubagentsBefore string            `json:"subagents_before,omitempty"`
			Outline         []outlineItem     `json:"outline,omitempty"`
			// A rewind forgets the requests of what it took away.
			Interactions []agentapi.Interaction `json:"interactions"`
		}{historyEvent{Seq: seq, SessionID: s.id, History: s.history.reported(), HistoryReason: s.history.reason, Truncated: v.truncated(s), Before: &page.Before}, m.epoch, compactRepresentation, page.Items, s.compactSubagents(), m.subagentsBeforeLocked(s), s.compactOutline(v.items), s.asks.public()}
	})
	m.broadcastFilteredLocked("detail_reset", s.id, func(sub *Subscriber) bool { return sub.detail }, func(seq uint64) any { return detailBarrier{seq, m.epoch, s.id} })
}

// evictHistories drops the transcripts read without opening their
// conversation that no viewer asked for within historyIdle and no event
// stream watches. The next view reads them again.
func (m *Manager) evictHistories() {
	m.mu.Lock()
	defer m.mu.Unlock()
	watched := map[string]bool{}
	for sub := range m.subs {
		watched[sub.session] = true
	}
	cutoff := m.now().Add(-historyIdle)
	for _, s := range m.sessions {
		if !s.history.recordOnly || s.conv != nil || s.opening != nil || watched[s.id] || s.history.usedAt.After(cutoff) {
			continue
		}
		m.dropHistoryLocked(s)
	}
}

// Count the encoder's bytes without allocating a marshaled copy of each
// item. Its trailing newline accounts for the one separator per entry.
type historySize int

func (size *historySize) Write(p []byte) (int, error) {
	*size += historySize(len(p))
	return len(p), nil
}

// Bound encoded items, including JSON escaping, so a history event stays well
// below the subscriber's 32 MiB queue cap. Keep the newest complete items.
func (m *Manager) boundHistoryLocked(s *webSession) {
	var size historySize
	enc := json.NewEncoder(&size)
	bytesKept, subStart := 0, len(s.subagents.all)
	for subStart > 0 {
		if err := enc.Encode(s.subagents.all[subStart-1]); err != nil || int(size) > maxHistoryBytes/4 {
			break
		}
		bytesKept = int(size)
		subStart--
	}
	if subStart > 0 {
		s.subagents.all = append([]*agentapi.Subagent(nil), s.subagents.all[subStart:]...)
		s.subagents.index = make(map[string]*agentapi.Subagent, len(s.subagents.all))
		for _, sa := range s.subagents.all {
			s.subagents.index[sa.ID] = sa
		}
		s.subagents.head, s.subagents.older = max(0, s.subagents.head-subStart), true
		s.items.truncated = true
	}
	size = historySize(bytesKept) // exclude any subagent that did not fit
	start := len(s.items.all)
	for start > 0 {
		if err := enc.Encode(&s.items.all[start-1]); err != nil || int(size) > maxHistoryBytes {
			break
		}
		bytesKept = int(size)
		start--
	}
	s.history.bytes = bytesKept
	if start == 0 {
		return
	}
	s.items.all = append([]agentapi.Item(nil), s.items.all[start:]...)
	s.items.bytes = 0
	for _, it := range s.items.all {
		s.items.bytes += itemSize(it)
	}
	s.items.rebuildIndex()
	s.items.truncated = true
}

// stopReadLocked ends the read of the record that runs, if one does.
func (history *threadHistory) stopReadLocked() {
	if history.cancel != nil {
		history.cancel()
		history.cancel = nil
		history.gen++
		if history.state == HistoryLoading {
			history.state = ""
		}
	}
}

func (m *Manager) dropHistoryLocked(s *webSession) {
	s.items.stopPreviews()
	s.items.gen++
	s.items.seq = nil
	s.items.text = nil
	s.items.all, s.items.index, s.items.bytes, s.items.truncated = nil, map[string]int{}, 0, false
	closed := s.conv == nil && (s.stage != StageActive || s.base == StateClosed)
	if !closed {
		s.turn.evidence = nil
	}
	s.history.archiveGone, s.subagents.archived, s.subagents.tails = false, false, nil
	m.archive.forget(s.id)
	s.subagents.all, s.subagents.index, s.subagents.older, s.subagents.head = nil, map[string]*agentapi.Subagent{}, false, 0
	s.history.state, s.history.reason, s.history.recordOnly, s.history.bytes = "", "", false, 0
	// Closed Tasks still have a recorded transcript after any cache eviction.
	s.items.truncated = closed && m.pagerLocked(s) != nil
}

// releaseClosedHistoryLocked frees a live transcript once its conversation
// has closed and its last viewer left. Recorded histories retain their
// existing cache lifetime after a subsequent view reloads them.
func (m *Manager) releaseClosedHistoryLocked(s *webSession) {
	if s.conv != nil || s.opening != nil || s.history.state != HistoryLoaded || s.history.recordFailed ||
		(s.stage == StageActive && s.base != StateClosed) || m.pagerLocked(s) == nil {
		return
	}
	if _, ok := m.providers[s.provider].(agentapi.HistoryReader); !ok {
		return
	}
	for sub := range m.subs {
		if sub.session == s.id {
			return
		}
	}
	for _, item := range s.items.all {
		if item.SteerStatus != "" {
			return // The provider has not recorded this local receipt yet.
		}
	}
	s.history.stopReadLocked()
	m.dropHistoryLocked(s)
}

// waitReleasedHistory restores an evicted live transcript for reads that
// need its retained items or evidence. Compact pages and bodies instead
// read their requested windows directly from the record.
func (m *Manager) waitReleasedHistory(ctx context.Context, s *webSession) error {
	m.mu.Lock()
	if s.conv != nil || s.opening != nil || len(s.items.all) != 0 ||
		(s.stage == StageActive && s.base != StateClosed) || s.history.recordOnly || s.history.state == HistoryLoaded {
		m.mu.Unlock()
		return nil
	}
	m.viewHistoryLocked(s)
	done, gen := s.history.done, s.history.gen
	m.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case s.removed:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case s.history.gen != gen:
		return newError(http.StatusConflict, msgHistoryChanged)
	case s.history.state == HistoryLoaded:
		return nil
	case s.history.state == HistoryUnavailable:
		return newError(http.StatusServiceUnavailable, "%s", s.history.reason)
	default:
		return newError(http.StatusConflict, msgHistoryChanged)
	}
}

// Drop the least recently viewed cached histories until the total fits. Open
// conversations are live state and are governed by their own existing limit.
func (m *Manager) enforceHistoryBudgetLocked(current *webSession) {
	for {
		total := current.history.bytes
		var oldest *webSession
		for _, s := range m.sessions {
			if s == current || !s.history.recordOnly || s.conv != nil || s.opening != nil {
				continue
			}
			total += s.history.bytes
			if oldest == nil || s.history.usedAt.Before(oldest.history.usedAt) {
				oldest = s
			}
		}
		if total <= maxCachedHistoryBytes || oldest == nil {
			return
		}
		m.dropHistoryLocked(oldest)
	}
}
