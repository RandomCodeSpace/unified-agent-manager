package web

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// sendNowSession is a Thread whose turn runs, with the owner's messages texts
// in its queue; it returns their request IDs.
func sendNowSession(t *testing.T, m *Manager, prov *agenttest.Provider, texts ...string) (SessionSummary, *agenttest.Conversation, []string) {
	t.Helper()
	sum, conv := busySession(t, m, prov)
	var ids []string
	for _, text := range texts {
		ids = append(ids, mustUUID(t))
		mustSubmit(t, m, sum.ID, text, ids[len(ids)-1], ModeQueue, SubmissionQueued)
	}
	return sum, conv, ids
}

// heardOf counts how often the agent was given text, as a prompt or a steer.
func heardOf(conv *agenttest.Conversation, text string) int {
	n := 0
	for _, got := range slices.Concat(conv.Sends(), conv.Steers()) {
		if got == text {
			n++
		}
	}
	return n
}

// Send now takes the owner's message from the queue, with its attachment and
// file, and gives it to the running turn once. What waits stays as it was, and
// goes after the turn.
func TestSendNowJoinsTheRunningTurn(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	m := ts.m
	sum, conv, ids := sendNowSession(t, m, ts.prov, "a")
	writeFile(t, sum.Workdir+"/notes.md", "n")
	att := mustUpload(t, m, sum.ID, "log.txt", []byte("LOG"))
	b := mustUUID(t)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "b", RequestID: b, Mode: ModeQueue, Attachments: []string{att.ID}, Files: []string{"notes.md"}}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("queue b = %+v, %v", sub, err)
	}
	path := "/api/sessions/" + sum.ID + "/queue/" + b + "/steer"
	ts.want(t, http.StatusNoContent, http.MethodPost, path, "", withCookie(ts))
	p := conv.SteerPrompts()
	if len(p) != 1 || p[0].Text != "b" || len(p[0].Files) != 1 || len(p[0].Attachments) != 1 || string(p[0].Attachments[0].Data) != "LOG" {
		t.Fatalf("steers = %+v", p)
	}
	d := detail(t, m, sum.ID)
	if queueTexts(d) != "a" || d.QueuePaused || d.State != StateWorking || d.LastSubmission.RequestID != b || d.LastSubmission.Status != SubmissionAccepted {
		t.Fatalf("after Send now: queue %q, paused %t, %s, last %+v", queueTexts(d), d.QueuePaused, d.State, d.LastSubmission)
	}
	// A second press, and a page that lost the answer, send nothing.
	ts.want(t, http.StatusNoContent, http.MethodPost, path, "", withCookie(ts))
	mustSubmit(t, m, sum.ID, "b", b, ModeQueue, SubmissionAccepted)
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/sessions/"+sum.ID+"/queue/"+mustUUID(t)+"/steer", "", withCookie(ts))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "a after the turn", func() bool { return heardOf(conv, "a") == 1 })
	quiet(m, sum.ID)
	if heardOf(conv, "b") != 1 || conv.Sends()[1] != "a" {
		t.Fatalf("sends %q, steers %q", conv.Sends(), conv.Steers())
	}
	_ = ids
}

