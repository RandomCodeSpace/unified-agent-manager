package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// queueState is what waits in the queue of id, whether it is paused, and whether
// nothing of it is on its way.
func queueState(m *Manager, id string) (texts string, paused, quiet bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	var all []string
	for _, q := range s.queue.prompts {
		all = append(all, q.Text)
	}
	return strings.Join(all, ","), s.queue.paused, s.queue.sending == nil
}

// A continuation that UAM sends by itself is not sent once its reason is gone:
// the wait of a failed turn ended, or the Thread went on after a restart.
func TestAContinuationWithoutItsReasonIsNotSent(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	id := mustUUID(t)
	for name, in := range map[string]turnInput{
		"retry":  {text: "go on", retry: &FailureRetry{}},
		"resume": {text: "go on", resume: &interruptedTurn{s: s, state: StateWorking}},
		"resend": {text: "go on", resend: &interruptedTurn{s: s, state: StateWorking}},
	} {
		s.op.Lock()
		sub, err := m.send(s, in, id)
		s.op.Unlock()
		if !errors.Is(err, errStoppedFirst) || sub != (Submission{}) {
			t.Errorf("%s = %+v, %v", name, sub, err)
		}
	}
	if got := detail(t, m, sum.ID); len(conv.Sends()) != 0 || got.State != StateIdle || got.LastSubmission != nil {
		t.Errorf("sent %q, state %q, outcome %+v", conv.Sends(), got.State, got.LastSubmission)
	}
}

// A message that is about to make a settled Thread active does not go when the
// stop of UAM settled the Thread again while the message was saved.
func TestAReopeningMessageDoesNotFollowTheStop(t *testing.T) {
	t.Parallel()
	ts, _, was := settledThread(t)
	id := mustUUID(t)
	ts.m.persistMu.Lock() // the message waits here, after its last state change
	answer := make(chan error, 1)
	go func() {
		_, err := ts.m.Submit(was.ID, PromptRequest{Text: "go on", RequestID: id, Reopen: true})
		answer <- err
	}()
	waitUntil(t, "the message to be saved", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		s := ts.m.sessions[was.ID]
		return s.settle.reopening != nil && s.settle.reopening.reserved == id
	})
	setSession(ts.m, was.ID, func(s *webSession) { ts.m.settleAgainLocked(s) })
	ts.m.persistMu.Unlock()
	if err := <-answer; !errors.Is(err, errShuttingDown) {
		t.Errorf("message = %v, want %v", err, errShuttingDown)
	}
	for _, conv := range ts.prov.Conversations() {
		if got := conv.Sends(); len(got) != 0 && got[0] != "first" {
			t.Errorf("sent %q", got)
		}
	}
	if _, known := findSubmission(ts.m, was.ID, id); known {
		t.Error("the message that was not sent has an outcome")
	}
}

func findSubmission(m *Manager, id, reqID string) (Submission, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].findRequest(reqID)
}

// A message of another Thread that the provider refuses ends as failed, and the
// next turn is not the answer to it.
func TestARefusedMessageOfAThreadLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	m, _, _, a, ca, b, cb := twoThreads(t)
	cb.SetSendHook(func(context.Context, string) error { return errors.New("quota exceeded") })
	sendTo(t, ca, "c1", b.ID, "one")
	waitUntil(t, "the message to fail", func() bool { return onlyMessage(t, m).Status == peerFailed })
	if p := onlyMessage(t, m); p.Detail != "quota exceeded" || len(cb.Sends()) != 1 {
		t.Fatalf("message = %+v, sent %q", p, cb.Sends())
	}
	setSession(m, b.ID, func(s *webSession) {
		if s.nextTurn.peer != nil || s.nextTurn.origin != turnOther || s.peers.led {
			t.Errorf("the next turn is %+v, led by a message %t", s.nextTurn, s.peers.led)
		}
	})
	cb.SetSendHook(nil)
	mustSubmit(t, m, b.ID, "mine", mustUUID(t), ModeSend, SubmissionAccepted)
	runTurn(cb, "b1", "answer")
	waitUntil(t, "the owner's turn", func() bool { return mustSummary(t, m, b.ID).State == StateCompleted })
	d := detail(t, m, b.ID)
	if last := d.TurnTimings[len(d.TurnTimings)-1]; last.Peer != nil || last.Origin != "owner" {
		t.Errorf("the turn is %+v", last)
	}
	waitSends(t, ca, 1) // the note that it failed
	if note := promptNotes(m, a.ID); !strings.Contains(note, "quota exceeded") {
		t.Errorf("note = %q", note)
	}
}

