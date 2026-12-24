package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

var assistedCaps = func() agentapi.Capabilities { c := allCaps; c.AssistedPermissions = true; return c }()

func assistedProvider(models ...string) *agenttest.Provider {
	prov := agenttest.NewProvider("fake", assistedCaps)
	var list []agentapi.Model
	for _, id := range models {
		list = append(list, agentapi.Model{ID: id, Name: id})
	}
	prov.SetModels(list, nil)
	return prov
}

func assistedManager(t *testing.T) (*Manager, *agenttest.Provider, *store.Store) {
	t.Helper()
	prov := assistedProvider("gpt-6-luna", "other")
	st := openTestStore(t)
	return startManager(t, st, prov), prov, st
}

// modeConversation models the runtime's permission mode: a change applies
// unless err is set, and also with it when applyOnError (a lost reply);
// readErr fails reading it back.
type modeConversation struct {
	*agenttest.Conversation
	mu           sync.Mutex
	sets         []string
	err, readErr error
	applyOnError bool
	on           bool
}

func (c *modeConversation) SetAssistedPermissions(_ context.Context, approvalModel string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sets = append(c.sets, approvalModel)
	if c.err == nil || c.applyOnError {
		c.on = approvalModel != ""
	}
	return c.err
}

func (c *modeConversation) AssistedPermissionsOn(context.Context) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.on, c.readErr
}

func (c *modeConversation) script(err, readErr error, applyOnError bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.err, c.readErr, c.applyOnError = err, readErr, applyOnError
}

func (c *modeConversation) calls() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.sets...)
}

func attachModeSetter(m *Manager, id string, base *agenttest.Conversation) *modeConversation {
	c := &modeConversation{Conversation: base}
	m.mu.Lock()
	m.sessions[id].conv = c
	m.mu.Unlock()
	return c
}

func reviewed(id, recommendation, model string) agentapi.Interaction {
	ix := onceRequest(id, "")
	ix.Assisted = agentapi.AssistedReview{Recommendation: recommendation, Model: model, Reason: "writes one file in the workspace"}
	if recommendation == "approve" {
		ix.Assisted.Accept = "once"
	}
	return ix
}

func TestAssistedModeIsOptInAndOpensWithItsReviewer(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	safe, _ := createTask(t, m, prov, "")
	if safe.Mode != "safe" || prov.Opens()[0].AssistedApprovalModel != "" {
		t.Fatalf("default Task = %q, reviewer %q", safe.Mode, prov.Opens()[0].AssistedApprovalModel)
	}
	assisted, _ := createTask(t, m, prov, "assisted")
	if assisted.Mode != "assisted" || prov.Opens()[1].AssistedApprovalModel != "gpt-6-luna" {
		t.Fatalf("assisted Task = %q, reviewer %q", assisted.Mode, prov.Opens()[1].AssistedApprovalModel)
	}
}

func TestAssistedModeRefusesUnsupportedConfigurations(t *testing.T) {
	t.Parallel()
	for name, prov := range map[string]*agenttest.Provider{
		"no capability": func() *agenttest.Provider {
			p := agenttest.NewProvider("fake", allCaps)
			p.SetModels([]agentapi.Model{{ID: "gpt-6-luna"}}, nil)
			return p
		}(),
		"no reviewer model": assistedProvider("gpt-5.5", "other"),
	} {
		t.Run(name, func(t *testing.T) {
			m := startManager(t, openTestStore(t), prov)
			project := addProject(t, m, t.TempDir())
			if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Mode: "assisted"}); statusOf(err) != http.StatusConflict {
				t.Fatalf("create assisted = %v, want 409", err)
			}
			if len(prov.Opens()) != 0 {
				t.Fatal("a refused mode reached the provider")
			}
			sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := m.SetMode(sum.ID, "assisted"); statusOf(err) != http.StatusConflict {
				t.Fatalf("switch to assisted = %v, want 409", err)
			}
			if d := detail(t, m, sum.ID); d.Mode != "safe" {
				t.Fatalf("refused switch changed the mode to %q", d.Mode)
			}
		})
	}
}

