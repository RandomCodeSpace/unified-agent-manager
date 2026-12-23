package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// autoThread starts a Thread in mode in a copy of the speckit-clarify
// fixture (Specify done, Clarify next with two clarifications open) and
// accepts its workflow.
func autoThread(t *testing.T, mode store.Mode) (*Manager, *agenttest.Provider, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	return autoThreadIn(t, mode, "speckit-clarify")
}

func autoThreadIn(t *testing.T, mode store.Mode, fixture string) (*Manager, *agenttest.Provider, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	noSpecCLIs(t)
	m, prov, _ := newTestManager(t)
	// The switch is off by default: these Threads exercise the chain.
	_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(true)})
	noErr(t, err)
	dir := specFolder(t, fixture)
	// The fake provider has no Assisted: the Thread takes it after its start.
	create := mode
	if mode == store.ModeAssisted {
		create = store.ModeYolo
	}
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "spec", Mode: string(create)})
	noErr(t, err)
	setSession(m, sum.ID, func(s *webSession) { s.mode = mode })
	_, err = m.UpdateThreadSpec(sum.ID, SpecAction{Action: "accept"})
	noErr(t, err)
	return m, prov, sum, prov.Last(), dir
}

// stepTurn runs one turn that loads skill ("" for none) and ends with reply.
func stepTurn(conv *agenttest.Conversation, user, skill, reply string, tools ...agentapi.Item) {
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "u-" + user, Kind: agentapi.ItemUser, Text: user})
	if skill != "" {
		conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "s-" + user, Name: skill}})
	}
	for _, it := range tools {
		conv.EmitItem(it)
	}
	conv.EmitItem(agentapi.Item{ID: "a-" + user, Kind: agentapi.ItemAssistant, Text: reply})
	conv.EmitTurn(agentapi.TurnCompleted, "")
}

// ownerStep sends the owner's text and runs its turn as a step.
func ownerStep(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation, text, skill, reply string, tools ...agentapi.Item) {
	t.Helper()
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: text, RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	stepTurn(conv, text, skill, reply, tools...)
}

// sent waits until the queue's send returned: a provider's turn ends after
// that.
func sent(t *testing.T, m *Manager, id string) {
	t.Helper()
	waitLong(t, "the queued send", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[id].queueSending == nil
	})
}

func threadSpec(m *Manager, id string) *store.WebSpec {
	m.mu.Lock()
	defer m.mu.Unlock()
	return cloneSpec(m.sessions[id].spec)
}

func waitSpec(t *testing.T, m *Manager, id, what string, ok func(*store.WebSpec) bool) *store.WebSpec {
	t.Helper()
	waitLong(t, what, func() bool { return ok(threadSpec(m, id)) })
	return threadSpec(m, id)
}

// settle waits for the Thread to be idle. A spec job starts under the
// lock at the turn's end, so a test that saw its result, or a turn that
// started none, has nothing left running.
func settle(t *testing.T, m *Manager, id string) {
	t.Helper()
	waitLong(t, "the turn's end", func() bool { return !busy(mustSummary(t, m, id).State) })
}

// In Allow all, the end of a step sends the next one as uam's turn; that
// step, ending with its clarifications still open, holds the one after.
func TestSpecAutoRunAllowAll(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	sends := waitLongSends(t, conv, 2)
	if sends[1] != "/speckit-clarify" {
		t.Fatalf("sent = %q", sends)
	}
	spec := waitSpec(t, m, sum.ID, "the sent step", func(s *store.WebSpec) bool { return len(s.AutoSent) == 1 })
	if !slices.Equal(spec.AutoSent, []string{"clarify"}) || spec.Wait != nil || mustSummary(t, m, sum.ID).SpecRev == 0 {
		t.Fatalf("spec = %+v", spec)
	}
	sent(t, m, sum.ID)
	stepTurn(conv, "/speckit-clarify", "speckit-clarify", "Two points are still open.")
	spec = waitSpec(t, m, sum.ID, "the held step", func(s *store.WebSpec) bool { return s.Wait != nil })
	if w := spec.Wait; w.Kind != specWaitHeld || w.Next != "clarify" || w.After != "clarify" || w.Reason != "2 clarifications are still open in the spec" {
		t.Fatalf("wait = %+v", w)
	}
	settle(t, m, sum.ID)
	if n := len(conv.Sends()); n != 2 {
		t.Fatalf("%d sends", n)
	}
	var auto *store.TurnSpecAuto
	for _, tt := range detail(t, m, sum.ID).TurnTimings {
		if tt.SpecAuto != nil {
			auto = tt.SpecAuto
		}
	}
	if auto == nil || auto.After != "specify" || auto.Mode != "yolo" || auto.Reason != "" {
		t.Fatalf("turn spec_auto = %+v", auto)
	}
	if countOf(m, "spec_auto_steps") != 1 {
		t.Fatal("not counted")
	}
	// Loading Plan clears the previous wait. Check it before the turn ends.
	loadStep(t, m, sum, conv, "/speckit-plan", "speckit-plan", "plan")
	if w := threadSpec(m, sum.ID).Wait; w != nil {
		t.Fatalf("wait after loading Plan = %+v", w)
	}
	// The fixture still has two open clarifications, so finishing Plan holds again.
	endStep(conv, "Planned.")
	spec = waitSpec(t, m, sum.ID, "the hold after Plan", func(s *store.WebSpec) bool { return s.Wait != nil })
	if w := spec.Wait; w.Kind != specWaitHeld || w.After != "plan" || w.Next != "clarify" {
		t.Fatalf("wait after finishing Plan = %+v", w)
	}
}

// Safe, the switch off, Hold, a failed turn and a turn with no step send
// nothing.
func TestSpecAutoRunWaitsForTheOwner(t *testing.T) {
	for _, tc := range []struct {
		name string
		mode store.Mode
		set  func(t *testing.T, m *Manager, id string)
		end  agentapi.TurnState
	}{
		{name: "safe", mode: store.ModeSafe},
		{name: "off", mode: store.ModeYolo, set: func(t *testing.T, m *Manager, _ string) {
			_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(false)})
			noErr(t, err)
		}},
		{name: "hold", mode: store.ModeYolo, set: func(t *testing.T, m *Manager, id string) {
			st, err := m.UpdateThreadSpec(id, SpecAction{Action: "hold"})
			if err != nil || !st.Thread.Hold {
				t.Fatalf("hold = %+v, %v", st.Thread, err)
			}
		}},
		{name: "failed", mode: store.ModeYolo, end: agentapi.TurnFailed},
		{name: "no step", mode: store.ModeYolo},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, _, sum, conv, _ := autoThread(t, tc.mode)
			if tc.set != nil {
				tc.set(t, m, sum.ID)
			}
			skill := "speckit-specify"
			if tc.name == "no step" {
				skill = ""
			}
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "go", RequestID: mustUUID(t)}); err != nil {
				t.Fatal(err)
			}
			if tc.end == agentapi.TurnFailed {
				conv.EmitTurn(agentapi.TurnWorking, "")
				conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "s", Name: skill}})
				conv.EmitTurn(agentapi.TurnFailed, "boom")
			} else {
				stepTurn(conv, "go", skill, "Done.")
			}
			settle(t, m, sum.ID)
			if n := len(conv.Sends()); n != 1 {
				t.Fatalf("%d sends: %q", n, conv.Sends())
			}
			if s := threadSpec(m, sum.ID); len(s.AutoSent) != 0 || s.Wait != nil {
				t.Fatalf("spec = %+v", s)
			}
		})
	}
}

// Hold and Resume are the Thread's, kept across a restart; they need an
// accepted workflow.
func TestSpecAutoRunHoldAndResume(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, "speckit-clarify"))
	path := "/api/sessions/" + sum.ID + "/spec"
	specPost(t, ts, http.StatusConflict, path, `{"action":"hold"}`)
	specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)
	if st := specPost(t, ts, http.StatusOK, path, `{"action":"hold"}`); !st.Thread.Hold {
		t.Fatalf("hold = %+v", st.Thread)
	}
	if mustSummary(t, ts.m, sum.ID).SpecRev != 1 {
		t.Fatal("hold not published")
	}
	noErr(t, ts.m.flush())
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, agenttest.NewProvider("fake", allCaps))
	if got, err := m.ThreadSpec(sum.ID); err != nil || !got.Thread.Hold {
		t.Fatalf("after a restart = %+v, %v", got.Thread, err)
	}
	if st, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"}); err != nil || st.Thread.Hold {
		t.Fatalf("resume = %+v, %v", st.Thread, err)
	}
}

// In Assisted the Decision model decides: a question waits for the owner,
// whose answer's turn asks again; nothing left sends the step with the
// reason. A failed decision waits and says why.
func TestSpecAutoRunAssisted(t *testing.T) {
	m, prov, sum, conv, _ := autoThread(t, store.ModeAssisted)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "wait"}, nil)
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Should archived reports be included?")
	spec := waitSpec(t, m, sum.ID, "the wait", func(s *store.WebSpec) bool { return s.Wait != nil })
	if w := spec.Wait; w.Kind != specWaitQuestion || w.Next != "clarify" || w.After != "specify" || w.Reason != "Specify's reply leaves a question or an open point for you" {
		t.Fatalf("wait = %+v", w)
	}
	reqs := prov.DecisionRequests()
	if len(reqs) != 1 || reqs[0].Purpose != purposeSpecNext || !strings.Contains(reqs[0].Input, "Should archived reports be included?") || !strings.Contains(reqs[0].Input, "<next_step>Clarify</next_step>") {
		t.Fatalf("decision requests = %+v", reqs)
	}
	settle(t, m, sum.ID)

	decideWith(prov, agentapi.DecisionAnswer{Choice: "continue"}, nil)
	ownerStep(t, m, sum, conv, "Leave them out.", "", "Noted: archived reports are left out.")
	sends := waitLongSends(t, conv, 3)
	if sends[2] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
	sent(t, m, sum.ID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	var auto *store.TurnSpecAuto
	waitLong(t, "the step's timing", func() bool {
		for _, tt := range detail(t, m, sum.ID).TurnTimings {
			if tt.SpecAuto != nil {
				auto = tt.SpecAuto
			}
		}
		return auto != nil
	})
	if auto == nil || auto.Mode != "assisted" || auto.After != "specify" || auto.Reason != "Specify's reply leaves no question or open point" {
		t.Fatalf("spec_auto = %+v", auto)
	}
}

