package web

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Spec auto-run (docs/guide/spec-tools.md "Steps that start by themselves"):
// with the setting on, when a guided step's turn completes in a Thread in
// Allow all, uam sends the next step as a new turn by itself; in Assisted it
// first asks the Decision model, once, whether the step left a question or
// an open point for the owner, and waits when it did. Safe never does. A
// blocker, an open question, a queued message, a Stop, a failed or stopped
// turn, or the owner's Hold keep the next step for the owner, and each step
// starts by itself at most once.
const (
	// specRequestPrefix marks the step uam sends; no owner request ID (a
	// UUID) has it.
	specRequestPrefix = "uam-spec-"
	purposeSpecNext   = "spec-next"
	// maxSpecEvidence bounds the end of the reply the Decision model reads.
	maxSpecEvidence = 12 << 10
)

// The origins of a turn (webSession.turnOrigin): only an owner's message
// answers what the Decision model waited for, and only it or a step uam
// sent can run a step that advances the chain.
const (
	turnOther = iota
	turnOwner
	turnSpec
	turnShip // a message of the Thread's Ship (ship.go)
)

// turnOriginNames are the origins as a turn's timing saves them.
var turnOriginNames = map[int]string{turnOwner: "owner", turnSpec: "spec", turnShip: "ship"}

// lastTurnOrigin is the origin of s's last turn, as its timing saved it.
func lastTurnOrigin(s *webSession) int {
	if n := len(s.turnTimings); n > 0 {
		for o, name := range turnOriginNames {
			if s.turnTimings[n-1].Origin == name {
				return o
			}
		}
	}
	return turnOther
}

// The states and holds of a due step (store.WebSpecPending).
const (
	specSending     = "sending"
	specHeldRestart = "restart"
	specHeldSent    = "sent"
	specHeldGuard   = "guard"
)

// specIdleChanged reports whether a Thread's change from before to after
// may let a due spec step go, or end one: its state, the work after its
// turn, its mode, stage or spec record changed.
func specIdleChanged(before, after SessionSummary) bool {
	return before.State != after.State || before.SubagentsRunning != after.SubagentsRunning ||
		before.BackgroundTasksRunning != after.BackgroundTasksRunning || before.Compacting != after.Compacting ||
		before.Mode != after.Mode || before.Stage != after.Stage || before.SpecRev != after.SpecRev ||
		before.QueuePaused != after.QueuePaused || objectiveActive(before.Execution) != objectiveActive(after.Execution) ||
		before.ModeUnknown != after.ModeUnknown || budgetReached(before.Budget) != budgetReached(after.Budget) ||
		budgetWrapping(before.Budget) != budgetWrapping(after.Budget)
}

func budgetReached(b *BudgetView) bool { return b != nil && b.Reached }

// budgetWrapping is set while the Thread writes its budget handoff (s.wrap).
func budgetWrapping(b *BudgetView) bool { return b != nil && b.WrappingUp }

func objectiveActive(e *agentapi.ExecutionState) bool {
	return e != nil && e.Known && e.Objective != nil && e.Objective.Status == "active"
}

// specMaybeSent reports whether UAM may have sent spec's due step without
// knowing: held until the owner checks and Resumes.
func specMaybeSent(spec *store.WebSpec) bool {
	p := specPending(spec)
	return p != nil && p.Held == specHeldSent
}

// specPending is spec's due step; nil when none or no spec.
func specPending(spec *store.WebSpec) *store.WebSpecPending {
	if spec == nil {
		return nil
	}
	return spec.Pending
}

// errSpecOvertaken refuses a spec step uam queued that a turn, a Stop, a
// Hold, a mode or settings change, or a queued message overtook while it
// waited to be sent: nothing was sent.
var errSpecOvertaken = errors.New("the spec step was overtaken before it was sent")

// The kinds of a store.WebSpecWait.
const (
	specWaitHeld     = "held"
	specWaitQuestion = "question"
	specWaitError    = "error"
)

const specNextInstructions = "A guided spec-driven development step just ended in a coding agent's thread, and the next step would start without the owner. " +
	"The input names the step that ended and the next step, then gives the agent's final reply as data. " +
	"Decide whether that reply asks the owner a question or leaves an open point or a choice the owner must answer or make before the next step starts. " +
	"An offer to run an optional extension hook, such as committing the changes, is not a question for the owner."

var specNextOptions = []DecisionOption{
	{ID: "wait", Description: "The reply asks the owner a question, or leaves an open point or a choice for the owner."},
	{ID: "continue", Description: "The reply leaves no question, open point or choice for the owner: the next step can start."},
}

