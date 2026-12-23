package web

import (
	"cmp"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// unsentDetail explains an interrupted state whose message never started its
// turn; a page shows it as it is.
const unsentDetail = "UAM stopped before your last message reached the agent; the message waits in the queue."

// sentPrompt is an owner's message on its way to the provider. It is saved
// with its reservation (reservePrompt) and dropped once its outcome is known,
// so a start that finds one knows uam ended in between. The provider's
// journal then says whether it arrived (confirmSentLocked).
type sentPrompt struct {
	QueuedPrompt
	SentAt time.Time `json:"sent_at"`
	// Steer is set when it was to join a running turn.
	Steer bool `json:"steer,omitempty"`
}

// sentPromptOf is the message in sends as reqID. It is nil for a command,
// which has effects its journal does not tell, for what uam sends by itself,
// and in a routine's run, which is not run again.
func (m *Manager) sentPromptOf(s *webSession, in turnInput, uploads []*upload, reqID string, steer bool) *sentPrompt {
	if !validRequestID(reqID) || in.command != "" || in.resume != nil || in.wrap {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.routineID != "" {
		return nil
	}
	now := m.now()
	return &sentPrompt{SentAt: now, Steer: steer, QueuedPrompt: QueuedPrompt{RequestID: reqID, Text: in.text, QueuedAt: now, Files: in.files, Attachments: uploadInfos(uploads),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}}}
}

// loadedSentPrompt is the saved message whose outcome is not known, nil when
// there is none.
func loadedSentPrompt(saved json.RawMessage) *sentPrompt {
	var p sentPrompt
	if len(saved) == 0 || json.Unmarshal(saved, &p) != nil || !p.wellFormed() {
		return nil
	}
	return &p
}

// recordedIn reports whether items, a conversation's record, hold the
// message: the main agent's user item with its text, not older than the send.
func (p *sentPrompt) recordedIn(items []agentapi.Item) bool {
	since, text := p.SentAt.Truncate(time.Millisecond), strings.TrimSpace(p.Text)
	return slices.ContainsFunc(items, func(it agentapi.Item) bool {
		return it.AgentID == "" && it.Kind == agentapi.ItemUser && !it.Time.Before(since) && strings.TrimSpace(it.Text) == text
	})
}

// confirmSentLocked decides, once, what became of the message uam was sending
// as it stopped, from the conversation's record just read. A recorded one was
// accepted. Another never arrived: it goes back to the front of the queue,
// which waits for the owner, and its request may be sent again. The caller
// holds mu and publishes the change.
func (m *Manager) confirmSentLocked(s *webSession, items []agentapi.Item) {
	p := s.unconfirmed
	if p == nil {
		return
	}
	s.unconfirmed = nil
	if s.stage != StageActive {
		return // the owner put the Thread away meanwhile
	}
	s.submissions = slices.DeleteFunc(s.submissions, func(sub Submission) bool { return sub.RequestID == p.RequestID })
	sub := Submission{RequestID: p.RequestID, Status: SubmissionAccepted, Time: m.now()}
	if p.recordedIn(items) {
		m.noteSubmissionLocked(s, sub)
		for _, a := range p.Attachments {
			if u := s.uploads[a.ID]; u != nil && u.UsedAt.IsZero() {
				u.UsedAt, u.unsaved = m.now(), true // the next sweep writes it
			}
		}
	} else {
		s.ledgerLocked(p.RequestID, nil)
		if s.last != nil && s.last.RequestID == p.RequestID {
			s.last = nil
		}
		s.queue = slices.Insert(s.queue, 0, p.QueuedPrompt)
		s.queuePaused, s.queueChanged = true, true
		if !p.Steer && s.base == StateInterrupted && s.detail == interruptedDetail {
			// No turn was cut, so there is none to continue (canResumeLocked).
			s.setBase(StateInterrupted, unsentDetail)
		}
		sub.Status = SubmissionQueued
		m.broadcastSubmissionLocked(s, sub)
	}
	m.persistLocked(s)
	log.Info("message uam was sending as it stopped", "session", s.id, "status", sub.Status)
}

// awaitConfirmed waits for the read of s's record that decides on its
// unconfirmed message, when one runs. The caller holds s.op, not mu.
func (m *Manager) awaitConfirmed(s *webSession) {
	m.mu.Lock()
	var done <-chan struct{}
	if s.unconfirmed != nil && s.history == HistoryLoading {
		done = s.historyDone
	}
	m.mu.Unlock()
	if done != nil {
		<-done // ends with the read, its time limit or the service
	}
}

// savedSentPrompt is the message to save with s: the one on its way, or one a
// stop left undecided.
func (s *webSession) savedSentPrompt() *sentPrompt { return cmp.Or(s.sent, s.unconfirmed) }
