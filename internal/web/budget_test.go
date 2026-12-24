package web

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func budgetSession(t *testing.T, m *Manager, id string) *webSession {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id]
}

// budgetThread is a Thread in dir whose first prompt ("work") runs, with
// 5 AI credits reported before its budget was set to 2.
func budgetThread(t *testing.T, m *Manager, prov *agenttest.Provider, dir string) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "task"})
	noErr(t, err)
	conv := prov.Last()
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	reportUnits(conv, 5)
	if got, err := m.SetBudget(sum.ID, 2, 0); err != nil || got.Budget == nil || got.Budget.Credits != 2 || got.Budget.Spent != 0 || got.Budget.Reached {
		t.Fatalf("SetBudget = %+v, %v", got.Budget, err)
	}
	return sum, conv
}

func reportUnits(conv *agenttest.Conversation, units float64) {
	conv.Emit(agentapi.Event{Kind: agentapi.EventUsage, Usage: &agentapi.Usage{AIUnits: units}})
}

// wrapModelCall reports one model call's tokens, as the provider does after each.
func wrapModelCall(conv *agenttest.Conversation) {
	conv.Emit(agentapi.Event{Kind: agentapi.EventTokens, Tokens: &agentapi.TokenUsage{Model: "m", Input: 10, Output: 5}})
}

func emitItem(conv *agenttest.Conversation, it agentapi.Item) {
	conv.Emit(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
}

func reply(conv *agenttest.Conversation, id, text string) {
	emitItem(conv, agentapi.Item{ID: id, Kind: agentapi.ItemAssistant, Text: text, Time: usageT0})
}

// wrapping waits for the Thread to wrap up, not stop.
func wrapping(t *testing.T, m *Manager, conv *agenttest.Conversation, id string) {
	t.Helper()
	d := detail(t, m, id)
	if d.Budget == nil || !d.Budget.Reached || !d.Budget.WrappingUp || d.State != StateWorking || conv.Cancels() != 0 {
		t.Fatalf("at the limit = budget %+v state %s cancels %d", d.Budget, d.State, conv.Cancels())
	}
}

func handoffOf(t *testing.T, m *Manager, id string) store.WebHandoff {
	t.Helper()
	waitUntil(t, "the handoff", func() bool { return detail(t, m, id).Handoff != nil })
	d := detail(t, m, id)
	if d.Budget == nil || d.Budget.WrappingUp || !d.Budget.Reached {
		t.Fatalf("budget after the handoff = %+v", d.Budget)
	}
	return *d.Handoff
}

func TestBudgetLimitMidToolWrapsUpWithTheHandoffReply(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, gitRepoFixture(t))
	s := budgetSession(t, m, sum.ID)
	use := agentapi.ToolUse{Tool: "bash"}
	if v := m.preToolUse(t.Context(), s, use); v.Deny != "" || v.Context != "" {
		t.Fatalf("tool under budget = %+v", v)
	}
	reportUnits(conv, 6.7) // 1.7 of 2: past the warning share
	// A subagent's note does not reach the main agent, which gets its own.
	if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", AgentID: "sub-1"}); v.Deny != "" || !strings.Contains(v.Context, "uam budget") {
		t.Fatalf("subagent's tool near budget = %+v", v)
	}
	if tt := detail(t, m, sum.ID).TurnTimings; len(tt) != 0 && tt[len(tt)-1].BudgetWrapAt != 0 {
		t.Fatalf("turn timings after a subagent's note = %+v", tt)
	}
	if v := m.preToolUse(t.Context(), s, use); v.Deny != "" || !strings.Contains(v.Context, "uam budget") {
		t.Fatalf("tool near budget = %+v", v)
	}
	if v := m.preToolUse(t.Context(), s, use); v.Context != "" {
		t.Fatalf("warning repeated: %+v", v)
	}
	// The turn that got the note keeps the share used then, for its sign-off.
	if tt := detail(t, m, sum.ID).TurnTimings; len(tt) == 0 || tt[len(tt)-1].BudgetWrapAt != 85 {
		t.Fatalf("turn timings after the note = %+v", tt)
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventTodos, Todos: &agentapi.TodoList{Known: true, Todos: []agentapi.Todo{
		{ID: "1", Title: "Write the parser", Status: agentapi.TodoDone}, {ID: "2", Title: "Add the tests", Status: agentapi.TodoInProgress}, {ID: "3", Title: "Update the docs", Status: agentapi.TodoPending},
	}}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventActivity, Activity: &agentapi.Activity{Intent: "Running the tests"}})
	one := 1
	emitItem(conv, agentapi.Item{ID: "fail", Kind: agentapi.ItemTool, Time: usageT0, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolFailed, Input: `{"command":"go test ./..."}`, ExitCode: &one}})
	reply(conv, "r1", "Running the tests now.")
	emitItem(conv, agentapi.Item{ID: "run", Kind: agentapi.ItemTool, Time: usageT0, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"make check"}`}})
	reportUnits(conv, 7.1) // the call that asked for the tool passes the limit
	wrapping(t, m, conv, sum.ID)

	// The running tool finishes; the next is denied with the instruction.
	emitItem(conv, agentapi.Item{ID: "run", Kind: agentapi.ItemTool, Time: usageT0, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"make check"}`}})
	if v := m.preToolUse(t.Context(), s, use); !strings.Contains(v.Deny, "Reply now with a handoff") || !strings.Contains(v.Deny, "## How to resume") {
		t.Fatalf("tool while wrapping up = %+v", v)
	}
	if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "task"}); v.Deny != wrapDeny {
		t.Fatalf("subagent start while wrapping up = %+v", v)
	}
	denied(conv, "d1", "")
	_, err := m.Submit(sum.ID, PromptRequest{Text: "more", RequestID: mustUUID(t), Mode: ModeSend})
	var coded *Error
	if !errors.As(err, &coded) || coded.Status != http.StatusConflict || coded.Code != "budget_reached" {
		t.Fatalf("send while wrapping up = %v", err)
	}
	wrapModelCall(conv)
	reply(conv, "r2", "## Done\nThe parser.\n## In progress\nTests.\n## Next steps\nDocs.\n## How to resume\nmake check")
	conv.EmitTurn(agentapi.TurnCompleted, "")

	h := handoffOf(t, m, sum.ID)
	if h.ReplyID != "r2" || h.NoReply != "" {
		t.Fatalf("handoff = %+v", h)
	}
	for _, want := range []string{"## Facts", "**AI credits:** 2.1 spent; budget 2.0", "**Last intent:** Running the tests", "1 done, 1 in progress, 1 to do", "[ ] Add the tests (in progress)", "[ ] Update the docs",
		"`bash`: `go test ./...` (exit 1)", "none of its edits differ from `HEAD`", "**Other changes in the folder:** 2 files differ from `HEAD`"} {
		if !strings.Contains(h.Facts, want) {
			t.Errorf("facts lack %q:\n%s", want, h.Facts)
		}
	}
	if strings.Contains(h.Facts, "make check") || strings.Contains(h.Facts, "Write the parser") {
		t.Errorf("facts name a call that did not fail or a done todo:\n%s", h.Facts)
	}
	if sends := conv.Sends(); len(sends) != 1 || conv.Cancels() != 0 {
		t.Fatalf("sends %q, cancels %d: the handoff needed no prompt and no stop", sends, conv.Cancels())
	}
	if d := detail(t, m, sum.ID); d.State != StateCompleted {
		t.Fatalf("state after the handoff = %s", d.State)
	}
	if v := m.preToolUse(t.Context(), s, use); v.Deny == "" {
		t.Fatalf("tool after the handoff = %+v", v)
	}
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, m.store, "fake", sum.ID); rec.Web == nil || rec.Web.Handoff == nil || rec.Web.Handoff.ReplyID != "r2" || rec.Web.Budget == nil || !rec.Web.Budget.Reached || rec.Web.Budget.WrapUp || rec.Web.Budget.From != 5 {
		t.Fatalf("stored = %+v", rec.Web)
	}

	// Raising the budget keeps the handoff until the Thread works again.
	if got, err := m.SetBudget(sum.ID, 3, 0); err != nil || got.Budget.Reached || got.Handoff == nil {
		t.Fatalf("raised budget = %+v %+v, %v", got.Budget, got.Handoff, err)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "more", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatalf("send after raising = %v", err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if d := detail(t, m, sum.ID); d.Handoff != nil {
		t.Fatalf("handoff after the next turn started = %+v", d.Handoff)
	}
	if got, err := m.SetBudget(sum.ID, 0, 0); err != nil || got.Budget != nil {
		t.Fatalf("removed budget = %+v, %v", got.Budget, err)
	}
	if _, err := m.SetBudget(sum.ID, -1, 0); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("negative budget = %v", err)
	}
}