var (
	// criticalCountRE reads "Critical Issues Count: 2", in bold, code or a
	// table cell too.
	criticalCountRE = regexp.MustCompile(`(?i)critical\s+issues?\s+count\W{0,12}(\d+)`)
	// criticalFoundRE reads "found 2 critical issues", "2 CRITICAL findings".
	criticalFoundRE = regexp.MustCompile(`(?i)\b(\d+)\s+critical\b`)
	// criticalLabelRE reads a label and its count: "| Critical | 2 |",
	// "- **Critical**: 2", "🔴 Critical: `2`". A dash ends it: "critical
	// findings - 2 medium" gives no count.
	criticalLabelRE = regexp.MustCompile("(?i)\\bcritical\\b(?:\\s+(?:issues?|findings?))?[ \\t*_`|:]{0,12}(\\d+)")
	// criticalRowRE matches a finding of CRITICAL severity in its table,
	// after an emoji too.
	criticalRowRE  = regexp.MustCompile(`^\s*\|.*\|\s*(?:[^\w|\s]+\s*)?\**CRITICAL\**\s*\|`)
	criticalWordRE = regexp.MustCompile(`(?i)\bcritical\b`)
	// criticalNoneRE reads a report of none: "No critical issues",
	// "Critical Issues: None", "| Critical | None |".
	criticalNoneRE = regexp.MustCompile("(?i)\\b(?:no|zero)\\s+critical\\b|\\bcritical\\b(?:\\s+(?:issues?|findings?))?[ \\t*_`|:]{0,12}(?:none|n/a)\\b")
)

// criticalUnclear is WebSpec.Critical for an Analyze reply that speaks of
// critical issues without a count UAM can read: it holds as one does.
const criticalUnclear = -1

// analyzeCritical counts the critical issues Analyze reported in text: the
// largest count any of its forms gives, or criticalUnclear when it names
// critical issues with no count and does not say there are none. Each
// form is read within one line, and a line that reports none counts none.
func analyzeCritical(text string) int {
	n, rows, zero := 0, 0, false
	for line := range strings.Lines(text) {
		if criticalNoneRE.MatchString(line) {
			zero = true
			continue
		}
		if criticalRowRE.MatchString(line) {
			rows++
		}
		for _, re := range []*regexp.Regexp{criticalCountRE, criticalFoundRE, criticalLabelRE} {
			for _, m := range re.FindAllStringSubmatch(line, -1) {
				c, err := strconv.Atoi(m[1])
				if err != nil || c >= 1000 {
					continue
				}
				n, zero = max(n, c), zero || c == 0
			}
		}
	}
	n = max(n, rows)
	if n == 0 && !zero && criticalWordRE.MatchString(text) {
		return criticalUnclear
	}
	return n
}

// criticalBlocker is the blocker Analyze's critical issues (n, or
// criticalUnclear) leave on the steps after it.
func criticalBlocker(n int) spectools.Blocker {
	if n == criticalUnclear {
		return spectools.Blocker{Kind: specCriticalUnclear, Count: 1}
	}
	return spectools.Blocker{Kind: specCriticalKind, Count: n}
}

// turnReplyText is every reply of the main agent after the owner's last
// message, oldest first: a report and the closing words after it.
func turnReplyText(items []agentapi.Item) string {
	var parts []string
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		if it.AgentID == "" && it.Kind == agentapi.ItemUser {
			break
		}
		if it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			parts = append(parts, it.Text)
		}
	}
	slices.Reverse(parts)
	return strings.Join(parts, "\n\n")
}

// lastReplyText is the text of the main agent's last reply in items, after
// the owner's last message; "" when there is none.
func lastReplyText(items []agentapi.Item) string {
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		switch {
		case it.AgentID != "":
		case it.Kind == agentapi.ItemUser:
			return ""
		case it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "":
			return it.Text
		}
	}
	return ""
}

// specAutoModeLocked is the mode in which s's next spec step may start by
// itself: "yolo" or "assisted"; "" when the setting is off, s is in Safe,
// its mode is unknown, it follows no spec workflow or the owner held it.
// The caller holds mu.
func (m *Manager) specAutoModeLocked(s *webSession) string {
	if s.spec == nil || s.spec.Hold {
		return ""
	}
	return m.specAutoModeHeldLocked(s)
}

// specAutoModeHeldLocked is specAutoModeLocked while the owner's Hold
// counts for nothing: whether a step that ends is due to be followed
// once the owner resumes. The caller holds mu.
func (m *Manager) specAutoModeHeldLocked(s *webSession) string {
	if !m.settings.threadSpecEnabled(s.spec) || !m.settings.SpecAutoRun || s.modeUnknown || s.spec == nil || s.spec.Mode != specAccepted {
		return ""
	}
	if s.mode == store.ModeYolo || s.mode == store.ModeAssisted {
		return string(s.mode)
	}
	return ""
}