// A paused queue stays paused for the rest, until nothing is left in it.
func TestSendNowKeepsTheQueuePaused(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
	setSession(m, sum.ID, func(s *webSession) { s.queue.paused = true })
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	if d := detail(t, m, sum.ID); queueTexts(d) != "a" || !d.QueuePaused {
		t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
	noErr(t, m.SteerQueued(sum.ID, ids[0]))
	if d := detail(t, m, sum.ID); queueTexts(d) != "" || d.QueuePaused {
		t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
	if got := conv.Steers(); strings.Join(got, ",") != "b,a" {
		t.Fatalf("steers = %q", got)
	}
}

// What cannot join the turn stays where it waits, with the reason.
func TestSendNowRefusals(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		change func(s *webSession)
		code   int
		want   string
	}{
		"another model":   {func(s *webSession) { s.queue.prompts[1].Settings.Model = "other" }, http.StatusConflict, "another model, effort or context size"},
		"another effort":  {func(s *webSession) { s.queue.prompts[1].Settings.Effort = "low" }, http.StatusConflict, "another model, effort or context size"},
		"another context": {func(s *webSession) { s.queue.prompts[1].Settings.ContextSize = "long_context" }, http.StatusConflict, "another model, effort or context size"},
		"uam's own": {func(s *webSession) {
			s.queue.prompts[1].CI = &store.TurnCI{}
			s.queue.prompts[1].RequestID = ciRequestPrefix + s.queue.prompts[1].RequestID
		}, http.StatusBadRequest, "only your own message"},
		"a stop": {func(s *webSession) {
			s.stop.ownerSeq, s.turn.provRunning, s.turn.provGen, s.turn.provCount, s.stop.turn = 1, true, s.gen, 1, 1
		}, http.StatusConflict, "being stopped"},
		"the budget":       {func(s *webSession) { s.budget.limit.Reached = true }, http.StatusConflict, "budget"},
		"no turn, paused":  {func(s *webSession) { s.queue.paused = true; s.setBase(StateFailed, "") }, http.StatusConflict, "resume it to send this message"},
		"a missing upload": {func(s *webSession) { s.queue.prompts[1].Attachments = []agentapi.Attachment{{ID: "gone"}} }, http.StatusBadRequest, "is not an upload"},
		"a missing file":   {func(s *webSession) { s.queue.prompts[1].Files = []string{"gone.md"} }, http.StatusBadRequest, "gone.md"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv, ids := sendNowSession(t, m, prov, "a", "b", "c")
			setSession(m, sum.ID, c.change)
			id := ids[1]
			if name == "uam's own" {
				id = ciRequestPrefix + id
			}
			if err := m.SteerQueued(sum.ID, id); statusOf(err) != c.code || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("Send now = %v (%d), want %d with %q", err, statusOf(err), c.code, c.want)
			}
			if d := detail(t, m, sum.ID); queueTexts(d) != "a,b,c" || len(conv.Steers()) != 0 {
				t.Fatalf("queue %q, steers %q", queueTexts(d), conv.Steers())
			}
		})
	}
}

// A message the running turn refuses is back at its place, and goes later as
// if it had never left.
func TestSendNowRefusedByTheTurnGoesLater(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b", "c")
	conv.SetSteerHook(func(context.Context, string) error { return errors.New("not now") })
	if err := m.SteerQueued(sum.ID, ids[1]); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "not now") {
		t.Fatalf("Send now = %v", err)
	}
	conv.SetSteerHook(func(context.Context, string) error { return agentapi.ErrUnsupported })
	if err := m.SteerQueued(sum.ID, ids[1]); statusOf(err) != http.StatusConflict {
		t.Fatalf("Send now = %v", err)
	}
	if d := detail(t, m, sum.ID); queueTexts(d) != "a,b,c" || d.QueuePaused {
		t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
	for i, want := range []string{"a", "b", "c"} {
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, want, func() bool { return len(conv.Sends()) == i+2 })
		quiet(m, sum.ID)
		if got := conv.Sends()[i+1]; got != want {
			t.Fatalf("sends = %q", conv.Sends())
		}
		conv.EmitTurn(agentapi.TurnWorking, "")
	}
	// One uncertain is not sent again.
	d := mustUUID(t)
	mustSubmit(t, m, sum.ID, "d", d, ModeQueue, SubmissionQueued)
	conv.SetSteerHook(func(context.Context, string) error { return agentapi.ErrSubmissionUncertain })
	noErr(t, m.SteerQueued(sum.ID, d))
	if got := detail(t, m, sum.ID); queueTexts(got) != "" || got.LastSubmission.Status != SubmissionUncertain {
		t.Fatalf("queue %q, last %+v", queueTexts(got), got.LastSubmission)
	}
}