func TestSpecAutoRunAssistedFailures(t *testing.T) {
	for _, tc := range []struct {
		name   string
		answer agentapi.DecisionAnswer
		err    error
		reply  string
		kind   string
		reason string
	}{
		{name: "error", err: errors.New("down"), reply: "Done.", kind: specWaitError, reason: "The Decision model did not answer: "},
		{name: "abstain", answer: agentapi.DecisionAnswer{Abstained: true}, reply: "Done.", kind: specWaitQuestion, reason: "It could not tell whether Specify left a question for you"},
		// Nothing to judge holds the step without asking the Decision model.
		{name: "no reply", reply: " ", kind: specWaitHeld, reason: "Specify ended with no reply to read"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, prov, sum, conv, _ := autoThread(t, store.ModeAssisted)
			decideWith(prov, tc.answer, tc.err)
			ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", tc.reply)
			spec := waitSpec(t, m, sum.ID, "the wait", func(s *store.WebSpec) bool { return s.Wait != nil })
			if spec.Wait.Kind != tc.kind || !strings.HasPrefix(spec.Wait.Reason, tc.reason) {
				t.Fatalf("wait = %+v", spec.Wait)
			}
			settle(t, m, sum.ID)
			if len(conv.Sends()) != 1 || tc.kind == specWaitHeld && len(prov.DecisionRequests()) != 0 {
				t.Fatalf("sends = %q, decisions %d", conv.Sends(), len(prov.DecisionRequests()))
			}
		})
	}
}

