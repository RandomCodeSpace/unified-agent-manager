package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// routineCall calls the uam tool's routine op, answers its card with choice
// when one shows, and returns the result and the card's text ("" for none).
func routineCall(t *testing.T, m *Manager, conv *agenttest.Conversation, args, choice string) (agentapi.HostToolResult, string) {
	t.Helper()
	callID := mustUUID(t)
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, CallID: callID, Arguments: json.RawMessage(fmt.Sprintf(`{"op":"routine","args":%s}`, args))})
		if err != nil {
			res = agentapi.HostToolResult{Text: err.Error(), Failed: true}
		}
		done <- res
	}()
	id, text := conv.Request().SessionID, ""
	deadline := time.After(10 * time.Second)
	for {
		select {
		case res := <-done:
			return res, text
		case <-deadline:
			t.Fatalf("routine %s did not return", args)
		case <-time.After(2 * time.Millisecond):
		}
		var card agentapi.Interaction
		m.mu.Lock()
		for _, ix := range m.sessions[id].asks.all {
			if ix.ToolCallID == callID && ix.State == agentapi.InteractionPending {
				card = ix.Interaction
			}
		}
		m.mu.Unlock()
		if card.ID == "" {
			continue
		}
		if text != "" {
			t.Fatalf("a second card for %s: %+v", args, card)
		}
		text = card.Questions[0].Text
		if _, err := m.Answer(id, card.ID, agentapi.Answer{Answers: [][]string{{choice}}}); err != nil {
			t.Fatal(err)
		}
	}
}

func routineRow(t *testing.T, res agentapi.HostToolResult) map[string]any {
	t.Helper()
	var row map[string]any
	if res.Failed || json.Unmarshal([]byte(strings.TrimPrefix(res.Text, uamDataPrefix)), &row) != nil {
		t.Fatalf("routine call = %+v", res)
	}
	return row
}

const nightlyRoutine = `"name":"Nightly tests","prompt":"Run the tests and report failures","schedule":{"kind":"daily","time":"02:00"}`

// In Allow all the agent makes, changes, pauses, starts and deletes a
// routine of its own Project without a card.
func TestAgentManagesItsProjectsRoutinesInAllowAll(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	do := func(args string) map[string]any {
		t.Helper()
		res, card := routineCall(t, m, conv, args, "")
		if card != "" {
			t.Fatalf("%s showed a card: %s", args, card)
		}
		return routineRow(t, res)
	}
	made := do(`{"do":"create",` + nightlyRoutine + `,"max_minutes":10,"budget":{"credits":5},"worktree":false}`)
	id := made["id"].(string)
	r := routine(t, m, caller.ProjectID, id)
	if r.Mode != string(store.ModeYolo) || !r.Enabled || r.Autopilot || r.MaxMinutes != 10 || r.Budget == nil || r.Budget.Credits != 5 || made["mode"] != "yolo" {
		t.Fatalf("made = %+v, row %+v", r, made)
	}
	// It reads the owner's choice of their devices, and its own change keeps it.
	if made["my_computer"] != false || made["my_browser"] != false {
		t.Fatalf("a new routine has the owner's devices: %+v", made)
	}
	_, err := m.features.routines.Update(id, routines.Input{MyComputer: new(true)}, nil)
	noErr(t, err)
	if row := do(fmt.Sprintf(`{"do":"change","id":%q,"schedule":{"kind":"hours","hours":6},"mode":"safe"}`, id)); row["my_computer"] != true || row["my_browser"] != false {
		t.Fatalf("the owner's choice = %+v", row)
	}
	if r = routine(t, m, caller.ProjectID, id); r.Schedule.Hours != 6 || r.Mode != string(store.ModeSafe) || r.Name != "Nightly tests" {
		t.Fatalf("changed = %+v", r)
	}
	if row := do(fmt.Sprintf(`{"do":"change","id":%q,"enabled":false}`, id)); row["enabled"] != false || routine(t, m, caller.ProjectID, id).Enabled {
		t.Fatalf("paused = %+v", row)
	}
	do(fmt.Sprintf(`{"do":"run","id":%q}`, id))
	waitUntil(t, "the run", func() bool {
		runs := routine(t, m, caller.ProjectID, id).Runs
		return len(runs) == 1 && runs[0].TaskID != ""
	})
	do(fmt.Sprintf(`{"do":"delete","id":%q}`, id))
	if rs := m.features.routines.List(caller.ProjectID); len(rs) != 0 {
		t.Fatalf("left = %+v", rs)
	}
}

