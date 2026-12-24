package web

import (
	"net/http"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// settledAs is a settled Thread as it was before the prompt that reopens it.
type settledAs struct {
	settledAt, updatedAt, interruptedAt time.Time
	settledBy, base, detail, stopCode   string
	model, effort, contextSize          string
	failKind                            agentapi.ErrorKind
	context                             *agentapi.Context
	unseenEnd                           bool
	// reserved is the prompt's request ID once reservePrompt recorded it.
	reserved string
}

// reopenWorktree brings back the worktree of the settled s for a prompt that
// reopens it, and keeps it from removal until release runs. When s is settled
// by then, its worktree goes again, as at its settling. The caller holds s.op.
func (m *Manager) reopenWorktree(s *webSession) (release func(), err error) {
	m.mu.Lock()
	if s.folder.place == nil || s.folder.place.Worktree == "" {
		m.mu.Unlock()
		return func() {}, nil
	}
	path := s.folder.place.Worktree
	free := m.holdWorktreeLocked(path)
	m.mu.Unlock()
	release = func() {
		free()
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.stage == StageSettled {
			m.kickWorktreeRemoveLocked(s)
		}
	}
	// A removal under way ends first (restoreWorktree); none starts from here on.
	done, err := m.beginChange()
	if err == nil {
		defer done()
		if err = m.restoreWorktree(m.ctx, s); err != nil {
			err = newError(http.StatusConflict, "%s", shortError(err))
		}
	}
	if err != nil {
		release()
		return nil, err
	}
	return release, nil
}

// reopenForPromptLocked makes the settled s active for a prompt. Until the
// agent gets the prompt, or the queue has it, s.settle.reopening tells what
// settleAgainLocked puts back. The caller holds s.op and mu.
func (m *Manager) reopenForPromptLocked(s *webSession) error {
	was := &settledAs{settledAt: s.settle.at, settledBy: s.settle.by, updatedAt: s.updatedAt, interruptedAt: s.resume.interruptedAt, base: s.base, detail: s.detail, failKind: s.failKind,
		stopCode: s.stop.code, unseenEnd: s.unseenEnd, model: s.model, effort: s.effort, contextSize: s.contextSize, context: s.usage.context}
	if _, err := m.restageLocked(s, StageActive, ""); err != nil {
		return err
	}
	s.settle.reopening = was
	m.logThread(s.id, "thread stage changed", "stage", stageName(StageActive), "by", "a message")
	return nil
}

// settleAgainLocked settles s as it was before the prompt that reopened it
// and was not taken, and returns the conversation to close outside mu, or nil.
// The messages other Threads sent it meanwhile end as at a settling. It does
// nothing for any other Thread. The caller holds mu.
func (m *Manager) settleAgainLocked(s *webSession) agentapi.Conversation {
	was := s.settle.reopening
	if was == nil {
		return nil
	}
	s.settle.reopening = nil
	if was.reserved != "" {
		// The provider did not get it, so a retry with its ID may send it.
		s.sends.ledgerLocked(was.reserved, nil)
		s.sends.message = nil
	}
	before := m.summaryLocked(s)
	if s.folder.setup != nil {
		m.stopSetupLocked(s)
	}
	m.finishOpeningLocked(s)
	var conv agentapi.Conversation
	if s.conv != nil {
		conv = m.disconnectLocked(s, "the message that reopened the thread was not taken")
	}
	s.limit.starting = false
	s.setBase(was.base, was.detail)
	s.failKind, s.resume.interruptedAt, s.stop.code, s.unseenEnd = was.failKind, was.interruptedAt, was.stopCode, was.unseenEnd
	s.model, s.effort, s.contextSize, s.usage.context = was.model, was.effort, was.contextSize, was.context
	s.stage, s.settle.at, s.settle.by = StageSettled, was.settledAt, was.settledBy
	// The pages that saw it active hear of it. No turn ended and nobody settled
	// it just now, so it is no news to the owner or to its creator.
	before.Stage, before.State = s.stage, s.state()
	s.sends.undone = true
	if n := len(s.queue.prompts); n > 0 {
		// What another Thread or uam put there meanwhile does not wait in a
		// settled Thread. The note a wake was for stays for the next prompt.
		s.queue.prompts = slices.DeleteFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !validRequestID(q.RequestID) })
		if len(s.queue.prompts) < n {
			s.queue.changed, s.queue.paused = true, s.queue.paused && len(s.queue.prompts) > 0
			m.forgetStartLocked(s)
			m.changedLocked(s, before)
		}
	}
	s.updatedAt = was.updatedAt // last: a changed queue is activity
	s.persisted = s.key()
	m.persistLocked(s)
	m.changedLocked(s, before)
	s.sends.undone = false
	m.endMessagesLocked(s, stageVerb(s.stage))
	m.logThread(s.id, "thread stage changed", "stage", stageName(StageSettled), "by", "a message that was not taken")
	return conv
}

// settleAgain is settleAgainLocked, with the conversation closed and the
// stage saved. The caller holds s.op.
func (m *Manager) settleAgain(s *webSession) {
	m.mu.Lock()
	undone := s.settle.reopening != nil
	conv := m.settleAgainLocked(s)
	m.mu.Unlock()
	if conv != nil {
		m.closeConversation(conv)
	}
	if !undone {
		return
	}
	if err := m.flush(); err != nil {
		log.Warn("persist web task stage failed", "thread", s.id, "error", err)
	}
}
