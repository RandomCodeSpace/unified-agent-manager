package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// cutSend leaves the message "B" with the provider, unanswered, as the
// service ends: sent directly, from the queue, or as a steer. It returns the
// Thread, B's request ID and the store the next start reads.
func cutSend(t *testing.T, how, end string, resume bool) (SessionSummary, string, *store.Store) {
	t.Helper()
	return cutSendOf(t, how, end, resume, nil)
}

// cutSendOf is cutSend after prepare changed the Thread or the message.
func cutSendOf(t *testing.T, how, end string, resume bool, prepare func(m *Manager, sum SessionSummary, conv *agenttest.Conversation, req *PromptRequest)) (SessionSummary, string, *store.Store) {
	t.Helper()
	m, prov, st := newTestManager(t)
	if resume {
		_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
		noErr(t, err)
	}
	sum, conv := busySession(t, m, prov)
	req := PromptRequest{Text: "B", RequestID: mustUUID(t)}
	if prepare != nil {
		prepare(m, sum, conv, &req)
	}
	b, sending := req.RequestID, make(chan struct{})
	hook := func(ctx context.Context, prompt string) error {
		if prompt != req.Text {
			return nil
		}
		close(sending)
		<-ctx.Done()
		if end == "planned, not yet written" {
			return ctx.Err()
		}
		// As the adapter reports a call cut after it was written.
		return fmt.Errorf("%w: %w", agentapi.ErrSubmissionUncertain, ctx.Err())
	}
	conv.SetSendHook(hook)
	conv.SetSteerHook(hook)
	submitted := make(chan struct{})
	send := func(mode string) {
		req.Mode = mode
		go func() {
			defer close(submitted)
			_, _ = m.Submit(sum.ID, req)
		}()
	}
	switch how {
	case "queued":
		close(submitted)
		mustSubmit(t, m, sum.ID, req.Text, b, ModeQueue, SubmissionQueued)
		mustSubmit(t, m, sum.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		conv.EmitTurn(agentapi.TurnCompleted, "")
	case "direct":
		conv.EmitTurn(agentapi.TurnCompleted, "")
		send(ModeSend)
	case "steer":
		send(ModeSteer)
	case "queued, sent now":
		mustSubmit(t, m, sum.ID, req.Text, b, ModeQueue, SubmissionQueued)
		mustSubmit(t, m, sum.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		go func() {
			defer close(submitted)
			_ = m.SteerQueued(sum.ID, b)
		}()
	}
	select {
	case <-sending:
	case <-time.After(5 * time.Second):
		t.Fatal("the message was not sent")
	}
	stop := func() {
		_ = m.Shutdown(context.Background())
		<-submitted
		_ = m.flush() // what the cut send still had to save
	}
	if end == "crash" {
		noErr(t, m.flush())
		t.Cleanup(stop) // before the test's folders go
		return sum, b, crashCopy(t, st)
	}
	stop()
	return sum, b, st
}

func mustLookup(t *testing.T, m *Manager, id string) *webSession {
	t.Helper()
	s, err := m.lookup(id)
	noErr(t, err)
	return s
}

// quiet waits until what holds the Thread's s.op, a drain or a continuation,
// has ended.
func quiet(m *Manager, id string) {
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	s.op.Lock()
	s.op.Unlock() //nolint:staticcheck // SA2001: the empty section is the wait
}

// journal is the conversation's record with the first turn, and with B when
// the provider took it.
func journal(took bool) []agentapi.Item {
	items := []agentapi.Item{
		{ID: "u1", Kind: agentapi.ItemUser, Text: "first", Time: time.Now().Add(-time.Minute)},
		// The same words sent before are another message.
		{ID: "u2", Kind: agentapi.ItemUser, Text: "B", Time: time.Now().Add(-50 * time.Second)},
		{ID: "a1", Kind: agentapi.ItemAssistant, Text: "done", Time: time.Now().Add(-40 * time.Second)},
	}
	if took {
		items = append(items, agentapi.Item{ID: "u3", Kind: agentapi.ItemUser, Text: "B\n", Time: time.Now()})
	}
	return items
}

// A message with the provider as uam ends is in the provider's journal or
// not. In it, it counts as sent and is never sent again. Not in it, it waits
// in the paused queue, before what was queued behind it, and is sent once.
func TestAMessageCutOnItsWayIsSentOrBackInTheQueue(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"crash", "planned", "planned, not yet written"} {
		for _, how := range []string{"queued", "direct", "steer", "queued, sent now"} {
			for _, took := range []bool{true, false} {
				t.Run(fmt.Sprintf("%s/%s/took=%t", end, how, took), func(t *testing.T) {
					t.Parallel()
					sum, b, st := cutSend(t, how, end, false)
					p := agenttest.NewProvider("fake", allCaps)
					p.AddConversation(sum.ConversationID, journal(took))
					m := startManager(t, st, p)
					// A page that lost the answer sends the same request again.
					want, queue := SubmissionQueued, "B"
					if took {
						want, queue = SubmissionAccepted, ""
					}
					if strings.HasPrefix(how, "queued") {
						queue = strings.TrimPrefix(queue+",C", ",")
					}
					mustSubmit(t, m, sum.ID, "B", b, ModeSend, want)
					d := detail(t, m, sum.ID)
					if queueTexts(d) != queue || d.QueuePaused != (queue != "") || d.State != StateInterrupted {
						t.Fatalf("queue %q, paused %t, state %s; want %q", queueTexts(d), d.QueuePaused, d.State, queue)
					}
					if d.LastSubmission != nil && d.LastSubmission.Status != SubmissionAccepted {
						t.Fatalf("last submission = %+v", d.LastSubmission)
					}
					if waits := strings.Contains(d.StateDetail, "waits in the queue"); waits != (!took && (how == "queued" || how == "direct")) {
						t.Errorf("detail = %q", d.StateDetail)
					}
					if len(p.Opens()) != 0 {
						t.Fatal("the message was sent before the owner resumed the queue")
					}
					// The decision is saved: another restart changes nothing.
					noErr(t, m.Shutdown(context.Background()))
					p = agenttest.NewProvider("fake", allCaps)
					p.AddConversation(sum.ConversationID, journal(took))
					m = startManager(t, st, p)
					if d := detail(t, m, sum.ID); queueTexts(d) != queue {
						t.Fatalf("after one more restart: queue %q, want %q", queueTexts(d), queue)
					}
					if took {
						return
					}
					noErr(t, m.ResumeQueue(sum.ID))
					if last := waitLastSubmission(t, m, sum.ID, b); last.Status != SubmissionAccepted {
						t.Fatalf("resumed message = %+v", last)
					}
					if sends := p.Last().Sends(); len(sends) != 1 || sends[0] != "B" {
						t.Fatalf("sends = %q", sends)
					}
				})
			}
		}
	}
}

// recovered waits for the first prompt the next start sends, and for the
// recovery to end.
func recovered(t *testing.T, m *Manager, p *agenttest.Provider, id string) []string {
	t.Helper()
	waitUntil(t, "a prompt of the recovery", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
	quiet(m, id)
	return p.Last().Sends()
}

// Resume interrupted turns continues the turn of a message the provider
// took. One it surely did not take is sent itself, once, with its own request
// ID. What was queued behind it goes after the turn. A limit of working
// Threads with room changes nothing.
func TestResumeFollowsWhatTheJournalSaysOfTheLastMessage(t *testing.T) {
	t.Parallel()
	for i, end := range []string{"crash", "planned", "planned, not yet written", "crash", "planned", "planned, not yet written"} {
		for _, took := range []bool{true, false} {
			limit := i / 3
			t.Run(fmt.Sprintf("%s/took=%t/limit=%d", end, took, limit), func(t *testing.T) {
				t.Parallel()
				sum, b, st := cutSend(t, "queued", end, true)
				storeLimit(t, st, limit)
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, journal(took))
				m := startManager(t, st, p)
				sent := recovered(t, m, p, sum.ID)
				if took && (len(sent) != 1 || !strings.Contains(sent[0], "during your last turn")) || !took && (len(sent) != 1 || sent[0] != "B") {
					t.Fatalf("sends = %q", sent)
				}
				d := detail(t, m, sum.ID)
				if queueTexts(d) != "C" || d.QueuePaused {
					t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
				}
				if took {
					return
				}
				if d.LastSubmission == nil || d.LastSubmission.RequestID != b || d.LastSubmission.Status != SubmissionAccepted {
					t.Fatalf("last submission = %+v", d.LastSubmission)
				}
				if note := p.Last().Request().Hooks.Prompt(t.Context()); note != "" {
					t.Errorf("nothing else stopped, but the agent is told %q", note)
				}
				// It is the owner's turn, and a page's retry sends nothing.
				p.Last().EmitTurn(agentapi.TurnWorking, "")
				if tt := detail(t, m, sum.ID).TurnTimings; len(tt) == 0 || tt[len(tt)-1].UAMPrompt != "" {
					t.Errorf("turn timings = %+v", tt)
				}
				mustSubmit(t, m, sum.ID, "B", b, ModeSend, SubmissionAccepted)
				p.Last().EmitTurn(agentapi.TurnCompleted, "")
				waitUntil(t, "the message behind it", func() bool { return strings.Join(p.Last().Sends(), ",") == "B,C" })
				quiet(m, sum.ID)
				p.Last().EmitTurn(agentapi.TurnWorking, "")
				p.Last().EmitTurn(agentapi.TurnCompleted, "")
				noErr(t, m.Shutdown(context.Background()))
				p = agenttest.NewProvider("fake", allCaps)
				m = startManager(t, st, p)
				quiet(m, sum.ID)
				if got := detail(t, m, sum.ID); got.State != StateCompleted || queueTexts(got) != "" || len(p.Opens()) != 0 {
					t.Fatalf("after one more restart: %s, queue %q, %d opens", got.State, queueTexts(got), len(p.Opens()))
				}
			})
		}
	}
}

// A steer that never arrived goes with the continuation of the turn it was
// for: one message, and the agent is told what the restart cut.
func TestASteerThatNeverArrivedContinuesItsTurn(t *testing.T) {
	t.Parallel()
	sum, _, st := cutSend(t, "steer", "crash", true)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	m := startManager(t, st, p)
	if sent := recovered(t, m, p, sum.ID); len(sent) != 1 || sent[0] != "B" {
		t.Fatalf("sends = %q", sent)
	}
	note := func() string { return p.Last().Request().Hooks.Prompt(t.Context()) }
	if got := note(); !strings.Contains(got, "during your last turn") || !strings.Contains(got, "continue the unfinished work") {
		t.Fatalf("note = %q", got)
	}
	if got := note(); got != "" {
		t.Fatalf("told twice: %q", got)
	}
}

// What the owner sends while uam looks for the lost message goes after it,
// without a Resume.
func TestANewMessageFollowsTheOneSentByItself(t *testing.T) {
	t.Parallel()
	sum, _, st := cutSend(t, "direct", "crash", true)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	reading, release := make(chan struct{}), make(chan struct{})
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		close(reading)
		<-release
		return agentapi.History{Items: journal(false)}, nil
	})
	m := startManager(t, st, p)
	<-reading
	answered := make(chan struct{})
	go func() {
		defer close(answered)
		_, err := m.Submit(sum.ID, PromptRequest{Text: "D", RequestID: mustUUID(t), Mode: ModeQueue})
		if err != nil {
			t.Error(err)
		}
	}()
	close(release)
	<-answered
	recovered(t, m, p, sum.ID)
	p.Last().EmitTurn(agentapi.TurnWorking, "")
	p.Last().EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message after it", func() bool { return len(p.Last().Sends()) == 2 })
	if sent := p.Last().Sends(); sent[0] != "B" || sent[1] != "D" {
		t.Fatalf("sends = %q", sent)
	}
}

