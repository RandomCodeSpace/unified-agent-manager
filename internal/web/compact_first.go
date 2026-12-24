package web

import (
	"errors"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// "Compact first" (docs/guide/usage-and-budgets.md "Compact first"): once a
// Thread's prompt cache has expired, its whole context is billed again with
// the next prompt, so the owner may have that prompt compact the
// conversation first. The owner chooses it for each prompt; uam never
// compacts a cold Thread by itself.

// compactFirstSendsAnyway is what happens to a prompt whose compaction
// failed: true sends it as it is, with a notice; false leaves it in the
// paused queue for the owner.
const compactFirstSendsAnyway = true

// compactFirstNote is the notice of a compaction that failed before its prompt.
const compactFirstNote = "Compact first did not work, so the message was sent without it: "

// threadCompaction is the compaction of a Thread's conversation; not persisted.
type threadCompaction struct {
	// running is set while the open conversation compacts, and background
	// while it compacts beside the running turn.
	running, background bool
	// at is the compaction threshold, in percent, the conversation was last
	// opened with.
	at int
	// summary is the summary of the latest compaction.
	summary string
}

// compactFirstFrom is when a prompt to s may first be sent with "Compact
// first": when the prompt cache of its last model call expires. Zero while
// that is not on offer: the expiry is not known, a turn runs, the
// conversation compacts or prompts wait, or the context is too small to pay
// the compaction back. The caller holds mu.
func (s *webSession) compactFirstFrom() time.Time {
	c := s.usage.context
	if c == nil || s.stage != StageActive || busy(s.state()) || s.compaction.running && s.conv != nil || s.queue.sending != nil || len(s.queue.prompts) > 0 {
		return time.Time{}
	}
	// The size gate: offered from half the model's window.
	if c.Used*2 < c.Limit {
		return time.Time{}
	}
	return c.CacheExpiresAt
}

// compactFirst compacts s's conversation for the queued prompt head, which
// asked for it, on the /compact command's own path, then lets the queue go
// on. The prompt stays queued meanwhile, so a Stop, an edit or its removal
// still reach it. The caller holds s.op.
func (m *Manager) compactFirst(s *webSession, head QueuedPrompt) {
	id, err := newUUID()
	if err == nil {
		var sub Submission
		sub, err = m.executeCommandLocked(s, CommandRequest{RequestID: id, Name: "compact"}, head.stopMark)
		if err == nil && sub.Status != SubmissionAccepted {
			err = errors.New(sub.Error)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		// The service is stopping: the prompt stays queued as it is, and
		// compacts first once the owner resumes the queue.
		return
	}
	before := m.summaryLocked(s)
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == head.RequestID })
	if i >= 0 {
		// One try: the prompt is sent next, compacted or not.
		s.queue.prompts[i].CompactFirst = false
		s.queue.changed = true
	}
	if err != nil {
		log.Warn("web compact first failed", "thread", s.id, "error", err)
		// The failed command paused the queue (saveCommandSubmission); only
		// the owner's Stop since keeps it paused.
		s.queue.paused = len(s.queue.prompts) > 0 && (!compactFirstSendsAnyway || s.stop.ownerSeq > head.stopMark)
		if i >= 0 && !s.queue.paused {
			m.upsertItemLocked(s, agentapi.Item{ID: "compact-first-" + head.RequestID, Kind: agentapi.ItemNotice, Text: compactFirstNote + shortError(err), Time: m.now()}, true)
		}
	}
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
}
