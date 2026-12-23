package web

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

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
		if len(ev.Data) > commandChunk {
			t.Fatalf("an output event carries %d bytes", len(ev.Data))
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
	on := `{"send_default":"steer","terminal":true,"allow_all_launch":true,"spec_tools":true` + sddFirstDefaults + `}`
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

func TestCommandRunRefusals(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	project := addProject(t, ts.m, t.TempDir())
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
	refused(run, `{"command":`, http.StatusBadRequest, "invalid JSON body")
	refused(run, `{}`, http.StatusBadRequest, "command is required")
	refused(run, `{"command":" \n\t"}`, http.StatusBadRequest, "command is required")
	refused(run, commandBody(t, map[string]string{"command": strings.Repeat("x", maxCommandBytes+1)}), http.StatusBadRequest, "command is too long")
	refused(run, commandBody(t, map[string]string{"command": "true", "run_id": strings.Repeat("r", maxRunIDBytes+1)}), http.StatusBadRequest, "run_id is too long")
	refused("/api/projects/missing/terminal/run", `{"command":"true"}`, http.StatusNotFound, "project not found")
	refused(run, `{"command":"true","task_id":"missing"}`, http.StatusNotFound, msgSessionNotFound)
	elsewhere, _ := createSession(t, ts.m, ts.prov)
	refused(run, `{"command":"true","task_id":"`+elsewhere.ID+`"}`, http.StatusNotFound, msgSessionNotFound)
	for _, cwd := range []string{"relative", "/tmp/../tmp", "/tmp/"} {
		refused(run, commandBody(t, map[string]string{"command": "true", "cwd": cwd}), http.StatusConflict, "absolute, clean path")
	}
	file := filepath.Join(t.TempDir(), "file")
	noErr(t, os.WriteFile(file, nil, 0o600))
	for _, cwd := range []string{file, filepath.Join(t.TempDir(), "missing")} {
		refused(run, commandBody(t, map[string]string{"command": "true", "cwd": cwd}), http.StatusConflict, "no longer exists")
	}
	gone := t.TempDir()
	goneProject := addProject(t, ts.m, gone)
	noErr(t, os.Remove(gone))
	refused("/api/projects/"+goneProject+"/terminal/run", `{"command":"true"}`, http.StatusConflict, "no longer exists")

	refused(cancel, `{"run_id":"missing"}`, http.StatusNotFound, "command not found")
	first, err := ts.m.startCommandRun(context.Background(), project, "", "", "taken")
	noErr(t, err)
	defer ts.m.finishCommandRun(first)
	refused(run, `{"command":"true","run_id":"taken"}`, http.StatusConflict, "already running")
	refused("/api/projects/"+goneProject+"/terminal/cancel", `{"run_id":"taken"}`, http.StatusNotFound, "command not found")
	if first.ctx.Err() != nil {
		t.Fatal("another Project cancelled the command")
	}
	for range maxCommandRuns - 1 {
		r, err := ts.m.startCommandRun(context.Background(), project, "", "", "")
		noErr(t, err)
		defer ts.m.finishCommandRun(r)
	}
	refused(run, `{"command":"true"}`, http.StatusTooManyRequests, "too many commands running")
}

// A command's two pipes stream apart, and its exit status, or the signal
// that ended it, is its done event's.
func TestCommandRunStreamsOutputAndExit(t *testing.T) {
	t.Parallel()
	ts, project, dir := newCommandServer(t)
	res := runCommand(t, ts, project, map[string]string{"command": "printf out; printf err >&2; pwd; exit 3", "run_id": "mine"})
	if res.start.RunID != "mine" || res.start.Cwd != dir || res.stdout != "out"+dir+"\n" || res.stderr != "err" {
		t.Fatalf("run = %+v", res)
	}
	if d := res.done; d.RunID != "mine" || d.ExitCode != 3 || d.Cwd != dir || d.Canceled || d.Error != "" || d.DurationMS == nil || *d.DurationMS < 0 {
		t.Fatalf("done = %+v", d)
	}
	res = runCommand(t, ts, project, map[string]string{"command": "kill -KILL $$"})
	if _, err := uuid.Parse(res.start.RunID); err != nil || res.done.RunID != res.start.RunID {
		t.Fatalf("run without an ID = %+v", res)
	}
	if res.done.ExitCode != 137 || res.done.Canceled {
		t.Fatalf("killed command = %+v", res.done)
	}
	// More than one chunk, in runes of three bytes, none of them cut.
	const runes = 20000
	res = runCommand(t, ts, project, map[string]string{"command": "i=0; while [ $i -lt 20 ]; do printf '%1000s' | sed 's/ /€/g'; i=$((i+1)); done"})
	if res.stdout != strings.Repeat("€", runes) || res.events < 4 || res.done.ExitCode != 0 {
		t.Fatalf("long output = %d bytes in %d events, %+v", len(res.stdout), res.events, res.done)
	}
	// What a command leaves running in the background ends with it.
	res = runCommand(t, ts, project, map[string]string{"command": "sleep 30 & echo job:$!"})
	pid, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(res.stdout, "job:")))
	noErr(t, err)
	waitGone(t, pid)
	if res.done.ExitCode != 0 || *res.done.DurationMS > 5000 {
		t.Fatalf("command with a background job = %+v", res.done)
	}
	ts.m.counts.mu.Lock()
	opens := ts.m.counts.n["terminal_opens"]
	ts.m.counts.mu.Unlock()
	if opens != 4 {
		t.Fatalf("terminal_opens = %d", opens)
	}
}

