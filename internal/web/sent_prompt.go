package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// unsentDetail explains an interrupted state whose message never started its
// turn, and uncheckedDetail one whose message may have. A page shows both as
// they are.
const (
	unsentDetail    = "UAM stopped before your last message reached the agent; the message waits in the queue."
	uncheckedDetail = "UAM stopped while it sent your last message and could not check if the message arrived; the message waits in the queue."
)

const (
	// sentReads is how often a start tries to read the record.
	sentReads = 2
	// clockSlack is the step back of the clock a record's times may show: the
	// same words so shortly before the send may be the message, or another.
	clockSlack = 5 * time.Second
)

// threadSends is what a Thread knows of the messages it gave its agent.
type threadSends struct {
	// message is the owner's message on its way to the provider, and
	// unconfirmed the one uam was sending as it last stopped, until the
	// start's check ended (checkSent).
	message, unconfirmed *sentPrompt
	// handed is the last message handed to the provider, for as long as its
	// outcome may not be known (arrivedLocked). It is not saved.
	handed *sentPrompt
	// steered are the owner's messages that a running turn took and no record
	// of the conversation holds yet.
	steered []*sentPrompt
	// unused are the steered messages that went back to the queue, as their
	// turn in the conversation unusedIn ended without them.
	unused   []*sentPrompt
	unusedIn agentapi.Conversation
	// usedNow is the request of an unused message that the provider began a
	// turn with while uam sent it again (headSent).
	usedNow string
	// withProvider is set while a prompt is with the provider: the turn that
	// starts then is that prompt's.
	withProvider bool
	// undone is set while a failed send that started no turn puts the state
	// back: no turn ended (childEndLocked).
	undone bool
	// submissions are the outcomes of the latest prompts, and last the newest
	// outcome of all.
	submissions []Submission
	last        *Submission
	// ledger holds the outcomes that outlive a restart, of commands and of
	// prompts (sends.ledgerLocked), and savedLedger is its saved form.
	ledger      []Submission
	savedLedger string
}

// sentPrompt is an owner's message on its way to the provider. It is saved
// with its reservation (reservePrompt) and dropped once its outcome is known,
// so a start that finds one knows uam ended in between. The provider's
// record then says whether it arrived (checkSent).
type sentPrompt struct {
	QueuedPrompt
	SentAt time.Time `json:"sent_at"`
	// After is the conversation's last user message uam knew before the
	// send: the record holds this one behind it. "" when none was known.
	After string `json:"after,omitempty"`
	// Steer is set when it was to join a running turn. Any other message
	// starts its turn, so one that never arrived cut none.
	Steer bool `json:"steer,omitempty"`
	// Work is the background work that stopped with uam.
	Work *store.WebWork `json:"work,omitempty"`
	// UpdatedAt is the Thread's at the save (loadedSentPrompt).
	UpdatedAt time.Time `json:"updated_at"`
	// itemID is the provider's ID of a steer it took (steerTaken).
	itemID string
	// checked is closed once the start's check ended, and back set when the
	// message then went back to the queue; guarded by mu.
	checked chan struct{}
	back    bool
}

// sentPromptOf is the message in sends as reqID, and whether it is saved for
// the next start: not what uam sends by itself, nor a routine run's first
// message, as the run is not run again. It is nil for a command, which has
// effects its record does not tell, and for what is not in s's ledger.
func (m *Manager) sentPromptOf(s *webSession, in turnInput, uploads []*upload, reqID string, steer bool) (sent *sentPrompt, saved bool) {
	if !validRequestID(reqID) || in.command != "" {
		return nil, false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	after := ""
	if i := s.items.lastMain(agentapi.ItemUser, len(s.items.all)); i >= 0 {
		after = s.items.all[i].ID
	}
	now := m.now()
	return &sentPrompt{SentAt: now, After: after, Steer: steer, QueuedPrompt: QueuedPrompt{RequestID: reqID, Text: in.text, QueuedAt: now, Files: in.files, Attachments: uploadInfos(uploads),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}}}, in.resume == nil && !in.wrap && (s.origin.routineID == "" || !in.launch)
}