func TestBudgetLimitMidReplySendsOneWrapUpPrompt(t *testing.T) {
	t.Parallel()
	for _, handoff := range []bool{true, false} {
		m, prov := startUsageManager(t, nil, nil)
		sum, conv := budgetThread(t, m, prov, t.TempDir())
		reply(conv, "r1", "Here is the result.")
		reportUnits(conv, 7.5)
		wrapping(t, m, conv, sum.ID)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the wrap-up prompt", func() bool { return len(conv.Sends()) == 2 })
		if got := conv.Sends()[1]; got != wrapPrompt {
			t.Fatalf("wrap-up prompt = %q", got)
		}
		conv.EmitTurn(agentapi.TurnWorking, "")
		// The wrap-up turn is uam's, not the owner's message.
		if tt := detail(t, m, sum.ID).TurnTimings; len(tt) < 2 || tt[len(tt)-1].UAMPrompt != "wrap" || tt[len(tt)-2].UAMPrompt != "" {
			t.Fatalf("turn timings of the wrap-up = %+v", tt)
		}
		wrapping(t, m, conv, sum.ID)
		if v := m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), agentapi.ToolUse{Tool: "view"}); v.Deny != wrapDeny {
			t.Fatalf("tool in the wrap-up turn = %+v", v)
		}
		wrapModelCall(conv)
		if handoff {
			reply(conv, "r2", "## Done\nAll of it.")
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
		h := handoffOf(t, m, sum.ID)
		switch {
		case handoff && (h.ReplyID != "r2" || h.NoReply != ""):
			t.Fatalf("handoff = %+v", h)
		case !handoff && (h.ReplyID != "" || h.NoReply != "the agent wrote no handoff" || !strings.Contains(h.Facts, "the agent wrote none (the agent wrote no handoff)") || !strings.Contains(h.Facts, "not a git repository")):
			t.Fatalf("facts-only handoff = %+v", h)
		}
		if sends := conv.Sends(); len(sends) != 2 || conv.Cancels() != 0 {
			t.Fatalf("sends %q, cancels %d: one prompt, no stop", sends, conv.Cancels())
		}
	}
}

func TestBudgetWrapUpStopsAtItsThirdModelCall(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	s := budgetSession(t, m, sum.ID)
	for range wrapCalls {
		_ = m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash"})
		wrapModelCall(conv)
	}
	if conv.Cancels() != 0 {
		t.Fatalf("stopped within %d calls", wrapCalls)
	}
	wrapModelCall(conv)
	waitUntil(t, "the backstop stop", func() bool { return conv.Cancels() == 1 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	h := handoffOf(t, m, sum.ID)
	if h.ReplyID != "" || h.NoReply != "the wrap-up used its 2 model calls" || !strings.Contains(h.Facts, "**AI credits:** 2.1 spent; budget 2.0") {
		t.Fatalf("handoff = %+v", h)
	}
	if d := detail(t, m, sum.ID); d.StopReason != stopBudget || d.State != StateCancelled || len(conv.Sends()) != 1 {
		t.Fatalf("after the backstop = %s %s, sends %q", d.State, d.StopReason, conv.Sends())
	}
}

func TestBudgetQuotaLimitWrapsUpAfterAQuotaRead(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{premium(600)}, nil) // 40% used
	sum, conv := createSession(t, m, prov)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	got, err := m.SetBudget(sum.ID, 0, 80)
	if err != nil || got.Budget == nil || got.Budget.Reached || got.Budget.QuotaUsed == nil || *got.Budget.QuotaUsed != 40 {
		t.Fatalf("SetBudget = %+v, %v", got.Budget, err)
	}
	prov.SetQuota([]agentapi.Quota{premium(1260)}, nil) // 84% used
	m.refreshQuota()
	wrapping(t, m, conv, sum.ID)
	if v := m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), agentapi.ToolUse{Tool: "bash"}); v.Deny != wrapDeny {
		t.Fatalf("tool at the quota limit = %+v", v)
	}
	denied(conv, "d1", "")
	reply(conv, "r1", "## Done\nHalf.")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	h := handoffOf(t, m, sum.ID)
	if h.ReplyID != "r1" || !strings.Contains(h.Facts, "**Account quota:** 84% used, limit 80%") {
		t.Fatalf("handoff = %+v", h)
	}
}