// specAutoOpenLocked reports whether uam may send a step to s now: it is
// idle (specIdleLocked) with nothing queued or being sent. The caller
// holds mu.
func (m *Manager) specAutoOpenLocked(s *webSession) bool {
	return m.specIdleLocked(s) && len(s.queue) == 0 && s.queueSending == nil
}

// specIdleLocked reports whether s is active and fully idle after a
// completed turn: no question waiting, no Stop holding it, no check
// running, no budget reached and no work left after the turn. The caller
// holds mu.
func (m *Manager) specIdleLocked(s *webSession) bool {
	// A question or permission waiting is in the state; what Allow all
	// answers by itself does not hold the step.
	// An interrupted turn counts only for a step UAM may have sent that the
	// owner Resumed, with no continuation of that turn on its way. A
	// reached budget holds the step visibly (uamSendGuardLocked).
	st := s.state()
	p := specPending(s.spec)
	interrupted := st == StateInterrupted && p != nil && p.Resumed && s.resuming == nil
	return !m.closed && !s.removed && s.stage == StageActive && (st == StateCompleted || st == StateIdle || st == StateClosed || interrupted) && s.ownerStop == 0 &&
		s.wrap == nil && s.gate == nil && !m.specWorkingLocked(s)
}

// specWorkingLocked reports whether s still works after its turn, as the
// step buttons count it: a subagent, a background task, a compaction, an
// open conversation's active objective, or a spawned child that works.
// The caller holds mu.
func (m *Manager) specWorkingLocked(s *webSession) bool {
	if s.compacting && s.conv != nil || threadWorking(s) {
		return true
	}
	for _, c := range m.sessions {
		if c.spawnedBy == s.id && !c.removed && (busy(c.state()) || threadWorking(c) || m.waitsLocked(c)) {
			return true
		}
	}
	return false
}

// threadWorking reports whether a subagent, a background task or an open
// conversation's active objective of s runs.
func threadWorking(s *webSession) bool {
	e := s.execution
	return s.runningSubagents() > 0 || s.runningBackgroundTasks() > 0 ||
		s.conv != nil && e != nil && e.Known && e.Objective != nil && e.Objective.Status == "active"
}

// specQueued is a spec step uam queued by itself: the turn it goes in
// (auto), the marks it was planned against (the turn, the Stop and the
// pending step), and what its send records. Nothing is recorded for a
// step the drain drops.
type specQueued struct {
	auto           store.TurnSpecAuto
	seq, stop, pid uint64
	next           string
	// repeat, progress and limit are the plan's (specPlan); ask marks the
	// turn that has the agent ask about open tasks, round a Converge
	// round's Implement.
	repeat, progress, ask, round bool
	limit                        int
	label                        string
}

// specSendableLocked reports whether the drain may send q now: no turn
// ran and no Stop came since uam planned it, its pending step is still
// the one due, the Thread is idle and its mode, switch and Hold still let
// it start by itself. The caller holds mu.
func (m *Manager) specSendableLocked(s *webSession, q *specQueued) bool {
	p := specPending(s.spec)
	return s.turnSeq == q.seq && s.stopSeq == q.stop && s.spec != nil && p != nil && p.ID == q.pid && p.State == "" && p.Held == "" &&
		m.specAutoModeLocked(s) == q.auto.Mode && m.specIdleLocked(s) && m.uamSendGuardLocked(s) == nil
}

// specSentLocked records the spec step the drain sent to s: the runs
// again and the question it counts, and the step it started once. The
// step that was due is due no longer. The caller holds mu.
func (m *Manager) specSentLocked(s *webSession, q *specQueued) {
	sp := s.spec
	if sp == nil || sp.Mode != specAccepted {
		return
	}
	before := m.summaryLocked(s)
	if !q.repeat || q.progress {
		sp.Asked = false
	}
	if !q.repeat {
		sp.Reruns, sp.RerunLimit = 0, 0
	} else if sp.RerunLimit == 0 {
		sp.RerunLimit = q.limit
	}
	// Only the step this send was for is done: a newer one its turn left,
	// ending fast, stays due.
	current := sp.Pending != nil && sp.Pending.ID == q.pid
	if current {
		sp.Wait, sp.Pending = nil, nil
	}
	switch {
	case q.ask:
		// The step waits for the owner's answer to the question the agent asks.
		sp.Asked = true
		if current {
			sp.Wait = &store.WebSpecWait{Kind: specWaitHeld, Next: q.next, After: q.auto.After, Reason: q.auto.Reason}
		}
		m.count("spec_auto_asks")
	case q.repeat:
		sp.Reruns++
		m.count("spec_auto_steps")
	default:
		sp.AutoSent = appendStep(sp.AutoSent, q.next)
		m.count("spec_auto_steps")
	}
	if q.round {
		sp.ConvergeRounds++
	}
	s.specRev++
	m.persistLocked(s)
	m.changedLocked(s, before)
}

