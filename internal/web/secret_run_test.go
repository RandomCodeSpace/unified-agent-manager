package web

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const testSecret = `Zq7/"Fake+Value"&31x`

func secretOn(t *testing.T, m *Manager) {
	t.Helper()
	on := true
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"secret_input": on}})
	noErr(t, err)
}

func newSecretFixture(t *testing.T) approvalFixture {
	t.Helper()
	m, prov, _ := newTestManager(t)
	secretOn(t, m)
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, dir), Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	return approvalFixture{m, budgetSession(t, m, sum.ID), taskConv(t, prov, sum.ID), dir}
}

// secretCall starts a uam_run_with_secret call and returns its card, or "" as
// the card's ID when the call ended without one, and the call's result.
func (f approvalFixture) secretCall(t *testing.T, command string) (agentapi.Interaction, <-chan agentapi.HostToolResult) {
	t.Helper()
	raw, err := json.Marshal(secretArgs{Command: command, Name: "FAKE_TOKEN", Reason: "The step needs a token."})
	noErr(t, err)
	call := agentapi.HostToolCall{Name: secretTool.Name, CallID: mustUUID(t), Arguments: raw}
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := f.conv.CallTool(t.Context(), call)
		if err != nil {
			res = agentapi.HostToolResult{Failed: true, Text: err.Error()}
		}
		done <- res
	}()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		for _, ix := range detail(t, f.m, f.s.id).Interactions {
			if ix.ToolCallID == call.CallID && ix.State == agentapi.InteractionPending {
				return ix, done
			}
		}
		if len(done) > 0 {
			return agentapi.Interaction{}, done
		}
	}
	t.Fatal("no secret card and no result")
	return agentapi.Interaction{}, nil
}

func awaitResult(t *testing.T, done <-chan agentapi.HostToolResult) agentapi.HostToolResult {
	t.Helper()
	select {
	case res := <-done:
		return res
	case <-time.After(10 * time.Second):
		t.Fatal("the call did not end")
		return agentapi.HostToolResult{}
	}
}

func TestRunWithSecretHidesTheValue(t *testing.T) {
	t.Parallel()
	f := newSecretFixture(t)
	command := `test -n "$FAKE_TOKEN" && printf %s "$FAKE_TOKEN" > got; echo "plain $FAKE_TOKEN"; printf 'user:%s' "$FAKE_TOKEN" | base64; exit 3`
	ix, done := f.secretCall(t, command)
	if ix.Secret == nil || ix.Secret.Command != command || ix.Secret.Name != "FAKE_TOKEN" || ix.Secret.Cwd != f.s.workdir || ix.Secret.Program != "" || !strings.HasPrefix(ix.ID, "uam-secret-") {
		t.Fatalf("card = %+v, secret %+v", ix, ix.Secret)
	}
	answered, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Answers: [][]string{{testSecret}}})
	noErr(t, err)
	res := awaitResult(t, done)
	if got, err := os.ReadFile(filepath.Join(f.dir, "got")); err != nil || string(got) != testSecret {
		t.Fatalf("the command got %q, %v", got, err)
	}
	if !res.Failed || !strings.HasPrefix(res.Text, "Exit code 3.") || !strings.Contains(res.Text, "plain "+secretMask) {
		t.Fatalf("result = %+v", res)
	}
	// Nothing the browser, the agent or the state file gets holds the value.
	noErr(t, f.m.flush())
	state, err := os.ReadFile(f.m.store.Path())
	noErr(t, err)
	shown, err := json.Marshal(detail(t, f.m, f.s.id))
	noErr(t, err)
	reply, err := json.Marshal(answered)
	noErr(t, err)
	for where, text := range map[string]string{"result": res.Text, "state file": string(state), "detail": string(shown), "answer": string(reply)} {
		for _, form := range secretForms(testSecret) {
			if strings.Contains(text, form) {
				t.Errorf("the %s holds the secret as %q", where, form)
			}
		}
	}
}