// Each turn of a Thread with a budget tells the agent what is used; a Thread
// without one, and one at its limit, are told nothing.
func TestBudgetTurnNoteSaysWhatIsUsed(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{premium(600)}, nil) // 40% used
	sum, conv := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	if got := m.budgetTurnNote(s); got != "" {
		t.Fatalf("no budget = %q", got)
	}
	reportUnits(conv, 5)
	if _, err := m.SetBudget(sum.ID, 4, 80); err != nil {
		t.Fatal(err)
	}
	reportUnits(conv, 6.5)
	want := "uam budget: 1.5 of 4.0 AI credits used; account quota 40% used, limit 80%. At the limit uam denies tools and asks for a handoff."
	if got := m.budgetTurnNote(s); got != want {
		t.Fatalf("note = %q", got)
	}
	reportUnits(conv, 9)
	if sum := mustSummary(t, m, sum.ID); sum.Budget == nil || !sum.Budget.Reached {
		t.Fatalf("budget = %+v", sum.Budget)
	}
	if got := m.budgetTurnNote(s); got != "" {
		t.Fatalf("at the limit = %q", got)
	}
}

// aiCredits is an account quota counted in AI credits: used of 100,000.
func aiCredits(used int64) agentapi.Quota {
	return agentapi.Quota{Type: "premium_interactions", Used: used, Entitlement: 100_000, RemainingPercent: float64(100_000-used) / 1000, Unit: agentapi.QuotaUnitCredits, ResetAt: usageT0.Add(24 * time.Hour)}
}

func toolWrapNote(t *testing.T, m *Manager, id string) bool {
	t.Helper()
	v := m.preToolUse(t.Context(), budgetSession(t, m, id), agentapi.ToolUse{Tool: "bash"})
	return strings.Contains(v.Context, "Wrap up")
}

func storedBudget(t *testing.T, m *Manager, provider, id string) *store.Budget {
	t.Helper()
	noErr(t, m.flush())
	cfg, err := m.store.Load()
	noErr(t, err)
	if rec := cfg.Sessions[store.Key(provider, id)]; rec.Web != nil {
		return rec.Web.Budget
	}
	return nil
}

func quotaFromIs(b *store.Budget, want float64) bool {
	return b != nil && !b.QuotaFromPending && b.QuotaFrom != nil && *b.QuotaFrom == want
}

// The owner's case: 60% of 100,000 AI credits used and a budget of 62%
// leaves 2,000 credits. The agent is told the room in credits, and to wrap
// up only at 80% of that room (61.6%), not from its first tool. The
// sign-off keeps the share of the limit used then.
func TestBudgetQuotaWarnsAtItsShareOfTheHeadroom(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{aiCredits(60_000)}, nil)
	sum, conv := createSession(t, m, prov)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.SetBudget(sum.ID, 0, 62); err != nil {
		t.Fatal(err)
	}
	want := "uam budget: account quota 60% used, limit 62%, about 2000 AI credits left before the limit. At the limit uam denies tools and asks for a handoff."
	if got := m.budgetTurnNote(budgetSession(t, m, sum.ID)); got != want {
		t.Fatalf("note = %q", got)
	}
	if toolWrapNote(t, m, sum.ID) {
		t.Fatal("first tool was told to wrap up")
	}
	prov.SetQuota([]agentapi.Quota{aiCredits(61_500)}, nil)
	m.refreshQuota()
	if toolWrapNote(t, m, sum.ID) {
		t.Fatal("told to wrap up at 61.5%")
	}
	prov.SetQuota([]agentapi.Quota{aiCredits(61_600)}, nil)
	m.refreshQuota()
	if !toolWrapNote(t, m, sum.ID) {
		t.Fatal("not told to wrap up at 61.6%")
	}
	if tt := detail(t, m, sum.ID).TurnTimings; len(tt) == 0 || tt[len(tt)-1].BudgetWrapAt != 99 {
		t.Fatalf("turn timings after the note = %+v", tt)
	}
	if b := storedBudget(t, m, prov.Name(), sum.ID); !quotaFromIs(b, 60) {
		t.Fatalf("stored budget = %+v", b)
	}
}

// A quota counted in requests gives the room in percent only.
func TestBudgetQuotaNoteInRequestsHasNoCredits(t *testing.T) {
	t.Parallel()
	q := aiCredits(60_000)
	q.Unit = agentapi.QuotaUnitRequests
	m, prov := startUsageManager(t, []agentapi.Quota{q}, nil)
	sum, _ := createSession(t, m, prov)
	if _, err := m.SetBudget(sum.ID, 0, 62); err != nil {
		t.Fatal(err)
	}
	want := "uam budget: account quota 60% used, limit 62%. At the limit uam denies tools and asks for a handoff."
	if got := m.budgetTurnNote(budgetSession(t, m, sum.ID)); got != want {
		t.Fatalf("note = %q", got)
	}
}

// A quota budget set before any quota reading, or while the last read
// failed, starts at the next current reading.
func TestBudgetQuotaStartsAtTheFirstCurrentReading(t *testing.T) {
	t.Parallel()
	for name, first := range map[string][]agentapi.Quota{"no reading": nil, "stale reading": {aiCredits(40_000)}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov := startUsageManager(t, first, nil)
			prov.SetQuota(nil, errors.New("offline"))
			m.refreshQuota()
			sum, _ := createSession(t, m, prov)
			if _, err := m.SetBudget(sum.ID, 0, 62); err != nil {
				t.Fatal(err)
			}
			if b := budgetOf(m, sum.ID); b.QuotaFrom != nil || !b.QuotaFromPending {
				t.Fatalf("start before a current reading = %+v", b)
			}
			prov.SetQuota([]agentapi.Quota{aiCredits(60_000)}, nil)
			m.refreshQuota()
			prov.SetQuota([]agentapi.Quota{aiCredits(61_000)}, nil)
			m.refreshQuota()
			if b := budgetOf(m, sum.ID); !quotaFromIs(&b, 60) {
				t.Fatalf("start = %+v", b)
			}
			if toolWrapNote(t, m, sum.ID) {
				t.Fatal("told to wrap up at 61%")
			}
		})
	}
}

