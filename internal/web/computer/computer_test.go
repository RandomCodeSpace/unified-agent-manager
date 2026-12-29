package computer

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

var testKey = strings.Repeat("0a", 32)

// fakeScript answers as uam-windows.ps1 does. A command "wait" runs until it is stopped.
type fakeScript struct {
	port int
	mu   sync.Mutex
	runs map[string]chan struct{}
	got  []string
	// lost lets this many stops come before their command.
	lost   int
	answer map[string]any
	raw    string
}

func startScript(t *testing.T) *fakeScript {
	t.Helper()
	s := &fakeScript{runs: map[string]chan struct{}{}, answer: map[string]any{"output": "hello\n", "exit": 0, "error": "", "errors": false, "ended": ""}}
	srv := httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(srv.Close)
	s.port = srv.Listener.Addr().(*net.TCPAddr).Port
	return s
}

func (s *fakeScript) serve(w http.ResponseWriter, r *http.Request) {
	switch {
	case !strings.HasPrefix(r.Host, "localhost:"):
		http.NotFound(w, r)
		return
	case r.Header.Get("Authorization") != "Bearer "+testKey:
		feature.WriteJSON(w, http.StatusUnauthorized, map[string]string{"error": "wrong key"})
		return
	case r.Method == http.MethodGet:
		feature.WriteJSON(w, http.StatusOK, map[string]string{"computer": "WORK-PC", "user": "me", "powershell": "5.1.1"})
		return
	}
	var order struct {
		ID, Command string
		Seconds     int
		Stop        bool
	}
	data, _ := io.ReadAll(r.Body)
	if json.Unmarshal(data, &order) != nil || order.ID == "" {
		feature.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "bad order"})
		return
	}
	s.mu.Lock()
	if order.Stop {
		run := s.runs[order.ID]
		if s.lost > 0 {
			s.lost--
			run = nil
		}
		if run != nil {
			close(run)
			delete(s.runs, order.ID)
		}
		s.mu.Unlock()
		feature.WriteJSON(w, http.StatusOK, map[string]bool{"known": run != nil})
		return
	}
	s.got = append(s.got, order.Command)
	stop := make(chan struct{})
	s.runs[order.ID] = stop
	answer, raw := s.answer, s.raw
	s.mu.Unlock()
	switch {
	case raw == "refuse":
		feature.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "bad luck"})
	case raw == "drop":
		panic(http.ErrAbortHandler)
	case raw != "":
		_, _ = io.WriteString(w, raw)
	case order.Command == "stuck":
		time.Sleep(time.Second)
	case order.Command == "wait":
		<-stop
		feature.WriteJSON(w, http.StatusOK, map[string]any{"output": "half", "exit": 0, "error": "", "errors": false, "ended": "stopped"})
	default:
		feature.WriteJSON(w, http.StatusOK, answer)
	}
}

func (s *fakeScript) commands() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.got)
}

// fakeCore is the service. answer is what the owner says to the next question.
type fakeCore struct {
	mu       sync.Mutex
	off      bool
	refused  error // the Thread
	set      store.WebComputer
	saveErr  error
	asked    []agentapi.Interaction
	answer   func(ctx context.Context) (agentapi.Answer, error)
	endCall  context.CancelCauseFunc
	computer map[string]used
	counts   map[string]int
	// reads runs at each look at the saved settings, with its number.
	reads func(n int)
	read  int
}

func (c *fakeCore) ComputerOn() bool { c.mu.Lock(); defer c.mu.Unlock(); return !c.off }
func (c *fakeCore) ComputerFor(string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.refused
}

func (c *fakeCore) Computer() (store.WebComputer, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.read++; c.reads != nil {
		c.reads(c.read)
	}
	return c.set, nil
}

func (c *fakeCore) ChangeComputer(change func(*store.WebComputer) error) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	next := c.set
	if err := errors.Join(c.saveErr, change(&next)); err != nil {
		if c.saveErr == nil {
			return change(&next)
		}
		return err
	}
	c.set = next
	return nil
}