func TestAssistedReviewAllowsOnlyItsOwnApproval(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, conv := createTask(t, m, prov, "assisted")
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")

	conv.EmitInteraction(reviewed("ok", "approve", "gpt-6-luna"))
	waitUntil(t, "assisted approval", func() bool {
		ix := interactionOf(t, m, sum.ID, "ok")
		return ix.State == agentapi.InteractionAnswered && ix.Resolution == assistedResolution
	})
	if got := responded(conv); got != "ok=once" || !conv.Responds()[0].Answer.Auto || !conv.Responds()[0].Answer.Assisted {
		t.Fatalf("responds = %s %+v", got, conv.Responds())
	}
	conv.EmitInteraction(reviewed("other-reviewer", "approve", "gpt-5.5")) // the runtime default, not the chosen reviewer
	conv.EmitInteraction(reviewed("asks", "requireApproval", "gpt-6-luna"))
	conv.EmitInteraction(reviewed("failed", "error", ""))
	conv.EmitInteraction(onceRequest("unreviewed", ""))
	managed := reviewed("managed", "approve", "gpt-6-luna")
	managed.Assisted.Accept = "" // a person must decide, also where Allow all may
	conv.EmitInteraction(managed)
	time.Sleep(30 * time.Millisecond)
	for _, id := range []string{"other-reviewer", "asks", "failed", "unreviewed", "managed"} {
		if ix := interactionOf(t, m, sum.ID, id); ix.State != agentapi.InteractionPending || ix.Auto {
			t.Fatalf("%s = %+v, want waiting for the user", id, ix)
		}
	}
	if ix := interactionOf(t, m, sum.ID, "asks"); ix.Assisted.Recommendation != "requireApproval" || ix.Assisted.Reason == "" {
		t.Fatalf("review not shown with the request: %+v", ix.Assisted)
	}
	if got := responded(conv); got != "ok=once" {
		t.Fatalf("responds = %s", got)
	}

	// A Safe Task never acts on a review.
	safe, safeConv := createTask(t, m, prov, "safe")
	safeConv.EmitInteraction(reviewed("p", "approve", "gpt-6-luna"))
	time.Sleep(30 * time.Millisecond)
	if ix := interactionOf(t, m, safe.ID, "p"); ix.State != agentapi.InteractionPending || len(safeConv.Responds()) != 0 {
		t.Fatalf("safe Task acted on a review: %+v", ix)
	}
}

// A request to leave the sandbox is one more request in Allow all. Assisted
// leaves it to the owner and says so, also after an approving review, unless
// the provider's policy lets uam act on that review.
func TestEachModeDecidesAboutLeavingTheSandbox(t *testing.T) {
	t.Parallel()
	leaves := func(id string, accept bool) agentapi.Interaction {
		ix := reviewed(id, "approve", "gpt-6-luna")
		ix.LeavesSandbox = true
		if !accept {
			ix.Assisted.Accept = ""
		}
		return ix
	}
	m, prov, _ := assistedManager(t)
	for mode, tc := range map[string]struct{ held, accepted, hold string }{
		"yolo":     {yoloResolution, yoloResolution, ""},
		"assisted": {"", assistedResolution, sandboxHold},
		"safe":     {"", "", ""},
	} {
		sum, conv := createTask(t, m, prov, mode)
		conv.EmitInteraction(leaves("held", false))
		conv.EmitInteraction(leaves("accepted", true))
		for id, want := range map[string]string{"held": tc.held, "accepted": tc.accepted} {
			if want == "" {
				time.Sleep(30 * time.Millisecond)
			} else {
				waitUntil(t, mode+" answer", func() bool { return interactionOf(t, m, sum.ID, id).State == agentapi.InteractionAnswered })
			}
			ix := interactionOf(t, m, sum.ID, id)
			if ix.Resolution != want || (ix.State == agentapi.InteractionPending) != (want == "") {
				t.Errorf("%s: %s = %+v, want %q", mode, id, ix, want)
			}
			if hold := map[string]string{"held": tc.hold}[id]; ix.Hold != hold {
				t.Errorf("%s: %s is held because %q, want %q", mode, id, ix.Hold, hold)
			}
		}
	}
}