// A start still waiting for its reading, and a start of 0%, are kept
// across a restart.
func TestBudgetQuotaStartSurvivesARestart(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Usage = true
	start := func(st *store.Store, quotas []agentapi.Quota, err error) *Manager {
		prov := agenttest.NewProvider("fake", caps)
		prov.SetQuota(quotas, err)
		m := NewManager(st, []agentapi.Provider{prov})
		m.now = func() time.Time { return usageT0 }
		m.quotaTick = time.Hour
		noErr(t, m.Start(context.Background()))
		t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
		waitUntil(t, "the start-up quota read", func() bool {
			u := m.AccountUsage()
			return !u.UpdatedAt.IsZero() || u.Stale
		})
		return m
	}
	setOn := func(m *Manager) string {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, t.TempDir()), Name: "task"})
		noErr(t, err)
		_, err = m.SetBudget(sum.ID, 0, 62)
		noErr(t, err)
		noErr(t, m.Shutdown(context.Background()))
		return sum.ID
	}

	st := openTestStore(t)
	id := setOn(start(st, nil, errors.New("offline")))
	if rec, _ := loadRecord(t, st, "fake", id); rec.Web == nil || rec.Web.Budget == nil || !rec.Web.Budget.QuotaFromPending || rec.Web.Budget.QuotaFrom != nil {
		t.Fatalf("stored pending start = %+v", rec.Web)
	}
	m := start(st, []agentapi.Quota{aiCredits(60_000)}, nil)
	if b := budgetOf(m, id); !quotaFromIs(&b, 60) {
		t.Fatalf("start after the restart = %+v", b)
	}

	st = openTestStore(t)
	id = setOn(start(st, []agentapi.Quota{aiCredits(0)}, nil))
	m = start(st, []agentapi.Quota{aiCredits(10_000)}, nil)
	if b := budgetOf(m, id); !quotaFromIs(&b, 0) {
		t.Fatalf("zero start after the restart = %+v", b)
	}
}

// A reading below the start, as after the quota's period reset, lowers it.
func TestBudgetQuotaStartFollowsAReset(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{aiCredits(60_000)}, nil)
	sum, _ := createSession(t, m, prov)
	if _, err := m.SetBudget(sum.ID, 0, 62); err != nil {
		t.Fatal(err)
	}
	before := budgetOf(m, sum.ID).QuotaFrom
	prov.SetQuota([]agentapi.Quota{aiCredits(10_000)}, nil)
	m.refreshQuota()
	prov.SetQuota([]agentapi.Quota{aiCredits(30_000)}, nil)
	m.refreshQuota()
	if b := budgetOf(m, sum.ID); !quotaFromIs(&b, 10) || *before != 60 {
		t.Fatalf("start after the reset = %+v, earlier start %v", b, *before)
	}
	if b := storedBudget(t, m, prov.Name(), sum.ID); !quotaFromIs(b, 10) {
		t.Fatalf("stored budget = %+v", b)
	}
	if toolWrapNote(t, m, sum.ID) {
		t.Fatal("told to wrap up at 30%")
	}
}

// Changing the budget during the wrap-up starts the quota room afresh, and
// clearing it drops the start.
func TestBudgetQuotaChangedDuringTheWrapUpStartsAfresh(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{aiCredits(60_000)}, nil)
	sum, conv := createSession(t, m, prov)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.SetBudget(sum.ID, 0, 62); err != nil {
		t.Fatal(err)
	}
	prov.SetQuota([]agentapi.Quota{aiCredits(63_000)}, nil)
	m.refreshQuota()
	wrapping(t, m, conv, sum.ID)
	if got, err := m.SetBudget(sum.ID, 0, 80); err != nil || got.Budget == nil || got.Budget.Reached || got.Budget.WrappingUp {
		t.Fatalf("raised budget = %+v, %v", got.Budget, err)
	}
	if b := budgetOf(m, sum.ID); !quotaFromIs(&b, 63) {
		t.Fatalf("start after raising = %+v", b)
	}
	if _, err := m.SetBudget(sum.ID, 0, 0); err != nil {
		t.Fatal(err)
	}
	if b := budgetOf(m, sum.ID); b != (store.Budget{}) {
		t.Fatalf("cleared budget = %+v", b)
	}
	if b := storedBudget(t, m, prov.Name(), sum.ID); b != nil {
		t.Fatalf("stored cleared budget = %+v", b)
	}
}

// A budget kept before uam recorded its start reading warns 5 points short
// of its limit, but no earlier than 80% of the limit.
func TestBudgetQuotaWithoutAStartKeepsTheOldRule(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{aiCredits(56_000)}, nil)
	sum, _ := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	s.budget.limit = store.Budget{QuotaPercent: 62}
	m.mu.Unlock()
	if toolWrapNote(t, m, sum.ID) {
		t.Fatal("told to wrap up at 56%")
	}
	prov.SetQuota([]agentapi.Quota{aiCredits(57_000)}, nil)
	m.refreshQuota()
	if !toolWrapNote(t, m, sum.ID) {
		t.Fatal("not told to wrap up at 57%")
	}
	if b := budgetOf(m, sum.ID); b.QuotaFrom != nil || b.QuotaFromPending {
		t.Fatalf("an old budget took a start = %+v", b)
	}
	from60, from70 := 60.0, 70.0
	for _, c := range []struct {
		b    store.Budget
		want float64
	}{
		{store.Budget{QuotaPercent: 62, QuotaFrom: &from60}, 61.6},
		{store.Budget{QuotaPercent: 62, QuotaFrom: &from70}, 62},
		{store.Budget{QuotaPercent: 62}, 57},
		{store.Budget{QuotaPercent: 10}, 8},
	} {
		if got := quotaWarnAt(c.b); math.Abs(got-c.want) > 1e-9 {
			t.Fatalf("quotaWarnAt(%v) = %v, want %v", c.b.QuotaPercent, got, c.want)
		}
	}
}

// The pace rule is the Usage panel's (cost.test.ts): on Friday 16 October
// 2026, 11 of the month's 22 working days are gone.
func TestAccountFactFollowsThePanelsPace(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 16, 0, 0, 0, 0, time.UTC)
	q := Quota{Provider: "copilot", Entitlement: 1500}
	for remaining, want := range map[float64]string{70: "", 47.5: "", 45: accountAhead, 30: accountAhead, 10: accountLow} {
		q.RemainingPercent = remaining
		if got, _ := accountFact(q, now, now, time.UTC); got != want {
			t.Errorf("%v%% left = %q, want %q", remaining, got, want)
		}
	}
	q.RemainingPercent = 45
	if _, note := accountFact(q, now, now, time.UTC); note != "uam account: ahead of pace, 55% of the account quota used with 50% of the month's working days gone, resets in 16 days." {
		t.Errorf("ahead = %q", note)
	}
	q.RemainingPercent = 8
	if _, note := accountFact(q, now, now, time.UTC); note != "uam account: 92% of the account quota used, resets in 16 days." {
		t.Errorf("low = %q", note)
	}
	// Last month's reading, an unlimited quota and another provider's cycle say nothing.
	if got, _ := accountFact(q, now.AddDate(0, 0, -20), now, time.UTC); got != "" {
		t.Errorf("old reading = %q", got)
	}
	if got, _ := accountFact(Quota{Provider: "copilot", Unlimited: true}, now, now, time.UTC); got != "" {
		t.Errorf("unlimited = %q", got)
	}
	if got, _ := accountFact(Quota{Provider: "other", RemainingPercent: 45}, now, now, time.UTC); got != "" {
		t.Errorf("other provider = %q", got)
	}
}