// The turn can end at any moment around Send now: before it, with the drain on
// its way, or while the provider takes the message. Each message still reaches
// the agent once.
func TestSendNowAsTheTurnEnds(t *testing.T) {
	t.Parallel()
	for range 20 {
		m, prov, _ := newTestManager(t)
		sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
		done := make(chan error, 1)
		go func() { done <- m.SteerQueued(sum.ID, ids[1]) }()
		conv.EmitTurn(agentapi.TurnCompleted, "")
		noErr(t, <-done)
		waitUntil(t, "both messages", func() bool {
			quiet(m, sum.ID)
			if heardOf(conv, "a") == 0 || heardOf(conv, "b") == 0 {
				conv.EmitTurn(agentapi.TurnWorking, "")
				conv.EmitTurn(agentapi.TurnCompleted, "")
				return false
			}
			return true
		})
		quiet(m, sum.ID)
		if heardOf(conv, "a") != 1 || heardOf(conv, "b") != 1 || queueTexts(detail(t, m, sum.ID)) != "" {
			t.Fatalf("sends %q, steers %q", conv.Sends(), conv.Steers())
		}
	}

	// Sent now after the turn, before the drain got to it: it starts the next.
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
	s := mustLookup(t, m, sum.ID)
	s.op.Lock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.mu.Lock()
	err := m.sendNextLocked(s, 1)
	m.mu.Unlock()
	s.op.Unlock()
	noErr(t, err)
	waitUntil(t, "the next turn", func() bool { return len(conv.Sends()) == 2 })
	if got := conv.Sends()[1]; got != "b" {
		t.Fatalf("the next turn began with %q", got)
	}
	_ = ids

	// The turn ends while the provider takes it: the provider starts a turn
	// with it, and what waits follows.
	m, prov, _ = newTestManager(t)
	sum, conv, ids = sendNowSession(t, m, prov, "a", "b")
	conv.SetSteerHook(func(context.Context, string) error {
		conv.EmitTurn(agentapi.TurnCompleted, "")
		conv.EmitTurn(agentapi.TurnWorking, "")
		return nil
	})
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "a", func() bool { return heardOf(conv, "a") == 1 })
	quiet(m, sum.ID)
	if heardOf(conv, "b") != 1 {
		t.Fatalf("sends %q, steers %q", conv.Sends(), conv.Steers())
	}
}

// takesAs has the fake provider take each steer as its message "m-<text>".
func takesAs(conv *agenttest.Conversation) {
	conv.SetSteerHook(func(_ context.Context, text string) error {
		prompts := conv.SteerPrompts()
		if accepted := prompts[len(prompts)-1].SteerAccepted; accepted != nil {
			accepted("m-" + text)
		}
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerAccepted})
		return nil
	})
}