func TestSetModeAssistedChangesTheOpenConversationFirst(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, base := createTask(t, m, prov, "safe")
	c := attachModeSetter(m, sum.ID, base)
	if got, err := m.SetMode(sum.ID, "assisted"); err != nil || got.Mode != "assisted" {
		t.Fatalf("to assisted = %+v, %v", got.Mode, err)
	}
	if got, err := m.SetMode(sum.ID, "yolo"); err != nil || got.Mode != "yolo" {
		t.Fatalf("to yolo = %+v, %v", got.Mode, err)
	}
	if _, err := m.SetMode(sum.ID, "safe"); err != nil {
		t.Fatal(err)
	}
	if got := c.calls(); len(got) != 2 || got[0] != "gpt-6-luna" || got[1] != "" {
		t.Fatalf("setter calls = %q", got)
	}
	for _, tc := range []struct {
		err    error
		status int
	}{{errors.New("runtime refused"), http.StatusBadGateway}, {agentapi.ErrUnsupported, http.StatusConflict}} {
		c.script(tc.err, nil, false)
		if _, err := m.SetMode(sum.ID, "assisted"); statusOf(err) != tc.status {
			t.Fatalf("refused switch = %v, want %d", err, tc.status)
		}
		if d := detail(t, m, sum.ID); d.Mode != "safe" {
			t.Fatalf("runtime refusal recorded mode %q", d.Mode)
		}
	}
	// Without the setter the open conversation cannot change: refused, not recorded.
	m.mu.Lock()
	m.sessions[sum.ID].conv = base
	m.mu.Unlock()
	if _, err := m.SetMode(sum.ID, "assisted"); statusOf(err) != http.StatusConflict || detail(t, m, sum.ID).Mode != "safe" {
		t.Fatalf("switch without setter = %v", err)
	}
}

func TestAssistedModeOnAClosedTaskAppliesAtReopen(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, _ := createTask(t, m, prov, "safe")
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := m.SetMode(sum.ID, "assisted"); err != nil || got.Mode != "assisted" {
		t.Fatalf("closed switch = %+v %v", got.Mode, err)
	}
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	if opens := prov.Opens(); len(opens) != 2 || opens[1].AssistedApprovalModel != "gpt-6-luna" {
		t.Fatalf("reopen reviewer = %q", opens[len(opens)-1].AssistedApprovalModel)
	}
}

func TestAssistedModeSurvivesARestartAndRefusesAMissingReviewer(t *testing.T) {
	t.Parallel()
	m, prov, st := assistedManager(t)
	sum, _ := createTask(t, m, prov, "assisted")
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if rec, _ := loadRecord(t, st, "fake", sum.ID); rec.Mode != store.ModeAssisted {
		t.Fatalf("stored mode = %q", rec.Mode)
	}
	prov2 := assistedProvider("gpt-6-luna")
	prov2.AddConversation(sum.ConversationID, nil)
	m2 := startManager(t, st, prov2)
	if d := detail(t, m2, sum.ID); d.Mode != "assisted" {
		t.Fatalf("mode after restart = %q", d.Mode)
	}
	if err := m2.View(context.Background(), sum.ID); err != nil {
		t.Fatal(err)
	}
	if opens := prov2.Opens(); len(opens) != 1 || opens[0].AssistedApprovalModel != "gpt-6-luna" {
		t.Fatalf("reopen = %+v", opens)
	}
	if err := m2.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}

	// The reviewer is no longer offered: the Task does not open under another one.
	prov3 := assistedProvider("other")
	prov3.AddConversation(sum.ConversationID, nil)
	m3 := startManager(t, st, prov3)
	if err := m3.View(context.Background(), sum.ID); err != nil || len(prov3.Opens()) != 0 {
		t.Fatalf("reopen without the reviewer = %v, opens %d", err, len(prov3.Opens()))
	}
	if d := detail(t, m3, sum.ID); d.Mode != "assisted" || d.State != StateFailed {
		t.Fatalf("after refused reopen = %q %q", d.Mode, d.State)
	}
}

type assistedCommands struct {
	*typedConversation
	sets atomic.Int32
}

func (c *assistedCommands) SetAssistedPermissions(context.Context, string) error {
	c.sets.Add(1)
	return nil
}

func (c *assistedCommands) AssistedPermissionsOn(context.Context) (bool, error) {
	return false, errors.New("not read back here")
}