// arrived reports whether the conversation here shows the message handed to
// the provider as reqID: a call can fail after the provider took it. The
// caller holds mu.
func (s *webSession) arrived(reqID string) bool {
	if s.sends.handed == nil || s.sends.handed.RequestID != reqID {
		return false
	}
	found, _ := s.sends.handed.recordedIn(agentapi.History{Items: s.items.all})
	return found
}

// arrivedLocked ends the doubt about s's last message once the conversation
// shows it, so what waited for its outcome goes on (uamSendGuardLocked). The
// caller holds mu and publishes the change.
func (m *Manager) arrivedLocked(s *webSession) {
	if s.sends.last == nil || s.sends.last.Status != SubmissionUncertain || !s.arrived(s.sends.last.RequestID) {
		return
	}
	id := s.sends.last.RequestID
	s.sends.submissions = slices.DeleteFunc(s.sends.submissions, func(sub Submission) bool { return sub.RequestID == id })
	m.noteSubmissionLocked(s, Submission{RequestID: id, Status: SubmissionAccepted, Time: m.now()})
}

// loadedSentPrompt is web's saved message whose outcome is not known, nil
// when there is none. One saved before the Thread's last change is of the
// past: an older version, which keeps it unread, went on with the Thread.
func loadedSentPrompt(web *store.WebState) *sentPrompt {
	var p sentPrompt
	if len(web.SentPrompt) == 0 || json.Unmarshal(web.SentPrompt, &p) != nil || !p.wellFormed() || !p.UpdatedAt.Equal(web.UpdatedAt) {
		return nil
	}
	p.checked = make(chan struct{})
	return &p
}

// recordedIn reports whether h, the conversation's record, holds the
// message. known is false when the record does not tell.
func (p *sentPrompt) recordedIn(h agentapi.History) (found, known bool) {
	items := h.Items
	after := slices.IndexFunc(items, func(it agentapi.Item) bool { return p.After != "" && it.ID == p.After })
	items = items[after+1:]
	// A record keeps milliseconds.
	text, since := strings.TrimSpace(p.Text), p.SentAt.Truncate(time.Millisecond)
	known = !h.Truncated // a cut record may have lost it
	for _, it := range items {
		if it.AgentID != "" || it.Kind != agentapi.ItemUser || strings.TrimSpace(it.Text) != text || after < 0 && it.Time.Before(since.Add(-clockSlack)) {
			continue
		}
		// Messages without words differ by their uploads. The record names
		// no project files, so only its place tells one with those.
		same := text != "" || slices.EqualFunc(it.Attachments, p.Attachments, func(a, b agentapi.Attachment) bool { return a.Name == b.Name }) && (len(p.Files) == 0 || after >= 0)
		if same && (after >= 0 || !it.Time.Before(since)) {
			return true, true
		}
		known = false
	}
	return false, known
}

