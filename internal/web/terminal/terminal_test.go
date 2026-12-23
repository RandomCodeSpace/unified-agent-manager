package terminal

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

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

// fakeCore is a service with Projects and Threads. HoldFolder counts what is
// held, and hold, when set, runs before the claim.
type fakeCore struct {
	mu       sync.Mutex
	on       bool
	projects map[string]string
	threads  map[string]feature.Thread
	held     map[string]int
	counts   map[string]int
	hold     func()
}

func (c *fakeCore) TerminalOn() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.on
}

func (c *fakeCore) ProjectDir(id string) (string, error) {
	if dir, ok := c.projects[id]; ok {
		return dir, nil
	}
	return "", feature.Errorf(http.StatusNotFound, "project not found")
}

func (c *fakeCore) Thread(id string) (feature.Thread, error) {
	if t, ok := c.threads[id]; ok {
		return t, nil
	}
	return feature.Thread{}, feature.Errorf(http.StatusNotFound, "session not found")
}

func (c *fakeCore) HoldFolder(claim func() (string, error)) (func(), error) {
	if c.hold != nil {
		c.hold()
	}
	dir, err := claim()
	if err != nil {
		return nil, err
	}
	c.add(c.held, dir, 1)
	return func() { c.add(c.held, dir, -1) }, nil
}

func (c *fakeCore) Count(name string) { c.add(c.counts, name, 1) }

func (c *fakeCore) add(to map[string]int, key string, n int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	to[key] += n
}

func (c *fakeCore) of(from map[string]int, key string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return from[key]
}

// set saves the setting and tells f, as the service does.
func (c *fakeCore) set(f *Feature, on bool) {
	c.mu.Lock()
	c.on = on
	c.mu.Unlock()
	f.SettingsChanged(on)
}

// newTerminal is a Terminal that is on, over a service with the Project
// "project" in dir and its Thread "thread" in a folder of its own.
func newTerminal(t *testing.T) (f *Feature, c *fakeCore, dir string) {
	t.Helper()
	dir, thread := realTempDir(t), realTempDir(t)
	c = &fakeCore{
		on: true, projects: map[string]string{"project": dir, "other": realTempDir(t)}, held: map[string]int{}, counts: map[string]int{},
		threads: map[string]feature.Thread{"thread": {ID: "thread", ProjectID: "project", Workdir: thread}},
	}
	return New(c), c, dir
}

func realTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	return dir
}

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func post(f *Feature, project, action, body string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	f.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/projects/"+project+"/terminal/"+action, strings.NewReader(body)))
	return w
}

