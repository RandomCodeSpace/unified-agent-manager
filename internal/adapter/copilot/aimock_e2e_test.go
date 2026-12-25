package copilot

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The aimock suite runs the real provider against the real Copilot CLI with
// the model replaced by aimock (web/node_modules/@copilotkit/aimock), a local
// mock of the OpenAI API: no sign-in, no AI credits. It is opt-in, and once
// opted in a missing CLI, node or aimock fails instead of skipping.

// aimockModel is the custom model every aimock test selects.
var aimockModel = agentapi.CustomModel{Name: "mock", DisplayName: "Mock", ModelID: "mock-1", APIKey: "k"}

// mockFixture is one aimock fixture: {"match": ..., "response": ...} plus
// optional timing keys.
type mockFixture map[string]any

type aimockServer struct {
	url string
	mu  sync.Mutex
	out strings.Builder
}

// aimockRequest is the part of a journal entry the tests read.
type aimockRequest struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Body   struct {
		Model    string           `json:"model"`
		Messages []map[string]any `json:"messages"`
		Tools    []struct {
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tools"`
	} `json:"body"`
	Response struct {
		Status int `json:"status"`
	} `json:"response"`
}

// requireAimockE2E skips without UAM_AIMOCK_E2E=1, fails when a tool the
// suite needs is missing, and isolates the CLI from the developer's login,
// configuration and sessions: HOME is a fresh directory and no token or XDG
// directory is inherited.
func requireAimockE2E(t *testing.T) {
	t.Helper()
	if os.Getenv("UAM_AIMOCK_E2E") != "1" {
		t.Skip("set UAM_AIMOCK_E2E=1 to run the real CLI against aimock")
	}
	for _, tool := range []string{"copilot", "node"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Fatalf("UAM_AIMOCK_E2E=1 needs %s on PATH: %v", tool, err)
		}
	}
	if _, err := os.Stat(aimockCLI()); err != nil {
		t.Fatalf("UAM_AIMOCK_E2E=1 needs aimock (pnpm --dir web install, or UAM_AIMOCK_CLI): %v", err)
	}
	t.Setenv("HOME", t.TempDir())
	for _, k := range []string{"GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "COPILOT_HOME"} {
		t.Setenv(k, "")
		_ = os.Unsetenv(k)
	}
}

func aimockCLI() string {
	if path := os.Getenv("UAM_AIMOCK_CLI"); path != "" {
		return path
	}
	return filepath.Join("..", "..", "..", "web", "node_modules", "@copilotkit", "aimock", "dist", "cli.js")
}

// aimockModule is aimock's library beside its CLI, which
// testdata/aimock-serve.ts serves the fixtures with: the Copilot CLI ends
// each request with a reminder naming the tools behind tool search, and
// aimock's own CLI would match a fixture's prompt against that message.
func aimockModule(t *testing.T) string {
	t.Helper()
	path, err := filepath.Abs(filepath.Join(filepath.Dir(aimockCLI()), "index.js"))
	mustOK(t, err)
	return path
}

// startAimock serves fixtures on a free localhost port until the test ends.
// The info log is what reports the port.
// Strict mode answers an unmatched request with an error, so a request no
// fixture expects fails the turn. A failed test logs the journal and output.
func startAimock(t *testing.T, fixtures []mockFixture) *aimockServer {
	t.Helper()
	data, err := json.Marshal(map[string]any{"fixtures": fixtures})
	mustOK(t, err)
	file := filepath.Join(t.TempDir(), "fixtures.json")
	mustOK(t, os.WriteFile(file, data, 0o600))
	s := &aimockServer{}
	cmd := exec.Command("node", "--experimental-strip-types", filepath.Join("testdata", "aimock-serve.ts"), aimockModule(t), file) // #nosec G204 -- the test's own aimock and fixture file.
	stdout, err := cmd.StdoutPipe()
	mustOK(t, err)
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		t.Fatalf("start aimock: %v", err)
	}
	listening := make(chan string, 1)
	copied := make(chan struct{})
	go func() {
		defer close(copied)
		sc := bufio.NewScanner(stdout)
		for sc.Scan() {
			line := sc.Text()
			s.mu.Lock()
			s.out.WriteString(line + "\n")
			s.mu.Unlock()
			if _, url, ok := strings.Cut(line, "listening on "); ok {
				select {
				case listening <- strings.TrimSpace(url):
				default:
				}
			}
		}
	}()
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("aimock journal:\n%s", s.rawJournal())
		}
		_ = cmd.Process.Kill()
		<-copied
		_ = cmd.Wait()
		if t.Failed() {
			s.mu.Lock()
			t.Logf("aimock output:\n%s", s.out.String())
			s.mu.Unlock()
		}
	})
	select {
	case s.url = <-listening:
	case <-copied:
		t.Fatal("aimock exited before it listened")
	case <-time.After(20 * time.Second):
		t.Fatal("aimock did not listen within 20s")
	}
	return s
}

func (s *aimockServer) rawJournal() string {
	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(s.url + "/__aimock/journal")
	if err != nil {
		return err.Error()
	}
	defer func() { _ = resp.Body.Close() }()
	data, _ := io.ReadAll(resp.Body)
	return string(data)
}

// chats returns the chat completion requests aimock received, oldest first.
func (s *aimockServer) chats(t *testing.T) []aimockRequest {
	t.Helper()
	var all []aimockRequest
	if err := json.Unmarshal([]byte(s.rawJournal()), &all); err != nil {
		t.Fatalf("aimock journal: %v", err)
	}
	var out []aimockRequest
	for _, r := range all {
		if r.Method == http.MethodPost && r.Path == "/v1/chat/completions" {
			out = append(out, r)
		}
	}
	return out
}

// aimockThread is one conversation of a real provider whose only model is
// aimockModel served by mock.
type aimockThread struct {
	p    *webProvider
	conv agentapi.Conversation
	sink *recSink
	dir  string
}

// openAimock starts a provider on the real CLI and opens a new conversation
// in a fresh project directory. req fills in what the test needs beyond that.
func openAimock(t *testing.T, ctx context.Context, mock *aimockServer, req agentapi.OpenRequest) aimockThread {
	t.Helper()
	p := newWebProvider(newSDKClient, webPingInterval)
	// Never sweep CLIs this test did not start.
	p.swept = true
	m := aimockModel
	m.BaseURL = mock.url + "/v1"
	p.SetCustomModels([]agentapi.CustomModel{m})
	t.Cleanup(func() {
		sctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := p.Shutdown(sctx); err != nil {
			t.Errorf("Shutdown: %v", err)
		}
	})
	th := aimockThread{p: p, sink: &recSink{}, dir: req.Workdir}
	if th.dir == "" {
		th.dir = t.TempDir()
	}
	req.SessionID = uuid.NewString()
	req.Workdir, req.Model, req.Events = th.dir, aimockModel.SelectionID(), th.sink
	conv, err := p.Open(ctx, req)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	th.conv = conv
	return th
}