func (c *fakeCore) StartTurnCall(ctx context.Context, id string) (context.Context, func(), error) {
	if id == "settled" {
		return nil, nil, errors.New("the thread is settled")
	}
	ctx, cancel := context.WithCancelCause(ctx)
	c.mu.Lock()
	c.endCall = cancel
	c.mu.Unlock()
	return ctx, func() { cancel(nil) }, nil
}

func (c *fakeCore) Ask(ctx context.Context, _, prefix string, ix agentapi.Interaction) (agentapi.Answer, error) {
	ix.ID = prefix + "1"
	c.mu.Lock()
	c.asked = append(c.asked, ix)
	answer := c.answer
	c.mu.Unlock()
	if answer == nil {
		<-ctx.Done()
		return agentapi.Answer{}, ctx.Err()
	}
	return answer(ctx)
}

func (c *fakeCore) questions() []agentapi.Interaction {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.asked)
}

func (c *fakeCore) ThreadName(id string) string { return "Thread " + id }
func (c *fakeCore) SetComputer(id, name string, commands int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.computer, id)
	if name != "" && !c.off {
		c.computer[id] = used{name, commands}
	}
}
func (c *fakeCore) Count(name string) { c.mu.Lock(); defer c.mu.Unlock(); c.counts[name]++ }

func says(choice string) func(context.Context) (agentapi.Answer, error) {
	return func(context.Context) (agentapi.Answer, error) {
		return agentapi.Answer{Answers: [][]string{{choice}}, Reject: choice == ""}, nil
	}
}

func newTest(t *testing.T, rules ...string) (*Feature, *fakeCore, *fakeScript) {
	t.Helper()
	s := startScript(t)
	core := &fakeCore{set: store.WebComputer{Port: s.port, Key: testKey}, computer: map[string]used{}, counts: map[string]int{}}
	for _, r := range rules {
		core.set.Rules = append(core.set.Rules, rule(r))
	}
	f := New(core, t.TempDir())
	f.client.extra, f.client.stopEvery, f.client.stopWait = 5*time.Second, 20*time.Millisecond, 2*time.Second
	f.Load()
	return f, core, s
}

func call(f *Feature, args map[string]any) agentapi.HostToolResult {
	data, _ := json.Marshal(args)
	return f.Call(context.Background(), "one", agentapi.HostToolCall{Name: ToolName, TaskID: "one", CallID: "c", Arguments: data})
}

func cmd(text string) map[string]any { return map[string]any{"command": text} }

func wants(t *testing.T, res agentapi.HostToolResult, failed bool, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if res.Failed != failed || !strings.Contains(res.Text, text) {
			t.Fatalf("result = failed %v: %s; want failed %v with %q", res.Failed, res.Text, failed, text)
		}
	}
}

// last is the newest command as the file has it.
func last(t *testing.T, f *Feature) entry {
	t.Helper()
	data, err := os.ReadFile(f.history.path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	var e entry
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &e); err != nil {
		t.Fatal(err)
	}
	return e
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 500 {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("no %s", what)
}

func TestACommandOnTheListRunsWithoutAQuestion(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t, "Get-ChildItem *")
	wants(t, call(f, cmd(" Get-ChildItem x\r\n")), false, "Exit code 0.\n\nhello")
	if len(core.questions()) != 0 || !slices.Equal(s.commands(), []string{"Get-ChildItem x"}) {
		t.Fatalf("asked %v, ran %q", core.questions(), s.commands())
	}
	e := last(t, f)
	if e.Decided != decidedRule || e.Rule != "Get-ChildItem *" || e.Ended != endedDone || e.Thread != "Thread one" || e.ThreadID != "one" || e.Computer != "WORK-PC" || e.At.IsZero() {
		t.Fatalf("history = %+v", e)
	}
	if core.computer["one"] != (used{"WORK-PC", 1}) || !maps.Equal(core.counts, map[string]int{"computer_commands": 1, "computer_by_rule": 1, "computer_threads": 1}) {
		t.Fatalf("shown %v, counted %v", core.computer, core.counts)
	}
	if info, err := os.Stat(f.history.path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the file: %v %v", info, err)
	}
}