// runCommand runs a command at the Project to its end.
func runCommand(t *testing.T, f *Feature, fields map[string]string) commandResult {
	t.Helper()
	w := post(f, "project", "run", commandBody(t, fields))
	if h := w.Header(); w.Code != http.StatusOK || h.Get("Content-Type") != "text/event-stream" || h.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("run = %d %v %s", w.Code, h, w.Body)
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

func startLiveCommand(t *testing.T, f *Feature, fields map[string]string) *liveCommand {
	t.Helper()
	mux := http.NewServeMux()
	f.Routes(mux)
	httpSrv := httptest.NewServer(mux)
	t.Cleanup(httpSrv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, httpSrv.URL+"/api/projects/project/terminal/run", strings.NewReader(commandBody(t, fields)))
	noErr(t, err)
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

// Each refusal has its status and its text, in this order, and leaves nothing
// behind: no run, no hold and no count.
func TestCommandRunRefusals(t *testing.T) {
	t.Parallel()
	f, c, dir := newTerminal(t)
	refused := func(project, action, body string, code int, msg string) {
		t.Helper()
		if w := post(f, project, action, body); w.Code != code || !strings.Contains(w.Body.String(), `"error":"`+msg) {
			t.Fatalf("%s at %s with %.80s = %d %s, want %d %q", action, project, body, w.Code, w.Body, code, msg)
		}
	}
	c.set(f, false)
	refused("project", "run", `{"command":"true"}`, http.StatusNotFound, "the terminal is turned off in Settings")
	refused("missing", "run", `{"command":"true"}`, http.StatusNotFound, "the terminal is turned off in Settings")
	c.set(f, true)
	refused("project", "run", `{"command":`, http.StatusBadRequest, "invalid JSON body")
	refused("project", "run", `{}`, http.StatusBadRequest, "command is required")
	refused("project", "run", `{"command":" \n\t"}`, http.StatusBadRequest, "command is required")
	refused("project", "run", commandBody(t, map[string]string{"command": strings.Repeat("x", maxCommandBytes+1)}), http.StatusBadRequest, "command is too long")
	refused("project", "run", commandBody(t, map[string]string{"command": "true", "run_id": strings.Repeat("r", maxRunIDBytes+1)}), http.StatusBadRequest, "run_id is too long")
	refused("missing", "run", `{"command":"true"}`, http.StatusNotFound, "project not found")
	refused("project", "run", `{"command":"true","task_id":"missing"}`, http.StatusNotFound, "session not found")
	refused("other", "run", `{"command":"true","task_id":"thread"}`, http.StatusNotFound, "session not found")
	for _, cwd := range []string{"relative", "/tmp/../tmp", "/tmp/"} {
		refused("project", "run", commandBody(t, map[string]string{"command": "true", "cwd": cwd}), http.StatusConflict, "cwd must be an absolute, clean path")
	}
	file := filepath.Join(dir, "file")
	noErr(t, os.WriteFile(file, nil, 0o600))
	link := filepath.Join(dir, "link")
	noErr(t, os.Symlink(t.TempDir(), link))
	for _, cwd := range []string{file, link, filepath.Join(dir, "missing"), t.TempDir()} {
		refused("project", "run", commandBody(t, map[string]string{"command": "true", "cwd": cwd}), http.StatusConflict, "the directory "+cwd+" no longer exists")
	}
	c.projects["gone"] = filepath.Join(dir, "gone")
	refused("gone", "run", `{"command":"true"}`, http.StatusConflict, "the directory "+c.projects["gone"]+" no longer exists")

	refused("project", "cancel", `{"run_id":`, http.StatusBadRequest, "invalid JSON body")
	refused("project", "cancel", `{"run_id":"missing"}`, http.StatusNotFound, "command not found")
	first, err := f.start(context.Background(), "project", "", "", "taken")
	noErr(t, err)
	defer f.finish(first)
	refused("project", "run", `{"command":"true","run_id":"taken"}`, http.StatusConflict, "a command with this run_id is already running")
	refused("other", "cancel", `{"run_id":"taken"}`, http.StatusNotFound, "command not found")
	if first.ctx.Err() != nil {
		t.Fatal("another Project cancelled the command")
	}
	for range maxCommandRuns - 1 {
		r, err := f.start(context.Background(), "project", "", "", "")
		noErr(t, err)
		defer f.finish(r)
	}
	refused("project", "run", `{"command":"true"}`, http.StatusTooManyRequests, "too many commands running")
	if held, opens := c.of(c.held, dir), c.of(c.counts, "terminal_opens"); held != maxCommandRuns || opens != maxCommandRuns {
		t.Fatalf("held %d, counted %d; want %d", held, opens, maxCommandRuns)
	}
}

// The folder a command runs in is held from its check to its end.
func TestCommandHoldsItsFolder(t *testing.T) {
	t.Parallel()
	f, c, _ := newTerminal(t)
	dir := c.threads["thread"].Workdir
	live := startLiveCommand(t, f, map[string]string{"command": jobCommand, "task_id": "thread"})
	shell, _ := live.pids(t)
	if live.start.Cwd != dir || c.of(c.held, dir) != 1 {
		t.Fatalf("a command in %s, held %d", live.start.Cwd, c.of(c.held, dir))
	}
	noErr(t, f.cancel("project", live.start.RunID))
	live.done(t)
	waitGone(t, shell)
	for deadline := time.Now().Add(10 * time.Second); c.of(c.held, dir) != 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the folder is held after the command")
		}
	}
	// A folder that went away while the command waited for its claim.
	c.hold = func() { noErr(t, os.Remove(dir)) }
	if w := post(f, "project", "run", `{"command":"true","task_id":"thread"}`); w.Code != http.StatusConflict || c.of(c.held, dir) != 0 {
		t.Fatalf("a command in a removed folder = %d %s, held %d", w.Code, w.Body, c.of(c.held, dir))
	}
}

// A command that waits for its claim while the setting goes off, or the
// service stops, does not start.
func TestCommandDoesNotStartAfterTheEnd(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		end  func(*Feature, *fakeCore)
		want *feature.Error
	}{
		"off":     {func(f *Feature, c *fakeCore) { c.set(f, false) }, errTerminalOff},
		"stopped": {func(f *Feature, _ *fakeCore) { f.Stop(context.Background()) }, feature.ErrShuttingDown},
	} {
		f, c, dir := newTerminal(t)
		c.hold = func() { tc.end(f, c) }
		if w := post(f, "project", "run", `{"command":"touch started"}`); w.Code != tc.want.Status || !strings.Contains(w.Body.String(), tc.want.Message) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
		if _, err := os.Stat(filepath.Join(dir, "started")); err == nil || len(f.runs) != 0 {
			t.Errorf("%s: the command ran", name)
		}
	}
}