// Routines follow the rule for starting Threads: in Allow all the owner is
// asked when "Start threads without confirmation" is off, and in a turn another
// Thread started or joined. Pausing and deleting need no card.
func TestAgentRoutineAsksInAllowAllAsALaunchDoes(t *testing.T) {
	t.Parallel()
	for name, set := range map[string]func(*Manager, *webSession){
		"another Thread's turn": func(_ *Manager, s *webSession) { s.peers.led = true },
		"the switch is off":     func(m *Manager, _ *webSession) { m.settings.AllowAllLaunch = false },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, _ := newRoutineManager(t)
			caller, conv := createTask(t, m, prov, "yolo")
			setSession(m, caller.ID, func(s *webSession) { set(m, s) })
			if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, confirmCancel); !res.Failed || card == "" || len(m.features.routines.List(caller.ProjectID)) != 0 {
				t.Fatalf("declined = %+v, card %q", res, card)
			}
			res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, "Create routine")
			id := routineRow(t, res)["id"].(string)
			if !strings.Contains(card, "in Allow all") || routine(t, m, caller.ProjectID, id).Mode != string(store.ModeYolo) {
				t.Fatalf("made = %+v, card %q", res, card)
			}
			for _, step := range []struct {
				args, yes string
				card      bool
			}{
				{`"do":"change","prompt":"Run them twice"`, "Change routine", true},
				{`"do":"change","enabled":false`, "", false},
				{`"do":"change","enabled":true`, "Resume routine", true},
				{`"do":"run"`, "Start routine", true},
				{`"do":"delete"`, "", false},
			} {
				if res, card := routineCall(t, m, conv, fmt.Sprintf(`{%s,"id":%q}`, step.args, id), step.yes); res.Failed || (card != "") != step.card {
					t.Fatalf("%s = %+v, card %q", step.args, res, card)
				}
			}
		})
	}
}

// Safe and Assisted ask once, and the routine is never above the Thread's
// mode: asking for more is refused without a card.
func TestAgentRoutineAsksOnceOutsideAllowAll(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createSession(t, m, prov)
	for _, mode := range []store.Mode{store.ModeSafe, store.ModeAssisted} {
		setSession(m, caller.ID, func(s *webSession) { s.mode = mode })
		if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`,"mode":"yolo"}`, ""); !res.Failed || card != "" || !strings.Contains(res.Text, "higher mode than this thread") {
			t.Fatalf("%s: Allow all = %+v, card %q", mode, res, card)
		}
		if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, confirmCancel); !res.Failed || card == "" || !strings.Contains(res.Text, "declined") || len(m.features.routines.List(caller.ProjectID)) != 0 {
			t.Fatalf("%s: declined = %+v, card %q", mode, res, card)
		}
		res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, "Create routine")
		id := routineRow(t, res)["id"].(string)
		if want := `Create the routine "Nightly tests" in this Project? It runs every day at 02:00, in Safe mode, on Model one, at most 24 times a day. Its first message: Run the tests and report failures`; card != want {
			t.Fatalf("%s: card = %q, want %q", mode, card, want)
		}
		if r := routine(t, m, caller.ProjectID, id); r.Mode != string(store.ModeSafe) {
			t.Fatalf("%s: made %+v", mode, r)
		}
		for _, step := range []struct{ args, yes, card string }{
			{`"do":"change","prompt":"Run them twice"`, "Change routine", `Change the routine "Nightly tests"? It then runs every day at 02:00`},
			{`"do":"change","enabled":false`, "Pause routine", `Pause the routine "Nightly tests"?`},
			{`"do":"change","prompt":"Run them once"`, "Change routine", `Change the routine "Nightly tests"? It stays paused until it is resumed. It then runs every day at 02:00, in Safe mode`},
			{`"do":"change","enabled":true`, "Resume routine", `Resume the routine "Nightly tests"? It runs every day at 02:00`},
			{`"do":"run"`, "Start routine", `Start the routine "Nightly tests" now? It runs in Safe mode`},
			{`"do":"delete"`, "Delete routine", `Delete the routine "Nightly tests" and its run history?`},
		} {
			res, card := routineCall(t, m, conv, fmt.Sprintf(`{%s,"id":%q}`, step.args, id), step.yes)
			if res.Failed || !strings.HasPrefix(card, step.card) {
				t.Fatalf("%s: %s = %+v, card %q", mode, step.args, res, card)
			}
		}
	}
}