// The owner's message that starts with Autopilot stays in the queue when
// Autopilot cannot be turned on: it is not lost, and does not go without it.
func TestAMessageWaitsWhenItsAutopilotCannotStart(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
	noErr(t, err)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"autopilot": true}}); err != nil {
		t.Fatal(err)
	}
	prov.fail = errors.New("the command catalogue is unavailable")
	id := mustUUID(t)
	setSession(m, sum.ID, func(s *webSession) {
		s.queue.prompts = []QueuedPrompt{{RequestID: id, Text: "mine", QueuedAt: m.now(), Settings: PromptSettings{Model: s.model, ContextSize: "default"}, autopilot: true}}
	})
	drainNow(m, sum.ID)
	if texts, paused, quiet := queueState(m, sum.ID); texts != "mine" || !paused || !quiet {
		t.Errorf("queue = %q, paused %t, quiet %t", texts, paused, quiet)
	}
	conv := taskConv(t, prov.Provider, sum.ID)
	if sub, _ := findSubmission(m, sum.ID, id); sub.Status != SubmissionQueued || len(conv.Sends()) != 0 {
		t.Errorf("submission = %+v, sent %q", sub, conv.Sends())
	}
	prov.fail = nil
	noErr(t, m.ResumeQueue(sum.ID))
	waitSends(t, conv, 1)
	drainNow(m, sum.ID)
	if got := conv.Sends(); len(got) != 1 || got[0] != "mine" {
		t.Errorf("sent %q", got)
	}
}

// A continuation that is no longer due leaves the queue, and what waited behind
// it goes.
func TestAQueuedContinuationThatIsNotDueIsDropped(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	setSession(m, sum.ID, func(s *webSession) {
		settings := PromptSettings{Model: s.model, Effort: s.effort, ContextSize: "default"}
		s.queue.prompts = []QueuedPrompt{
			{RequestID: resumeRequestPrefix + "1", Text: "continue", QueuedAt: m.now(), Waits: true, resume: &interruptedTurn{s: s, state: StateWorking}, Settings: settings},
			{RequestID: mustUUID(t), Text: "mine", QueuedAt: m.now(), Settings: settings},
		}
	})
	drainNow(m, sum.ID)
	if got := waitSends(t, conv, 1); len(got) != 1 || got[0] != "mine" {
		t.Errorf("sent %q", got)
	}
}

// A message of another Thread that ended while the provider refused it as busy
// is not put back: nobody waits for its answer.
func TestAnEndedMessageIsNotPutBack(t *testing.T) {
	t.Parallel()
	m, _, _, _, ca, b, cb := twoThreads(t)
	cb.SetSendHook(func(context.Context, string) error {
		setSession(m, b.ID, func(s *webSession) { m.peerEndLocked(s.queue.sending.From, peerCancelled, "the sender took it back") })
		return agentapi.ErrBusy
	})
	sendTo(t, ca, "c1", b.ID, "one")
	waitSends(t, cb, 1)
	drainNow(m, b.ID)
	if texts, _, quiet := queueState(m, b.ID); texts != "" || !quiet || len(cb.Sends()) != 1 {
		t.Errorf("queue = %q, quiet %t, sent %d times", texts, quiet, len(cb.Sends()))
	}
	if p := onlyMessage(t, m); p.Status != peerCancelled {
		t.Errorf("message = %+v", p)
	}
}