// A command's two pipes stream apart, and its exit status, or the signal
// that ended it, is its done event's.
func TestCommandRunStreamsOutputAndExit(t *testing.T) {
	t.Parallel()
	f, c, dir := newTerminal(t)
	res := runCommand(t, f, map[string]string{"command": "printf out; printf err >&2; pwd; exit 3", "run_id": "mine"})
	if res.start.RunID != "mine" || res.start.Cwd != dir || res.stdout != "out"+dir+"\n" || res.stderr != "err" {
		t.Fatalf("run = %+v", res)
	}
	if d := res.done; d.RunID != "mine" || d.ExitCode != 3 || d.Cwd != dir || d.Canceled || d.Error != "" || d.DurationMS == nil || *d.DurationMS < 0 {
		t.Fatalf("done = %+v", d)
	}
	res = runCommand(t, f, map[string]string{"command": "kill -KILL $$"})
	if _, err := uuid.Parse(res.start.RunID); err != nil || res.done.RunID != res.start.RunID {
		t.Fatalf("run without an ID = %+v", res)
	}
	if res.done.ExitCode != 137 || res.done.Canceled {
		t.Fatalf("killed command = %+v", res.done)
	}
	// More than one chunk, in runes of three bytes, none of them cut.
	const runes = 20000
	res = runCommand(t, f, map[string]string{"command": "i=0; while [ $i -lt 20 ]; do printf '%1000s' | sed 's/ /€/g'; i=$((i+1)); done"})
	if res.stdout != strings.Repeat("€", runes) || res.events < 4 || res.done.ExitCode != 0 {
		t.Fatalf("long output = %d bytes in %d events, %+v", len(res.stdout), res.events, res.done)
	}
	// What a command leaves running in the background ends with it.
	res = runCommand(t, f, map[string]string{"command": "sleep 30 & echo job:$!"})
	pid, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(res.stdout, "job:")))
	noErr(t, err)
	waitGone(t, pid)
	if res.done.ExitCode != 0 || *res.done.DurationMS > 5000 {
		t.Fatalf("command with a background job = %+v", res.done)
	}
	opens := c.of(c.counts, "terminal_opens")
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

// A shell that is missing, or that does not run the script as sh does, gives
// way to bash or sh.
func TestCommandRunFallsBackForAnotherShell(t *testing.T) {
	csh := filepath.Join(t.TempDir(), "csh")
	// Simulate a shell that runs the command but never executes the EXIT trap.
	noErr(t, os.WriteFile(csh, []byte("#!/bin/sh\ncd sub; exit 4\n"), 0o700))
	for _, shell := range []string{csh, filepath.Join(t.TempDir(), "missing")} {
		t.Setenv("SHELL", shell)
		f, _, dir := newTerminal(t)
		sub := filepath.Join(dir, "sub")
		noErr(t, os.Mkdir(sub, 0o700))
		if res := runCommand(t, f, map[string]string{"command": "cd sub; exit 4"}); res.done.Cwd != sub || res.done.ExitCode != 4 {
			t.Errorf("cd with SHELL %s = %+v", filepath.Base(shell), res.done)
		}
	}
}

// A command gets the service's environment without uam's own variables. Only
// names are looked at, never a value.
func TestCommandEnvironment(t *testing.T) {
	t.Setenv("UAM_TEST_OWN", "x")
	t.Setenv("KEPT_TEST_NAME", "x")
	t.Setenv("NO_COLOR", "")
	f, _, _ := newTerminal(t)
	res := runCommand(t, f, map[string]string{"command": `echo "own=${UAM_TEST_OWN+set} kept=${KEPT_TEST_NAME+set} color=${NO_COLOR:+set}"`})
	if res.stdout != "own= kept=set color=\n" {
		t.Fatalf("variables = %q", res.stdout)
	}
}