// specNotSentLocked holds the next step after the send of q failed with
// why: the owner sees it, and starts the step or Resumes. The caller holds
// mu.
func (m *Manager) specNotSentLocked(s *webSession, q *specQueued, why string) {
	if s.spec == nil || s.spec.Mode != specAccepted || s.spec.Pending == nil || s.spec.Pending.ID != q.pid {
		return
	}
	before := m.summaryLocked(s)
	s.spec.Pending = nil
	s.spec.Wait = &store.WebSpecWait{Kind: specWaitHeld, Next: q.next, After: q.auto.After, Reason: q.label + " was not sent: " + why}
	s.specRev++
	m.persistLocked(s)
	m.changedLocked(s, before)
}

// specStillSendingLocked reports whether the step q is for may still go
// after its sending mark was saved: nothing held, dropped or refused it,
// the mode and switch still start it by itself and no turn or Stop came.
// mark is the Thread's turnSeq as the send started its turn. The caller
// holds mu.
func (m *Manager) specStillSendingLocked(s *webSession, q *specQueued, mark uint64) bool {
	p := specPending(s.spec)
	return p != nil && p.ID == q.pid && p.State == specSending && p.Held == "" && s.turnSeq == mark && s.stopSeq == q.stop &&
		s.stage == StageActive && !s.removed && m.specAutoModeLocked(s) == q.auto.Mode && m.uamSendGuardLocked(s) == nil
}

// specUncertainLocked holds the step q is for when the provider may or
// may not have it: the owner checks the conversation, then Resumes. The
// caller holds mu.
func (m *Manager) specUncertainLocked(s *webSession, q *specQueued) {
	if p := specPending(s.spec); p != nil && p.ID == q.pid {
		before := m.summaryLocked(s)
		p.State, p.Next, p.Held = "", q.next, specHeldSent
		s.specRev++
		m.persistLocked(s)
		m.changedLocked(s, before)
	}
}

// specOvertakenLocked makes the step q is for due again after its send
// was refused before the provider had it. The caller holds mu.
func (m *Manager) specOvertakenLocked(s *webSession, q *specQueued) {
	if p := specPending(s.spec); p != nil && p.ID == q.pid && p.State == specSending {
		p.State = ""
		m.persistLocked(s)
	}
}

// specSendingLocked marks the step q is for as being sent, just before
// the send: it is saved first, and a restart then holds it for the owner
// (loadSpec). The caller holds mu.
func (m *Manager) specSendingLocked(s *webSession, q *specQueued) {
	if p := s.spec.Pending; p != nil && p.ID == q.pid {
		p.State, p.Next = specSending, q.next
		m.persistLocked(s)
	}
}

// specDropPendingLocked ends s's due step: the owner took over. The
// caller holds mu.
func (m *Manager) specDropPendingLocked(s *webSession) {
	if s.spec != nil && s.spec.Pending != nil {
		s.spec.Pending = nil
		s.specRev++
		m.persistLocked(s)
	}
}

// specStopLocked ends what uam meant to send s by itself as the owner
// stops it: the step queued and the step due. The caller holds mu.
func (m *Manager) specStopLocked(s *webSession) {
	if n := len(s.queue); n > 0 {
		s.queue = slices.DeleteFunc(s.queue, func(q QueuedPrompt) bool { return q.spec != nil })
		s.queueChanged = s.queueChanged || len(s.queue) != n
	}
	if s.spec != nil && s.spec.Pending != nil {
		s.spec.Pending = nil
		s.specRev++
		m.persistLocked(s)
	}
}

// specSkillTool is the tool whose skill name is.
func specSkillTool(name string) string {
	if strings.HasPrefix(name, "speckit-") {
		return spectools.SpecKit
	}
	return spectools.OpenSpec
}

func cloneInt(p *int) *int {
	if p == nil {
		return nil
	}
	n := *p
	return &n
}