func TestTheOwnerDecidesEachOtherCommand(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t)
	core.answer = says(runOnce)
	wants(t, call(f, map[string]any{"command": "ssh a:1 b", "rule": "ssh * b"}), false, "Exit code 0.")
	ix := core.questions()[0]
	if ix.ID != "uam-computer-1" || ix.Title != "Command for your computer" || ix.Detail != "ssh a:1 b" || ix.ToolCallID != "c" || ix.Questions[0].Text != "Run this command on your computer?\n\nAlways allow adds `ssh * b`" ||
		!slices.Equal(ix.Questions[0].Choices, []string{runOnce, alwaysAllow}) {
		t.Fatalf("question = %+v", ix)
	}
	if e := last(t, f); e.Decided != decidedOnce || e.Rule != "" {
		t.Fatalf("history = %+v", e)
	}
	core.answer = says("")
	wants(t, call(f, cmd("ssh a:1 b")), true, "does not want this command", "do not try the same with other words")
	if e := last(t, f); e.Decided != decidedRefused || e.Ended != "" || len(s.commands()) != 1 {
		t.Fatalf("history = %+v, ran %q", e, s.commands())
	}
	core.answer = says(alwaysAllow)
	wants(t, call(f, map[string]any{"command": "ssh a:1 b", "rule": "ssh * b"}), false, "Exit code 0.")
	core.answer = nil
	wants(t, call(f, cmd("ssh a:2 b")), false, "Exit code 0.")
	if len(core.questions()) != 3 || !slices.Equal(core.set.Rules, []store.WebComputerRule{rule("ssh * b")}) {
		t.Fatalf("asked %d times, rules %v", len(core.questions()), core.set.Rules)
	}
	core.answer, core.saveErr = says(alwaysAllow), errors.New("disk")
	wants(t, call(f, cmd("other")), false, "Exit code 0.")
	if e := last(t, f); e.Decided != decidedOnce {
		t.Fatalf("a rule that was not saved: %+v", e)
	}
}

func TestTheProposedRule(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		a    args
		want store.WebComputerRule
	}{
		{args{Command: "a b", Rule: "a *"}, rule("a *")},
		{args{Command: "a b"}, rule("a b")},
		{args{Command: "a b", Rule: "c *"}, rule("a b")},
		{args{Command: "a b", Rule: "*"}, rule("a b")},
		{args{Command: "a ` b", Rule: "a ` *"}, rule("a ` b")},
		{args{Command: `del C:\*`}, store.WebComputerRule{Text: `del C:\*`, Exact: true}},
		{args{Command: `del C:\*`, Rule: `del C:\*`}, store.WebComputerRule{Text: `del C:\*`, Exact: true}},
		{args{Command: "npm run dev", Rule: "npm run *", Folder: `C:\my app`}, rule(`Set-Location -LiteralPath 'C:\my app' -ErrorAction Stop; npm run *`)},
	} {
		if err := c.a.check(); err != nil {
			t.Fatal(err)
		}
		if got := c.a.always(); got != c.want {
			t.Errorf("%+v adds %+v, want %+v", c.a, got, c.want)
		}
	}
}

func TestBadCalls(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t)
	for text, a := range map[string]map[string]any{
		"give the command":         cmd("  "),
		"cannot see: U+202E":       cmd("a \u202eb"),
		"longer than 8 KB":         cmd(strings.Repeat("a", maxCommand+1)),
		"seconds must be 1 to 600": {"command": "a", "seconds": 601},
		"without quotes":           {"command": "a", "folder": "C:\\' ; b '"},
		"invalid arguments":        {"cmd": "a"},
	} {
		wants(t, call(f, a), true, text)
	}
	for _, c := range []agentapi.HostToolCall{{TaskID: "two", CallID: "c"}, {TaskID: "one", CallID: "c", AgentID: "sub"}, {TaskID: "one"}} {
		wants(t, f.Call(context.Background(), "one", c), true, "only the main agent")
	}
	wants(t, f.Call(context.Background(), "settled", agentapi.HostToolCall{TaskID: "settled", CallID: "c", Arguments: json.RawMessage(`{"command":"a"}`)}), true, "is settled")
	core.off = true
	wants(t, call(f, cmd("a")), true, "turned off in Settings")
	if len(core.questions())+len(s.commands()) != 0 {
		t.Fatal("a bad call asked or ran")
	}
}