// A step is sent by itself once; a queued message of the owner's pauses
// the chain.
func TestSpecAutoRunOnceAndQueue(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) { s.spec.AutoSent = []string{"clarify"} })
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	spec := waitSpec(t, m, sum.ID, "the wait", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Kind != specWaitHeld || spec.Wait.Reason != "Clarify already started by itself once" {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	settle(t, m, sum.ID)

	m2, _, sum2, conv2, _ := autoThread(t, store.ModeYolo)
	if _, err := m2.Submit(sum2.ID, PromptRequest{Text: "/speckit-specify", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	if _, err := m2.Submit(sum2.ID, PromptRequest{Text: "and then this", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil {
		t.Fatal(err)
	}
	stepTurn(conv2, "/speckit-specify", "speckit-specify", "Spec written.")
	sends := waitLongSends(t, conv2, 2)
	if sends[1] != "and then this" {
		t.Fatalf("sends = %q", sends)
	}
	stepTurn(conv2, "and then this", "", "Done.")
	settle(t, m2, sum2.ID)
	if len(conv2.Sends()) != 2 || len(threadSpec(m2, sum2.ID).AutoSent) != 0 {
		t.Fatalf("sends = %q", conv2.Sends())
	}
}

// With the check gate on, the next step waits for the check and goes once
// it passed.
func TestSpecAutoRunAfterTheCheckGate(t *testing.T) {
	m, _, sum, conv, dir := autoThread(t, store.ModeYolo)
	command := "true"
	_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
	noErr(t, err)
	_ = dir
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.", editItem("e1"))
	sends := waitLongSends(t, conv, 2)
	if sends[1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// An Analyze that reports critical issues holds the steps after it until
// a later step starts.
func TestSpecAutoRunAnalyzeCritical(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	ownerStep(t, m, sum, conv, "/speckit-analyze", "speckit-analyze", "## Metrics\n- **Critical Issues Count**: 2\n")
	spec := waitSpec(t, m, sum.ID, "the count", func(s *store.WebSpec) bool { return s.Critical == 2 && s.Wait != nil })
	if spec.Wait.Kind != specWaitHeld {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	settle(t, m, sum.ID)
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	if !slices.ContainsFunc(st.Feature.Blockers, func(b spectools.Blocker) bool { return b.Kind == specCriticalKind && b.Count == 2 }) {
		t.Fatalf("blockers = %+v", st.Feature.Blockers)
	}
	if len(conv.Sends()) != 1 {
		t.Fatalf("sends = %q", conv.Sends())
	}
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Done.")
	waitSpec(t, m, sum.ID, "the count's end", func(s *store.WebSpec) bool { return s.Critical == 0 })
}

func TestAnalyzeCritical(t *testing.T) {
	t.Parallel()
	for reply, want := range map[string]int{
		"":                              0,
		"Critical Issues Count: 3":      3,
		"| Critical Issues Count | 1 |": 1,
		"**Critical issues**: 0":        0,
		"| A1 | Coverage | CRITICAL | x |\n| A2 | Gap | **CRITICAL** | y |\n| A3 | Gap | HIGH | z |": 2,
	} {
		if got := analyzeCritical(reply); got != want {
			t.Errorf("analyzeCritical(%q) = %d, want %d", reply, got, want)
		}
	}
	for b, want := range map[spectools.Blocker]string{
		{Kind: "clarifications", Count: 1}: "1 clarification is still open in the spec",
		{Kind: specCriticalKind, Count: 1}: "Analyze found 1 critical issue",
		{Kind: specCriticalKind, Count: 3}: "Analyze found 3 critical issues",
		{Kind: "open_findings", Count: 2}:  "2 open findings",
	} {
		if got := specBlockerWords(b); got != want {
			t.Errorf("specBlockerWords(%+v) = %q", b, got)
		}
	}
	if specStepLabel(&spectools.Feature{}, "propose") != "Propose" || specStepLabel(&spectools.Feature{}, "") != "The last step" {
		t.Error("label of an unknown step")
	}
}

// The switch is off by default, saved when turned on.
func TestSpecAutoRunSetting(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	var settings map[string]any
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &settings))
	if settings["spec_auto_run"] != false {
		t.Fatalf("default = %v", settings["spec_auto_run"])
	}
	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"spec_auto_run":null}`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"spec_auto_run":"no"}`, withCookie(ts))
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_auto_run":true}`, withCookie(ts))
	if cfg, _ := ts.m.store.Load(); !cfg.WebSettings.SpecAutoRun {
		t.Fatal("spec_auto_run not saved")
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_auto_run":false}`, withCookie(ts))
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.SpecAutoRun {
		t.Fatal("spec_auto_run kept")
	}
}

func TestLoadSpecAutoFields(t *testing.T) {
	t.Parallel()
	got := loadSpec(&store.WebSpec{Mode: specAccepted, Tool: spectools.SpecKit, AutoSent: []string{"clarify"}, Critical: -5, Hold: true, Last: "clarify",
		Wait: &store.WebSpecWait{Kind: specWaitHeld, Next: "plan"}})
	if got.Critical != criticalUnclear || !got.Hold || got.Last != "clarify" || !slices.Equal(got.AutoSent, []string{"clarify"}) || got.Wait == nil || got.Wait.Next != "plan" {
		t.Fatalf("loaded = %+v", got)
	}
}

// implementThread is a Thread at Implement with tasks open (the
// speckit-implement fixture, Clarify and Analyze run).
func implementThread(t *testing.T) (*Manager, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	m, _, sum, conv, dir := autoThreadIn(t, store.ModeYolo, "speckit-implement")
	noErr(t, os.WriteFile(filepath.Join(dir, ".specify", "memory", "constitution.md"), []byte("# Principles\n\nTest first.\n"), 0o600))
	setSession(m, sum.ID, func(s *webSession) { s.spec.Ran = []string{"clarify", "analyze"} })
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	if st.Feature == nil || st.Feature.Next == nil || st.Feature.Next.Step != "implement" || st.Feature.Tasks == nil {
		t.Fatalf("feature = %+v", st.Feature)
	}
	return m, sum, conv, dir
}

func tickTask(t *testing.T, dir, id string) {
	t.Helper()
	path := filepath.Join(dir, "specs", "002-report", "tasks.md")
	b, err := os.ReadFile(path)
	noErr(t, err)
	noErr(t, os.WriteFile(path, []byte(strings.Replace(string(b), "- [ ] "+id, "- [x] "+id, 1)), 0o600))
}

// Implement that ticked tasks runs again; one that ticked none has the
// agent ask the owner, once; after that the step waits.
func TestSpecAutoRunImplementOpenTasks(t *testing.T) {
	m, sum, conv, dir := implementThread(t)
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Did T004.")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
	spec := waitSpec(t, m, sum.ID, "the re-run", func(s *store.WebSpec) bool { return s.Reruns == 1 })
	base := *spec.TasksDone
	sent(t, m, sum.ID)

	tickTask(t, dir, "T005")
	stepTurn(conv, "/speckit-implement", "speckit-implement", "Did T005.")
	if sends := waitLongSends(t, conv, 3); sends[2] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
	spec = waitSpec(t, m, sum.ID, "the second re-run", func(s *store.WebSpec) bool { return s.Reruns == 2 })
	if *spec.TasksDone != base+1 {
		t.Fatalf("tasks done %d, want %d", *spec.TasksDone, base+1)
	}
	sent(t, m, sum.ID)

	// No task ticked: one ask turn, labelled as uam's.
	stepTurn(conv, "/speckit-implement2", "speckit-implement", "T006 needs the SMTP settings.")
	sends := waitLongSends(t, conv, 4)
	if !strings.HasPrefix(sends[3], "[uam] The Implement step ended with ") || !strings.Contains(sends[3], "Use ask_user") {
		t.Fatalf("ask = %q", sends[3])
	}
	spec = waitSpec(t, m, sum.ID, "the ask", func(s *store.WebSpec) bool { return s.Asked })
	if w := spec.Wait; w == nil || w.Kind != specWaitHeld || !strings.HasPrefix(w.Reason, "Implement ticked no task; ") {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	sent(t, m, sum.ID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitLong(t, "the ask's timing", func() bool {
		for _, tt := range detail(t, m, sum.ID).TurnTimings {
			if tt.SpecAuto != nil && tt.SpecAuto.Ask && strings.HasPrefix(tt.SpecAuto.Reason, "Implement ticked no task") {
				return true
			}
		}
		return false
	})
	conv.EmitItem(agentapi.Item{ID: "a-ask", Kind: agentapi.ItemAssistant, Text: "Asked."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	settle(t, m, sum.ID)

	// The owner runs it again and it ticks nothing: no second ask.
	ownerStep(t, m, sum, conv, "/speckit-implement3", "speckit-implement", "Still stuck.")
	settle(t, m, sum.ID)
	waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil && s.Wait.Kind == specWaitHeld })
	if n := len(conv.Sends()); n != 5 || countOf(m, "spec_auto_asks") != 1 {
		t.Fatalf("%d sends, %d asks", n, countOf(m, "spec_auto_asks"))
	}
}

// Runs again stop at the open tasks' count, and a queued message pauses
// them.
func TestSpecAutoRunImplementBounds(t *testing.T) {
	m, sum, conv, _ := implementThread(t)
	// The runs counted in the step's turn, after its skill's load: an
	// owner's Implement starts the count again (TestSpecAutoRunManualImplement).
	loadStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "implement")
	setSession(m, sum.ID, func(s *webSession) { s.spec.Reruns = 10 })
	endStep(conv, "Did some.")
	spec := waitSpec(t, m, sum.ID, "the bound", func(s *store.WebSpec) bool { return s.Wait != nil })
	if !strings.HasPrefix(spec.Wait.Reason, "Implement ran again 10 times; ") {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	settle(t, m, sum.ID)

	m2, sum2, conv2, _ := implementThread(t)
	if _, err := m2.Submit(sum2.ID, PromptRequest{Text: "/speckit-implement", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	if _, err := m2.Submit(sum2.ID, PromptRequest{Text: "then stop", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil {
		t.Fatal(err)
	}
	stepTurn(conv2, "/speckit-implement", "speckit-implement", "Did some.")
	if sends := waitLongSends(t, conv2, 2); sends[1] != "then stop" {
		t.Fatalf("sends = %q", sends)
	}
	if s := threadSpec(m2, sum2.ID); s.Reruns != 0 {
		t.Fatalf("spec = %+v", s)
	}
}

// convergeThread is a Thread whose tasks are all done, at Converge.
func convergeThread(t *testing.T) (*Manager, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	m, sum, conv, dir := implementThread(t)
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n- [x] T002 Export\n")
	setSession(m, sum.ID, func(s *webSession) {
		// As Implement's end left them.
		done, conv := 2, 0
		s.spec.Ran, s.spec.TasksDone, s.spec.ConvTotal = []string{"clarify", "analyze", "implement"}, &done, &conv
	})
	return m, sum, conv, dir
}

func writeTasks(t *testing.T, dir, text string) {
	t.Helper()
	noErr(t, os.WriteFile(filepath.Join(dir, "specs", "002-report", "tasks.md"), []byte(text), 0o600))
}

// Converge that appends tasks hands them to Implement; once they are
// ticked Converge runs again, and a pass that appends none ends the
// feature.
func TestSpecAutoRunConvergeLoop(t *testing.T) {
	m, sum, conv, dir := convergeThread(t)
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	if st.Feature.Next == nil || st.Feature.Next.Step != "converge" {
		t.Fatalf("next = %+v", st.Feature.Next)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-converge", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n- [x] T002 Export\n\n## Phase 2: Convergence\n\n- [ ] T003 Quote fields\n")
	stepTurn(conv, "/speckit-converge", "speckit-converge", "Appended 1 task.")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
	spec := waitSpec(t, m, sum.ID, "the round", func(s *store.WebSpec) bool { return s.ConvergeRounds == 1 })
	if spec.Converged || *spec.ConvTotal != 1 {
		t.Fatalf("spec = %+v", spec)
	}
	sent(t, m, sum.ID)

	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n- [x] T002 Export\n\n## Phase 2: Convergence\n\n- [x] T003 Quote fields\n")
	stepTurn(conv, "/speckit-implement", "speckit-implement", "Did T003.")
	if sends := waitLongSends(t, conv, 3); sends[2] != "/speckit-converge" {
		t.Fatalf("sends = %q", sends)
	}
	sent(t, m, sum.ID)

	stepTurn(conv, "/speckit-converge2", "speckit-converge", "Converged.")
	waitSpec(t, m, sum.ID, "the clean pass", func(s *store.WebSpec) bool { return s.Converged })
	settle(t, m, sum.ID)
	st, err = m.ThreadSpec(sum.ID)
	noErr(t, err)
	if !st.Feature.Complete || len(conv.Sends()) != 3 {
		t.Fatalf("feature = %+v after %d sends", st.Feature, len(conv.Sends()))
	}
}

// A third Converge run that appends tasks holds the loop for the owner;
// in Safe the clean pass still ends the feature.
func TestSpecAutoRunConvergeRounds(t *testing.T) {
	m, sum, conv, dir := convergeThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.spec.ConvergeRounds = 2 })
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-converge", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [ ] T003 Quote fields\n")
	stepTurn(conv, "/speckit-converge", "speckit-converge", "Appended 1 task.")
	spec := waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Reason != "Converge added tasks 3 times" || spec.Wait.Next != "implement" || spec.ConvergeRounds != 0 {
		t.Fatalf("spec = %+v, wait %+v", spec, spec.Wait)
	}
	settle(t, m, sum.ID)
	if len(conv.Sends()) != 1 {
		t.Fatalf("sends = %q", conv.Sends())
	}

	m2, sum2, conv2, _ := convergeThread(t)
	setSession(m2, sum2.ID, func(s *webSession) { s.mode = store.ModeSafe })
	ownerStep(t, m2, sum2, conv2, "/speckit-converge", "speckit-converge", "Converged.")
	waitSpec(t, m2, sum2.ID, "the clean pass", func(s *store.WebSpec) bool { return s.Converged })
	st, err := m2.ThreadSpec(sum2.ID)
	noErr(t, err)
	if !st.Feature.Complete || len(conv2.Sends()) != 1 {
		t.Fatalf("feature = %+v", st.Feature)
	}
}

// Review regressions.

// Resume on an idle Thread sends the step Hold kept, at once (owner's
// answer); Hold and Resume publish the change under the lock.
func TestSpecAutoRunResumeSends(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"})
	noErr(t, err)
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	settle(t, m, sum.ID)
	if len(conv.Sends()) != 1 {
		t.Fatalf("sends while held = %q", conv.Sends())
	}
	st, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
	if err != nil || st.Thread.Hold {
		t.Fatalf("resume = %+v, %v", st.Thread, err)
	}
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// An Implement uam started itself runs again for its open tasks: the
// once-only rule spares it.
func TestSpecAutoRunImplementSentItself(t *testing.T) {
	m, sum, conv, _ := implementThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.spec.AutoSent = []string{"implement"} })
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Did some.")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
}

// OpenSpec's artifact skills advance the change: continue's end sends the
// next step.
func TestSpecAutoRunOpenSpec(t *testing.T) {
	m, _, sum, conv, _ := autoThreadIn(t, store.ModeYolo, "openspec")
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	if st.Feature == nil || st.Feature.Next == nil {
		t.Fatalf("feature = %+v", st.Feature)
	}
	want := st.Feature.Next.Command
	ownerStep(t, m, sum, conv, "/openspec-continue-change add-export", "openspec-continue-change", "Wrote the next artifact.")
	if sends := waitLongSends(t, conv, 2); sends[1] != want {
		t.Fatalf("sends = %q, want %q", sends, want)
	}
	if specCoreStep(spectools.OpenSpec, "explore", st.Feature) {
		t.Error("explore counts as a step")
	}
}

// The bound on runs again is the open count as Implement started: three
// open tasks ticked one a run all get their run, then Converge follows.
func TestSpecAutoRunImplementLimit(t *testing.T) {
	m, sum, conv, dir := implementThread(t)
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [ ] T001 One\n- [ ] T002 Two\n- [ ] T003 Three\n")
	setSession(m, sum.ID, func(s *webSession) { n := 0; s.spec.TasksDone = &n })
	tickTask(t, dir, "T001")
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Did T001.")
	for i, task := range []string{"T002", "T003"} {
		if sends := waitLongSends(t, conv, i+2); sends[i+1] != "/speckit-implement" {
			t.Fatalf("sends = %q", sends)
		}
		sent(t, m, sum.ID)
		tickTask(t, dir, task)
		stepTurn(conv, "/speckit-implement-"+task, "speckit-implement", "Did "+task+".")
	}
	if sends := waitLongSends(t, conv, 4); sends[3] != "/speckit-converge" {
		t.Fatalf("sends = %q", sends)
	}
}

// In Assisted, an answer to the Decision model's question after an
// Implement that ticked tasks runs it again, with no stall ask.
func TestSpecAutoRunAssistedImplementAnswer(t *testing.T) {
	m, sum, conv, dir := implementThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeAssisted; n := 0; s.spec.TasksDone = &n })
	prov := m.providers["fake"].(*agenttest.Provider)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "wait"}, nil)
	tickTask(t, dir, "T005")
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Which SMTP host?")
	waitSpec(t, m, sum.ID, "the question", func(s *store.WebSpec) bool { return s.Wait != nil && s.Wait.Kind == specWaitQuestion })
	settle(t, m, sum.ID)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "continue"}, nil)
	ownerStep(t, m, sum, conv, "Use localhost.", "", "Noted.")
	if sends := waitLongSends(t, conv, 3); sends[2] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
}

// A step uam queued is not sent once the Thread went to Safe or was held.
func TestSpecAutoRunDrainRechecks(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateCompleted
		s.mode = store.ModeSafe
		s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + "x", Text: "/speckit-clarify",
			spec: &specQueued{auto: store.TurnSpecAuto{After: "specify", Mode: "yolo"}, seq: s.turnSeq, stop: s.stopSeq, next: "clarify"}})
	})
	m.mu.Lock()
	m.kickDrainLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	waitLong(t, "the drop", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sessions[sum.ID].queue) == 0
	})
	if len(conv.Sends()) != 0 {
		t.Fatalf("sends = %q", conv.Sends())
	}
}

// A look older than one that recorded already records nothing: the
// newer counts stand.
func TestSpecAutoRunStaleLook(t *testing.T) {
	m, sum, _, dir := implementThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeSafe })
	older := lookJob(m, sum.ID, store.WebSpecPending{After: "implement", Ran: true}, false)
	newer := lookJob(m, sum.ID, store.WebSpecPending{After: "implement", Ran: true}, false)
	tickTask(t, dir, "T005")
	m.specAuto(newer)
	want := *threadSpec(m, sum.ID).TasksDone
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [ ] T001 Setup\n")
	m.specAuto(older)
	if got := *threadSpec(m, sum.ID).TasksDone; got != want {
		t.Fatalf("tasks done = %d, want %d", got, want)
	}
}

