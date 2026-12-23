package web

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
)

func setTerminal(t *testing.T, m *Manager, on bool) {
	t.Helper()
	if _, err := m.UpdateSettings(SettingsPatch{Terminal: &on}); err != nil {
		t.Fatal(err)
	}
}

func waitGone(t *testing.T, pid int) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); daemonruntime.ProcAlive(pid); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("process %d still runs", pid)
		}
	}
}

// commandEvent is one event of a run's stream, whichever it is.
type commandEvent struct {
	Event      string
	RunID      string `json:"run_id"`
	Cwd        string `json:"cwd"`
	Stream     string `json:"stream"`
	Data       string `json:"data"`
	ExitCode   int    `json:"exit_code"`
	DurationMS *int64 `json:"duration_ms"`
	Canceled   bool   `json:"canceled"`
	Error      string `json:"error"`
}

// readCommandEvent reads the next event of a run's stream, heartbeats aside.
func readCommandEvent(t *testing.T, stream *bufio.Reader) commandEvent {
	t.Helper()
	var ev commandEvent
	for {
		line, err := stream.ReadString('\n')
		if err != nil {
			t.Fatalf("the stream ended after %+v: %v", ev, err)
		}
		line = strings.TrimSuffix(line, "\n")
		switch {
		case strings.HasPrefix(line, "event: "):
			ev.Event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			noErr(t, json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev))
		case line == "" && ev.Event == "keep-alive":
			ev = commandEvent{}
		case line == "":
			return ev
		default:
			t.Fatalf("stream line %q", line)
		}
	}
}

// commandResult is a finished run: its start and done events, and what it
// printed to each pipe.
type commandResult struct {
	start, done    commandEvent
	stdout, stderr string
	events         int
}

func readCommandResult(t *testing.T, stream *bufio.Reader) commandResult {
	t.Helper()
	res := commandResult{start: readCommandEvent(t, stream)}
	if res.start.Event != "start" {
		t.Fatalf("first event = %+v", res.start)
	}
	for {
		ev := readCommandEvent(t, stream)
		res.events++
		switch {
		case ev.Event == "output" && ev.Stream == "stdout":
			res.stdout += ev.Data
		case ev.Event == "output" && ev.Stream == "stderr":
			res.stderr += ev.Data
		case ev.Event == "done":
			res.done = ev
			if _, err := stream.ReadByte(); err != io.EOF {
				t.Fatalf("the stream went on after done: %v", err)
			}
			return res
		default:
			t.Fatalf("event = %+v", ev)
		}
	}
}

func commandBody(t *testing.T, fields map[string]string) string {
	t.Helper()
	body, err := json.Marshal(fields)
	noErr(t, err)
	return string(body)
}

// newCommandServer is a test server with the terminal on and a Project to
// run commands in.
func newCommandServer(t *testing.T) (*testServer, string, string) {
	t.Helper()
	ts := newTestServer(t, ServerConfig{})
	setTerminal(t, ts.m, true)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	return ts, addProject(t, ts.m, dir), dir
}

// runCommand runs a command at project to its end.
func runCommand(t *testing.T, ts *testServer, project string, fields map[string]string) commandResult {
	t.Helper()
	w := ts.want(t, http.StatusOK, http.MethodPost, "/api/projects/"+project+"/terminal/run", commandBody(t, fields), withCookie(ts))
	if h := w.Header(); h.Get("Content-Type") != "text/event-stream" || h.Get("Cache-Control") != "no-store" || h.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("stream headers = %v", h)
	}
	return readCommandResult(t, bufio.NewReader(w.Body))
}

// liveCommand is a run over a real connection, read as it streams; drop
// closes the connection.
type liveCommand struct {
	*bufio.Reader
	start commandEvent
	drop  context.CancelFunc
	// out is the output read so far: one event may carry several lines.
	out string
}

func startLiveCommand(t *testing.T, ts *testServer, project string, fields map[string]string) *liveCommand {
	t.Helper()
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	return startLiveCommandAs(t, httpSrv, validCookie(ts.srv, u.Host), project, fields)
}

// startLiveCommandAs is startLiveCommand with the session cookie value.
func startLiveCommandAs(t *testing.T, httpSrv *httptest.Server, cookie, project string, fields map[string]string) *liveCommand {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, httpSrv.URL+"/api/projects/"+project+"/terminal/run", strings.NewReader(commandBody(t, fields)))
	noErr(t, err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Cookie", cookieName+"="+cookie)
	resp, err := httpSrv.Client().Do(req)
	noErr(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("run = %s", resp.Status)
	}
	live := &liveCommand{Reader: bufio.NewReader(resp.Body), drop: cancel}
	if live.start = readCommandEvent(t, live.Reader); live.start.Event != "start" {
		t.Fatalf("first event = %+v", live.start)
	}
	return live
}