func TestNotConnected(t *testing.T) {
	t.Parallel()
	listen := func() net.Listener {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	port := func(l net.Listener) int { return l.Addr().(*net.TCPAddr).Port }
	closed, mute := listen(), listen()
	_ = closed.Close()
	t.Cleanup(func() { _ = mute.Close() })
	go func() {
		for {
			c, err := mute.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	other := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(other.Close)
	noHTTP := listen()
	t.Cleanup(func() { _ = noHTTP.Close() })
	go func() {
		for {
			c, err := noHTTP.Accept()
			if err != nil {
				return
			}
			_, _ = c.Read(make([]byte, 4096))
			_, _ = io.WriteString(c, "no such command\r\n\r\n")
			_ = c.(*net.TCPConn).CloseWrite()
		}
	}()
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { feature.WriteJSON(w, 200, map[string]string{"a": "b"}) }))
	t.Cleanup(page.Close)
	for _, c := range []struct {
		port      int
		key       string
		state     string
		agentText string
	}{
		{port(closed), testKey, stateClosed, "-R "},
		{port(mute), testKey, stateNoAnswer, "the script does not answer"},
		{port(other.Listener), testKey, stateOther, "a different program answers"},
		{port(noHTTP), testKey, stateOther, "a different program answers"},
		{port(page.Listener), testKey, stateOther, "a different program answers"},
		{0, "", stateNoKey, "does not have the key"},
		{0, strings.Repeat("b", 64), stateWrongKey, "does not have the key"},
	} {
		f, core, s := newTest(t, "a")
		core.set.Key = c.key
		if c.port != 0 {
			core.set.Port = c.port
		}
		wants(t, call(f, cmd("a")), true, "is not connected", c.agentText)
		code, body := ask(t, f, "GET", "/api/computer", "")
		var got status
		if err := json.Unmarshal([]byte(body), &got); err != nil || code != 200 || got.State != c.state || got.HasKey != (c.key != "") {
			t.Errorf("state = %d %s, want %s", code, body, c.state)
		}
		if len(s.commands()) != 0 || len(f.history.newest("")) != 0 || !maps.Equal(core.counts, map[string]int{"computer_not_there": 1}) {
			t.Errorf("something ran, or is in the history, or the counts are wrong: %v", core.counts)
		}
	}
}

func TestResults(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		output, err, ended string
		errors             bool
		exit               int
		failed             bool
		text, how          string
	}{
		{"x", "", "", false, 0, false, "Exit code 0.\n\nx", endedDone},
		{"", "", "", false, 0, false, "Exit code 0.", endedDone},
		{"x\x1b[31m", "", "", false, 3, true, "Exit code 3.\n\nx", endedDone},
		{"x", "", "", true, 0, true, "Finished with errors. Exit code 0.\n\nx", endedErrors},
		{"x", "", "", true, 3, true, "Finished with errors. Exit code 3.\n\nx", endedErrors},
		{"x", "bad luck", "", true, 0, true, "The command failed. bad luck\n\nx", endedFailed},
		{"x", "", "timeout", false, 0, true, "The command did not end within 120 seconds, so it was stopped.\n\nx", endedTimeout},
		{"", "", "stopped", false, 0, true, "The command was stopped.", endedStopped},
		{"x", "", "running", false, 0, true, "The command does not stop. It can still run on the owner's computer.\n\nx", endedRunning},
	} {
		f, _, s := newTest(t, "a")
		s.answer = map[string]any{"output": c.output, "error": c.err, "errors": c.errors, "ended": c.ended, "exit": c.exit}
		if res := call(f, cmd("a")); res.Text != c.text || res.Failed != c.failed {
			t.Errorf("result = %+v, want %q", res, c.text)
		}
		if e := last(t, f); e.Ended != c.how || e.Exit != c.exit {
			t.Errorf("history = %+v, want %s", e, c.how)
		}
	}
	for _, raw := range []string{
		"drop", "no json", "{}", `{"error":"x"}`, `{"ended":""}`, `{"output":"","exit":0,"error":"","ended":""}`, `{"output":"","error":"","errors":false,"ended":""}`,
		`{"output":"","exit":"0","error":"","errors":false,"ended":""}`, `{"output":"","exit":0,"error":"","errors":false,"ended":"other"}`,
	} {
		f, _, s := newTest(t, "a")
		s.raw = raw
		wants(t, call(f, cmd("a")), true, "it is not known how the command ended", "can have run")
		if e := last(t, f); e.Decided != decidedRule || e.Ended != endedLost {
			t.Errorf("%s: history = %+v", raw, e)
		}
	}
	f, core, s := newTest(t, "a")
	s.raw = "refuse"
	wants(t, call(f, cmd("a")), true, "did not take the command: bad luck")
	if e := last(t, f); e.Decided != decidedNone || len(core.computer) != 0 {
		t.Errorf("a command that did not start: %+v, shown %v", e, core.computer)
	}
}