func TestFullRunes(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]int{"": 0, "ab": 2, "a€": 4, "a\xe2\x82": 1, "a\xe2": 1, "\xf0\x9f\x98": 0, "a\x80\x80": 3, "ab\xff": 3} {
		if got := fullRunes([]byte(in)); got != want {
			t.Errorf("fullRunes(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestTerminalShellFallback(t *testing.T) {
	t.Setenv("SHELL", filepath.Join(t.TempDir(), "missing"))
	shell, err := terminalShell()
	noErr(t, err)
	if !filepath.IsAbs(shell) || (filepath.Base(shell) != "bash" && filepath.Base(shell) != "sh") {
		t.Fatalf("unexpected fallback shell %q", shell)
	}
}

func TestCommandRunFallsBackForIncompatibleShell(t *testing.T) {
	shell := filepath.Join(t.TempDir(), "csh")
	// Simulate a shell that runs the command but never executes the EXIT trap.
	noErr(t, os.WriteFile(shell, []byte("#!/bin/sh\ncd sub; exit 4\n"), 0o700))
	t.Setenv("SHELL", shell)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	sub := filepath.Join(dir, "sub")
	noErr(t, os.Mkdir(sub, 0o700))
	run := commandRun{ctx: t.Context(), dir: dir}
	w := httptest.NewRecorder()
	out := commandStream{w: w, rc: http.NewResponseController(w)}
	done := run.exec("cd sub; exit 4", &out, time.Minute)
	if done.Cwd != sub || done.ExitCode != 4 {
		t.Fatalf("cd with fallback shell = %+v", done)
	}
}

// The directory a command ends in is its done event's, and the next command
// runs there when the page names it.
func TestCommandRunKeepsTheDirectory(t *testing.T) {
	t.Parallel()
	ts, project, dir := newCommandServer(t)
	sub := filepath.Join(dir, "sub dir")
	noErr(t, os.Mkdir(sub, 0o700))
	res := runCommand(t, ts, project, map[string]string{"command": "cd 'sub dir'"})
	if res.done.Cwd != sub || res.done.ExitCode != 0 || res.stdout != "" {
		t.Fatalf("cd = %+v", res)
	}
	res = runCommand(t, ts, project, map[string]string{"command": "pwd; cd ..; exit 4", "cwd": sub})
	if res.start.Cwd != sub || res.stdout != sub+"\n" || res.done.Cwd != dir || res.done.ExitCode != 4 {
		t.Fatalf("run in the kept directory = %+v", res)
	}
	res = runCommand(t, ts, project, map[string]string{"command": "cd missing", "cwd": sub})
	if res.done.Cwd != sub || res.done.ExitCode == 0 || res.stderr == "" {
		t.Fatalf("failed cd = %+v", res)
	}
	// A shell replaced by its command reports no directory: the run's stays.
	res = runCommand(t, ts, project, map[string]string{"command": "cd ..; exec true", "cwd": sub})
	if res.done.Cwd != sub || res.done.ExitCode != 0 {
		t.Fatalf("exec = %+v", res)
	}
	// A directory outside the Project works once a command actually cd'd into it.
	outside, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	res = runCommand(t, ts, project, map[string]string{"command": "cd '" + outside + "'"})
	if res.done.Cwd != outside || res.done.ExitCode != 0 {
		t.Fatalf("cd outside = %+v", res)
	}
	res = runCommand(t, ts, project, map[string]string{"command": "pwd", "cwd": outside})
	if res.start.Cwd != outside || res.stdout != outside+"\n" || res.done.ExitCode != 0 {
		t.Fatalf("run outside = %+v", res)
	}
	// A Thread's command starts in the Thread's folder.
	thread, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "task"})
	noErr(t, err)
	res = runCommand(t, ts, project, map[string]string{"command": "pwd", "task_id": thread.ID})
	if res.start.Cwd != dir || res.stdout != dir+"\n" {
		t.Fatalf("run for a Thread = %+v", res)
	}
}

