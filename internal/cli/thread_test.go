package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/adapter/copilot"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

// scriptedProvider stands in for Copilot in the test service: the first word
// of a prompt says how its turn goes. "gate" works until the file named by
// UAM_TEST_GATE exists.
func scriptedProvider() *agenttest.Provider {
	p := agenttest.NewProvider("fake", agentapi.Capabilities{Cancel: true, Permissions: true, Questions: true})
	p.SetModels([]agentapi.Model{
		{ID: "auto", Name: "Auto"},
		{ID: "model-1", Name: "Model One", Efforts: []string{"low", "high"}},
	}, nil)
	// A restarted service finds the conversations of the one before.
	for _, id := range []string{"conv_fake_1", "conv_fake_2"} {
		p.AddConversation(id, nil)
	}
	p.SetOpenHook(func(c *agenttest.Conversation) {
		c.SetCancelHook(func(context.Context) error {
			c.EmitTurn(agentapi.TurnCancelled, "")
			return nil
		})
		c.SetSendHook(func(_ context.Context, prompt string) error {
			c.EmitTurn(agentapi.TurnWorking, "")
			finish := func() {
				c.EmitItem(agentapi.Item{ID: "reply-" + prompt, Kind: agentapi.ItemAssistant, Text: "Reply to: " + prompt, Time: time.Now()})
				c.EmitTurn(agentapi.TurnCompleted, "")
			}
			word, _, _ := strings.Cut(prompt, " ")
			switch word {
			case "fail":
				c.EmitTurn(agentapi.TurnFailed, "the model is gone")
			case "sign-in":
				c.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnFailed, Error: "signed out", Failure: &agentapi.TurnFailure{Kind: agentapi.ErrorAuthentication}}})
			case "refuse":
				return errors.New("no such model")
			case "ask":
				c.EmitInteraction(agentapi.Interaction{ID: "q", Kind: agentapi.InteractionQuestion, Title: "Pick", State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: "Color?", Custom: true}}})
			case "permit":
				c.EmitInteraction(agentapi.Interaction{ID: "p", Kind: agentapi.InteractionPermission, Title: "Run ls", State: agentapi.InteractionPending, Options: []agentapi.Option{{ID: "once", Label: "Allow once", AllowOnce: true}, {ID: "deny", Label: "Deny", Reject: true}}})
			case "gate":
				go func() {
					for {
						if _, err := os.Stat(os.Getenv("UAM_TEST_GATE")); err == nil {
							finish()
							return
						}
						time.Sleep(20 * time.Millisecond)
					}
				}()
			default:
				finish()
			}
			return nil
		})
	})
	return p
}

// threadService is a test service with one Project.
type threadService struct{ session, gate, dir, project string }

func startThreadService(t *testing.T, args ...string) *threadService {
	t.Helper()
	s := &threadService{session: secureSessionDir(t), gate: filepath.Join(t.TempDir(), "gate"), dir: t.TempDir()}
	t.Setenv("UAM_SESSION_DIR", s.session)
	t.Setenv("UAM_CONFIG_DIR", t.TempDir())
	t.Setenv("UAM_TEST_WEB_SERVICE", "script")
	t.Setenv("UAM_TEST_GATE", s.gate)
	t.Setenv(copilot.CLIOwnerEnv, "")
	t.Cleanup(func() { killWebService(s.session) })
	s.start(t, args...)
	var p web.Project
	must(t, newService().call(t.Context(), http.MethodPost, "api/projects", map[string]string{"dir": s.dir, "name": "Shop"}, &p))
	s.project = p.ID
	return s
}

func (s *threadService) start(t *testing.T, args ...string) {
	t.Helper()
	captureCLIStdout(t, func() { must(t, Run(t.Context(), append([]string{"web", "--listen", "127.0.0.1:0"}, args...))) })
}

func (s *threadService) stop(t *testing.T) {
	t.Helper()
	captureCLIStdout(t, func() { must(t, Run(t.Context(), []string{"web", "stop"})) })
}

