package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

type resettingConversation struct {
	agentapi.Conversation
	resets int
	err    error
}

func (c *resettingConversation) ResetSessionApprovals(context.Context) error {
	c.resets++
	return c.err
}

// Clear all asks the open conversation to drop its session grants and marks
// when, so the grants given before it no longer show.
func TestClearSessionGrants(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "safe")
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("a provider without the call = %v", err)
	}
	live := &resettingConversation{Conversation: conv}
	setSession(m, sum.ID, func(s *webSession) { s.conv = live })
	got, err := m.ClearSessionGrants(sum.ID)
	if err != nil || live.resets != 1 || got.GrantsClearedAt.IsZero() {
		t.Fatalf("clear = %+v, %v, resets %d", got.GrantsClearedAt, err, live.resets)
	}
	live.err = agentapi.ErrUnsupported
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("a refused clear = %v", err)
	}
	live.err = agentapi.ErrClosed
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("a conversation that closed meanwhile = %v", err)
	}
	live.err = errors.New("pipe broke")
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("a failed clear = %v", err)
	}
	live.err = nil
	setSession(m, sum.ID, func(s *webSession) { s.stage = StageSettled })
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("a settled thread = %v", err)
	}
	setSession(m, sum.ID, func(s *webSession) { s.stage = StageActive })
	setSession(m, sum.ID, func(s *webSession) { s.conv = nil })
	if _, err := m.ClearSessionGrants(sum.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("a closed conversation = %v", err)
	}
	if _, err := m.ClearSessionGrants("missing"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a missing thread = %v", err)
	}
}

func TestSessionGrantStaysUntilCleared(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "safe")
	for _, decision := range []string{"approve_session", "once"} {
		ix := onceRequest(decision, "")
		ix.Options[0].ID = "approve_session"
		conv.EmitInteraction(ix)
		_, err := m.Answer(sum.ID, ix.ID, agentapi.Answer{Decision: decision})
		noErr(t, err)
	}
	more := func(i int) {
		conv.EmitInteraction(agentapi.Interaction{ID: fmt.Sprintf("past-%d", i), Kind: agentapi.InteractionPermission, State: agentapi.InteractionExpired})
	}
	for i := range maxInteractions {
		more(i)
	}
	got := detail(t, m, sum.ID).Interactions
	if len(got) != maxInteractions || got[0].ID != "approve_session" || got[1].ID != "past-1" {
		t.Fatal("expected the session grant and the most recent requests")
	}
	setSession(m, sum.ID, func(s *webSession) { s.conv = &resettingConversation{Conversation: conv} })
	_, err := m.ClearSessionGrants(sum.ID)
	noErr(t, err)
	more(maxInteractions)
	if got := detail(t, m, sum.ID).Interactions; len(got) != maxInteractions || got[0].ID != "past-1" {
		t.Fatal("a cleared grant still takes a place")
	}
}

// Clear all is the owner's DELETE on the Thread's session grants.
func TestClearSessionGrantsRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createTask(t, ts.m, ts.prov, "safe")
	live := &resettingConversation{Conversation: conv}
	setSession(ts.m, sum.ID, func(s *webSession) { s.conv = live })
	ts.want(t, http.StatusOK, http.MethodDelete, "/api/sessions/"+sum.ID+"/session-grants", "", withCookie(ts))
	if live.resets != 1 {
		t.Fatalf("resets = %d", live.resets)
	}
	ts.want(t, http.StatusNotFound, http.MethodDelete, "/api/sessions/missing/session-grants", "", withCookie(ts))
}

// An answered question says when it stopped waiting.
func TestAnsweredQuestionSaysWhenItStoppedWaiting(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	q := question("q-main")
	q.State, q.Time = agentapi.InteractionPending, time.Now()
	conv.EmitInteraction(q)
	waitUntil(t, "question", func() bool { return len(detail(t, m, sum.ID).Interactions) == 1 })
	if !interactionOf(t, m, sum.ID, "q-main").DecidedAt.IsZero() {
		t.Fatal("a waiting question has a decided time")
	}
	if _, err := m.Answer(sum.ID, "q-main", agentapi.Answer{Answers: [][]string{{"blue"}}}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "answered", func() bool {
		ix := interactionOf(t, m, sum.ID, "q-main")
		return ix.State == agentapi.InteractionAnswered && !ix.DecidedAt.IsZero()
	})
}

