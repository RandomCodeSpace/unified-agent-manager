package web

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/computer"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// refusedRun is in the refusal of a call that a run may not make.
const refusedRun = "an automated run can use"

// devices are the owner's own computer and browser of a conversation: which of
// them its tools have, and which of them take a call.
type devices struct{ computer, browser bool }

// offered are the devices in the tools of conv. What the tool says of the
// browser on the server does not depend on them.
func offered(t *testing.T, conv *agenttest.Conversation) (got devices) {
	t.Helper()
	tools := conv.Request().Tools
	i := slices.IndexFunc(tools, func(x agentapi.HostTool) bool { return x.Name == browser.ToolName })
	if i < 0 {
		t.Fatal("the browser on the server is gone")
	}
	switch tools[i].Description {
	case browser.Offer{Owner: true, Server: true}.Tool().Description:
		got.browser = true
	case browser.Offer{Server: true}.Tool().Description:
	default:
		t.Fatalf("the browser is offered as %q", tools[i].Description)
	}
	got.computer = slices.ContainsFunc(tools, func(x agentapi.HostTool) bool { return x.Name == computer.ToolName })
	return got
}

// taken are the devices that take a call now, also one that the provider lets
// through for a tool that it was not given.
func (f approvalFixture) taken(t *testing.T) devices {
	t.Helper()
	takes := func(tool, args string) bool {
		res := f.conv.Request().CallTool(t.Context(), agentapi.HostToolCall{Name: tool, TaskID: f.s.id, CallID: mustUUID(t), Arguments: json.RawMessage(args)})
		if res.Failed && !strings.Contains(res.Text, refusedRun) && !strings.Contains(res.Text, `no browser "owner"`) {
			t.Fatalf("a call failed for a different reason: %s", res.Text)
		}
		return !res.Failed
	}
	return devices{computer: takes(computer.ToolName, `{"command":"Get-Item a"}`), browser: takes(browser.ToolName, `{"browser":"owner"}`)}
}

// ownerDevicesOn turns on the owner's computer, which runs Get-Item without a
// question, their browser, which does not ask, and the browser on the server.
func ownerDevicesOn(t *testing.T, m *Manager) (bin string) {
	t.Helper()
	computerOn(t, m)
	bin = browsersOn(t, m)
	noErr(t, os.Remove(filepath.Join(bin, "wait")))
	noErr(t, core{m: m}.ChangeComputer(func(c *store.WebComputer) error {
		c.Rules = []store.WebComputerRule{{Text: "Get-Item *"}}
		return nil
	}))
	return bin
}

// startRun runs the routine id, and gives the Thread of the run.
func startRun(t *testing.T, m *Manager, prov *agenttest.Provider, project, id string) approvalFixture {
	t.Helper()
	run := runNow(t, m, project, id)
	return approvalFixture{m: m, s: budgetSession(t, m, run.TaskID), conv: taskConv(t, prov, run.TaskID)}
}

// changeRoutine is the owner's edit of a routine.
func changeRoutine(t *testing.T, m *Manager, id string, in routines.Input) routines.Routine {
	t.Helper()
	edited, err := m.features.routines.Update(id, in, nil)
	noErr(t, err)
	return edited
}

// A run has the owner's own computer and browser only when its routine has the
// switch, and only while the setting is on. A new routine has neither, and one
// from before the switches has neither. The browser on the server is always there.
func TestRoutineHasTheOwnersDevicesByChoice(t *testing.T) {
	m, prov, st, project := newRoutineManager(t)
	old := mustRoutine(t, m, project, hourly("From before"))
	noErr(t, m.Shutdown(t.Context()))
	noErr(t, st.Update(func(cfg *store.Config) error {
		var fields map[string]any
		data, err := json.Marshal(cfg.WebRoutines[old.ID])
		noErr(t, err)
		noErr(t, json.Unmarshal(data, &fields))
		delete(fields, "my_computer")
		delete(fields, "my_browser")
		data, err = json.Marshal(fields)
		noErr(t, err)
		var r store.WebRoutine
		noErr(t, json.Unmarshal(data, &r))
		cfg.WebRoutines[old.ID] = r
		return nil
	}))
	m = startManager(t, st, prov)
	ownerDevicesOn(t, m)
	for name, c := range map[string]struct {
		in   routines.Input
		want devices
	}{
		"new":          {routines.Input{}, devices{}},
		"computer":     {routines.Input{MyComputer: new(true)}, devices{computer: true}},
		"browser":      {routines.Input{MyBrowser: new(true)}, devices{browser: true}},
		"both":         {routines.Input{MyComputer: new(true), MyBrowser: new(true)}, devices{true, true}},
		"turned off":   {routines.Input{MyComputer: new(false), MyBrowser: new(false)}, devices{}},
		"Safe":         {routines.Input{Mode: new("safe"), MyComputer: new(true)}, devices{computer: true}},
		"from before":  {routines.Input{}, devices{}},
		"off settings": {routines.Input{MyComputer: new(true), MyBrowser: new(true)}, devices{}},
	} {
		id := old.ID
		if name != "from before" {
			in := hourly(name)
			in.Mode, in.MyComputer, in.MyBrowser = c.in.Mode, c.in.MyComputer, c.in.MyBrowser
			r := mustRoutine(t, m, project, in)
			if want := name == "off settings"; r.MyComputer != (c.want.computer || want) || r.MyBrowser != (c.want.browser || want) {
				t.Errorf("%s: created = %+v", name, r)
			}
			id = r.ID
		}
		if name == "off settings" {
			_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": false, "my_browser": false}})
			noErr(t, err)
		}
		f := startRun(t, m, prov, project, id)
		if got := offered(t, f.conv); got != c.want {
			t.Errorf("%s: the run is offered %+v, want %+v", name, got, c.want)
		}
		if name == "off settings" {
			_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": true, "my_browser": true}})
			noErr(t, err)
			continue
		}
		if got := f.taken(t); got != c.want {
			t.Errorf("%s: the run can call %+v, want %+v", name, got, c.want)
		}
	}
	// A Thread of the owner has both.
	sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name(), Model: "m1"})
	noErr(t, err)
	if got := offered(t, taskConv(t, prov, sum.ID)); got != (devices{true, true}) {
		t.Errorf("a Thread of the owner is offered %+v", got)
	}
}