// The owner's last word counts: what they do while the command waits for the
// disk or for the answer, before it goes out.
func TestTheOwnerChangesTheirMindBeforeTheCommandGoesOut(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		change func(core *fakeCore)
		want   string
	}{
		"stop":     {func(core *fakeCore) { core.endCall(errors.New("the turn was stopped")) }, "the turn was stopped"},
		"off":      {func(core *fakeCore) { core.off = true }, "turned off in Settings"},
		"its run":  {func(core *fakeCore) { core.refused = errors.New("not in this run") }, "not in this run"},
		"key":      {func(core *fakeCore) { core.set.Key = "other" }, "changed in Settings"},
		"port":     {func(core *fakeCore) { core.set.Port++ }, "changed in Settings"},
		"the rule": {func(core *fakeCore) { core.set.Rules = nil }, "does not want this command"},
	} {
		f, core, s := newTest(t, "a")
		core.answer = says("")
		core.reads = func(n int) {
			if n == 2 {
				c.change(core)
			}
		}
		wants(t, call(f, cmd("a")), true, c.want)
		e := last(t, f)
		if want := map[bool]string{true: decidedRefused, false: decidedNone}[name == "the rule"]; e.Decided != want || e.Rule != "" || e.Ended != "" || len(s.commands()) != 0 {
			t.Errorf("%s: history = %+v, ran %q", name, e, s.commands())
		}
	}
	// Another rule of the list still allows it.
	f, core, s := newTest(t, "a b", "a *")
	core.reads = func(n int) {
		if n == 2 {
			core.set.Rules = []store.WebComputerRule{rule("a *")}
		}
	}
	wants(t, call(f, cmd("a b")), false, "Exit code 0.")
	if e := last(t, f); e.Rule != "a *" || len(s.commands()) != 1 || len(core.questions()) != 0 {
		t.Errorf("history = %+v", e)
	}
	// "Do not run" counts when a Stop comes with it.
	f, core, _ = newTest(t)
	core.answer = func(context.Context) (agentapi.Answer, error) {
		core.endCall(errors.New("the turn was stopped"))
		return agentapi.Answer{Reject: true}, context.Canceled
	}
	wants(t, call(f, cmd("a")), true, "does not want this command")
	if e := last(t, f); e.Decided != decidedRefused {
		t.Errorf("history = %+v", e)
	}
}

func TestNothingGoesOutAfterAStop(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t)
	ctx, stop := context.WithCancelCause(context.Background())
	stop(errors.New("the turn was stopped"))
	if _, err := f.clientFor(core.set).run(ctx, "1", "a", 1); err == nil || err.Error() != "the turn was stopped" || len(s.commands()) != 0 {
		t.Fatalf("error %v, ran %q", err, s.commands())
	}
}

func TestACommandThatDoesNotStop(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t, "stuck")
	f.client.stopWait = 50 * time.Millisecond
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- call(f, cmd("stuck")) }()
	eventually(t, "command", func() bool { return len(s.commands()) == 1 })
	core.endCall(errors.New("the turn was stopped"))
	wants(t, <-done, true, "does not stop. It can still run on the owner's computer")
	if e := last(t, f); e.Ended != endedRunning {
		t.Fatalf("history = %+v", e)
	}
}