// pid reads output until the command has printed label:<pid>.
func (c *liveCommand) pid(t *testing.T, label string) int {
	t.Helper()
	re := regexp.MustCompile(label + `:(\d+)\n`)
	for {
		if m := re.FindStringSubmatch(c.out); m != nil {
			pid, err := strconv.Atoi(m[1])
			noErr(t, err)
			return pid
		}
		ev := readCommandEvent(t, c.Reader)
		if ev.Event != "output" {
			t.Fatalf("waiting for %s after %q: %+v", label, c.out, ev)
		}
		c.out += ev.Data
	}
}

// done reads the rest of the stream and returns its done event.
func (c *liveCommand) done(t *testing.T) commandEvent {
	t.Helper()
	for {
		if ev := readCommandEvent(t, c.Reader); ev.Event == "done" {
			return ev
		}
	}
}

// cancelCommand ends the command runID, which must still run; failure says
// what is wrong when it does not.
func cancelCommand(t *testing.T, ts *testServer, project, runID, failure string) {
	t.Helper()
	if w := ts.do(http.MethodPost, "/api/projects/"+project+"/terminal/cancel", `{"run_id":"`+runID+`"}`, withCookie(ts)); w.Code != http.StatusNoContent {
		t.Fatalf("%s: %d %s", failure, w.Code, w.Body)
	}
}

// jobCommand prints its shell's PID and a child's, then waits on the child.
const jobCommand = `echo shell:$$; sh -c 'echo job:$$; exec sleep 30'`

func (c *liveCommand) pids(t *testing.T) (shell, job int) {
	t.Helper()
	return c.pid(t, "shell"), c.pid(t, "job")
}

// The terminal is off until Settings turns it on; the setting is checked,
// stored, streamed and kept across a restart.
func TestTerminalSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"terminal":null}`, `{"terminal":"true"}`, `{"terminal":1}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "terminal must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if m.Settings().Terminal {
		t.Fatal("the terminal is on by default")
	}
	on := `{"send_default":"steer","terminal":true,"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true` + sddFirstDefaults + `}`
	if got := patch(`{"terminal":true}`, http.StatusOK); got != on {
		t.Fatalf("PATCH terminal = %s", got)
	}
	if f := frameOf(t, sub, "settings"); string(f.data["settings"]) != on {
		t.Fatalf("settings frame = %s", f.data["settings"])
	}
	if cfg, err := st.Load(); err != nil || !cfg.WebSettings.Terminal {
		t.Fatalf("stored settings = %+v, %v", cfg.WebSettings, err)
	}
	noErr(t, m.Shutdown(context.Background()))
	if !startManager(t, st).Settings().Terminal {
		t.Fatal("the terminal setting did not survive a restart")
	}
}

// The Terminal's routes with the real core: they need the sign-in, run in the
// folder of the Project or the Thread, and are counted.
func TestTerminalRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	project := addProject(t, ts.m, dir)
	run, cancel := "/api/projects/"+project+"/terminal/run", "/api/projects/"+project+"/terminal/cancel"
	refused := func(target, body string, code int, msg string, opts ...reqOpt) {
		t.Helper()
		if w := ts.do(http.MethodPost, target, body, append(opts, auth)...); w.Code != code || !strings.Contains(w.Body.String(), msg) {
			t.Fatalf("POST %s %.80s = %d %s, want %d %q", target, body, w.Code, w.Body, code, msg)
		}
	}
	ts.want(t, http.StatusUnauthorized, http.MethodPost, run, `{"command":"true"}`)
	ts.want(t, http.StatusUnauthorized, http.MethodPost, cancel, `{"run_id":"r"}`)
	refused(run, `{"command":"true"}`, http.StatusNotFound, "turned off in Settings")
	setTerminal(t, ts.m, true)
	refused(run, `{"command":"true"}`, http.StatusForbidden, "cross-origin", withHeader("Sec-Fetch-Site", "cross-site"))
	refused(run, `{"command":"true"}`, http.StatusUnsupportedMediaType, "application/json", withHeader("Content-Type", "text/plain"))
	refused("/api/projects/missing/terminal/run", `{"command":"true"}`, http.StatusNotFound, errProjectNotFound.Message)
	refused(run, `{"command":"true","task_id":"missing"}`, http.StatusNotFound, msgSessionNotFound)
	elsewhere, _ := createSession(t, ts.m, ts.prov)
	refused(run, `{"command":"true","task_id":"`+elsewhere.ID+`"}`, http.StatusNotFound, msgSessionNotFound)
	refused(cancel, `{"run_id":"missing"}`, http.StatusNotFound, "command not found")

	thread, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "task"})
	noErr(t, err)
	for _, fields := range []map[string]string{{"command": "pwd; exit 3"}, {"command": "pwd; exit 3", "task_id": thread.ID}} {
		if res := runCommand(t, ts, project, fields); res.start.Cwd != dir || res.stdout != dir+"\n" || res.done.ExitCode != 3 {
			t.Fatalf("run = %+v", res)
		}
	}
	live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand})
	shell, job := live.pids(t)
	cancelCommand(t, ts, project, live.start.RunID, "the command does not run")
	if done := live.done(t); !done.Canceled || done.Error != "" {
		t.Fatalf("cancelled command = %+v", done)
	}
	waitGone(t, shell)
	waitGone(t, job)
	ts.m.counts.mu.Lock()
	opens := ts.m.counts.n["terminal_opens"]
	ts.m.counts.mu.Unlock()
	if opens != 3 {
		t.Fatalf("terminal_opens = %d", opens)
	}
}

