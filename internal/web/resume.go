package web

import (
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// An interruptedTurn belongs to a single startup. A fresh continuation goes
// through the usual provider, permissions and submission checks. The previous
// prompt, tool calls and queued messages are never replayed.
type interruptedTurn struct {
	s     *webSession
	state string
	seq   uint64
}

func (r interruptedTurn) prompt() string {
	switch r.state {
	case StateAwaitingAnswer:
		return "UAM restarted while you were waiting for my answer. Ask the unanswered question again now by calling the same tool that asked it (ask_user or another tool's form), with exactly the same wording, fields and choices. Wait for my answer. Do not assume an answer or take any other action first."
	case StateAwaitingPermission:
		return "UAM restarted while you were waiting for permission. The restart grants no approval. Check the current state, then call the tool that needed permission again directly: uam asks me for permission when you do. Do not ask me for permission with ask_user or in a message. Do not repeat completed actions."
	default:
		return "UAM restarted during your last turn. Check the conversation and workspace for what already completed, then continue the unfinished work. Do not repeat completed actions. Ask me before retrying any action whose outcome is uncertain."
	}
}

// kind is the continuation's TurnTiming.UAMPrompt.
func (r interruptedTurn) kind() string {
	switch r.state {
	case StateAwaitingAnswer:
		return "resume_answer"
	case StateAwaitingPermission:
		return "resume_permission"
	default:
		return "resume"
	}
}

// The caller holds m.mu. Recheck after a slow provider open or git write.
func (m *Manager) canResumeLocked(r *interruptedTurn) bool {
	s := r.s
	return m.settings.ResumeInterrupted && !m.closed && !s.removed && s.stage == StageActive &&
		s.state() == StateInterrupted && s.turnSeq == r.seq && s.convID != "" &&
		s.routineID == "" && s.ownerStop == 0 && !s.budget.Reached && s.wrap == nil &&
		m.uamSendGuardLocked(s) == nil
}

// errUncertainSend refuses a turn uam would send by itself while the last
// message's outcome is not confirmed.
var errUncertainSend = newError(http.StatusConflict, "the last message's outcome is not confirmed")

// errBudgetHold refuses a turn uam would send by itself past the Thread's
// budget.
var errBudgetHold = newError(http.StatusConflict, "Thread budget reached")

// uamSendGuardLocked is why uam must not send s a turn by itself now (a
// continuation after a restart, a spec step): the Thread is read-only, a
// rewind is not reconciled, or the last message's outcome is unknown. Its
// sends also pass refuseSignedOut, as the owner's do. The caller holds mu.
func (m *Manager) uamSendGuardLocked(s *webSession) error {
	if err := s.readOnlyLocked(); err != nil {
		return err
	}
	if err := s.rewindHoldLocked(); err != nil {
		return err
	}
	if s.last != nil && s.last.Status == SubmissionUncertain || specMaybeSent(s.spec) {
		return errUncertainSend
	}
	if s.budget.Reached {
		return errBudgetHold
	}
	return nil
}

// Open conversations serially so a restart does not launch every runtime at once.
func (m *Manager) resumeInterrupted(turns []interruptedTurn) {
	defer m.wg.Done()
	defer log.Recover("resume interrupted turns", &m.mu)
	for _, r := range turns {
		m.resumeTurn(r)
	}
}

func (m *Manager) resumeTurn(r interruptedTurn) {
	s := r.s
	s.op.Lock()
	defer s.op.Unlock()
	defer func() {
		m.mu.Lock()
		s.resuming = false
		m.mu.Unlock()
	}()
	m.mu.Lock()
	ok := m.canResumeLocked(&r)
	m.mu.Unlock()
	if !ok {
		return
	}
	id, err := newUUID()
	if err == nil {
		err = m.refuseSignedOut(s, nil)
	}
	var sub Submission
	if err == nil {
		sub, err = m.send(s, turnInput{text: r.prompt(), resume: &r}, id)
	}
	if err != nil || sub.Status != SubmissionAccepted {
		log.Warn("could not resume interrupted turn", "session", s.id, "status", sub.Status, "error", err)
	}
}
