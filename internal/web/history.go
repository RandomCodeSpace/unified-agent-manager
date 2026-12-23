package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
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

// historyState is s's reported transcript state. Nothing asked for it yet
// means its conversation is opening, and the open reads the record.
func (s *webSession) historyState() string { return cmp.Or(s.history, HistoryLoading) }

// viewHistoryLocked records that a viewer asked for s's transcript and, when
// the conversation is neither open nor opening and the transcript is not in
// memory, starts reading it without opening the conversation. Nothing is
// sent and the Task stays as it is: a failed read only reports why. A failed
// read is tried again once historyRetry passed.
func (m *Manager) viewHistoryLocked(s *webSession) {
	now := m.now()
	s.historyUsed = now
	switch {
	case m.closed, s.removed, s.conv != nil, s.opening != nil, s.history == HistoryLoaded, s.history == HistoryLoading,
		s.history == HistoryUnavailable && now.Sub(s.historyFailed) < historyRetry:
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
	s.history, s.historyReason = HistoryLoading, ""
	convID, workdir := s.convID, s.workdir
	ctx, cancel := context.WithCancel(m.ctx)
	s.historyCancel = cancel
	s.historyDone = ctx.Done()
	s.historyGen++
	gen := s.historyGen
	m.wg.Add(1)
	go func() {
		defer log.Recover("history read", &m.mu)
		defer m.wg.Done()
		defer cancel()
		h, err := m.readHistory(ctx, reader, convID, workdir)
		var notes []itemNote
		if err == nil {
			m.mu.Lock()
			current := !s.removed && s.historyGen == gen && s.history == HistoryLoading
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
		if s.removed || s.historyGen != gen || s.history != HistoryLoading {
			return
		}
		if err != nil {
			reason := historyFailure(err, convID)
			if reason == s.historyLogged {
				log.Debug("read web task transcript failed", "session", s.id, "error", err)
			} else {
				s.historyLogged = reason
				log.Warn("read web task transcript failed", "session", s.id, "error", err)
			}
			m.historyUnavailableLocked(s, reason)
			if errors.Is(err, agentapi.ErrConversationNotFound) {
				// Nothing was ever recorded in it.
				before := m.summaryLocked(s)
				m.confirmSentLocked(s, nil)
				m.changedLocked(s, before)
			}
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
	m.confirmSentLocked(s, h.Items)
	s.historyRecordFailed = false
	if len(s.items) == 0 {
		s.truncated = false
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
	s.archiveGone = false
	if m.pagerLocked(s) != nil {
		h.Items, tails = archiveSubagentItems(h.Items)
	}
	m.archive.forget(s.id)
	m.applyHistoryLocked(s, h, false)
	if tails != nil {
		s.subagentsArchived, s.subagentTails = true, tails
	}
	if h.Truncated {
		s.truncated = true
	}
	s.history, s.historyReason, s.historyRead = HistoryLoaded, "", true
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
	s.history, s.historyReason, s.historyFailed = HistoryUnavailable, reason, m.now()
	m.publishHistoryLocked(s)
}

// openedHistoryLocked records the transcript state once s's conversation
// opened: the open read the provider's record, or could not, in which case a
// record already in memory still counts. The items are live from now on and
// are no longer dropped when idle.
func (m *Manager) openedHistoryLocked(s *webSession, withHistory bool, err error) {
	s.historyRecordFailed = withHistory && err != nil
	switch {
	case withHistory && err == nil:
		s.history, s.historyReason = HistoryLoaded, ""
	case s.history == HistoryLoaded:
	case withHistory:
		s.history, s.historyReason = HistoryUnavailable, "could not read the recorded transcript: "+shortError(err)
	default:
		s.history, s.historyReason = HistoryUnavailable, "this provider does not report the recorded transcript"
	}
	s.historyRead = false
	m.publishHistoryLocked(s)
}

// publishHistoryLocked sends s's transcript state, with its main-agent items
// and its subagents, to the viewers of s.
func (m *Manager) publishHistoryLocked(s *webSession) {
	m.boundHistoryLocked(s)
	m.broadcastFilteredLocked("history", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && !sub.recentHistory }, func(seq uint64) any {
		return historyEvent{Seq: seq, SessionID: s.id, History: s.historyState(), HistoryReason: s.historyReason,
			Truncated: s.truncated, Items: s.agentItems(""), Subagents: s.subagentList()}
	})
	m.broadcastFilteredLocked("history", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && sub.recentHistory }, func(seq uint64) any {
		items := s.agentItems("")
		page := historyPage(items, len(items))
		return historyEvent{Seq: seq, SessionID: s.id, History: s.historyState(), HistoryReason: s.historyReason,
			Truncated: s.truncated, Items: page.Items, Subagents: s.subagentList(), Before: &page.Before}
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
		}{historyEvent{Seq: seq, SessionID: s.id, History: s.historyState(), HistoryReason: s.historyReason, Truncated: v.truncated(s), Before: &page.Before}, m.epoch, compactRepresentation, page.Items, s.compactSubagents(), m.subagentsBeforeLocked(s)}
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
		if !s.historyRead || s.conv != nil || s.opening != nil || watched[s.id] || s.historyUsed.After(cutoff) {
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
	bytesKept, subStart := 0, len(s.subagents)
	for subStart > 0 {
		if err := enc.Encode(s.subagents[subStart-1]); err != nil || int(size) > maxHistoryBytes/4 {
			break
		}
		bytesKept = int(size)
		subStart--
	}
	if subStart > 0 {
		s.subagents = append([]*agentapi.Subagent(nil), s.subagents[subStart:]...)
		s.subIdx = make(map[string]*agentapi.Subagent, len(s.subagents))
		for _, sa := range s.subagents {
			s.subIdx[sa.ID] = sa
		}
		s.subagentHead, s.subagentsOlder = max(0, s.subagentHead-subStart), true
		s.truncated = true
	}
	size = historySize(bytesKept) // exclude any subagent that did not fit
	start := len(s.items)
	for start > 0 {
		if err := enc.Encode(&s.items[start-1]); err != nil || int(size) > maxHistoryBytes {
			break
		}
		bytesKept = int(size)
		start--
	}
	s.historyBytes = bytesKept
	if start == 0 {
		return
	}
	s.items = append([]agentapi.Item(nil), s.items[start:]...)
	s.itemBytes = 0
	for _, it := range s.items {
		s.itemBytes += itemSize(it)
	}
	s.rebuildIndex()
	s.truncated = true
}

func (m *Manager) cancelHistoryLocked(s *webSession) {
	if s.historyCancel != nil {
		s.historyCancel()
		s.historyCancel = nil
		s.historyGen++
		if s.history == HistoryLoading {
			s.history = ""
		}
	}
}

func (m *Manager) dropHistoryLocked(s *webSession) {
	s.stopPreviews()
	s.itemsGen++
	s.itemSeq = nil
	s.textBuffers = nil
	s.items, s.itemIdx, s.itemBytes, s.truncated = nil, map[string]int{}, 0, false
	closed := s.conv == nil && (s.stage != StageActive || s.base == StateClosed)
	if !closed {
		s.activity = nil
	}
	s.archiveGone, s.subagentsArchived, s.subagentTails = false, false, nil
	m.archive.forget(s.id)
	s.subagents, s.subIdx, s.subagentsOlder, s.subagentHead = nil, map[string]*agentapi.Subagent{}, false, 0
	s.history, s.historyReason, s.historyRead, s.historyBytes = "", "", false, 0
	// Closed Tasks still have a recorded transcript after any cache eviction.
	s.truncated = closed && m.pagerLocked(s) != nil
}

// releaseClosedHistoryLocked frees a live transcript once its conversation
// has closed and its last viewer left. Recorded histories retain their
// existing cache lifetime after a subsequent view reloads them.
func (m *Manager) releaseClosedHistoryLocked(s *webSession) {
	if s.conv != nil || s.opening != nil || s.history != HistoryLoaded || s.historyRecordFailed ||
		(s.stage == StageActive && s.base != StateClosed) || m.pagerLocked(s) == nil {
		return
	}
	if _, ok := m.providers[s.provider].(agentapi.HistoryReader); !ok {
		return
	}
	if _, ok := m.providers[s.provider].(agentapi.SubagentPager); !ok && len(s.subagents) != 0 {
		return
	}
	for sub := range m.subs {
		if sub.session == s.id {
			return
		}
	}
	for _, item := range s.items {
		if item.SteerStatus != "" {
			return // The provider has not recorded this local receipt yet.
		}
	}
	m.cancelHistoryLocked(s)
	m.dropHistoryLocked(s)
}

// waitReleasedHistory restores an evicted live transcript for reads that
// need its retained items or evidence. Compact pages and bodies instead
// read their requested windows directly from the record.
func (m *Manager) waitReleasedHistory(ctx context.Context, s *webSession) error {
	m.mu.Lock()
	if s.conv != nil || s.opening != nil || len(s.items) != 0 ||
		(s.stage == StageActive && s.base != StateClosed) || s.historyRead || s.history == HistoryLoaded {
		m.mu.Unlock()
		return nil
	}
	m.viewHistoryLocked(s)
	done, gen := s.historyDone, s.historyGen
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
	case s.historyGen != gen:
		return newError(http.StatusConflict, msgHistoryChanged)
	case s.history == HistoryLoaded:
		return nil
	case s.history == HistoryUnavailable:
		return newError(http.StatusServiceUnavailable, "%s", s.historyReason)
	default:
		return newError(http.StatusConflict, msgHistoryChanged)
	}
}

// Drop the least recently viewed cached histories until the total fits. Open
// conversations are live state and are governed by their own existing limit.
func (m *Manager) enforceHistoryBudgetLocked(current *webSession) {
	for {
		total := current.historyBytes
		var oldest *webSession
		for _, s := range m.sessions {
			if s == current || !s.historyRead || s.conv != nil || s.opening != nil {
				continue
			}
			total += s.historyBytes
			if oldest == nil || s.historyUsed.Before(oldest.historyUsed) {
				oldest = s
			}
		}
		if total <= maxCachedHistoryBytes || oldest == nil {
			return
		}
		m.dropHistoryLocked(oldest)
	}
}