// /allow-all runs with the Task's op lock held; leaving assisted from it must
// not take that lock again.
func TestPermissionCommandLeavesAssistedWithoutDeadlock(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider(agentapi.ProviderCopilot, assistedCaps)
	prov.SetModels([]agentapi.Model{{ID: "gpt-6-luna", Name: "gpt-6-luna"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	sum, conv := createSession(t, m, prov)
	c := &assistedCommands{typedConversation: &typedConversation{Conversation: conv}}
	m.mu.Lock()
	m.sessions[sum.ID].conv = c
	m.mu.Unlock()
	prov.SetCommands([]agentapi.Command{{Name: "allow-all", Aliases: []string{"yolo"}, AllowDuringTurn: true}}, nil)
	if _, err := m.SetMode(sum.ID, "assisted"); err != nil {
		t.Fatal(err)
	}
	req := CommandRequest{RequestID: mustUUID(t), Name: "allow-all"}
	done := make(chan error, 1)
	go func() {
		_, err := m.Command(sum.ID, req)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("/allow-all on an assisted Task never returned")
	}
	if d := detail(t, m, sum.ID); d.Mode != "yolo" || c.sets.Load() != 2 {
		t.Fatalf("mode = %q, runtime changes = %d", d.Mode, c.sets.Load())
	}
}

// /permissions takes every choice its picker offers, assisted included, and a
// refused argument names all the accepted ones.
func TestPermissionsCommandSetsAssisted(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider(agentapi.ProviderCopilot, assistedCaps)
	prov.SetModels([]agentapi.Model{{ID: "gpt-6-luna", Name: "gpt-6-luna"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	sum, conv := createSession(t, m, prov)
	c := &assistedCommands{typedConversation: &typedConversation{Conversation: conv}}
	m.mu.Lock()
	m.sessions[sum.ID].conv = c
	m.mu.Unlock()
	prov.SetCommands([]agentapi.Command{{Name: "permissions", AllowDuringTurn: true}}, nil)
	sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "permissions", Arguments: "assisted"})
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/permissions assisted = %+v %v", sub, err)
	}
	if d := detail(t, m, sum.ID); d.Mode != "assisted" || c.sets.Load() != 1 {
		t.Fatalf("mode = %q, runtime changes = %d", d.Mode, c.sets.Load())
	}
	sub, err = m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "permissions", Arguments: "sometimes"})
	if err != nil || sub.Status != SubmissionRejected || sub.Error != "supported permission arguments: on, allow-all, off, default, assisted, show" {
		t.Fatalf("/permissions sometimes = %+v %v", sub, err)
	}
}

// /permissions assisted where Assisted is unavailable, as when signed out,
// returns setMode's refusal and leaves the mode and the runtime alone.
func TestPermissionsCommandRefusesUnavailableAssisted(t *testing.T) {
	t.Parallel()
	caps := assistedCaps
	caps.AssistedUnavailable = "signed out"
	prov := agenttest.NewProvider(agentapi.ProviderCopilot, caps)
	prov.SetModels([]agentapi.Model{{ID: "gpt-6-luna", Name: "gpt-6-luna"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	sum, conv := createSession(t, m, prov)
	c := &assistedCommands{typedConversation: &typedConversation{Conversation: conv}}
	m.mu.Lock()
	m.sessions[sum.ID].conv = c
	m.mu.Unlock()
	before := detail(t, m, sum.ID).Mode
	prov.SetCommands([]agentapi.Command{{Name: "permissions", AllowDuringTurn: true}}, nil)
	sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "permissions", Arguments: "assisted"})
	if err != nil || sub.Status != SubmissionRejected || !strings.Contains(sub.Error, "Assisted is unavailable: signed out") {
		t.Fatalf("/permissions assisted = %+v %v", sub, err)
	}
	if d := detail(t, m, sum.ID); d.Mode != before || before == "assisted" || c.sets.Load() != 0 {
		t.Fatalf("mode = %q (was %q), runtime changes = %d", d.Mode, before, c.sets.Load())
	}
}

type blockingModeConversation struct {
	*agenttest.Conversation
	entered, release chan struct{}
	err              error
}

// AssistedPermissionsOn: a refused switch off leaves the runtime assisted.
func (c *blockingModeConversation) AssistedPermissionsOn(context.Context) (bool, error) {
	return true, nil
}

func (c *blockingModeConversation) SetAssistedPermissions(_ context.Context, approvalModel string) error {
	if approvalModel != "" {
		return nil
	}
	c.entered <- struct{}{}
	<-c.release
	return c.err
}

// While the runtime leaves assisted, an approving review no longer allows a
// request: the user switched to Safe. A refused switch hands it back.
func TestLeavingAssistedStopsReviewApprovalsFirst(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, base := createTask(t, m, prov, "assisted")
	c := &blockingModeConversation{Conversation: base, entered: make(chan struct{}), release: make(chan struct{})}
	m.mu.Lock()
	m.sessions[sum.ID].conv = c
	m.mu.Unlock()
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	base.EmitTurn(agentapi.TurnWorking, "")

	leave := func(review string) error {
		done := make(chan error, 1)
		go func() {
			_, err := m.SetMode(sum.ID, "safe")
			done <- err
		}()
		<-c.entered
		base.EmitInteraction(reviewed(review, "approve", "gpt-6-luna"))
		time.Sleep(30 * time.Millisecond)
		if ix := interactionOf(t, m, sum.ID, review); ix.State != agentapi.InteractionPending || ix.Auto {
			t.Fatalf("%s during the switch = %+v, want waiting for the user", review, ix)
		}
		c.release <- struct{}{}
		return <-done
	}
	c.err = errors.New("runtime refused")
	if err := leave("refused"); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("refused switch = %v", err)
	}
	waitUntil(t, "approval handed back", func() bool {
		return interactionOf(t, m, sum.ID, "refused").Resolution == assistedResolution
	})
	c.err = nil
	if err := leave("switching"); err != nil {
		t.Fatal(err)
	}
	if d := detail(t, m, sum.ID); d.Mode != "safe" || responded(base) != "refused=once" {
		t.Fatalf("mode %q, responds %s", d.Mode, responded(base))
	}
}

// Assisted is a per-Task opt-in: the store keeps only safe or yolo for Task
// defaults and routines and drops anything else on load.
// Routines refuse Assisted: nobody watches a run. Task defaults take it.
func TestAssistedIsRefusedForRoutinesAndKeptInTaskDefaults(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	in := hourly("Reviewed")
	in.Mode = ptr("assisted")
	if _, err := m.features.routines.Create(project, in, nil); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("assisted routine = %v, want 400", err)
	}
	r := mustRoutine(t, m, project, hourly("Plain"))
	if _, err := m.features.routines.Update(r.ID, routines.Input{Mode: ptr("assisted")}, nil); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("routine to assisted = %v, want 400", err)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: "fake", Model: "m1", Mode: "auto"}}); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("unknown Task defaults mode = %v, want 400", err)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: "fake", Model: "m1", Mode: "assisted"}}); err != nil {
		t.Fatalf("assisted Task defaults = %v", err)
	}
	cfg, err := st.Load()
	if err != nil || len(cfg.WebRoutines) != 1 || cfg.WebRoutines[r.ID].Mode != store.ModeYolo || cfg.WebSettings.TaskDefaults.Mode != "assisted" {
		t.Fatalf("stored routines = %+v, defaults %+v, %v", cfg.WebRoutines, cfg.WebSettings.TaskDefaults, err)
	}
}

