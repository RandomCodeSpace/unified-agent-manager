package web

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// autopilotSetting turns Settings → Autopilot on or off.
func autopilotSetting(t *testing.T, m *Manager, on bool) {
	t.Helper()
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"autopilot": on}}); err != nil {
		t.Fatal(err)
	}
}

// Autopilot is off until Settings turns it on, also for a store saved before
// the setting existed; the setting is checked, stored, streamed and kept
// across a restart, and a setting this build does not know stays in the file.
func TestAutopilotSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	if err := st.Update(func(cfg *store.Config) error {
		return cfg.WebSettings.UnmarshalJSON([]byte(`{"terminal":true,"from_a_newer_build":{"kept":1}}`))
	}); err != nil {
		t.Fatal(err)
	}
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if m.Settings().Autopilot {
		t.Fatal("Autopilot is on by default")
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	sub, _, err := m.Subscribe("")
	if err != nil {
		t.Fatal(err)
	}
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"autopilot":null}`, `{"autopilot":"true"}`, `{"autopilot":1}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "autopilot must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	on := `{"send_default":"steer","terminal":true,"utility_daily_limit":400,"autopilot":true,"allow_all_launch":true}`
	if got := patch(`{"autopilot":true}`, http.StatusOK); got != on {
		t.Fatalf("PATCH autopilot = %s", got)
	}
	if f := frameOf(t, sub, "settings"); string(f.data["settings"]) != on {
		t.Fatalf("settings frame = %s", f.data["settings"])
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", withCookie(ts)); strings.TrimSpace(w.Body.String()) != on {
		t.Fatalf("GET settings = %s", w.Body)
	}
	cfg, err := st.Load()
	if err != nil || !cfg.WebSettings.Autopilot {
		t.Fatalf("stored settings = %+v, %v", cfg.WebSettings, err)
	}
	if raw, err := cfg.WebSettings.MarshalJSON(); err != nil || !strings.Contains(string(raw), `"from_a_newer_build":{"kept":1}`) || !strings.Contains(string(raw), `"autopilot":true`) {
		t.Fatalf("saved settings = %s, %v", raw, err)
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	again := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if !again.Settings().Autopilot {
		t.Fatal("the setting was lost across a restart")
	}
	// Off again after a load: the loaded value must not come back from the file.
	autopilotSetting(t, again, false)
	if err := again.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().Autopilot {
		t.Fatal("the setting came back on after it was turned off")
	}
	if cfg, err = st.Load(); err != nil {
		t.Fatal(err)
	}
	if raw, err := cfg.WebSettings.MarshalJSON(); err != nil || strings.Contains(string(raw), "autopilot") || !strings.Contains(string(raw), `"from_a_newer_build":{"kept":1}`) {
		t.Fatalf("saved settings = %s, %v", raw, err)
	}
}

// While the setting is off the autopilot command is refused under every
// name and for every argument that turns it on, before the provider is
// asked (the CLI takes any word but off, show included, as an objective);
// leaving it still works, and every other command reaches
// the provider marked to stay out of autopilot.
func TestAutopilotOffRefusesTheCommand(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _, wrapped := commandManager(t)
	autopilotSetting(t, m, false)
	var ran []string
	var marked []bool
	wrapped.execute = func(_ context.Context, name string, p agentapi.Prompt) (*agentapi.CommandResult, error) {
		ran = append(ran, strings.TrimSpace(name+" "+p.Text))
		marked = append(marked, p.NoAutopilot)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	run := func(name, args string) (Submission, error) {
		return m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: name, Arguments: args})
	}
	for _, c := range [][2]string{{"autopilot", "on"}, {"autopilot", " ON "}, {"autopilot", ""}, {"goal", "ship the release"}, {"goal", "on"}, {"goal", "show"}} {
		if _, err := run(c[0], c[1]); statusOf(err) != http.StatusForbidden || !strings.Contains(err.Error(), "Settings") || len(ran) != 0 {
			t.Fatalf("/%s %q with the setting off = %v, provider ran %q", c[0], c[1], err, ran)
		}
	}
	for _, c := range [][2]string{{"autopilot", "off"}, {"goal", " OFF "}, {"review", ""}} {
		if sub, err := run(c[0], c[1]); err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("/%s %q with the setting off = %+v, %v", c[0], c[1], sub, err)
		}
	}
	if !slices.Equal(ran, []string{"autopilot off", "autopilot  OFF", "review"}) || !slices.Equal(marked, []bool{true, true, true}) {
		t.Fatalf("provider ran %q, marked %v", ran, marked)
	}
	autopilotSetting(t, m, true)
	if sub, err := run("goal", "on"); err != nil || sub.Status != SubmissionAccepted || ran[len(ran)-1] != "autopilot on" || marked[len(marked)-1] {
		t.Fatalf("/goal on with the setting on = %+v, %v; ran %q, marked %v", sub, err, ran, marked)
	}
	if n := m.counted("autopilot_started"); n != 1 {
		t.Fatalf("autopilot_started = %d, want 1", n)
	}
}