// A Safe Thread cannot put its own words into a routine that runs in Allow
// all; it can pause it.
func TestAgentCannotRewriteARoutineAboveItsMode(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createSession(t, m, prov)
	r, err := m.features.routines.Create(caller.ProjectID, routines.Input{Name: new("Owner's"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}, nil)
	noErr(t, err)
	change := func(set, yes string) (agentapi.HostToolResult, string) {
		return routineCall(t, m, conv, fmt.Sprintf(`{"do":"change","id":%q,%s}`, r.ID, set), yes)
	}
	if res, card := change(`"prompt":"mine"`, ""); !res.Failed || card != "" || !strings.Contains(res.Text, "higher mode than this thread") {
		t.Fatalf("rewritten = %+v, card %q", res, card)
	}
	if res, _ := change(`"enabled":false`, "Pause routine"); res.Failed || routine(t, m, caller.ProjectID, r.ID).Enabled {
		t.Fatalf("paused = %+v", res)
	}
	if res, _ := change(`"prompt":"mine","mode":"safe"`, "Change routine"); res.Failed || routine(t, m, caller.ProjectID, r.ID).Mode != string(store.ModeSafe) {
		t.Fatalf("lowered = %+v", res)
	}
	// Leaving Allow all while the card waits counts too.
	setSession(m, caller.ID, func(s *webSession) { s.mode, s.budget.limit = store.ModeYolo, store.Budget{Credits: 5} })
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, _ := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, CallID: "late", Arguments: json.RawMessage(`{"op":"routine","args":{"do":"create",` + nightlyRoutine + `}}`)})
		done <- res
	}()
	var card agentapi.Interaction
	waitUntil(t, "the card", func() bool {
		for _, ix := range detail(t, m, caller.ID).Interactions {
			if ix.ToolCallID == "late" {
				card = ix
			}
		}
		return card.ID != ""
	})
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeSafe })
	_, err = m.Answer(caller.ID, card.ID, agentapi.Answer{Answers: [][]string{{"Create routine"}}})
	noErr(t, err)
	if res := <-done; !res.Failed || !strings.Contains(res.Text, "higher mode than this thread") || len(m.features.routines.List(caller.ProjectID)) != 1 {
		t.Fatalf("after leaving Allow all = %+v", res)
	}
}

func TestAgentRoutineRefusals(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	other := namedProject(t, m, "Elsewhere")
	in := routines.Input{Name: new("There"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}
	there, err := m.features.routines.Create(other, in, nil)
	noErr(t, err)
	refused := func(args, want string) {
		t.Helper()
		if res, card := routineCall(t, m, conv, args, ""); !res.Failed || card != "" || !strings.Contains(res.Text, want) {
			t.Errorf("%s = %+v, card %q; want %q", args, res, card, want)
		}
	}
	// Only the Project's own routines, and only what the op takes.
	for _, do := range []string{`"do":"change","enabled":false`, `"do":"run"`, `"do":"delete"`} {
		refused(fmt.Sprintf(`{%s,"id":%q}`, do, there.ID), "no routine of this project")
	}
	refused(`{"do":"stop"}`, "do must be create, change, run or delete")
	refused(`{"do":"create","id":"x"}`, "create takes no id")
	refused(`{"do":"run"}`, "id is required")
	refused(`{"do":"change","id":"x"}`, "nothing to change")
	refused(`{"do":"delete","id":"x","name":"y"}`, "takes only id")
	refused(`{"do":"create","name":"n"}`, "name, prompt and schedule are required")
	// Only the owner gives a routine autopilot, subagents or their own devices.
	for _, field := range []string{"autopilot", "subagents", "my_computer", "my_browser"} {
		refused(fmt.Sprintf(`{"do":"create",%s,%q:true}`, nightlyRoutine, field), "unknown field")
		refused(fmt.Sprintf(`{"do":"change","id":"x",%q:true}`, field), "unknown field")
	}
	refused(`{"do":"create","name":"n","prompt":"p","schedule":{"kind":"daily"}}`, "time must be HH:MM")
	// Only the main agent of a Thread the owner started.
	for what, set := range map[string]func(*webSession){
		"a child":       func(s *webSession) { s.origin.spawnedBy = "parent" },
		"a routine run": func(s *webSession) { s.origin.routineID = "r" },
		"stopped":       func(s *webSession) { s.stop.ownerSeq = 1 },
		"at its budget": func(s *webSession) { s.budget.limit = store.Budget{Credits: 1, Reached: true} },
	} {
		setSession(m, caller.ID, set)
		if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, ""); !res.Failed || card != "" {
			t.Errorf("%s = %+v, card %q", what, res, card)
		}
		setSession(m, caller.ID, func(s *webSession) {
			s.origin.spawnedBy, s.origin.routineID, s.stop.ownerSeq, s.budget.limit = "", "", 0, store.Budget{}
		})
	}
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, AgentID: "sub", Arguments: json.RawMessage(`{"op":"routine","args":{"do":"create",` + nightlyRoutine + `}}`)})
	noErr(t, err)
	if !res.Failed || !strings.Contains(res.Text, "only the main agent") {
		t.Fatalf("a subagent = %+v", res)
	}
	// Runs spend outside the Thread's budget, so Allow all asks too.
	setSession(m, caller.ID, func(s *webSession) { s.budget.limit = store.Budget{Credits: 5} })
	res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, "Create routine")
	if res.Failed || !strings.Contains(card, "in Allow all") || !strings.Contains(card, "outside this thread's budget") {
		t.Fatalf("with a budget = %+v, card %q", res, card)
	}
	if res, card := routineCall(t, m, conv, fmt.Sprintf(`{"do":"change","id":%q,"enabled":false}`, routineRow(t, res)["id"]), ""); res.Failed || card != "" {
		t.Fatalf("pausing with a budget = %+v, card %q", res, card)
	}
	setSession(m, caller.ID, func(s *webSession) { s.budget.limit = store.Budget{} })
	for len(m.features.routines.List(caller.ProjectID)) < maxAgentRoutines {
		_, err := m.features.routines.Create(caller.ProjectID, in, nil)
		noErr(t, err)
	}
	refused(`{"do":"create",`+nightlyRoutine+`}`, fmt.Sprintf("already has %d routines", maxAgentRoutines))
}