// A message the turn took but did not use before the owner's Stop, or its
// failure, is back at the front of the paused queue, and goes once.
func TestSendNowDroppedByAStopIsBackInTheQueue(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b", "c", "d")
	takesAs(conv)
	for _, id := range ids[1:] {
		noErr(t, m.SteerQueued(sum.ID, id))
	}
	// The turn used b before the stop.
	conv.EmitItem(agentapi.Item{ID: "m-b", Kind: agentapi.ItemUser, Text: "b", Delivery: agentapi.DeliverySteer})
	for _, text := range []string{"c", "d"} {
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	d := detail(t, m, sum.ID)
	if queueTexts(d) != "c,d,a" || !d.QueuePaused || d.Queue[0].RequestID != ids[2] {
		t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
	conv.SetSteerHook(nil)
	noErr(t, m.ResumeQueue(sum.ID))
	for i, want := range []string{"c", "d", "a"} {
		waitUntil(t, want, func() bool { return len(conv.Sends()) == i+2 })
		quiet(m, sum.ID)
		if got := conv.Sends()[i+1]; got != want {
			t.Fatalf("sends = %q", conv.Sends())
		}
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	if heardOf(conv, "b") != 1 {
		t.Fatalf("steers = %q", conv.Steers())
	}
}

// So is one that the owner sent straight into the turn, and after a crash too.
func TestAMessageForTheRunningTurnIsNotLost(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	takesAs(conv)
	var ids []string
	for _, text := range []string{"used", "c", "d"} {
		ids = append(ids, mustUUID(t))
		mustSubmit(t, m, sum.ID, text, ids[len(ids)-1], ModeSteer, SubmissionAccepted)
	}
	conv.EmitItem(agentapi.Item{ID: "m-used", Kind: agentapi.ItemUser, Text: "used", Delivery: agentapi.DeliverySteer})
	if d := detail(t, m, sum.ID); queueTexts(d) != "" {
		t.Fatalf("while the turn runs: queue %q", queueTexts(d))
	}
	noErr(t, m.flush())
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	next := startManager(t, crashCopy(t, st), p)
	// Only the last can be looked up in the record, and leads (checkSent).
	waitUntil(t, "both after a crash", func() bool { return queueTexts(detail(t, next, sum.ID)) == "d,c" })

	for _, text := range []string{"c", "d"} {
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	d := detail(t, m, sum.ID)
	if queueTexts(d) != "c,d" || !d.QueuePaused || d.Queue[0].RequestID != ids[1] {
		t.Fatalf("after a stop: queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
}

// droppedBy has the turn in conv end as end says, without the messages it took.
func droppedBy(conv *agenttest.Conversation, kind agentapi.ErrorKind, texts ...string) {
	for _, text := range texts {
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	}
	if kind == "" {
		conv.EmitTurn(agentapi.TurnCancelled, "")
		return
	}
	failTurn(conv, kind)
}

// A rate limit drops the message. It follows the continuation while its
// conversation is open. After a crash, or once the provider ended, it may have
// arrived unseen: the continuation goes, and the message waits for the owner.
func TestADroppedMessageFollowsTheRetryOnlyWhenItIsSafe(t *testing.T) {
	t.Parallel()
	limited := func(t *testing.T) (*Manager, *agenttest.Provider, *store.Store, SessionSummary, *agenttest.Conversation) {
		t.Helper()
		m, prov, st := newTestManager(t)
		retryOn(t, m, true)
		sum, conv := busySession(t, m, prov)
		takesAs(conv)
		mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeSteer, SubmissionAccepted)
		droppedBy(conv, agentapi.ErrorRateLimit, "B")
		waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
		if got := queueTexts(detail(t, m, sum.ID)); got != "B" {
			t.Fatalf("queue %q", got)
		}
		return m, prov, st, sum, conv
	}
	waits := func(t *testing.T, m *Manager, p *agenttest.Provider, id string) {
		t.Helper()
		fireRetry(t, m, id)
		waitUntil(t, "the continuation", func() bool { return p.Last() != nil && heardOf(p.Last(), rateContinuation) == 1 })
		conv := p.Last()
		finishTurn(conv, "c", "Done.")
		waitUntil(t, "the pause", func() bool { return detail(t, m, id).QueuePaused })
		if d := detail(t, m, id); queueTexts(d) != "B" || heardOf(conv, "B") != 0 {
			t.Fatalf("queue %q, paused %t, sends %q", queueTexts(d), d.QueuePaused, conv.Sends())
		}
		noErr(t, m.ResumeQueue(id))
		waitUntil(t, "B for the owner", func() bool { return heardOf(conv, "B") == 1 })
	}
	t.Run("the conversation is open", func(t *testing.T) {
		t.Parallel()
		m, _, _, sum, conv := limited(t)
		fireRetry(t, m, sum.ID)
		waitSends(t, conv, 2)
		finishTurn(conv, "c", "Done.")
		if sends := waitSends(t, conv, 3); sends[2] != "B" {
			t.Fatalf("sends = %q", sends)
		}
	})
	t.Run("a crash", func(t *testing.T) {
		t.Parallel()
		m, _, st, sum, _ := limited(t)
		noErr(t, m.flush())
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, journal(false))
		next := startManager(t, crashCopy(t, st), p)
		waitUntil(t, "the retry after the start", func() bool { return mustSummary(t, next, sum.ID).Retry != nil })
		waits(t, next, p, sum.ID)
	})
	t.Run("the provider ended", func(t *testing.T) {
		t.Parallel()
		m, prov, _, sum, conv := limited(t)
		conv.Exit("gone")
		waits(t, m, prov, sum.ID)
	})
}

// The same for the other ways a queue goes on by itself: a restart that cuts the
// continuation, and a place that opens for a thread that waits.
func TestAReturnedMessageNeverGoesByItselfInAnotherConversation(t *testing.T) {
	t.Parallel()
	t.Run("a restart cuts the continuation", func(t *testing.T) {
		t.Parallel()
		m, prov, st := newTestManager(t)
		always := store.ResumeAlways
		_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: &always})
		noErr(t, err)
		retryOn(t, m, true)
		sum, conv := busySession(t, m, prov)
		takesAs(conv)
		mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeSteer, SubmissionAccepted)
		droppedBy(conv, agentapi.ErrorRateLimit, "B")
		waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
		fireRetry(t, m, sum.ID)
		waitSends(t, conv, 2)
		conv.EmitTurn(agentapi.TurnWorking, "")
		noErr(t, m.flush())
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, nil)
		next := startManager(t, crashCopy(t, st), p)
		waitUntil(t, "the continued turn", func() bool { return p.Last() != nil && len(p.Last().Sends()) == 1 })
		quiet(next, sum.ID)
		p.Last().EmitTurn(agentapi.TurnWorking, "")
		p.Last().EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the pause", func() bool { return detail(t, next, sum.ID).QueuePaused })
		if sends := p.Last().Sends(); len(sends) != 1 || queueTexts(detail(t, next, sum.ID)) != "B" {
			t.Fatalf("sends %q", sends)
		}
	})
	t.Run("a place opens", func(t *testing.T) {
		t.Parallel()
		m, prov, _, project := limited(t, 1)
		waits := launchNamed(t, m, project, "waits", nil)
		waitWorks(t, m, waits)
		conv := convOf(t, prov, waits)
		conv.EmitTurn(agentapi.TurnWorking, "")
		takesAs(conv)
		mustSubmit(t, m, waits.ID, "B", mustUUID(t), ModeSteer, SubmissionAccepted)
		busy := launchNamed(t, m, project, "busy", nil)
		droppedBy(conv, agentapi.ErrorQuery, "B")
		waitWorks(t, m, busy)
		s := mustLookup(t, m, waits.ID)
		m.mu.Lock()
		before := m.summaryLocked(s)
		s.queue.prompts[0].Waits, s.queue.paused, s.queue.changed, m.lineUsed = true, false, true, true
		m.changedLocked(s, before)
		m.mu.Unlock()
		conv.Exit("gone")
		convOf(t, prov, busy).EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the pause", func() bool { return detail(t, m, waits.ID).QueuePaused })
		quiet(m, waits.ID)
		if d := detail(t, m, waits.ID); queueTexts(d) != "B" || convOf(t, prov, waits) != conv {
			t.Fatalf("queue %q", queueTexts(d))
		}
		noErr(t, m.ResumeQueue(waits.ID))
		waitUntil(t, "B for the owner", func() bool { return convOf(t, prov, waits) != conv && heardOf(convOf(t, prov, waits), "B") == 1 })
	})
}