// uamThread runs uam thread args and returns its exit code and output.
func uamThread(t *testing.T, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	stderr = captureCLIStderr(t, func() {
		stdout = captureCLIStdout(t, func() {
			var coded *exitError
			if err := Run(t.Context(), append([]string{"thread"}, args...)); errors.As(err, &coded) {
				code = coded.code
			} else if err != nil {
				t.Errorf("uam thread %q = %v, want an exit code", args, err)
			}
		})
	})
	return code, stdout, stderr
}

func (s *threadService) begin(t *testing.T, args ...string) string {
	t.Helper()
	code, out, errs := uamThread(t, append([]string{"start", "--project", s.project}, args...)...)
	id, _, _ := strings.Cut(out, "\n")
	if code != 0 || len(id) != 36 {
		t.Fatalf("start %q = %d, %q, %q", args, code, out, errs)
	}
	return id
}

func listThreads(t *testing.T, args ...string) []threadInfo {
	t.Helper()
	code, out, errs := uamThread(t, append([]string{"list", "--json"}, args...)...)
	var list []threadInfo
	if err := json.Unmarshal([]byte(out), &list); err != nil || code != 0 {
		t.Fatalf("list %q = %d, %q, %q: %v", args, code, out, errs, err)
	}
	return list
}

// Each way a turn can end has its exit code and its word.
func TestThreadExitCodes(t *testing.T) {
	s := startThreadService(t, "--public-origin", "https://uam.example.com")
	for _, tc := range []struct {
		prompt, state string
		code          int
	}{
		{"finish", stateFinished, 0},
		{"fail", stateFailed, exitFailed},
		{"ask", stateAnswer, exitPerson},
		{"permit", statePermission, exitPerson},
		{"sign-in", stateSignIn, exitPerson},
	} {
		code, out, errs := uamThread(t, "start", "--project", "shop", "--wait", tc.prompt)
		lines := strings.Split(strings.TrimSpace(out), "\n")
		if code != tc.code || errs != "" || len(lines) != 3 || lines[1] != "https://uam.example.com/#task="+lines[0] || lines[2] != tc.state {
			t.Errorf("start --wait %s = %d, %q, %q; want %d and %s", tc.prompt, code, out, errs, tc.code, tc.state)
			continue
		}
		if code, out, _ := uamThread(t, "wait", lines[0]); code != tc.code || out != lines[0]+"  "+tc.state+"\n" {
			t.Errorf("wait for %s = %d, %q; want %d", tc.prompt, code, out, tc.code)
		}
	}

	// A Thread that is stopped, and one that outlasts the time limit.
	id := s.begin(t, "gate")
	if code, out, errs := uamThread(t, "wait", id, "--timeout", "200ms"); code != exitTime || out != id+"  working\n" || !strings.Contains(errs, "time limit") {
		t.Fatalf("wait past its limit = %d, %q, %q", code, out, errs)
	}
	if code, _, errs := uamThread(t, "stop", id); code != 0 {
		t.Fatalf("stop = %d, %q", code, errs)
	}
	if code, out, _ := uamThread(t, "wait", id); code != exitFailed || out != id+"  stopped\n" {
		t.Fatalf("wait for a stopped Thread = %d, %q", code, out)
	}
	if code, _, errs := uamThread(t, "stop", id); code != exitFailed || !strings.Contains(errs, "no turn is running") {
		t.Fatalf("second stop = %d, %q", code, errs)
	}
	code, out, _ := uamThread(t, "start", "--project", s.dir, "--wait", "--json", "--timeout", "150ms", "gate two")
	var info threadInfo
	if err := json.Unmarshal([]byte(out), &info); err != nil || code != exitTime || info.State != stateWorking || info.ID == "" {
		t.Fatalf("start --wait --json past its limit = %d, %q, %v", code, out, err)
	}
	// A failed Thread goes before one that needs a person, and that before a finished one.
	states := map[string]string{}
	for _, th := range listThreads(t) {
		states[th.State] = th.ID
	}
	if code, _, _ := uamThread(t, "wait", states[stateFinished], states[stateAnswer]); code != exitPerson {
		t.Fatalf("wait for a finished and an asking Thread = %d", code)
	}
	if code, _, _ := uamThread(t, "wait", states[stateAnswer], states[stateFailed], states[stateFinished]); code != exitFailed {
		t.Fatalf("wait with a failed Thread = %d", code)
	}
}