// resend sends the message r.sent, which leads s's paused queue because the
// stop surely kept it from the agent, as the owner sent it. What cannot be
// sent goes back there, but the message of a Ship the owner stopped. The caller
// holds s.op.
func (m *Manager) resend(r interruptedTurn) {
	s, p := r.s, r.sent
	m.mu.Lock()
	m.awaitQueueLocked(s)
	if !m.canResumeLocked(&r) || !r.sentLeads() {
		m.logThread(s.id, "turn not resumed", "reason", "the owner was here first")
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	p.QueuedPrompt = s.queue.prompts[0] // the owner can have edited it
	s.queue.prompts = slices.Delete(s.queue.prompts, 0, 1)
	if !r.openQueueLocked() && len(s.queue.prompts) == 0 {
		s.queue.paused = false
	}
	s.queue.sending, s.queue.changed = &p.QueuedPrompt, true
	m.changedLocked(s, before)
	m.mu.Unlock()
	in := turnInput{text: p.Text, files: p.Files, settings: &p.Settings, resend: &r}
	for _, a := range p.Attachments {
		in.attachments = append(in.attachments, a.ID)
	}
	var sub Submission
	err := m.refuseSignedOut(s, in.settings)
	if err == nil {
		sub, err = m.send(s, in, p.RequestID)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	before = m.summaryLocked(s)
	s.queue.sending = nil
	if err == nil && sub.Status != SubmissionRejected || s.sends.message != nil || s.removed {
		return // s.sends.message: another stop cut it, and the next start decides
	}
	if s.shipStopped(p.RequestID) {
		// It is gone with its Ship, and what waited behind it goes.
		m.backInQueueLocked(s, p)
		m.changedLocked(s, before)
		m.kickDrainLocked(s)
		return
	}
	m.backInQueueLocked(s, p)
	m.changedLocked(s, before)
	m.warnThread(s.id, "could not send a message a stop kept from the agent", "request", p.RequestID, "status", sub.Status, "reason", feature.Reason(err), "error", err)
}

// checkSent decides, once and soon after the start, what became of s's
// unconfirmed message. What the owner sends meanwhile waits for it
// (awaitConfirmed). A service that ends first leaves it to the next start.
func (m *Manager) checkSent(s *webSession, p *sentPrompt) {
	defer m.wg.Done()
	defer close(p.checked)
	defer log.Recover("check of a message cut on its way", &m.mu)
	ctx, cancel := context.WithTimeout(m.ctx, openTimeout)
	defer cancel()
	m.mu.Lock()
	convID, workdir := s.convID, s.workdir
	m.mu.Unlock()
	var h agentapi.History
	err := errors.New("this provider cannot show the record")
	if reader, _ := m.providers[s.provider].(agentapi.HistoryReader); reader != nil {
		for range sentReads {
			if h, err = m.readHistory(ctx, reader, convID, workdir); err == nil || errors.Is(err, agentapi.ErrConversationNotFound) {
				break
			}
		}
	}
	found, known := p.recordedIn(h)
	if err != nil {
		// Without a record nothing arrived, unless uam knew there was one.
		known = errors.Is(err, agentapi.ErrConversationNotFound) && p.After == ""
		log.Warn("read the record of a message cut on its way failed", "thread", s.id, "error", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.closed && !s.removed {
		before := m.summaryLocked(s)
		m.confirmSentLocked(s, found, known)
		m.changedLocked(s, before)
		m.startWaitingLocked()
	}
}

// confirmSentLocked ends the wait of s's unconfirmed message. One found in
// the record was accepted. Any other never arrived, or, marked, the record
// does not tell: it goes back to the queue. The caller holds mu and publishes
// the change.
func (m *Manager) confirmSentLocked(s *webSession, found, known bool) {
	p := s.sends.unconfirmed
	s.sends.unconfirmed = nil
	if found {
		s.sends.submissions = slices.DeleteFunc(s.sends.submissions, func(sub Submission) bool { return sub.RequestID == p.RequestID })
		m.noteSubmissionLocked(s, Submission{RequestID: p.RequestID, Status: SubmissionAccepted, Time: m.now()})
		for _, a := range p.Attachments {
			if u := s.uploads[a.ID]; u != nil && u.UsedAt.IsZero() {
				u.UsedAt, u.unsaved = m.now(), true // the next sweep writes it
			}
		}
	} else {
		p.Unchecked = !known
		m.backInQueueLocked(s, p)
	}
	m.persistLocked(s)
	m.logThread(s.id, "message UAM was sending as it stopped", "request", p.RequestID, "arrived", found, "checked", known)
}

// backInQueueLocked puts p, which the agent does not have as far as uam
// knows, at the front of s's queue. It waits there for resumeTurn or the
// owner, and its request may be sent again. A stopped Ship's does not come
// back, as if the owner had removed it there. The caller holds mu and publishes
// the change.
func (m *Manager) backInQueueLocked(s *webSession, p *sentPrompt) {
	s.sends.forgetLocked(p.RequestID)
	if s.sends.message != nil && s.sends.message.RequestID == p.RequestID {
		s.sends.message = nil // else the next start puts it back again
	}
	p.back = true
	if s.shipStopped(p.RequestID) {
		m.logDroppedLocked(s, p.RequestID, "the owner stopped its Ship")
		return
	}
	// The continuation of what the restart stopped goes before it.
	at := 0
	if len(s.queue.prompts) > 0 && s.queue.prompts[0].resume != nil {
		at = 1
	}
	s.queue.prompts = slices.Insert(s.queue.prompts, at, p.QueuedPrompt)
	s.queue.pauseLocked(s.turn.provCount)
	if !p.Steer && s.base == StateInterrupted {
		// It began no turn, or none uam knows of. The state stays: a
		// continuation of the stopped work may be due (resumeTurn).
		why := unsentDetail
		if p.Unchecked {
			why = uncheckedDetail
		}
		s.detail = strings.TrimSpace(why + " " + alsoRan(p.Work))
	}
	m.broadcastSubmissionLocked(s, Submission{RequestID: p.RequestID, Status: SubmissionQueued, Time: m.now()})
}

// forgetLocked drops the outcome kept for reqID, whose message waits in
// the queue again: its next send is no repeat. The caller holds mu.
func (sends *threadSends) forgetLocked(reqID string) {
	sends.submissions = slices.DeleteFunc(sends.submissions, func(sub Submission) bool { return sub.RequestID == reqID })
	sends.ledgerLocked(reqID, nil)
	if sends.last != nil && sends.last.RequestID == reqID {
		sends.last = nil
	}
}

// steerTaken notes that conv holds p, a message for the running turn, as its
// message id. It arrives only with the turn's next step: until the conversation
// has it, a stop can drop it and a restart can lose it.
func (m *Manager) steerTaken(s *webSession, conv agentapi.Conversation, p *sentPrompt, id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	arrived := slices.ContainsFunc(s.items.all, func(it agentapi.Item) bool { return it.ID == id && it.AgentID == "" && it.SteerStatus == "" })
	if id == "" || arrived || s.removed {
		return
	}
	p.itemID = id
	s.sends.steered = append(s.sends.steered, p)
	if s.conv != conv {
		// The provider ended before it said so.
		before := m.summaryLocked(s)
		m.steeredBackLocked(s, true)
		m.changedLocked(s, before)
	}
	m.persistLocked(s)
}

// steeredBackLocked puts the messages steerTaken noted back at the front of the
// queue, paused; unchecked marks them as ones that may have arrived. The caller
// holds mu and publishes the change.
func (m *Manager) steeredBackLocked(s *webSession, unchecked bool) {
	dropped := s.sends.steered
	if s.conv == nil || s.conv != s.sends.unusedIn {
		s.sends.unused = nil // a closed conversation uses none
	}
	s.sends.unused = slices.DeleteFunc(s.sends.unused, func(p *sentPrompt) bool {
		return !slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == p.RequestID })
	})
	s.sends.steered, s.sends.unused, s.sends.unusedIn = nil, append(s.sends.unused, dropped...), s.conv
	for _, p := range slices.Backward(dropped) {
		p.Unchecked, p.Returned = unchecked, !unchecked
		m.backInQueueLocked(s, p)
	}
}

// steerSeenLocked follows the messages steerTaken noted: one the conversation
// now holds has arrived. A turn that a stop or a failure ended drops all it did
// not use, and they are back at the front of the queue, paused. The caller
// holds mu and publishes the change.
func (m *Manager) steerSeenLocked(s *webSession, it agentapi.Item) {
	is := func(p *sentPrompt) bool { return p.itemID == it.ID && it.AgentID == "" }
	if i := slices.IndexFunc(s.sends.unused, is); i >= 0 && it.SteerStatus == "" {
		m.usedAfterAllLocked(s, s.sends.unused[i])
		return
	}
	i := slices.IndexFunc(s.sends.steered, is)
	switch {
	case i < 0 || it.SteerStatus == agentapi.SteerAccepted:
		return
	case it.SteerStatus == "":
		s.sends.steered = slices.Delete(s.sends.steered, i, i+1)
	default:
		m.steeredBackLocked(s, false)
	}
	m.persistLocked(s)
}

// mayBeUsed reports whether the agent may have q, which a turn gave back: the
// conversation of that turn, which shows it if the provider uses it after all,
// is closed since. q then goes only when the owner says so (ownerSends).
func (s *webSession) mayBeUsed(q *QueuedPrompt) bool {
	return q.Returned && (s.conv == nil || s.conv != s.sends.unusedIn)
}

// ownerSends notes that the owner has q sent, also when the agent may have it.
func (q *QueuedPrompt) ownerSends() { q.Returned = false }

// usedAfterAllLocked takes p, which its failed turn did not use, out of s's
// queue: the provider began a turn with it a moment later. One the owner
// changed there meanwhile is another message. The caller holds mu and publishes
// the change.
func (m *Manager) usedAfterAllLocked(s *webSession, p *sentPrompt) {
	s.sends.unused = slices.DeleteFunc(s.sends.unused, func(q *sentPrompt) bool { return q == p })
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == p.RequestID && q.Text == p.Text })
	if q := s.queue.sending; q != nil && q.RequestID == p.RequestID && q.Text == p.Text {
		s.sends.usedNow = p.RequestID
	}
	if i < 0 {
		return
	}
	s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
	if len(s.queue.prompts) == 0 {
		s.queue.paused = false
	}
	s.queue.changed = true
	m.noteSubmissionLocked(s, Submission{RequestID: p.RequestID, Status: SubmissionAccepted, Time: m.now()})
	m.persistLocked(s)
}