// specAutoAfterTurnLocked runs after s's turn completed and the check gate
// started. A turn the owner or uam sent that ran a step of s's tool has
// its counts recorded now, in every mode, and its next step becomes due;
// so does the step an owner's turn answered the Decision model's question
// after. An Analyze turn first records the critical issues it reported.
// The caller holds mu and publishes the change.
func (m *Manager) specAutoAfterTurnLocked(s *webSession) {
	if !m.settings.threadSpecEnabled(s.spec) || s.spec == nil || s.spec.Mode != specAccepted {
		return
	}
	var p *store.WebSpecPending
	if step, ok := spectools.SkillStep(s.specSkill); ok && (s.turnOrigin == turnOwner || s.turnOrigin == turnSpec) && !s.specSkillAt.Before(s.turnStart) && specSkillTool(s.specSkill) == s.spec.Tool {
		p = &store.WebSpecPending{After: step, Ran: true, TasksDone: cloneInt(s.spec.TasksDone), ConvTotal: cloneInt(s.spec.ConvTotal)}
		s.spec.Last = step
		if step == "analyze" {
			s.spec.Critical = analyzeCritical(turnReplyText(s.items))
		}
	} else if w := s.spec.Wait; w != nil && w.Kind == specWaitQuestion && s.turnOrigin == turnOwner {
		// The owner answered what the Decision model waited for.
		p = &store.WebSpecPending{After: w.After}
	}
	if p == nil {
		return
	}
	s.specPendingSeq++
	p.ID = s.specPendingSeq
	if m.specAutoModeHeldLocked(s) != "" {
		s.spec.Pending = p
	}
	s.specRev++
	m.persistLocked(s)
	if p.Ran {
		m.startSpecLookLocked(s, *p, false)
	}
	m.specAutoEvaluateLocked(s)
}

// specAutoEvaluateLocked sends s's due step once s is fully idle: no turn,
// no work left after it, no check, nothing queued and no Stop. It decides
// from the Thread's saved record alone, so any place s may have become
// idle calls it: a turn's end, the end of work after it (here or in a
// child), the check gate's end, a drain, Resume, a mode or settings change
// and the start. One look runs at a time; a call during it looks again
// after it. The caller holds mu.
func (m *Manager) specAutoEvaluateLocked(s *webSession) {
	p := specPending(s.spec)
	if p == nil {
		return
	}
	if m.specAutoModeHeldLocked(s) == "" || s.stage != StageActive || s.removed {
		// Safe, the switch off, a declined workflow, a settled or archived
		// Thread: the due step never goes later, nor one being sent (the
		// send's last check finds it gone).
		before := m.summaryLocked(s)
		m.specDropPendingLocked(s)
		m.changedLocked(s, before)
		return
	}
	if p.State == specSending || p.Held != "" || m.specAutoModeLocked(s) == "" || !m.specAutoOpenLocked(s) {
		return
	}
	if err := m.uamSendGuardLocked(s); err != nil {
		// What would refuse the send holds the step, and says why.
		before := m.summaryLocked(s)
		p.Held, p.Reason = specHeldGuard, shortError(err)
		s.specRev++
		m.persistLocked(s)
		m.changedLocked(s, before)
		return
	}
	if s.specEvaluating {
		s.specEvalAgain = true
		return
	}
	m.startSpecLookLocked(s, *s.spec.Pending, true)
}

// specEvaluateAllLocked looks at every Thread's due step: at the start and
// after a settings change. The caller holds mu.
func (m *Manager) specEvaluateAllLocked() {
	for _, s := range m.sessions {
		m.specAutoEvaluateLocked(s)
	}
}

// specAutoJob is one look at a step's end: what it read under mu, and the
// marks that a later turn, Stop or mode change moves. eval is set for the
// look that may send the next step; rec orders the recordings of counts.
type specAutoJob struct {
	s                 *webSession
	pending           store.WebSpecPending
	mode              string
	eval              bool
	hold              string
	dir, reply        string
	dismissed, closed bool
	specs             *spectools.Specs
	thread            *store.WebSpec
	seq, stop, rec    uint64
	// enabled is the workflows that were on as the look started.
	enabled func(tool string) bool
}