func TestThreadListShowAndSend(t *testing.T) {
	s := startThreadService(t)
	id := s.begin(t, "--title", "Night build", "first")
	if code, _, errs := uamThread(t, "wait", id); code != 0 {
		t.Fatalf("wait = %d, %q", code, errs)
	}
	var code int
	var errs string
	withCLIStdin(t, "second\n", func() { code, _, errs = uamThread(t, "send", id, "-") })
	if code != 0 {
		t.Fatalf("send = %d, %q", code, errs)
	}
	if code, _, _ := uamThread(t, "wait", id); code != 0 {
		t.Fatal("the sent message did not finish")
	}
	code, out, errs := uamThread(t, "show", id)
	for _, want := range []string{id + "\nhttp://127.0.0.1:", "Title:          Night build\n", "Project:        Shop\n", "State:          finished\n", "Changed files:  0\n", "\nReply to: second\n"} {
		if code != 0 || !strings.Contains(out, want) {
			t.Fatalf("show = %d, %q, %q; lacks %q", code, out, errs, want)
		}
	}
	code, out, _ = uamThread(t, "show", "--json", id)
	var info threadInfo
	if err := json.Unmarshal([]byte(out), &info); err != nil || code != 0 || info.Reply == nil || *info.Reply != "Reply to: second" || info.State != stateFinished {
		t.Fatalf("show --json = %d, %q, %v", code, out, err)
	}

	gate := s.begin(t, "gate")
	if list := listThreads(t, "--state", "working", "--project", "Shop"); len(list) != 1 || list[0].ID != gate || list[0].Project != "Shop" {
		t.Fatalf("working Threads = %+v", list)
	}
	if list := listThreads(t, "--state", "archived"); len(list) != 0 {
		t.Fatalf("archived Threads = %+v", list)
	}
	code, out, _ = uamThread(t, "list")
	if lines := strings.Split(strings.TrimSpace(out), "\n"); code != 0 || len(lines) != 2 || !strings.HasPrefix(lines[0], gate+"  working") || !strings.Contains(lines[1], "finished  Shop") || !strings.HasSuffix(lines[1], "Night build") {
		t.Fatalf("list = %d, %q", code, out)
	}
	// Two Threads: wait ends when both do.
	done := make(chan struct{})
	go func() { defer close(done); time.Sleep(100 * time.Millisecond); _ = os.WriteFile(s.gate, nil, 0o600) }()
	if code, out, _ := uamThread(t, "wait", id, gate); code != 0 || out != id+"  finished\n"+gate+"  finished\n" {
		t.Fatalf("wait for two = %d, %q", code, out)
	}
	<-done
	if code, out, _ := uamThread(t, "wait", id, "missing"); code != exitCall || out != "" {
		t.Fatalf("wait for one that is missing = %d, %q", code, out)
	}
}

// The Thread starts with the defaults of the New thread page where a flag
// does not say otherwise, and a refused prompt leaves the Thread's ID.
func TestThreadStartChoices(t *testing.T) {
	s := startThreadService(t)
	svc := newService()
	must(t, svc.call(t.Context(), http.MethodPatch, "api/settings", map[string]any{"task_defaults": web.TaskDefaults{Provider: "fake", Model: "model-1", Effort: "high", ContextSize: "default", Mode: "yolo"}}, nil))
	for _, tc := range []struct {
		args                []string
		model, effort, mode string
	}{
		{nil, "model-1", "high", "yolo"},
		{[]string{"--mode", "safe", "--effort", "low"}, "model-1", "low", "safe"},
		{[]string{"--model", "auto", "--mode", "allow-all"}, "auto", "", "yolo"},
		{[]string{"--model", "model one"}, "model-1", "high", "yolo"},
	} {
		id := s.begin(t, append(tc.args, "finish")...)
		if got, err := svc.summary(t.Context(), id); err != nil || got.Model != tc.model || got.Effort != tc.effort || got.Mode != tc.mode {
			t.Errorf("start %q = %q %q %q, %v; want %+v", tc.args, got.Model, got.Effort, got.Mode, err, tc)
		}
	}
	code, out, errs := uamThread(t, "start", "--project", s.project, "refuse")
	id, _, _ := strings.Cut(out, "\n")
	if code != exitFailed || len(id) != 36 || !strings.Contains(errs, "its prompt was not sent") {
		t.Fatalf("a refused prompt = %d, %q, %q", code, out, errs)
	}
}