// An import takes an Assisted default only where the provider offers it, with
// its reviewer; elsewhere it imports in Safe, never Allow all. The provider
// list says why Assisted is missing before any Task asks for it.
func TestAssistedDefaultFallsBackToSafe(t *testing.T) {
	t.Parallel()
	caps := assistedCaps
	caps.Import = true
	for name, tc := range map[string]struct {
		caps   agentapi.Capabilities
		models []string
		mode   string
		why    string
	}{
		"offered":           {caps, []string{"gpt-6-luna", "m1"}, "assisted", ""},
		"no reviewer model": {caps, []string{"m1"}, "safe", "gpt-6-luna reviewer model"},
		"refused": {func() agentapi.Capabilities {
			c := caps
			c.AssistedPermissions, c.AssistedUnavailable = false, "policy"
			return c
		}(), []string{"gpt-6-luna", "m1"}, "safe", "policy"},
		"no capability": {func() agentapi.Capabilities { c := caps; c.AssistedPermissions = false; return c }(), []string{"gpt-6-luna", "m1"}, "safe", ""},
	} {
		t.Run(name, func(t *testing.T) {
			prov := agenttest.NewProvider("fake", tc.caps)
			var list []agentapi.Model
			for _, id := range tc.models {
				list = append(list, agentapi.Model{ID: id, Name: id})
			}
			prov.SetModels(list, nil)
			m := startManager(t, openTestStore(t), prov)
			p, err := m.AddProject(t.TempDir(), "")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: "fake", Model: "m1", Mode: "assisted"}}); err != nil {
				t.Fatal(err)
			}
			if got := providerCaps(m, "fake").AssistedUnavailable; tc.why == "" && got != "" || !strings.Contains(got, tc.why) {
				t.Fatalf("assisted unavailable = %q, want %q", got, tc.why)
			}
			prov.SetPrevious([]agentapi.PreviousConversation{{ID: prevA, Title: "earlier"}}, nil)
			prov.SetHistory(prevA, agentapi.History{Model: "m1"})
			sum, err := m.Import(context.Background(), p.ID, prevA)
			if err != nil || sum.Mode != tc.mode {
				t.Fatalf("imported mode = %q, %v, want %q", sum.Mode, err, tc.mode)
			}
		})
	}
}