// startSpecLookLocked reads s's progress after pending's step without the
// lock: it records the step's counts and, for eval, plans the next step,
// in Assisted asking the Decision model. The caller holds mu.
func (m *Manager) startSpecLookLocked(s *webSession, pending store.WebSpecPending, eval bool) {
	s.specRec++
	job := specAutoJob{s: s, pending: pending, mode: m.specAutoModeLocked(s), eval: eval, thread: cloneSpec(s.spec), seq: s.turnSeq, stop: s.stopSeq, rec: s.specRec}
	job.dir, job.dismissed, job.closed, job.specs = m.specFolderLocked(s)
	job.enabled = m.settings.specEnabled
	if eval {
		s.specEvaluating = true
		if s.gateFailed {
			job.hold = "Checks still fail"
		}
		if job.mode == string(store.ModeAssisted) {
			job.reply = lastReplyText(s.items)
		}
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("spec auto-run", &m.mu)
		defer m.wg.Done()
		if eval {
			defer func() {
				m.mu.Lock()
				defer m.mu.Unlock()
				s.specEvaluating = false
				if s.specEvalAgain {
					s.specEvalAgain = false
					m.specAutoEvaluateLocked(s)
				}
			}()
		}
		m.specAuto(job)
	}()
}

// The outcomes of a Converge run.
const (
	convergeAppended = "appended"
	convergeClean    = "clean"
)

// maxConvergeRounds is how many Converge runs that appended tasks uam
// follows by itself.
const maxConvergeRounds = 3

// specCoreStep reports whether step, from one of tool's skills, is one of
// f's steps: OpenSpec's propose, continue, new and ff skills write its
// artifact steps. An extension's skill is none.
func specCoreStep(tool, step string, f *spectools.Feature) bool {
	if tool == spectools.OpenSpec && slices.Contains([]string{"propose", "continue", "new", "ff"}, step) {
		return true
	}
	return slices.ContainsFunc(f.Steps, func(s spectools.Step) bool { return s.ID == step })
}

// specAuto records what job's step left, unless a newer look recorded
// already, and for eval decides on the next step: it queues it under the
// Thread's send lock, against the turn it looked at, or records why it
// waits. The due step stays due while the look finds the Thread not idle
// or taken over: the change that ends that looks again.
func (m *Manager) specAuto(job specAutoJob) {
	read := func() *spectools.Feature {
		return specState(job.dir, spectools.DetectEnabled(job.dir, job.specs, specLookPath, job.enabled), job.dismissed, job.closed, job.thread, "", nil).Feature
	}
	f := read()
	core := f != nil && (!job.pending.Ran || specCoreStep(job.thread.Tool, job.pending.After, f))
	// A Converge run that leaves convergence tasks open, or appended some,
	// is a round. One that appended no task, with every convergence task
	// ticked before it and none replaced, ends the feature. Without a count
	// from before it, only an empty Convergence phase is clean.
	converge := ""
	convDone, convTotal := 0, 0
	if f != nil && f.Convergence != nil {
		convDone, convTotal = f.Convergence.Done, f.Convergence.Total
	}
	if core && job.pending.Ran && job.pending.After == "converge" && f.Tasks != nil {
		base := job.pending.ConvTotal
		switch {
		case convDone < convTotal || base != nil && convTotal > *base:
			converge = convergeAppended
		case convDone == convTotal && (base != nil && convTotal == *base || base == nil && convTotal == 0):
			converge = convergeClean
			job.thread.Converged = true
			f = read()
		}
	}
	var wait *store.WebSpecWait
	var plan specPlan
	if job.eval && core && !f.Complete && f.Next != nil {
		wait, plan = m.specNext(job, f, converge)
	}
	// The step's agent lines, as an owner's Run adds them (SpecStepTurn).
	var step *specStep
	if plan.next != "" && wait == nil && !plan.ask {
		if key, _ := stepKey(plan.text); key != "" {
			text, agents := m.SpecStepTurn(job.s.id, plan.text)
			plan.text, step = text, &specStep{key: key, agents: agents}
		}
	}

	s := job.s
	if job.eval {
		// Queued under the Thread's send lock: an owner's send in flight
		// goes first, and the look then finds a newer turn.
		s.op.Lock()
		defer s.op.Unlock()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.spec == nil || s.spec.Mode != specAccepted {
		return
	}
	before := m.summaryLocked(s)
	defer m.changedLocked(s, before)
	if core && job.pending.Ran && job.rec > s.specRecApplied {
		// The counts as the next step starts: its end compares them. A
		// newer look's counts stand.
		s.specRecApplied = job.rec
		if f.Tasks != nil {
			done := f.Tasks.Done
			s.spec.TasksDone, s.spec.ConvTotal = &done, &convTotal
		}
		switch converge {
		case convergeAppended:
			s.spec.Converged = false
		case convergeClean:
			s.spec.Converged = true
		}
		s.specRev++
		m.persistLocked(s)
	}
	p := s.spec.Pending
	if !job.eval || p == nil || p.ID != job.pending.ID || s.turnSeq != job.seq || s.stopSeq != job.stop ||
		m.specAutoModeLocked(s) != job.mode || !m.specAutoOpenLocked(s) {
		return // not idle or taken over: what changed looks again
	}
	s.specRev++
	m.persistLocked(s)
	if plan.next == "" {
		s.spec.Pending = nil // nothing to start
		return
	}
	if wait == nil && !plan.repeat && !plan.loop && slices.Contains(s.spec.AutoSent, plan.next) {
		wait = &store.WebSpecWait{Kind: specWaitHeld, Reason: plan.label + " already started by itself once"}
	}
	if wait != nil {
		if plan.convergeHold {
			// The hold ends this run of rounds: what the owner starts
			// next counts again from none.
			s.spec.ConvergeRounds = 0
		}
		wait.Next, wait.After = plan.next, job.pending.After
		s.spec.Wait, s.spec.Pending = wait, nil
		return
	}
	id, err := newUUID()
	if err != nil {
		log.Warn("spec auto-run: generate request id", "session", s.id, "error", err)
		s.spec.Pending = nil
		return
	}
	s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + id, Text: plan.text, QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}, step: step,
		spec: &specQueued{auto: store.TurnSpecAuto{After: job.pending.After, Mode: job.mode, Reason: plan.reason, Ask: plan.ask},
			seq: s.turnSeq, stop: s.stopSeq, pid: p.ID, next: plan.next, repeat: plan.repeat, progress: plan.progress, ask: plan.ask,
			round: converge == convergeAppended && plan.next == "implement", limit: plan.limit, label: plan.label}})
	s.queueChanged = true
	m.kickDrainLocked(s)
}

