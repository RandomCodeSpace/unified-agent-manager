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
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A Thread with a budget starts another only as the owner's exception on
// that launch card, which says the new Thread starts without a limit: Use
// subagents instead stays first, and the exception holds for that call. A
// reached budget refuses the call before any card, the Add project one too.
func TestCreateTaskFromABudgetedThreadIsTheOwnersException(t *testing.T) {
	t.Setenv("HOME", resolvedPath(t.TempDir()))
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	args := json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))
	for i, b := range []struct{ credits, quota float64 }{{20, 0}, {0, 80}} {
		if _, err := m.SetBudget(caller.ID, b.credits, b.quota); err != nil {
			t.Fatal(err)
		}
		opens := len(prov.Opens())
		res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("no-%d", i), Arguments: args}, launchSubagents)
		if len(card.Questions) != 1 || !slices.Equal(card.Questions[0].Choices, []string{launchSubagents, launchOutside}) ||
			!strings.Contains(card.Questions[0].Text, "This thread has a budget; the new thread starts without a limit, outside it.") {
			t.Fatalf("budget %+v: card = %+v, result %+v", b, card, res)
		}
		if !res.Failed || !strings.Contains(res.Text, "the owner did not start a new thread") {
			t.Fatalf("budget %+v: declined = %+v", b, res)
		}
		waitSpawns(t, m)
		if len(prov.Opens()) != opens {
			t.Fatalf("budget %+v: a declined call opened a conversation", b)
		}
		res, _ = launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("yes-%d", i), Arguments: args}, launchOutside)
		match := startedTask.FindStringSubmatch(res.Text)
		if res.Failed || match == nil {
			t.Fatalf("budget %+v: the owner's exception = %+v", b, res)
		}
		waitSpawns(t, m)
		if sum, err := m.Summary(match[1]); err != nil || sum.Budget != nil {
			t.Fatalf("budget %+v: started thread = %+v, %v", b, sum, err)
		}
	}

	// At a reached budget nothing is asked: a path in no Project gets no Add project card either.
	setSession(m, caller.ID, func(s *webSession) { s.budget = store.Budget{Credits: 20, Reached: true} })
	for i, a := range []string{string(args), `{"path":"~/elsewhere","prompt":"p"}`} {
		opens := len(prov.Opens())
		res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("reached-%d", i), Arguments: json.RawMessage(a)}, launchOutside)
		if !res.Failed || card.ID != "" || !strings.Contains(res.Text, "this thread reached its budget") {
			t.Fatalf("%s at a reached budget: result %+v, card %+v", a, res, card)
		}
		waitSpawns(t, m)
		if len(prov.Opens()) != opens {
			t.Fatalf("%s at a reached budget opened a conversation", a)
		}
	}
	for _, ix := range detail(t, m, caller.ID).Interactions {
		if strings.HasPrefix(ix.ToolCallID, "reached-") {
			t.Fatalf("a reached budget asked the owner: %+v", ix)
		}
	}
	if _, err := m.SetBudget(caller.ID, 0, 0); err != nil {
		t.Fatal(err)
	}

	// What happens to the budget while a card waits decides its answer:
	// Start thread was for a caller without one, and the exception is not
	// for a caller at its limit.
	for _, tc := range []struct {
		name, choice, want string
		before, meanwhile  store.Budget
	}{
		{"set", launchStart, "this thread got a budget while the owner was asked", store.Budget{}, store.Budget{Credits: 20}},
		{"reached", launchOutside, "this thread reached its budget", store.Budget{Credits: 20}, store.Budget{Credits: 20, Reached: true}},
	} {
		setSession(m, caller.ID, func(s *webSession) { s.budget = tc.before })
		done := make(chan agentapi.HostToolResult, 1)
		go func() {
			res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: createTaskToolName, CallID: "late-" + tc.name, Arguments: args})
			if err != nil {
				res = agentapi.HostToolResult{Text: err.Error(), Failed: true}
			}
			done <- res
		}()
		var card string
		waitUntil(t, "the launch card", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			for _, ix := range m.sessions[caller.ID].interactions {
				if ix.ToolCallID == "late-"+tc.name && ix.State == agentapi.InteractionPending {
					card = ix.ID
				}
			}
			return card != ""
		})
		setSession(m, caller.ID, func(s *webSession) { s.budget = tc.meanwhile })
		opens := len(prov.Opens())
		if _, err := m.Answer(caller.ID, card, agentapi.Answer{Answers: [][]string{{tc.choice}}}); err != nil {
			t.Fatal(err)
		}
		select {
		case res := <-done:
			if !res.Failed || !strings.Contains(res.Text, tc.want) {
				t.Fatalf("budget %s while the card waited: %+v", tc.name, res)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the call did not return")
		}
		waitSpawns(t, m)
		if len(prov.Opens()) != opens {
			t.Fatalf("budget %s while the card waited: a refused call opened a conversation", tc.name)
		}
	}

	setSession(m, caller.ID, func(s *webSession) { s.budget = store.Budget{} })
	if sum, _ := spawnOK(t, m, prov, conv, "free", string(args)); sum.Budget != nil {
		t.Fatalf("started thread = %+v", sum)
	}
}