// A Thread is told the account's state once, and again only when it changes.
func TestAccountNoteIsSaidOncePerState(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, []agentapi.Quota{premium(600)}, nil) // 40% used
	sum, _ := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	if got := m.budgetTurnNote(s); got != "" {
		t.Fatalf("healthy account = %q", got)
	}
	prov.SetQuota([]agentapi.Quota{premium(1410)}, nil) // 94% used
	m.refreshQuota()
	// A custom model spends none of the account's quota.
	m.mu.Lock()
	model := s.model
	m.settings.CustomModels, s.model = []CustomModel{{Name: "own", ModelID: "x"}}, "own/x"
	m.mu.Unlock()
	if got := m.budgetTurnNote(s); got != "" {
		t.Fatalf("custom model = %q", got)
	}
	m.mu.Lock()
	s.model = model
	m.mu.Unlock()
	if got := m.budgetTurnNote(s); got != "uam account: 94% of the account quota used, resets within a day." {
		t.Fatalf("low account = %q", got)
	}
	if got := m.budgetTurnNote(s); got != "" {
		t.Fatalf("said twice = %q", got)
	}
	prov.SetQuota([]agentapi.Quota{premium(600)}, nil)
	m.refreshQuota()
	if got := m.budgetTurnNote(s); got != "" || s.budget.accountTold != "" {
		t.Fatalf("recovered = %q, told %q", got, s.budget.accountTold)
	}
}

func TestBudgetRaisedDuringTheWrapUpLetsTheTurnGoOn(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	got, err := m.SetBudget(sum.ID, 10, 0)
	if err != nil || got.Budget == nil || got.Budget.Reached || got.Budget.WrappingUp {
		t.Fatalf("raised budget = %+v, %v", got.Budget, err)
	}
	if v := m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), agentapi.ToolUse{Tool: "bash"}); v.Deny != "" {
		t.Fatalf("tool after raising = %+v", v)
	}
	for range wrapCalls + 1 {
		wrapModelCall(conv)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if d := detail(t, m, sum.ID); d.Handoff != nil || d.State != StateCompleted || len(conv.Sends()) != 1 || conv.Cancels() != 0 {
		t.Fatalf("after raising = %+v %s, sends %q, cancels %d", d.Handoff, d.State, conv.Sends(), conv.Cancels())
	}
}

func TestBudgetStopDuringTheWrapUpLeavesTheFacts(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	reply(conv, "r1", "Partial")
	conv.EmitTurn(agentapi.TurnCancelled, "")
	h := handoffOf(t, m, sum.ID)
	if h.ReplyID != "" || h.NoReply != "you stopped the wrap-up" {
		t.Fatalf("handoff = %+v", h)
	}
	if d := detail(t, m, sum.ID); d.StopReason != stopOwner || len(conv.Sends()) != 1 {
		t.Fatalf("after Stop = %s, sends %q", d.StopReason, conv.Sends())
	}
}

func TestBudgetRestartDuringTheWrapUpLeavesTheFacts(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Usage = true
	st := openTestStore(t)
	start := func() (*Manager, *agenttest.Provider) {
		prov := agenttest.NewProvider("fake", caps)
		m := NewManager(st, []agentapi.Provider{prov})
		m.now = func() time.Time { return usageT0 }
		m.quotaTick = time.Hour
		noErr(t, m.Start(context.Background()))
		t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
		return m, prov
	}
	m, prov := start()
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	noErr(t, m.Shutdown(context.Background()))
	if rec, _ := loadRecord(t, st, "fake", sum.ID); rec.Web == nil || rec.Web.Budget == nil || !rec.Web.Budget.WrapUp {
		t.Fatalf("stored while wrapping up = %+v", rec.Web)
	}

	m, _ = start()
	h := handoffOf(t, m, sum.ID)
	if h.ReplyID != "" || h.NoReply != "uam restarted during the wrap-up" || !strings.Contains(h.Facts, "**AI credits:** spend not reported yet; budget 2.0") {
		t.Fatalf("handoff after the restart = %+v", h)
	}
	if d := detail(t, m, sum.ID); d.State != StateInterrupted {
		t.Fatalf("state after the restart = %s", d.State)
	}
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, st, "fake", sum.ID); rec.Web == nil || rec.Web.Handoff == nil || rec.Web.Budget.WrapUp {
		t.Fatalf("stored after the restart = %+v", rec.Web)
	}
}

// denied reports a tool call uam's hook denied, as Copilot CLI 1.0.98 does:
// a failed call whose output starts "Denied by preToolUse hook: ".
func denied(conv *agenttest.Conversation, id, agent string) {
	emitItem(conv, agentapi.Item{ID: id, Kind: agentapi.ItemTool, AgentID: agent, Time: usageT0, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolFailed, Output: "Denied by preToolUse hook: " + wrapDeny}})
}

// A subagent's denied call does not tell the main agent: its reply is not
// the handoff, and the wrap-up prompt goes out.
func TestBudgetSubagentDenialDoesNotTellTheMainAgent(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	_ = m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), agentapi.ToolUse{Tool: "bash"})
	denied(conv, "sub-call", "agent-1")
	reply(conv, "r1", "Summary of the work so far.")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the wrap-up prompt", func() bool { return len(conv.Sends()) == 2 })
	if d := detail(t, m, sum.ID); d.Handoff != nil || !d.Budget.WrappingUp {
		t.Fatalf("after a subagent's denial = %+v %+v", d.Handoff, d.Budget)
	}
}