// A failed Decision model's wait is not decided again after an unrelated
// turn.
func TestSpecAutoRunErrorWaitStays(t *testing.T) {
	m, prov, sum, conv, _ := autoThread(t, store.ModeAssisted)
	decideWith(prov, agentapi.DecisionAnswer{}, errors.New("down"))
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Done.")
	waitSpec(t, m, sum.ID, "the wait", func(s *store.WebSpec) bool { return s.Wait != nil })
	settle(t, m, sum.ID)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "continue"}, nil)
	ownerStep(t, m, sum, conv, "How is the weather?", "", "Sunny.")
	settle(t, m, sum.ID)
	if n := len(prov.DecisionRequests()); n != 1 || len(conv.Sends()) != 2 {
		t.Fatalf("%d decisions, sends %q", n, conv.Sends())
	}
}

// Analyze's report in its common forms, and the blocker that holds is the
// one named.
func TestAnalyzeCriticalForms(t *testing.T) {
	t.Parallel()
	for reply, want := range map[string]int{
		"I found 2 critical issues.":                                2,
		"| Critical | 3 |":                                          3,
		"- **Critical**: `4`":                                       4,
		"| 🔴 Critical | 5 |":                                        5,
		"| C1 | Gap | 🔴 CRITICAL | x |":                             1,
		"No critical issues. If CRITICAL issues exist, fix them.":   0,
		"Critical Issues Count: 0\nIf CRITICAL issues exist, stop.": 0,
		"Some findings look critical.":                              criticalUnclear,
	} {
		if got := analyzeCritical(reply); got != want {
			t.Errorf("analyzeCritical(%q) = %d, want %d", reply, got, want)
		}
	}
	items := []agentapi.Item{
		{Kind: agentapi.ItemUser, Text: "/speckit-analyze"},
		{Kind: agentapi.ItemAssistant, Text: "Critical Issues Count: 2"},
		{Kind: agentapi.ItemAssistant, Text: "Done. Shall I go on?"},
	}
	if got := analyzeCritical(turnReplyText(items)); got != 2 {
		t.Errorf("report then closing words = %d", got)
	}
	if b := criticalBlocker(criticalUnclear); specBlockerWords(b) != "Analyze may have reported critical issues" {
		t.Errorf("unclear words = %q", specBlockerWords(b))
	}
}

// loadStep sends the owner's text and runs its turn up to the load of
// skill, which runs step; endStep ends it.
func loadStep(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation, text, skill, step string) {
	t.Helper()
	if _, err := m.Submit(sum.ID, PromptRequest{Text: text, RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "u-" + text, Kind: agentapi.ItemUser, Text: text})
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "s-" + text, Name: skill}})
	waitLong(t, "the load", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[sum.ID].specSkill == skill && slices.Contains(m.sessions[sum.ID].spec.Ran, step)
	})
}

func endStep(conv *agenttest.Conversation, reply string) {
	conv.EmitItem(agentapi.Item{ID: "a-" + reply, Kind: agentapi.ItemAssistant, Text: reply})
	conv.EmitTurn(agentapi.TurnCompleted, "")
}

func TestSpecAutoRunHoldsOnTheBlockingBlocker(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	loadStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "specify")
	// Open clarifications come first and do not hold Clarify; the critical
	// issues after them do.
	setSession(m, sum.ID, func(s *webSession) { s.spec.Critical = 2 })
	endStep(conv, "Spec written.")
	spec := waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Reason != "Analyze found 2 critical issues" {
		t.Fatalf("wait = %+v", spec.Wait)
	}
}

// Converge with no count from before and tasks already there, or with
// tasks replaced, is neither clean nor a round; a hold starts the rounds
// again.
func TestSpecAutoRunConvergeCounts(t *testing.T) {
	m, sum, conv, dir := convergeThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeSafe; s.spec.ConvTotal = nil })
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [x] T003 Quote fields\n")
	ownerStep(t, m, sum, conv, "/speckit-converge", "speckit-converge", "Converged.")
	spec := waitSpec(t, m, sum.ID, "the count", func(s *store.WebSpec) bool { return s.ConvTotal != nil })
	if spec.Converged || spec.ConvergeRounds != 0 {
		t.Fatalf("no base = %+v", spec)
	}
	settle(t, m, sum.ID)

	// Replaced: fewer tasks than before.
	setSession(m, sum.ID, func(s *webSession) { n := 5; s.spec.ConvTotal = &n; s.spec.Wait = nil })
	ownerStep(t, m, sum, conv, "/speckit-converge2", "speckit-converge", "Converged.")
	waitSpec(t, m, sum.ID, "the count", func(s *store.WebSpec) bool { return *s.ConvTotal == 1 })
	settle(t, m, sum.ID)
	if spec := threadSpec(m, sum.ID); spec.Converged {
		t.Fatalf("replaced = %+v", spec)
	}

	// The third round holds and starts the count again.
	setSession(m, sum.ID, func(s *webSession) { n := 1; s.mode = store.ModeYolo; s.spec.ConvTotal = &n; s.spec.ConvergeRounds = 2 })
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [x] T003 Quote fields\n\n## Phase 3: Convergence\n\n- [ ] T004 More\n")
	ownerStep(t, m, sum, conv, "/speckit-converge3", "speckit-converge", "Appended.")
	spec = waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool {
		return s.Wait != nil && strings.HasPrefix(s.Wait.Reason, "Converge added")
	})
	if spec.ConvergeRounds != 0 {
		t.Fatalf("rounds after the hold = %d", spec.ConvergeRounds)
	}
}

// Checks that still fail with no round left hold the next step.
func TestSpecAutoRunChecksStillFail(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	command := "false"
	_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
	noErr(t, err)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-specify", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	setSession(m, sum.ID, func(s *webSession) { s.gateRounds = checkGateRounds })
	stepTurn(conv, "/speckit-specify", "speckit-specify", "Spec written.", editItem("e1"))
	spec := waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Reason != "Checks still fail" {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	if len(conv.Sends()) != 1 {
		t.Fatalf("sends = %q", conv.Sends())
	}
}

// Second review regressions.

// lookJob is a look at the step after pending, as startSpecLookLocked
// makes it; for eval, pending is made the Thread's due step.
func lookJob(m *Manager, id string, pending store.WebSpecPending, eval bool) specAutoJob {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if eval {
		s.specPendingSeq++
		pending.ID = s.specPendingSeq
		p := pending
		s.spec.Pending = &p
	}
	s.specRec++
	job := specAutoJob{s: s, pending: pending, mode: m.specAutoModeLocked(s), eval: eval, thread: cloneSpec(s.spec), seq: s.turnSeq, stop: s.stopSeq, rec: s.specRec}
	job.dir, job.dismissed, job.closed, job.specs = m.specFolderLocked(s)
	return job
}

func queueLen(m *Manager, id string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sessions[id].queue)
}

func kickDrain(m *Manager, id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.kickDrainLocked(m.sessions[id])
}

// uam queues a step under the send lock, against the turn it looked at:
// an owner's send in flight goes first and the look then queues nothing;
// a step queued before a turn ran is dropped by the drain, unsent and
// unrecorded.
func TestSpecAutoRunQueuesUnderTheSendLock(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) { s.base = StateCompleted; s.spec.Ran = []string{"specify"} })
	job := lookJob(m, sum.ID, store.WebSpecPending{After: "specify", Ran: true}, true)
	s := job.s
	s.op.Lock()
	done := make(chan struct{})
	go func() { m.specAuto(job); close(done) }()
	select {
	case <-done:
		t.Fatal("queued past the send lock")
	case <-time.After(50 * time.Millisecond):
	}
	// The owner's send started a turn, which still runs: the look that any
	// change starts next finds the Thread working too.
	setSession(m, sum.ID, func(s *webSession) { s.turnSeq++; s.base = StateWorking })
	s.op.Unlock()
	<-done
	if spec := threadSpec(m, sum.ID); spec.Pending == nil || queueLen(m, sum.ID) != 0 {
		t.Fatalf("stale look queued: spec %+v, queue %d", spec, queueLen(m, sum.ID))
	}

	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateCompleted
		s.spec.Pending = nil // nothing due: only the stale step could go
		s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + "x", Text: "/speckit-clarify",
			spec: &specQueued{auto: store.TurnSpecAuto{After: "specify", Mode: "yolo"}, seq: s.turnSeq - 1, stop: s.stopSeq, next: "clarify"}})
	})
	kickDrain(m, sum.ID)
	waitLong(t, "the drop", func() bool { return queueLen(m, sum.ID) == 0 })
	if spec := threadSpec(m, sum.ID); len(conv.Sends()) != 0 || len(spec.AutoSent) != 0 || countOf(m, "spec_auto_steps") != 0 {
		t.Fatalf("sends %q, spec %+v", conv.Sends(), spec)
	}
}

// A step the drain dropped records nothing, so Resume sends it: the
// step it looks past is the one saved, not the skill in memory.
func TestSpecAutoRunDroppedStepResumes(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateCompleted
		s.spec.Ran, s.spec.Last, s.spec.Hold = []string{"specify"}, "specify", true
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true}
		s.specSkill = ""
		s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + "x", Text: "/speckit-clarify",
			spec: &specQueued{auto: store.TurnSpecAuto{After: "specify", Mode: "yolo"}, seq: s.turnSeq, stop: s.stopSeq, next: "clarify"}})
	})
	kickDrain(m, sum.ID)
	waitLong(t, "the drop", func() bool { return queueLen(m, sum.ID) == 0 })
	if spec := threadSpec(m, sum.ID); len(spec.AutoSent) != 0 || len(conv.Sends()) != 0 {
		t.Fatalf("dropped step recorded %+v", spec)
	}
	_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
	noErr(t, err)
	if sends := waitLongSends(t, conv, 1); sends[0] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
	waitSpec(t, m, sum.ID, "the record", func(s *store.WebSpec) bool { return slices.Equal(s.AutoSent, []string{"clarify"}) })
}