// The limit holds where the routine is added: two calls that both found room
// add one.
func TestAgentRoutineLimitHoldsForCallsAtOnce(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createSession(t, m, prov)
	in := routines.Input{Name: new("Mine"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}
	for range maxAgentRoutines - 1 {
		_, err := m.features.routines.Create(caller.ProjectID, in, nil)
		noErr(t, err)
	}
	done := make(chan agentapi.HostToolResult, 2)
	for _, id := range []string{"one", "two"} {
		go func() {
			res, _ := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, CallID: id, Arguments: json.RawMessage(`{"op":"routine","args":{"do":"create",` + nightlyRoutine + `}}`)})
			done <- res
		}()
	}
	var cards []agentapi.Interaction
	waitUntil(t, "both cards", func() bool {
		cards = detail(t, m, caller.ID).Interactions
		return len(cards) == 2
	})
	for _, card := range cards {
		_, err := m.Answer(caller.ID, card.ID, agentapi.Answer{Answers: [][]string{{"Create routine"}}})
		noErr(t, err)
	}
	refused := 0
	for range cards {
		if res := <-done; res.Failed {
			refused++
			if !strings.Contains(res.Text, "already has 20 routines") {
				t.Errorf("refused with %q", res.Text)
			}
		}
	}
	if n := len(m.features.routines.List(caller.ProjectID)); n != maxAgentRoutines || refused != 1 {
		t.Fatalf("%d routines, %d refused", n, refused)
	}
}

// readCtx tells when the code under test first looks at it.
type readCtx struct {
	context.Context
	read func()
}

func (c readCtx) Err() error {
	c.read()
	return c.Context.Err()
}