func TestOffShowsAndReadsNothing(t *testing.T) {
	t.Parallel()
	f, core, _ := newTest(t, "a")
	wants(t, call(f, cmd("a")), false, "Exit code 0.")
	f.SettingsChanged(true)
	if core.computer["one"].commands != 1 {
		t.Fatalf("shown %v", core.computer)
	}
	core.off = true
	f.SettingsChanged(false)
	if len(core.computer) != 0 {
		t.Fatalf("off, and shown %v", core.computer)
	}
	again := New(core, filepath.Dir(f.history.path))
	again.Load()
	again.SettingsChanged(false)
	if len(core.computer) != 0 || len(again.history.list) != 0 {
		t.Fatalf("a start with the feature off: shown %v, read %v", core.computer, again.history.list)
	}
	core.off = false
	again.SettingsChanged(true)
	if core.computer["one"] != (used{"WORK-PC", 1}) {
		t.Fatalf("on again: shown %v", core.computer)
	}
}

func TestAStopEndsTheCommandOnTheComputer(t *testing.T) {
	t.Parallel()
	stopped := errors.New("the turn was stopped")
	for name, end := range map[string]func(f *Feature, core *fakeCore){
		"turn":     func(_ *Feature, core *fakeCore) { core.endCall(stopped) },
		"off":      func(f *Feature, _ *fakeCore) { f.SettingsChanged(true); f.SettingsChanged(false) },
		"shutdown": func(f *Feature, _ *fakeCore) { f.Stop() },
	} {
		f, core, s := newTest(t, "wait")
		s.lost = 2
		done := make(chan agentapi.HostToolResult, 1)
		go func() { done <- call(f, cmd("wait")) }()
		eventually(t, "command", func() bool { return len(s.commands()) == 1 })
		if e := last(t, f); !e.ran() || e.Ended != "" {
			t.Fatalf("%s: the history while it runs: %+v", name, e)
		}
		end(f, core)
		wants(t, <-done, true, "The command was stopped (", "half")
		if e := last(t, f); e.Ended != endedStopped {
			t.Fatalf("%s: history = %+v", name, e)
		}
		if name == "shutdown" {
			f.Wait(context.Background())
			wants(t, call(f, cmd("wait")), true, "shutting down")
		}
	}
}

func TestAStopTakesTheQuestionAway(t *testing.T) {
	t.Parallel()
	f, core, s := newTest(t)
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- call(f, cmd("a")) }()
	eventually(t, "question", func() bool { return len(core.questions()) == 1 })
	if e := last(t, f); e.Decided != decidedWaiting {
		t.Fatalf("history = %+v", e)
	}
	core.endCall(errors.New("the turn was stopped"))
	wants(t, <-done, true, "the turn was stopped")
	if e := last(t, f); e.Decided != decidedNone || len(s.commands()) != 0 {
		t.Fatalf("history = %+v, ran %q", e, s.commands())
	}
	// An answer that comes with the stop runs nothing.
	core.answer = func(context.Context) (agentapi.Answer, error) {
		core.endCall(errors.New("the turn was stopped"))
		return agentapi.Answer{Answers: [][]string{{alwaysAllow}}}, nil
	}
	wants(t, call(f, cmd("a")), true, "the turn was stopped")
	core.answer = func(context.Context) (agentapi.Answer, error) {
		return agentapi.Answer{}, errors.New("the question was withdrawn")
	}
	wants(t, call(f, cmd("a")), true, "withdrawn")
	if len(s.commands()) != 0 || len(core.set.Rules) != 0 {
		t.Fatal("it ran, or a rule was added")
	}
}

func TestWithoutAHistoryNothingRuns(t *testing.T) {
	t.Parallel()
	f, _, s := newTest(t, "a")
	if err := os.Mkdir(f.history.path, 0o700); err != nil {
		t.Fatal(err)
	}
	wants(t, call(f, cmd("a")), true, "could not write its history")
	if err := os.Remove(f.history.path); err != nil {
		t.Fatal(err)
	}
	wants(t, call(f, cmd("a")), false, "Exit code 0.")
	if n := len(s.commands()); n != 1 || len(f.history.newest("")) != 2 || f.history.newest("")[1].Decided != decidedNone {
		t.Fatalf("%d ran, history %+v", n, f.history.newest(""))
	}
	unread, _, _ := newTest(t, "a")
	if err := os.Mkdir(unread.history.path, 0o700); err != nil {
		t.Fatal(err)
	}
	unread.history = history{path: unread.history.path, now: time.Now}
	wants(t, call(unread, cmd("a")), true, "cannot read its history")
}

