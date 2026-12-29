package web

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/computer"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// computerOn turns the setting on, with a script that answers each command with
// its own text.
func computerOn(t *testing.T, m *Manager) {
	t.Helper()
	script := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			feature.WriteJSON(w, http.StatusOK, map[string]string{"computer": "WORK-PC", "user": "me", "powershell": "5.1"})
			return
		}
		var order struct{ Command string }
		_ = json.NewDecoder(r.Body).Decode(&order)
		feature.WriteJSON(w, http.StatusOK, map[string]any{"output": "ran " + order.Command, "exit": 0, "error": "", "errors": false, "ended": ""})
	}))
	t.Cleanup(script.Close)
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": true}})
	noErr(t, err)
	noErr(t, core{m: m}.ChangeComputer(func(c *store.WebComputer) error {
		c.Port, c.Key = script.Listener.Addr().(*net.TCPAddr).Port, "k"
		return nil
	}))
}

// computerFixture has a Thread and the owner's computer.
func computerFixture(t *testing.T) approvalFixture {
	t.Helper()
	m, prov, _ := newTestManager(t)
	computerOn(t, m)
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, dir), Provider: prov.Name(), Mode: "yolo", Name: "Menu page"})
	noErr(t, err)
	return approvalFixture{m, budgetSession(t, m, sum.ID), taskConv(t, prov, sum.ID), dir}
}

func (f approvalFixture) powershell(t *testing.T, command string) <-chan agentapi.HostToolResult {
	t.Helper()
	args, err := json.Marshal(map[string]string{"command": command, "rule": "Get-Item *"})
	noErr(t, err)
	call := agentapi.HostToolCall{Name: computer.ToolName, TaskID: f.s.id, CallID: mustUUID(t), Arguments: args}
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := f.conv.CallTool(context.Background(), call)
		if err != nil {
			res = agentapi.HostToolResult{Failed: true, Text: err.Error()}
		}
		done <- res
	}()
	return done
}

func (f approvalFixture) computerQuestion(t *testing.T) (ix agentapi.Interaction) {
	t.Helper()
	waitUntil(t, "the question", func() bool {
		open := slices.DeleteFunc(slices.Clone(detail(t, f.m, f.s.id).Interactions), func(ix agentapi.Interaction) bool {
			return ix.State != agentapi.InteractionPending
		})
		if len(open) == 1 {
			ix = open[0]
		}
		return len(open) == 1
	})
	return ix
}

func TestComputerSetting(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	offered := func() (tool agentapi.HostTool) {
		sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name()})
		noErr(t, err)
		for _, x := range taskConv(t, prov, sum.ID).Request().Tools {
			if x.Name == computer.ToolName {
				tool = x
			}
		}
		return tool
	}
	if offered().Name != "" {
		t.Fatal("agents have the owner's computer by default")
	}
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": true}})
	noErr(t, err)
	if x := offered(); !x.MainAgentOnly || !x.OnDemand {
		t.Fatalf("turned on: %+v", x)
	}
}

// Allow all does not answer the question; the owner does, and the list then does.
func TestComputerQuestionInAllowAll(t *testing.T) {
	t.Parallel()
	f := computerFixture(t)
	done := f.powershell(t, "Get-Item a")
	ix := f.computerQuestion(t)
	if !strings.HasPrefix(ix.ID, "uam-computer-") || ix.Detail != "Get-Item a" || !slices.Equal(ix.Questions[0].Choices, []string{"Run once", "Always allow"}) {
		t.Fatalf("question = %+v", ix)
	}
	_, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Answers: [][]string{{"Always allow"}}})
	noErr(t, err)
	if res := awaitResult(t, done); res.Failed || !strings.Contains(res.Text, "ran Get-Item a") {
		t.Fatalf("result = %+v", res)
	}
	if res := awaitResult(t, f.powershell(t, "Get-Item b")); res.Failed {
		t.Fatalf("result = %+v", res)
	}
	done = f.powershell(t, "Get-Item b; calc")
	_, err = f.m.Answer(f.s.id, f.computerQuestion(t).ID, agentapi.Answer{Reject: true})
	noErr(t, err)
	if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, "does not want this command") {
		t.Fatalf("result = %+v", res)
	}
	want := ThreadComputer{Name: "WORK-PC", Commands: 2}
	if got := detail(t, f.m, f.s.id).Computer; got != want {
		t.Fatalf("the summary has %+v", got)
	}

	// The history shows it again after a restart, with the Thread's name.
	f.s.computer = ThreadComputer{}
	again := computer.NewWithRecords(core{m: f.m}, f.m.configDir(), f.m.store.Records())
	again.Load()
	if got := detail(t, f.m, f.s.id).Computer; got != want {
		t.Fatalf("after a restart: %+v", got)
	}
	mux := http.NewServeMux()
	again.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/computer/history", nil))
	if text := w.Body.String(); strings.Count(text, `"thread":"Menu page"`) != 3 || strings.Contains(text, "ran ") {
		t.Fatalf("history = %s", text)
	}
}

// A thread shows the computer only while the setting is on, and a call that
// comes late from a turn that the owner stopped does not start.
func TestComputerOffAndLateCalls(t *testing.T) {
	t.Parallel()
	f := computerFixture(t)
	noErr(t, core{m: f.m}.ChangeComputer(func(c *store.WebComputer) error {
		c.Rules = []store.WebComputerRule{{Text: "Get-Item a"}}
		return nil
	}))
	if res := awaitResult(t, f.powershell(t, "Get-Item a")); res.Failed {
		t.Fatalf("result = %+v", res)
	}
	for _, on := range []bool{false, true} {
		_, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": on}})
		noErr(t, err)
		if got := detail(t, f.m, f.s.id).Computer; (got == ThreadComputer{Name: "WORK-PC", Commands: 1}) != on {
			t.Fatalf("the setting is %v, the summary has %+v", on, got)
		}
	}
	_, err := f.m.Submit(f.s.id, PromptRequest{Text: "open the page", RequestID: mustUUID(t)})
	noErr(t, err)
	_, err = f.m.Cancel(f.s.id)
	noErr(t, err)
	if res := awaitResult(t, f.powershell(t, "Get-Item a")); !res.Failed || !strings.Contains(res.Text, "the turn was stopped") {
		t.Fatalf("after Stop: %+v", res)
	}
}

func TestStopAndSettingEndAComputerQuestion(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(f approvalFixture) error{
		"stop": func(f approvalFixture) error { _, err := f.m.Cancel(f.s.id); return err },
		"off": func(f approvalFixture) error {
			_, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_computer": false}})
			return err
		},
		"shutdown": func(f approvalFixture) error {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return f.m.Shutdown(ctx)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := computerFixture(t)
			_, err := f.m.Submit(f.s.id, PromptRequest{Text: "open the page", RequestID: mustUUID(t)})
			noErr(t, err)
			done := f.powershell(t, "Get-Item a")
			f.computerQuestion(t)
			noErr(t, end(f))
			if res := awaitResult(t, done); !res.Failed || strings.Contains(res.Text, "ran ") {
				t.Fatalf("result = %+v", res)
			}
		})
	}
}