// A new worktree is set up before the first message goes, and --wait counts
// that as work.
func TestThreadStartInAWorktree(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed") // the distro images of CI
	}
	s := startThreadService(t)
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "first"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = s.dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %q: %v\n%s", args, err, out)
		}
	}
	svc := newService()
	must(t, svc.call(t.Context(), http.MethodPatch, "api/projects/"+s.project, map[string]string{"setup_command": "sleep 0.5; echo ready > setup.txt"}, nil))
	code, out, errs := uamThread(t, "start", "--project", s.project, "--worktree", "--wait", "check the build")
	id, _, _ := strings.Cut(out, "\n")
	if code != 0 || errs != "" || !strings.HasSuffix(out, "\nfinished\n") {
		t.Fatalf("start --worktree --wait = %d, %q, %q", code, out, errs)
	}
	got, err := svc.summary(t.Context(), id)
	must(t, err)
	if got.Worktree.Path == "" || !strings.Contains(got.Worktree.Branch, "check") {
		t.Fatalf("worktree = %+v", got.Worktree)
	}
	if _, err := os.Stat(filepath.Join(got.Worktree.Path, "setup.txt")); err != nil {
		t.Fatalf("the message went before the setup ended: %v", err)
	}
}

// What is wrong with a call is exit code 4, before anything starts.
func TestThreadWrongCalls(t *testing.T) {
	s := startThreadService(t)
	for _, tc := range []struct {
		args []string
		want string
	}{
		{nil, "needs a command"},
		{[]string{"begin"}, "unknown command"},
		{[]string{"start", "work"}, "--project is missing"},
		{[]string{"start", "--project", "Shop"}, "too few arguments"},
		{[]string{"start", "--project", "Shop", "two", "words"}, "put the prompt in quotes"},
		{[]string{"start", "--project", "Shop", ""}, "is empty"},
		{[]string{"start", "--project", "Shop", "  "}, "the prompt is empty"},
		{[]string{"start", "--project", "Shop", "--nope", "work"}, "not defined: -nope"},
		{[]string{"start", "--project", "Shop", "--timeout", "1m", "work"}, "needs --wait"},
		{[]string{"start", "--project", "Shop", "--mode", "yolo", "work"}, "safe, assisted or allow-all"},
		{[]string{"start", "--project", "Shop", "--model", "none", "work"}, "it offers: auto, model-1"},
		{[]string{"start", "--project", "Shop", "--model", "model-1", "--effort", "huge", "work"}, "effort"},
		{[]string{"start", "--project", "Nowhere", "work"}, "no Project"},
		{[]string{"start", "--project", "Shop", strings.Repeat("x", web.MaxPromptBytes+1)}, "longer than 256 KiB"},
		{[]string{"list", "extra"}, "unexpected arguments"},
		{[]string{"list", "--state", "busy"}, "must be one of"},
		{[]string{"list", "--project", "Nowhere"}, "no Project"},
		{[]string{"show"}, "too few"},
		{[]string{"show", "missing"}, "not found"},
		{[]string{"send", "missing", "hello"}, "not found"},
		{[]string{"stop", "missing"}, "not found"},
		{[]string{"wait"}, "too few"},
		{[]string{"wait", "missing"}, "no Thread with the ID"},
		{[]string{"wait", "x", "--timeout", "-1s"}, "above zero"},
	} {
		if code, out, errs := uamThread(t, tc.args...); code != exitCall || out != "" || !strings.Contains(errs, tc.want) || strings.Count(errs, "\n") != 1 {
			t.Errorf("uam thread %.80q = %d, %q, %q; want 4 and %q", tc.args, code, out, errs, tc.want)
		}
	}
	if n := len(listThreads(t)); n != 0 {
		t.Fatalf("wrong calls made %d Threads", n)
	}
	// Two Projects of one name need the ID.
	var other web.Project
	must(t, newService().call(t.Context(), http.MethodPost, "api/projects", map[string]string{"dir": t.TempDir(), "name": "Shop"}, &other))
	if code, _, errs := uamThread(t, "list", "--project", "Shop"); code != exitCall || !strings.Contains(errs, other.ID) || !strings.Contains(errs, s.project) {
		t.Fatalf("two Projects of one name = %d, %q", code, errs)
	}

	s.stop(t)
	for _, args := range [][]string{{"list"}, {"wait", "x"}, {"start", "--project", "Shop", "work"}} {
		if code, _, errs := uamThread(t, args...); code != exitCall || !strings.Contains(errs, "UAM does not run") {
			t.Errorf("uam thread %q without a service = %d, %q", args, code, errs)
		}
	}
}