// A Converge run that replaced a ticked convergence task with an open
// one is a round: its Implement counts it, and the third round holds.
func TestSpecAutoRunConvergeReplacedIsARound(t *testing.T) {
	replaced := "## Phase 1: Setup\n\n- [x] T001 Setup\n- [x] T002 Export\n\n## Phase 2: Convergence\n\n- [ ] T004 Other\n"
	m, sum, conv, dir := convergeThread(t)
	setSession(m, sum.ID, func(s *webSession) { n := 1; s.spec.ConvTotal = &n })
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-converge", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	writeTasks(t, dir, replaced)
	stepTurn(conv, "/speckit-converge", "speckit-converge", "Replaced a task.")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
	waitSpec(t, m, sum.ID, "the round", func(s *store.WebSpec) bool { return s.ConvergeRounds == 1 })

	m2, sum2, conv2, dir2 := convergeThread(t)
	setSession(m2, sum2.ID, func(s *webSession) { n := 1; s.spec.ConvTotal = &n; s.spec.ConvergeRounds = 2 })
	writeTasks(t, dir2, replaced)
	ownerStep(t, m2, sum2, conv2, "/speckit-converge", "speckit-converge", "Replaced a task.")
	spec := waitSpec(t, m2, sum2.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Reason != "Converge added tasks 3 times" {
		t.Fatalf("wait = %+v", spec.Wait)
	}
}

// A Hold that comes while uam looks leaves Converge's rounds as they
// were: the look changes them only for a step it starts or holds.
func TestSpecAutoRunRoundsAfterTheGuard(t *testing.T) {
	m, sum, _, dir := convergeThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.base = StateCompleted; s.spec.ConvergeRounds = 2 })
	writeTasks(t, dir, "## Phase 1: Setup\n\n- [x] T001 Setup\n- [x] T002 Export\n\n## Phase 2: Convergence\n\n- [ ] T003 More\n")
	n := 2
	job := lookJob(m, sum.ID, store.WebSpecPending{After: "converge", Ran: true, TasksDone: &n, ConvTotal: new(int)}, true)
	_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"})
	noErr(t, err)
	m.specAuto(job)
	if spec := threadSpec(m, sum.ID); spec.ConvergeRounds != 2 || spec.Wait != nil || queueLen(m, sum.ID) != 0 {
		t.Fatalf("spec = %+v", spec)
	}
}

// The check gate's rounds keep the next step until the gate ends: checks
// that pass after its fix turns send it; a fix turn that changed nothing
// holds it, as checks that still fail.
func TestSpecAutoRunGateRounds(t *testing.T) {
	gated := func(command string) (*Manager, SessionSummary, *agenttest.Conversation, string) {
		m, _, sum, conv, dir := autoThread(t, store.ModeYolo)
		_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
		noErr(t, err)
		_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
		noErr(t, err)
		return m, sum, conv, dir
	}
	m, sum, conv, dir := gated("test -f ok")
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.", editItem("e1"))
	for i := range checkGateRounds {
		sends := waitLongSends(t, conv, i+2)
		if !strings.Contains(sends[i+1], "uam ran `test -f ok`") {
			t.Fatalf("sends = %q", sends)
		}
		sent(t, m, sum.ID)
		if i == checkGateRounds-1 {
			noErr(t, os.WriteFile(filepath.Join(dir, "ok"), nil, 0o600))
		}
		stepTurn(conv, fmt.Sprintf("fix %d", i), "", "Fixed.", editItem(fmt.Sprintf("e-fix-%d", i)))
	}
	if sends := waitLongSends(t, conv, checkGateRounds+2); sends[checkGateRounds+1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}

	m2, sum2, conv2, _ := gated("false")
	ownerStep(t, m2, sum2, conv2, "/speckit-specify", "speckit-specify", "Spec written.", editItem("e1"))
	waitLongSends(t, conv2, 2)
	sent(t, m2, sum2.ID)
	stepTurn(conv2, "fix", "", "Nothing to change.")
	spec := waitSpec(t, m2, sum2.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if spec.Wait.Reason != "Checks still fail" || len(conv2.Sends()) != 2 {
		t.Fatalf("wait = %+v, sends %q", spec.Wait, conv2.Sends())
	}
}

// Resume from two tabs at once sends one step; Resume on a Thread not
// held changes nothing; Resume lifts the owner's Hold, never a hold uam
// found.
func TestSpecAutoRunResumeOnce(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"})
	noErr(t, err)
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	waitSpec(t, m, sum.ID, "the saved step", func(s *store.WebSpec) bool { return s.Last == "specify" })
	settle(t, m, sum.ID)
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
			noErr(t, err)
		})
	}
	wg.Wait()
	waitLongSends(t, conv, 2)
	waitLong(t, "the resume's end", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		s := m.sessions[sum.ID]
		return !s.specEvaluating && len(s.queue) == 0 && s.queueSending == nil
	})
	rev := mustSummary(t, m, sum.ID).SpecRev
	_, err = m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
	noErr(t, err)
	if n := len(conv.Sends()); n != 2 || mustSummary(t, m, sum.ID).SpecRev != rev {
		t.Fatalf("%d sends, rev %d after %d", n, mustSummary(t, m, sum.ID).SpecRev, rev)
	}

	stepTurn(conv, "/speckit-clarify", "speckit-clarify", "Two points are still open.")
	waitSpec(t, m, sum.ID, "the blocker", func(s *store.WebSpec) bool { return s.Wait != nil })
	settle(t, m, sum.ID)
	_, err = m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"})
	noErr(t, err)
	st, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
	noErr(t, err)
	if st.Thread.Hold || st.Thread.Wait == nil || st.Thread.Wait.Reason != "2 clarifications are still open in the spec" {
		t.Fatalf("thread = %+v", st.Thread)
	}
	settle(t, m, sum.ID)
	if n := len(conv.Sends()); n != 2 {
		t.Fatalf("%d sends", n)
	}
}

// An Implement the owner starts begins its own chain of runs again.
func TestSpecAutoRunManualImplement(t *testing.T) {
	m, sum, conv, dir := implementThread(t)
	setSession(m, sum.ID, func(s *webSession) { s.spec.Reruns, s.spec.RerunLimit = 10, 10 })
	tickTask(t, dir, "T005")
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Did some.")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
	spec := waitSpec(t, m, sum.ID, "the run's record", func(s *store.WebSpec) bool { return s.Reruns == 1 })
	if spec.RerunLimit == 10 || spec.RerunLimit == 0 {
		t.Fatalf("limit = %d", spec.RerunLimit)
	}
}

// Analyze's report in the forms Spec Kit's agents write, each form read
// within its own line.
func TestAnalyzeCriticalReports(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		reply string
		want  int
	}{
		{"No critical issues found.\n\n1. Run /speckit-implement next.", 0},
		{"No critical findings - 2 medium", 0},
		{"Critical Issues: None", 0},
		{"| Severity | Count |\n|---|---|\n| Critical | None |\n| High | 2 |", 0},
		{"**Severity summary**: 0 critical, 2 high, 1 medium", 0},
		{"Zero critical issues.", 0},
		{"All clear: nothing blocks implementation.", 0},
		{"- **Critical Issues Count**: 0\n- **Ambiguity Count**: 3", 0},
		{"- Critical Issues Count: 2", 2},
		{"| Critical | 3 |", 3},
		{"- 🔴 Critical: `2`", 2},
		{"CRITICAL: 1", 1},
		{"Found 1 critical issue that must be fixed.", 1},
		{"| ID | Category | Severity |\n|---|---|---|\n| A1 | Duplication | CRITICAL |\n| C1 | Constitution | 🔴 CRITICAL |\n| B1 | Gap | HIGH |", 2},
		{"There are critical problems in the plan.", criticalUnclear},
	} {
		if got := analyzeCritical(c.reply); got != c.want {
			t.Errorf("analyzeCritical(%q) = %d, want %d", c.reply, got, c.want)
		}
	}
}

// Third review regressions.

// queueSpecStep queues the step after specify on a Thread idle after it,
// as the look queues it.
func queueSpecStep(m *Manager, id string, settings *PromptSettings) {
	setSession(m, id, func(s *webSession) {
		s.base = StateCompleted
		s.spec.Ran, s.spec.Last = []string{"specify"}, "specify"
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, ID: 7}
		ps := PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}
		if settings != nil {
			ps = *settings
		}
		s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + "x", Text: "/speckit-clarify", Settings: ps,
			spec: &specQueued{auto: store.TurnSpecAuto{After: "specify", Mode: "yolo"}, seq: s.turnSeq, stop: s.stopSeq, pid: 7, next: "clarify", label: "Clarify"}})
	})
}

func sendingSpec(m *Manager, id string, want bool) func() bool {
	return func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return (m.sessions[id].queueSending != nil) == want
	}
}

// A spec step that waited in the send for a git write is checked again
// at the send's commit point: a Hold, Safe, the switch off or a message
// the owner queued meanwhile keeps it unsent and unrecorded.
func TestSpecAutoRunCommitPoint(t *testing.T) {
	for name, overtake := range map[string]func(t *testing.T, m *Manager, id string){
		"hold": func(t *testing.T, m *Manager, id string) {
			_, err := m.UpdateThreadSpec(id, SpecAction{Action: "hold"})
			noErr(t, err)
		},
		"safe": func(t *testing.T, m *Manager, id string) {
			_, err := m.SetMode(id, string(store.ModeSafe))
			noErr(t, err)
		},
		"switch": func(t *testing.T, m *Manager, id string) {
			_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(false)})
			noErr(t, err)
		},
		"queued": func(t *testing.T, m *Manager, id string) {
			// An owner's Submit waits for the send lock; what joins the
			// queue meanwhile goes first all the same.
			setSession(m, id, func(s *webSession) {
				s.queue = append(s.queue, QueuedPrompt{RequestID: mustUUID(t), Text: "mine", Settings: s.queueSending.Settings})
			})
		},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
			hold := make(chan struct{})
			m.mu.Lock()
			dir := realPath(m.sessions[sum.ID].workdir)
			m.gitWrites = map[string]chan struct{}{dir: hold}
			m.mu.Unlock()
			queueSpecStep(m, sum.ID, nil)
			kickDrain(m, sum.ID)
			waitLong(t, "the step is taken for sending", sendingSpec(m, sum.ID, true))
			overtake(t, m, sum.ID)
			m.mu.Lock()
			delete(m.gitWrites, dir)
			close(hold)
			m.mu.Unlock()
			waitLong(t, "the send returns", sendingSpec(m, sum.ID, false))
			if name == "queued" {
				if sends := waitLongSends(t, conv, 1); sends[0] != "mine" {
					t.Fatalf("sends = %q", sends)
				}
			} else {
				settle(t, m, sum.ID)
			}
			if spec := threadSpec(m, sum.ID); slices.Contains(conv.Sends(), "/speckit-clarify") || len(spec.AutoSent) != 0 || spec.Wait != nil {
				t.Fatalf("sends %q, spec %+v", conv.Sends(), spec)
			}
		})
	}
}