func TestRunWithSecretRefusals(t *testing.T) {
	t.Parallel()
	f := newSecretFixture(t)
	for name, command := range map[string]string{
		"hidden text": "echo ok \u202e hidden",
		"escape":      "echo ok \x1b[2K",
		"too long":    "echo " + strings.Repeat("x", maxSecretCommand),
		"empty":       " ",
		"git guard":   "git reset --hard",
	} {
		if ix, done := f.secretCall(t, command); ix.ID != "" {
			t.Errorf("%s: asked the owner", name)
		} else if res := awaitResult(t, done); !res.Failed {
			t.Errorf("%s: result = %+v", name, res)
		}
	}

	valid := secretArgs{Command: "echo ok", Name: "FAKE_TOKEN", Reason: "The step needs a token."}
	for name, change := range map[string]func(*secretArgs, *agentapi.HostToolCall){
		"lower case name": func(a *secretArgs, _ *agentapi.HostToolCall) { a.Name = "fake_token" },
		"no reason":       func(a *secretArgs, _ *agentapi.HostToolCall) { a.Reason = "" },
		"two-line reason": func(a *secretArgs, _ *agentapi.HostToolCall) { a.Reason = "ok\nsecond" },
		"subagent":        func(_ *secretArgs, c *agentapi.HostToolCall) { c.AgentID = "helper" },
		"no call ID":      func(_ *secretArgs, c *agentapi.HostToolCall) { c.CallID = "" },
	} {
		a, call := valid, agentapi.HostToolCall{Name: secretTool.Name, TaskID: f.s.id, CallID: mustUUID(t)}
		change(&a, &call)
		var err error
		call.Arguments, err = json.Marshal(a)
		noErr(t, err)
		if res := f.m.runWithSecret(t.Context(), f.s.id, call); !res.Failed {
			t.Errorf("%s: result = %+v", name, res)
		}
	}
	unknown := agentapi.HostToolCall{TaskID: f.s.id, CallID: mustUUID(t), Arguments: json.RawMessage(`{"value":"x"}`)}
	if res := f.m.runWithSecret(t.Context(), f.s.id, unknown); !res.Failed {
		t.Errorf("unknown argument: result = %+v", res)
	}

	ix, done := f.secretCall(t, "echo one")
	if other, busy := f.secretCall(t, "echo two"); other.ID != "" || !strings.Contains(awaitResult(t, busy).Text, "already waits") {
		t.Fatal("a second secret command was asked for at once")
	}
	// A refused answer keeps the card open and does not repeat the value.
	for _, bad := range []string{"", "abc", "two\nlines", strings.Repeat("x", maxSecretBytes+1)} {
		if _, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Answers: [][]string{{bad}}}); err == nil || bad != "" && strings.Contains(err.Error(), bad) {
			t.Fatalf("answer %.10q: %v", bad, err)
		}
	}
	_, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Reject: true})
	noErr(t, err)
	if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, "declined") {
		t.Fatalf("declined = %+v", res)
	}
	if again, done := f.secretCall(t, "echo one"); again.ID != "" || !strings.Contains(awaitResult(t, done).Text, "already declined") {
		t.Fatal("a declined command was asked for again")
	}

	f.m.mu.Lock()
	f.s.origin.spawnedBy = "parent"
	f.m.mu.Unlock()
	if ix, done := f.secretCall(t, "echo two"); ix.ID != "" || !strings.Contains(awaitResult(t, done).Text, "only a thread the owner started") {
		t.Fatal("a child thread asked for a secret")
	}

	off := false
	_, err = f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"secret_input": off}})
	noErr(t, err)
	if ix, done := f.secretCall(t, "echo three"); ix.ID != "" || !strings.Contains(awaitResult(t, done).Text, "turned secret input off") {
		t.Fatal("asked for a secret with the setting off")
	}
}