// send sends text and returns the turn it ends with.
func (th aimockThread) send(t *testing.T, ctx context.Context, text string) agentapi.Turn {
	t.Helper()
	from := len(th.sink.all())
	if err := th.conv.Send(ctx, agentapi.Prompt{Text: text}); err != nil {
		t.Fatalf("Send: %v", err)
	}
	return th.turnEnd(t, ctx, from)
}

// turnEnd waits for the first turn end emitted after event from.
func (th aimockThread) turnEnd(t *testing.T, ctx context.Context, from int) agentapi.Turn {
	t.Helper()
	e := awaitEvent(t, ctx, th.sink, from, "the turn to end", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventTurn && e.Turn.State != agentapi.TurnWorking
	})
	return *e.Turn
}

// awaitEvent polls sink until an event after from satisfies match or ctx ends.
func awaitEvent(t *testing.T, ctx context.Context, sink *recSink, from int, what string, match func(agentapi.Event) bool) agentapi.Event {
	t.Helper()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		evs := sink.all()
		for _, e := range evs[min(from, len(evs)):] {
			if match(e) {
				return e
			}
		}
		select {
		case <-ctx.Done():
			t.Fatalf("timed out waiting for %s", what)
		case <-tick.C:
		}
	}
}

// replies returns the main agent's assistant text in evs: the final items,
// the deltas streamed for them and how many deltas there were.
func replies(evs []agentapi.Event) (items, deltas string, chunks int) {
	for _, e := range evs {
		switch {
		case e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemAssistant && e.Item.AgentID == "":
			items += e.Item.Text
		case e.Kind == agentapi.EventDelta && e.Delta.Kind == agentapi.ItemAssistant:
			deltas += e.Delta.Text
			chunks++
		}
	}
	return items, deltas, chunks
}

// reply answers a prompt containing prompt with content.
func reply(prompt, content string) mockFixture {
	return mockFixture{"match": map[string]any{"userMessage": prompt}, "response": map[string]any{"content": content}}
}

// toolCall is one tool call of a mock model response.
func toolCall(id, name string, args map[string]any) map[string]any {
	return map[string]any{"id": id, "name": name, "arguments": args}
}

// toolRound answers prompt with calls, then the result of the call with id
// last with final. The result fixture comes first: the prompt is still the
// last user message when the results come back, and would match again.
func toolRound(prompt, last, final string, calls ...map[string]any) []mockFixture {
	return []mockFixture{
		{"match": map[string]any{"toolCallId": last}, "response": map[string]any{"content": final}},
		{"match": map[string]any{"userMessage": prompt}, "response": map[string]any{"toolCalls": calls}},
	}
}

// awaitPermission waits for the first pending permission emitted after from.
func (th aimockThread) awaitPermission(t *testing.T, ctx context.Context, from int) agentapi.Interaction {
	t.Helper()
	e := awaitEvent(t, ctx, th.sink, from, "a permission request", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventInteraction && e.Interaction.Kind == agentapi.InteractionPermission && e.Interaction.State == agentapi.InteractionPending
	})
	return *e.Interaction
}

// tool returns the latest state of tool call id.
func (th aimockThread) tool(id string) *agentapi.ToolCall {
	var got *agentapi.ToolCall
	for _, e := range th.sink.all() {
		if e.Kind == agentapi.EventItem && e.Item.ID == id && e.Item.Tool != nil {
			got = e.Item.Tool
		}
	}
	return got
}

func TestAimockPlainTurn(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const text = "Plain reply from the mock model, streamed in several chunks."
	mock := startAimock(t, []mockFixture{reply("say plain", text)})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	turn := th.send(t, ctx, "say plain")
	if turn.State != agentapi.TurnCompleted || turn.Model != aimockModel.SelectionID() {
		t.Fatalf("turn = %+v, want completed on %s", turn, aimockModel.SelectionID())
	}
	if items, deltas, chunks := replies(th.sink.all()); items != text || deltas != text || chunks < 2 {
		t.Fatalf("reply item %q, %d deltas %q; want %q streamed", items, chunks, deltas, text)
	}
	chats := mock.chats(t)
	if len(chats) != 1 || chats[0].Body.Model != aimockModel.ModelID || chats[0].Response.Status != http.StatusOK {
		t.Fatalf("model calls = %+v, want one to %s", chats, aimockModel.ModelID)
	}
	var tools []string
	for _, tool := range chats[0].Body.Tools {
		tools = append(tools, tool.Function.Name)
	}
	if !slices.Contains(tools, "bash") || slices.ContainsFunc(tools, func(name string) bool { return strings.Contains(name, "workflow") }) {
		t.Fatalf("tools of the request = %q, want the CLI's own without the workflow ones", tools)
	}
}

func TestAimockShellPermission(t *testing.T) {
	for _, tc := range []struct {
		decision string
		state    agentapi.InteractionState
		ran      bool
	}{
		{"approve_once", agentapi.InteractionAnswered, true},
		{"reject", agentapi.InteractionRejected, false},
	} {
		t.Run(tc.decision, func(t *testing.T) {
			requireAimockE2E(t)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			dir := t.TempDir()
			marker := filepath.Join(dir, "ran.txt")
			command := "printf ran > " + marker + " && echo wrote-marker"
			mock := startAimock(t, toolRound("run the shell", "call_shell", "Shell round finished.",
				toolCall("call_shell", "bash", map[string]any{"command": command, "description": "Write the marker file"})))
			th := openAimock(t, ctx, mock, agentapi.OpenRequest{Workdir: dir})
			from := len(th.sink.all())
			mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "run the shell"}))
			perm := th.awaitPermission(t, ctx, from)
			if !strings.Contains(perm.Detail, command) || perm.ToolCallID != "call_shell" {
				t.Fatalf("permission = %+v, want the command of call_shell", perm)
			}
			mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: tc.decision}))
			if turn := th.turnEnd(t, ctx, from); turn.State != agentapi.TurnCompleted {
				t.Fatalf("turn = %+v", turn)
			}
			if got := th.sink.interaction(perm.ID); got.State != tc.state {
				t.Fatalf("permission ended %+v, want %s", got, tc.state)
			}
			_, err := os.Stat(marker)
			if ran := err == nil; ran != tc.ran {
				t.Fatalf("command ran = %v, want %v", ran, tc.ran)
			}
			tool := th.tool("call_shell")
			items, _, _ := replies(th.sink.all())
			calls := len(mock.chats(t))
			if tc.ran {
				if tool == nil || tool.Status != agentapi.ToolCompleted || !strings.Contains(tool.Output, "wrote-marker") || items != "Shell round finished." || calls != 2 {
					t.Fatalf("approved: tool %+v, reply %q, %d model calls", tool, items, calls)
				}
				return
			}
			// The CLI ends the turn on a denial without asking the model again.
			if tool == nil || tool.Status != agentapi.ToolFailed || items != "" || calls != 1 {
				t.Fatalf("denied: tool %+v, reply %q, %d model calls", tool, items, calls)
			}
		})
	}
}