// The directory a command ends in is its done event's, and the next command
// runs there when the page names it.
func TestCommandRunKeepsTheDirectory(t *testing.T) {
	t.Parallel()
	f, c, dir := newTerminal(t)
	sub := filepath.Join(dir, "sub dir")
	noErr(t, os.Mkdir(sub, 0o700))
	res := runCommand(t, f, map[string]string{"command": "cd 'sub dir'"})
	if res.done.Cwd != sub || res.done.ExitCode != 0 || res.stdout != "" {
		t.Fatalf("cd = %+v", res)
	}
	res = runCommand(t, f, map[string]string{"command": "pwd; cd ..; exit 4", "cwd": sub})
	if res.start.Cwd != sub || res.stdout != sub+"\n" || res.done.Cwd != dir || res.done.ExitCode != 4 {
		t.Fatalf("run in the kept directory = %+v", res)
	}
	res = runCommand(t, f, map[string]string{"command": "cd missing", "cwd": sub})
	if res.done.Cwd != sub || res.done.ExitCode == 0 || res.stderr == "" {
		t.Fatalf("failed cd = %+v", res)
	}
	// A shell replaced by its command reports no directory: the run's stays.
	res = runCommand(t, f, map[string]string{"command": "cd ..; exec true", "cwd": sub})
	if res.done.Cwd != sub || res.done.ExitCode != 0 {
		t.Fatalf("exec = %+v", res)
	}
	// A directory outside the Project works once a command actually cd'd into it.
	outside, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	res = runCommand(t, f, map[string]string{"command": "cd '" + outside + "'"})
	if res.done.Cwd != outside || res.done.ExitCode != 0 {
		t.Fatalf("cd outside = %+v", res)
	}
	res = runCommand(t, f, map[string]string{"command": "pwd", "cwd": outside})
	if res.start.Cwd != outside || res.stdout != outside+"\n" || res.done.ExitCode != 0 {
		t.Fatalf("run outside = %+v", res)
	}
	// A Thread's command starts in the Thread's folder.
	res = runCommand(t, f, map[string]string{"command": "pwd", "task_id": "thread"})
	if folder := c.threads["thread"].Workdir; res.start.Cwd != folder || res.stdout != folder+"\n" {
		t.Fatalf("run for a Thread = %+v", res)
	}
}

// Cancel ends the command's process group, with SIGKILL when SIGTERM is
// ignored; so does the client going away.
func TestCommandCancelKillsTheProcessGroup(t *testing.T) {
	t.Parallel()
	f, _, _ := newTerminal(t)
	cancel := func(runID string) {
		t.Helper()
		if w := post(f, "project", "cancel", `{"run_id":"`+runID+`"}`); w.Code != http.StatusNoContent {
			t.Fatalf("cancel = %d %s", w.Code, w.Body)
		}
	}
	t.Run("cancel", func(t *testing.T) {
		t.Parallel()
		live := startLiveCommand(t, f, map[string]string{"command": jobCommand})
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
		live := startLiveCommand(t, f, map[string]string{"command": "trap '' TERM; " + jobCommand})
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
		live := startLiveCommand(t, f, map[string]string{"command": jobCommand, "run_id": "dropped"})
		shell, job := live.pids(t)
		live.drop()
		waitGone(t, shell)
		waitGone(t, job)
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			f.mu.Lock()
			held := f.runs["dropped"] != nil
			f.mu.Unlock()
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
// each saying why; Stop returns only once they have ended, or with its
// context.
func TestCommandsEndWhenTurnedOffOrStopped(t *testing.T) {
	t.Parallel()
	f, c, _ := newTerminal(t)
	live := startLiveCommand(t, f, map[string]string{"command": jobCommand})
	shell, job := live.pids(t)
	f.SettingsChanged(true) // another setting was saved
	if !daemonruntime.ProcAlive(shell) {
		t.Fatal("a change of another setting ended the command")
	}
	c.set(f, false)
	if done := live.done(t); !done.Canceled || done.Error != "the terminal is turned off in Settings" {
		t.Fatalf("done when turned off = %+v", done)
	}
	waitGone(t, shell)
	waitGone(t, job)

	c.set(f, true)
	live = startLiveCommand(t, f, map[string]string{"command": "trap '' TERM; " + jobCommand})
	shell, job = live.pids(t)
	expired, cancel := context.WithCancel(context.Background())
	cancel()
	f.Stop(expired)
	if !daemonruntime.ProcAlive(shell) {
		t.Fatal("Stop waited longer than its context")
	}
	f.Stop(context.Background())
	if daemonruntime.ProcAlive(shell) {
		t.Fatal("the shell outlived Stop")
	}
	if done := live.done(t); !done.Canceled || done.Error != "the uam web service is shutting down" {
		t.Fatalf("done at the stop = %+v", done)
	}
	waitGone(t, job)
	if w := post(f, "project", "run", `{"command":"true"}`); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("run after the stop = %d %s", w.Code, w.Body)
	}
}

// A silent command keeps its stream alive.
func TestCommandHeartbeat(t *testing.T) {
	t.Parallel()
	f, _, _ := newTerminal(t)
	f.heartbeat = 5 * time.Millisecond
	w := post(f, "project", "run", `{"command":"sleep 0.2"}`)
	if n := strings.Count(w.Body.String(), "event: keep-alive\ndata: {}\n\n"); n < 2 {
		t.Fatalf("%d heartbeats in %q", n, w.Body)
	}
}