// The provider uses returned messages after all: each leaves the queue, also
// when the turn gave them back one after the other, or uam sends one at that
// moment.
func TestAReturnedMessageThatIsUsedAfterAllGoesOnce(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	takesAs(conv)
	for _, text := range []string{"x", "y"} {
		mustSubmit(t, m, sum.ID, text, mustUUID(t), ModeSteer, SubmissionAccepted)
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	}
	failTurn(conv, agentapi.ErrorQuery)
	used := func(text string) {
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text})
	}
	used("x")
	if d := detail(t, m, sum.ID); queueTexts(d) != "y" || !d.QueuePaused {
		t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")

	conv.SetSendHook(func(context.Context, string) error {
		conv.SetSendHook(nil)
		used("y")
		return agentapi.ErrBusy
	})
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "the refused send", func() bool { quiet(m, sum.ID); return heardOf(conv, "y") > 1 })
	conv.EmitTurn(agentapi.TurnCompleted, "")
	quiet(m, sum.ID)
	if d := detail(t, m, sum.ID); queueTexts(d) != "" || heardOf(conv, "y") != 2 { // the steer, and the refused prompt
		t.Fatalf("queue %q, sends %q", queueTexts(d), conv.Sends())
	}

	// And while the owner gives it to a later turn with Send now.
	conv.EmitTurn(agentapi.TurnWorking, "")
	z := mustUUID(t)
	mustSubmit(t, m, sum.ID, "z", z, ModeSteer, SubmissionAccepted)
	conv.EmitItem(agentapi.Item{ID: "m-z", Kind: agentapi.ItemUser, Text: "z", Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	conv.SetSteerHook(func(context.Context, string) error {
		conv.EmitItem(agentapi.Item{ID: "m-z", Kind: agentapi.ItemUser, Text: "z"})
		return errors.New("already there")
	})
	noErr(t, m.SteerQueued(sum.ID, z))
	if d := detail(t, m, sum.ID); queueTexts(d) != "" || d.QueuePaused {
		t.Fatalf("after Send now: queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}
}

// A queue that a stop paused waits for the owner, also when a later turn fails
// and is continued.
func TestARetryLeavesAnEarlierPauseAlone(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	retryOn(t, m, true)
	sum, conv := busySession(t, m, prov)
	takesAs(conv)
	mustSubmit(t, m, sum.ID, "x", mustUUID(t), ModeSteer, SubmissionAccepted)
	droppedBy(conv, "", "x")
	conv.SetSteerHook(nil)
	mustSubmit(t, m, sum.ID, "x again", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, st, prov.Name(), sum.ID); !rec.Web.Retry.Held {
		t.Fatalf("saved without the pause: %+v", rec.Web.Retry)
	}
	fireRetry(t, m, sum.ID)
	sends := waitSends(t, conv, 3)
	finishTurn(conv, "c", "Done.")
	quiet(m, sum.ID)
	if d := detail(t, m, sum.ID); len(conv.Sends()) != 3 || queueTexts(d) != "x" || !d.QueuePaused {
		t.Fatalf("queue %q, paused %t, sends %q, then %q", queueTexts(d), d.QueuePaused, sends, conv.Sends())
	}
}

// The turn ended, and the agent still holds a message for it: the thread is not
// put away nor rewound under it. An idle conversation still closes, and the
// message waits in the queue then.
func TestAThreadIsKeptWhileAMessageIsOnItsWay(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	takesAs(conv)
	mustSubmit(t, m, sum.ID, "x", mustUUID(t), ModeSteer, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Archive(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("Archive = %v", err)
	}
	s := mustLookup(t, m, sum.ID)
	m.mu.Lock()
	rests, refused, ship := s.restsLocked(), s.settleableLocked(), m.idleBlockedLocked(s)
	m.mu.Unlock()
	if rests != nil || refused == nil || ship != "busy" {
		t.Fatalf("rests: %v, may be put away: %v, a request may merge: %q", rests, refused, ship)
	}
	m.mu.Lock()
	s.activeAt = m.now().Add(-2 * idleClose)
	m.mu.Unlock()
	m.closeIdleConversations()
	if d := detail(t, m, sum.ID); d.Open || queueTexts(d) != "x" || !d.QueuePaused || !d.Queue[0].Unchecked {
		t.Fatalf("after the idle close: open %t, queue %q, paused %t", d.Open, queueTexts(d), d.QueuePaused)
	}
}

// A turn holds as many messages as the queue does.
func TestATurnTakesOnlySoManyMessages(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	takesAs(conv)
	for i := range maxQueue {
		mustSubmit(t, m, sum.ID, "m"+strconv.Itoa(i), mustUUID(t), ModeSteer, SubmissionAccepted)
	}
	one := PromptRequest{Text: "one more", RequestID: mustUUID(t), Mode: ModeSteer}
	if _, err := m.Submit(sum.ID, one); statusOf(err) != http.StatusConflict {
		t.Fatalf("one more = %v", err)
	}
	conv.EmitItem(agentapi.Item{ID: "m-m0", Kind: agentapi.ItemUser, Text: "m0", Delivery: agentapi.DeliverySteer})
	if sub, err := m.Submit(sum.ID, one); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("once the agent has one = %+v, %v", sub, err)
	}
}

// The provider took the messages, and uam dies before the conversation holds
// them. The next start looks: one that is there has arrived, one that is not
// waits in the paused queue. With several, only the last can be looked up; the
// others wait marked as unchecked.
func TestSendNowTakenAndThenARestart(t *testing.T) {
	t.Parallel()
	for _, took := range []bool{true, false} {
		m, prov, st := newTestManager(t)
		sum, conv, ids := sendNowSession(t, m, prov, "A", "B", "C")
		takesAs(conv)
		noErr(t, m.SteerQueued(sum.ID, ids[1]))
		noErr(t, m.flush())
		crashed := crashCopy(t, st)
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, journal(took))
		next := startManager(t, crashed, p)
		want := "B,A,C"
		if took {
			want = "A,C"
		}
		waitUntil(t, want, func() bool { return queueTexts(detail(t, next, sum.ID)) == want })
		if d := detail(t, next, sum.ID); !d.QueuePaused || d.Queue[0].Unchecked {
			t.Fatalf("took %t: paused %t, first %+v", took, d.QueuePaused, d.Queue[0])
		}

		// Two of them: the last is looked up, the other is the owner's to decide.
		noErr(t, m.SteerQueued(sum.ID, ids[2]))
		noErr(t, m.flush())
		crashed = crashCopy(t, st)
		p = agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, journal(false))
		next = startManager(t, crashed, p)
		waitUntil(t, "both are back", func() bool { return queueTexts(detail(t, next, sum.ID)) == "C,B,A" })
		if q := detail(t, next, sum.ID).Queue; q[0].Unchecked || !q[1].Unchecked || q[2].Unchecked {
			t.Fatalf("queue = %+v", q)
		}
		// The owner resumes: each of them arrives once, and what is behind goes on.
		noErr(t, next.ResumeQueue(sum.ID))
		for i, want := range []string{"C", "B", "A"} {
			waitUntil(t, want, func() bool { return p.Last() != nil && len(p.Last().Sends()) == i+1 })
			quiet(next, sum.ID)
			if got := p.Last().Sends(); got[i] != want {
				t.Fatalf("sends = %q", got)
			}
			p.Last().EmitTurn(agentapi.TurnWorking, "")
			p.Last().EmitTurn(agentapi.TurnCompleted, "")
		}
		if d := detail(t, next, sum.ID); queueTexts(d) != "" || d.QueuePaused {
			t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
		}

		// Once the conversation holds them a restart looks for nothing.
		for _, text := range []string{"B", "C"} {
			conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer})
		}
		noErr(t, m.flush())
		rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
		if len(rec.Web.SentPrompt) != 0 || strings.Contains(string(rec.Web.Queue), `"B"`) {
			t.Fatalf("saved %s and queue %s", rec.Web.SentPrompt, rec.Web.Queue)
		}
	}
}

