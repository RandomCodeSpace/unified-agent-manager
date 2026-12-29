package web

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// threadResume is the work of a Thread that a stop of uam cut, until it goes
// on after the start.
type threadResume struct {
	// interruptedAt is when uam's own stop interrupted the turn, while the
	// state it set stands; zero otherwise. It survives a restart.
	interruptedAt time.Time
	// state is the state of the turn that is to go on, saved until its
	// continuation is sent (markResumeLocked).
	state string
	// interrupted is this Thread's interrupted turn, from the start until its
	// continuation is sent or dropped.
	interrupted *interruptedTurn
	// work is the running background work, kept while unchanged
	// (runningWork), and stoppedWork what uam's stop ended of it, saved
	// until the agent has the prompt that names it.
	work, stoppedWork *store.WebWork
	// note goes to the agent with the message uam sends again after a restart
	// (interruptedTurn.note); not persisted.
	note string
}

// goesOn reports whether uam is still to continue the work that a stop cut: in
// this service or, as it stops, after the next start.
func (r *threadResume) goesOn() bool { return r.state != "" }

// An interruptedTurn belongs to a single startup. A fresh continuation goes
// through the usual provider, permissions and submission checks. The previous
// prompt, tool calls and queued messages are never replayed.
type interruptedTurn struct {
	s     *webSession
	state string
	seq   uint64
	// work is the background work that stopped with it; nil when none did.
	work *store.WebWork
	// sent is the message uam was sending as it stopped, if any.
	sent *sentPrompt
	// queueOpen is set when only the stop paused the Thread's queue: what
	// waits there follows the turn once it is continued.
	queueOpen bool
}

// openQueueLocked lets s's queue follow the turn that r's prompt starts, and
// reports whether it was paused. It opens before the send, so a turn that
// fails at once pauses it again. The caller holds mu and publishes the change.
func (r interruptedTurn) openQueueLocked() bool {
	if !r.queueOpen || !r.s.queue.paused {
		return false
	}
	r.s.queue.paused, r.s.queue.changed = false, true
	return true
}

// resumeBackground is the state of a Thread whose turn had ended while its
// subagents or background commands still ran (store.WebState.ResumeTurn).
const resumeBackground = "background"

func (r interruptedTurn) prompt() string {
	if r.work == nil {
		return r.turnPrompt()
	}
	what := r.stopped()
	switch r.state {
	case resumeBackground:
		return "UAM restarted while your background work was running. The restart stopped " + what + " Check the conversation and workspace for what already completed, start again only what is still needed, then continue the unfinished work. " + repeatRule("me")
	case StateAwaitingAnswer:
		return r.turnPrompt() + " The restart also stopped " + what + " Once I have answered, start again only what is still needed."
	default:
		return r.turnPrompt() + " The restart also stopped " + what + " Start again only what is still needed."
	}
}

// sentLeads reports whether r's message came back and is the first in the
// queue, but for r itself when it waits to start there. The caller holds mu.
func (r interruptedTurn) sentLeads() bool {
	queue := r.s.queue.prompts
	if len(queue) != 0 && queue[0].resume != nil {
		queue = queue[1:]
	}
	return r.sent != nil && r.sent.back && len(queue) != 0 && queue[0].RequestID == r.sent.RequestID
}

// tookBack reports whether the owner took r's message back from the queue,
// and it never began the turn. The caller holds mu.
func (r interruptedTurn) tookBack() bool {
	return r.sent != nil && r.sent.back && !r.sentLeads() && !r.sent.Steer
}

// note is what the agent is told beside the owner's message uam sends again
// (resend): what the restart cut. "" when it cut nothing else.
func (r interruptedTurn) note() string {
	note := "uam restart: UAM restarted before this message reached you."
	if r.sent.Steer {
		note = "uam restart: UAM restarted during your last turn, before this message reached you. Check the conversation and workspace for what already completed. Follow the message and continue the unfinished work. " + repeatRule("the owner")
	} else if r.work == nil {
		return ""
	}
	if r.work != nil {
		note += " The restart stopped " + r.stopped() + " Start again only what is still needed."
	}
	return note
}