// What needed no card is refused when the Thread left Allow all or got a
// budget since: the owner was not asked.
func TestAgentRoutineWithoutACardNeedsAllowAllToTheEnd(t *testing.T) {
	t.Parallel()
	left := func(_ *Manager, s *webSession) {
		s.mode, s.modeChange.leftYolo = store.ModeSafe, s.modeChange.leftYolo+1
	}
	back := func(_ *Manager, s *webSession) { s.modeChange.leftYolo++ }
	budget := func(_ *Manager, s *webSession) { s.budget.limit = store.Budget{Credits: 5} }
	peer := func(_ *Manager, s *webSession) { s.peers.led = true }
	off := func(m *Manager, _ *webSession) { m.settings.AllowAllLaunch = false }
	const (
		create = `{"do":"create",` + nightlyRoutine + `,"mode":"safe"}`
		change = `{"do":"change","id":%q,"name":"Renamed","mode":"safe"}`
		pause  = `{"do":"change","id":%q,"enabled":false}`
		run    = `{"do":"run","id":%q}`
		remove = `{"do":"delete","id":%q}`
	)
	for name, tc := range map[string]struct {
		args  string
		since func(*Manager, *webSession)
		ok    bool
	}{
		"create, left": {create, left, false}, "create, budget": {create, budget, false}, "create, back": {create, back, false},
		"change, left": {change, left, false}, "change, budget": {change, budget, false},
		"run, left": {run, left, false}, "run, budget": {run, budget, false},
		"delete, left": {remove, left, false}, "pause, left": {pause, left, false},
		"create, joined": {create, peer, false}, "change, joined": {change, peer, false}, "run, joined": {run, peer, false},
		"create, off": {create, off, false}, "change, off": {change, off, false}, "run, off": {run, off, false},
		// None of these is a reason to keep a routine going.
		"delete, budget": {remove, budget, true}, "pause, budget": {pause, budget, true},
		"delete, joined": {remove, peer, true}, "pause, off": {pause, off, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, _ := newRoutineManager(t)
			caller, _ := createTask(t, m, prov, "yolo")
			held, err := m.features.routines.Create(caller.ProjectID, routines.Input{Name: new("Mine"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}, nil)
			noErr(t, err)
			args := tc.args
			if strings.Contains(args, "%q") {
				args = fmt.Sprintf(args, held.ID)
			}
			// The call reads the Thread, then waits here for the routines.
			read, done := make(chan struct{}), make(chan error, 1)
			ctx := readCtx{t.Context(), sync.OnceFunc(func() { close(read) })}
			holdRoutines(m, func() {
				go func() {
					_, err := m.uamRoutine(ctx, agentapi.HostToolCall{TaskID: caller.ID, CallID: "call"}, json.RawMessage(args))
					done <- err
				}()
				<-read
				setSession(m, caller.ID, func(s *webSession) { tc.since(m, s) })
			})
			err = <-done
			list := m.features.routines.List(caller.ProjectID)
			if tc.ok {
				noErr(t, err)
				return
			}
			if err == nil || !strings.Contains(err.Error(), "changed") {
				t.Errorf("err = %v", err)
			}
			if len(list) != 1 || list[0].Name != "Mine" || !list[0].Enabled || len(list[0].Runs) != 0 {
				t.Errorf("routines = %+v", list)
			}
		})
	}
}

// The last check stands where the routine starts or goes: refused there,
// nothing happened.
func TestARoutineCheckedLastStaysAsItWas(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, _ := createTask(t, m, prov, "yolo")
	held, err := m.features.routines.Create(caller.ProjectID, routines.Input{Name: new("Mine"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}, nil)
	noErr(t, err)
	refuse := func(routines.Routine, int) error { return errRoutineAboveMode }
	if _, err := m.features.routines.Fire(held.ID, refuse); !errors.Is(err, errRoutineAboveMode) {
		t.Errorf("run = %v", err)
	}
	if err := m.features.routines.Delete(held.ID, refuse); !errors.Is(err, errRoutineAboveMode) {
		t.Errorf("delete = %v", err)
	}
	if list := m.features.routines.List(caller.ProjectID); len(list) != 1 || len(list[0].Runs) != 0 {
		t.Fatalf("routines = %+v", list)
	}
}

func TestScheduleText(t *testing.T) {
	t.Parallel()
	for want, s := range map[string]store.RoutineSchedule{
		"every day at 02:00":                    {Kind: store.ScheduleDaily, Time: "02:00"},
		"every weekday at 09:30":                {Kind: store.ScheduleWeekdays, Time: "09:30"},
		"every Monday at 08:00":                 {Kind: store.ScheduleWeekly, Time: "08:00", Weekday: 1},
		"every hour":                            {Kind: store.ScheduleHours, Hours: 1},
		"every 6 hours":                         {Kind: store.ScheduleHours, Hours: 6},
		"once, on 2026-12-24 at 02:00":          {Kind: store.ScheduleOnce, Date: "2026-12-24", Time: "02:00"},
		`when an issue gets the label "triage"`: {Kind: store.ScheduleIssueLabel, Label: "triage"},
		"when a pull or merge request opens":    {Kind: store.ScheduleRequestOpened},
		"when a pipeline fails":                 {Kind: store.SchedulePipelineFailed},
	} {
		if got := scheduleText(s); got != want {
			t.Errorf("scheduleText(%+v) = %q, want %q", s, got, want)
		}
	}
}
