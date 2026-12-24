package web

import (
	"cmp"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Threads that wait to start (docs/guide/threads.md "Threads that wait to
// start"). While as many Threads work as the owner's limit allows, a turn
// that would start waits at the head of its Thread's queue, marked Waits, and
// so does the first turn of a Thread that starts after another one. The mark
// is not a pause: a paused queue does not hold a marked prompt, and a pause
// takes the marks off (pauseQueueLocked).
//
// Nothing counts the places: takesPlace reads each Thread's state, so a place
// is free as soon as its Thread no longer works. Every change of a Thread
// (changedLocked) and every other thing that may free a place calls
// startWaitingLocked, which only kicks drains; a drain asks mayStartLocked
// under the lock before it takes the prompt, so two never take one place.
// thread_limit_events_test.go lists what each field read here holds back and
// what calls startWaitingLocked at its end.

// threadLimit is a Thread's place among the Threads that may work at once.
type threadLimit struct {
	// starting is set while a send that is not the drain's starts a turn, or
	// the drain compacts first: the Thread has its place (takesPlace).
	starting bool
	// placed is set once the setup of its worktree ended, which the Thread
	// had its place for: the turn that follows has it too.
	placed bool
	// startAfter is the Thread this one's first turn waits for, nil for
	// none; replaced, never changed in place.
	startAfter *store.WebStartAfter
	// shownWaiting is the published summary's Waiting: what it follows can
	// change with no change of the Thread itself (startWaitingLocked).
	shownWaiting WaitingToStart
}

// takesPlace reports whether s takes one of the limit's places: its turn
// runs or is being started, also while its worktree is set up for it. A
// Thread that waits for the owner takes none.
// Neither does one that waits for a message's answer or a Thread it started:
// its own turn has ended. The caller holds mu.
func (s *webSession) takesPlace() bool {
	return s.limit.starting || s.queue.sending != nil || s.folder.setup != nil || s.state() == StateWorking
}

// continues reports whether q goes on with work that waited for another
// Thread (the reply to a message, the end of a Thread it started) or was
// started by the owner's Start now: the limit does not hold it.
func (q *QueuedPrompt) continues() bool {
	return q.now || strings.HasPrefix(q.RequestID, replyRequestPrefix) || q.wakes()
}

// goesOn reports whether the limit does not hold q, a prompt of s: it
// continues work, or its worktree was set up for it.
func (s *webSession) goesOn(q *QueuedPrompt) bool {
	return q.continues() || s.limit.placed && len(s.queue.prompts) > 0 && q == &s.queue.prompts[0]
}

// typed reports whether the owner typed q, a prompt of s: not another
// Thread, uam, or what started the Thread for an agent or a routine. A
// message a stop kept from the agent goes with the continuation before it,
// also while uam still looks whether it arrived.
func (s *webSession) typed(q *QueuedPrompt) bool {
	if q.resume != nil {
		return s.sends.unconfirmed != nil || q.resume.sentLeads()
	}
	started := q.Launch && (s.origin.spawnedBy != "" || s.origin.routineID != "" || s.origin.autoInvestigation)
	return q.From == nil && !isPeerRequest(q.RequestID) && !started
}

// lineOrder orders two waiting Threads by their next prompts: first what the
// limit does not hold, so it takes a free place when there is one, then what
// the owner typed, then the oldest.
func lineOrder(a *webSession, p *QueuedPrompt, b *webSession, q *QueuedPrompt) int {
	first := func(x, y bool) int {
		switch {
		case x == y:
			return 0
		case x:
			return -1
		}
		return 1
	}
	return cmp.Or(first(a.goesOn(p), b.goesOn(q)), first(a.typed(p), b.typed(q)), p.QueuedAt.Compare(q.QueuedAt), a.createdAt.Compare(b.createdAt), cmp.Compare(a.id, b.id))
}

// nextPrompt is what s sends next: the retry of its failed turn that is due
// and waits for a place, else its queue's head; nil for nothing. The caller
// holds mu.
func (s *webSession) nextPrompt() *QueuedPrompt {
	switch {
	case s.retry.due:
		return s.retryPrompt()
	case len(s.queue.prompts) > 0:
		return &s.queue.prompts[0]
	}
	return nil
}

// retryPrompt stands for the retry of s's failed turn in the line, which it
// never leaves for the queue. Its place is that of the turn it goes on with.
// The caller holds mu.
func (s *webSession) retryPrompt() *QueuedPrompt {
	return &QueuedPrompt{RequestID: retryRequestPrefix, QueuedAt: s.lastTurnAt(), Waits: s.retry.due, Settings: PromptSettings{Model: s.model}}
}

// lastTurnAt is when s's last turn began. The caller holds mu.
func (s *webSession) lastTurnAt() time.Time {
	if n := len(s.turn.timings); n > 0 {
		return s.turn.timings[n-1].StartedAt
	}
	return s.createdAt
}

// inLineLocked reports whether s has a prompt that nothing but a place, the
// Thread it starts after or its provider's sign-in holds. What anything else
// holds (a pause, a Stop, a budget, a compaction, a backup, an answer that is
// due) is not in the line, and the next Thread starts. The caller holds mu.
func (m *Manager) inLineLocked(s *webSession) bool {
	q := s.nextPrompt()
	return q != nil && !m.closed && m.backups.hold == nil && !s.removed && s.stage == StageActive &&
		(!s.queue.paused || q.Waits) && !s.takesPlace() && !busy(s.state()) && (!s.compaction.running || s.conv == nil) &&
		(!s.queue.refused || s.conv == nil) && !s.budget.limit.Reached && s.stop.ownerSeq <= q.stopMark && !s.heldForAnswer(q)
}

// waitsLocked reports whether s waits to start. The caller holds mu.
func (m *Manager) waitsLocked(s *webSession) bool {
	q := s.nextPrompt()
	return q != nil && q.Waits && m.inLineLocked(s)
}

// canRunLocked reports whether s's provider can run its next prompt: it is
// not signed out. The caller holds mu.
func (m *Manager) canRunLocked(s *webSession) bool {
	return m.runsLocked(s.provider, s.nextModel())
}

// nextModel is the model s's next prompt runs on. The caller holds mu.
func (s *webSession) nextModel() string {
	if q := s.nextPrompt(); q.From == nil {
		return q.Settings.Model
	}
	return s.model
}

// waitingLocked is why s waits to start, for its summary. The caller holds
// mu.
func (m *Manager) waitingLocked(s *webSession) WaitingToStart {
	switch a := s.limit.startAfter; {
	case !m.waitsLocked(s):
		return WaitingToStart{}
	case a != nil:
		return WaitingToStart{Reason: "thread", Thread: a.Thread, Title: a.Title, Ended: a.Ended}
	case m.infos[s.provider].Starting: // its first answer since uam started is due
		return WaitingToStart{Reason: "restart", Retry: s.retry.due}
	case !m.canRunLocked(s):
		return WaitingToStart{Reason: "account", Retry: s.retry.due}
	case m.awaitsRestartLocked(s):
		return WaitingToStart{Reason: "restart", Retry: s.retry.due}
	}
	return WaitingToStart{Reason: "limit", Limit: m.settings.ThreadLimit, Retry: s.retry.due}
}

// mayStartLocked reports whether a turn of s may start with q now: the
// Thread it starts after is done, the provider it waits for can run it, and a
// place is left once every working Thread and every Thread before it in the
// line has one. The caller holds mu.
func (m *Manager) mayStartLocked(s *webSession, q *QueuedPrompt) bool {
	if s.goesOn(q) {
		return true
	}
	if s.limit.startAfter != nil || q.Waits && (m.awaitsRestartLocked(s) || !m.canRunLocked(s)) {
		return false
	}
	free := m.settings.ThreadLimit
	if free == 0 {
		return true
	}
	for _, o := range m.sessions {
		if o != s && (o.takesPlace() || m.nextLocked(o) && lineOrder(o, o.nextPrompt(), s, q) < 0) {
			free--
		}
	}
	return free > 0
}

// newWaitsLocked reports whether in, sent to the quiet s as reqID, waits to
// start: it goes behind what already waits there, or may not start now. The
// first message of a Thread stopped while it opened does not wait: its send
// records the stop. The caller holds mu.
func (m *Manager) newWaitsLocked(s *webSession, in turnInput, reqID string) bool {
	if spawn := m.spawns[s.id]; spawn != nil && spawn.stopped {
		return false
	}
	return m.waitsLocked(s) || !m.mayStartLocked(s, &QueuedPrompt{RequestID: reqID, QueuedAt: m.now(), Launch: in.launch})
}

// nextLocked reports whether only a place holds s's next prompt. The caller
// holds mu.
func (m *Manager) nextLocked(s *webSession) bool {
	return m.inLineLocked(s) && s.limit.startAfter == nil && m.canRunLocked(s) && !m.awaitsRestartLocked(s)
}

// awaitsRestartLocked reports whether a planned restart of uam holds s, which
// waits to start: the restart comes once the running turns ended, and the
// line goes on after it. What the restart would lose starts before it. The
// caller holds mu.
func (m *Manager) awaitsRestartLocked(s *webSession) bool {
	return m.binary != nil && m.binary.pending() && m.waitsLocked(s) && !s.goesOn(s.nextPrompt()) && m.onlyWaitsLocked(s)
}

// onlyWaitsLocked reports whether s does nothing but wait to start, with
// nothing in its queue that a restart of uam would lose or pause. The caller
// holds mu.
func (m *Manager) onlyWaitsLocked(s *webSession) bool {
	if !m.waitsLocked(s) || slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !q.Waits && !s.queue.paused || q.From != nil && q.From.Reply }) {
		return false
	}
	// What else would keep it from being put away?
	queue := s.queue.prompts
	s.queue.prompts = nil
	defer func() { s.queue.prompts = queue }()
	return !s.runsOrWaitsLocked()
}