// repeatRule says what the agent may do again after a restart, and when it asks
// first: only where doing it twice could do harm, so that work nobody watches
// does not stop at a harmless command.
func repeatRule(who string) string {
	return "Do not repeat completed actions. When the restart cut an action, look at what it left, then do it again if that is safe. Ask " + who + " first only when a second time could do harm, such as sending, publishing, paying or deleting, and you cannot see whether it took effect."
}

// stopped names the background work that stopped, as the agent knows it.
func (r interruptedTurn) stopped() string {
	var stopped []string
	if n := len(r.work.Agents); n != 0 {
		stopped = append(stopped, fmt.Sprintf("%s %s", feature.Plural(n, "your subagent", "your subagents"), workOwnNames(r.work.Agents)))
	}
	if n := len(r.work.Commands); n != 0 {
		stopped = append(stopped, fmt.Sprintf("%s %s", feature.Plural(n, "your background command", "your background commands"), workOwnNames(r.work.Commands)))
	}
	what := strings.Join(stopped, " and ") + "."
	if len(r.work.Commands) != 0 {
		what += " A detached command can still run: check before you start it again."
	}
	return what
}

// workOwnNames lists items as the agent knows them.
func workOwnNames(items []store.WebWorkItem) string {
	names := make([]string, len(items))
	for i, it := range items {
		names[i] = strconv.Quote(cmp.Or(it.Own, it.Name))
	}
	return strings.Join(names, ", ")
}

