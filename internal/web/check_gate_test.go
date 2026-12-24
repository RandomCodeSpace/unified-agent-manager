package web

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// gateCommand prints the file out and exits with the code in the file code,
// so a test sets each run's result before the turn ends.
const gateCommand = `cat out; exit "$(cat code)"`

// gateThread is a Thread whose Project's check command is gateCommand,
// with the check gate on unless off.
// gateThread is an Allow all Thread, the only mode the gate runs in.
func gateThread(t *testing.T, on bool) (*Manager, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	return gateThreadIn(t, on, store.ModeYolo)
}

func gateThreadIn(t *testing.T, on bool, mode store.Mode) (*Manager, SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	m, prov, _ := newTestManager(t)
	dir := t.TempDir()
	project := addProject(t, m, dir)
	command := gateCommand
	if _, err := m.patchProject(project, projectPatch{CheckCommand: &command}); err != nil {
		t.Fatal(err)
	}
	if on {
		if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}}); err != nil {
			t.Fatal(err)
		}
	}
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project, Name: "task", Mode: string(mode)})
	noErr(t, err)
	return m, sum, prov.Last(), dir
}

// Safe and Assisted Threads never run the gate: it would run code the agent
// edited without the approval those modes require.
func TestCheckGateRunsOnlyInAllowAll(t *testing.T) {
	t.Parallel()
	// The fake provider has no Assisted mode; Assisted takes the same path.
	for _, mode := range []store.Mode{store.ModeSafe} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()
			m, sum, conv, dir := gateThreadIn(t, true, mode)
			setCheck(t, dir, "FAIL\n", 1)
			ownerPrompt(t, m, sum, conv, "fix", editItem("e1"))
			waitUntil(t, "the turn's end", func() bool { return !busy(mustSummary(t, m, sum.ID).State) })
			if gateRunning(m, sum.ID) || countOf(m, "check_gate_runs") != 0 || len(gateNotes(t, m, sum.ID)) != 0 {
				t.Fatalf("the gate ran in %s: notes %q", mode, gateNotes(t, m, sum.ID))
			}
		})
	}
}

func setCheck(t *testing.T, dir, out string, code int) {
	t.Helper()
	noErr(t, os.WriteFile(filepath.Join(dir, "out"), []byte(out), 0o600))
	noErr(t, os.WriteFile(filepath.Join(dir, "code"), []byte{byte('0' + code)}, 0o600))
}

func editItem(id string) agentapi.Item {
	return agentapi.Item{ID: id, Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Input: `{"path":"a.go"}`, Status: agentapi.ToolCompleted}}
}

// ownerPrompt sends the owner's prompt and ends its turn with tools.
func ownerPrompt(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation, text string, tools ...agentapi.Item) {
	t.Helper()
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: text, RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	finishTurn(conv, text, "Done.", tools...)
}

// gateNotes are the check gate's notes in the Thread's transcript.
func gateNotes(t *testing.T, m *Manager, id string) []string {
	t.Helper()
	var out []string
	for _, it := range detail(t, m, id).Items {
		if it.Kind == agentapi.ItemNotice && strings.HasPrefix(it.Text, "UAM ran `") {
			out = append(out, it.Text)
		}
	}
	return out
}

func waitNotes(t *testing.T, m *Manager, id string, n int) []string {
	t.Helper()
	waitUntil(t, "the check gate's notes", func() bool { return len(gateNotes(t, m, id)) >= n })
	return gateNotes(t, m, id)
}

func gateRunning(m *Manager, id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].loops.gate != nil
}