// Commands that call the model are refused at the budget; read-only and
// settings commands still run.
func TestBudgetRefusesModelCommands(t *testing.T) {
	t.Parallel()
	m, _, _, sum, conv, wrapped := commandManager(t)
	var ran []string
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		ran = append(ran, name)
		return &agentapi.CommandResult{Kind: "text", Text: "ok"}, nil
	}
	m.mu.Lock()
	m.sessions[sum.ID].budget.limit = store.Budget{Credits: 1, Reached: true}
	m.mu.Unlock()
	_, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"})
	var coded *Error
	if !errors.As(err, &coded) || coded.Code != "budget_reached" {
		t.Fatalf("/review at the budget = %v", err)
	}
	if sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/autopilot at the budget = %+v, %v", sub, err)
	}
	if len(ran) != 1 || ran[0] != "autopilot" || len(conv.Sends()) != 0 {
		t.Fatalf("ran %v, sends %q", ran, conv.Sends())
	}
}

func TestBudgetCloseDuringTheWrapUpLeavesTheFacts(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	if h := handoffOf(t, m, sum.ID); h.ReplyID != "" || h.NoReply != "the conversation was closed" {
		t.Fatalf("handoff = %+v", h)
	}
}

func TestBudgetUncertainWrapUpPromptLapses(t *testing.T) {
	wait := wrapPromptWait
	wrapPromptWait = 50 * time.Millisecond
	t.Cleanup(func() { wrapPromptWait = wait })
	for _, turnStarts := range []bool{false, true} {
		m, prov := startUsageManager(t, nil, nil)
		sum, conv := budgetThread(t, m, prov, t.TempDir())
		conv.SetSendHook(func(_ context.Context, prompt string) error {
			if prompt == wrapPrompt {
				return agentapi.ErrSubmissionUncertain
			}
			return nil
		})
		reportUnits(conv, 7.1)
		wrapping(t, m, conv, sum.ID)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the wrap-up prompt", func() bool { return len(conv.Sends()) == 2 })
		if !turnStarts {
			h := handoffOf(t, m, sum.ID)
			if h.ReplyID != "" || h.NoReply != "the wrap-up prompt was not confirmed and no turn started" {
				t.Fatalf("lapsed handoff = %+v", h)
			}
			continue
		}
		// The provider had it after all: its turn keeps the wrap-up going past
		// the deadline, and its reply is the handoff.
		conv.EmitTurn(agentapi.TurnWorking, "")
		time.Sleep(4 * wrapPromptWait)
		if d := detail(t, m, sum.ID); d.Handoff != nil || !d.Budget.WrappingUp {
			t.Fatalf("lapsed during its turn = %+v %+v", d.Handoff, d.Budget)
		}
		reply(conv, "r2", "## Done\nAll.")
		conv.EmitTurn(agentapi.TurnCompleted, "")
		if h := handoffOf(t, m, sum.ID); h.ReplyID != "r2" {
			t.Fatalf("handoff = %+v", h)
		}
	}
}

func TestBudgetBackstopStopRetriesAfterARefusedStop(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	var refused atomic.Bool
	conv.SetCancelHook(func(context.Context) error {
		if refused.CompareAndSwap(false, true) {
			return fmt.Errorf("%w: another operation is in progress", agentapi.ErrBusy)
		}
		return nil
	})
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	for range wrapCalls + 1 {
		wrapModelCall(conv)
	}
	waitUntil(t, "the refused stop", func() bool { return conv.Cancels() == 1 && !budgetStopping(m, sum.ID) })
	wrapModelCall(conv)
	waitUntil(t, "the stop again", func() bool { return conv.Cancels() == 2 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	if h := handoffOf(t, m, sum.ID); h.NoReply != "the wrap-up used its 2 model calls" {
		t.Fatalf("handoff = %+v", h)
	}
}

func budgetStopping(m *Manager, id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].budget.stopping
}

// A budget changed while the facts are read drops the handoff on its way.
func TestBudgetRaisedWhileTheFactsAreReadDropsTheHandoff(t *testing.T) {
	reading, release := make(chan struct{}), make(chan struct{})
	files := handoffFiles
	handoffFiles = func(ctx context.Context, workdir string, edits map[string]time.Time, start, since time.Time) []handoffRepo {
		close(reading)
		<-release
		return files(ctx, workdir, edits, start, since)
	}
	t.Cleanup(func() { handoffFiles = files })
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	_ = m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), agentapi.ToolUse{Tool: "bash"})
	denied(conv, "d1", "")
	reply(conv, "r1", "## Done\nAll.")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	<-reading
	if got, err := m.SetBudget(sum.ID, 10, 0); err != nil || got.Budget.Reached || got.Budget.WrappingUp {
		t.Fatalf("raised = %+v, %v", got.Budget, err)
	}
	close(release)
	if err := m.Shutdown(context.Background()); err != nil { // waits for the facts
		t.Fatal(err)
	}
	if d := detail(t, m, sum.ID); d.Handoff != nil {
		t.Fatalf("stale handoff = %+v", d.Handoff)
	}
}

func TestBudgetCreditTextMatchesTheWebUI(t *testing.T) {
	t.Parallel()
	for v, want := range map[float64]string{0: "0", 0.0001: "<0.01", 0.0196: "0.02", 2: "2.0", 2.14: "2.1", 84: "84", 1234.6: "1235"} {
		if got := creditText(v); got != want {
			t.Errorf("creditText(%v) = %q, want %q", v, got, want)
		}
	}
}

func TestHandoffFactsListOnlyTheThreadsFiles(t *testing.T) {
	t.Parallel()
	mine := ChangedFile{Path: "a.go", Status: "M", Additions: 3, Deletions: 1}
	other := ChangedFile{Path: "b.go", Status: "M", Additions: 9}
	cases := []struct {
		name      string
		files     taskListing
		want, not []string
	}{
		{"own and others", taskListing{repo: &gitRepo{}, all: Changes{Files: []ChangedFile{mine, other, {Path: "c.go", Status: "A"}}}, task: []ChangedFile{mine}},
			[]string{"**Files changed by this Thread** against `HEAD`: 1", "`a.go` M +3 −1", "**Other changes in the folder:** 2 files differ from"}, []string{"b.go", "c.go"}},
		{"others only", taskListing{repo: &gitRepo{}, all: Changes{Files: []ChangedFile{other}}},
			[]string{"none of its edits differ from `HEAD`", "**Other changes in the folder:** 1 file differs from"}, []string{"b.go"}},
		{"own only", taskListing{repo: &gitRepo{}, all: Changes{Files: []ChangedFile{mine}}, task: []ChangedFile{mine}},
			[]string{"`a.go` M +3 −1"}, []string{"Other changes"}},
	}
	for _, c := range cases {
		facts := handoffNotes{}.markdown([]handoffRepo{{files: c.files}}, nil)
		for _, w := range c.want {
			if !strings.Contains(facts, w) {
				t.Errorf("%s: facts lack %q:\n%s", c.name, w, facts)
			}
		}
		for _, n := range c.not {
			if strings.Contains(facts, n) {
				t.Errorf("%s: facts carry %q:\n%s", c.name, n, facts)
			}
		}
	}
}

