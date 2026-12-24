package web

import (
	"cmp"
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// The log tells the story of each Thread: one line for each decision that
// changes what happens to it, not for each event. A search for the Thread's ID
// gives its story.
//
// The fields have the same names in all lines: thread, project, request, turn,
// reason, by and error. A reason is a text or a code of the source, so a search
// for it finds the place that decided. No line has the words of a message, a
// title, a command or a reply. docs/contributing/find-a-fault.md says what to
// look for.

// maxLogLines is how many lines of the Threads wait for a slow disk. The log
// loses what comes after them, and says how many lines that was.
const maxLogLines = 10_000

// threadLog writes the lines of the Threads in the order of their decisions.
type threadLog struct {
	mu    sync.Mutex
	lines []func()
	lost  int
	// written is closed once no line waits; nil while none does.
	written chan struct{}
}

// logThread writes a line about the Thread id: msg is a constant, and fields
// are names and values; an empty text is left out. The line has the time of the
// call, and another goroutine writes it: the caller can hold mu, and a slow disk
// must not hold up every Thread.
func (m *Manager) logThread(id, msg string, fields ...any) {
	m.threadLog.add(slog.LevelInfo, id, msg, fields)
}

// warnThread is logThread for a fault.
func (m *Manager) warnThread(id, msg string, fields ...any) {
	m.threadLog.add(slog.LevelWarn, id, msg, fields)
}

// logLater is logThread for a line that is about no Thread. It leaves no field
// out.
func (m *Manager) logLater(level slog.Level, msg string, fields ...any) {
	m.threadLog.put(level, msg, fields)
}

func (l *threadLog) add(level slog.Level, id, msg string, fields []any) {
	fields = append([]any{"thread", id}, fields...)
	kept := make([]any, 0, len(fields))
	for i := 0; i+1 < len(fields); i += 2 {
		if fields[i+1] != "" {
			kept = append(kept, fields[i], fields[i+1])
		}
	}
	l.put(level, msg, kept)
}

// put has a line written with the lines of the Threads, in the order of the
// calls.
func (l *threadLog) put(level slog.Level, msg string, fields []any) {
	to, line := log.L().Handler(), slog.NewRecord(time.Now(), level, msg, 0)
	if !to.Enabled(context.Background(), level) {
		return
	}
	line.Add(fields...)
	write := to.Handle
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.lines) >= maxLogLines {
		l.lost++
		return
	}
	l.lines = append(l.lines, func() {
		defer log.Recover("thread log")
		_ = write(context.Background(), line)
	})
	if l.written == nil {
		l.written = make(chan struct{})
		go l.write()
	}
}

// write writes the lines that wait, until none does.
func (l *threadLog) write() {
	for {
		l.mu.Lock()
		lost := l.lost
		if len(l.lines) == 0 && lost == 0 {
			close(l.written)
			l.written = nil
			l.mu.Unlock()
			return
		}
		if len(l.lines) == 0 {
			l.lost = 0
			l.mu.Unlock()
			log.Warn("lines about the threads were lost, the log was too slow", "count", lost)
			continue
		}
		next := l.lines[0]
		l.lines[0] = nil
		l.lines = l.lines[1:]
		l.mu.Unlock()
		next()
	}
}

// flush waits until the lines are written, or ctx ends. Shutdown calls it last.
func (l *threadLog) flush(ctx context.Context) {
	l.mu.Lock()
	written := l.written
	l.mu.Unlock()
	if written == nil {
		return
	}
	select {
	case <-written:
	case <-ctx.Done():
	}
}

// causes are why the jobs that repeat failed last, by job.
type causes struct{ last sync.Map }

// changed notes why job fails now, "" when it works, and reports whether that is
// news: a job that repeats logs each cause once, and once that it is over.
func (c *causes) changed(job, cause string) bool {
	if cause == "" {
		_, failed := c.last.LoadAndDelete(job)
		return failed
	}
	last, _ := c.last.Swap(job, cause)
	return last != cause
}

// senderLocked names who sends in as reqID: the owner, or the part of UAM that
// sends by itself, by the word in its request ID ("uam-ci-…" is ci). The caller
// holds mu.
func (s *webSession) senderLocked(in turnInput, reqID string) string {
	switch {
	case in.wrap:
		return "budget"
	case in.resume != nil:
		return in.resume.kind()
	case in.launch && s.origin.routineID != "":
		return "routine"
	case in.launch && s.origin.spawnedBy != "":
		return "creator"
	case s.shipping() && reqID == s.ship.current.Prompt, s.shipStopped(reqID):
		return "ship"
	}
	if own, ok := strings.CutPrefix(reqID, "uam-"); ok {
		by, _, _ := strings.Cut(own, "-")
		return by
	}
	return "owner"
}

// logMessage says what became of the message in, sent as reqID, or steered into
// the running turn. err is why it was not. The caller does not hold mu.
func (m *Manager) logMessage(s *webSession, in turnInput, reqID string, steered bool, sub Submission, err error) {
	if in.command != "" {
		m.logCommand(s.id, reqID, sub, err)
		return
	}
	m.mu.Lock()
	by := s.senderLocked(in, reqID)
	m.mu.Unlock()
	switch {
	case err != nil:
		m.logThread(s.id, "message refused", "request", reqID, "by", by, "reason", feature.Reason(err))
	case sub.Status == SubmissionQueued:
		m.logThread(s.id, "message queued", "request", reqID, "by", by)
	case sub.Status == SubmissionUncertain:
		m.logThread(s.id, "message sent, its arrival is not known", "request", reqID, "by", by)
	case sub.Status != SubmissionAccepted:
		m.logThread(s.id, "message refused", "request", reqID, "by", by, "reason", "the agent did not take it")
	case steered:
		m.logThread(s.id, "message sent into the running turn", "request", reqID, "by", by)
	default:
		m.logThread(s.id, "message sent", "request", reqID, "by", by)
	}
}

