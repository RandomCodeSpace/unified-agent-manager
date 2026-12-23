package web

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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
		for _, ix := range m.sessions[id].interactions {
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
	do(fmt.Sprintf(`{"do":"change","id":%q,"schedule":{"kind":"hours","hours":6},"mode":"safe"}`, id))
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
	if rs := m.listRoutines(caller.ProjectID); len(rs) != 0 {
		t.Fatalf("left = %+v", rs)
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
		if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, confirmCancel); !res.Failed || card == "" || !strings.Contains(res.Text, "declined") || len(m.listRoutines(caller.ProjectID)) != 0 {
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
	r, err := m.CreateRoutine(caller.ProjectID, RoutineInput{Name: new("Owner's"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}})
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
	setSession(m, caller.ID, func(s *webSession) { s.mode, s.budget = store.ModeYolo, store.Budget{Credits: 5} })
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
	if res := <-done; !res.Failed || !strings.Contains(res.Text, "higher mode than this thread") || len(m.listRoutines(caller.ProjectID)) != 1 {
		t.Fatalf("after leaving Allow all = %+v", res)
	}
}

func TestAgentRoutineRefusals(t *testing.T) {
	t.Parallel()
	m, prov, _, _ := newRoutineManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	other := namedProject(t, m, "Elsewhere")
	in := RoutineInput{Name: new("There"), Prompt: new("p"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}}
	there, err := m.CreateRoutine(other, in)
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
	refused(`{"do":"create",`+nightlyRoutine+`,"autopilot":true}`, "unknown field")
	refused(`{"do":"create","name":"n","prompt":"p","schedule":{"kind":"daily"}}`, "time must be HH:MM")
	// Only the main agent of a Thread the owner started.
	for what, set := range map[string]func(*webSession){
		"a child":       func(s *webSession) { s.spawnedBy = "parent" },
		"a routine run": func(s *webSession) { s.routineID = "r" },
		"stopped":       func(s *webSession) { s.ownerStop = 1 },
		"at its budget": func(s *webSession) { s.budget = store.Budget{Credits: 1, Reached: true} },
	} {
		setSession(m, caller.ID, set)
		if res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, ""); !res.Failed || card != "" {
			t.Errorf("%s = %+v, card %q", what, res, card)
		}
		setSession(m, caller.ID, func(s *webSession) {
			s.spawnedBy, s.routineID, s.ownerStop, s.budget = "", "", 0, store.Budget{}
		})
	}
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, AgentID: "sub", Arguments: json.RawMessage(`{"op":"routine","args":{"do":"create",` + nightlyRoutine + `}}`)})
	noErr(t, err)
	if !res.Failed || !strings.Contains(res.Text, "only the main agent") {
		t.Fatalf("a subagent = %+v", res)
	}
	// Runs spend outside the Thread's budget, so Allow all asks too.
	setSession(m, caller.ID, func(s *webSession) { s.budget = store.Budget{Credits: 5} })
	res, card := routineCall(t, m, conv, `{"do":"create",`+nightlyRoutine+`}`, "Create routine")
	if res.Failed || !strings.Contains(card, "in Allow all") || !strings.Contains(card, "outside this thread's budget") {
		t.Fatalf("with a budget = %+v, card %q", res, card)
	}
	if res, card := routineCall(t, m, conv, fmt.Sprintf(`{"do":"change","id":%q,"enabled":false}`, routineRow(t, res)["id"]), ""); res.Failed || card != "" {
		t.Fatalf("pausing with a budget = %+v, card %q", res, card)
	}
	setSession(m, caller.ID, func(s *webSession) { s.budget = store.Budget{} })
	for len(m.listRoutines(caller.ProjectID)) < maxAgentRoutines {
		_, err := m.CreateRoutine(caller.ProjectID, in)
		noErr(t, err)
	}
	refused(`{"do":"create",`+nightlyRoutine+`}`, fmt.Sprintf("already has %d routines", maxAgentRoutines))
}

func TestScheduleText(t *testing.T) {
	t.Parallel()
	for want, s := range map[string]store.RoutineSchedule{
		"every day at 02:00":                    {Kind: store.ScheduleDaily, Time: "02:00"},
		"every weekday at 09:30":                {Kind: store.ScheduleWeekdays, Time: "09:30"},
		"every Monday at 08:00":                 {Kind: store.ScheduleWeekly, Time: "08:00", Weekday: 1},
		"every hour":                            {Kind: store.ScheduleHours, Hours: 1},
		"every 6 hours":                         {Kind: store.ScheduleHours, Hours: 6},
		`when an issue gets the label "triage"`: {Kind: store.ScheduleIssueLabel, Label: "triage"},
		"when a pull or merge request opens":    {Kind: store.ScheduleRequestOpened},
		"when a pipeline fails":                 {Kind: store.SchedulePipelineFailed},
	} {
		if got := scheduleText(s); got != want {
			t.Errorf("scheduleText(%+v) = %q, want %q", s, got, want)
		}
	}
}