// What the owner queued behind a spec step goes first: the step is
// dropped.
func TestSpecAutoRunOwnerQueuedFirst(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	queueSpecStep(m, sum.ID, nil)
	setSession(m, sum.ID, func(s *webSession) {
		s.queue = append(s.queue, QueuedPrompt{RequestID: mustUUID(t), Text: "mine", Settings: s.queue[0].Settings})
	})
	kickDrain(m, sum.ID)
	if sends := waitLongSends(t, conv, 1); !slices.Equal(sends, []string{"mine"}) {
		t.Fatalf("sends = %q", sends)
	}
	if spec := threadSpec(m, sum.ID); len(spec.AutoSent) != 0 {
		t.Fatalf("spec = %+v", spec)
	}
}

// A turn the owner did not send neither runs a step nor answers what the
// Decision model waited for.
func TestSpecAutoRunOwnerTurnsOnly(t *testing.T) {
	background := func(conv *agenttest.Conversation, reply string) {
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitItem(agentapi.Item{ID: "a-" + reply, Kind: agentapi.ItemAssistant, Text: reply})
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	_, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"})
	noErr(t, err)
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	waitSpec(t, m, sum.ID, "the step's record", func(s *store.WebSpec) bool { return s.Last == "specify" })
	settle(t, m, sum.ID)
	// Nothing is due: a turn the owner did not send makes nothing due.
	setSession(m, sum.ID, func(s *webSession) { s.spec.Hold, s.spec.Pending = false, nil })
	background(conv, "A background turn.")
	settle(t, m, sum.ID)
	if n := len(conv.Sends()); n != 1 {
		t.Fatalf("sends = %q", conv.Sends())
	}

	m2, prov2, sum2, conv2, _ := autoThread(t, store.ModeAssisted)
	decideWith(prov2, agentapi.DecisionAnswer{Choice: "wait"}, nil)
	ownerStep(t, m2, sum2, conv2, "/speckit-specify", "speckit-specify", "Which users?")
	waitSpec(t, m2, sum2.ID, "the question", func(s *store.WebSpec) bool { return s.Wait != nil && s.Wait.Kind == specWaitQuestion })
	settle(t, m2, sum2.ID)
	decideWith(prov2, agentapi.DecisionAnswer{Choice: "continue"}, nil)
	background(conv2, "A background turn.")
	settle(t, m2, sum2.ID)
	if n := len(prov2.DecisionRequests()); n != 1 || len(conv2.Sends()) != 1 {
		t.Fatalf("%d decisions, sends %q", n, conv2.Sends())
	}
}

// A spec step whose send fails is dropped, not queued again, and the
// owner sees why the next step waits.
func TestSpecAutoRunFailedSend(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	queueSpecStep(m, sum.ID, &PromptSettings{Model: "no-such-model", ContextSize: "default"})
	kickDrain(m, sum.ID)
	spec := waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Wait != nil })
	if !strings.HasPrefix(spec.Wait.Reason, "Clarify was not sent: ") || spec.Wait.Next != "clarify" || len(spec.AutoSent) != 0 {
		t.Fatalf("wait = %+v", spec.Wait)
	}
	m.mu.Lock()
	queued, paused := len(m.sessions[sum.ID].queue), m.sessions[sum.ID].queuePaused
	m.mu.Unlock()
	if queued != 0 || paused || len(conv.Sends()) != 0 {
		t.Fatalf("queue %d, paused %v, sends %q", queued, paused, conv.Sends())
	}
}

// A step's counts are recorded at its turn's end, while the check gate
// runs; the next step, after the gate, is judged against the counts
// from before the step.
func TestSpecAutoRunCountsBeforeTheGate(t *testing.T) {
	m, sum, conv, dir := implementThread(t)
	// The check waits, with shell builtins only, until the test lets it end.
	command := "until [ -e gate-go ]; do :; done"
	_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
	noErr(t, err)
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	before := st.Feature.Tasks.Done
	setSession(m, sum.ID, func(s *webSession) { s.spec.TasksDone = &before })
	tickTask(t, dir, "T005")
	ownerStep(t, m, sum, conv, "/speckit-implement", "speckit-implement", "Did T005.", editItem("e1"))
	spec := waitSpec(t, m, sum.ID, "the counts", func(s *store.WebSpec) bool { return s.Last == "implement" && *s.TasksDone == before+1 })
	m.mu.Lock()
	gating := m.sessions[sum.ID].gate != nil
	m.mu.Unlock()
	if !gating || *spec.TasksDone != before+1 || len(conv.Sends()) != 1 {
		t.Fatalf("gate running %v, sends %q, spec %+v", gating, conv.Sends(), spec)
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "gate-go"), nil, 0o600))
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-implement" {
		t.Fatalf("sends = %q", sends)
	}
}

// Work left after a step's turn holds the next step: a background task
// that runs sends nothing, and its end sends the step.
func TestSpecAutoRunWaitsForBackgroundWork(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	running := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running"}}}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-specify", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &running})
	stepTurn(conv, "/speckit-specify", "speckit-specify", "Spec written.")
	waitSpec(t, m, sum.ID, "the step's record", func(s *store.WebSpec) bool { return s.Last == "specify" })
	settle(t, m, sum.ID)
	if waiting := threadSpec(m, sum.ID).Pending != nil; !waiting || len(conv.Sends()) != 1 {
		t.Fatalf("waiting %v, sends %q", waiting, conv.Sends())
	}
	done := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "completed"}}}
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &done})
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// Fourth review regressions: the due step and its evaluation.

func emitTasks(conv *agenttest.Conversation, status string) {
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: status}}}})
}

func backgroundTurn(conv *agenttest.Conversation, reply string) {
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "a-" + reply, Kind: agentapi.ItemAssistant, Text: reply})
	conv.EmitTurn(agentapi.TurnCompleted, "")
}

// The evaluator looks only when the Thread is fully idle and a step is
// due in a mode that starts it by itself.
func TestSpecAutoEvaluateIdle(t *testing.T) {
	for name, c := range map[string]struct {
		set  func(m *Manager, s *webSession)
		look bool
	}{
		"idle":         {func(*Manager, *webSession) {}, true},
		"nothing due":  {func(_ *Manager, s *webSession) { s.spec.Pending = nil }, false},
		"held":         {func(_ *Manager, s *webSession) { s.spec.Hold = true }, false},
		"safe":         {func(_ *Manager, s *webSession) { s.mode = store.ModeSafe }, false},
		"switch off":   {func(m *Manager, _ *webSession) { m.settings.SpecAutoRun = false }, false},
		"turn running": {func(_ *Manager, s *webSession) { s.base = StateWorking }, false},
		"stopped":      {func(_ *Manager, s *webSession) { s.ownerStop = 1 }, false},
		"queued": {func(_ *Manager, s *webSession) {
			s.queue = append(s.queue, QueuedPrompt{RequestID: "q", Text: "mine"})
		}, false},
		"gate":       {func(_ *Manager, s *webSession) { s.gate = &checkGateRun{cancel: func() {}} }, false},
		"compacting": {func(_ *Manager, s *webSession) { s.compacting = true }, false},
		"subagent": {func(_ *Manager, s *webSession) {
			s.subagents = []*agentapi.Subagent{{ID: "a", Status: agentapi.SubagentRunning}}
		}, false},
		"background task": {func(_ *Manager, s *webSession) {
			s.backgroundTasks = &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "x", Status: "running"}}}
		}, false},
		"objective": {func(_ *Manager, s *webSession) {
			s.execution = &agentapi.ExecutionState{Known: true, Objective: &agentapi.AutopilotObjective{Status: "active"}}
		}, false},
		// What Allow all answers by itself is not a question for the owner.
		"auto-answered": {func(_ *Manager, s *webSession) {
			s.interactions = append(s.interactions, &interaction{yolo: true, Interaction: agentapi.Interaction{ID: "y", State: agentapi.InteractionPending}})
		}, true},
		"child working": {func(m *Manager, s *webSession) {
			m.sessions["child"] = &webSession{id: "child", spawnedBy: s.id, base: StateWorking}
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, sum, _, _ := autoThread(t, store.ModeYolo)
			m.mu.Lock()
			defer m.mu.Unlock()
			s := m.sessions[sum.ID]
			s.base = StateCompleted
			s.spec.Ran, s.spec.Pending = []string{"specify"}, &store.WebSpecPending{After: "specify", Ran: true}
			c.set(m, s)
			m.specAutoEvaluateLocked(s)
			if s.specEvaluating != c.look {
				t.Fatalf("looked %v, want %v", s.specEvaluating, c.look)
			}
			delete(m.sessions, "child")
		})
	}
}

// A due step held back by background work goes when it ends, also after
// a provider's own turn and a check that ran meanwhile (finding 1); one
// the drain dropped as work started goes then too (finding 2).
func TestSpecAutoRunDueAfterWork(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	command := "true"
	_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
	noErr(t, err)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-specify", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	emitTasks(conv, "running")
	stepTurn(conv, "/speckit-specify", "speckit-specify", "Spec written.", editItem("e1"))
	waitLong(t, "the gate's end", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[sum.ID].gate == nil && !busy(m.sessions[sum.ID].state())
	})
	backgroundTurn(conv, "Still serving.")
	settle(t, m, sum.ID)
	if threadSpec(m, sum.ID).Pending == nil || len(conv.Sends()) != 1 {
		t.Fatalf("sends %q", conv.Sends())
	}
	emitTasks(conv, "completed")
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}

	m2, _, sum2, conv2, _ := autoThread(t, store.ModeYolo)
	queueSpecStep(m2, sum2.ID, nil)
	setSession(m2, sum2.ID, func(s *webSession) {
		s.backgroundTasks = &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running"}}}
	})
	kickDrain(m2, sum2.ID)
	waitLong(t, "the drop", func() bool { return queueLen(m2, sum2.ID) == 0 })
	if len(conv2.Sends()) != 0 || threadSpec(m2, sum2.ID).Pending == nil {
		t.Fatalf("sends %q", conv2.Sends())
	}
	emitTasks(conv2, "completed")
	if sends := waitLongSends(t, conv2, 1); sends[0] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// A continuation after a restart keeps the interrupted turn's origin: a