// startWaitingLocked starts the Threads that wait and now may start, in
// their order. A spare call is harmless, and cheap while no Thread waits. A
// look that changes a Thread is called again from changedLocked: that is one
// more look at the end, not one inside it. The caller holds mu.
func (m *Manager) startWaitingLocked() {
	if !m.lineOpen || m.closed || !m.lineUsed {
		return
	}
	m.lineAgain = true
	if m.lineLooking {
		return
	}
	m.lineLooking = true
	defer func() { m.lineLooking = false }()
	for m.lineAgain {
		m.lineAgain = false
		m.lookAtLineLocked()
	}
}

// lookAtLineLocked is one look at every Thread for startWaitingLocked. It
// clears lineUsed when none waits.
func (m *Manager) lookAtLineLocked() {
	m.lineLooks++
	used := false
	var line []*webSession
	limit, taken := m.settings.ThreadLimit, 0
	for _, s := range m.sessions {
		used = used || s.limit.startAfter != nil || s.retry.due || slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.Waits })
		if s.limit.startAfter != nil {
			m.checkAfterLocked(s)
		}
		m.dropStaleResumeLocked(s)
		if m.waitingLocked(s) != s.limit.shownWaiting {
			before := m.summaryLocked(s)
			before.Waiting = s.limit.shownWaiting
			m.changedLocked(s, before)
		}
		switch {
		case limit > 0 && s.takesPlace():
			taken++
		case (limit > 0 || m.waitsLocked(s)) && m.nextLocked(s):
			line = append(line, s)
		}
	}
	m.lineUsed = used
	slices.SortFunc(line, func(a, b *webSession) int { return lineOrder(a, a.nextPrompt(), b, b.nextPrompt()) })
	for i, s := range line {
		if s.sends.unconfirmed != nil || limit > 0 && taken+i >= limit && !s.goesOn(s.nextPrompt()) {
			continue // the first keeps its place until its message is checked
		}
		if s.retry.due {
			m.retryTimerLocked(s, s.retry.pending, 0)
		} else {
			m.kickDrainLocked(s)
		}
	}
}