// Threads are continued one after the other. Until uam gets to a Thread whose
// message came back, a new message and a command still do not pass it.
func TestANewMessageWaitsForTheOneUAMIsAboutToSend(t *testing.T) {
	t.Parallel()
	sum, _, st := cutSend(t, "direct", "crash", false)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	m := startManager(t, st, p)
	waitUntil(t, "the message is back", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
	noErr(t, err)
	s := mustLookup(t, m, sum.ID)
	m.mu.Lock()
	r := interruptedTurn{s: s, state: StateWorking, seq: s.turn.seq, sent: &sentPrompt{QueuedPrompt: s.queue.prompts[0], back: true}, queueOpen: true}
	s.resume.interrupted = &r // its turn to be continued has not come
	m.mu.Unlock()
	if _, err := m.executeCommand(s, CommandRequest{Name: "review", RequestID: mustUUID(t)}); !errors.Is(err, errMessageWaits) {
		t.Errorf("command = %v", err)
	}
	mustSubmit(t, m, sum.ID, "D", mustUUID(t), ModeSend, SubmissionQueued)
	m.resumeTurn(r)
	p.Last().EmitTurn(agentapi.TurnWorking, "")
	p.Last().EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message after it", func() bool { return len(p.Last().Sends()) == 2 })
	if sent := p.Last().Sends(); sent[0] != "B" || sent[1] != "D" {
		t.Fatalf("sends = %q", sent)
	}
}

// A message uam sends by itself and cannot hand over is back in the queue,
// whole: the owner sends it once the reason is gone.
func TestAMessageUAMCannotSendByItselfIsKept(t *testing.T) {
	t.Parallel()
	for _, why := range []string{"no conversation", "refused", "stopped again"} {
		t.Run(why, func(t *testing.T) {
			t.Parallel()
			sum, b, st := cutSend(t, "queued", "crash", true)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, journal(false))
			sending := make(chan struct{})
			switch why {
			case "no conversation":
				p.SetOpenError(errors.New("no network yet"))
			case "refused":
				p.SetOpenHook(func(c *agenttest.Conversation) {
					c.SetSendHook(func(context.Context, string) error { return errors.New("not now") })
				})
			default:
				p.SetOpenHook(func(c *agenttest.Conversation) {
					c.SetSendHook(func(ctx context.Context, _ string) error {
						close(sending)
						<-ctx.Done()
						return fmt.Errorf("%w: %w", agentapi.ErrSubmissionUncertain, ctx.Err())
					})
				})
			}
			m := startManager(t, st, p)
			if why == "stopped again" {
				// The next start decides on it again, and sends it once.
				select {
				case <-sending:
				case <-time.After(5 * time.Second):
					t.Fatal("uam did not send the message")
				}
				noErr(t, m.Shutdown(context.Background()))
				p = agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, journal(false))
				m = startManager(t, st, p)
				if sent := recovered(t, m, p, sum.ID); len(sent) != 1 || sent[0] != "B" || queueTexts(detail(t, m, sum.ID)) != "C" {
					t.Fatalf("sends = %q, queue %q", sent, queueTexts(detail(t, m, sum.ID)))
				}
				return
			}
			waitUntil(t, "the try", func() bool { return len(p.Opens()) != 0 })
			quiet(m, sum.ID)
			d := detail(t, m, sum.ID)
			if queueTexts(d) != "B,C" || !d.QueuePaused || unchecked(t, d) || d.State == StateWorking {
				t.Fatalf("queue %q, paused %t, state %s", queueTexts(d), d.QueuePaused, d.State)
			}
			p.SetOpenError(nil)
			if c := p.Last(); c != nil {
				c.SetSendHook(nil)
			}
			noErr(t, m.ResumeQueue(sum.ID))
			if last := waitLastSubmission(t, m, sum.ID, b); last.Status != SubmissionAccepted {
				t.Fatalf("resumed message = %+v", last)
			}
		})
	}
}