func TestHistoryAfterACrash(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), historyFile)
	h := &history{path: path, now: func() time.Time { return now }}
	put := func(id, decided, ended string, at time.Time) {
		t.Helper()
		if err := h.put(entry{ID: id, At: at, ThreadID: "t", Computer: "PC", Command: "run " + id, Decided: decided, Ended: ended}); err != nil {
			t.Fatal(err)
		}
	}
	put("old", decidedOnce, endedDone, now.AddDate(0, 0, -91))
	put("1", decidedWaiting, "", now)
	put("1", decidedOnce, "", now)
	put("1", decidedOnce, endedDone, now)
	put("2", decidedRule, "", now)
	put("3", decidedWaiting, "", now)
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString(`{"id":"4","at":`)
	_ = f.Close()

	h = &history{path: path, now: h.now}
	put("5", decidedRefused, "", now)
	data, _ := os.ReadFile(path)
	if string(data) != string(h.all()) || strings.Count(string(data), "\n") != 4 {
		t.Fatalf("the file has\n%s", data)
	}
	var got []string
	for _, e := range h.newest("RUN") {
		got = append(got, e.ID+" "+e.Decided+" "+e.Ended)
	}
	if want := []string{"5 refused ", "3 none ", "2 rule lost", "1 once done"}; !slices.Equal(got, want) {
		t.Fatalf("history = %q", got)
	}
	if u := h.threads()["t"]; u != (used{"PC", 2}) {
		t.Fatalf("used = %+v", u)
	}
	for i := range maxHistory {
		h.list = append(h.list, entry{ID: string(rune('a'+i%26)) + "x", At: now, Command: "many"})
	}
	put("last", decidedRefused, "", now)
	if n := len(h.list); n != maxHistory-maxHistory/10 || h.list[n-1].ID != "last" || len(h.newest("")) != shownHistory || len(h.newest("LAST")) != 1 {
		t.Fatalf("%d are left", n)
	}
}

// An entry that waits or runs is not dropped, nor is the one that ends now.
func TestTheHistoryKeepsWhatIsNotOver(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	h := &history{path: filepath.Join(t.TempDir(), historyFile), now: func() time.Time { return now }}
	waits, runs := entry{ID: "waits", At: now, Decided: decidedWaiting}, entry{ID: "runs", At: now, Decided: decidedRule}
	for _, e := range []entry{waits, runs} {
		if err := h.put(e); err != nil {
			t.Fatal(err)
		}
	}
	for range maxHistory - 2 {
		h.list = append(h.list, entry{ID: "x", At: now, Decided: decidedRefused})
	}
	if err := h.put(entry{ID: "new", At: now, Decided: decidedWaiting}); err != nil {
		t.Fatal(err)
	}
	if n := len(h.list); n != maxHistory-maxHistory/10 || h.list[0] != waits || h.list[1] != runs || h.list[n-1].ID != "new" {
		t.Fatalf("%d are left, first %+v", n, h.list[:2])
	}
	// 91 days later it ends: the file has that, and the page shows nothing so old.
	now = now.AddDate(0, 0, historyDays+1)
	if len(h.newest("")) != 0 || len(h.all()) != 0 {
		t.Fatal("the page has old commands")
	}
	runs.Ended = endedDone
	if err := h.put(runs); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(h.path); strings.Count(string(data), "\n") != 3 || !strings.Contains(string(data), `"id":"runs"`) || !strings.Contains(string(data), `"ended":"done"`) {
		t.Fatalf("the file has\n%s", data)
	}
	if len(h.newest("")) != 0 || len(h.all()) != 0 {
		t.Fatal("the page has old commands")
	}
}