// holdHeadLocked marks the prompts of s that wait to start, unless its head
// has the mark: those of a paused queue keep waiting for the owner. The
// caller holds mu.
func (m *Manager) holdHeadLocked(s *webSession) {
	if s.queue.prompts[0].Waits {
		return
	}
	before := m.summaryLocked(s)
	for i := range s.queue.prompts {
		s.queue.prompts[i].Waits = true
	}
	m.lineUsed, s.queue.changed = true, true
	m.changedLocked(s, before)
}

// releasePlace ends s's hold on the place it started a turn with: from now
// on its state says whether it takes one.
func (m *Manager) releasePlace(s *webSession) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.limit.starting {
		before := m.summaryLocked(s)
		s.limit.starting = false
		m.changedLocked(s, before)
	}
	m.startWaitingLocked()
}

// forgetStartLocked forgets what belonged to the message s was to start with,
// which left the queue unsent: the place its worktree's setup kept for it and,
// once nothing else waits there, the Thread it was to start after. The caller
// holds mu and publishes the change.
func (m *Manager) forgetStartLocked(s *webSession) {
	s.limit.placed = false
	if s.limit.startAfter != nil && len(s.queue.prompts) == 0 {
		s.limit.startAfter = nil
		m.persistLocked(s)
	}
}