// An agent UAM runs is sent to UAM's own tools; it can still look.
func TestThreadRefusesAgentShells(t *testing.T) {
	startThreadService(t)
	t.Setenv(copilot.CLIOwnerEnv, "1:2")
	for _, args := range [][]string{{"start", "--project", "Shop", "work"}, {"send", "x", "work"}, {"stop", "x"}} {
		tool := "uam_send"
		if args[0] == "start" {
			tool = "uam_create_task"
		}
		if code, out, errs := uamThread(t, args...); code != exitCall || out != "" || !strings.Contains(errs, tool) || strings.Count(errs, "\n") != 1 {
			t.Errorf("uam thread %q in an agent's shell = %d, %q, %q", args, code, out, errs)
		}
	}
	if n := len(listThreads(t)); n != 0 {
		t.Fatalf("an agent's shell made %d Threads", n)
	}
}

// wait goes on over a restart of the service, also on another port, and ends
// with what the Thread did then.
func TestThreadWaitSurvivesARestart(t *testing.T) {
	for _, tc := range []struct {
		name, resume, mode string
		code               int
		state              string
	}{
		{"never", store.ResumeNever, "allow-all", exitFailed, stateInterrupted},
		{"always", store.ResumeAlways, "safe", 0, stateFinished},
		{"default in Allow all", "", "allow-all", 0, stateFinished},
		{"default in Safe", "", "safe", exitFailed, stateInterrupted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := startThreadService(t)
			if tc.resume != "" {
				must(t, newService().call(t.Context(), http.MethodPatch, "api/settings", map[string]string{"resume_turns": tc.resume}, nil))
			}
			id := s.begin(t, "--mode", tc.mode, "gate")
			type result struct {
				threads []web.SessionSummary
				code    int
				err     error
			}
			done := make(chan result, 1)
			errs := captureCLIStderr(t, func() {
				go func() {
					threads, code, err := newService().wait(context.Background(), []string{id}, time.Minute)
					done <- result{threads, code, err}
				}()
				time.Sleep(300 * time.Millisecond) // the stream is open
				s.stop(t)
				select {
				case r := <-done:
					t.Errorf("wait ended with the service: %+v", r)
				case <-time.After(700 * time.Millisecond):
				}
				s.start(t)
				r := <-done
				if r.err != nil || r.code != tc.code || len(r.threads) != 1 {
					t.Errorf("wait over a restart = %+v", r)
				} else if state, _ := stateOf(r.threads[0]); state != tc.state {
					t.Errorf("state after the restart = %s, want %s", state, tc.state)
				}
			})
			if strings.Count(errs, "UAM does not answer") != 1 {
				t.Errorf("messages = %q", errs)
			}
		})
	}
}

// A service that stays away ends the wait with exit code 4.
func TestThreadWaitGivesUpOnAGoneService(t *testing.T) {
	s := startThreadService(t)
	id := s.begin(t, "gate")
	limit := awayLimit
	awayLimit = time.Second
	defer func() { awayLimit = limit }()
	time.AfterFunc(200*time.Millisecond, func() { _, _ = web.Stop(context.Background(), s.session) })
	if code, _, errs := uamThread(t, "wait", id); code != exitCall || !strings.Contains(errs, "did not come back") {
		t.Fatalf("wait for a gone service = %d, %q", code, errs)
	}
}