// specPlan is what uam would send after a step: next's command (text), or
// the ask turn about open tasks. repeat marks Implement (Apply) again for
// its open tasks, progress that its last run ticked one, loop the Converge
// loop, which the once-only rule does not stop.
type specPlan struct {
	next, label, text, reason                 string
	repeat, progress, loop, ask, convergeHold bool
	// limit bounds Implement's runs again: the tasks open as it started.
	limit int
}

// specNext decides on f's next step after job's: a reason to wait, or the
// plan to send.
func (m *Manager) specNext(job specAutoJob, f *spectools.Feature, converge string) (*store.WebSpecWait, specPlan) {
	next := *f.Next
	after := job.pending.After
	afterLabel, nextLabel := specStepLabel(f, after), specStepLabel(f, next.Step)
	done, open := 0, 0
	if f.Tasks != nil {
		done, open = f.Tasks.Done, f.Tasks.Total-f.Tasks.Done
	}
	plan := specPlan{next: next.Step, label: nextLabel, text: next.Command}
	// Implement (Apply) that ended with tasks open is next again: it runs
	// again while a run ticks tasks, at most once per open task; a run
	// that ticked none has the agent ask the owner, once per stall.
	plan.repeat = after == next.Step && (next.Step == "implement" || next.Step == "apply") && open > 0
	// A look again after the owner answered the Decision model judges the
	// run it waited after: that one ticked tasks, or uam would have asked.
	base := job.pending.TasksDone
	plan.progress = !job.pending.Ran || base == nil || done > *base
	// The bound is the tasks open as Implement started, taken once per
	// chain: a run that ticks one at a time finishes, and one that adds
	// tasks faster than it ticks them stops.
	plan.limit = job.thread.RerunLimit
	if plan.limit == 0 {
		plan.limit = open
		if f.Tasks != nil && base != nil {
			plan.limit = max(open, f.Tasks.Total-*base)
		}
	}
	// Converge, then Implement for the tasks it appended, then Converge again.
	plan.loop = after == "converge" && next.Step == "implement" || after == "implement" && next.Step == "converge" && slices.Contains(job.thread.Ran, "converge")
	stalled := fmt.Sprintf("%s ticked no task; %d open", nextLabel, open)
	blocker := slices.IndexFunc(f.Blockers, func(b spectools.Blocker) bool { return specBlocks(b, next.Step, job.thread) })
	switch {
	case job.hold != "":
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: job.hold}, plan
	case blocker >= 0:
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: specBlockerWords(f.Blockers[blocker])}, plan
	case converge == convergeAppended && job.thread.ConvergeRounds+1 >= maxConvergeRounds:
		plan.convergeHold = true
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: fmt.Sprintf("Converge added tasks %d times", job.thread.ConvergeRounds+1)}, plan
	case plan.repeat && !plan.progress && job.thread.Asked:
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: stalled}, plan
	case plan.repeat && !plan.progress:
		plan.ask, plan.reason, plan.text = true, stalled, specAskPrompt(nextLabel, open)
		return nil, plan
	case plan.repeat && job.thread.Reruns >= plan.limit:
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: fmt.Sprintf("%s ran again %d times; %d open", nextLabel, job.thread.Reruns, open)}, plan
	case !plan.repeat && !plan.loop && slices.Contains(job.thread.AutoSent, next.Step):
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: nextLabel + " already started by itself once"}, plan
	case job.mode == string(store.ModeAssisted):
		wait, reason := m.specNextDecision(job, afterLabel, nextLabel)
		plan.reason = reason
		return wait, plan
	}
	return nil, plan
}