// A turn that ends while it refuses the message: after a failure or a stop the
// message waits in the paused queue, and starts nothing.
func TestSendNowRefusedAsTheTurnFails(t *testing.T) {
	t.Parallel()
	for _, end := range []agentapi.TurnState{agentapi.TurnFailed, agentapi.TurnCancelled, agentapi.TurnCompleted} {
		m, prov, _ := newTestManager(t)
		sum, conv, ids := sendNowSession(t, m, prov, "a")
		conv.SetSteerHook(func(context.Context, string) error {
			conv.EmitTurn(end, "")
			return errors.New("the turn ended")
		})
		if err := m.SteerQueued(sum.ID, ids[0]); statusOf(err) != http.StatusConflict {
			t.Fatalf("%s: Send now = %v", end, err)
		}
		if end == agentapi.TurnCompleted {
			waitUntil(t, "a after the turn", func() bool { return heardOf(conv, "a") == 2 })
			continue // one refused steer, one prompt
		}
		time.Sleep(50 * time.Millisecond)
		quiet(m, sum.ID)
		if d := detail(t, m, sum.ID); queueTexts(d) != "a" || !d.QueuePaused || len(conv.Sends()) != 1 {
			t.Fatalf("%s: queue %q, paused %t, sends %q", end, queueTexts(d), d.QueuePaused, conv.Sends())
		}
	}
}

