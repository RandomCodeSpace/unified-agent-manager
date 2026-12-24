package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type typedConversation struct {
	agentapi.Conversation
	execute func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error)
	shell   func(context.Context, string) (agentapi.BackgroundTasks, error)
}

func (c *typedConversation) ExecuteCommand(ctx context.Context, name string, prompt agentapi.Prompt) (*agentapi.CommandResult, error) {
	return c.execute(ctx, name, prompt)
}
func (c *typedConversation) CancelBackgroundTask(ctx context.Context, id string) (agentapi.BackgroundTasks, error) {
	return c.shell(ctx, id)
}
func commandManager(t *testing.T) (*Manager, *agenttest.Provider, *store.Store, SessionSummary, *agenttest.Conversation, *typedConversation) {
	t.Helper()
	caps := allCaps
	caps.Import = true
	prov := agenttest.NewProvider(agentapi.ProviderCopilot, caps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	autopilotSetting(t, m, true)
	sum, conv := createSession(t, m, prov)
	wrapped := &typedConversation{Conversation: conv}
	m.mu.Lock()
	m.sessions[sum.ID].conv = wrapped
	m.mu.Unlock()
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", Aliases: []string{"goal"}, AllowDuringTurn: true}, {Name: "allow-all", Aliases: []string{"yolo"}, AllowDuringTurn: true}, {Name: "review"}, {Name: "model", AllowDuringTurn: true}, {Name: "plan", DisabledReason: "Plan exit approval unavailable"}}, nil)
	return m, prov, st, sum, conv, wrapped
}

func TestCommandRuntimeDurableReservationReplayAndNoTurn(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		if name != "autopilot" {
			t.Errorf("alias was not normalized: %s", name)
		}
		cfg, err := st.Load()
		if err != nil {
			t.Fatal(err)
		}
		web := cfg.Sessions[store.Key(prov.Name(), sum.ID)].Web
		if web.RequestStatus != SubmissionUncertain || len(web.CommandSubmissions) == 0 {
			t.Fatalf("invoked before durable reservation: %+v", web)
		}
		return &agentapi.CommandResult{Kind: "text", Text: "autopilot status"}, nil
	}
	first := CommandRequest{RequestID: mustUUID(t), Name: "goal"}
	sub, err := m.Command(sum.ID, first)
	if err != nil || sub.Status != SubmissionAccepted || sub.CommandResult == nil {
		t.Fatalf("command=%+v %v", sub, err)
	}
	if state := detail(t, m, sum.ID).State; state != StateIdle {
		t.Fatalf("nonprompt Working: %s", state)
	}
	second := CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}
	if _, err = m.Command(sum.ID, second); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Command(sum.ID, first); err != nil || calls.Load() != 2 {
		t.Fatalf("duplicate invoked: %v calls=%d", err, calls.Load())
	}
	if len(conv.Sends()) != 0 {
		t.Fatal("nonprompt command sent prompt")
	}
	if err = m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	restarted := startManager(t, st, prov)
	replay, err := restarted.Command(sum.ID, first)
	if err != nil || replay.Status != SubmissionAccepted || replay.CommandResult == nil || replay.CommandResult.Text != "autopilot status" || calls.Load() != 2 {
		t.Fatalf("restart replay=%+v %v calls=%d", replay, err, calls.Load())
	}
}

func TestCommandRuntimeResultKeepsLines(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _, wrapped := commandManager(t)
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		return &agentapi.CommandResult{Kind: "text", Text: "a\r\nb\tc\x1b[31m", Title: "one\ntwo", PrefillInput: "p\r\nq"}, nil
	}
	sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"})
	if err != nil || sub.CommandResult == nil {
		t.Fatalf("command=%+v %v", sub, err)
	}
	if r := sub.CommandResult; r.Text != "a\nb\tc" || r.PrefillInput != "p\nq" || r.Title != "one two" {
		t.Fatalf("result=%+v", r)
	}
}