// A failed check goes back to the agent once; the fixed turn's check passes
// and ends the gate.
func TestCheckGateSendsAFailureBackThenPasses(t *testing.T) {
	t.Parallel()
	m, sum, conv, dir := gateThread(t, true)
	setCheck(t, dir, "=== RUN   TestX\n--- FAIL: TestX (0.00s)\n    x_test.go:9: got 1\nFAIL\nFAIL\texample/x\t0.01s\n", 1)
	ownerPrompt(t, m, sum, conv, "fix it", editItem("e1"))
	sends := waitSends(t, conv, 2)
	prompt := sends[1]
	if !strings.HasPrefix(prompt, checkGatePromptLead) || !strings.Contains(prompt, "`"+gateCommand+"`") || !strings.Contains(prompt, "exit 1") ||
		!strings.Contains(prompt, "--- FAIL: TestX") || !strings.Contains(prompt, "round 1 of 2") {
		t.Fatalf("gate prompt = %q", prompt)
	}
	notes := waitNotes(t, m, sum.ID, 1)
	if want := "UAM ran `" + gateCommand + "` · 1 failed · sent the failures back (1 of 2)"; !strings.HasPrefix(notes[0], want+"\n\n```text\n=== RUN   TestX\n--- FAIL: TestX") {
		t.Fatalf("note = %q, want it to start %q and carry the output", notes[0], want)
	}
	// The note stays in the turn it checked: it begins before that turn's end.
	d := detail(t, m, sum.ID)
	var at time.Time
	for _, it := range d.Items {
		if strings.HasPrefix(it.Text, "UAM ran") {
			at = it.Time
		}
	}
	if end := d.TurnTimings[0].EndedAt; !at.Before(end) {
		t.Fatalf("note at %v, turn ended %v", at, end)
	}
	setCheck(t, dir, "ok  \texample/x\t0.01s\n", 0)
	finishTurn(conv, prompt, "Fixed.", editItem("e2"))
	notes = waitNotes(t, m, sum.ID, 2)
	if !strings.HasPrefix(notes[1], "UAM ran `"+gateCommand+"` · passed in ") || strings.Contains(notes[1], "```") {
		t.Fatalf("pass note = %q", notes[1])
	}
	waitUntil(t, "the gate's end", func() bool { return !gateRunning(m, sum.ID) })
	if n := len(conv.Sends()); n != 2 {
		t.Fatalf("%d sends after the pass, want 2", n)
	}
	if runs, prompts := countOf(m, "check_gate_runs"), countOf(m, "check_gate_prompts"); runs != 2 || prompts != 1 {
		t.Fatalf("runs %d, prompts %d", runs, prompts)
	}
}

// Two rounds per owner message; the third failure is shown, not sent. The
// owner's next message starts the rounds again.
func TestCheckGateStopsAfterTwoRounds(t *testing.T) {
	t.Parallel()
	m, sum, conv, dir := gateThread(t, true)
	setCheck(t, dir, "build failed: x.go:3:1: syntax error\n", 2)
	ownerPrompt(t, m, sum, conv, "fix it", editItem("e1"))
	for round := 1; round <= 2; round++ {
		sends := waitSends(t, conv, round+1)
		finishTurn(conv, sends[round], "Tried.", editItem("e"+string(rune('1'+round))))
	}
	notes := waitNotes(t, m, sum.ID, 3)
	if !strings.Contains(notes[1], "(2 of 2)") || !strings.HasPrefix(notes[2], "UAM ran `"+gateCommand+"` · build failed · not sent back: its 2 rounds were used\n\n") {
		t.Fatalf("notes = %q", notes)
	}
	waitUntil(t, "the gate's end", func() bool { return !gateRunning(m, sum.ID) })
	if d := detail(t, m, sum.ID); len(conv.Sends()) != 3 || len(d.Queue) != 0 {
		t.Fatalf("sends %d, queue %+v; want 3 and none", len(conv.Sends()), d.Queue)
	}
	ownerPrompt(t, m, sum, conv, "again", editItem("e9"))
	if sends := waitSends(t, conv, 5); !strings.Contains(sends[4], "round 1 of 2") {
		t.Fatalf("after the owner's message = %q", sends[4])
	}
}

// Nothing runs while the switch is off, after a turn without edits, or
// after a turn that did not complete, or with the owner's prompt waiting.
func TestCheckGateSkips(t *testing.T) {
	t.Parallel()
	cases := map[string]func(*testing.T, *Manager, SessionSummary, *agenttest.Conversation){
		"switch off": func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": false}})
			noErr(t, err)
			ownerPrompt(t, m, sum, conv, "fix", editItem("e1"))
		},
		"no edits": func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			ownerPrompt(t, m, sum, conv, "look")
		},
		"failed turn": func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "fix", RequestID: mustUUID(t)}); err != nil {
				t.Fatal(err)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(editItem("e1"))
			conv.EmitTurn(agentapi.TurnFailed, "rate limited")
		},
		"stopped turn": func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "fix", RequestID: mustUUID(t)}); err != nil {
				t.Fatal(err)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(editItem("e1"))
			if _, err := m.Cancel(sum.ID); err != nil {
				t.Fatal(err)
			}
			conv.EmitTurn(agentapi.TurnCancelled, "")
		},
		"owner prompt waiting": func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "fix", RequestID: mustUUID(t)}); err != nil {
				t.Fatal(err)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(editItem("e1"))
			waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
			if sub, err := m.Submit(sum.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil || sub.Status != SubmissionQueued {
				t.Fatalf("queue = %+v, %v", sub, err)
			}
			conv.EmitTurn(agentapi.TurnCompleted, "")
		},
	}
	for name, run := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, sum, conv, dir := gateThread(t, true)
			setCheck(t, dir, "FAIL\n", 1)
			run(t, m, sum, conv)
			// The waiting prompt starts the next turn as this one ends.
			waitUntil(t, "the turn's end", func() bool { return !busy(mustSummary(t, m, sum.ID).State) || len(conv.Sends()) == 2 })
			// The gate starts with the turn's end, under the same lock.
			if gateRunning(m, sum.ID) || countOf(m, "check_gate_runs") != 0 || len(gateNotes(t, m, sum.ID)) != 0 {
				t.Fatalf("the gate ran: notes %q", gateNotes(t, m, sum.ID))
			}
		})
	}
}