// The provider ends while messages it took are not in the conversation yet:
// they are back at once at the front of the paused queue, marked, since they
// may have arrived. So is one whose steer still waits for its answer.
func TestSendNowAndTheProviderEnds(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b", "c")
	takesAs(conv)
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	conv.SetSteerHook(func(_ context.Context, text string) error {
		prompts := conv.SteerPrompts()
		prompts[len(prompts)-1].SteerAccepted("m-" + text)
		conv.Exit("gone")
		return m.flush() // a save before Send now has its answer
	})
	noErr(t, m.SteerQueued(sum.ID, ids[2]))
	check := func(m *Manager) {
		t.Helper()
		d := detail(t, m, sum.ID)
		if queueTexts(d) != "b,c,a" || !d.QueuePaused || !d.Queue[0].Unchecked || !d.Queue[1].Unchecked || d.Queue[2].Unchecked {
			t.Fatalf("queue %q, paused %t: %+v", queueTexts(d), d.QueuePaused, d.Queue)
		}
	}
	check(m)
	noErr(t, m.flush())
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	next := startManager(t, crashCopy(t, st), p)
	check(next)
	noErr(t, next.ResumeQueue(sum.ID))
	for i, want := range []string{"b", "c", "a"} {
		waitUntil(t, want, func() bool { return p.Last() != nil && len(p.Last().Sends()) == i+1 })
		quiet(next, sum.ID)
		if got := p.Last().Sends(); got[i] != want {
			t.Fatalf("sends = %q", got)
		}
		p.Last().EmitTurn(agentapi.TurnWorking, "")
		p.Last().EmitTurn(agentapi.TurnCompleted, "")
	}
}

// So are they when the owner closes the conversation.
func TestSendNowAndTheOwnerCloses(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
	takesAs(conv)
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	_, err := m.Close(sum.ID)
	noErr(t, err)
	if d := detail(t, m, sum.ID); queueTexts(d) != "b,a" || !d.QueuePaused || !d.Queue[0].Unchecked {
		t.Fatalf("queue %q, paused %t: %+v", queueTexts(d), d.QueuePaused, d.Queue)
	}
}

// The provider takes the message after it ended for uam: it is back too.
func TestSendNowTakenAfterTheProviderEnded(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
	conv.SetSteerHook(func(_ context.Context, text string) error {
		conv.Exit("gone")
		prompts := conv.SteerPrompts()
		prompts[len(prompts)-1].SteerAccepted("m-" + text)
		return nil
	})
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	d := detail(t, m, sum.ID)
	if queueTexts(d) != "b,a" || !d.QueuePaused || !d.Queue[0].Unchecked {
		t.Fatalf("queue %q, paused %t: %+v", queueTexts(d), d.QueuePaused, d.Queue)
	}
	s := mustLookup(t, m, sum.ID)
	m.mu.Lock()
	defer m.mu.Unlock()
	if sub, _ := s.findRequest(ids[1]); sub.Status != SubmissionQueued {
		t.Fatalf("its request is %+v", sub)
	}
}