// git asks for a password over HTTP. The owner's answer reaches the server;
// no model request and no file the CLI writes holds it, also when the command
// prints it.
func TestAimockGitPasswordPrompt(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const password = "Fake-Probe-Value-31x"
	var signedIn atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if user, pw, _ := r.BasicAuth(); user != "probe" || pw != password {
			w.Header().Set("WWW-Authenticate", `Basic realm="probe"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		signedIn.Store(true)
		w.Header().Set("Content-Type", "application/x-git-upload-pack-advertisement")
		line := strings.Repeat("a", 40) + " refs/heads/main\x00 agent=probe\n"
		_, _ = fmt.Fprintf(w, "001e# service=git-upload-pack\n0000%04x%s0000", len(line)+4, line)
	}))
	defer srv.Close()
	// The helper prints what git would store: the password in clear.
	command := "git -c credential.helper= -c credential.helper='!f(){ cat >&2; }; f' ls-remote " + srv.URL + "/r.git"
	mock := startAimock(t, toolRound("list the branches", "call_shell", "Listed.",
		toolCall("call_shell", "bash", map[string]any{"command": command, "description": "List branches"})))
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{SecretPrompts: true})
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "list the branches"}))
	perm := th.awaitPermission(t, ctx, 0)
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once"}))
	for _, step := range []struct{ input, answer string }{{agentapi.SecretInputText, "probe"}, {agentapi.SecretInputSecret, password}} {
		e := awaitEvent(t, ctx, th.sink, 0, "git to ask for "+step.input, func(e agentapi.Event) bool {
			return e.Kind == agentapi.EventInteraction && e.Interaction.Secret != nil && e.Interaction.Secret.Input == step.input
		})
		if ix := e.Interaction; ix.Secret.Program != "git" || ix.Secret.Command != command {
			t.Fatalf("prompt = %+v", ix.Secret)
		}
		mustOK(t, th.conv.Respond(ctx, e.Interaction.ID, agentapi.Answer{Answers: [][]string{{step.answer}}}))
	}
	if turn := th.turnEnd(t, ctx, 0); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	if tool := th.tool("call_shell"); !signedIn.Load() || tool == nil || !strings.Contains(tool.Output, "refs/heads/main") || !strings.Contains(tool.Output, "password=******") {
		t.Fatalf("signed in %v, tool %+v", signedIn.Load(), tool)
	}
	if strings.Contains(mock.rawJournal(), password) {
		t.Fatal("a model request holds the password")
	}
	mustOK(t, th.p.Shutdown(ctx))
	mustOK(t, filepath.WalkDir(os.Getenv("HOME"), func(path string, d os.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		if info, err := d.Info(); err != nil || info.Size() > 8<<20 {
			return err // the CLI's own binaries
		}
		data, err := os.ReadFile(path)
		if err == nil && strings.Contains(string(data), password) {
			t.Errorf("%s holds the password", path)
		}
		return err
	}))
}

func TestAimockFileEditIsTracked(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	path := filepath.Join(dir, "notes.txt")
	mock := startAimock(t, toolRound("create the notes", "call_create", "Created the notes.",
		toolCall("call_create", "create", map[string]any{"path": path, "file_text": "first line\nsecond line\n"})))
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Workdir: dir})
	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "create the notes"}))
	perm := th.awaitPermission(t, ctx, from)
	if perm.ToolCallID != "call_create" {
		t.Fatalf("permission = %+v, want call_create's", perm)
	}
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once"}))
	if turn := th.turnEnd(t, ctx, from); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "first line\nsecond line\n" {
		t.Fatalf("file = %q, %v", data, err)
	}
	tool := th.tool("call_create")
	if tool == nil || tool.Status != agentapi.ToolCompleted || tool.EditEventID == "" ||
		len(tool.FileEdits) != 1 || tool.FileEdits[0].Path != path || tool.FileEdits[0].Kind != "create" || tool.FileEdits[0].Additions != 2 {
		t.Fatalf("create tool = %+v", tool)
	}
	diffs, err := th.conv.Diff(ctx)
	if err != nil || len(diffs) != 1 || diffs[0].Path != "notes.txt" || diffs[0].Status != "added" ||
		!strings.Contains(diffs[0].Patch, "+first line\n+second line") {
		t.Fatalf("session diff = %+v, %v", diffs, err)
	}
}

// A subagent writes a big file with a model that sends the file's text only
// when it is complete. The CLI reports nothing for that long, and the stall
// watch must leave the subagent alone.
func TestAimockSubagentWritesABigFileInSilence(t *testing.T) {
	requireAimockE2E(t)
	after := webStallAfter
	webStallAfter = 2 * time.Second
	t.Cleanup(func() { webStallAfter = after })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	path := filepath.Join(dir, "big.txt")
	text := strings.Repeat("one line of the big file\n", 200)
	mock := startAimock(t, []mockFixture{
		{"match": map[string]any{"toolCallId": "call_create"}, "response": map[string]any{"content": "The file is written."}},
		// The whole call in one chunk, 5 seconds after the request: longer
		// than the short bound, shorter than the long one.
		{"match": map[string]any{"userMessage": "write the big file"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_create", "create", map[string]any{"path": path, "file_text": text})}},
			"toolCallChunks": "atomic", "latency": 2500},
		{"match": map[string]any{"userMessage": "delegate the file"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_task", "task", map[string]any{"name": "writer", "description": "Write the file", "prompt": "write the big file", "agent_type": "general-purpose", "mode": "sync"})}}},
		{"match": map[string]any{}, "response": map[string]any{"content": "All done."}},
	})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Workdir: dir})
	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "delegate the file"}))
	await := func(what string, match func(agentapi.Event) bool) agentapi.Event {
		return awaitEvent(t, ctx, th.sink, from, what, func(e agentapi.Event) bool {
			if e.Kind == agentapi.EventSubagent && e.Subagent.Status == agentapi.SubagentCancelled {
				t.Fatalf("the subagent was cancelled: %q", e.Subagent.Error)
			}
			return match(e)
		})
	}
	perm := await("the subagent's question", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventInteraction && e.Interaction.State == agentapi.InteractionPending && e.Interaction.ToolCallID == "call_create"
	}).Interaction
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once"}))
	await("the subagent's end", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventSubagent && e.Subagent.Status == agentapi.SubagentCompleted
	})
	if data, err := os.ReadFile(path); err != nil || string(data) != text {
		t.Fatalf("file = %d bytes, %v", len(data), err)
	}
}

func TestAimockHostTools(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	shown := filepath.Join(dir, "report.md")
	mustOK(t, os.WriteFile(shown, []byte("# Report\n"), 0o600))
	var mu sync.Mutex
	var calls []agentapi.HostToolCall
	// uam_show_file is the adapter's own tool; uam_echo stands for the web
	// service's host tools (form, surface, ...), which CallTool runs.
	mock := startAimock(t, toolRound("use the uam tools", "call_echo", "Both uam tools answered.",
		toolCall("call_show", declarationToolName, map[string]any{"path": shown, "title": "Report"}),
		toolCall("call_echo", "uam_echo", map[string]any{"word": "teal"})))
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{
		Workdir:      dir,
		ValidateFile: func(_ context.Context, p string) (string, error) { return p, nil },
		Tools: []agentapi.HostTool{{Name: "uam_echo", Description: "Echo a word.", Parameters: map[string]any{
			"type": "object", "properties": map[string]any{"word": map[string]any{"type": "string"}}, "required": []string{"word"},
		}}},
		CallTool: func(_ context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
			mu.Lock()
			calls = append(calls, call)
			mu.Unlock()
			return agentapi.HostToolResult{Text: "echo-result-teal"}
		},
	})
	if turn := th.send(t, ctx, "use the uam tools"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	if show := th.tool("call_show"); show == nil || show.Status != agentapi.ToolCompleted || show.Declaration == nil ||
		show.Declaration.Path != shown || show.Declaration.Title != "Report" {
		t.Fatalf("uam_show_file = %+v", show)
	}
	mu.Lock()
	got := slices.Clone(calls)
	mu.Unlock()
	if len(got) != 1 || got[0].Name != "uam_echo" || got[0].CallID != "call_echo" || got[0].TaskID == "" || string(got[0].Arguments) != `{"word":"teal"}` {
		t.Fatalf("CallTool calls = %+v", got)
	}
	if echo := th.tool("call_echo"); echo == nil || echo.Status != agentapi.ToolCompleted || echo.Output != "echo-result-teal" {
		t.Fatalf("uam_echo = %+v", echo)
	}
	// Both results reached the model.
	chats := mock.chats(t)
	if len(chats) != 2 {
		t.Fatalf("model calls = %d, want 2", len(chats))
	}
	results := map[string]string{}
	for _, m := range chats[1].Body.Messages {
		if m["role"] == "tool" {
			id, _ := m["tool_call_id"].(string)
			results[id], _ = m["content"].(string)
		}
	}
	if !strings.Contains(results["call_show"], shown) || results["call_echo"] != "echo-result-teal" {
		t.Fatalf("tool results sent to the model = %q", results)
	}
	if items, _, _ := replies(th.sink.all()); items != "Both uam tools answered." {
		t.Fatalf("final reply = %q", items)
	}
}

// The way taskSystem asks for: one sql call finishes a step and starts the
// next, beside the next tool call of the work. The list is right while that
// tool still runs, and as the turn left it before the turn ends, also when
// the reply follows the last update at once.
func TestAimockTodosInOneCallBesideWork(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	sql := func(id, query string) map[string]any {
		return toolCall(id, "sql", map[string]any{"description": "Keep the todos", "query": query})
	}
	work := func(id string) map[string]any { return toolCall(id, "uam_work", map[string]any{"step": id}) }
	answer := func(after string, calls ...map[string]any) mockFixture {
		return mockFixture{"match": map[string]any{"toolCallId": after}, "response": map[string]any{"toolCalls": calls}}
	}
	mock := startAimock(t, []mockFixture{
		{"match": map[string]any{"toolCallId": "sql_d"}, "response": map[string]any{"content": "All done."}},
		answer("work_c", sql("sql_d", "UPDATE todos SET status = 'done' WHERE id = 'c'")),
		answer("work_b", sql("sql_c", "UPDATE todos SET status = 'done' WHERE id = 'b'; UPDATE todos SET status = 'in_progress' WHERE id = 'c'"), work("work_c")),
		answer("work_a", sql("sql_b", "UPDATE todos SET status = 'done' WHERE id = 'a'; UPDATE todos SET status = 'in_progress' WHERE id = 'b'"), work("work_b")),
		{"match": map[string]any{"userMessage": "work in steps"}, "response": map[string]any{"toolCalls": []map[string]any{
			sql("sql_a", "INSERT INTO todos (id, title, status) VALUES ('a', 'Read', 'in_progress'), ('b', 'Write', 'pending'), ('c', 'Check', 'pending'); INSERT INTO todo_deps (todo_id, depends_on) VALUES ('b', 'a'), ('c', 'b')"),
			work("work_a"),
		}}},
	})
	// Each uam_work runs until the test lets it end.
	started, finish := make(chan string, 3), make(chan struct{})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{
		Tools: []agentapi.HostTool{{Name: "uam_work", Description: "Do one step.", Parameters: map[string]any{
			"type": "object", "properties": map[string]any{"step": map[string]any{"type": "string"}}, "required": []string{"step"},
		}}},
		CallTool: func(ctx context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
			started <- call.CallID
			select {
			case <-finish:
			case <-ctx.Done():
			}
			return agentapi.HostToolResult{Text: "step finished"}
		},
	})
	// list words the todos of an event, each with what it depends on; "" for another event.
	list := func(e agentapi.Event) string {
		if e.Kind != agentapi.EventTodos {
			return ""
		}
		var rows []string
		for _, todo := range e.Todos.Todos {
			rows = append(rows, strings.Join(append([]string{todo.ID, todo.Status}, todo.DependsOn...), " "))
		}
		return strings.Join(rows, ", ")
	}
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "work in steps"}))
	want := []string{"a in_progress, b pending a, c pending b", "a done, b in_progress a, c pending b", "a done, b done a, c in_progress b", "a done, b done a, c done b"}
	for i, id := range []string{"work_a", "work_b", "work_c"} {
		select {
		case got := <-started:
			if got != id {
				t.Fatalf("%s started, want %s", got, id)
			}
		case <-ctx.Done():
			t.Fatalf("%s did not start", id)
		}
		awaitEvent(t, ctx, th.sink, 0, "the list while "+id+" runs", func(e agentapi.Event) bool { return list(e) == want[i] })
		select {
		case finish <- struct{}{}:
		case <-ctx.Done():
			t.Fatalf("%s did not end", id)
		}
	}
	// The reply follows the last update at once, so the turn ends inside the reads' delay.
	if turn := th.turnEnd(t, ctx, 0); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	var got []string
	for _, e := range th.sink.all() {
		if e.Kind == agentapi.EventTodos {
			got = append(got, list(e))
		} else if e.Kind == agentapi.EventTurn && e.Turn.State != agentapi.TurnWorking {
			got = append(got, "turn end")
		}
	}
	if want := append(want, "turn end"); !slices.Equal(got, want) {
		t.Fatalf("lists and turn end = %q, want %q", got, want)
	}
}

// A direct shell call whose output is over the cap is saved by the CLI
// before the post-tool hook runs. The hook is given the exit code and the
// file, so the host's digest reads the whole output, and its answer is what
// the model gets: the CLI's note with the digest appended (digestOutput).
func TestAimockSavedOutputGetsDigest(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	mock := startAimock(t, toolRound("run the check", "call_shell", "Check read.",
		toolCall("call_shell", "bash", map[string]any{"command": "seq 1 3000; echo last-line; exit 3", "description": "Print numbers"})))
	var mu sync.Mutex
	var seen []string
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Hooks: agentapi.ToolHooks{
		Digest: func(_ context.Context, use agentapi.ToolUse, exit *int, output func() string) string {
			out := output()
			mu.Lock()
			defer mu.Unlock()
			seen = append(seen, fmt.Sprintf("%s %v exit=%d whole=%v", use.Tool, use.Args["command"], *exit, len(out) > int(toolOutputCap) && strings.Contains(out, "\n3000\nlast-line\n")))
			return "digest-marker"
		},
	}})
	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "run the check"}))
	perm := th.awaitPermission(t, ctx, from)
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once"}))
	if turn := th.turnEnd(t, ctx, from); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	mu.Lock()
	got := slices.Clone(seen)
	mu.Unlock()
	if !slices.Equal(got, []string{"bash seq 1 3000; echo last-line; exit 3 exit=3 whole=true"}) {
		t.Fatalf("digest calls = %q", got)
	}
	chats := mock.chats(t)
	if len(chats) != 2 {
		t.Fatalf("model calls = %d, want 2", len(chats))
	}
	var result string
	for _, m := range chats[1].Body.Messages {
		if m["role"] == "tool" && m["tool_call_id"] == "call_shell" {
			result, _ = m["content"].(string)
		}
	}
	if !strings.HasPrefix(result, "Output too large to read at once") || !strings.HasSuffix(result, "\n\ndigest-marker") || len(result) > 2<<10 {
		t.Fatalf("the model got %d bytes: %q", len(result), result)
	}
	if tool := th.tool("call_shell"); tool == nil || tool.ExitCode == nil || *tool.ExitCode != 3 {
		t.Fatalf("the shell item lost its exit code: %+v", tool)
	}
	// The item names the file for the web's own reading of it, and nobody
	// else can open it: neither the file nor, in a shared temp folder, the
	// CLI's folder.
	saved := th.tool("call_shell").SavedOutput
	if text, whole, err := agentapi.ReadSavedOutput(saved, 1<<20); err != nil || !whole || !strings.Contains(text, "\n3000\nlast-line\n") {
		t.Fatalf("saved output %q: %d bytes, whole %v, %v", saved, len(text), whole, err)
	}
	for _, path := range []string{saved, filepath.Dir(saved)} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm()&0o077 != 0 && path != filepath.Clean(os.TempDir()) {
			t.Fatalf("others can open %s: %v, %v", path, info, err)
		}
	}
}

// An on-demand host tool stays out of the requests until the model searches
// for it: the CLI names it in its reminder, tool_search_tool loads it, and
// the call reaches CallTool. A subagent finds and calls it the same way.
func TestAimockOnDemandHostTool(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	echo := func(id string) map[string]any { return toolCall(id, "uam_rare", map[string]any{"word": id}) }
	search := func(id string) map[string]any {
		return toolCall(id, "tool_search_tool", map[string]any{"query": "uam_rare"})
	}
	fixture := func(key, value string, response map[string]any) mockFixture {
		return mockFixture{"match": map[string]any{key: value}, "response": response}
	}
	calls := func(c ...map[string]any) map[string]any { return map[string]any{"toolCalls": c} }
	mock := startAimock(t, []mockFixture{
		// The subagent: search, call, done.
		fixture("toolCallId", "call_sub_rare", map[string]any{"content": "Sub done."}),
		fixture("toolCallId", "call_sub_search", calls(echo("call_sub_rare"))),
		fixture("userMessage", "subagent: use the rare tool", calls(search("call_sub_search"))),
		// The main agent: search, call, start the subagent, done.
		fixture("toolCallId", "call_task", map[string]any{"content": "Main done."}),
		fixture("toolCallId", "call_rare", calls(toolCall("call_task", "task", map[string]any{
			"name": "looker", "description": "Run looker", "prompt": "subagent: use the rare tool", "agent_type": "general-purpose"}))),
		fixture("toolCallId", "call_search", calls(echo("call_rare"))),
		fixture("userMessage", "use the rare tool", calls(search("call_search"))),
		// The background subagent's completion and anything after it.
		fixture("userMessage", "", map[string]any{"content": "Ok."}),
	})
	var mu sync.Mutex
	agents := map[string]string{}
	tool := func(name string, onDemand bool) agentapi.HostTool {
		return agentapi.HostTool{Name: name, Description: "Echo a word back.", OnDemand: onDemand, Parameters: map[string]any{
			"type": "object", "properties": map[string]any{"word": map[string]any{"type": "string"}}, "required": []string{"word"}}}
	}
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{
		Tools: []agentapi.HostTool{tool("uam_rare", true), tool("uam_often", false)},
		CallTool: func(_ context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
			mu.Lock()
			agents[call.CallID] = call.Name + " by " + cmp.Or(call.AgentID, "main")
			mu.Unlock()
			return agentapi.HostToolResult{Text: "echo-result"}
		},
	})
	if turn := th.send(t, ctx, "use the rare tool"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	// The subagent runs in the background: wait for its call.
	awaitEvent(t, ctx, th.sink, 0, "the subagent's call", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventItem && e.Item.ID == "call_sub_rare" && e.Item.Tool != nil && e.Item.Tool.Status == agentapi.ToolCompleted
	})
	mu.Lock()
	main, sub := agents["call_rare"], agents["call_sub_rare"]
	mu.Unlock()
	if main != "uam_rare by main" || !strings.HasPrefix(sub, "uam_rare by ") || sub == main {
		t.Fatalf("CallTool calls: main %q, subagent %q", main, sub)
	}
	// What each request offered: the first of the main agent and of the
	// subagent name the tool without its definition; the one after each
	// search carries it.
	var journal []struct {
		Path string `json:"path"`
		Body struct {
			Messages []map[string]any `json:"messages"`
			Tools    []struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			} `json:"tools"`
		} `json:"body"`
	}
	mustOK(t, json.Unmarshal([]byte(mock.rawJournal()), &journal))
	offered := map[string][]bool{} // by the last tool result's call ID, "" for a first request
	for _, r := range journal {
		if r.Path != "/v1/chat/completions" {
			continue
		}
		has := map[string]bool{}
		for _, tl := range r.Body.Tools {
			has[tl.Function.Name] = true
		}
		if !has["uam_often"] || !has["tool_search_tool"] {
			t.Fatalf("a request lacks uam_often or the tool search: %v", has)
		}
		last := ""
		for _, m := range r.Body.Messages {
			if m["role"] == "tool" {
				last, _ = m["tool_call_id"].(string)
			}
		}
		named, _ := json.Marshal(r.Body.Messages)
		offered[last] = append(offered[last], has["uam_rare"], strings.Contains(string(named), `uam_rare`))
	}
	for id, want := range map[string]bool{"": false, "call_search": true, "call_sub_search": true} {
		got := offered[id]
		if len(got) < 2 || got[0] != want || !got[1] {
			t.Errorf("request after %q: uam_rare defined and named = %v, want defined %v and named", id, got, want)
		}
	}
}

func TestAimockResume(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	mock := startAimock(t, []mockFixture{reply("remember amber", "Amber noted."), reply("what colour", "It was amber.")})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	if turn := th.send(t, ctx, "remember amber"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	id := th.conv.ID()
	mustOK(t, th.conv.Close(ctx))
	reopened := aimockThread{p: th.p, sink: &recSink{}, dir: th.dir}
	conv, err := th.p.Open(ctx, agentapi.OpenRequest{SessionID: uuid.NewString(), ConversationID: id, Workdir: th.dir, Events: reopened.sink})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	reopened.conv = conv
	h, err := conv.History(ctx)
	mustOK(t, err)
	var got []string
	for _, it := range h.Items {
		got = append(got, string(it.Kind)+": "+it.Text)
	}
	if want := []string{"user: remember amber", "assistant: Amber noted."}; !slices.Equal(got, want) || h.Model != aimockModel.SelectionID() {
		t.Fatalf("history = %q on %q, want %q on %s", got, h.Model, want, aimockModel.SelectionID())
	}
	// The reopened conversation sends the earlier turn to the model.
	if turn := reopened.send(t, ctx, "what colour"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn after reopen = %+v", turn)
	}
	chats := mock.chats(t)
	if len(chats) != 2 {
		t.Fatalf("model calls = %d, want 2", len(chats))
	}
	earlier := false
	for _, m := range chats[1].Body.Messages {
		earlier = earlier || m["role"] == "assistant" && m["content"] == "Amber noted."
	}
	if !earlier {
		t.Fatalf("the model call after reopen lacks the earlier reply: %+v", chats[1].Body.Messages)
	}
}

// A conversation that is left in the middle of a turn, while its reads are on
// their way, lets go of the session: the same session opens again and answers.
func TestAimockLeaveMidTurnAndReopen(t *testing.T) {
	for name, leave := range map[string]func(context.Context, *conversation) error{
		"close": func(ctx context.Context, c *conversation) error { return c.Close(ctx) },
		"detach": func(_ context.Context, c *conversation) error {
			c.mu.Lock()
			w := c.watchStopLocked()
			c.mu.Unlock()
			c.stopUnconfirmed(w)
			return nil
		},
		"restart": func(ctx context.Context, c *conversation) error { return c.p.RestartRuntime(ctx, "restarted") },
	} {
		t.Run(name, func(t *testing.T) {
			requireAimockE2E(t)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			slow := reply("slow answer", strings.Repeat("slow words ", 50))
			slow["latency"], slow["chunkSize"] = 200, 2
			mock := startAimock(t, []mockFixture{slow, reply("quick answer", "Quick.")})
			th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
			mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "slow answer"}))
			awaitEvent(t, ctx, th.sink, 0, "the slow reply to stream", func(e agentapi.Event) bool { return e.Kind == agentapi.EventDelta })
			c := th.conv.(*conversation)
			c.mu.Lock()
			c.checkTasksLocked()
			c.checkTodosLocked()
			c.checkPlanLocked()
			c.checkSchedulesLocked()
			c.checkExecutionLocked()
			c.mu.Unlock()
			began := time.Now()
			mustOK(t, leave(ctx, c))
			t.Logf("left after %v", time.Since(began))
			conv, err := th.p.Open(ctx, agentapi.OpenRequest{SessionID: uuid.NewString(), ConversationID: c.id, Workdir: th.dir, Events: th.sink})
			mustOK(t, err)
			th.conv = conv
			if turn := th.send(t, ctx, "quick answer"); turn.State != agentapi.TurnCompleted {
				t.Fatalf("turn after the reopen = %+v", turn)
			}
		})
	}
}

// The service takes a custom model's key out of its environment and gives it to
// the CLI with the session: the endpoint gets the key, and the shell an agent
// runs has no such variable.
func TestAimockKeyVariableStaysInTheService(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	key := store.CustomModelKeyPrefix + "MOCK"
	t.Setenv(key, "key-from-the-service")
	store.TakeCustomModelKeys() // as the service does at start
	mock := startAimock(t, toolRound("print the variable", "call_shell", "Printed.",
		toolCall("call_shell", "bash", map[string]any{"command": "echo key=${" + key + "-unset}", "description": "Print a variable"})))
	target, err := url.Parse(mock.url)
	mustOK(t, err)
	proxy := httputil.NewSingleHostReverseProxy(target)
	var mu sync.Mutex
	var auth []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		auth = append(auth, r.Header.Get("Authorization"))
		mu.Unlock()
		proxy.ServeHTTP(w, r)
	}))
	defer srv.Close()
	saved := aimockModel
	defer func() { aimockModel = saved }()
	aimockModel.APIKey, aimockModel.APIKeyEnv = "", key
	th := openAimock(t, ctx, &aimockServer{url: srv.URL}, agentapi.OpenRequest{})
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "print the variable"}))
	perm := th.awaitPermission(t, ctx, 0)
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once"}))
	if turn := th.turnEnd(t, ctx, 0); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	if tool := th.tool("call_shell"); tool == nil || !strings.Contains(tool.Output, "key=unset") {
		t.Fatalf("the agent's shell printed %+v", tool)
	}
	mu.Lock()
	defer mu.Unlock()
	if want := "Bearer key-from-the-service"; !slices.Equal(auth, []string{want, want}) {
		t.Fatalf("model calls were authorized with %q, want %q twice", auth, want)
	}
}

// uam reads a session's journal from its one events.jsonl. With a rotation
// limit in its environment the CLI would move the older part to numbered
// files at a compaction, so uam starts it without one.
func TestAimockJournalStaysWhole(t *testing.T) {
	requireAimockE2E(t)
	t.Setenv(journalRotation, "20000")
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	mock := startAimock(t, []mockFixture{
		reply("Please create a detailed summary", "<overview>Filled.</overview><checkpoint_title>Fill</checkpoint_title>"),
		reply("filler", "Noted."),
	})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	for i := range 2 {
		if turn := th.send(t, ctx, fmt.Sprintf("filler %d %s", i, strings.Repeat("lorem ipsum ", 3000))); turn.State != agentapi.TurnCompleted {
			t.Fatalf("turn = %+v", turn)
		}
	}
	mustOK(t, th.conv.RunCommand(ctx, "compact", agentapi.Prompt{}))
	dir := filepath.Join(os.Getenv("HOME"), ".copilot", "session-state", th.conv.ID())
	mustOK(t, th.conv.Close(ctx))
	files, err := filepath.Glob(filepath.Join(dir, "events*"))
	mustOK(t, err)
	if want := []string{filepath.Join(dir, "events.jsonl")}; !slices.Equal(files, want) {
		t.Fatalf("journal files = %q, want %q", files, want)
	}
	data, err := os.ReadFile(files[0])
	mustOK(t, err)
	if n := strings.Count(string(data), `"type":"user.message"`); n != 2 || !strings.Contains(string(data), `"type":"session.compaction_complete"`) {
		t.Fatalf("the journal holds %d prompts, want 2 and the compaction", n)
	}
}

// An edit outside the Thread's folder is Copilot's to ask for, as uam refuses
// none for its place: the request comes before anything is written, also once
// the owner allowed edits for the session, and in Assisted its reviewer judges
// it. Only the folder for temporary files counts as the Thread's own.
func TestAimockEditOutsideTheFolderAsks(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir, outside := t.TempDir(), t.TempDir()
	t.Setenv("TMPDIR", t.TempDir())
	fixtures := []mockFixture{reply("Apply the policy to the concrete mechanics", "DENY: not asked for")}
	edit := func(prompt, id, path string) {
		fixtures = append(fixtures, toolRound(prompt, id, "Written.", toolCall(id, "create", map[string]any{"path": path, "file_text": "x\n"}))...)
	}
	safe, judged := filepath.Join(outside, "safe.txt"), filepath.Join(outside, "judged.txt")
	edit("write inside", "call_in", filepath.Join(dir, "in.txt"))
	edit("write outside", "call_out", safe)
	edit("write with a review", "call_judged", judged)
	mock := startAimock(t, fixtures)
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Workdir: dir})
	asks := func(prompt, id, path string) agentapi.Interaction {
		t.Helper()
		from := len(th.sink.all())
		mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: prompt}))
		e := awaitEvent(t, ctx, th.sink, from, "a request or the turn to end", func(e agentapi.Event) bool {
			return e.Kind == agentapi.EventInteraction || e.Kind == agentapi.EventTurn && e.Turn.State != agentapi.TurnWorking
		})
		if e.Interaction == nil || e.Interaction.ToolCallID != id || !strings.Contains(e.Interaction.Detail, path) {
			t.Fatalf("%s: got %+v, want a request for %s", prompt, e, path)
		}
		return *e.Interaction
	}
	ends := func(perm agentapi.Interaction, decision string) {
		t.Helper()
		from := len(th.sink.all())
		mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: decision}))
		th.turnEnd(t, ctx, from)
	}
	ends(asks("write inside", "call_in", filepath.Join(dir, "in.txt")), "approve_session")
	perm := asks("write outside", "call_out", safe)
	if perm.PathAccess != "write" {
		t.Fatalf("request = %+v, want one for a folder outside the Thread's", perm)
	}
	ends(perm, "reject")

	mustOK(t, th.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(ctx, aimockModel.SelectionID()))
	perm = asks("write with a review", "call_judged", judged)
	if perm.Assisted.Recommendation != "requireApproval" || perm.Assisted.Model != aimockModel.ModelID {
		t.Fatalf("review = %+v, want one that leaves it to the owner", perm.Assisted)
	}
	ends(perm, "reject")
	for _, path := range []string{safe, judged} {
		if _, err := os.Stat(path); err == nil {
			t.Errorf("%s was written", path)
		}
	}
}

// In Assisted the runtime's policy lets uam accept what the reviewer
// approved, and the journal then names that review as the decision's source.
// A command it did not approve carries the CLI's own summary of it, shown
// while the model gave no reason.
func TestAimockAssistedReview(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const summary = "Deletes the build folder, then pushes to origin."
	fixtures := []mockFixture{
		reply(`"command":"rm -rf build && git push origin main"`, summary),
		{"match": map[string]any{"userMessage": "Apply the policy to the concrete mechanics", "sequenceIndex": 0}, "response": map[string]any{"content": "ALLOW: asked for"}},
		reply("Apply the policy to the concrete mechanics", "DENY: not asked for"),
	}
	fixtures = append(fixtures, toolRound("write the file", "call_ok", "Written.",
		toolCall("call_ok", "bash", map[string]any{"command": "echo hi > out.txt", "description": "Write out.txt"}))...)
	fixtures = append(fixtures, toolRound("clean and push", "call_push", "Pushed.",
		toolCall("call_push", "bash", map[string]any{"command": "rm -rf build && git push origin main"}))...)
	mock := startAimock(t, fixtures)
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	mustOK(t, th.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(ctx, aimockModel.SelectionID()))

	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "write the file"}))
	perm := th.awaitPermission(t, ctx, 0)
	if perm.Assisted.Recommendation != "approve" || perm.Assisted.Accept != "approve_once" || !perm.Options[0].AllowOnce || perm.Intention != "Write out.txt" {
		t.Fatalf("approved request = %+v", perm)
	}
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once", Auto: true, Assisted: true}))
	if turn := th.turnEnd(t, ctx, 0); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	if tool := th.tool("call_ok"); tool == nil || tool.Status != agentapi.ToolCompleted {
		t.Fatalf("accepted call = %+v", tool)
	}

	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "clean and push"}))
	perm = th.awaitPermission(t, ctx, from)
	if perm.Assisted.Recommendation != "requireApproval" || perm.Intention != summary {
		t.Fatalf("held request = %+v, want the summary %q", perm, summary)
	}
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "reject"}))
	th.turnEnd(t, ctx, from)
	mustOK(t, th.conv.Close(ctx))
	data, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), ".copilot", "session-state", th.conv.ID(), "events.jsonl"))
	mustOK(t, err)
	var sources []string
	for line := range strings.Lines(string(data)) {
		var e struct {
			Type string `json:"type"`
			Data struct {
				DecisionSource string `json:"decisionSource"`
			} `json:"data"`
		}
		mustOK(t, json.Unmarshal([]byte(line), &e))
		if e.Type == "permission.completed" {
			sources = append(sources, e.Data.DecisionSource)
		}
	}
	if want := []string{"assisted_approval", "human_response"}; !slices.Equal(sources, want) {
		t.Fatalf("decision sources = %q, want %q", sources, want)
	}
}

// The runtime's policy refuses the host's own answer to a request to leave
// the sandbox, and takes the answer of Allow all all the same: the command
// runs. In Assisted its reviewer does not judge such a request. A detached
// command cannot run in the sandbox, so it asks on every host.
func TestAimockSandboxRequest(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	fixtures := []mockFixture{reply("Apply the policy to the concrete mechanics", "ALLOW: asked for")}
	for _, name := range []string{"yolo", "assisted"} {
		fixtures = append(fixtures, toolRound("write "+name, "call_"+name, "Written.",
			toolCall("call_"+name, "bash", map[string]any{"command": "echo hi > " + name + ".txt", "description": "Write", "mode": "async", "detach": true}))...)
	}
	mock := startAimock(t, fixtures)
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	_, err := th.conv.(*conversation).sess.(sdkSessionAdapter).s.RPC.Options.Update(ctx, &rpc.SessionUpdateOptionsParams{Permissions: &rpc.SessionUpdatePermissionOptions{Sandbox: &rpc.SandboxConfig{Enabled: true, AllowBypass: copilot.Bool(true)}}})
	mustOK(t, err)

	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "write yolo"}))
	perm := th.awaitPermission(t, ctx, 0)
	if !perm.LeavesSandbox || !perm.Options[0].AllowOnce {
		t.Fatalf("sandbox request = %+v, want one Allow all answers", perm)
	}
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "approve_once", Auto: true}))
	if turn := th.turnEnd(t, ctx, 0); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	written := filepath.Join(th.dir, "yolo.txt")
	waitFor(t, "the detached command to write "+written, func() bool { data, _ := os.ReadFile(written); return string(data) == "hi\n" })

	mustOK(t, th.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(ctx, aimockModel.SelectionID()))
	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "write assisted"}))
	perm = th.awaitPermission(t, ctx, from)
	if !perm.LeavesSandbox || perm.Assisted.Recommendation != "excluded" || perm.Assisted.Accept != "" {
		t.Fatalf("sandbox request in Assisted = %+v, want one left to the owner", perm)
	}
	mustOK(t, th.conv.Respond(ctx, perm.ID, agentapi.Answer{Decision: "reject"}))
	th.turnEnd(t, ctx, from)
	mustOK(t, th.conv.Close(ctx))

	data, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), ".copilot", "session-state", th.conv.ID(), "events.jsonl"))
	mustOK(t, err)
	var seen []string
	for line := range strings.Lines(string(data)) {
		var e struct {
			Type string `json:"type"`
			Data struct {
				ApprovalPolicy *rpc.PermissionApprovalPolicy `json:"approvalPolicy"`
				Result         struct {
					Kind string `json:"kind"`
				} `json:"result"`
			} `json:"data"`
		}
		mustOK(t, json.Unmarshal([]byte(line), &e))
		switch {
		case e.Type == "permission.requested" && e.Data.ApprovalPolicy != nil:
			seen = append(seen, fmt.Sprint("host may answer ", e.Data.ApprovalPolicy.HostAutoApprovalAllowed))
		case e.Type == "permission.completed":
			seen = append(seen, e.Data.Result.Kind)
		}
	}
	if want := []string{"host may answer false", "approved", "host may answer false", "denied-interactively-by-user"}; !slices.Equal(seen, want) {
		t.Fatalf("journal = %q, want %q", seen, want)
	}
}

// A reply whose stream breaks off is streamed again, whole, under a new
// message ID; the retry's first text replaces the broken half.
func TestAimockRetriedStream(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const text = "The first half of the answer. The second half of the answer."
	broken := reply("answer in halves", text)
	broken["match"].(map[string]any)["sequenceIndex"] = 0
	broken["chunkSize"], broken["truncateAfterChunks"], broken["latency"] = 10, 4, 50
	mock := startAimock(t, []mockFixture{broken, reply("answer in halves", text)})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	if turn := th.send(t, ctx, "answer in halves"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	shown := map[string]string{}
	drops := 0
	for _, e := range th.sink.all() {
		switch {
		case e.Kind == agentapi.EventDelta && e.Delta.Kind == agentapi.ItemAssistant:
			shown[e.Delta.ItemID] += e.Delta.Text
		case e.Kind == agentapi.EventItemsReplaced:
			for _, ref := range e.Replaced {
				if half := shown[ref.ID]; half == "" || !strings.HasPrefix(text, half) {
					t.Fatalf("replaced %q", half)
				}
				delete(shown, ref.ID)
				drops++
			}
		}
	}
	if len(shown) != 1 || drops != 1 {
		t.Fatalf("shown replies = %q after %d replaced, want the whole one after 1", shown, drops)
	}
	for _, got := range shown {
		if got != text {
			t.Fatalf("shown reply = %q", got)
		}
	}
}

func TestAimockCancelMidTurn(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	// Streaming the slow reply would take over a minute.
	slow := reply("slow answer", strings.Repeat("slow words ", 50))
	slow["latency"], slow["chunkSize"] = 200, 2
	mock := startAimock(t, []mockFixture{slow, reply("quick answer", "Quick.")})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	from := len(th.sink.all())
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "slow answer"}))
	awaitEvent(t, ctx, th.sink, from, "the slow reply to stream", func(e agentapi.Event) bool { return e.Kind == agentapi.EventDelta })
	mustOK(t, th.conv.Cancel(ctx))
	if turn := th.turnEnd(t, ctx, from); turn.State != agentapi.TurnCancelled {
		t.Fatalf("cancelled turn = %+v", turn)
	}
	if turn := th.send(t, ctx, "quick answer"); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn after cancel = %+v", turn)
	}
	if items, _, _ := replies(th.sink.all()); !strings.HasSuffix(items, "Quick.") {
		t.Fatalf("replies = %q", items)
	}
}

func TestAimockUpstreamFailure(t *testing.T) {
	for _, tc := range []struct {
		name    string
		fixture mockFixture
		status  int
		err     string
	}{
		{"500", mockFixture{"response": map[string]any{"error": map[string]any{"message": "mock outage", "type": "server_error"}, "status": 500}}, 500, "mock outage"},
		{"429", mockFixture{"response": map[string]any{"error": map[string]any{"message": "mock rate limit", "type": "rate_limit_error"}, "status": 429}}, 429, "mock rate limit"},
		// The stream ends after two chunks, without its finish.
		{"disconnect", mockFixture{"response": map[string]any{"content": strings.Repeat("cut ", 50)}, "truncateAfterChunks": 2}, 200, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireAimockE2E(t)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			tc.fixture["match"] = map[string]any{"userMessage": "break please"}
			mock := startAimock(t, []mockFixture{tc.fixture, reply("recover please", "Recovered.")})
			th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
			turn := th.send(t, ctx, "break please")
			if turn.State != agentapi.TurnFailed || turn.Error == "" || !strings.Contains(turn.Error, tc.err) {
				t.Fatalf("turn = %+v, want failed with %q", turn, tc.err)
			}
			failed := mock.chats(t)
			if len(failed) == 0 {
				t.Fatal("the turn failed without a model call")
			}
			for _, c := range failed {
				if c.Response.Status != tc.status {
					t.Fatalf("model call answered %d, want %d", c.Response.Status, tc.status)
				}
			}
			if turn := th.send(t, ctx, "recover please"); turn.State != agentapi.TurnCompleted {
				t.Fatalf("turn after the failure = %+v", turn)
			}
			if chats := mock.chats(t); len(chats) != len(failed)+1 || chats[len(failed)].Response.Status != http.StatusOK {
				t.Fatalf("model calls after recovery = %+v", chats[len(failed):])
			}
		})
	}
}

// A turn failed on a rate limit takes a continuation prompt: the failure is
// classed rate_limit, and the next model call carries the failed turn's
// prompt in its history with the continuation as the new last message, so
// uam's automatic retry never needs to replay the prompt (failure_retry.go).
func TestAimockContinueAfterRateLimit(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	limited := mockFixture{"match": map[string]any{"userMessage": "count the files"}, "response": map[string]any{"error": map[string]any{"message": "mock rate limit", "type": "rate_limit_error"}, "status": 429}}
	mock := startAimock(t, []mockFixture{reply("Continue where you stopped", "Continued."), limited})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	turn := th.send(t, ctx, "count the files")
	if turn.State != agentapi.TurnFailed || turn.Failure == nil || turn.Failure.Kind != agentapi.ErrorRateLimit {
		t.Fatalf("turn = %+v failure %+v, want failed as rate_limit", turn, turn.Failure)
	}
	failed := len(mock.chats(t))
	if turn := th.send(t, ctx, "Continue where you stopped; the last turn hit a rate limit."); turn.State != agentapi.TurnCompleted {
		t.Fatalf("continuation = %+v", turn)
	}
	chats := mock.chats(t)
	if len(chats) != failed+1 {
		t.Fatalf("model calls = %d, want %d", len(chats), failed+1)
	}
	var users []string
	for _, msg := range chats[failed].Body.Messages {
		if msg["role"] == "user" {
			users = append(users, fmt.Sprint(msg["content"]))
		}
	}
	last := users[len(users)-1]
	if !strings.Contains(last, "Continue where you stopped") || !slices.ContainsFunc(users[:len(users)-1], func(u string) bool { return strings.Contains(u, "count the files") }) {
		t.Fatalf("continuation call's user messages = %q", users)
	}
	if n := len(slices.DeleteFunc(slices.Clone(users), func(u string) bool { return !strings.Contains(u, "count the files") })); n != 1 {
		t.Fatalf("the failed prompt is in the history %d times, want once", n)
	}
}
