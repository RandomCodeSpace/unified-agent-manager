package web

import (
	"context"
	"errors"
	"fmt"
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
	m, prov, st := newTestManager(t)
	if resume {
		_, err := m.UpdateSettings(SettingsPatch{ResumeInterrupted: &resume})
		noErr(t, err)
	}
	sum, conv := busySession(t, m, prov)
	b, sending := mustUUID(t), make(chan struct{})
	hook := func(ctx context.Context, prompt string) error {
		if prompt != "B" {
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
		go func() {
			defer close(submitted)
			_, _ = m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: b, Mode: mode})
		}()
	}
	switch how {
	case "queued":
		close(submitted)
		mustSubmit(t, m, sum.ID, "B", b, ModeQueue, SubmissionQueued)
		mustSubmit(t, m, sum.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		conv.EmitTurn(agentapi.TurnCompleted, "")
	case "direct":
		conv.EmitTurn(agentapi.TurnCompleted, "")
		send(ModeSend)
	case "steer":
		send(ModeSteer)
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
		for _, how := range []string{"queued", "direct", "steer"} {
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
					if how == "queued" {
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
					if waits := strings.Contains(d.StateDetail, "waits in the queue"); waits != (!took && how != "steer") {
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

// Resume interrupted turns continues the turn of a message the provider
// took. One it did not take started no turn: it waits for the owner.
func TestResumeFollowsWhatTheJournalSaysOfTheLastMessage(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"crash", "planned"} {
		for _, took := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s/took=%t", end, took), func(t *testing.T) {
				t.Parallel()
				sum, _, st := cutSend(t, "queued", end, true)
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, journal(took))
				m := startManager(t, st, p)
				if took {
					waitUntil(t, "continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
					if sent := p.Last().Sends(); len(sent) != 1 || !strings.Contains(sent[0], "during your last turn") {
						t.Fatalf("sends = %q", sent)
					}
					if d := detail(t, m, sum.ID); queueTexts(d) != "C" || !d.QueuePaused {
						t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
					}
					return
				}
				waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B,C" })
				waitUntil(t, "the end of the recovery", func() bool {
					m.mu.Lock()
					defer m.mu.Unlock()
					return !m.sessions[sum.ID].resuming
				})
				if last := p.Last(); last != nil && len(last.Sends()) != 0 {
					t.Fatalf("sends = %q", last.Sends())
				}
			})
		}
	}
}

// Without a journal to read, nothing says whether the message went: it is
// neither sent again nor forgotten, and the next read decides. A
// conversation the provider has no record of took nothing.
func TestAMessageCutOnItsWayWaitsForAReadableJournal(t *testing.T) {
	t.Parallel()
	sum, b, st := cutSend(t, "queued", "crash", true)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		return agentapi.History{}, errors.New("the journal is busy")
	})
	m := startManager(t, st, p)
	mustSubmit(t, m, sum.ID, "B", b, ModeQueue, SubmissionUncertain)
	if d := detail(t, m, sum.ID); queueTexts(d) != "C" || len(p.Opens()) != 0 {
		t.Fatalf("queue %q, %d opens before the journal was read", queueTexts(d), len(p.Opens()))
	}
	// Still undecided after one more restart, and decided by the open.
	noErr(t, m.Shutdown(context.Background()))
	m = startManager(t, st, p)
	noErr(t, m.View(context.Background(), sum.ID))
	if d := detail(t, m, sum.ID); queueTexts(d) != "B,C" || !d.QueuePaused {
		t.Fatalf("queue %q, paused %t after the open", queueTexts(d), d.QueuePaused)
	}

	sum, _, st = cutSend(t, "direct", "crash", false)
	m = startManager(t, st, agenttest.NewProvider("fake", allCaps))
	waitUntil(t, "the message back in the queue", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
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
	m.mu.Lock()
	s := m.sessions[sum.ID]
	m.mu.Unlock()
	s.op.Lock()   // the drain has ended
	s.op.Unlock() //nolint:staticcheck // SA2001: the empty section is the wait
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
		s.unconfirmed = &sentPrompt{SentAt: m.now().Add(-time.Second), QueuedPrompt: QueuedPrompt{RequestID: mustUUID(t), Text: "B", Attachments: []agentapi.Attachment{att}}}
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
		m.confirmSentLocked(s, journal(took))
		queued := len(s.queue)
		m.mu.Unlock()
		kept("after")
		if queued != b2i(!took) {
			t.Fatalf("took=%t: %d queued", took, queued)
		}
	}
}

// A Thread the owner settled meanwhile gets nothing back in its queue.
func TestAMessageCutOnItsWayLeavesASettledThreadAlone(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	s := &webSession{stage: StageSettled, unconfirmed: &sentPrompt{QueuedPrompt: QueuedPrompt{Text: "B"}}}
	m.confirmSentLocked(s, nil)
	if s.unconfirmed != nil || len(s.queue) != 0 {
		t.Fatalf("unconfirmed %v, queue %v", s.unconfirmed, s.queue)
	}
}