// A failed or timed-out change may still have applied: the runtime's mode is
// read back and adopted, and the change succeeds if it took.
func TestFailedModeChangeAdoptsTheModeReadBack(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, base := createTask(t, m, prov, "safe")
	c := attachModeSetter(m, sum.ID, base)

	c.script(errors.New("reply lost"), nil, true)
	if got, err := m.SetMode(sum.ID, "assisted"); err != nil || got.Mode != "assisted" || got.ModeUnknown {
		t.Fatalf("applied despite the error = %+v, %v", got, err)
	}
	c.script(context.DeadlineExceeded, nil, false)
	if _, err := m.SetMode(sum.ID, "safe"); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("timed-out switch = %v", err)
	}
	if d := detail(t, m, sum.ID); d.Mode != "assisted" || d.ModeUnknown {
		t.Fatalf("after a timed-out switch the runtime still reviews: %q unknown %v", d.Mode, d.ModeUnknown)
	}
	c.script(context.DeadlineExceeded, nil, true)
	if got, err := m.SetMode(sum.ID, "yolo"); err != nil || got.Mode != "yolo" || got.ModeUnknown {
		t.Fatalf("timed out but applied = %+v, %v", got, err)
	}
}

func TestFailedAssistedRetryFromUnknownFallsBackToSafe(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, base := createTask(t, m, prov, "yolo")
	c := attachModeSetter(m, sum.ID, base)
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	base.EmitTurn(agentapi.TurnWorking, "")

	c.script(context.DeadlineExceeded, errors.New("unreadable"), false)
	if _, err := m.SetMode(sum.ID, "assisted"); statusOf(err) != http.StatusBadGateway || !detail(t, m, sum.ID).ModeUnknown {
		t.Fatalf("unconfirmed switch = %v", err)
	}
	base.EmitInteraction(onceRequest("plain", ""))
	c.script(context.DeadlineExceeded, nil, false)
	if _, err := m.SetMode(sum.ID, "assisted"); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("failed retry = %v", err)
	}
	if d := detail(t, m, sum.ID); d.Mode != "safe" || d.ModeUnknown {
		t.Errorf("after retry: mode %q unknown %v", d.Mode, d.ModeUnknown)
	}
	if ix := interactionOf(t, m, sum.ID, "plain"); ix.State != agentapi.InteractionPending || ix.Auto {
		t.Errorf("request after retry = %+v", ix)
	}
}