// The todo rows are the open ones, however many done rows come first.
func TestHandoffFactsListOnlyOpenTodos(t *testing.T) {
	t.Parallel()
	var todos []agentapi.Todo
	for i := range 30 {
		todos = append(todos, agentapi.Todo{ID: fmt.Sprint("d", i), Title: fmt.Sprint("Finished ", i), Status: agentapi.TodoDone})
	}
	todos = append(todos, agentapi.Todo{ID: "b", Title: "Wait for the key", Status: agentapi.TodoBlocked, Note: "no access"})
	for i := range 22 {
		todos = append(todos, agentapi.Todo{ID: fmt.Sprint("p", i), Title: fmt.Sprint("Open ", i), Status: agentapi.TodoPending})
	}
	in := handoffNotes{todos: TodoView{Known: true, Todos: todos, Counts: TodoCounts{Total: 53, Done: 30, Pending: 22, Blocked: 1}}}
	facts := in.markdown(nil, nil)
	for _, want := range []string{"30 done, 0 in progress, 22 to do, 1 blocked", "[ ] Wait for the key (blocked: no access)", "[ ] Open 18", "and 3 more open"} {
		if !strings.Contains(facts, want) {
			t.Errorf("facts lack %q:\n%s", want, facts)
		}
	}
	if strings.Contains(facts, "Finished") || strings.Contains(facts, "Open 19") {
		t.Errorf("facts list a done row or more than %d:\n%s", maxHandoffTodos, facts)
	}
}

// Committed work shows as commits, also in a repository the Thread made
// inside its folder that the folder's repository ignores.
func TestHandoffFactsListCommitsSinceTheStartAndNestedRepos(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t) // its "init" commit is from now, before since
	since := time.Date(2029, 1, 1, 0, 0, 0, 0, time.UTC)
	commitAt := func(repo, msg string) {
		t.Helper()
		cmd := exec.Command("git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", msg)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_COMMITTER_DATE=2030-01-01T00:00:00Z", "GIT_AUTHOR_DATE=2030-01-01T00:00:00Z")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("commit: %v\n%s", err, out)
		}
	}
	commitAt(dir, "parent work")
	nested := filepath.Join(dir, "svc")
	noErr(t, os.MkdirAll(nested, 0o755))
	gitOutput(t, nested, "init", "-q")
	noErr(t, os.WriteFile(filepath.Join(nested, "a.txt"), []byte("one\n"), 0o644))
	gitOutput(t, nested, "add", ".")
	commitAt(nested, "svc work")
	noErr(t, os.WriteFile(filepath.Join(nested, "a.txt"), []byte("two\n"), 0o644))
	noErr(t, os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("svc/\n"), 0o644))
	// A repository outside the Thread's folder is not read, edited or not.
	outside := t.TempDir()
	gitOutput(t, outside, "init", "-q")
	commitAt(outside, "outside work")
	edits := map[string]time.Time{filepath.Join(nested, "a.txt"): since, "tracked.txt": since, filepath.Join(outside, "b.txt"): since}
	facts := handoffNotes{}.markdown(handoffFiles(t.Context(), dir, edits, time.Time{}, since), nil)
	for _, want := range []string{"**Commits since the Thread started:** 2", "parent work", "`svc` `", "svc work",
		"**Files changed by this Thread** against `HEAD`: 2", "`tracked.txt` modified", "`svc/a.txt` modified +1 −1"} {
		if !strings.Contains(facts, want) {
			t.Errorf("facts lack %q:\n%s", want, facts)
		}
	}
	if strings.Contains(facts, "` init") || strings.Contains(facts, "outside work") {
		t.Errorf("facts list a commit from before the start or outside the folder:\n%s", facts)
	}
}

// A failed call that is not a shell names its file and its error.
func TestHandoffFailedToolsNameTheirFileAndError(t *testing.T) {
	t.Parallel()
	items := []agentapi.Item{
		{ID: "v", Time: usageT0, AgentID: "sub", Tool: &agentapi.ToolCall{Name: "view", Status: agentapi.ToolFailed, Input: `{"path":"/w/a.go"}`, Output: "Path does not exist\nmore"}},
		{ID: "p", Time: usageT0, Tool: &agentapi.ToolCall{Name: "apply_patch", Status: agentapi.ToolFailed, Input: "*** Begin Patch\n*** Update File: b.go\n*** End Patch"}},
	}
	got := failedTools(items, time.Time{}, nil)
	if want := []string{"`view`: `/w/a.go` — Path does not exist (subagent)", "`apply_patch`: `b.go`"}; !slices.Equal(got, want) {
		t.Fatalf("failed = %q, want %q", got, want)
	}
}

type predictingConversation struct {
	*agenttest.Conversation
	credits float64
	err     error
	calls   int
}

func (c *predictingConversation) PredictTurnCredits(context.Context) (float64, error) {
	c.calls++
	return c.credits, c.err
}

func TestBudgetPredictionOnlyForAnOpenCreditBudget(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, gitRepoFixture(t))
	pc := &predictingConversation{Conversation: conv, credits: 3.5}
	m.mu.Lock()
	m.sessions[sum.ID].conv = pc
	m.mu.Unlock()
	if got, ok, err := m.BudgetPrediction(t.Context(), sum.ID); err != nil || !ok || got != 3.5 {
		t.Fatalf("prediction = %v %v %v", got, ok, err)
	}
	for _, bad := range []struct {
		credits float64
		err     error
	}{{0, nil}, {-1, nil}, {math.NaN(), nil}, {math.Inf(1), nil}, {4, agentapi.ErrUnsupported}} {
		pc.credits, pc.err = bad.credits, bad.err
		if got, ok, err := m.BudgetPrediction(t.Context(), sum.ID); err != nil || ok || got != 0 {
			t.Fatalf("prediction %v/%v = %v %v %v", bad.credits, bad.err, got, ok, err)
		}
	}
	// A quota-only budget, a reached one or none asks the provider nothing.
	pc.credits, pc.err, pc.calls = 3.5, nil, 0
	if _, err := m.SetBudget(sum.ID, 0, 50); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := m.BudgetPrediction(t.Context(), sum.ID); ok || pc.calls != 0 {
		t.Fatalf("quota budget predicted: ok=%v calls=%d", ok, pc.calls)
	}
	if _, err := m.SetBudget(sum.ID, 1, 0); err != nil {
		t.Fatal(err)
	}
	reportUnits(conv, 7)
	if _, ok, _ := m.BudgetPrediction(t.Context(), sum.ID); ok || pc.calls != 0 {
		t.Fatalf("reached budget predicted: ok=%v calls=%d", ok, pc.calls)
	}
	if _, _, err := m.BudgetPrediction(t.Context(), "nope"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown Thread = %v", err)
	}
}