// The owner's new message, and settling the Thread, cancel a running check:
// it leaves no note and sends nothing.
func TestCheckGateIsCancelled(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"prompt", "settle"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			m, sum, conv, dir := gateThread(t, true)
			setCheck(t, dir, "", 1)
			command := "sleep 30"
			project := mustSummary(t, m, sum.ID).ProjectID
			_, err := m.patchProject(project, projectPatch{CheckCommand: &command})
			noErr(t, err)
			ownerPrompt(t, m, sum, conv, "fix", editItem("e1"))
			waitUntil(t, "the check", func() bool { return gateRunning(m, sum.ID) })
			started := time.Now()
			if how == "prompt" {
				_, err = m.Submit(sum.ID, PromptRequest{Text: "never mind", RequestID: mustUUID(t)})
			} else {
				_, err = m.Settle(sum.ID)
			}
			noErr(t, err)
			if gateRunning(m, sum.ID) {
				t.Fatal("the check still runs")
			}
			noErr(t, m.Shutdown(t.Context())) // waits for the check's goroutine
			if time.Since(started) > 10*time.Second || len(gateNotes(t, m, sum.ID)) != 0 || len(conv.Sends()) != map[string]int{"prompt": 2, "settle": 1}[how] {
				t.Fatalf("after %v: notes %q", time.Since(started), gateNotes(t, m, sum.ID))
			}
		})
	}
}

// A Project with no check command found and none set has no gate.
func TestCheckGateWithoutACommand(t *testing.T) {
	t.Parallel()
	m, sum, conv, _ := gateThread(t, true)
	empty := ""
	_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &empty})
	noErr(t, err)
	ownerPrompt(t, m, sum, conv, "fix", editItem("e1"))
	waitUntil(t, "the gate's end", func() bool { return !busy(mustSummary(t, m, sum.ID).State) && !gateRunning(m, sum.ID) })
	if len(gateNotes(t, m, sum.ID)) != 0 || len(conv.Sends()) != 1 {
		t.Fatalf("notes %q, sends %d", gateNotes(t, m, sum.ID), len(conv.Sends()))
	}
}

func TestDetectCheckCommand(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name          string
		files         map[string]string
		command, file string
	}{
		{"makefile test target", map[string]string{"Makefile": "build:\n\tgo build\ntest: build\n\tgo test ./...\n", "go.mod": "module x"}, "make test", "Makefile"},
		{"makefile without test", map[string]string{"Makefile": "test := 1\ntesting:\n\ttrue\n", "go.mod": "module x"}, "go test ./...", "go.mod"},
		{"pnpm", map[string]string{"package.json": `{"scripts":{"test":"vitest run"}}`, "pnpm-lock.yaml": ""}, "pnpm test", "package.json"},
		{"yarn", map[string]string{"package.json": `{"scripts":{"test":"jest"}}`, "yarn.lock": ""}, "yarn test", "package.json"},
		{"bun", map[string]string{"package.json": `{"scripts":{"test":"bun test"}}`, "bun.lock": ""}, "bun run test", "package.json"},
		{"npm", map[string]string{"package.json": `{"scripts":{"test":"jest"}}`}, "npm test", "package.json"},
		{"npm init placeholder", map[string]string{"package.json": `{"scripts":{"test":"echo \"Error: no test specified\" && exit 1"}}`}, "", ""},
		{"go module", map[string]string{"go.mod": "module x"}, "go test ./...", "go.mod"},
		{"nothing", map[string]string{"README.md": "hi"}, "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			for name, text := range c.files {
				noErr(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600))
			}
			if command, file := detectCheckCommand(dir); command != c.command || file != c.file {
				t.Fatalf("= %q, %q; want %q, %q", command, file, c.command, c.file)
			}
		})
	}
}