func (r interruptedTurn) turnPrompt() string {
	switch r.state {
	case StateAwaitingAnswer:
		return "UAM restarted while you were waiting for my answer. Ask the unanswered question again now by calling the same tool that asked it (ask_user or another tool's form), with exactly the same wording, fields and choices. Wait for my answer. Do not assume an answer or take any other action first."
	case StateAwaitingPermission:
		return "UAM restarted while you were waiting for permission. The restart grants no approval. Check the current state, then call the tool that needed permission again directly: uam asks me for permission when you do. Do not ask me for permission with ask_user or in a message. Do not repeat completed actions."
	default:
		return "UAM restarted during your last turn. Check the conversation and workspace for what already completed, then continue the unfinished work. " + repeatRule("me")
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

// maxWorkName bounds the names and commands runningWork keeps, in runes, and
// maxWorkNames how many of them interruptedWhy lists.
const (
	maxWorkName  = 200
	maxWorkNames = 6
)

// runningWork is what s's open conversation runs besides its turn, which a
// restart would end: subagents, except those already told to stop, and
// background commands. nil when nothing runs. It is saved while it runs, so
// a start after a crash knows it. The pointer is kept while the work is
// unchanged, for persistKey. The caller holds mu.
func (s *webSession) runningWork() *store.WebWork {
	var next store.WebWork
	if s.conv != nil {
		for _, sa := range s.subagents.all {
			if sa.Status == agentapi.SubagentRunning && !s.subagents.stopped[sa.ID] {
				next.Agents = append(next.Agents, store.WebWorkItem{Name: clipRunes(cmp.Or(s.subagents.labels[sa.ID], subagentLabel(sa.Description), sa.Name, "subagent"), maxWorkName), Own: clipRunes(sa.Name, maxWorkName)})
			}
		}
		if s.subagents.backgroundTasks != nil {
			for _, t := range s.subagents.backgroundTasks.Tasks {
				// A shell its agent waits on is that agent's work.
				if t.Running() && !t.Sync {
					next.Commands = append(next.Commands, store.WebWorkItem{Name: clipRunes(cmp.Or(t.Description, t.Command), maxWorkName), Own: clipRunes(t.Command, maxWorkName)})
				}
			}
		}
	}
	switch {
	case len(next.Agents)+len(next.Commands) == 0:
		s.resume.work = nil
	case s.resume.work == nil || !slices.Equal(s.resume.work.Agents, next.Agents) || !slices.Equal(s.resume.work.Commands, next.Commands):
		s.resume.work = &next
	}
	return s.resume.work
}

// savedWork is work as saved with a Thread last changed at updated.
func savedWork(work *store.WebWork, updated time.Time) *store.WebWork {
	if work == nil {
		return nil
	}
	saved := *work
	saved.UpdatedAt = updated
	return &saved
}

// loadedWork is the work web was saved with, nil when none ran or an older
// version went on with the Thread since (store.WebWork.UpdatedAt).
func loadedWork(web *store.WebState) *store.WebWork {
	if web.RunningWork == nil || !web.RunningWork.UpdatedAt.Equal(web.UpdatedAt) {
		return nil
	}
	return web.RunningWork
}

// interruptedWhy is the detail of s's interrupted state: cut is set when a
// turn was running, and work is the background work that ran. A page shows it
// as it is when it names work.
func (s *webSession) interruptedWhy(cut bool, work *store.WebWork) string {
	// A routine's run ends by interruptedDetail (failInterruptedLocked).
	if work == nil || s.origin.routineID != "" {
		return interruptedDetail
	}
	if cut {
		return "UAM stopped while this turn was running; it was not resumed or resent. " + alsoRan(work)
	}
	what, names, total := workInWords(work)
	return fmt.Sprintf("UAM stopped while %s %s running: %s. %s not started again.", what, feature.Plural(total, "was", "were"), names, feature.Plural(total, "It was", "They were"))
}

// alsoRan is the sentence that names the work which stopped beside a turn or
// a message; "" for nil.
func alsoRan(work *store.WebWork) string {
	if work == nil {
		return ""
	}
	what, names, _ := workInWords(work)
	return fmt.Sprintf("%s also ran: %s.", what, names)
}

// workInWords counts work, lists its names and says how many there are.
func workInWords(work *store.WebWork) (what, list string, total int) {
	var names, counts []string
	count := func(items []store.WebWorkItem, one, many string) {
		if len(items) == 0 {
			return
		}
		counts = append(counts, fmt.Sprintf("%d %s", len(items), feature.Plural(len(items), one, many)))
		for _, it := range items {
			names = append(names, clipRunes(it.Name, 60))
		}
	}
	count(work.Agents, "subagent", "subagents")
	count(work.Commands, "background command", "background commands")
	total = len(names)
	list = strings.Join(names[:min(total, maxWorkNames)], ", ")
	if total > maxWorkNames {
		list += fmt.Sprintf(" and %d more", total-maxWorkNames)
	}
	return strings.Join(counts, " and "), list, total
}

// resumeAllowAll is the default of Settings.ResumeTurns as PATCH names it.
const resumeAllowAll = "allow_all"

// resumes reports whether an interrupted turn of s is continued. The caller
// holds mu.
func (s Settings) resumes(t *webSession) bool {
	return s.ResumesIn(string(t.mode), t.modeChange.unknown)
}

// ResumesIn reports whether an interrupted turn of a Thread in mode, which
// may not be the runtime's when unknown, is continued.
func (s Settings) ResumesIn(mode string, unknown bool) bool {
	return s.ResumeTurns == store.ResumeAlways || s.ResumeTurns == "" && mode == string(store.ModeYolo) && !unknown
}

// resumesLocked reports whether an interrupted turn of s goes on after a
// restart: as Settings say, and a Ship's always. The caller holds mu.
func (m *Manager) resumesLocked(s *webSession) bool {
	return m.settings.resumes(s) || s.shipping()
}

// notResumedLocked is why a start does not continue s, which did prior as uam
// ended, "" when it does. The caller holds mu.
func (m *Manager) notResumedLocked(s *webSession, prior string) string {
	switch {
	case !m.resumesLocked(s):
		return "the settings do not continue it"
	case !turnRunning(prior) && prior != resumeBackground:
		return "no turn ran"
	case s.budget.limit.WrapUp:
		return "its budget is reached"
	case prior == StateAwaitingAnswer && s.asks.reasked:
		return "its question was asked again once already"
	}
	return ""
}

// The caller holds m.mu. Recheck after a slow provider open or git write.
func (m *Manager) canResumeLocked(r *interruptedTurn) bool { return m.resumeHeldLocked(r) == "" }

// resumeHeldLocked is why r may not be continued now, "" when it may. The caller
// holds mu.
func (m *Manager) resumeHeldLocked(r *interruptedTurn) string {
	s := r.s
	switch {
	case !m.resumesLocked(s):
		return "the settings do not continue it"
	case m.closed:
		return "UAM stops"
	case s.removed:
		return "the thread is deleted"
	case s.stage != StageActive:
		return "the thread is put away"
	case s.state() != StateInterrupted || s.turn.seq != r.seq:
		return "the thread went on without it"
	case s.convID == "":
		return "the thread has no conversation"
	case s.origin.routineID != "":
		return "a routine started the thread"
	case s.stop.ownerSeq != 0:
		return "the owner stopped the thread"
	case s.budget.limit.Reached || s.budget.wrap != nil:
		return "its budget is reached"
	}
	return feature.Reason(m.uamSendGuardLocked(s))
}

// errUncertainSend refuses a turn uam would send by itself while the last
// message's outcome is not confirmed.
var errUncertainSend = newError(http.StatusConflict, "the last message's outcome is not confirmed")

// errMessageWaits refuses a command while a message uam was sending as it
// stopped waits for the owner's decision.
var errMessageWaits = newError(http.StatusConflict, "a message from before uam stopped waits in the queue; send or remove it first")

// errBudgetHold refuses a turn uam would send by itself past the Thread's
// budget.
var errBudgetHold = newError(http.StatusConflict, "Thread budget reached")

// uamSendGuardLocked is why uam must not send s a turn by itself now (a
// continuation after a restart): the Thread is read-only, a
// rewind is not reconciled, or the last message's outcome is unknown. Its
// sends also pass refuseSignedOut, as the owner's do. The caller holds mu.
func (m *Manager) uamSendGuardLocked(s *webSession) error {
	if err := s.readOnlyLocked(); err != nil {
		return err
	}
	if err := s.rewindHoldLocked(); err != nil {
		return err
	}
	if s.sends.last != nil && s.sends.last.Status == SubmissionUncertain || s.sends.unconfirmed != nil || s.uncheckedLocked() {
		return errUncertainSend
	}
	if s.budget.limit.Reached {
		return errBudgetHold
	}
	return nil
}

// Open conversations serially so a restart does not launch every runtime at
// once. With a limit of working Threads the turns wait in its line instead
// (queueResumeLocked).
func (m *Manager) resumeInterrupted(turns []interruptedTurn) {
	defer m.wg.Done()
	defer log.Recover("resume interrupted turns", &m.mu)
	for _, r := range turns {
		m.resumeTurn(r)
	}
}

// resumeTurn continues r with one prompt: the owner's message when the stop
// surely kept it from the agent, else uam's own.
func (m *Manager) resumeTurn(r interruptedTurn) {
	r.s.op.Lock()
	defer r.s.op.Unlock()
	m.awaitConfirmed(r.s)
	m.sendContinuation(r)
}

// sendContinuation is resumeTurn once the check of r's message has ended. The
// caller holds s.op.
func (m *Manager) sendContinuation(r interruptedTurn) {
	s := r.s
	defer func() {
		m.mu.Lock()
		if !m.closed { // a stopping service leaves what it did not send to the next start
			before := m.summaryLocked(s)
			m.unmarkResumeLocked(s)
			m.changedLocked(s, before)
		}
		m.startWaitingLocked() // a Thread that starts after this one
		m.mu.Unlock()
	}()
	m.mu.Lock()
	ok := m.resumableLocked(&r)
	if !ok {
		m.logThread(s.id, "turn not resumed", "reason", cmp.Or(m.resumeHeldLocked(&r), "its message is back in the queue, and no other work stopped"))
	}
	if !ok || r.sentLeads() {
		m.mu.Unlock()
		if ok {
			m.resend(r)
		}
		return
	}
	before := m.summaryLocked(s)
	opened := r.openQueueLocked()
	m.changedLocked(s, before)
	m.mu.Unlock()
	id, err := newUUID()
	if err == nil {
		err = m.refuseSignedOut(s, nil)
	}
	var sub Submission
	if err == nil {
		sub, err = m.send(s, turnInput{text: r.prompt(), resume: &r}, id)
	}
	if err != nil || sub.Status != SubmissionAccepted {
		log.Warn("could not resume interrupted turn", "thread", s.id, "status", sub.Status, "reason", feature.Reason(err), "error", err)
		if opened {
			m.mu.Lock()
			defer m.mu.Unlock()
			before := m.summaryLocked(s)
			m.pauseQueueLocked(s)
			m.changedLocked(s, before)
		}
	}
}

// resumableLocked is canResumeLocked once the check of the message uam was
// sending as it stopped has ended. The caller holds mu.
func (m *Manager) resumableLocked(r *interruptedTurn) bool {
	if r.tookBack() {
		// Only the work stopped.
		r.state = resumeBackground
		if r.work == nil {
			return false
		}
	}
	return m.canResumeLocked(r)
}