// Between the look at the queue and the send the owner can clear it, put
// another message first or stop the Thread: uam sends nothing then.
func TestResendLooksAtTheQueueAgain(t *testing.T) {
	t.Parallel()
	for _, now := range []string{"another message", "stopped", "cleared"} {
		t.Run(now, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			s := mustLookup(t, m, sum.ID)
			p := &sentPrompt{QueuedPrompt: QueuedPrompt{RequestID: mustUUID(t), Text: "B"}, back: true}
			m.mu.Lock()
			m.settings.ResumeTurns = store.ResumeAlways
			s.setBase(StateInterrupted, interruptedDetail)
			s.queue.paused = true
			switch now {
			case "another message":
				s.queue.prompts = []QueuedPrompt{{RequestID: mustUUID(t), Text: "C"}}
			case "stopped":
				s.queue.prompts, s.stop.ownerSeq = []QueuedPrompt{p.QueuedPrompt}, 1
			}
			r, waiting := interruptedTurn{s: s, state: StateWorking, seq: s.turn.seq, sent: p}, len(s.queue.prompts)
			m.mu.Unlock()
			m.resend(r)
			if d := detail(t, m, sum.ID); len(conv.Sends()) != 0 || len(d.Queue) != waiting || d.State != StateInterrupted {
				t.Fatalf("sends %q, queue %q, state %s", conv.Sends(), queueTexts(d), d.State)
			}
		})
	}
}