// checkAfterLocked looks at the Thread s starts after: once that finished,
// with nothing queued and nothing left running, s waits for it no longer. One
// that ended in another way keeps s waiting, and says how, until it works
// again or the owner chooses Start now. The caller holds mu.
func (m *Manager) checkAfterLocked(s *webSession) {
	next := *s.limit.startAfter
	done := false
	o := m.sessions[next.Thread]
	if o != nil {
		next.Title = firstNonEmpty(o.name, o.title, next.Title)
	}
	switch {
	case o == nil:
		next.Ended = "deleted"
	case o.stage == StageArchived:
		next.Ended = StageArchived
	case o.takesPlace() || busy(o.state()) || threadWorking(o) || o.compaction.running && o.conv != nil || o.retry.pending != nil || o.loops.gate != nil || o.resume.interrupted != nil || o.sends.unconfirmed != nil || m.waitsLocked(o):
		next.Ended = ""
	case o.base == StateFailed || o.base == StateIdle && o.sends.last != nil && o.sends.last.Status == SubmissionRejected:
		next.Ended = "failed"
	case o.base == StateCancelled:
		next.Ended = "stopped"
	case o.base == StateInterrupted:
		next.Ended = "interrupted"
	default:
		if next.Ended == StageArchived {
			next.Ended = "" // restored as finished
		}
		done = next.Ended == "" && !o.queued()
	}
	if !done && next == *s.limit.startAfter {
		return
	}
	before := m.summaryLocked(s)
	if s.limit.startAfter = &next; done {
		s.limit.startAfter = nil
	}
	m.persistLocked(s)
	m.changedLocked(s, before)
}

// startAfterOf checks the Thread a new one of project is to start after; nil
// for none.
func (m *Manager) startAfterOf(id, project string) (*store.WebStartAfter, error) {
	if id == "" {
		return nil, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	o := m.sessions[id]
	if o == nil || o.projectID != project || o.stage == StageArchived {
		return nil, newError(http.StatusConflict, "the thread to start after is not in this project, or is archived")
	}
	return &store.WebStartAfter{Thread: id, Title: firstNonEmpty(o.name, o.title)}, nil
}

// startNow has the prompt reqID, which waits to start in s, sent at once,
// above the limit. It reports false when no such prompt waits, and refuses one
// whose provider cannot run it.
func (m *Manager) startNow(s *webSession, reqID string) (bool, error) {
	waits := func() bool { return m.waitsLocked(s) && !s.retry.due && s.queue.prompts[0].RequestID == reqID }
	m.mu.Lock()
	defer m.mu.Unlock()
	m.awaitQueueLocked(s)
	if waits() && !m.canRunLocked(s) {
		model := s.nextModel()
		m.mu.Unlock()
		_, err := m.availableProvider(s.provider, model)
		m.mu.Lock()
		if err != nil {
			return false, err
		}
		m.awaitQueueLocked(s)
	}
	if !waits() {
		return false, nil
	}
	before := m.summaryLocked(s)
	s.queue.prompts[0].now, s.limit.startAfter = true, nil
	m.persistLocked(s)
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
	return true, nil
}

// resumeRequestPrefix marks a continuation that waits to start (resume.go).
const resumeRequestPrefix = "uam-resume-"

// queueResumeLocked puts r's continuation in the line, before what its
// Thread's queue holds. The caller holds mu.
func (m *Manager) queueResumeLocked(r *interruptedTurn) {
	s := r.s
	id, err := newUUID()
	if err != nil {
		log.Warn("resume: generate request id", "thread", s.id, "error", err)
		s.resume.interrupted = nil
		return
	}
	s.queue.prompts = slices.Insert(s.queue.prompts, 0, QueuedPrompt{RequestID: resumeRequestPrefix + id, Text: r.prompt(), QueuedAt: s.lastTurnAt(), Waits: true, resume: r,
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}})
	m.lineUsed = true
}