func modeOf(t *testing.T, m *Manager, id string) string {
	t.Helper()
	sum, err := m.Summary(id)
	if err != nil {
		t.Fatal(err)
	}
	return sum.Mode
}

// A Thread that leaves Allow all takes the Threads it started along, to
// Safe: those that still have the mode they took from it, also after a
// restart. One whose mode the owner set keeps it.
func TestStartedThreadsFollowTheirCreatorOutOfYolo(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	if _, err := m.SetMode(caller.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	args := fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID)
	inherited, _ := spawnOK(t, m, prov, conv, "a", args)
	owned, _ := spawnOK(t, m, prov, conv, "b", args)
	kept, _ := spawnOK(t, m, prov, conv, "c", args)
	unknown, _ := spawnOK(t, m, prov, conv, "d", args)
	if inherited.Mode != "yolo" || owned.Mode != "yolo" || kept.Mode != "yolo" {
		t.Fatalf("started = %q %q %q", inherited.Mode, owned.Mode, kept.Mode)
	}
	// The owner sets one to Safe and back, and confirms Allow all on another.
	for _, mode := range []string{"safe", "yolo"} {
		if _, err := m.SetMode(owned.ID, mode); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := m.SetMode(kept.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	setSession(m, inherited.ID, func(s *webSession) { s.fuses = map[fuseKey]*fuseEntry{{}: {}} })
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	m = startManager(t, st, prov)
	setSession(m, inherited.ID, func(s *webSession) { s.fuses = map[fuseKey]*fuseEntry{{}: {}} })
	// A failed mode change left this one's runtime mode unknown; it follows too.
	setSession(m, unknown.ID, func(s *webSession) { s.modeUnknown = true })

	if _, err := m.SetMode(caller.ID, "safe"); err != nil {
		t.Fatal(err)
	}
	if got := []string{modeOf(t, m, inherited.ID), modeOf(t, m, owned.ID), modeOf(t, m, kept.ID)}; !slices.Equal(got, []string{"safe", "yolo", "yolo"}) {
		t.Fatalf("after the creator went Safe: modes = %q", got)
	}
	setSession(m, inherited.ID, func(s *webSession) {
		if s.fuses != nil || s.modeInherited {
			t.Errorf("followed thread: fuses %v, inherited %v", s.fuses, s.modeInherited)
		}
	})
	setSession(m, unknown.ID, func(s *webSession) {
		if s.mode != store.ModeSafe || !s.modeUnknown || s.modeInherited {
			t.Errorf("thread with an unknown mode: mode %q, unknown %v, inherited %v", s.mode, s.modeUnknown, s.modeInherited)
		}
	})
	// Back in Allow all the creator gives nothing back: the mode is taken at the start only.
	if _, err := m.SetMode(caller.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	if got := modeOf(t, m, inherited.ID); got != "safe" {
		t.Fatalf("mode after the creator returned to Allow all = %q", got)
	}
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range cfg.Sessions {
		if rec.Web != nil && rec.Web.ModeInherited {
			t.Fatalf("stored record %s still marks an inherited mode", rec.ID)
		}
	}
}

// Leaving Allow all for Assisted counts too.
func TestStartedThreadsFollowTheirCreatorIntoAssisted(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	caller, base := createTask(t, m, prov, "yolo")
	child, _ := spawnOK(t, m, prov, base, "a", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))
	attachModeSetter(m, caller.ID, base)
	if got, err := m.SetMode(caller.ID, "assisted"); err != nil || got.Mode != "assisted" {
		t.Fatalf("SetMode = %+v, %v", got, err)
	}
	if got := modeOf(t, m, child.ID); got != "safe" {
		t.Fatalf("started thread's mode = %q", got)
	}
}

// A creator that leaves Allow all while the Thread it starts is still being
// created gets that Thread in Safe, also when it is back in Allow all before
// the Thread is listed.
func TestThreadCreatedAfterItsCreatorLeftYoloStartsSafe(t *testing.T) {
	t.Parallel()
	for name, modes := range map[string][]string{"left": {"safe"}, "left and returned": {"safe", "yolo"}} {
		t.Run(name, func(t *testing.T) {
			prov := newScripted("fake")
			m := startManager(t, openTestStore(t), prov)
			caller, conv := createSession(t, m, prov.Provider)
			if _, err := m.SetMode(caller.ID, "yolo"); err != nil {
				t.Fatal(err)
			}
			m.mu.Lock()
			m.spawnWait = 10 * time.Millisecond
			m.mu.Unlock()
			release := blockSpawnOpens(prov)
			res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"later"}`, caller.ProjectID))})
			match := startedTask.FindStringSubmatch(res.Text)
			if res.Failed || match == nil {
				t.Fatalf("slow create = %+v", res)
			}
			for _, mode := range modes {
				if _, err := m.SetMode(caller.ID, mode); err != nil {
					t.Fatal(err)
				}
			}
			release <- nil
			waitSpawns(t, m)
			if got := modeOf(t, m, match[1]); got != "safe" {
				t.Fatalf("mode = %q", got)
			}
		})
	}
}

// A mode the owner set on a started Thread stays when its creator leaves
// Allow all, also when the change's reply was lost and the runtime's mode
// was read back.
func TestOwnersModeReadBackOnAStartedThreadStays(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	caller, base := createTask(t, m, prov, "yolo")
	child, childConv := spawnOK(t, m, prov, base, "a", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))
	attachModeSetter(m, child.ID, childConv).script(errors.New("the reply was lost"), nil, true)
	if got, err := m.SetMode(child.ID, "assisted"); err != nil || got.Mode != "assisted" {
		t.Fatalf("SetMode with a lost reply = %+v, %v", got, err)
	}
	if _, err := m.SetMode(caller.ID, "safe"); err != nil {
		t.Fatal(err)
	}
	if got := modeOf(t, m, child.ID); got != "assisted" {
		t.Fatalf("the owner's mode after the creator went Safe = %q", got)
	}
}

// A stop between the save of a creator that left Allow all and the save of
// the Thread it started leaves that Thread marked with the creator's mode:
// the next start takes it to Safe before anything runs, and saves that. A
// record without the mark keeps its mode.
func TestRestartTakesAMarkedThreadOutOfYoloWithItsCreator(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	if _, err := m.SetMode(caller.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	args := fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID)
	marked, _ := spawnOK(t, m, prov, conv, "a", args)
	legacy, _ := spawnOK(t, m, prov, conv, "b", args)
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := st.Update(func(cfg *store.Config) error {
		for key, rec := range cfg.Sessions {
			switch rec.ID {
			case caller.ID:
				rec.Mode = store.ModeSafe
			case legacy.ID:
				rec.Web.ModeInherited = false
			}
			cfg.Sessions[key] = rec
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m = startManager(t, st, prov)
	if got := []string{modeOf(t, m, marked.ID), modeOf(t, m, legacy.ID)}; !slices.Equal(got, []string{"safe", "yolo"}) {
		t.Fatalf("modes after the restart = %q", got)
	}
	cfg, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	if rec := cfg.Sessions[store.Key(prov.Name(), marked.ID)]; rec.Mode == store.ModeYolo || rec.Web == nil || rec.Web.ModeInherited {
		t.Fatalf("stored record after the restart = mode %q, web %+v", rec.Mode, rec.Web)
	}
}

// A routine's budget starts with every run's Thread, and is stored, edited
// and removed.
func TestRoutineBudgetStartsEachRunsThread(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Usage = true
	prov := agenttest.NewProvider("fake", caps)
	prov.SetModels(routineModels, nil)
	prov.SetQuota([]agentapi.Quota{premium(600)}, nil) // 40% used
	st := openTestStore(t)
	m := startManager(t, st, prov)
	project := addProject(t, m, t.TempDir())
	in := hourly("Capped")
	in.Mode = ptr("safe")
	for _, bad := range []string{`{"credits":-1}`, fmt.Sprintf(`{"credits":%d}`, maxBudgetCredits+1), `{"quota_percent":101}`} {
		if _, err := m.CreateRoutine(project, withBudget(t, in, bad)); statusOf(err) != http.StatusBadRequest {
			t.Errorf("budget %s: err = %v, want 400", bad, err)
		}
	}
	// Only the limits are taken.
	r := mustRoutine(t, m, project, withBudget(t, in, `{"credits":5,"quota_percent":80,"from":3,"reached":true}`))
	want := store.Budget{Credits: 5, QuotaPercent: 80}
	if r.Budget == nil || *r.Budget != want {
		t.Fatalf("created budget = %+v", r.Budget)
	}
	run := runNow(t, m, project, r.ID)
	sum, err := m.Summary(run.TaskID)
	if err != nil {
		t.Fatal(err)
	}
	if b := sum.Budget; b == nil || b.Credits != 5 || b.QuotaPercent != 80 || b.Spent != 0 || b.Reached {
		t.Fatalf("the run's thread budget = %+v", b)
	}
	if stats := m.uamStats(); slices.Contains(stats, SessionStat{"uam.routine_runs_project_folder_no_budget", "1"}) {
		t.Fatalf("stats = %v", stats)
	}
	if sends := taskConv(t, prov, sum.ID).Sends(); !slices.Equal(sends, []string{"check the dependencies"}) {
		t.Fatalf("sends = %q", sends)
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	if b := cfg.WebRoutines[r.ID].Budget; b == nil || *b != want {
		t.Fatalf("stored routine budget = %+v", b)
	}
	if rec := cfg.Sessions[store.Key(prov.Name(), sum.ID)]; rec.Web == nil || rec.Web.Budget == nil || rec.Web.Budget.Credits != 5 || rec.Web.Budget.QuotaPercent != 80 {
		t.Fatalf("stored thread budget = %+v", rec.Web)
	}
	m = startManager(t, st, prov)
	paused, err := m.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(false)})
	if err != nil || paused.Budget == nil || *paused.Budget != want {
		t.Fatalf("after a restart and a pause: %+v, %v", paused.Budget, err)
	}
	// An edit changes the limits it gives: one left out is kept, zero removes it.
	for _, step := range []struct {
		body string
		want *store.Budget
	}{
		{`{"credits":2}`, &store.Budget{Credits: 2, QuotaPercent: 80}},
		{`{}`, &store.Budget{Credits: 2, QuotaPercent: 80}},
		{`{"credits":0}`, &store.Budget{QuotaPercent: 80}},
		{`{"credits":3,"quota_percent":0}`, &store.Budget{Credits: 3}},
		{`{"credits":0,"quota_percent":0}`, nil},
	} {
		got, err := m.UpdateRoutine(r.ID, withBudget(t, RoutineInput{}, step.body))
		if err != nil || (got.Budget == nil) != (step.want == nil) || got.Budget != nil && *got.Budget != *step.want {
			t.Fatalf("after the edit %s: budget %+v, %v; want %+v", step.body, got.Budget, err, step.want)
		}
	}
}

// withBudget is in with the budget of a request body.
func withBudget(t *testing.T, in RoutineInput, budget string) RoutineInput {
	t.Helper()
	var body RoutineInput
	if err := json.Unmarshal([]byte(`{"budget":`+budget+`}`), &body); err != nil {
		t.Fatal(err)
	}
	in.Budget = body.Budget
	return in
}

// A run's Thread wraps up at the routine's credit budget like one the owner
// set; a run whose quota budget the account is already past sends no first
// message, so no model call is made, and the run fails.
func TestRoutineBudgetLimitsItsRun(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Usage = true
	prov := agenttest.NewProvider("fake", caps)
	prov.SetModels(routineModels, nil)
	prov.SetQuota([]agentapi.Quota{premium(600)}, nil) // 40% used
	m := startManager(t, openTestStore(t), prov)
	m.refreshQuota()
	project := addProject(t, m, t.TempDir())
	in := hourly("Capped")
	in.Mode = ptr("safe")
	first := runNow(t, m, project, mustRoutine(t, m, project, withBudget(t, in, `{"credits":5}`)).ID)
	conv := taskConv(t, prov, first.TaskID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	reportUnits(conv, 5)
	wrapping(t, m, conv, first.TaskID)

	prov.SetQuota([]agentapi.Quota{premium(1260)}, nil) // 84% used
	m.refreshQuota()
	in = hourly("Quota capped")
	in.Mode = ptr("safe")
	r := mustRoutine(t, m, project, withBudget(t, in, `{"quota_percent":80}`))
	second := runNow(t, m, project, r.ID)
	sum, err := m.Summary(second.TaskID)
	if err != nil {
		t.Fatal(err)
	}
	if sends := taskConv(t, prov, sum.ID).Sends(); sum.Budget == nil || !sum.Budget.Reached || len(sends) != 0 {
		t.Fatalf("thread past the quota = %+v, sends %q", sum.Budget, sends)
	}
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.ID != second.ID || got.Outcome != RunFailed {
		t.Fatalf("run = %+v", got)
	}
}

// A run with a quota limit is admitted on a current reading of the account:
// when the cached one is stale it is read again, and without a reading the
// run does not start and says why.
func TestRoutineQuotaLimitNeedsACurrentReading(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Usage = true
	prov := agenttest.NewProvider("fake", caps)
	prov.SetModels(routineModels, nil)
	prov.SetQuota([]agentapi.Quota{premium(600)}, nil) // 40% used
	m := startManager(t, openTestStore(t), prov)
	m.refreshQuota()
	project := addProject(t, m, t.TempDir())
	in := hourly("Quota capped")
	in.Mode = ptr("safe")
	r := mustRoutine(t, m, project, withBudget(t, in, `{"quota_percent":80}`))

	// The last read failed: the cached 40% is stale, and so is the next read.
	prov.SetQuota(nil, errors.New("offline"))
	m.refreshQuota()
	opens := len(prov.Opens())
	run := runNow(t, m, project, r.ID)
	if run.TaskID != "" || run.Outcome != RunFailed || !strings.Contains(run.Reason, "the account quota could not be read") || len(prov.Opens()) != opens {
		t.Fatalf("run without a reading = %+v, opens %d", run, len(prov.Opens())-opens)
	}

	// A read that gives no share used is no reading.
	prov.SetQuota([]agentapi.Quota{}, nil)
	m.refreshQuota()
	run = runNow(t, m, project, r.ID)
	if run.TaskID != "" || run.Outcome != RunFailed || len(prov.Opens()) != opens {
		t.Fatalf("run on an empty reading = %+v, opens %d", run, len(prov.Opens())-opens)
	}

	// A read that began before a later one finished does not replace it.
	prov.SetQuota([]agentapi.Quota{premium(1260)}, nil) // 84% used
	m.refreshQuota()
	m.mu.Lock()
	m.quota[prov.Name()].from = m.now().Add(time.Second)
	m.mu.Unlock()
	prov.SetQuota([]agentapi.Quota{premium(600)}, nil) // 40% used
	m.refreshQuota()
	m.mu.Lock()
	used, _ := m.quotaUsedLocked(prov.Name())
	m.mu.Unlock()
	if used < 80 {
		t.Fatalf("an older read replaced a newer one: %.0f%% used", used)
	}
	m.mu.Lock()
	m.quota[prov.Name()] = &quotaCache{quotas: []Quota{{Type: "premium", RemainingPercent: 60}}, stale: true}
	m.mu.Unlock()

	// The account is past the limit now; the cache still holds the stale 40%.
	prov.SetQuota([]agentapi.Quota{premium(1260)}, nil) // 84% used
	run = runNow(t, m, project, r.ID)
	sum, err := m.Summary(run.TaskID)
	if err != nil {
		t.Fatalf("run on a reading made now = %+v, %v", run, err)
	}
	if sends := taskConv(t, prov, sum.ID).Sends(); sum.Budget == nil || !sum.Budget.Reached || len(sends) != 0 {
		t.Fatalf("thread past the quota read now = %+v, sends %q", sum.Budget, sends)
	}
}

// A send admitted under the budget that then waited, here a queued prompt
// behind a git action in its folder, starts no turn once the budget is
// reached meanwhile: nothing is sent, and the prompt is back in the queue.
func TestSendThatWaitedStartsNoTurnPastAReachedBudget(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeQueue, SubmissionQueued)
	hold := make(chan struct{})
	m.mu.Lock()
	s := m.sessions[sum.ID]
	dir := realPath(s.workdir)
	m.gitWrites = map[string]chan struct{}{dir: hold}
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	sending := func(want bool) func() bool {
		return func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return (s.queueSending != nil) == want
		}
	}
	waitUntil(t, "the queued prompt is taken for sending", sending(true))
	m.mu.Lock()
	s.budget = store.Budget{Credits: 1, Reached: true}
	delete(m.gitWrites, dir)
	close(hold)
	m.mu.Unlock()
	waitUntil(t, "the send returns", sending(false))
	if d := detail(t, m, sum.ID); len(conv.Sends()) != 1 || queueTexts(d) != "B" || d.State == StateWorking {
		t.Fatalf("past the reached budget: sends %q, queue %q, state %q", conv.Sends(), queueTexts(d), d.State)
	}
}

// At a reached budget an aside and a follow-up to a subagent are refused
// before the provider is called, as a send is.
func TestBudgetReachedRefusesAsidesAndSubagentFollowUps(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := idleSubagent(t, m, prov)
	asker := attachAsideAsker(m, sum.ID, conv)
	reached := func(err error) bool {
		var coded *Error
		return errors.As(err, &coded) && coded.Code == "budget_reached" && coded.Status == http.StatusConflict
	}
	setSession(m, sum.ID, func(s *webSession) { s.budget = store.Budget{Credits: 1, Reached: true} })
	if _, err := m.AskAside(t.Context(), sum.ID, "what is left?", ""); !reached(err) {
		t.Fatalf("aside at the budget = %v", err)
	}
	if _, err := m.PromptSubagent(sum.ID, "target", "carry on", mustUUID(t)); !reached(err) {
		t.Fatalf("subagent follow-up at the budget = %v", err)
	}
	if len(asker.asked()) != 0 || len(conv.SubagentPrompts()) != 0 {
		t.Fatalf("a refusal reached the provider: asides %q, follow-ups %v", asker.asked(), conv.SubagentPrompts())
	}
	// A budget with room refuses neither.
	setSession(m, sum.ID, func(s *webSession) { s.budget = store.Budget{Credits: 1} })
	if _, err := m.AskAside(t.Context(), sum.ID, "what is left?", ""); err != nil {
		t.Fatalf("aside under the budget = %v", err)
	}
	if sub, err := m.PromptSubagent(sum.ID, "target", "carry on", mustUUID(t)); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("subagent follow-up under the budget = %+v, %v", sub, err)
	}
}