// The owner can remove or stop the message before uam gets to it: then only
// a turn that was cut goes on.
func TestAMessageTheOwnerTookBackIsNotSentByItself(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		steer, stopped bool
		want           string
	}{"removed": {}, "removed, its turn was cut": {steer: true, want: "UAM restarted during your last turn."}, "stopped": {steer: true, stopped: true}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			s := mustLookup(t, m, sum.ID)
			p := &sentPrompt{QueuedPrompt: QueuedPrompt{RequestID: mustUUID(t), Text: "B"}, Steer: c.steer, back: true}
			m.mu.Lock()
			m.settings.ResumeTurns = store.ResumeAlways
			s.setBase(StateInterrupted, interruptedDetail)
			if c.stopped {
				s.queue.prompts, s.queue.paused, s.stop.ownerSeq = []QueuedPrompt{p.QueuedPrompt}, true, 1
			}
			r := interruptedTurn{s: s, state: StateWorking, seq: s.turn.seq, sent: p}
			m.mu.Unlock()
			m.resumeTurn(r)
			if got := strings.Join(conv.Sends(), "|"); !strings.HasPrefix(got, c.want) || c.want == "" && got != "" {
				t.Fatalf("sends = %q", got)
			}
		})
	}
}

// unchecked reports whether the first waiting message is marked as one uam
// could not check, as the page gets it.
func unchecked(t *testing.T, d SessionDetail) bool {
	t.Helper()
	if len(d.Queue) == 0 {
		return false
	}
	raw, err := json.Marshal(d.Queue[0])
	noErr(t, err)
	return strings.Contains(string(raw), `"unchecked":true`)
}