// The owner's Deny that ended the turn without a reply names the request
// on the summary; a reply after it, or a later turn, clears it.
func TestDeniedNamesTheRequestThatEndedTheTurn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	// Text from before the request does not answer it.
	conv.EmitItem(agentapi.Item{ID: "before", Kind: agentapi.ItemAssistant, Text: "Checking the folder.", Time: time.Now().Add(-time.Minute)})
	p := permissionRequest("p1")
	p.Title, p.Detail = "Run shell command", "git status --short\nls -ld t2-perm\n\nWarning: reads files"
	conv.EmitInteraction(p)
	waitUntil(t, "permission", func() bool { return mustSummary(t, m, sum.ID).Ask != nil })
	if a := mustSummary(t, m, sum.ID).Ask; a.Detail != "git status --short\nls -ld t2-perm" {
		t.Fatalf("ask detail = %q", a.Detail)
	}
	raw, err := json.Marshal(mustSummary(t, m, sum.ID).Ask)
	if err != nil || !strings.Contains(string(raw), `"detail":"git status --short\nls -ld t2-perm"`) {
		t.Fatalf("ask JSON = %s, %v", raw, err)
	}
	if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "deny"}); err != nil {
		t.Fatal(err)
	}
	if ix := interactionOf(t, m, sum.ID, "p1"); ix.DecidedAt.IsZero() {
		t.Fatal("a denied request has no decision time")
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "denied", func() bool { return mustSummary(t, m, sum.ID).Denied == "git status --short" })

	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: "I could not run it.", Time: time.Now()})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "a later turn", func() bool {
		s := mustSummary(t, m, sum.ID)
		return s.State == StateCompleted && s.Denied == ""
	})

	// A reply in the same turn, after the denial, also clears it.
	conv.EmitTurn(agentapi.TurnWorking, "")
	p2 := permissionRequest("p2")
	p2.Title, p2.Detail = "Run shell command", "rm -rf build"
	conv.EmitInteraction(p2)
	waitUntil(t, "second permission", func() bool { return mustSummary(t, m, sum.ID).Ask != nil })
	if _, err := m.Answer(sum.ID, "p2", agentapi.Answer{Decision: "deny"}); err != nil {
		t.Fatal(err)
	}
	conv.EmitItem(agentapi.Item{ID: "r2", Kind: agentapi.ItemAssistant, Text: "Leaving the build folder alone.", Time: time.Now().Add(time.Second)})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "a reply after the denial", func() bool {
		s := mustSummary(t, m, sum.ID)
		return s.State == StateCompleted && s.Denied == ""
	})
}

// A Deny that ends the turn holds the queued messages until the owner resumes
// the queue, however the turn's end and the answer cross. The agent that went
// on after the Deny finished its turn, so the queue goes on too.
func TestADenyThatEndsTheTurnPausesTheQueue(t *testing.T) {
	t.Parallel()
	for name, pauses := range map[string]bool{"after the answer": true, "before the answer returns": true, "while a message joins the turn": true, "with a reply": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			mustSubmit(t, m, sum.ID, "first", mustUUID(t), ModeSend, SubmissionAccepted)
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitInteraction(permissionRequest("p1"))
			waitUntil(t, "permission", func() bool { return mustSummary(t, m, sum.ID).Ask != nil })
			later := mustUUID(t)
			mustSubmit(t, m, sum.ID, "later", later, ModeQueue, SubmissionQueued)
			deny := func() {
				if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "deny"}); err != nil {
					t.Error(err)
				}
			}
			ends := func() { conv.EmitTurn(agentapi.TurnCompleted, "") }
			switch name {
			case "before the answer returns":
				conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error {
					ix := permissionRequest("p1")
					ix.State = agentapi.InteractionRejected
					conv.EmitInteraction(ix)
					ends()
					return nil
				})
				deny()
			case "while a message joins the turn":
				conv.SetSteerHook(func(context.Context, string) error {
					deny()
					ends()
					return errors.New("no turn is running")
				})
				if err := m.SteerQueued(sum.ID, later); err == nil {
					t.Error("the message joined a turn that had ended")
				}
			case "with a reply":
				deny()
				conv.EmitItem(agentapi.Item{ID: "r", Kind: agentapi.ItemAssistant, Text: "I leave it.", Time: time.Now().Add(time.Second)})
				ends()
			default:
				deny()
				ends()
			}
			if pauses {
				waitUntil(t, "a paused queue", func() bool {
					d := detail(t, m, sum.ID)
					return d.State == StateCompleted && d.Denied != "" && d.QueuePaused && queueTexts(d) == "later"
				})
				noErr(t, m.ResumeQueue(sum.ID))
			}
			if last := waitLastSubmission(t, m, sum.ID, later); last.Status != SubmissionAccepted || !slices.Equal(conv.Sends(), []string{"first", "later"}) {
				t.Fatalf("the waiting message = %+v, sent %q", last, conv.Sends())
			}
		})
	}
}

// A request waiting when the owner switches to Allow all is recorded as
// allowed by that switch, not as an ordinary Allow all approval.
func TestSwitchToAllowAllRecordsTheWaitingRequest(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "safe")
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitInteraction(onceRequest("p1", ""))
	waitUntil(t, "waiting", func() bool { return interactionOf(t, m, sum.ID, "p1").State == agentapi.InteractionPending })
	if _, err := m.SetMode(sum.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "allowed by the switch", func() bool {
		ix := interactionOf(t, m, sum.ID, "p1")
		return ix.State == agentapi.InteractionAnswered && ix.Resolution == switchedResolution
	})
	// A request raised once Allow all is on is an ordinary approval.
	conv.EmitInteraction(onceRequest("p2", ""))
	waitAllowed(t, m, sum.ID, "p2")
}