// What becomes of a message of another Thread that UAM adds to the running turn:
// it is in the queue again only when the agent surely has it not.
func TestAMessageAddedToTheTurnArrivesOnce(t *testing.T) {
	t.Parallel()
	uncertain := fmt.Errorf("%w: timed out", agentapi.ErrSubmissionUncertain)
	for name, tc := range map[string]struct {
		during agentapi.TurnState // the turn ends so while the message is on its way
		err    error
		status string
		queued bool
		paused bool
	}{
		"not known":                       {err: uncertain, status: peerWorking},
		"not known, and the turn ended":   {during: agentapi.TurnFailed, err: uncertain, status: peerStopped},
		"taken as the turn ended":         {during: agentapi.TurnFailed, status: peerStopped},
		"refused":                         {err: errors.New("no"), status: peerQueued, queued: true},
		"refused, and the turn failed":    {during: agentapi.TurnFailed, err: errors.New("no"), status: peerQueued, queued: true, paused: true},
		"refused, and the turn completed": {during: agentapi.TurnCompleted, err: errors.New("no"), status: peerQueued},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, _, _, ca, b, cb := twoThreads(t)
			cb.SetSteerHook(func(context.Context, string) error {
				if tc.during != "" {
					cb.EmitTurn(tc.during, "")
				}
				return tc.err
			})
			cb.EmitTurn(agentapi.TurnWorking, "")
			sendTo(t, ca, "c1", b.ID, "one")
			waitUntil(t, "the steer to end", func() bool {
				_, _, quiet := queueState(m, b.ID)
				return len(cb.Steers()) == 1 && quiet
			})
			if tc.during == agentapi.TurnCompleted {
				waitSends(t, cb, 1) // the message starts the next turn by itself
				drainNow(m, b.ID)
				if len(cb.Sends()) != 1 {
					t.Errorf("sent %q", cb.Sends())
				}
				return
			}
			texts, paused, _ := queueState(m, b.ID)
			if (texts != "") != tc.queued || paused != tc.paused || len(cb.Steers()) != 1 || len(cb.Sends()) != 0 {
				t.Errorf("queue = %q, paused %t, added %q, sent %q", texts, paused, cb.Steers(), cb.Sends())
			}
			if p := onlyMessage(t, m); p.Status != tc.status {
				t.Errorf("message = %+v, want %s", p, tc.status)
			}
		})
	}
}

// Why a message of another Thread is not added to the running turn: it stays in
// the queue as it is.
func TestAMessageIsNotAddedToTheTurn(t *testing.T) {
	t.Parallel()
	for want, change := range map[string]func(m *Manager, s *webSession){
		"web service is shutting":  func(m *Manager, _ *webSession) { m.closed = true },
		"not found":                func(_ *Manager, s *webSession) { s.removed = true },
		"settled":                  func(_ *Manager, s *webSession) { s.stage = StageSettled },
		"queued prompt not found":  func(_ *Manager, s *webSession) { s.queue.prompts[0].From = nil },
		"no turn is running":       func(_ *Manager, s *webSession) { s.base = StateIdle },
		"reached its budget":       func(_ *Manager, s *webSession) { s.budget.limit.Reached = true },
		"before uam restarted":     func(_ *Manager, s *webSession) { s.queue.prompts[0].body = "" },
		"has more permissions":     func(_ *Manager, s *webSession) { s.mode = store.ModeYolo },
		"messages between threads": func(m *Manager, _ *webSession) { m.settings.ThreadMessages = false },
	} {
		m, _, _, _, ca, b, cb := twoThreads(t)
		queuedMessage(t, m, ca, b)
		cb.EmitTurn(agentapi.TurnWorking, "")
		s, err := m.lookup(b.ID)
		noErr(t, err)
		reqID := ""
		setSession(m, b.ID, func(s *webSession) {
			reqID = s.queue.prompts[0].RequestID
			was, closed, on := s.queue.prompts[0], m.closed, m.settings.ThreadMessages
			t.Cleanup(func() {
				setSession(m, b.ID, func(s *webSession) {
					m.closed, m.settings.ThreadMessages, s.removed, s.stage = closed, on, false, StageActive
					if len(s.queue.prompts) > 0 {
						s.queue.prompts[0] = was
					}
				})
			})
			change(m, s)
		})
		s.op.Lock()
		err = m.steerQueued(s, reqID, false)
		s.op.Unlock()
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
		if texts, _, _ := queueState(m, b.ID); texts == "" || len(cb.Steers()) != 0 {
			t.Errorf("%s: queue = %q, steers %q", want, texts, cb.Steers())
		}
	}
}

// The provider can say which item a steered message became after its
// conversation ended: the Thread's next conversation does not take it. The
// oldest of too many leaves the list.
func TestSteeredMessagesOfAThreadAreBounded(t *testing.T) {
	t.Parallel()
	m, _, _, _, ca, b, cb := twoThreads(t)
	steeredMessage(t, m, ca, cb, b)
	taken := cb.SteerPrompts()[0].SteerAccepted
	setSession(m, b.ID, func(s *webSession) {
		s.peers.steeredItems = make([]store.SteeredPeer, maxItems)
		s.peers.steeredItems[0].ID = "oldest"
	})
	taken("item")
	setSession(m, b.ID, func(s *webSession) {
		if n := len(s.peers.steeredItems); n != maxItems || s.peers.steeredItems[0].ID != "" || s.peers.steeredItems[n-1].ID != "item" {
			t.Errorf("%d items, first %q, last %q", n, s.peers.steeredItems[0].ID, s.peers.steeredItems[n-1].ID)
		}
	})
	if _, err := m.Close(b.ID); err != nil {
		t.Fatal(err)
	}
	taken("late")
	setSession(m, b.ID, func(s *webSession) {
		if last := s.peers.steeredItems[len(s.peers.steeredItems)-1].ID; last != "item" {
			t.Errorf("last item = %q", last)
		}
	})
}