// A journal nobody can read says nothing of the message: it waits, marked,
// before all others, and only the owner's Resume sends it. Nothing the owner
// does in between loses it or goes first.
func TestAMessageUAMCannotCheckWaitsForTheOwner(t *testing.T) {
	t.Parallel()
	for _, next := range []string{"resume the queue", "send another", "send another later", "send a command", "restart"} {
		for _, opened := range []string{"the open reads it", "the open cannot read it"} {
			t.Run(next+"/"+opened, func(t *testing.T) {
				t.Parallel()
				sum, b, st := cutSend(t, "queued", "crash", true)
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, journal(false))
				read := make(chan struct{})
				p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
					<-read
					return agentapi.History{}, errors.New("the journal is busy")
				})
				if opened == "the open cannot read it" {
					p.SetHistoryError(errors.New("the journal is busy"))
				}
				m := startManager(t, st, p)
				queue := "B,C"
				marked := func() bool { return unchecked(t, detail(t, m, sum.ID)) }
				switch next {
				case "resume the queue":
					noErr(t, m.ResumeQueue(sum.ID))
					close(read)
				case "send another":
					time.AfterFunc(20*time.Millisecond, func() { close(read) })
				default:
					close(read)
					waitUntil(t, "the marked message", marked)
				}
				switch next {
				case "send another", "send another later":
					mustSubmit(t, m, sum.ID, "D", mustUUID(t), ModeSend, SubmissionQueued)
					queue = "B,C,D"
				case "send a command":
					req := CommandRequest{RequestID: mustUUID(t), Name: "review"}
					_, err := m.Command(sum.ID, req)
					_, copilot := m.executeCommand(mustLookup(t, m, sum.ID), req)
					if !errors.Is(err, errMessageWaits) || !errors.Is(copilot, errMessageWaits) {
						t.Errorf("a command before the message: %v, %v", err, copilot)
					}
				case "restart":
					noErr(t, m.Shutdown(context.Background()))
					m = startManager(t, st, p)
				}
				waitUntil(t, "the marked message", marked)
				quiet(m, sum.ID)
				d := detail(t, m, sum.ID)
				if last := p.Last(); queueTexts(d) != queue || last != nil && len(last.Sends()) != 0 {
					t.Fatalf("queue %q, want %q; sends %v", queueTexts(d), queue, last)
				}
				if !d.QueuePaused {
					t.Fatal("the queue went on without the owner")
				}
				if d.State != StateInterrupted || !strings.Contains(d.StateDetail, "could not check") {
					t.Errorf("state %s, detail %q", d.State, d.StateDetail)
				}
				mustSubmit(t, m, sum.ID, "B", b, ModeSend, SubmissionQueued) // a page's retry
				noErr(t, m.ResumeQueue(sum.ID))
				if last := waitLastSubmission(t, m, sum.ID, b); last.Status != SubmissionAccepted {
					t.Fatalf("resumed message = %+v", last)
				}
				if sends := p.Last().Sends(); len(sends) != 1 || sends[0] != "B" {
					t.Fatalf("sends = %q", sends)
				}
			})
		}
	}
}