// specAskPrompt is uam's turn after an Implement (Apply) run that ticked
// no task: the agent asks the owner what to do with the open ones.
func specAskPrompt(step string, open int) string {
	return fmt.Sprintf("[uam] The %s step ended with %d tasks still open in tasks.md, and its last run ticked none of them. "+
		"Do not run %s again now. Use ask_user to ask the owner what to do with the open tasks: name each one and say why you could not finish it. "+
		"uam sent this message by itself, not the owner.", step, open, step)
}

// specNextDecision asks the Decision model whether the step that ended
// left a question or an open point for the owner: one call, bounded by
// Decide. It returns why the next step waits, or nil and the reason it may
// start.
func (m *Manager) specNextDecision(job specAutoJob, afterLabel, nextLabel string) (*store.WebSpecWait, string) {
	reply := strings.TrimSpace(job.reply)
	if reply == "" {
		// Nothing to judge: the step waits for the owner.
		return &store.WebSpecWait{Kind: specWaitHeld, Reason: afterLabel + " ended with no reply to read"}, ""
	}
	if len(reply) > maxSpecEvidence {
		reply = strings.ToValidUTF8(reply[len(reply)-maxSpecEvidence:], "")
	}
	input := fmt.Sprintf("<step_ended>%s</step_ended>\n<next_step>%s</next_step>\n<final_reply>\n%s\n</final_reply>", afterLabel, nextLabel, reply)
	result, err := m.Decide(m.ctx, DecisionRequest{Purpose: purposeSpecNext, TaskID: job.s.id, Instructions: specNextInstructions, Input: input, Options: specNextOptions})
	switch {
	case errors.Is(err, errDecisionUnavailable):
		return &store.WebSpecWait{Kind: specWaitError, Reason: "No Decision model is available"}, ""
	case err != nil:
		log.Info("spec auto-run: decision failed", "session", job.s.id, "error", err)
		return &store.WebSpecWait{Kind: specWaitError, Reason: "The Decision model did not answer: " + shortError(err)}, ""
	case result.Abstained:
		return &store.WebSpecWait{Kind: specWaitQuestion, Reason: "It could not tell whether " + afterLabel + " left a question for you"}, ""
	case result.Choice == "wait":
		return &store.WebSpecWait{Kind: specWaitQuestion, Reason: afterLabel + "'s reply leaves a question or an open point for you"}, ""
	}
	return nil, afterLabel + "'s reply leaves no question or open point"
}

// specStepLabel is step's label in f, or the step itself capitalized.
func specStepLabel(f *spectools.Feature, step string) string {
	for _, s := range f.Steps {
		if s.ID == step {
			return s.Label
		}
	}
	if step == "" {
		return "The last step"
	}
	return strings.ToUpper(step[:1]) + step[1:]
}

// specBlocks reports whether blocker b holds the step next back: open
// clarifications do not hold the first Clarify, which answers them.
func specBlocks(b spectools.Blocker, next string, thread *store.WebSpec) bool {
	return b.Kind != "clarifications" || next != "clarify" || slices.Contains(thread.Ran, "clarify")
}

// specBlockerWords says what a blocker holds back, in one line.
func specBlockerWords(b spectools.Blocker) string {
	switch b.Kind {
	case "clarifications":
		if b.Count == 1 {
			return "1 clarification is still open in the spec"
		}
		return fmt.Sprintf("%d clarifications are still open in the spec", b.Count)
	case specCriticalUnclear:
		return "Analyze may have reported critical issues"
	case specCriticalKind:
		if b.Count == 1 {
			return "Analyze found 1 critical issue"
		}
		return fmt.Sprintf("Analyze found %d critical issues", b.Count)
	}
	return fmt.Sprintf("%d %s", b.Count, strings.ReplaceAll(b.Kind, "_", " "))
}

// specCriticalKind is the blocker an Analyze with critical issues leaves
// on the steps after it; specCriticalUnclear one whose count UAM could not
// read.
const (
	specCriticalKind    = "critical_issues"
	specCriticalUnclear = "critical_unclear"
)