// While the setting is off a plan cannot be approved into autopilot: the
// review stays pending for another answer.
func TestAutopilotOffRefusesAnAutopilotPlanAction(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	review := agentapi.Interaction{ID: "plan-review", Kind: agentapi.InteractionPlanReview, Title: "Plan ready", State: agentapi.InteractionPending, Time: time.Now(),
		Plan: &agentapi.PlanReview{RequestID: "plan-review", Content: "# Plan", Actions: []agentapi.PlanAction{agentapi.PlanAutopilot, agentapi.PlanAutopilotFleet, agentapi.PlanInteractive}}}
	conv.EmitInteraction(review)
	for _, action := range []agentapi.PlanAction{agentapi.PlanAutopilot, agentapi.PlanAutopilotFleet} {
		if _, err := m.Answer(sum.ID, review.ID, agentapi.Answer{Plan: &agentapi.PlanAnswer{Action: action}}); statusOf(err) != http.StatusForbidden {
			t.Fatalf("%s with the setting off = %v", action, err)
		}
	}
	if ix := interactionOf(t, m, sum.ID, review.ID); ix.State != agentapi.InteractionPending || len(conv.Responds()) != 0 {
		t.Fatalf("the refused answer reached the review: %+v, responds %d", ix, len(conv.Responds()))
	}
	autopilotSetting(t, m, true)
	if _, err := m.Answer(sum.ID, review.ID, agentapi.Answer{Plan: &agentapi.PlanAnswer{Action: agentapi.PlanAutopilot}}); err != nil {
		t.Fatalf("autopilot action with the setting on = %v", err)
	}
}

// promptConversation records each sent prompt's NoAutopilot.
type promptConversation struct {
	agentapi.Conversation
	mu          sync.Mutex
	noAutopilot []bool
}

func (c *promptConversation) Send(ctx context.Context, prompt agentapi.Prompt) error {
	c.mu.Lock()
	c.noAutopilot = append(c.noAutopilot, prompt.NoAutopilot)
	c.mu.Unlock()
	return c.Conversation.Send(ctx, prompt)
}

// While the setting is off every prompt tells the provider to leave
// autopilot first, so a Thread still in it cannot start another run there.
func TestAutopilotOffPromptsLeaveAutopilot(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	wrapped := &promptConversation{Conversation: conv}
	m.mu.Lock()
	m.sessions[sum.ID].conv = wrapped
	m.mu.Unlock()
	mustSubmit(t, m, sum.ID, "one", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	autopilotSetting(t, m, true)
	mustSubmit(t, m, sum.ID, "two", mustUUID(t), ModeSend, SubmissionAccepted)
	wrapped.mu.Lock()
	defer wrapped.mu.Unlock()
	if !slices.Equal(wrapped.noAutopilot, []bool{true, false}) {
		t.Fatalf("prompts sent with NoAutopilot = %v", wrapped.noAutopilot)
	}
}

// A closed conversation's last objective reading is stale: it is not work
// that holds back a restart or an automatic settle.
func TestStaleObjectiveIsNotRunningWork(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot", Objective: &agentapi.AutopilotObjective{Status: "active"}}})
	busy := func() int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.busyTasksLocked()
	}
	waitUntil(t, "the active objective", func() bool { return busy() == 1 })
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	if d := detail(t, m, sum.ID); d.Execution == nil || d.Execution.Objective == nil || d.Execution.Objective.Status != "active" {
		t.Fatalf("the last reading was dropped: %+v", d.Execution)
	}
	if n := busy(); n != 0 {
		t.Fatalf("a closed Thread's stale objective counts as %d busy Threads", n)
	}
}

// A steer starts a new turn when the one it was meant for has just ended, so
// it tells the provider to leave autopilot as a prompt does: a queued
// message steered into the turn, and the owner's own steer.
func TestAutopilotOffSteersLeaveAutopilot(t *testing.T) {
	t.Parallel()
	m, _, _, _, ca, b, cb := twoThreads(t)
	steeredMessage(t, m, ca, cb, b)
	mustSubmit(t, m, b.ID, "from the owner", mustUUID(t), ModeSteer, SubmissionAccepted)
	autopilotSetting(t, m, true)
	mustSubmit(t, m, b.ID, "with the setting on", mustUUID(t), ModeSteer, SubmissionAccepted)
	var marked []bool
	for _, p := range cb.SteerPrompts() {
		marked = append(marked, p.NoAutopilot)
	}
	if !slices.Equal(marked, []bool{true, true, false}) {
		t.Fatalf("steers sent with NoAutopilot = %v", marked)
	}
}