// With no turn to join, what would refuse the message still does.
func TestSendNowRefusalsWithoutATurn(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		change func(m *Manager, s *webSession)
		code   int
	}{
		"uam's own": {func(_ *Manager, s *webSession) {
			s.queue.prompts[1].RequestID = ciRequestPrefix + s.queue.prompts[1].RequestID
		}, http.StatusBadRequest},
		"the budget":                 {func(_ *Manager, s *webSession) { s.budget.limit.Reached = true }, http.StatusConflict},
		"a backup":                   {func(m *Manager, _ *webSession) { m.backups.hold = make(chan struct{}) }, http.StatusConflict},
		"a rewind":                   {func(_ *Manager, s *webSession) { s.rewind = &store.WebRewind{State: rewindPending} }, http.StatusConflict},
		"the start":                  {func(_ *Manager, s *webSession) { s.folder.setup = &worktreeSetup{} }, http.StatusConflict},
		"a head that waits to start": {func(_ *Manager, s *webSession) { s.queue.prompts[0].Waits = true }, http.StatusConflict},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, _, _ := sendNowSession(t, m, prov, "a", "b")
			s := mustLookup(t, m, sum.ID)
			m.mu.Lock()
			s.setBase(StateCompleted, "")
			c.change(m, s)
			id := s.queue.prompts[1].RequestID
			m.mu.Unlock()
			s.op.Lock()
			err := m.sendNow(s, id)
			s.op.Unlock()
			m.mu.Lock()
			order := s.queue.prompts[0].Text + s.queue.prompts[1].Text
			m.backups.hold, s.folder.setup = nil, nil
			m.mu.Unlock()
			if statusOf(err) != c.code || order != "ab" {
				t.Fatalf("Send now = %v (%d), queue %q", err, statusOf(err), order)
			}
		})
	}
}

// A stop puts the message back while the provider's call still runs, and uam
// dies before that call returned, or right after it: the message waits once,
// and goes once the owner resumes the queue.
func TestSendNowPutBackBeforeTheCallReturned(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv, ids := sendNowSession(t, m, prov, "a", "b")
	crashed := map[string]*store.Store{}
	conv.SetSteerHook(func(_ context.Context, text string) error {
		prompts := conv.SteerPrompts()
		prompts[len(prompts)-1].SteerAccepted("m-" + text)
		conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
		conv.EmitTurn(agentapi.TurnCancelled, "")
		err := m.flush()
		crashed["before"] = crashCopy(t, st)
		return err
	})
	noErr(t, m.SteerQueued(sum.ID, ids[1]))
	crashed["after"] = crashCopy(t, st)
	if rec, _ := loadRecord(t, st, prov.Name(), sum.ID); rec.Web.RequestID == ids[1] {
		t.Errorf("saved as %q while it waits in the queue", rec.Web.RequestStatus)
	}
	for when, st := range crashed {
		sentOnceResumed(t, when, st, sum)
	}
}

// sentOnceResumed starts uam on st, where the paused queue of the Thread sum
// holds b and a, and resumes it: b goes once, and first.
func sentOnceResumed(t *testing.T, when string, st *store.Store, sum SessionSummary) {
	t.Helper()
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	m := startManager(t, st, p)
	waitUntil(t, "the check of the last message", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[sum.ID].sends.unconfirmed == nil
	})
	if d := detail(t, m, sum.ID); queueTexts(d) != "b,a" || !d.QueuePaused {
		t.Errorf("%s: queue %q, paused %t", when, queueTexts(d), d.QueuePaused)
		return
	}
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "a message", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
	if got := p.Last().Sends(); got[0] != "b" {
		t.Errorf("%s: sends = %q", when, got)
	}
}

// A record that has a queued message as accepted too, as an earlier uam could
// save it: the queue counts, and the message goes.
func TestAQueuedMessageSavedAsAcceptedIsSent(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, _, ids := sendNowSession(t, m, prov, "b", "a")
	setSession(m, sum.ID, func(s *webSession) {
		s.setBase(StateCancelled, "")
		s.queue.paused = true
		sub := Submission{RequestID: ids[0], Status: SubmissionAccepted, Time: m.now()}
		s.sends.last = &sub
		s.sends.ledgerLocked(ids[0], &sub)
		m.persistLocked(s)
	})
	noErr(t, m.flush())
	sentOnceResumed(t, "accepted", crashCopy(t, st), sum)
}