// anonymousProvider makes conversations whose ID UAM cannot keep.
type anonymousProvider struct {
	*agenttest.Provider
	names bool
}

type anonymousConversation struct{ agentapi.Conversation }

func (anonymousConversation) ID() string { return "no/id at all" }

func (p *anonymousProvider) Open(ctx context.Context, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	conv, err := p.Provider.Open(ctx, req)
	if err != nil || p.names || req.ConversationID != "" {
		return conv, err
	}
	return anonymousConversation{conv}, nil
}

// An unused Thread whose conversation the provider has lost gets a new one, but
// none that a later start could not find: nothing is sent there.
func TestANewConversationNeedsAUsableID(t *testing.T) {
	t.Parallel()
	prov := &anonymousProvider{Provider: agenttest.NewProvider("fake", allCaps), names: true}
	m := startManager(t, openTestStore(t), prov)
	sum, _ := createSession(t, m, prov.Provider)
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	prov.names = false
	prov.ForgetConversation(sum.ConversationID)
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "hello", RequestID: mustUUID(t)})
	if err != nil || sub.Status != SubmissionRejected || !strings.Contains(sub.Error, "unusable conversation id") {
		t.Fatalf("message = %+v, %v", sub, err)
	}
	last := prov.Last()
	if d := detail(t, m, sum.ID); d.ConversationID != sum.ConversationID || d.Open || last.Closes() != 1 || len(last.Sends()) != 0 {
		t.Fatalf("conversation %q, open %t, closed %d times, sent %q", d.ConversationID, d.Open, last.Closes(), last.Sends())
	}
}

// A worktree without ports, as one that was put away and is back, gets its ports
// before the agent reads which ones it has.
func TestAnOpenGivesTheWorktreeItsPorts(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	if _, err := ts.m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.folder.place.PortBase = 0 })
	submitText(t, ts.m, sum.ID, "hello", SubmissionAccepted)
	port := placeOf(ts.m, sum.ID).PortBase
	if said := ts.prov.Last().Request().Instructions; port == 0 || !strings.Contains(said, fmt.Sprint(port)) {
		t.Fatalf("port %d, instructions %q", port, said)
	}
}

// A page that opens a deleted Thread starts no agent, and does not wait.
func TestADeletedThreadIsNotOpened(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	opening := make(chan struct{})
	setSession(m, sum.ID, func(s *webSession) { s.removed, s.opening = true, opening })
	s.op.Lock()
	err = m.openLocked(s, true)
	s.op.Unlock()
	if statusOf(err) != http.StatusNotFound || len(prov.Opens()) != 1 {
		t.Errorf("open = %v, %d opens", err, len(prov.Opens()))
	}
	<-opening
}

// A first message of only an image that the provider refuses leaves nothing that
// a later turn would take for its title, and a deleted Thread takes no message.
func TestARefusedFirstMessageWaitsForNoTitle(t *testing.T) {
	t.Parallel()
	m, prov, project := mediaTitleManager(t, mediaModels)
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "blind"}}); err != nil {
		t.Fatal(err)
	}
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "vision"})
	noErr(t, err)
	conv, img := prov.Last(), mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	conv.SetSendHook(func(context.Context, string) error {
		setSession(m, sum.ID, func(s *webSession) {
			if s.titles.wait == nil {
				t.Error("the message waits for no reply to take its title from")
			}
		})
		return errors.New("quota exceeded")
	})
	if sub, err := m.Submit(sum.ID, PromptRequest{Attachments: []string{img.ID}, RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionRejected {
		t.Fatalf("message = %+v, %v", sub, err)
	}
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	setSession(m, sum.ID, func(s *webSession) {
		if s.titles.wait != nil || s.title != "" {
			t.Errorf("waits for a title %t, has %q", s.titles.wait != nil, s.title)
		}
		s.removed = true
	})
	if _, err := m.submit(s, turnInput{text: "hello"}, mustUUID(t), ModeSend); statusOf(err) != http.StatusNotFound || len(conv.Sends()) != 1 {
		t.Errorf("message to a deleted thread = %v, sent %q", err, conv.Sends())
	}
}