func TestCommandRuntimeAliasesPermissionBoundaryAndBusy(t *testing.T) {
	t.Parallel()
	m, _, _, sum, conv, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	ix := onceRequest("pending", "")
	conv.EmitInteraction(ix)
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "goal", Arguments: "on"}); err != nil {
		t.Fatal(err)
	}
	current := detail(t, m, sum.ID)
	if current.Mode != "safe" || current.Pending != 1 || current.Execution == nil || current.Execution.Mode != "autopilot" {
		t.Fatalf("autopilot changed permissions: %+v", current)
	}
	for _, name := range []string{"review", "plan", "unknown"} {
		if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: name}); err == nil {
			t.Fatalf("unsupported/busy %s accepted", name)
		}
	}
	if calls.Load() != 1 {
		t.Fatal("invalid command invoked provider")
	}
	show, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "yolo", Arguments: "show"})
	if err != nil || show.CommandResult.Text != "Permission mode: safe" {
		t.Fatalf("permission show=%+v %v", show, err)
	}
	off, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "yolo", Arguments: "off"})
	if err != nil || off.Status != SubmissionAccepted || detail(t, m, sum.ID).Pending != 1 {
		t.Fatalf("permission off affected pending request: %+v %v", off, err)
	}
	if _, err = m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	if conv.Cancels() != 1 || detail(t, m, sum.ID).Pending != 1 {
		t.Fatal("Stop approved a permission")
	}
}

// /rename with a name renames the Thread through uam and says so.
func TestCommandRuntimeRenameNamesTheThread(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, _, _ := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "rename"}}, nil)
	renamed, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "rename", Arguments: "Parser fix"})
	if err != nil || renamed.CommandResult == nil || renamed.CommandResult.Text != "Thread renamed" || detail(t, m, sum.ID).Name != "Parser fix" {
		t.Fatalf("rename=%+v %v", renamed, err)
	}
}

func TestCommandRuntimeUncertainOutcomeIsNeverReinvoked(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		return nil, errors.Join(agentapi.ErrSubmissionUncertain, errors.New("connection lost"))
	}
	req := CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}
	for i := 0; i < 2; i++ {
		sub, err := m.Command(sum.ID, req)
		if err != nil || sub.Status != SubmissionUncertain {
			t.Fatalf("uncertain=%+v %v", sub, err)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("ambiguous invocation repeated %d times", calls.Load())
	}
}

func TestCommandRuntimeClosedCatalogOpensExactConversation(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, _, _ := commandManager(t)
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	before := len(prov.Opens())
	if _, err := m.Commands(context.Background(), sum.ID); err != nil {
		t.Fatal(err)
	}
	opens := prov.Opens()
	if len(opens) != before+1 || opens[len(opens)-1].ConversationID != sum.ConversationID || len(prov.Last().Sends()) != 0 {
		t.Fatalf("catalog reopened wrong conversation: %+v", opens)
	}
}

func TestBackgroundShellCancelRouteIsolatesTargetAndTruthfulSnapshot(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"index.html": {Data: []byte("test")}}})
	sum, conv := createSession(t, ts.m, ts.prov)
	auth := withCookie(ts)
	snapshot := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running", Command: "server"}, {ID: "other", Status: "running", Command: "other"}}}
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &snapshot})
	conv.EmitTurn(agentapi.TurnWorking, "")
	var calls atomic.Int32
	wrapped := &typedConversation{Conversation: conv, shell: func(_ context.Context, id string) (agentapi.BackgroundTasks, error) {
		calls.Add(1)
		if id != "server" {
			t.Fatalf("wrong shell: %s", id)
		}
		return snapshot, nil
	}}
	ts.m.mu.Lock()
	ts.m.sessions[sum.ID].conv = wrapped
	ts.m.mu.Unlock()
	path := "/api/sessions/" + sum.ID + "/background-tasks/server/cancel"
	if w := ts.do(http.MethodPost, path, ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated=%d", w.Code)
	}
	if w := ts.do(http.MethodPost, path, "", auth, withHeader("Sec-Fetch-Site", "cross-site")); w.Code != http.StatusForbidden {
		t.Fatalf("crosssite=%d", w.Code)
	}
	w := ts.do(http.MethodPost, path, "", auth)
	var result BackgroundTaskCancellation
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != http.StatusOK || !result.Accepted || result.BackgroundTasks.Tasks[0].Status != "running" {
		t.Fatalf("pending cancel=%d %s %v", w.Code, w.Body, err)
	}
	if conv.Cancels() != 0 || detail(t, ts.m, sum.ID).State != StateWorking {
		t.Fatal("shell stop aborted foreground")
	}
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/background-tasks/agent/cancel", "", auth); w.Code != http.StatusNotFound {
		t.Fatalf("non-shell=%d", w.Code)
	}
	snapshot.Known = false
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &snapshot})
	if w := ts.do(http.MethodPost, path, "", auth); w.Code != http.StatusConflict || calls.Load() != 1 {
		t.Fatalf("unknown state=%d calls=%d", w.Code, calls.Load())
	}
}