// When the answer to start is lost, the same request goes again and makes no
// second Thread, nor a second message.
func TestThreadStartRepeatsALostRequestOnce(t *testing.T) {
	s := startThreadService(t)
	st, _ := web.ReadRunning(s.session)
	target, err := url.Parse(st.URL())
	must(t, err)
	// The Host stays that of the proxy: the sign-in belongs to it.
	proxy := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(target); r.Out.Host = r.In.Host }}
	var creates, prompts atomic.Int32
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lost := r.Method == http.MethodPost && (r.URL.Path == "/api/sessions" && creates.Add(1) == 1 || strings.HasSuffix(r.URL.Path, "/prompt") && prompts.Add(1) == 1)
		if !lost {
			proxy.ServeHTTP(w, r)
			return
		}
		proxy.ServeHTTP(httptest.NewRecorder(), r) // The service did it.
		conn, _, err := http.NewResponseController(w).Hijack()
		if err == nil {
			_ = conn.Close()
		}
	}))
	defer front.Close()
	// The commands find the service through another runtime folder.
	dir := secureSessionDir(t)
	data, err := json.Marshal(web.DaemonState{PID: os.Getpid(), StartTime: daemonruntime.ProcStartTime(os.Getpid()), Listen: strings.TrimPrefix(front.URL, "http://")})
	must(t, err)
	must(t, os.WriteFile(filepath.Join(dir, "web.json"), data, 0o600))
	t.Setenv("UAM_SESSION_DIR", dir)

	code, out, errs := uamThread(t, "start", "--project", "Shop", "--wait", "once")
	id, _, _ := strings.Cut(out, "\n")
	if code != 0 || creates.Load() != 2 || prompts.Load() != 2 || strings.Count(errs, "does not answer") != 2 {
		t.Fatalf("start over lost answers = %d, %q, %q with %d creates and %d prompts", code, out, errs, creates.Load(), prompts.Load())
	}
	if list := listThreads(t); len(list) != 1 || list[0].ID != id {
		t.Fatalf("Threads after a repeated start = %+v", list)
	}
	var detail web.SessionDetail
	must(t, newService().call(t.Context(), http.MethodGet, threadPath(id), nil, &detail))
	if n := len(slices.DeleteFunc(detail.Items, func(it agentapi.Item) bool { return it.Kind != agentapi.ItemAssistant })); n != 1 {
		t.Fatalf("the prompt ran %d times", n)
	}
}

// The token stays in its file: no output has it, and a token the service does
// not know is a wrong call.
func TestThreadKeepsTheToken(t *testing.T) {
	s := startThreadService(t, "--log-headers")
	token, err := web.LoadOrCreateToken(web.TokenPath())
	must(t, err)
	_, out, errs := uamThread(t, "start", "--project", s.project, "--wait", "--json", "finish")
	if strings.Contains(out+errs, token) {
		t.Fatal("the output has the token")
	}
	must(t, web.SetToken(web.TokenPath(), strings.Repeat("0", 40)))
	if code, _, errs := uamThread(t, "list"); code != exitCall || !strings.Contains(errs, "did not accept its access token file") {
		t.Fatalf("list with another token = %d, %q", code, errs)
	}
}

func TestThreadHelp(t *testing.T) {
	t.Setenv("UAM_SESSION_DIR", secureSessionDir(t))
	for _, args := range [][]string{{"--help"}, {"help"}, {"start", "--help"}, {"wait", "-h"}} {
		if code, out, errs := uamThread(t, args...); code != 0 || out != threadHelp+"\n" || errs != "" {
			t.Errorf("uam thread %q = %d, %q, %q", args, code, out, errs)
		}
	}
	var usage bytes.Buffer
	Usage(&usage)
	if n := strings.Count(usage.String(), "uam thread"); n != 1 {
		t.Fatalf("uam help names uam thread %d times", n)
	}
}