// The switches are saved with the routine, and an edit of something else keeps
// them, also while the settings are off. A routine without them is saved as an
// older version does it.
func TestRoutineKeepsTheChoiceOfDevices(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	in := hourly("Deps check")
	in.MyBrowser = new(true)
	r := mustRoutine(t, m, project, in)
	saved := func() (store.WebRoutine, string) {
		cfg, err := st.Load()
		noErr(t, err)
		data, err := json.Marshal(cfg.WebRoutines[r.ID])
		noErr(t, err)
		return cfg.WebRoutines[r.ID], string(data)
	}
	if got := changeRoutine(t, m, r.ID, routines.Input{Name: new("Renamed"), MyComputer: new(true)}); !got.MyComputer || !got.MyBrowser {
		t.Fatalf("an edit = %+v", got)
	}
	if got, _ := saved(); !got.MyComputer || !got.MyBrowser {
		t.Fatalf("saved = %+v", got)
	}
	changeRoutine(t, m, r.ID, routines.Input{MyComputer: new(false), MyBrowser: new(false)})
	if got, data := saved(); got.MyComputer || got.MyBrowser || strings.Contains(data, "my_") {
		t.Fatalf("saved = %s", data)
	}
}

// The switches count for the run that goes on, as they are now, also for what
// the owner writes in it. After the run its Thread is one like any other.
func TestRoutineDevicesDuringAndAfterARun(t *testing.T) {
	m, prov, _, project := newRoutineManager(t)
	ownerDevicesOn(t, m)
	on, off := routines.Input{MyComputer: new(true), MyBrowser: new(true)}, routines.Input{MyComputer: new(false), MyBrowser: new(false)}
	in := hourly("With both")
	in.MyComputer, in.MyBrowser = on.MyComputer, on.MyBrowser
	with, without := mustRoutine(t, m, project, in), mustRoutine(t, m, project, hourly("With none"))
	f, plain := startRun(t, m, prov, project, with.ID), startRun(t, m, prov, project, without.ID)
	if got := f.taken(t); got != (devices{true, true}) {
		t.Fatalf("a run with both can call %+v", got)
	}

	// Off during the run: it loses the browser that it has, and gets no other.
	if n := len(f.browserSessions()); n != 1 {
		t.Fatalf("%d sessions in browsers", n)
	}
	changeRoutine(t, m, with.ID, off)
	waitUntil(t, "the end of the session", func() bool { return len(f.browserSessions()) == 0 })
	mustSubmit(t, m, f.s.id, "use my computer for it", mustUUID(t), ModeSteer, SubmissionAccepted)
	if got := f.taken(t); got != (devices{}) {
		t.Fatalf("switched off during the run, it can call %+v", got)
	}
	changeRoutine(t, m, with.ID, on)
	if got := f.taken(t); got != (devices{true, true}) {
		t.Fatalf("switched on again, it can call %+v", got)
	}

	// A command that waits for the owner, or runs, ends with the switch.
	done := f.powershell(t, "calc")
	f.computerQuestion(t)
	changeRoutine(t, m, with.ID, off)
	if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, refusedRun) {
		t.Fatalf("a question when the switch went off = %+v", res)
	}

	// Another routine, and the switch of one, do not matter to the other.
	if got := plain.taken(t); got != (devices{}) {
		t.Fatalf("a run with none can call %+v", got)
	}

	for _, x := range []approvalFixture{f, plain} {
		x.conv.EmitTurn(agentapi.TurnWorking, "")
		x.conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	checkRoutines(m)
	if got := f.taken(t); got != (devices{true, true}) {
		t.Fatalf("after the run, its Thread can call %+v", got)
	}
	// The conversation of the other one is as it was opened, until it opens again.
	if got := offered(t, plain.conv); got != (devices{}) {
		t.Fatalf("a run with none has %+v", got)
	}
	_, err := m.Close(plain.s.id)
	noErr(t, err)
	mustSubmit(t, m, plain.s.id, "use my computer for it", mustUUID(t), ModeSend, SubmissionAccepted)
	plain.conv = taskConv(t, prov, plain.s.id)
	if got := offered(t, plain.conv); got != (devices{true, true}) {
		t.Fatalf("after the run, its Thread opens with %+v", got)
	}
	plain.conv.EmitTurn(agentapi.TurnCompleted, "")
	// The next run of the routine has none again.
	next := startRun(t, m, prov, project, without.ID)
	if got := offered(t, next.conv); got != (devices{}) || next.taken(t) != (devices{}) {
		t.Fatalf("the next run is offered %+v", got)
	}
}
