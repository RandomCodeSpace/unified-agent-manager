package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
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

// A question carries its agent's own text before it as Lead, the main
// agent's and a subagent's alike; nothing from before the owner's message.
func TestQuestionLeadIsTheAgentsTextBeforeIt(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	at := time.Now()
	conv.EmitItem(agentapi.Item{ID: "old", Kind: agentapi.ItemAssistant, Text: "From the last turn.", Time: at.Add(-3 * time.Second)})
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "clean up", Time: at.Add(-2 * time.Second)})
	conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "  The old job left low_stock.txt.  ", Time: at.Add(-time.Second)})
	conv.EmitItem(agentapi.Item{ID: "s1", Kind: agentapi.ItemAssistant, AgentID: "sub", Text: "West has the most rows.", Time: at.Add(-time.Second)})
	conv.EmitItem(agentapi.Item{ID: "t1", Kind: agentapi.ItemTool, Text: "", Time: at.Add(-500 * time.Millisecond)})
	main := question("q-main")
	main.State, main.Time = agentapi.InteractionPending, at
	sub := question("q-sub")
	sub.State, sub.Time, sub.AgentID = agentapi.InteractionPending, at, "sub"
	conv.EmitInteraction(main)
	conv.EmitInteraction(sub)
	waitUntil(t, "both questions", func() bool { return len(detail(t, m, sum.ID).Interactions) == 2 })
	if got := interactionOf(t, m, sum.ID, "q-main").Lead; got != "The old job left low_stock.txt." {
		t.Fatalf("main lead = %q", got)
	}
	if got := interactionOf(t, m, sum.ID, "q-sub").Lead; got != "West has the most rows." {
		t.Fatalf("subagent lead = %q", got)
	}
	// Answered, it keeps its lead and says when it stopped waiting.
	if _, err := m.Answer(sum.ID, "q-main", agentapi.Answer{Answers: [][]string{{"blue"}}}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "answered", func() bool {
		ix := interactionOf(t, m, sum.ID, "q-main")
		return ix.State == agentapi.InteractionAnswered && ix.Lead != "" && !ix.DecidedAt.IsZero()
	})
	// A question with nothing before it in the turn has no lead.
	conv.EmitItem(agentapi.Item{ID: "u2", Kind: agentapi.ItemUser, Text: "again", Time: at.Add(time.Second)})
	bare := question("q-bare")
	bare.State, bare.Time = agentapi.InteractionPending, at.Add(2*time.Second)
	conv.EmitInteraction(bare)
	waitUntil(t, "bare question", func() bool { return len(detail(t, m, sum.ID).Interactions) == 3 })
	if got := interactionOf(t, m, sum.ID, "q-bare").Lead; got != "" {
		t.Fatalf("lead from another turn = %q", got)
	}
}

// A question the agent repeats after a restart keeps the text that led to
// the one the restart cut off: UAM's own note is no boundary.
func TestRepeatedQuestionKeepsTheLeadAcrossTheRestartNote(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	at := time.Now()
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "clean up", Time: at.Add(-4 * time.Second)})
	conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "The old job left low_stock.txt.", Time: at.Add(-3 * time.Second)})
	conv.EmitItem(agentapi.Item{ID: "note", Kind: agentapi.ItemUser, Text: "UAM restarted while you were waiting for my answer.", Time: at.Add(-time.Second)})
	setSession(m, sum.ID, func(s *webSession) {
		s.turnTimings = append(s.turnTimings, TurnTiming{ID: "again", UserItemID: "note", UAMPrompt: "resume_answer"})
	})
	again := question("q-again")
	again.State, again.Time = agentapi.InteractionPending, at
	conv.EmitInteraction(again)
	waitUntil(t, "repeated question", func() bool { return len(detail(t, m, sum.ID).Interactions) == 1 })
	if got := interactionOf(t, m, sum.ID, "q-again").Lead; got != "The old job left low_stock.txt." {
		t.Fatalf("lead = %q", got)
	}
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