// resumed turn uam started for another reason does not run a step; a
// resumed owner's step does (finding 3).
func TestSpecAutoRunResumedTurnOrigin(t *testing.T) {
	for origin, due := range map[string]bool{"": false, "owner": true} {
		t.Run(cmp.Or(origin, "other"), func(t *testing.T) {
			m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
			s, err := m.lookup(sum.ID)
			noErr(t, err)
			m.mu.Lock()
			m.settings.ResumeTurns = store.ResumeAlways
			s.turnTimings = append(s.turnTimings, TurnTiming{ID: "t0", State: StateInterrupted, Origin: origin})
			s.setBase(StateInterrupted, interruptedDetail)
			r := interruptedTurn{s: s, state: StateInterrupted, seq: s.turnSeq}
			m.mu.Unlock()
			m.resumeTurn(r)
			waitLongSends(t, conv, 1)
			stepTurn(conv, "resume", "speckit-specify", "Spec written.")
			if due {
				// The next step can already be running before we observe idle.
				if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-clarify" {
					t.Fatalf("sent = %q", sends)
				}
			} else {
				settle(t, m, sum.ID)
			}
			if got := threadSpec(m, sum.ID).Last == "specify"; got != due {
				t.Fatalf("step ran = %v, want %v", got, due)
			}
		})
	}
}

// Stop takes uam's queued spec step out of the queue at once, and the
// step that was due with it (finding 4).
func TestSpecAutoRunStopDropsQueuedStep(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "hello", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	setSession(m, sum.ID, func(s *webSession) {
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, ID: 3}
		s.queue = append(s.queue, QueuedPrompt{RequestID: specRequestPrefix + "x", Text: "/speckit-clarify",
			spec: &specQueued{auto: store.TurnSpecAuto{After: "specify", Mode: "yolo"}, pid: 3, next: "clarify"}})
	})
	_, err := m.Cancel(sum.ID)
	noErr(t, err)
	if spec := threadSpec(m, sum.ID); queueLen(m, sum.ID) != 0 || spec.Pending != nil {
		t.Fatalf("queue %d, pending %+v", queueLen(m, sum.ID), spec.Pending)
	}
}

// Fifth review regressions.

// setDue makes the step after specify due on a Thread idle after it.
func setDue(m *Manager, id string) {
	setSession(m, id, func(s *webSession) {
		s.base = StateCompleted
		s.spec.Ran, s.spec.Last = []string{"specify"}, "specify"
		s.specPendingSeq++
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, ID: s.specPendingSeq}
	})
}

// The send of a step that already ended leaves the step its turn made due
// (finding 1).
func TestSpecAutoRunSentKeepsNewerDue(t *testing.T) {
	m, _, sum, _, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateWorking // the sent step runs: nothing is looked at
		s.spec.Pending = &store.WebSpecPending{After: "clarify", Ran: true, ID: 9}
		m.specSentLocked(s, &specQueued{pid: 8, next: "clarify", auto: store.TurnSpecAuto{After: "specify"}})
	})
	if spec := threadSpec(m, sum.ID); spec.Pending == nil || spec.Pending.After != "clarify" || !slices.Equal(spec.AutoSent, []string{"clarify"}) {
		t.Fatalf("spec = %+v", spec)
	}
}

// A due step after a restart never goes by itself: it is held until the
// owner Resumes (Decision A); one UAM was sending is held as maybe sent
// (Decision B), its mark saved before the provider had it.
func TestSpecAutoRunRestart(t *testing.T) {
	for state, held := range map[string]string{"": specHeldRestart, specSending: specHeldSent} {
		t.Run(held, func(t *testing.T) {
			m, prov, sum, _, _ := autoThread(t, store.ModeYolo)
			setSession(m, sum.ID, func(s *webSession) {
				s.base = StateCompleted
				s.spec.Ran, s.spec.Last = []string{"specify"}, "specify"
				s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, State: state}
				m.persistLocked(s)
			})
			noErr(t, m.flush())
			noErr(t, m.Shutdown(context.Background()))
			m2 := startManager(t, m.store, prov)
			settle(t, m2, sum.ID)
			if p := threadSpec(m2, sum.ID).Pending; p == nil || p.Held != held || p.State != "" {
				t.Fatalf("pending = %+v", p)
			}
			sent := func() []string {
				var all []string
				for _, c := range prov.Conversations() {
					all = append(all, c.Sends()...)
				}
				return all
			}
			if len(sent()) != 0 {
				t.Fatalf("sent after the restart: %q", sent())
			}
			_, err := m2.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
			noErr(t, err)
			waitLong(t, "the resumed step", func() bool { return len(sent()) == 1 })
			if sends := sent(); sends[0] != "/speckit-clarify" {
				t.Fatalf("sends = %q", sends)
			}
		})
	}
}

// The step's sending mark is saved before the provider has the step.
func TestSpecAutoRunSendingSavedFirst(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	saved := make(chan string, 1)
	conv.SetSendHook(func(context.Context, string) error {
		state := ""
		if rec, ok := loadRecord(t, m.store, "fake", sum.ID); ok && rec.Web != nil && rec.Web.Spec != nil && rec.Web.Spec.Pending != nil {
			state = rec.Web.Spec.Pending.State
		}
		saved <- state
		return nil
	})
	setDue(m, sum.ID)
	m.mu.Lock()
	m.specAutoEvaluateLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	if got := <-saved; got != specSending {
		t.Fatalf("saved state before the send = %q", got)
	}
	waitSpec(t, m, sum.ID, "the sent step", func(s *store.WebSpec) bool { return s.Pending == nil })
}

// A step overtaken at the commit point by a change that publishes
// nothing is looked at again as the drain ends (finding 3).
func TestSpecAutoRunOvertakenLooksAgain(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	hold := make(chan struct{})
	m.mu.Lock()
	dir := realPath(m.sessions[sum.ID].workdir)
	m.gitWrites = map[string]chan struct{}{dir: hold}
	m.mu.Unlock()
	setDue(m, sum.ID)
	m.mu.Lock()
	m.specAutoEvaluateLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	waitLong(t, "the step is taken for sending", sendingSpec(m, sum.ID, true))
	m.mu.Lock()
	m.sessions[sum.ID].turnSeq++ // a state change no one published
	delete(m.gitWrites, dir)
	close(hold)
	m.mu.Unlock()
	if sends := waitLongSends(t, conv, 1); sends[0] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// Safe, the switch off, a declined workflow, Settle and the owner's steer
// end the due step: it never goes later (finding 5).
func TestSpecAutoRunDueEnds(t *testing.T) {
	for name, end := range map[string]func(t *testing.T, m *Manager, id string){
		"safe": func(t *testing.T, m *Manager, id string) {
			_, err := m.SetMode(id, string(store.ModeSafe))
			noErr(t, err)
		},
		"switch off": func(t *testing.T, m *Manager, id string) {
			_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(false)})
			noErr(t, err)
		},
		"decline": func(t *testing.T, m *Manager, id string) {
			_, err := m.UpdateThreadSpec(id, SpecAction{Action: "decline"})
			noErr(t, err)
		},
		"settle": func(t *testing.T, m *Manager, id string) {
			_, err := m.Settle(id)
			noErr(t, err)
		},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, sum, _, _ := autoThread(t, store.ModeYolo)
			setDue(m, sum.ID)
			setSession(m, sum.ID, func(s *webSession) { s.spec.Hold = true })
			end(t, m, sum.ID)
			if spec := threadSpec(m, sum.ID); spec != nil && spec.Pending != nil {
				t.Fatalf("pending = %+v", spec.Pending)
			}
		})
	}
	t.Run("steer", func(t *testing.T) {
		m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
		mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
		conv.EmitTurn(agentapi.TurnWorking, "")
		setSession(m, sum.ID, func(s *webSession) { s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true} })
		mustSubmit(t, m, sum.ID, "also this", mustUUID(t), ModeSteer, SubmissionAccepted)
		if p := threadSpec(m, sum.ID).Pending; p != nil {
			t.Fatalf("pending = %+v", p)
		}
	})
}

// What refuses uam's own sends holds the due step and says why (finding
// 6).
func TestSpecAutoRunSendGuard(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setDue(m, sum.ID)
	setSession(m, sum.ID, func(s *webSession) {
		s.last = &Submission{RequestID: "r", Status: SubmissionUncertain}
		m.specAutoEvaluateLocked(s)
	})
	p := threadSpec(m, sum.ID).Pending
	if p == nil || p.Held != specHeldGuard || p.Reason == "" || len(conv.Sends()) != 0 {
		t.Fatalf("pending = %+v, sends %q", p, conv.Sends())
	}
}

// Sixth review regressions.

// restartSending saves a Thread stopped while UAM sent its spec step, its
// turn marked working, and starts the service again.
func restartSending(t *testing.T, resume bool) (*Manager, *agenttest.Provider, SessionSummary) {
	t.Helper()
	m, prov, sum, _, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateWorking
		s.spec.Ran, s.spec.Last = []string{"specify"}, "specify"
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, State: specSending, Next: "clarify"}
		m.persistLocked(s)
	})
	turns := store.ResumeNever
	if resume {
		turns = store.ResumeAlways
	}
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: &turns})
	noErr(t, err)
	noErr(t, m.flush())
	noErr(t, m.Shutdown(context.Background()))
	return startManager(t, m.store, prov), prov, sum
}

func allSends(prov *agenttest.Provider) []string {
	var all []string
	for _, c := range prov.Conversations() {
		all = append(all, c.Sends()...)
	}
	return all
}