// The words and codes of the states no scripted turn reaches.
func TestThreadStates(t *testing.T) {
	for _, tc := range []struct {
		t    web.SessionSummary
		want string
		code int
	}{
		{web.SessionSummary{State: web.StateStarting}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateCompleted, SubagentsRunning: 1}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateCompleted, BackgroundTasksRunning: 1}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateIdle, Queued: 1}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateCompleted, Queued: 1, QueuePaused: true}, statePaused, exitPerson},
		{web.SessionSummary{State: web.StateCompleted, Queued: 1, Budget: &web.BudgetView{Reached: true}}, statePaused, exitPerson},
		{web.SessionSummary{State: web.StateCompleted, Budget: &web.BudgetView{Reached: true, WrappingUp: true}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateIdle, Sending: true}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateFailed, Retry: &web.FailureRetry{}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateFailed, Queued: 1}, stateWorking, stillWorks},
		// One that waits to start goes on by itself, whatever its last turn
		// did or a pause holds behind its next message, unless it needs a
		// person for it.
		{web.SessionSummary{State: web.StateIdle, Queued: 1, Waiting: web.WaitingToStart{Reason: "limit", Limit: 1}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateInterrupted, Queued: 2, QueuePaused: true, Waiting: web.WaitingToStart{Reason: "limit", Limit: 1}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateIdle, Queued: 1, Waiting: web.WaitingToStart{Reason: "thread", Thread: "a"}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateIdle, Queued: 1, Waiting: web.WaitingToStart{Reason: "restart"}}, stateWorking, stillWorks},
		{web.SessionSummary{State: web.StateIdle, Queued: 1, Waiting: web.WaitingToStart{Reason: "thread", Thread: "a", Ended: "failed"}}, statePaused, exitPerson},
		{web.SessionSummary{State: web.StateIdle, Queued: 1, Waiting: web.WaitingToStart{Reason: "account"}}, stateSignIn, exitPerson},
		{web.SessionSummary{State: web.StateCompleted, Denied: "Run ls"}, stateStopped, exitFailed},
		{web.SessionSummary{State: web.StateClosed}, stateIdle, 0},
	} {
		if got, code := stateOf(tc.t); got != tc.want || code != tc.code {
			t.Errorf("stateOf(%s) = %s, %d; want %s, %d", tc.t.State, got, code, tc.want, tc.code)
		}
	}
}

// A Thread whose background command ended counts as finished only when no
// turn of its own follows, and a deleted one ends the wait.
func TestThreadWaitHoldsAFollowUpTurn(t *testing.T) {
	event := func(name string, v any) streamEvent {
		data, err := json.Marshal(v)
		must(t, err)
		return streamEvent{name, data}
	}
	th := web.SessionSummary{ID: "a", State: web.StateCompleted, BackgroundTasksRunning: 1}
	w := &waiting{threads: []*waited{{id: "a"}}}
	must(t, w.take(event("snapshot", map[string]any{"sessions": []web.SessionSummary{th}})))
	if _, works := w.left(); !works {
		t.Fatal("a running background command ended the wait")
	}
	th.BackgroundTasksRunning = 0
	must(t, w.take(event("session", map[string]any{"session": th})))
	th.Title = "New title"
	must(t, w.take(event("session", map[string]any{"session": th})))
	if left, works := w.left(); works || left <= 0 || left > followUpWait {
		t.Fatalf("after the command = %v, %v; want a short hold", left, works)
	}
	th.State = web.StateWorking
	must(t, w.take(event("session", map[string]any{"session": th})))
	th.State = web.StateCompleted
	must(t, w.take(event("session", map[string]any{"session": th})))
	if left, works := w.left(); works || left > endWait {
		t.Fatalf("after the follow-up turn = %v, %v; want the end", left, works)
	}
	// A queue that is paused for a moment, before UAM sends its next message.
	th.State = web.StateWorking
	must(t, w.take(event("session", map[string]any{"session": th})))
	th.State, th.Queued, th.QueuePaused = web.StateFailed, 1, true
	must(t, w.take(event("session", map[string]any{"session": th})))
	if left, works := w.left(); works || left <= 0 || left > endWait {
		t.Fatalf("at a paused queue = %v, %v; want a moment", left, works)
	}
	var coded *exitError
	if err := w.take(event("session_removed", map[string]string{"session_id": "a"})); !errors.As(err, &coded) || coded.code != exitFailed {
		t.Fatalf("a deleted Thread = %v", err)
	}
	for _, name := range []string{"snapshot", "session", "session_removed"} {
		if w.take(streamEvent{name, []byte("{")}) == nil {
			t.Errorf("a broken %s event was taken", name)
		}
	}
}