func TestCheckGateTailPutsFailuresFirst(t *testing.T) {
	t.Parallel()
	var out strings.Builder
	out.WriteString("--- FAIL: TestEarly (0.00s)\n")
	for range 2000 {
		out.WriteString("ok line of noise\n")
	}
	out.WriteString("FAIL\texample/x\t0.01s\n")
	tail := checkGateTail(out.String())
	if len(tail) > maxCheckGateTail || !strings.HasPrefix(tail, "--- FAIL: TestEarly") || !strings.HasSuffix(tail, "FAIL\texample/x\t0.01s") {
		t.Fatalf("tail of %d bytes: %q…%q", len(tail), tail[:40], tail[len(tail)-40:])
	}
}

// Failed tests are counted on the lines as printed, without a runner's stamps.
func TestCheckGateFailureCountsStampedTests(t *testing.T) {
	t.Parallel()
	out := "2026-12-15T05:13:32.905536Z 01O --- FAIL: TestGreet (0.00s)\n2026-12-15T05:13:32.905537Z 01O --- FAIL: TestFarewell (0.00s)\n2026-12-15T05:13:32.905538Z 01O FAIL\n"
	if got := checkGateFailure(checkResult{exit: 1, output: out}); got != "2 failed" {
		t.Fatalf("= %q, want %q", got, "2 failed")
	}
}

func TestCleanCheckCommand(t *testing.T) {
	t.Parallel()
	if got, err := cleanCommand("check_command", "  make check  "); err != nil || got != "make check" {
		t.Fatalf("= %q, %v", got, err)
	}
	for _, bad := range []string{"make `x`", "a\nb", strings.Repeat("x", maxCheckCommandBytes+1)} {
		if _, err := cleanCommand("check_command", bad); err == nil {
			t.Fatalf("%q was taken", bad)
		}
	}
}

// The switch is off until Settings turns it on; only on is stored. A
// Project's check command is checked and stored, "" goes back to the one
// found, and the found ones are listed by Project.
func TestCheckGateSettingsAndCommands(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	dir := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module x"), 0o600))
	project := addProject(t, m, dir)
	other := addProject(t, m, t.TempDir())
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	call := func(method, path, body string, want int) string {
		t.Helper()
		w := ts.do(method, path, body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("%s %s %s = %d %s, want %d", method, path, body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	if m.Settings().CheckGate {
		t.Fatal("on by default")
	}
	for _, body := range []string{`{"check_gate":null}`, `{"check_gate":"true"}`} {
		if got := call(http.MethodPatch, "/api/settings", body, http.StatusBadRequest); !strings.Contains(got, "check_gate must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if got := call(http.MethodPatch, "/api/settings", `{"check_gate":false}`, http.StatusOK); strings.Contains(got, "check_gate") {
		t.Fatalf("off = %s", got)
	}
	if got := call(http.MethodPatch, "/api/settings", `{"check_gate":true}`, http.StatusOK); !strings.Contains(got, `"check_gate":true`) {
		t.Fatalf("on = %s", got)
	}
	if got := call(http.MethodGet, "/api/check-commands", "", http.StatusOK); got != `{"`+project+`":{"command":"go test ./...","found_in":"go.mod"}}` {
		t.Fatalf("found = %s", got)
	}
	call(http.MethodPatch, "/api/projects/"+project, `{"check_command":"make `+"`x`"+`"}`, http.StatusBadRequest)
	if got := call(http.MethodPatch, "/api/projects/"+project, `{"check_command":" make check "}`, http.StatusOK); !strings.Contains(got, `"check_command":"make check"`) {
		t.Fatalf("set = %s", got)
	}
	cfg, err := st.Load()
	if err != nil || !cfg.WebSettings.CheckGate || cfg.WebProjects[project].CheckCommand != "make check" || cfg.WebProjects[other].CheckCommand != "" {
		t.Fatalf("stored %v, %+v, %v", cfg.WebSettings.CheckGate, cfg.WebProjects[project], err)
	}
	if got := call(http.MethodPatch, "/api/projects/"+project, `{"check_command":""}`, http.StatusOK); strings.Contains(got, "check_command") {
		t.Fatalf("cleared = %s", got)
	}
}

// A file is named as its folder spells it.
func TestNameInSpellsAFileAsItsFolderDoes(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeRepoFile(t, dir, "README.md", "")
	writeRepoFile(t, dir, "Makefile", "")
	for name, want := range map[string]string{"makefile": "Makefile", "Makefile": "Makefile", "GNUmakefile": "GNUmakefile"} {
		if got := nameIn(dir, name); got != want {
			t.Errorf("nameIn(%q) = %q, want %q", name, got, want)
		}
	}
}