// logRefusedEarly says why the message reqID did not come to submit. What the
// request names can be no thread, and its ID any text. The caller does not hold mu.
func (m *Manager) logRefusedEarly(id, reqID string, err error) {
	s, lost := m.lookup(id)
	if lost != nil {
		return
	}
	if !validRequestID(reqID) {
		reqID = ""
	}
	m.logMessage(s, turnInput{}, reqID, false, Submission{}, err)
}

// logCommand says what became of the command sent as reqID.
func (m *Manager) logCommand(id, reqID string, sub Submission, err error) {
	switch {
	case err != nil:
		m.logThread(id, "command refused", "request", reqID, "reason", feature.Reason(err))
	case sub.Status == SubmissionUncertain:
		m.logThread(id, "command sent, its end is not known", "request", reqID)
	case sub.Status == SubmissionRejected:
		m.logThread(id, "command refused", "request", reqID, "reason", "the agent did not take it")
	default:
		m.logThread(id, "command ran", "request", reqID)
	}
}

// logHeldLocked says once why the head of s's queue waits. The caller holds mu.
func (m *Manager) logHeldLocked(s *webSession, reqID, why string) {
	if held := reqID + " " + why; s.queue.heldFor != held {
		s.queue.heldFor = held
		m.logThread(s.id, "message held", "request", reqID, "by", s.senderLocked(turnInput{}, reqID), "reason", why)
	}
}

// logDroppedLocked says why the message reqID left the queue of s and was not
// sent. The caller holds mu.
func (m *Manager) logDroppedLocked(s *webSession, reqID, why string) {
	m.logThread(s.id, "message dropped", "request", reqID, "by", s.senderLocked(turnInput{}, reqID), "reason", why)
}

// startedBy names what started the turn: its message's sender, or "other" for
// one the agent began by itself, or that a retry or a check began.
func startedBy(t TurnTiming) string {
	switch {
	case t.UAMPrompt != "":
		return t.UAMPrompt
	case t.Peer != nil:
		return "peer"
	case len(t.Woke) > 0:
		return "wake"
	case t.CI != nil:
		return "ci"
	case t.Origin != "":
		return t.Origin
	}
	return "other"
}

// logTurnEndLocked says how the turn t of s ended. s has its last state already.
// The caller holds mu.
func (m *Manager) logTurnEndLocked(s *webSession, t TurnTiming) {
	why := s.stop.code
	if t.State == StateFailed {
		why = cmp.Or(string(s.failKind), "the provider reported that the turn failed")
	}
	m.logThread(s.id, "turn ended", "turn", t.ID, "state", t.State, "reason", why, "duration_ms", t.EndedAt.Sub(t.StartedAt).Milliseconds())
}

// logBudgetLocked says which limit of its budget s has reached, and what it does
// now. The caller holds mu.
func (m *Manager) logBudgetLocked(s *webSession) {
	limit := "the account quota is used"
	if s.budget.limit.Credits > 0 && s.budgetSpent() >= s.budget.limit.Credits {
		limit = "the credits are used"
	}
	m.logThread(s.id, "budget reached", "reason", limit, "next", s.atBudgetLocked())
}

// logAskedLocked says that s waits for the owner on ix. The caller holds mu.
func (m *Manager) logAskedLocked(s *webSession, ix *interaction) {
	if ix.Kind == agentapi.InteractionPermission {
		m.logThread(s.id, "permission asked", "request", ix.ID, "mode", string(s.mode), "reason", ix.gate)
		return
	}
	m.logThread(s.id, "question asked", "request", ix.ID, "kind", string(ix.Kind))
}

// logAnsweredLocked says who answered ix. The caller holds mu.
func (m *Manager) logAnsweredLocked(s *webSession, ix *interaction, by string) {
	allowed := ix.State == agentapi.InteractionAnswered
	if ix.Kind == agentapi.InteractionPermission {
		m.logThread(s.id, "permission answered", "request", ix.ID, "mode", string(s.mode), "by", by, "allowed", allowed)
		return
	}
	m.logThread(s.id, "question answered", "request", ix.ID, "kind", string(ix.Kind), "by", by, "declined", !allowed)
}

// logWithdrawnLocked says that nobody answers ix any more, and why. The caller
// holds mu.
func (m *Manager) logWithdrawnLocked(s *webSession, ix *interaction, why string) {
	if ix.Kind == agentapi.InteractionPermission {
		m.logThread(s.id, "permission withdrawn", "request", ix.ID, "reason", why)
		return
	}
	m.logThread(s.id, "question withdrawn", "request", ix.ID, "kind", string(ix.Kind), "reason", why)
}

// logShipLocked says what the Ship of s does or waits for now. A reason that is
// no code can have a name in it: only the Thread shows that one. The caller holds
// mu.
func (m *Manager) logShipLocked(s *webSession) {
	why := s.ship.current.Reason
	if why != "" && !slices.Contains([]string{shipApproval, shipDraft, shipDiscussions, shipPolicy, shipCommits, shipFiles, shipReview, shipRefused}, why) {
		why = "the thread shows it"
	}
	m.logThread(s.id, "ship changed", "state", s.ship.current.State, "reason", why)
}

// placeMode is the kind of folder a Thread works in, "" for the Project's own.
func placeMode(p *store.WebPlace) string {
	if p == nil {
		return ""
	}
	return p.Mode
}