func TestStopAndShutdownEndASecretCommand(t *testing.T) {
	t.Parallel()
	for name, stop := range map[string]func(f approvalFixture) error{
		"stop": func(f approvalFixture) error { _, err := f.m.Cancel(f.s.id); return err },
		"shutdown": func(f approvalFixture) error {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return f.m.Shutdown(ctx)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newSecretFixture(t)
			_, err := f.m.Submit(f.s.id, PromptRequest{Text: "publish", RequestID: mustUUID(t)})
			noErr(t, err)
			ix, done := f.secretCall(t, "echo $$ > started; sleep 60")
			_, err = f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Answers: [][]string{{testSecret}}})
			noErr(t, err)
			var pid int
			waitUntil(t, "the command to start", func() bool {
				raw, _ := os.ReadFile(filepath.Join(f.dir, "started"))
				pid, _ = strconv.Atoi(strings.TrimSpace(string(raw)))
				return pid > 0
			})
			started := time.Now()
			noErr(t, stop(f))
			if err := syscall.Kill(pid, 0); name == "shutdown" && err == nil {
				t.Error("the command outlived the service")
			}
			if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, "stopped") || time.Since(started) > 30*time.Second {
				t.Fatalf("stopped after %s: %+v", time.Since(started), res)
			}
		})
	}
}

func TestSecretCommandKeepsTheEndOfALongOutput(t *testing.T) {
	t.Parallel()
	res, err := runSecretCommand(t.Context(), t.TempDir(), secretArgs{Command: `head -c 100000 /dev/zero | tr '\0' x; echo; echo the end`, Name: "FAKE_TOKEN"}, "abcdef")
	noErr(t, err)
	if res.Failed || !strings.Contains(res.Text, "Only the last 64 KB of the output are kept.") || !strings.HasSuffix(res.Text, "the end") || len(res.Text) > maxSecretOutput+200 {
		t.Fatalf("result of %d bytes: %.120q", len(res.Text), res.Text)
	}
}

// A broken byte inside the printed value must not split it for the mask and
// then go away.
func TestSecretWithABrokenByteStaysHidden(t *testing.T) {
	t.Parallel()
	res, err := runSecretCommand(t.Context(), t.TempDir(), secretArgs{Command: `printf 'abc\377def'`, Name: "FAKE_TOKEN"}, "abcdef")
	noErr(t, err)
	if strings.Contains(res.Text, "abcdef") || !strings.Contains(res.Text, secretMask) {
		t.Fatalf("result = %+v", res)
	}
}

func TestHideSecretForms(t *testing.T) {
	t.Parallel()
	long := testSecret + strings.Repeat("Ab9-", 40)
	wrap := func(s string, n int) string {
		var b strings.Builder
		for ; len(s) > n; s = s[n:] {
			b.WriteString(s[:n] + "\n")
		}
		return b.String() + s
	}
	b64 := base64.StdEncoding.EncodeToString
	for name, text := range map[string]string{
		"plain":            long,
		"twice":            long + long,
		"wrapped":          wrap(long, 80),
		"base64":           b64([]byte(long)),
		"base64 wrapped":   wrap(b64([]byte(long)), 76),
		"base64 shifted 1": b64([]byte("u" + long + "z")),
		"base64 shifted 2": b64([]byte("u:" + long + "zz")),
		"base64 url":       base64.RawURLEncoding.EncodeToString([]byte("abc" + long)),
		"hex wrapped":      wrap(hex.EncodeToString([]byte(long)), 60),
		"query":            url.QueryEscape(long),
		"json of Go":       strings.ReplaceAll(strings.ReplaceAll(long, `"`, `\"`), "&", `\u0026`),
		"json of others":   strings.ReplaceAll(long, `"`, `\"`),
	} {
		got, hidden := hideSecret("before "+text+" after", long, false)
		if !hidden || !strings.HasPrefix(got, "before ") || !strings.HasSuffix(got, " after") || len(got) > len("before  after")+2*len(secretMask)+8 {
			t.Errorf("%s: %q", name, got)
		}
	}
	if got, hidden := hideSecret("nothing here\n", long, false); hidden || got != "nothing here\n" {
		t.Errorf("unrelated text changed: %q", got)
	}
	// The kept end of a long output can start inside the value.
	if got, _ := hideSecret(long[10:]+strings.Repeat(" line\n", 400), long, true); strings.Contains(got, long[20:30]) {
		t.Errorf("a cut value shows: %.60q", got)
	}
}