// A message UAM could not confirm is no success.
func TestThreadUnconfirmedMessage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(web.Submission{Status: web.SubmissionUncertain, Error: "not confirmed"})
	}))
	defer srv.Close()
	s := newService()
	s.state, s.cookies = web.DaemonState{Listen: strings.TrimPrefix(srv.URL, "http://")}, []*http.Cookie{{Name: "a", Value: "b"}}
	var coded *exitError
	if err := s.submit(t.Context(), "a", "work", web.ModeSend); !errors.As(err, &coded) || coded.code != exitFailed || coded.msg != "not confirmed" {
		t.Fatalf("an unconfirmed message = %v", err)
	}
}

// Assisted as the default starts in Safe where the provider cannot offer it,
// as in the browser, and never in Allow all.
func TestNewThreadAssistedDefault(t *testing.T) {
	meta := web.Meta{Providers: []web.ProviderInfo{{Name: "fake", Available: true}}}
	settings := web.Settings{TaskDefaults: web.TaskDefaults{Provider: "fake", Mode: "assisted"}}
	req, note, err := newThread(meta, settings, web.Project{ID: "p"}, threadChoices{})
	if err != nil || req.Mode != "safe" || note == "" {
		t.Fatalf("unavailable Assisted = %+v, %q, %v", req, note, err)
	}
	meta.Providers[0].Capabilities.AssistedPermissions = true
	if req, note, _ := newThread(meta, settings, web.Project{ID: "p"}, threadChoices{}); req.Mode != "assisted" || note != "" {
		t.Fatalf("available Assisted = %+v, %q", req, note)
	}
}

// The process ends with the code, and says why once.
func TestThreadExitCodeOfTheProcess(t *testing.T) {
	cmd := cliMainSubprocess(t, "thread", t.TempDir(), t.TempDir())
	cmd.Env = append(cmd.Env, "UAM_SESSION_DIR="+secureSessionDir(t), `UAM_TEST_MAIN_ARGS=["thread","list"]`)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	var ended *exec.ExitError
	if err := cmd.Run(); !errors.As(err, &ended) || ended.ExitCode() != exitCall || stderr.String() != "uam: UAM does not run; start it with uam web\n" {
		t.Fatalf("uam thread list without a service = %v, %q", err, stderr.String())
	}
}

// What a refusal means for a script. The service sends the two sign-in codes
// (internal/web/account.go).
func TestThreadRefusalCodes(t *testing.T) {
	for _, tc := range []struct{ status, code int }{{http.StatusBadRequest, exitCall}, {http.StatusNotFound, exitCall}, {http.StatusTooManyRequests, exitCall}, {http.StatusConflict, exitFailed}, {http.StatusBadGateway, exitFailed}} {
		if got := (&apiError{status: tc.status}).ExitCode(); got != tc.code {
			t.Errorf("a refusal with %d = %d, want %d", tc.status, got, tc.code)
		}
	}
	for _, code := range []string{"provider_signed_out", "account_not_linked"} {
		if got := (&apiError{status: http.StatusConflict, code: code}).ExitCode(); got != exitPerson {
			t.Errorf("a refusal with %s = %d, want %d", code, got, exitPerson)
		}
	}
}

// While UAM resumes interrupted turns one after the other, an interrupted
// Thread has not ended; without that, or before a restart, it has. Which
// Threads it resumes is its setting.
func TestThreadWaitHoldsForAResume(t *testing.T) {
	for _, tc := range []struct {
		restarted        bool
		settings, thread string
		holds            bool
	}{
		{true, `{}`, `"mode":"yolo"`, true},
		{false, `{}`, `"mode":"yolo"`, false},
		{true, `{}`, `"mode":"yolo","mode_unknown":true`, false},
		{true, `{}`, `"mode":"safe"`, false},
		{true, `{"resume_turns":"always"}`, `"mode":"safe"`, true},
		{true, `{"resume_turns":"never"}`, `"mode":"yolo"`, false},
	} {
		w := &waiting{threads: []*waited{{id: "a"}}, restarted: tc.restarted}
		for _, state := range []string{web.StateWorking, web.StateInterrupted} {
			must(t, w.take(streamEvent{name: "snapshot", data: fmt.Appendf(nil, `{"sessions":[{"id":"a","state":%q,%s}],"settings":%s}`, state, tc.thread, tc.settings)}))
		}
		if left, works := w.left(); works || left > endWait != tc.holds {
			t.Errorf("%+v = %v, %v", tc, left, works)
		}
	}
}