// An unreadable mode is unknown, never the old one: nothing is allowed
// automatically until a later change sets the mode again.
func TestUnreadableModeIsUnknownAndAllowsNothing(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, base := createTask(t, m, prov, "assisted")
	c := attachModeSetter(m, sum.ID, base)
	c.on = true
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	base.EmitTurn(agentapi.TurnWorking, "")

	c.script(errors.New("reply lost"), errors.New("runtime gone quiet"), false)
	if _, err := m.SetMode(sum.ID, "yolo"); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("unconfirmed switch = %v", err)
	}
	if d := detail(t, m, sum.ID); !d.ModeUnknown {
		t.Fatalf("unreadable mode shown as %q", d.Mode)
	}
	base.EmitInteraction(reviewed("approved", "approve", "gpt-6-luna"))
	base.EmitInteraction(onceRequest("plain", ""))
	time.Sleep(30 * time.Millisecond)
	for _, id := range []string{"approved", "plain"} {
		if ix := interactionOf(t, m, sum.ID, id); ix.State != agentapi.InteractionPending || ix.Auto {
			t.Fatalf("%s with an unknown mode = %+v", id, ix)
		}
	}

	c.script(nil, nil, false)
	calls := len(c.calls())
	got, err := m.SetMode(sum.ID, "assisted")
	if err != nil || got.Mode != "assisted" || got.ModeUnknown || len(c.calls()) != calls+1 {
		t.Fatalf("set again = %+v, %v, runtime calls %d", got, err, len(c.calls())-calls)
	}
	waitUntil(t, "the approved request allowed", func() bool {
		return interactionOf(t, m, sum.ID, "approved").Resolution == assistedResolution
	})
	if ix := interactionOf(t, m, sum.ID, "plain"); ix.State != agentapi.InteractionPending {
		t.Fatalf("unreviewed request = %+v", ix)
	}
}

// refusingProvider models a runtime that refuses assisted permissions: the
// refusal withdraws the capability, with its reason, until the runtime
// changes.
type refusingProvider struct {
	*agenttest.Provider
	mu       sync.Mutex
	refuse   bool
	reason   string
	refusals int
}

func (p *refusingProvider) Capabilities() agentapi.Capabilities {
	p.mu.Lock()
	defer p.mu.Unlock()
	caps := p.Provider.Capabilities()
	caps.AssistedPermissions, caps.AssistedUnavailable = p.reason == "", p.reason
	return caps
}

func (p *refusingProvider) Open(ctx context.Context, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	p.mu.Lock()
	refused := req.AssistedApprovalModel != "" && p.refuse
	if refused {
		p.reason, p.refusals = `the runtime kept permission mode "manual"`, p.refusals+1
	}
	p.mu.Unlock()
	if refused {
		return nil, fmt.Errorf("apply assisted permissions: %w: kept manual", agentapi.ErrUnsupported)
	}
	return p.Provider.Open(ctx, req)
}

func (p *refusingProvider) restart(refuse bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.refuse, p.reason = refuse, ""
}

func (p *refusingProvider) refused() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.refusals
}

func providerCaps(m *Manager, name string) agentapi.Capabilities {
	for _, info := range m.Providers() {
		if info.Name == name {
			return info.Capabilities
		}
	}
	return agentapi.Capabilities{}
}

// Once the runtime refuses assisted, Assisted is no longer offered or
// tried, and a request for it is refused with the reason, until the
// runtime changes.
func TestRefusedAssistedModeIsWithdrawnUntilTheRuntimeChanges(t *testing.T) {
	t.Parallel()
	prov := &refusingProvider{Provider: assistedProvider("gpt-6-luna", "other"), refuse: true}
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, t.TempDir())
	// Refused at the open, the Thread starts in Safe, never more permissive.
	if sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Mode: "assisted"}); err != nil || sum.Mode != "safe" {
		t.Fatalf("refused create = %+v, %v; want a Safe thread", sum, err)
	}
	if caps := providerCaps(m, "fake"); caps.AssistedPermissions || !strings.Contains(caps.AssistedUnavailable, `"manual"`) {
		t.Fatalf("after the refusal: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}
	if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Mode: "assisted"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), `"manual"`) || prov.refused() != 1 {
		t.Fatalf("second create = %v; refusals %d", err, prov.refused())
	}
	safe, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.SetMode(safe.ID, "assisted"); statusOf(err) != http.StatusConflict || prov.refused() != 1 {
		t.Fatalf("switch to assisted = %v", err)
	}

	prov.restart(false)
	if caps := providerCaps(m, "fake"); !caps.AssistedPermissions || caps.AssistedUnavailable != "" {
		t.Fatalf("after the runtime changed: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}
	if sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Mode: "assisted"}); err != nil || sum.Mode != "assisted" {
		t.Fatalf("create on the changed runtime = %+v, %v", sum, err)
	}
}