func TestChildAnswerNoteLeavesOutASecret(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	dir := t.TempDir()
	project := addProject(t, m, dir)
	parent, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	child, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	m.mu.Lock()
	p, c := m.sessions[parent.ID], m.sessions[child.ID]
	c.origin.spawnedBy = p.id
	p.family.childThreads = []store.WebChildThread{{ID: c.id, Events: []store.WebChildEvent{{Kind: "ask", IX: "secret-1"}}}}
	ix := &interaction{Interaction: agentapi.Interaction{ID: "secret-1", Kind: agentapi.InteractionQuestion, Resolution: "answered", Questions: []agentapi.Question{{Text: "Password"}}, Secret: &agentapi.SecretRequest{Program: "git"}}}
	m.childAnswerLocked(c, ix, agentapi.Answer{Answers: [][]string{{testSecret}}})
	saved, err := json.Marshal([]any{p.family.childNotes, p.family.childThreads})
	m.mu.Unlock()
	noErr(t, err)
	var notes []any
	noErr(t, json.Unmarshal(saved, &notes))
	if text := string(saved); strings.Contains(text, "Fake") || !strings.Contains(text, "answered") {
		t.Fatalf("the parent agent got %s", text)
	}
}

func TestSecretInputSetting(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	open := func() agentapi.OpenRequest {
		sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name()})
		noErr(t, err)
		return taskConv(t, prov, sum.ID).Request()
	}
	if req := open(); m.Settings().SecretInput || req.SecretPrompts || slices.Contains(toolNames(req.Tools), secretTool.Name) {
		t.Fatalf("on by default: prompts %v, tools %v", req.SecretPrompts, toolNames(req.Tools))
	}
	secretOn(t, m)
	if req := open(); !req.SecretPrompts || !slices.Contains(toolNames(req.Tools), secretTool.Name) {
		t.Fatalf("turned on: prompts %v, tools %v", req.SecretPrompts, toolNames(req.Tools))
	}
	if cfg, err := st.Load(); err != nil || !cfg.WebSettings.SecretInput {
		t.Fatalf("stored %v, %v", cfg.WebSettings.SecretInput, err)
	}
	if !startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().SecretInput {
		t.Fatal("the setting did not survive a restart")
	}
	// A Thread the owner did not start gets neither.
	tools, call := m.taskToolsLocked("child", true)
	if slices.Contains(toolNames(tools), secretTool.Name) || !call(context.Background(), agentapi.HostToolCall{Name: secretTool.Name}).Failed {
		t.Fatal("a child thread can ask for a secret")
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	for body, want := range map[string]int{`{"secret_input":null}`: http.StatusBadRequest, `{"secret_input":"on"}`: http.StatusBadRequest, `{"secret_input":false}`: http.StatusOK} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts)); w.Code != want {
			t.Errorf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
	}
	if validateSecretAnswer(&agentapi.SecretRequest{}, [][]string{{"one"}, {"two"}}) == nil {
		t.Fatal("two answers were taken")
	}
	confirm := &agentapi.SecretRequest{Program: "ssh", Input: agentapi.SecretInputConfirm}
	if validateSecretAnswer(confirm, [][]string{{"no"}}) == nil || validateSecretAnswer(confirm, [][]string{{"yes"}}) != nil {
		t.Fatal("a host key check takes yes only")
	}
}