// lateConversation runs listed while the provider's commands are read, which
// a prompt command does after its send began.
type lateConversation struct {
	agentapi.Conversation
	listed func()
}

func (c *lateConversation) Commands(ctx context.Context) ([]agentapi.Command, error) {
	c.listed()
	return c.Conversation.Commands(ctx)
}

// The setting is read as the last thing before a send: one turned off while
// the send was being prepared still keeps its turn out of autopilot.
func TestAutopilotTurnedOffDuringASendCounts(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	autopilotSetting(t, m, true)
	sum, conv := createSession(t, m, prov)
	prov.SetCommands([]agentapi.Command{{Name: "review"}}, nil)
	m.mu.Lock()
	m.sessions[sum.ID].conv = &lateConversation{Conversation: conv, listed: func() { autopilotSetting(t, m, false) }}
	m.mu.Unlock()
	if sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/review = %+v, %v", sub, err)
	}
	if runs := conv.CommandRuns(); len(runs) != 1 || !runs[0].Args.NoAutopilot {
		t.Fatalf("the command went with %+v", runs)
	}
}

// The same for a command the provider executes: the setting is read again
// after the request is reserved, right before the provider is called.
func TestAutopilotTurnedOffDuringACommandCounts(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _, wrapped := commandManager(t)
	var marked []bool
	wrapped.execute = func(_ context.Context, _ string, p agentapi.Prompt) (*agentapi.CommandResult, error) {
		marked = append(marked, p.NoAutopilot)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	// The reservation's time is read between the first check of the setting
	// and the call: the setting goes off there, once the catalog was listed.
	var armed atomic.Bool
	listed := &lateConversation{Conversation: wrapped, listed: func() { armed.Store(true) }}
	clock := m.now
	m.mu.Lock()
	m.sessions[sum.ID].conv = &struct {
		*lateConversation
		agentapi.CommandExecutor
	}{listed, wrapped}
	m.now = func() time.Time {
		// Not while the caller holds the lock: only the reservation's read is free.
		if armed.Load() && m.mu.TryLock() {
			armed.Store(false)
			m.settings.Autopilot = false
			m.mu.Unlock()
		}
		return clock()
	}
	m.mu.Unlock()
	if sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/review = %+v, %v", sub, err)
	}
	if !slices.Equal(marked, []bool{true}) || m.Settings().Autopilot {
		t.Fatalf("the command went with NoAutopilot = %v, setting on = %v", marked, m.Settings().Autopilot)
	}
}

// A settled Thread, and one a restart left closed, shows the execution mode
// its conversation last reported, not "unknown"; a live conversation's own
// report replaces it.
func TestExecutionModeOutlivesSettleAndRestart(t *testing.T) {
	t.Parallel()
	m, p, st := newTestManager(t)
	sum, conv := createSession(t, m, p)
	shown := func(m *Manager) agentapi.ExecutionState {
		t.Helper()
		e := summaryOf(t, m, sum.ID).Execution
		if e == nil {
			t.Fatal("no execution state")
		}
		return *e
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the conversation closed", func() bool { return !summaryOf(t, m, sum.ID).Open })
	if got := shown(m); got.Known || got.Mode != "autopilot" {
		t.Fatalf("settled = %+v", got)
	}
	noErr(t, m.Shutdown(context.Background()))
	restarted := startManager(t, st, agenttest.NewProvider(p.Name(), allCaps))
	if got := shown(restarted); got.Known || got.Mode != "autopilot" {
		t.Fatalf("after a restart = %+v", got)
	}
}

// The saved mode is shown only: reopening a settled Thread, and its next
// prompt with the Autopilot setting on, sends the provider no autopilot
// choice, and the open conversation's own report decides what is shown.
func TestReopenShowsTheLastModeButNeverResumesAutopilot(t *testing.T) {
	t.Parallel()
	m, p, st := newTestManager(t)
	sum, conv := createSession(t, m, p)
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the conversation closed", func() bool { return !summaryOf(t, m, sum.ID).Open })
	noErr(t, m.Shutdown(context.Background()))
	opened := make(chan *agenttest.Conversation, 1)
	p.SetOpenHook(func(c *agenttest.Conversation) { opened <- c })
	restarted := startManager(t, st, p)
	autopilotSetting(t, restarted, true)
	reopened, err := restarted.Reopen(sum.ID)
	noErr(t, err)
	if e := reopened.Execution; reopened.Open || e == nil || e.Known || e.Mode != "autopilot" {
		t.Fatalf("reopened = open %v, execution %+v", reopened.Open, e)
	}
	mustSubmit(t, restarted, sum.ID, "next", mustUUID(t), ModeSend, SubmissionAccepted)
	var next *agenttest.Conversation
	select {
	case next = <-opened:
	case <-time.After(5 * time.Second):
		t.Fatal("the prompt opened no conversation")
	}
	waitUntil(t, "the prompt sent", func() bool { return len(next.Prompts()) == 1 })
	if runs := next.CommandRuns(); len(runs) != 0 {
		t.Fatalf("reopening ran commands %+v", runs)
	}
	if e := summaryOf(t, restarted, sum.ID).Execution; e != nil && e.Known {
		t.Fatalf("an open conversation that has not reported shows the saved mode: %+v", e)
	}
	next.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "interactive"}})
	waitUntil(t, "the live report shown", func() bool {
		e := summaryOf(t, restarted, sum.ID).Execution
		return e != nil && e.Known && e.Mode == "interactive"
	})
}