// A Thread whose step UAM may have sent as it stopped is never continued
// by itself (finding 1); with continuations off, its Resume sends the
// step from the interrupted state (finding 3).
func TestSpecAutoRunMaybeSentRestart(t *testing.T) {
	m, prov, sum := restartSending(t, true)
	time.Sleep(200 * time.Millisecond) // a continuation would have gone by now
	if sends := allSends(prov); len(sends) != 0 {
		t.Fatalf("continued by itself: %q", sends)
	}
	m.mu.Lock()
	err := m.uamSendGuardLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	if p := threadSpec(m, sum.ID).Pending; p == nil || p.Held != specHeldSent || err == nil {
		t.Fatalf("pending = %+v, guard %v", p, err)
	}

	m2, prov2, sum2 := restartSending(t, false)
	if st := mustSummary(t, m2, sum2.ID).State; st != StateInterrupted {
		t.Fatalf("state = %s", st)
	}
	_, err = m2.UpdateThreadSpec(sum2.ID, SpecAction{Action: "resume"})
	noErr(t, err)
	waitLong(t, "the resumed step", func() bool { return len(allSends(prov2)) == 1 })
	if sends := allSends(prov2); sends[0] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// The send's last check, after its mark was saved: a Hold, Safe, the
// switch off, a decline or another turn stops the step; Safe and the rest
// drop a step being sent too (finding 2).
func TestSpecAutoRunStillSending(t *testing.T) {
	for name, c := range map[string]struct {
		set func(m *Manager, s *webSession)
		ok  bool
	}{
		"sending":    {func(*Manager, *webSession) {}, true},
		"held":       {func(_ *Manager, s *webSession) { s.spec.Hold = true }, false},
		"safe":       {func(_ *Manager, s *webSession) { s.mode = store.ModeSafe }, false},
		"switch off": {func(m *Manager, _ *webSession) { m.settings.SpecAutoRun = false }, false},
		"declined":   {func(_ *Manager, s *webSession) { s.spec.Mode = specDeclined }, false},
		"turn":       {func(_ *Manager, s *webSession) { s.turnSeq++ }, false},
		"dropped":    {func(_ *Manager, s *webSession) { s.spec.Pending = nil }, false},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, sum, _, _ := autoThread(t, store.ModeYolo)
			m.mu.Lock()
			defer m.mu.Unlock()
			s := m.sessions[sum.ID]
			s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, State: specSending, ID: 4}
			q := &specQueued{pid: 4, stop: s.stopSeq, auto: store.TurnSpecAuto{Mode: "yolo"}}
			mark := s.turnSeq
			c.set(m, s)
			if got := m.specStillSendingLocked(s, q, mark); got != c.ok {
				t.Fatalf("still sending = %v", got)
			}
		})
	}
	m, _, sum, _, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, State: specSending, ID: 4}
	})
	_, err := m.SetMode(sum.ID, string(store.ModeSafe))
	noErr(t, err)
	if p := threadSpec(m, sum.ID).Pending; p != nil {
		t.Fatalf("pending = %+v", p)
	}
}

// A guard's hold is published to the open tabs (finding 4).
func TestSpecAutoRunGuardPublished(t *testing.T) {
	m, _, sum, _, _ := autoThread(t, store.ModeYolo)
	setDue(m, sum.ID)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	setSession(m, sum.ID, func(s *webSession) {
		s.last = &Submission{RequestID: "r", Status: SubmissionUncertain}
		m.specAutoEvaluateLocked(s)
	})
	rev := mustSummary(t, m, sum.ID).SpecRev
	for {
		var got SessionSummary
		decodeField(t, frameOf(t, sub, "session"), "session", &got)
		if got.ID == sum.ID && got.SpecRev == rev {
			break
		}
	}
}

// A step the provider may or may not have is held as maybe sent, and not
// recorded as sent (finding 5).
func TestSpecAutoRunUncertainSend(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	conv.SetSendHook(func(context.Context, string) error { return agentapi.ErrSubmissionUncertain })
	setDue(m, sum.ID)
	m.mu.Lock()
	m.specAutoEvaluateLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	spec := waitSpec(t, m, sum.ID, "the hold", func(s *store.WebSpec) bool { return s.Pending != nil && s.Pending.Held != "" })
	if spec.Pending.Held != specHeldSent || spec.Pending.Next != "clarify" || len(spec.AutoSent) != 0 {
		t.Fatalf("spec = %+v, pending %+v", spec, spec.Pending)
	}
}

// The evaluator looks only when what may let a step go changed, not on a
// token count (finding 6).
func TestSpecIdleChanged(t *testing.T) {
	t.Parallel()
	base := SessionSummary{State: StateCompleted}
	tokens := base
	tokens.Title = "renamed"
	if specIdleChanged(base, tokens) {
		t.Error("an unrelated change looks")
	}
	for name, change := range map[string]func(*SessionSummary){
		"state":      func(s *SessionSummary) { s.State = StateWorking },
		"subagents":  func(s *SessionSummary) { s.SubagentsRunning = 1 },
		"background": func(s *SessionSummary) { s.BackgroundTasksRunning = 1 },
		"spec":       func(s *SessionSummary) { s.SpecRev = 1 },
		"budget":     func(s *SessionSummary) { s.Budget = &BudgetView{Reached: true} },
		"wrap-up":    func(s *SessionSummary) { s.Budget = &BudgetView{WrappingUp: true} },
		"mode lost":  func(s *SessionSummary) { s.ModeUnknown = true },
		"objective": func(s *SessionSummary) {
			s.Execution = &agentapi.ExecutionState{Known: true, Objective: &agentapi.AutopilotObjective{Status: "active"}}
		},
	} {
		after := base
		change(&after)
		if !specIdleChanged(base, after) {
			t.Errorf("%s does not look", name)
		}
	}
}

// waitLong and waitLongSends wait as waitUntil and waitSends do, with a
// bound a loaded machine does not reach; a passing wait returns as soon.
func waitLong(t *testing.T, what string, cond func() bool) {
	t.Helper()
	waitUntilFor(t, 30*time.Second, what, cond)
}

func waitLongSends(t *testing.T, conv *agenttest.Conversation, n int) []string {
	t.Helper()
	waitLong(t, fmt.Sprintf("%d sends", n), func() bool { return len(conv.Sends()) >= n })
	return conv.Sends()
}

// Seventh review regressions.

// An interrupted turn counts as idle only for a step UAM may have sent
// that the owner Resumed, with no continuation on its way; a step due as
// UAM stopped during another turn stays held (finding 1).
func TestSpecAutoRunInterruptedResume(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateInterrupted
		s.spec.Ran, s.spec.Last = []string{"specify"}, "specify"
		s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, Held: specHeldRestart}
	})
	st, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"})
	noErr(t, err)
	if p := st.Thread.Pending; p == nil || p.Held != specHeldGuard || !strings.HasPrefix(p.Reason, "UAM stopped during a turn") {
		t.Fatalf("pending = %+v", p)
	}
	settle(t, m, sum.ID)
	if len(conv.Sends()) != 0 {
		t.Fatalf("sends = %q", conv.Sends())
	}

	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.spec.Pending = &store.WebSpecPending{After: "specify", Ran: true, Resumed: true}
	s.resuming = &interruptedTurn{}
	waiting := m.specIdleLocked(s)
	s.resuming = nil
	ready := m.specIdleLocked(s)
	m.mu.Unlock()
	if waiting || !ready {
		t.Fatalf("idle with a continuation on its way = %v, without = %v", waiting, ready)
	}
}

// A spec step that never went, its Thread stopped meanwhile, leaves no
// turn for the next start to continue (finding 2).
func TestSpecAutoRunUnsentLeavesNoContinuation(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	conv.SetSendHook(func(context.Context, string) error {
		m.mu.Lock()
		s := m.sessions[sum.ID]
		s.setBase(StateInterrupted, interruptedDetail) // a stop in the send's window
		s.resumeTurn = StateWorking
		m.mu.Unlock()
		return errors.New("refused")
	})
	setDue(m, sum.ID)
	m.mu.Lock()
	m.specAutoEvaluateLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	waitSpec(t, m, sum.ID, "the refusal", func(s *store.WebSpec) bool { return s.Wait != nil })
	m.mu.Lock()
	s := m.sessions[sum.ID]
	turn, base := s.resumeTurn, s.base
	m.mu.Unlock()
	if turn != "" || base == StateInterrupted {
		t.Fatalf("resume turn %q, state %s", turn, base)
	}
}

// A reached budget holds the due step and says so (finding 3).
func TestSpecAutoRunBudgetHold(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setDue(m, sum.ID)
	setSession(m, sum.ID, func(s *webSession) {
		s.budget.Reached = true
		m.specAutoEvaluateLocked(s)
	})
	p := threadSpec(m, sum.ID).Pending
	if p == nil || p.Held != specHeldGuard || p.Reason != "Thread budget reached" || len(conv.Sends()) != 0 {
		t.Fatalf("pending = %+v", p)
	}
}

// A step due while the budget's wrap-up runs is held as the handoff ends
// the wrap-up, not left due for a later budget raise.
func TestSpecAutoRunHoldsAfterWrapUp(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	setSession(m, sum.ID, func(s *webSession) {
		s.budget.Credits, s.budget.Reached, s.budget.WrapUp = 1, true, true
		s.wrap = newWrap(s, "Stopped at its budget")
	})
	setDue(m, sum.ID)
	setSession(m, sum.ID, func(s *webSession) { m.finishWrapLocked(s, "", "the agent wrote no handoff") })
	waitLong(t, "the handoff", func() bool { return detail(t, m, sum.ID).Handoff != nil })
	p := threadSpec(m, sum.ID).Pending
	if p == nil || p.Held != specHeldGuard || p.Reason != "Thread budget reached" || len(conv.Sends()) != 0 {
		t.Fatalf("pending after the wrap-up = %+v, sends %q", p, conv.Sends())
	}
}

// A peer message steered into a turn that ended meanwhile looks at the due
// step as the steer clears its slot (finding 4).
func TestSpecAutoRunAfterSteerQueued(t *testing.T) {
	m, _, _, _, ca, b, cb := twoThreads(t)
	pair := allowedQueued(t, m, ca, b)
	_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(true)})
	noErr(t, err)
	m.mu.Lock()
	// A linked pair may steer into a Thread that runs on Allow all.
	p := m.pairs[pair.ID]
	p.Linked = true
	m.pairs[pair.ID] = p
	m.sessions[b.ID].mode = store.ModeYolo
	m.mu.Unlock()
	cb.EmitTurn(agentapi.TurnWorking, "")
	waitLong(t, "the turn", func() bool { return mustSummary(t, m, b.ID).State == StateWorking })
	setSession(m, b.ID, func(s *webSession) {
		s.spec = &store.WebSpec{Mode: specAccepted, Tool: spectools.SpecKit, Pending: &store.WebSpecPending{After: "specify", Ran: true}}
	})
	cb.SetSteerHook(func(context.Context, string) error {
		// The step's turn ends while the peer steer is in flight: the
		// Thread is not open yet, so the turn's end leaves the step due.
		cb.EmitTurn(agentapi.TurnCompleted, "")
		waitLong(t, "the turn's end", func() bool { return mustSummary(t, m, b.ID).State == StateCompleted })
		if threadSpec(m, b.ID).Pending == nil {
			t.Error("the step went while the steer was in flight")
		}
		return nil
	})
	noErr(t, m.SteerQueued(b.ID, peerRequestPrefix+onlyPair(t, m).Messages[0].ID))
	// Only the steer's end looks again. The look finds no feature in the
	// folder: nothing is due any more.
	waitLong(t, "the look", func() bool { return threadSpec(m, b.ID).Pending == nil })
}