// resumeMark is what markResumeLocked saved, for a send to put back when the
// agent did not get its prompt.
type resumeMark struct {
	turn string
	work *store.WebWork
	of   *interruptedTurn
}

// markResumeLocked saves that r is still to be continued, so another restart
// finds it again, until the send of its prompt (unmarkResumeLocked). The
// caller holds mu.
func (m *Manager) markResumeLocked(r *interruptedTurn) {
	s := r.s
	s.resume.state = r.state
	if r.work != nil {
		work := *r.work
		work.Stopped = true
		s.resume.stoppedWork = &work
	}
	m.dirty[s.id] = struct{}{}
}

// unmarkResumeLocked ends what markResumeLocked saved: a turn starts in s, or
// no continuation goes. The caller holds mu.
func (m *Manager) unmarkResumeLocked(s *webSession) {
	s.resume.interrupted = nil
	if s.resume.state != "" || s.resume.stoppedWork != nil {
		s.resume.state, s.resume.stoppedWork = "", nil
		m.dirty[s.id] = struct{}{}
	}
}

// waitingResume is the continuation that waits to start at the head of the
// queue, nil for none. The caller holds mu.
func (queue *threadQueue) waitingResume() *interruptedTurn {
	if len(queue.prompts) == 0 {
		return nil
	}
	return queue.prompts[0].resume
}

// dueResume is the continuation of s that is still to be sent: it waits to
// start, for those before it (resumeInterrupted) or for the agent to open; nil
// for none. The caller holds mu.
func (s *webSession) dueResume() *interruptedTurn {
	return cmp.Or(s.queue.waitingResume(), s.resume.interrupted)
}

// opensLater reports whether s's paused queue follows a continuation that is
// still to be sent, which the next start has to know too. The caller holds mu.
func (s *webSession) opensLater() bool {
	r := s.dueResume()
	return r != nil && r.queueOpen
}

// dropStaleResumeLocked drops a continuation that waits in s and is no longer
// due: the owner went on with the Thread, or turned the setting off. The
// caller holds mu.
func (m *Manager) dropStaleResumeLocked(s *webSession) bool {
	if r := s.queue.waitingResume(); r == nil || s.sends.unconfirmed != nil || busy(s.state()) || m.resumableLocked(r) {
		return false
	}
	before := m.summaryLocked(s)
	m.dropResumeLocked(s)
	m.changedLocked(s, before)
	return true
}

// dropResumeLocked drops a continuation that waits in s's queue: something
// took its place. The caller holds mu and publishes the change.
func (m *Manager) dropResumeLocked(s *webSession) {
	if s.queue.takeResumeLocked() {
		m.unmarkResumeLocked(s)
		m.persistLocked(s)
	}
}

// takeResumeLocked takes a continuation that waits out of the queue, and
// reports whether there was one. The caller holds mu and publishes the change.
func (queue *threadQueue) takeResumeLocked() bool {
	n := len(queue.prompts)
	if queue.prompts = slices.DeleteFunc(queue.prompts, func(q QueuedPrompt) bool { return q.resume != nil }); len(queue.prompts) == n {
		return false
	}
	queue.changed = true
	queue.paused = queue.paused && len(queue.prompts) > 0
	return true
}

// threadWorking reports whether a subagent, a background task or an open
// conversation's active objective of s runs.
func threadWorking(s *webSession) bool {
	e := s.execution.state
	return s.subagents.running() > 0 || s.runningBackgroundTasks() > 0 ||
		s.conv != nil && e != nil && e.Known && e.Objective != nil && e.Objective.Status == "active"
}