func TestCommandRuntimeStopPausesQueuedFollowup(t *testing.T) {
	t.Parallel()
	m, _, _, sum, conv, _ := commandManager(t)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
	mustSubmit(t, m, sum.ID, "followup", mustUUID(t), ModeQueue, SubmissionQueued)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	current := detail(t, m, sum.ID)
	if !current.QueuePaused || len(current.Queue) != 1 || len(conv.Sends()) != 0 {
		t.Fatalf("Stop drained queued followup: %+v sends=%v", current.Queue, conv.Sends())
	}
}

func TestCommandRuntimeFailedReservationNeverInvokes(t *testing.T) {
	t.Parallel()
	m, _, st, sum, _, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	backup := st.Path() + ".saved"
	if err := os.Rename(st.Path(), backup); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(st.Path(), 0700); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = os.Remove(st.Path())
		if err := os.Rename(backup, st.Path()); err != nil {
			t.Error(err)
		}
	}()
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}); err == nil || calls.Load() != 0 {
		t.Fatalf("failed persistence invoked: %v calls=%d", err, calls.Load())
	}
}

func TestCommandRuntimeHeldImportedConversationNeverInvokesOrReopens(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, _, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	m.mu.Lock()
	m.sessions[sum.ID].origin.imported = true
	m.mu.Unlock()
	prov.SetInUse([]string{sum.ConversationID}, nil)
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}); !errors.Is(err, errHeldElsewhere) || calls.Load() != 0 {
		t.Fatalf("held invoke=%v calls=%d", err, calls.Load())
	}
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(prov.Opens())
	if _, err := m.Commands(context.Background(), sum.ID); !errors.Is(err, errHeldElsewhere) || len(prov.Opens()) != opens {
		t.Fatalf("held catalog=%v opens=%d want=%d", err, len(prov.Opens()), opens)
	}
}

func TestCommandRuntimeStopInvalidatesInFlightHolderCheck(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv, wrapped := commandManager(t)
	var calls atomic.Int32
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls.Add(1)
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	m.mu.Lock()
	m.sessions[sum.ID].origin.imported = true
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnWorking, "")
	started, release := make(chan struct{}), make(chan struct{})
	prov.SetInUseHook(func(context.Context, []string) ([]string, error) { close(started); <-release; return nil, nil })
	result := make(chan error, 1)
	go func() {
		_, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot", Arguments: "on"})
		result <- err
	}()
	<-started
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	close(release)
	if err := <-result; statusOf(err) != http.StatusConflict || calls.Load() != 0 || conv.Cancels() != 1 {
		t.Fatalf("stale command=%v calls=%d cancels=%d", err, calls.Load(), conv.Cancels())
	}
}

// A closed conversation's execution mode is the one it last reported, not
// known: nothing runs in it until a conversation reports again; the
// permission mode stays its own.
func TestCommandRuntimeCloseKeepsTheLastReportedExecutionMode(t *testing.T) {
	t.Parallel()
	m, _, _, sum, conv, _ := commandManager(t)
	conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot", Objective: &agentapi.AutopilotObjective{ID: 1, Objective: "objective", Status: "paused", TurnCount: 2}}})
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	current := detail(t, m, sum.ID)
	if current.Execution == nil || current.Execution.Known || current.Execution.Mode != "autopilot" || current.Execution.Objective.Status != "paused" || current.Mode != "safe" {
		t.Fatalf("close fabricated runtime or permission state: %+v", current.Execution)
	}
}