// TestSenseSharesTheComposerBudgetEstimate: `uam` `sense` reports the numbers
// the composer's warning reads (budget.left and BudgetPrediction), for the
// fixture of the UI test (handoff.test.tsx): 10 credits, 8.5 spent, 4 predicted.
func TestSenseSharesTheComposerBudgetEstimate(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, gitRepoFixture(t))
	pc := &predictingConversation{Conversation: conv, credits: 4}
	m.mu.Lock()
	m.sessions[sum.ID].conv = pc
	m.mu.Unlock()
	if _, err := m.SetBudget(sum.ID, 10, 0); err != nil {
		t.Fatal(err)
	}
	reportUnits(conv, 5+8.5)
	type senseBudget struct {
		Budget         BudgetView
		BudgetEstimate *struct {
			PromptCredits float64 `json:"prompt_credits"`
			Unit          string
		} `json:"budget_estimate"`
	}
	var sense senseBudget
	uamReadJSON(t, conv, `{"op":"sense"}`, &sense)
	ui := mustSummary(t, m, sum.ID)
	predicted, ok, err := m.BudgetPrediction(t.Context(), sum.ID)
	if err != nil || !ok || ui.Budget == nil || ui.Budget.Left == nil {
		t.Fatalf("composer inputs: %v %v %+v", ok, err, ui.Budget)
	}
	if sense.Budget.Left == nil || *sense.Budget.Left != 1.5 || *sense.Budget.Left != *ui.Budget.Left || sense.Budget.Reached {
		t.Fatalf("sense budget = %+v, composer reads %+v", sense.Budget, ui.Budget)
	}
	if e := sense.BudgetEstimate; e == nil || e.PromptCredits != 4 || e.PromptCredits != predicted || e.Unit != "AI credits" {
		t.Fatalf("sense estimate = %+v, composer reads %v", e, predicted)
	}

	// At the budget: reached, nothing left, and no estimate (the composer shows none either).
	reportUnits(conv, 5+10.5)
	sense = senseBudget{}
	uamReadJSON(t, conv, `{"op":"sense"}`, &sense)
	if !sense.Budget.Reached || sense.Budget.Left == nil || *sense.Budget.Left != 0 || sense.BudgetEstimate != nil {
		t.Fatalf("reached sense = %+v estimate %+v", sense.Budget, sense.BudgetEstimate)
	}
}

// Every tab receives a Thread's summary, so a budgeted Thread publishes it
// when it changed, not on each event of a streaming reply.
func TestBudgetedThreadStreamsWithoutSummaryFrames(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	at := time.Now()
	m.now = func() time.Time { return at } // a new minute publishes the summary
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	conv.EmitDelta("a1", agentapi.ItemAssistant, "one")
	sub, _, err := m.Subscribe("") // a tab with no Thread open
	noErr(t, err)
	for range 200 {
		conv.EmitDelta("a1", agentapi.ItemAssistant, " more")
	}
	noFrame(t, sub, "a reply streaming on a budgeted Thread")
	reportUnits(conv, 6)
	var got SessionSummary
	decodeField(t, frameOf(t, sub, "session"), "session", &got)
	if got.ID != sum.ID || got.Budget == nil || got.Budget.Spent != 1 || got.Budget.Left == nil || *got.Budget.Left != 1 {
		t.Fatalf("summary after spending = %+v", got.Budget)
	}
}

func TestStopBetweenTurnsStopsRunningWork(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv, wrapped := commandManager(t)
	child, childConv := busySession(t, m, prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	m.mu.Lock()
	m.sessions[child.ID].origin.spawnedBy = sum.ID
	m.backgroundTasksLocked(m.sessions[sum.ID], agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "shell", Status: "running"}}})
	m.mu.Unlock()
	var shells []string
	wrapped.shell = func(_ context.Context, id string) (agentapi.BackgroundTasks, error) {
		shells = append(shells, id)
		return agentapi.BackgroundTasks{Known: true}, nil
	}
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	if conv.Cancels() != 0 || childConv.Cancels() != 1 || !slices.Equal(conv.SubagentCancels(), []string{"worker"}) || !slices.Equal(shells, []string{"shell"}) {
		t.Fatalf("foreground %d, child %d, subagents %v, shells %v", conv.Cancels(), childConv.Cancels(), conv.SubagentCancels(), shells)
	}
}

// Autopilot between its turns stops at once when the budget is spent: no
// wrap-up prompt, the stop gives the budget as its reason, and the Thread
// takes no message until the budget changes.
func TestBudgetStopsAutopilotBetweenTurnsWithoutAWrapUp(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	sends := len(conv.Sends())
	reportUnits(conv, 8)
	waitUntil(t, "the budget stop", func() bool { return conv.Cancels() == 1 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	waitUntil(t, "the stopped Thread", func() bool { return detail(t, m, sum.ID).State == StateCancelled })
	d := detail(t, m, sum.ID)
	if d.StopReason != stopBudget || !strings.Contains(d.StateDetail, "Stopped at its budget: 3.0 of 2.0 AI credits") {
		t.Fatalf("stop = %q %q", d.StopReason, d.StateDetail)
	}
	if !d.Budget.Reached || d.Budget.WrappingUp || len(conv.Sends()) != sends {
		t.Fatalf("budget %+v, sends %q; want no wrap-up prompt", d.Budget, conv.Sends())
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "more", RequestID: mustUUID(t), Mode: ModeSend}); err == nil {
		t.Fatal("a message was taken at the budget")
	}
}

func TestBudgetStopsWorkAfterForegroundEnds(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	reportUnits(conv, 8)
	waitUntil(t, "budget stop for the subagent", func() bool { return len(conv.SubagentCancels()) == 1 })
	if got := detail(t, m, sum.ID); !got.Budget.Reached || conv.Cancels() != 0 {
		t.Fatalf("budget %+v, foreground stops %d", got.Budget, conv.Cancels())
	}
}