// A conversation the provider has no record of took nothing. One uam knew a
// message of had a record: that it is gone proves nothing.
func TestAMessageForAConversationWithoutARecord(t *testing.T) {
	t.Parallel()
	for _, known := range []bool{false, true} {
		sum, _, st := cutSendOf(t, "direct", "crash", false, func(_ *Manager, _ SessionSummary, conv *agenttest.Conversation, _ *PromptRequest) {
			if known {
				conv.Emit(agentapi.Event{Kind: agentapi.EventItem, Item: &agentapi.Item{ID: "known", Kind: agentapi.ItemUser, Text: "first", Time: time.Now()}})
			}
		})
		m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
		waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
		if got := unchecked(t, detail(t, m, sum.ID)); got != known {
			t.Errorf("known=%t: marked = %t", known, got)
		}
	}
}

// The record decides by what follows the last message known before the send,
// else by the time; a record that cannot decide leaves it to the owner.
func TestWhatTheRecordSaysOfAMessageCutOnItsWay(t *testing.T) {
	t.Parallel()
	// at counts from the send.
	user := func(id, text string, at time.Duration, files ...string) agentapi.Item {
		it := agentapi.Item{ID: id, Kind: agentapi.ItemUser, Text: text, Time: time.Time{}.Add(at)}
		for _, name := range files {
			it.Attachments = append(it.Attachments, agentapi.Attachment{Name: name})
		}
		return it
	}
	const arrived, waits, marked = "arrived", "waits", "marked"
	known, upload, file := "known", "upload", "file"
	for _, tc := range []struct {
		name, with string
		h          agentapi.History
		want       string
	}{
		{"cut record without it", "", agentapi.History{Truncated: true, Items: []agentapi.Item{user("x", "other", -time.Hour)}}, marked},
		{"cut record with it", "", agentapi.History{Truncated: true, Items: []agentapi.Item{user("x", "B", time.Second)}}, arrived},
		{"clock an hour back during the send", known, agentapi.History{Items: []agentapi.Item{user("known", "first", 0), user("x", "B", -time.Hour)}}, arrived},
		{"same words before, clock back since", known, agentapi.History{Items: []agentapi.Item{user("x", "B", time.Minute), user("known", "first", time.Minute)}}, waits},
		{"known message rewound away", known, agentapi.History{Items: []agentapi.Item{user("x", "B", time.Second)}}, arrived},
		{"clock two seconds back or the same words before, nothing known", "", agentapi.History{Items: []agentapi.Item{user("x", "B", -2*time.Second)}}, marked},
		{"same words a minute before", "", agentapi.History{Items: []agentapi.Item{user("x", "B", -time.Minute)}}, waits},
		{"only an upload, recorded", upload, agentapi.History{Items: []agentapi.Item{user("x", "", time.Second, "notes.txt")}}, arrived},
		{"only an upload, another recorded", upload, agentapi.History{Items: []agentapi.Item{user("x", "", time.Second, "other.txt")}}, marked},
		{"only an upload, none recorded", upload, agentapi.History{Items: []agentapi.Item{user("x", "words", time.Second)}}, waits},
		{"only a project file, one without words recorded", file, agentapi.History{Items: []agentapi.Item{user("x", "", time.Second)}}, marked},
		{"only a project file, after the known message", known + file, agentapi.History{Items: []agentapi.Item{user("known", "first", 0), user("x", "", time.Second)}}, arrived},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			sum, b, st := cutSendOf(t, "direct", "crash", false, func(m *Manager, sum SessionSummary, conv *agenttest.Conversation, req *PromptRequest) {
				if strings.HasPrefix(tc.with, known) {
					conv.Emit(agentapi.Event{Kind: agentapi.EventItem, Item: &agentapi.Item{ID: "known", Kind: agentapi.ItemUser, Text: "first", Time: time.Now()}})
				}
				if strings.HasSuffix(tc.with, upload) {
					req.Text, req.Attachments = "", []string{mustUpload(t, m, sum.ID, "notes.txt", []byte("notes")).ID}
				}
				if strings.HasSuffix(tc.with, file) {
					noErr(t, os.WriteFile(filepath.Join(sum.Workdir, "a.go"), nil, 0600))
					req.Text, req.Files = "", []string{"a.go"}
				}
			})
			p := agenttest.NewProvider("fake", allCaps)
			rec, _ := loadRecord(t, st, "fake", sum.ID)
			var sent sentPrompt
			noErr(t, json.Unmarshal(rec.Web.SentPrompt, &sent))
			for i := range tc.h.Items {
				tc.h.Items[i].Time = sent.SentAt.Add(tc.h.Items[i].Time.Sub(time.Time{}))
			}
			p.SetHistory(sum.ConversationID, tc.h)
			m := startManager(t, st, p)
			waitUntil(t, "the check", func() bool {
				m.mu.Lock()
				defer m.mu.Unlock()
				return m.sessions[sum.ID].sends.unconfirmed == nil
			})
			d, got := detail(t, m, sum.ID), arrived
			if len(d.Queue) == 1 && d.Queue[0].RequestID == b && d.QueuePaused {
				if got = waits; unchecked(t, d) {
					got = marked
				}
			}
			if got != tc.want {
				t.Errorf("the message %s, want: %s (queue %+v)", got, tc.want, d.Queue)
			}
		})
	}
}