// ran reports whether a command with this request ID left an outcome.
func ran(m *Manager, id, reqID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, found := m.sessions[id].findRequest(reqID)
	return found
}

// A command that uam refuses reaches no agent and keeps no outcome, so the
// same request can come again.
func TestCommandRefusedBeforeItRunsKeepsNoOutcome(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		req    CommandRequest
		before func(*testing.T, *Manager, *agenttest.Provider, string)
		status int
		want   string
	}{
		"no arguments":        {req: CommandRequest{Name: "review"}, status: http.StatusBadRequest, want: "requires arguments"},
		"turned off":          {req: CommandRequest{Name: "plan"}, status: http.StatusConflict, want: "Plan exit approval unavailable"},
		"files for a setting": {req: CommandRequest{Name: "model", Files: []string{"a.txt"}}, status: http.StatusBadRequest, want: "does not accept attachments"},
		"missing file":        {req: CommandRequest{Name: "autopilot", Files: []string{"missing.txt"}}, status: http.StatusBadRequest, want: "missing.txt"},
		"unknown upload":      {req: CommandRequest{Name: "autopilot", Attachments: []string{"unknown"}}, status: http.StatusBadRequest, want: "not an upload"},
		"no list": {req: CommandRequest{Name: "autopilot"}, status: http.StatusBadGateway, want: "could not list",
			before: func(_ *testing.T, _ *Manager, prov *agenttest.Provider, _ string) {
				prov.SetCommands(nil, errors.New("connection lost"))
			}},
		"does not open": {req: CommandRequest{Name: "autopilot"}, status: http.StatusBadGateway, want: "no agent",
			before: func(t *testing.T, m *Manager, prov *agenttest.Provider, id string) {
				_, err := m.Close(id)
				noErr(t, err)
				prov.SetOpenError(errors.New("no agent"))
			}},
		"stopping": {req: CommandRequest{Name: "autopilot"}, status: http.StatusServiceUnavailable, want: "shutting down",
			before: func(_ *testing.T, m *Manager, _ *agenttest.Provider, _ string) {
				m.mu.Lock()
				m.closed = true
				m.mu.Unlock()
			}},
		"settled": {req: CommandRequest{Name: "autopilot"}, status: http.StatusConflict, want: "settled",
			before: func(_ *testing.T, m *Manager, _ *agenttest.Provider, id string) {
				m.mu.Lock()
				m.sessions[id].stage = StageSettled
				m.mu.Unlock()
			}},
		"worktree set up": {req: CommandRequest{Name: "review", Arguments: "it"}, status: http.StatusConflict, want: errTurnRunning.Message,
			before: func(t *testing.T, m *Manager, _ *agenttest.Provider, id string) {
				setUp := func(run *worktreeSetup) {
					m.mu.Lock()
					defer m.mu.Unlock()
					m.sessions[id].folder.setup = run
				}
				setUp(&worktreeSetup{cancel: func() {}})
				t.Cleanup(func() { setUp(nil) })
			}},
		"upload gone": {req: CommandRequest{Name: "autopilot"}, status: http.StatusConflict, want: "no longer stored",
			before: func(t *testing.T, m *Manager, _ *agenttest.Provider, id string) {
				noErr(t, os.RemoveAll(m.taskUploadDir(id)))
			}},
		"deleted": {req: CommandRequest{Name: "autopilot"}, status: http.StatusNotFound, want: msgSessionNotFound,
			before: func(_ *testing.T, m *Manager, _ *agenttest.Provider, id string) {
				m.mu.Lock()
				m.sessions[id].removed = true
				m.mu.Unlock()
			}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, sum, conv, wrapped := commandManager(t)
			prov.SetCommands([]agentapi.Command{{Name: "autopilot"}, {Name: "review", InputRequired: true}, {Name: "model"}, {Name: "plan", DisabledReason: "Plan exit approval unavailable"}}, nil)
			var calls atomic.Int32
			wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
				calls.Add(1)
				return nil, nil
			}
			s := budgetSession(t, m, sum.ID)
			if name == "upload gone" {
				tc.req.Attachments = []string{mustUpload(t, m, sum.ID, "notes.txt", []byte("notes")).ID}
			}
			if tc.before != nil {
				tc.before(t, m, prov, sum.ID)
			}
			tc.req.RequestID = mustUUID(t)
			_, err := m.executeCommand(s, tc.req)
			if statusOf(err) != tc.status || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v (%d), want %q (%d)", err, statusOf(err), tc.want, tc.status)
			}
			if calls.Load() != 0 || len(conv.Sends()) != 0 || ran(m, sum.ID, tc.req.RequestID) {
				t.Fatalf("a refused command ran %d times, sent %v, outcome kept %t", calls.Load(), conv.Sends(), ran(m, sum.ID, tc.req.RequestID))
			}
		})
	}
}