// Turning the setting off and stopping the service end running commands,
// each saying why; Shutdown returns only once they have ended.
func TestCommandsEndWhenTurnedOffOrShutDown(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand})
	shell, job := live.pids(t)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"terminal":false}`, withCookie(ts))
	if done := live.done(t); !done.Canceled || done.Error != "the terminal is turned off in Settings" {
		t.Fatalf("done when turned off = %+v", done)
	}
	waitGone(t, shell)
	waitGone(t, job)

	setTerminal(t, ts.m, true)
	live = startLiveCommand(t, ts, project, map[string]string{"command": jobCommand})
	shell, job = live.pids(t)
	noErr(t, ts.m.Shutdown(context.Background()))
	if daemonruntime.ProcAlive(shell) {
		t.Fatal("the shell outlived Shutdown")
	}
	if done := live.done(t); !done.Canceled || done.Error != errShuttingDown.Message {
		t.Fatalf("done at shutdown = %+v", done)
	}
	waitGone(t, job)
	if w := ts.do(http.MethodPost, "/api/projects/"+project+"/terminal/run", `{"command":"true"}`, withCookie(ts)); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("run after shutdown = %d %s", w.Code, w.Body)
	}
}

// A stop of the service ends a running command first, with all of its process
// group: its stream ends with the reason, and the stop does not wait for the
// request.
func TestServiceStopEndsARunningCommand(t *testing.T) {
	for name, command := range map[string]string{"ends": jobCommand, "ignores SIGTERM": "trap '' TERM; " + jobCommand} {
		t.Run(name, func(t *testing.T) { stopWithCommand(t, command) })
	}
}

func stopWithCommand(t *testing.T, command string) {
	t.Helper()
	dir, done, _ := serveDaemon(t, DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}, Version: "test"})
	st, _ := ReadRunning(dir)
	token, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	var cookies []*http.Cookie
	send := func(method, path, body string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, st.URL()+path, strings.NewReader(body))
		noErr(t, err)
		req.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		noErr(t, err)
		t.Cleanup(func() { _ = resp.Body.Close() })
		if resp.StatusCode >= 300 {
			t.Fatalf("%s %s = %s", method, path, resp.Status)
		}
		return resp
	}
	cookies = send(http.MethodPost, "api/login", `{"token":"`+token+`"}`).Cookies()
	send(http.MethodPatch, "api/settings", `{"terminal":true}`)
	var project Project
	noErr(t, json.NewDecoder(send(http.MethodPost, "api/projects", `{"dir":"`+t.TempDir()+`"}`).Body).Decode(&project))
	live := &liveCommand{Reader: bufio.NewReader(send(http.MethodPost, "api/projects/"+project.ID+"/terminal/run", commandBody(t, map[string]string{"command": command})).Body)}
	live.start = readCommandEvent(t, live.Reader)
	shell, job := live.pids(t)

	at := time.Now()
	noErr(t, stopDaemon(t, dir, done))
	took := time.Since(at)
	t.Logf("the stop took %v", took.Round(10*time.Millisecond))
	if took >= shutdownTimeout { // the time a stop gives the requests that still run
		t.Errorf("the stop took %v", took)
	}
	if daemonruntime.ProcAlive(shell) {
		t.Error("the shell outlived the service")
	}
	waitGone(t, job)
	if ev := live.done(t); !ev.Canceled || ev.Error != errShuttingDown.Message {
		t.Errorf("done = %+v", ev)
	}
}