// A message that never arrived began no turn. Work that ran beside it still
// stopped: the Thread names both. With resume on, the message goes by itself, and
// the agent hears of the work with it. A limit of working Threads with room
// changes nothing.
func TestAMessageThatNeverArrivedCutNoTurnBesideRunningWork(t *testing.T) {
	t.Parallel()
	for i, end := range []string{"crash", "planned", "crash", "planned"} {
		for _, resume := range []bool{true, false} {
			limit := i / 2
			t.Run(fmt.Sprintf("%s/resume=%t/limit=%d", end, resume, limit), func(t *testing.T) {
				t.Parallel()
				sum, _, st := cutSendOf(t, "direct", end, resume, func(_ *Manager, _ SessionSummary, conv *agenttest.Conversation, _ *PromptRequest) {
					conv.EmitSubagent(agentapi.Subagent{ID: "w", Name: "writer", Background: true, Status: agentapi.SubagentRunning})
				})
				storeLimit(t, st, limit)
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, journal(false))
				m := startManager(t, st, p)
				if !resume {
					waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
					if d := detail(t, m, sum.ID); d.State != StateInterrupted || !strings.Contains(d.StateDetail, "waits in the queue") || !strings.Contains(d.StateDetail, "writer") {
						t.Fatalf("state %s, detail %q", d.State, d.StateDetail)
					}
					return
				}
				waitUntil(t, "continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
				if sent := p.Last().Sends(); len(sent) != 1 || sent[0] != "B" {
					t.Fatalf("sends = %q", sent)
				}
				note := p.Last().Request().Hooks.Prompt(t.Context())
				if !strings.Contains(note, "writer") || strings.Contains(note, "during your last turn") {
					t.Fatalf("note = %q", note)
				}
				if d := detail(t, m, sum.ID); queueTexts(d) != "" || d.QueuePaused {
					t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
				}
			})
		}
	}
}