// awaitConfirmed waits for the start's check of s's last message, when it
// still runs, and reports whether that message then went back to the queue,
// or is there and uam is about to send it (resumeTurn): nothing goes before
// it unless the owner says so. The caller holds s.op, not mu.
func (m *Manager) awaitConfirmed(s *webSession) (back bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := s.sends.unconfirmed; p != nil {
		m.mu.Unlock()
		<-p.checked // ends with the read, its time limit or the service
		m.mu.Lock()
		return p.back
	}
	r := s.resume.interrupted
	return r != nil && r.sent != nil && r.sent.back && r.sentLeads() && m.canResumeLocked(r)
}

// uncheckedLocked reports whether a message waits in s's queue that may
// already have arrived. The caller holds mu.
func (s *webSession) uncheckedLocked() bool {
	return slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.Unchecked })
}

// keptMessage is the message that goes in place of a continuation still to be
// sent, as it is in the queue now, or as resend took it from there; nil for
// none. The caller holds mu.
func (s *webSession) keptMessage() *sentPrompt {
	r := s.dueResume()
	if r == nil {
		return nil
	}
	q := s.takenHead()
	if q == nil || r.sent == nil || q.RequestID != r.sent.RequestID {
		if !r.sentLeads() {
			return nil
		}
		q = &s.queue.prompts[0]
		if q.resume != nil {
			q = &s.queue.prompts[1]
		}
	}
	p := *r.sent
	p.QueuedPrompt = *q
	return &p
}

// savedResumeTurn is the state s's continuation goes on from, to save for the
// next start. Once the owner took back the message that was to go in its
// place, only the stopped work is left to continue (resumableLocked). The
// caller holds mu.
func (s *webSession) savedResumeTurn() string {
	r := s.dueResume()
	switch {
	case s.resume.state == "" || r == nil || s.sends.message != nil || s.keptMessage() != nil || !r.tookBack():
		return s.resume.state
	case r.work == nil:
		return ""
	}
	return resumeBackground
}

// savedSentPrompt is the message to save with s: the one on its way, or one a
// stop left undecided. One that is to go in place of a continuation is decided
// again by the next start (resend).
func (s *webSession) savedSentPrompt() *sentPrompt {
	p := cmp.Or(s.sends.message, s.sends.unconfirmed, s.keptMessage())
	if n := len(s.sends.steered); p == nil && n > 0 {
		p = s.sends.steered[n-1]
	}
	if p == nil {
		return nil
	}
	saved := *p
	saved.UpdatedAt = s.updatedAt
	return &saved
}