func TestOnlyTheOwnerCanReadTheHistory(t *testing.T) {
	t.Parallel()
	f, _, _ := newTest(t, "a")
	private := func(when string) {
		t.Helper()
		if info, err := os.Stat(f.history.path); err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v", when, info, err)
		}
	}
	call(f, cmd("a"))
	open := func() {
		t.Helper()
		if err := os.Chmod(f.history.path, 0o644); err != nil { // #nosec G302 -- what this test repairs.
			t.Fatal(err)
		}
	}
	open()
	call(f, cmd("a"))
	private("after a command")
	open()
	f.history = history{path: f.history.path, now: time.Now}
	f.history.newest("")
	private("after a start")
}

func ask(t *testing.T, f *Feature, method, path, body string) (int, string) {
	t.Helper()
	mux := http.NewServeMux()
	f.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body)))
	return w.Code, w.Body.String()
}

func TestRoutes(t *testing.T) {
	t.Parallel()
	f, core, _ := newTest(t, "a")
	port := core.set.Port
	for _, c := range []struct {
		body string
		code int
		text string
	}{
		{`{"port":80}`, 400, "1024 to 65535"},
		{`{"key":"abc"}`, 400, "not the key of the script"},
		{`{"key":" ` + strings.Repeat("b", 64) + `\n"}`, 200, `"state":"wrong_key"`},
		{`{"key":"` + testKey + `"}`, 200, `"computer":"WORK-PC","user":"me","powershell":"5.1.1","has_key":true`},
		{`{"add_rule":" b * "}`, 200, `"rules":[{"text":"a"},{"text":"b *"}]`},
		{`{"add_rule":"b *"}`, 200, `"rules":[{"text":"a"},{"text":"b *"}]`},
		{`{"add_rule":"* b"}`, 400, "must name the program"},
		{`{"remove_rule":{"text":"b *","exact":true}}`, 200, `{"text":"b *"}`},
		{`{"remove_rule":{"text":"b *"}}`, 200, `"rules":[{"text":"a"}]`},
		{`{"remove_rule":{"text":"a"}}`, 200, `"rules":[]`},
		{`{`, 400, "invalid JSON"},
	} {
		code, text := ask(t, f, "PATCH", "/api/computer", c.body)
		if code != c.code || !strings.Contains(text, c.text) || strings.Contains(text, testKey) {
			t.Errorf("%s = %d %s, want %d %s", c.body, code, text, c.code, c.text)
		}
	}
	core.set.Rules = make([]store.WebComputerRule, maxRules)
	if code, text := ask(t, f, "PATCH", "/api/computer", `{"add_rule":"c"}`); code != 400 || !strings.Contains(text, "Remove one first") {
		t.Errorf("a full list: %d %s", code, text)
	}
	core.set.Rules, core.answer = nil, says(runOnce)
	call(f, cmd("Get-Date"))
	call(f, cmd("Get-Item x"))
	if code, text := ask(t, f, "GET", "/api/computer/history?q=get-d", ""); code != 200 || strings.Count(text, `"id"`) != 1 || !strings.Contains(text, `"command":"Get-Date"`) {
		t.Errorf("the history: %d %s", code, text)
	}
	if code, text := ask(t, f, "GET", "/api/computer/history/download", ""); code != 200 || strings.Count(text, "\n") != 2 {
		t.Errorf("the download: %d %s", code, text)
	}
	if code, text := ask(t, f, "GET", "/api/computer/script", ""); code != 200 || text != string(script) {
		t.Errorf("the script: %d, %d bytes", code, len(text))
	}
	if code, _ := ask(t, f, "PATCH", "/api/computer", `{"port":9223}`); code != 200 || core.set.Port != 0 {
		t.Errorf("the default port: %d, saved %d, was %d", code, core.set.Port, port)
	}
	core.off = true
	if code, _ := ask(t, f, "GET", "/api/computer/script", ""); code != http.StatusConflict {
		t.Errorf("off: %d", code)
	}
}

// Windows PowerShell 5.1 reads a file without a mark as ANSI.
func TestTheScriptIsPlainASCII(t *testing.T) {
	t.Parallel()
	for i, c := range script {
		if c > 126 || c < 32 && c != '\n' {
			t.Fatalf("byte %d is %#x", i, c)
		}
	}
}