// The owner's Stop that came after a command, but before its conversation was
// open again, is newer: the command does not run.
func TestCommandOlderThanAStopDoesNotRunInAReopenedConversation(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, _, _ := commandManager(t)
	_, err := m.Close(sum.ID)
	noErr(t, err)
	s := budgetSession(t, m, sum.ID)
	mark := m.stopMarkOf(s)
	m.mu.Lock()
	s.stop.seq++
	m.holdStopLocked(s)
	m.mu.Unlock()
	req := CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}
	s.op.Lock()
	_, err = m.executeCommandLocked(s, req, mark)
	s.op.Unlock()
	if !errors.Is(err, errStoppedFirst) || len(prov.Last().CommandRuns()) != 0 || ran(m, sum.ID, req.RequestID) {
		t.Fatalf("command = %v, runs %v", err, prov.Last().CommandRuns())
	}
}

// A conversation that takes no commands gets the command as a prompt, once,
// and the log tells it once.
func TestCommandOfAPromptOnlyConversationIsSentOnce(t *testing.T) {
	logs := catchLog(t)
	m, _, _, sum, conv, _ := commandManager(t)
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	s.conv = &struct{ agentapi.Conversation }{conv}
	m.mu.Unlock()
	req := CommandRequest{RequestID: mustUUID(t), Name: "review", Arguments: "the change"}
	for range 2 {
		if sub, err := m.Command(sum.ID, req); err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("command = %+v, %v", sub, err)
		}
	}
	if runs := conv.CommandRuns(); len(runs)+len(conv.Sends()) != 1 {
		t.Fatalf("sent %v and ran %v, want one of them", conv.Sends(), runs)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); !errors.Is(err, errTurnRunning) {
		t.Fatalf("during a turn = %v", err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.mu.Lock()
	s.budget.limit.Reached = true
	m.mu.Unlock()
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); !errors.Is(err, errBudgetReached) {
		t.Fatalf("at the budget = %v", err)
	}
	written(t, m)
	told := strings.Join(story(t, logs, sum.ID), "\n")
	if strings.Count(told, "command ran") != 1 || strings.Count(told, "command refused") != 2 || strings.Count(told, "command came again") != 1 {
		t.Fatalf("log:\n%s", told)
	}
}

// A command whose result cannot be saved keeps the uncertain outcome that was
// saved before it ran, so it is not run again.
func TestCommandWhoseResultCannotBeSavedIsNotRunAgain(t *testing.T) {
	t.Parallel()
	m, _, st, sum, _, wrapped := commandManager(t)
	var calls atomic.Int32
	free := func() {}
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		if calls.Add(1) == 1 {
			free = fillDisk(t, st)
		}
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	req := CommandRequest{RequestID: mustUUID(t), Name: "autopilot"}
	sub, err := m.Command(sum.ID, req)
	wantNoSpace(t, "the result", err)
	if statusOf(err) != http.StatusServiceUnavailable || sub.Status != SubmissionUncertain || sub.RequestID != req.RequestID {
		t.Fatalf("command = %+v, %v", sub, err)
	}
	free()
	if _, err := m.Command(sum.ID, req); err != nil || calls.Load() != 1 {
		t.Fatalf("again = %v, ran %d times", err, calls.Load())
	}
}