// What the owner writes in a routine's Thread after its run is kept as in
// any other; the run's own first message is not run again.
func TestAFollowUpInARoutinesThreadIsBackInTheQueue(t *testing.T) {
	t.Parallel()
	sum, _, st := cutSendOf(t, "direct", "crash", false, func(m *Manager, sum SessionSummary, _ *agenttest.Conversation, _ *PromptRequest) {
		m.mu.Lock()
		m.sessions[sum.ID].origin.routineID = "routine"
		m.mu.Unlock()
	})
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	m := startManager(t, st, p)
	waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
	run := turnInput{text: "run", launch: true}
	if _, saved := m.sentPromptOf(mustLookup(t, m, sum.ID), run, nil, mustUUID(t), false); saved {
		t.Error("the run's first message is saved to be sent again")
	}
}

// Resuming the restored queue before the journal was read does not let a
// later message go first: the one that comes back leads, and waits.
func TestResumingTheQueueWaitsForTheMessageThatComesBack(t *testing.T) {
	t.Parallel()
	sum, _, st := cutSend(t, "queued", "crash", false)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	reading, release := make(chan struct{}), make(chan struct{})
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		close(reading)
		<-release
		return agentapi.History{Items: journal(false)}, nil
	})
	m := startManager(t, st, p)
	<-reading
	noErr(t, m.ResumeQueue(sum.ID))
	close(release)
	waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B,C" })
	quiet(m, sum.ID)
	if d := detail(t, m, sum.ID); queueTexts(d) != "B,C" || !d.QueuePaused || len(p.Opens()) != 0 {
		t.Fatalf("queue %q, paused %t, %d opens", queueTexts(d), d.QueuePaused, len(p.Opens()))
	}
}

// The attachments of a message cut on its way are kept: with the transcript
// that shows them once it arrived, else with the queued message.
func TestAMessageCutOnItsWayKeepsItsAttachments(t *testing.T) {
	t.Parallel()
	for _, took := range []bool{true, false} {
		m, prov, _ := newTestManager(t)
		sum, _ := createSession(t, m, prov)
		att := mustUpload(t, m, sum.ID, "notes.txt", []byte("notes"))
		m.mu.Lock()
		s := m.sessions[sum.ID]
		s.uploads[att.ID].CreatedAt = m.now().Add(-2 * uploadExpiry)
		s.sends.unconfirmed = &sentPrompt{SentAt: m.now().Add(-time.Second), QueuedPrompt: QueuedPrompt{RequestID: mustUUID(t), Text: "B", Attachments: []agentapi.Attachment{att}}}
		m.mu.Unlock()
		kept := func(when string) {
			t.Helper()
			m.sweepUploads()
			m.mu.Lock()
			defer m.mu.Unlock()
			if s.uploads[att.ID] == nil {
				t.Fatalf("took=%t: the attachment is gone %s", took, when)
			}
		}
		kept("before the journal was read")
		m.mu.Lock()
		m.confirmSentLocked(s, took, true)
		queued := len(s.queue.prompts)
		m.mu.Unlock()
		kept("after")
		if queued != b2i(!took) {
			t.Fatalf("took=%t: %d queued", took, queued)
		}
	}
}

// A Thread is not put away with a message that may come back.
func TestAThreadWithAMessageCutOnItsWayIsNotSettled(t *testing.T) {
	t.Parallel()
	s := &webSession{base: StateInterrupted}
	noErr(t, s.settleableLocked())
	s.sends.unconfirmed = &sentPrompt{}
	if s.settleableLocked() == nil {
		t.Fatal("the Thread can be settled before the check ended")
	}
}