// Cancel ends the command's process group, with SIGKILL when SIGTERM is
// ignored; so does the client going away.
func TestCommandCancelKillsTheProcessGroup(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	cancel := func(runID string) {
		t.Helper()
		ts.want(t, http.StatusNoContent, http.MethodPost, "/api/projects/"+project+"/terminal/cancel", `{"run_id":"`+runID+`"}`, withCookie(ts))
	}
	t.Run("cancel", func(t *testing.T) {
		t.Parallel()
		live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand})
		shell, job := live.pids(t)
		cancel(live.start.RunID)
		if done := live.done(t); !done.Canceled || done.ExitCode == 0 || done.Error != "" {
			t.Fatalf("done = %+v", done)
		}
		waitGone(t, shell)
		waitGone(t, job)
	})
	t.Run("SIGTERM ignored", func(t *testing.T) {
		t.Parallel()
		live := startLiveCommand(t, ts, project, map[string]string{"command": "trap '' TERM; " + jobCommand})
		shell, job := live.pids(t)
		began := time.Now()
		cancel(live.start.RunID)
		if done := live.done(t); !done.Canceled || done.ExitCode != 137 || time.Since(began) < commandKillWait {
			t.Fatalf("done = %+v after %s", done, time.Since(began))
		}
		waitGone(t, shell)
		waitGone(t, job)
	})
	t.Run("client gone", func(t *testing.T) {
		t.Parallel()
		live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand, "run_id": "dropped"})
		shell, job := live.pids(t)
		live.drop()
		waitGone(t, shell)
		waitGone(t, job)
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			ts.m.mu.Lock()
			held := ts.m.cmdRuns["dropped"] != nil
			ts.m.mu.Unlock()
			if !held {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("the run outlived its client")
			}
		}
	})
}

// Turning the setting off and stopping the service end running commands,
// each saying why; Shutdown returns only once they have ended.
func TestCommandsEndWhenTurnedOffOrShutDown(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand})
	shell, job := live.pids(t)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"terminal":false}`, withCookie(ts))
	if done := live.done(t); !done.Canceled || done.Error != errTerminalOff.Message {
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