// Reopen asks the next open, whatever opens it (here the command list a
// Permissions menu fetches), to start the conversation interactive. The
// request survives a restart, and the open that carries it clears it (F-01).
func TestReopenedThreadOpensInteractive(t *testing.T) {
	t.Parallel()
	m, p, st := newTestManager(t)
	sum, conv := createSession(t, m, p)
	if conv.Request().LeaveAutopilot {
		t.Fatal("a new Thread asked to leave autopilot")
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the conversation closed", func() bool { return !summaryOf(t, m, sum.ID).Open })
	_, err := m.Reopen(sum.ID)
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))
	opened := make(chan *agenttest.Conversation, 2)
	p.SetOpenHook(func(c *agenttest.Conversation) { opened <- c })
	restarted := startManager(t, st, p)
	if _, err := restarted.Commands(context.Background(), sum.ID); err != nil {
		t.Fatal(err)
	}
	var next *agenttest.Conversation
	select {
	case next = <-opened:
	case <-time.After(5 * time.Second):
		t.Fatal("listing commands opened no conversation")
	}
	if !next.Request().LeaveAutopilot {
		t.Fatal("the reopened Thread's open kept autopilot")
	}
	restarted.mu.Lock()
	left := restarted.sessions[sum.ID].execution.leaveAutopilot
	restarted.mu.Unlock()
	if left {
		t.Fatal("the open did not clear the request")
	}
	noErr(t, restarted.Shutdown(context.Background()))
	again := startManager(t, st, p)
	again.mu.Lock()
	left = again.sessions[sum.ID].execution.leaveAutopilot
	again.mu.Unlock()
	if left {
		t.Fatal("the cleared request came back after a restart")
	}
}

// A new Thread's launch carries the draft's budget and execution mode:
// POST /api/sessions checks the budget's limits and refuses autopilot while
// Settings → Autopilot is off, before anything opens; with it on, the Thread
// turns autopilot on before its first message, and starts with the budget.
func TestLaunchCarriesBudgetAndAutopilot(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	launch := func(extra string, want int) SessionSummary {
		t.Helper()
		body := `{"project_id":"` + project + `","provider":"fake","model":"` + routineModels[0].ID + `","prompt":"check the dependencies"` + extra + `}`
		w := ts.do(http.MethodPost, "/api/sessions", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("POST %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		var sum SessionSummary
		if want == http.StatusCreated {
			if err := json.Unmarshal(w.Body.Bytes(), &sum); err != nil {
				t.Fatal(err)
			}
		}
		return sum
	}
	before := len(m.List())
	if w := launch(`,"autopilot":true`, http.StatusForbidden); w.ID != "" {
		t.Fatalf("refused launch = %+v", w)
	}
	for _, bad := range []string{`,"budget":{"credits":-1}`, `,"budget":{"quota_percent":101}`} {
		launch(bad, http.StatusBadRequest)
	}
	if got := len(m.List()); got != before || len(prov.ran()) != 0 {
		t.Fatalf("refused launches left %d Threads (was %d) and ran %q", got, before, prov.ran())
	}
	plain := launch(``, http.StatusCreated)
	if plain.Budget != nil || len(prov.ran()) != 0 {
		t.Fatalf("plain launch = budget %+v, commands %q", plain.Budget, prov.ran())
	}
	autopilotSetting(t, m, true)
	sum := launch(`,"autopilot":true,"budget":{"credits":40,"quota_percent":80}`, http.StatusCreated)
	if sum.Budget == nil || sum.Budget.Credits != 40 || sum.Budget.QuotaPercent != 80 {
		t.Fatalf("launch budget = %+v", sum.Budget)
	}
	if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", got)
	}
	if sends := taskConv(t, prov.Provider, sum.ID).Sends(); !slices.Equal(sends, []string{"check the dependencies"}) {
		t.Fatalf("sends = %q", sends)
	}
}
