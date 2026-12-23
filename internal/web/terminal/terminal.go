// Package terminal runs the owner's commands in a Project's folder, while
// Settings → Terminal is on.
package terminal

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// The web terminal (docs/reference/web-design-notes.md, "Web terminal (opt-in)"): while Settings →
// Terminal is on, a POST at a Project runs one command in a shell there and
// streams what it prints as server-sent events. There is no PTY and no input:
// each command is a shell of its own, and the page carries the directory a
// command ended in to the next one. A command lives exactly as long as its
// request.
const (
	maxCommandRuns = 8
	// maxCommandBytes caps one command; maxRunIDBytes its client-chosen ID.
	maxCommandBytes = 16 << 10
	maxRunIDBytes   = 64
	// commandChunk is the most output one event carries.
	commandChunk = 16 << 10
	// commandKillWait is how long a cancelled command has before its process
	// group is killed; commandDrainWait is how long the output an exited
	// shell left behind, and the directory it reports, have to arrive.
	commandKillWait  = 2 * time.Second
	commandDrainWait = time.Second
	// cwdTrap has the shell report the directory it ends in on descriptor 3,
	// so the command's own output stays as it printed it.
	cwdTrap = "trap 'pwd >&3 2>/dev/null' EXIT\n"
)

var errTerminalOff = feature.Errorf(http.StatusNotFound, "the terminal is turned off in Settings")

// Core is what the Terminal needs of the service.
type Core interface {
	// TerminalOn is the setting, as last saved.
	TerminalOn() bool
	// ProjectDir is the folder of a Project; any other is not found.
	ProjectDir(id string) (string, error)
	// Thread is a Thread uam has; any other is not found.
	Thread(id string) (feature.Thread, error)
	// HoldFolder keeps the worktree a folder is in until release runs. claim
	// checks the folder and names it, while no worktree is being removed; its
	// error holds nothing and is returned.
	HoldFolder(claim func() (dir string, err error)) (release func(), err error)
	// Count adds one to a number of the service's statistics.
	Count(name string)
}

// Feature runs commands.
type Feature struct {
	core Core
	// heartbeat is how often a run's stream says that it is alive.
	heartbeat time.Duration

	// mu guards what follows. It can be held across a call of core.
	mu sync.Mutex
	// stopped is set once the service stops: no command starts any more.
	stopped bool
	// runs are the running commands by run ID; running counts them until
	// they end, for Wait.
	runs    map[string]*commandRun
	running sync.WaitGroup
	// cwds are directories outside a Project that an earlier command ended in.
	cwds map[string]struct{}
}

// New builds the Terminal over core.
func New(core Core) *Feature {
	return &Feature{core: core, heartbeat: feature.Heartbeat, runs: map[string]*commandRun{}, cwds: map[string]struct{}{}}
}

// Routes registers the Terminal's HTTP routes.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/projects/{id}/terminal/run", f.handleRun)
	mux.HandleFunc("POST /api/projects/{id}/terminal/cancel", f.handleCancel)
}

// SettingsChanged ends the running commands once the Terminal is off. The
// service calls it after each save of the settings, in the order of the saves.
func (f *Feature) SettingsChanged(on bool) {
	if !on {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.cancelLocked(errTerminalOff)
	}
}

// Stop ends the running commands for the stop of the service, and starts none
// any more. It does not wait for their end (Wait).
func (f *Feature) Stop() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped = true
	f.cancelLocked(feature.ErrShuttingDown)
}

// Wait waits, after Stop, until the commands have ended or ctx does.
func (f *Feature) Wait(ctx context.Context) {
	ended := make(chan struct{})
	go func() { f.running.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-ctx.Done():
	}
}

// cancelLocked ends every running command for reason.
func (f *Feature) cancelLocked(reason error) {
	for _, r := range f.runs {
		r.cancel(reason)
	}
}

// commandRun is one running command. ctx ends, with the reason as its cause,
// when the request goes away, its sign-in ends, the command is cancelled, the
// service stops or the setting is turned off.
type commandRun struct {
	id, projectID, dir string
	ctx                context.Context
	cancel             context.CancelCauseFunc
	// release lets the worktree the command runs in be removed again.
	release func()
}

// start reserves one of maxCommandRuns for a Project, in cwd when one is
// given, else in the folder of its Thread taskID when one is named (a
// worktree), else in the Project's; finish must follow. The run ends with ctx.
func (f *Feature) start(ctx context.Context, projectID, taskID, cwd, runID string) (*commandRun, error) {
	if !f.core.TerminalOn() {
		return nil, errTerminalOff
	}
	dir, err := f.core.ProjectDir(projectID)
	if err != nil {
		return nil, err
	}
	if taskID != "" {
		t, err := f.core.Thread(taskID)
		if err != nil {
			return nil, err
		}
		if t.ProjectID != projectID {
			return nil, feature.Errorf(http.StatusNotFound, "session not found")
		}
		dir = t.Workdir
	}
	if cwd != "" && (!filepath.IsAbs(cwd) || filepath.Clean(cwd) != cwd) {
		return nil, feature.Errorf(http.StatusConflict, "cwd must be an absolute, clean path")
	}
	if runID == "" {
		runID = uuid.NewString()
	}
	r := &commandRun{id: runID, projectID: projectID}
	// The check of the folder and the reservation are one step for a removal
	// of its worktree.
	if r.release, err = f.core.HoldFolder(func() (string, error) {
		resolved, ok := f.resolveDir(dir, cwd)
		if !ok {
			missing := dir
			if cwd != "" {
				missing = cwd
			}
			return "", feature.Errorf(http.StatusConflict, "the directory %s no longer exists", missing)
		}
		r.dir = resolved
		return resolved, f.reserve(ctx, r)
	}); err != nil {
		return nil, err
	}
	f.core.Count("terminal_opens")
	return r, nil
}

// reserve lists r among the running commands.
func (f *Feature) reserve(ctx context.Context, r *commandRun) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case f.stopped:
		return feature.ErrShuttingDown
	case !f.core.TerminalOn(): // SettingsChanged ends what is listed before the save.
		return errTerminalOff
	case len(f.runs) >= maxCommandRuns:
		return feature.Errorf(http.StatusTooManyRequests, "too many commands running")
	case f.runs[r.id] != nil:
		return feature.Errorf(http.StatusConflict, "a command with this run_id is already running")
	}
	r.ctx, r.cancel = context.WithCancelCause(ctx)
	f.runs[r.id] = r
	f.running.Add(1)
	return nil
}

func (f *Feature) finish(r *commandRun) {
	r.cancel(nil)
	f.mu.Lock()
	delete(f.runs, r.id)
	f.mu.Unlock()
	r.release()
	f.running.Done()
}

// cancel ends the running command runID of a Project.
func (f *Feature) cancel(projectID, runID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	r := f.runs[runID]
	if r == nil || r.projectID != projectID {
		return feature.Errorf(http.StatusNotFound, "command not found")
	}
	r.cancel(context.Canceled)
	return nil
}

const maxCommandCwds = 64

// recordCwd remembers a directory a shell actually ended in (from fd 3) so a
// later command can continue there even when outside the Project folder.
func (f *Feature) recordCwd(dir string) {
	if dir == "" {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.cwds) >= maxCommandCwds {
		clear(f.cwds)
	}
	f.cwds[dir] = struct{}{}
}

// resolveDir verifies the directory a command runs in without passing
// untrusted HTTP paths directly to os.Stat: empty cwd checks baseDir; a cwd
// inside baseDir is verified through os.OpenRoot(baseDir); a cwd outside
// baseDir must match a directory recorded from an earlier command's fd 3.
func (f *Feature) resolveDir(baseDir, cwd string) (string, bool) {
	if cwd == "" {
		return baseDir, feature.IsDir(baseDir)
	}
	if rel, err := filepath.Rel(baseDir, cwd); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		root, err := os.OpenRoot(baseDir)
		if err != nil {
			return "", false
		}
		defer func() { _ = root.Close() }()
		info, err := root.Stat(rel)
		if err != nil || !info.IsDir() {
			return "", false
		}
		return filepath.Join(baseDir, rel), true
	}
	f.mu.Lock()
	var known string
	for d := range f.cwds {
		if d == cwd {
			known = d
			break
		}
	}
	f.mu.Unlock()
	if known == "" {
		return "", false
	}
	return known, feature.IsDir(known)
}

// handleRun runs one command and streams it: a start event, output
// events as the command prints, and a done event with how it ended.
func (f *Feature) handleRun(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Command string `json:"command"`
		Cwd     string `json:"cwd"`
		TaskID  string `json:"task_id"`
		RunID   string `json:"run_id"`
	}
	if !feature.DecodeBody(w, r, &body) {
		return
	}
	switch {
	case strings.TrimSpace(body.Command) == "":
		feature.WriteError(w, http.StatusBadRequest, "command is required")
		return
	case len(body.Command) > maxCommandBytes:
		feature.WriteError(w, http.StatusBadRequest, "command is too long")
		return
	case len(body.RunID) > maxRunIDBytes:
		feature.WriteError(w, http.StatusBadRequest, "run_id is too long")
		return
	}
	run, err := f.start(r.Context(), r.PathValue("id"), body.TaskID, body.Cwd, body.RunID)
	if err != nil {
		feature.WriteFailure(w, err)
		return
	}
	defer f.finish(run)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	out := &commandStream{w: w, rc: http.NewResponseController(w), gone: func() { run.cancel(context.Canceled) }}
	out.send("start", map[string]string{"run_id": run.id, "cwd": run.dir})
	done := run.exec(body.Command, out, f.heartbeat)
	if done.Cwd != "" && done.Cwd != run.dir {
		f.recordCwd(done.Cwd)
	}
	out.send("done", done)
}

func (f *Feature) handleCancel(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RunID string `json:"run_id"`
	}
	if !feature.DecodeBody(w, r, &body) {
		return
	}
	if err := f.cancel(r.PathValue("id"), body.RunID); err != nil {
		feature.WriteFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// commandStream writes a run's events; both of the command's pipes and the
// heartbeat send through it. gone is called once the client cannot be
// written to. A slow client blocks the write and the command then blocks on
// its pipe, so memory stays bounded.
type commandStream struct {
	mu     sync.Mutex
	w      http.ResponseWriter
	rc     *http.ResponseController
	failed bool
	gone   func()
}

func (c *commandStream) send(event string, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	c.write([]byte("event: " + event + "\ndata: " + string(data) + "\n\n"))
}

func (c *commandStream) write(frame []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.failed {
		return
	}
	_ = c.rc.SetWriteDeadline(time.Now().Add(feature.StreamWriteWait))
	if _, err := c.w.Write(frame); err != nil || c.rc.Flush() != nil { // #nosec G705 -- text/event-stream contains JSON-escaped data and fixed event names, never HTML.
		c.failed = true
		c.gone()
	}
}

// commandDone is the done event: how a command ended and the directory the
// next one starts in.
type commandDone struct {
	RunID      string `json:"run_id"`
	ExitCode   int    `json:"exit_code"`
	DurationMS int64  `json:"duration_ms"`
	Cwd        string `json:"cwd"`
	Canceled   bool   `json:"canceled"`
	Error      string `json:"error"`
}

// exec runs command in a shell in the run's directory, in its own process
// group with no input, and sends what it prints to out until the shell exits
// or the run is cancelled. Either way out the process group is ended and the
// shell reaped: a command takes what it started with it.
func (r *commandRun) exec(command string, out *commandStream, heartbeat time.Duration) commandDone {
	done := commandDone{RunID: r.id, ExitCode: -1, Cwd: r.dir}
	fail := func(msg string, err error) commandDone {
		log.Warn("web command not run", "project", r.projectID, "reason", msg, "error", err)
		done.Error = msg
		return done
	}
	shell, err := feature.Shell()
	// Only the terminal prepends cwdTrap. Checks and charts can use other shells.
	if err == nil && !slices.Contains(feature.ShellNames, filepath.Base(shell)) {
		shell, err = feature.FallbackShell()
	}
	if err != nil {
		return fail("no shell found", err)
	}
	var rd, wr [3]*os.File // the pipes of stdout, stderr and the directory report
	defer func() {
		for _, f := range append(rd[:], wr[:]...) {
			if f != nil {
				_ = f.Close()
			}
		}
	}()
	for i := range rd {
		if rd[i], wr[i], err = os.Pipe(); err != nil {
			return fail("could not open a pipe", err)
		}
	}
	cmd := exec.Command(shell, "-c", cwdTrap+command) // #nosec G204 G702 -- the signed-in owner's command, which Settings → Terminal allows, in the service user's own absolute $SHELL, or bash or sh from fixed system directories.
	cmd.Dir = r.dir
	cmd.Env = feature.Environ()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = wr[0], wr[1], []*os.File{wr[2]}
	// canceled says why the run ended before its shell did.
	canceled := func() {
		done.Canceled = true
		if cause := context.Cause(r.ctx); !errors.Is(cause, context.Canceled) {
			done.Error = cause.Error()
		}
	}
	if r.ctx.Err() != nil {
		canceled()
		return done
	}
	started := time.Now()
	if err := cmd.Start(); err != nil {
		return fail("the shell did not start", err)
	}
	// Only the command holds the write ends now, so its exit ends the reads.
	for i, f := range wr {
		_ = f.Close()
		wr[i] = nil
	}
	pid := cmd.Process.Pid
	log.Info("web command started", "project", r.projectID, "pid", pid)
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()
	var output sync.WaitGroup
	for i, stream := range []string{"stdout", "stderr"} {
		output.Go(func() {
			defer log.Recover("command output")
			sendOutput(out, stream, rd[i])
		})
	}
	ticker := time.NewTicker(heartbeat)
	defer ticker.Stop()
	for waiting := true; waiting; {
		select {
		case <-exited:
			waiting = false
		case <-r.ctx.Done():
			waiting = false
			canceled()
			endGroup(pid, exited)
		case <-ticker.C:
			out.write(feature.KeepAliveFrame)
		}
	}
	done.DurationMS = time.Since(started).Milliseconds()
	// What the shell left running goes with it, as charts.go does: it holds
	// the pipes open. A process that left the group holds them too, so the
	// reads are given up on after commandDrainWait.
	_ = syscall.Kill(-pid, syscall.SIGKILL)
	drained := make(chan struct{})
	go func() {
		output.Wait()
		close(drained)
	}()
	select {
	case <-drained:
	case <-time.After(commandDrainWait):
		_ = rd[0].Close()
		_ = rd[1].Close()
		<-drained
	}
	done.ExitCode = feature.ExitCode(cmd.ProcessState)
	// The trap has written by now, if it ran at all: one read, not to EOF.
	_ = rd[2].SetReadDeadline(time.Now().Add(commandDrainWait))
	buf := make([]byte, 4096)
	n, _ := rd[2].Read(buf)
	if dir := strings.TrimSuffix(string(buf[:n]), "\n"); filepath.IsAbs(dir) && feature.IsDir(dir) {
		done.Cwd = dir
	}
	log.Info("web command ended", "project", r.projectID, "pid", pid, "code", done.ExitCode, "canceled", done.Canceled, "duration", (time.Duration(done.DurationMS) * time.Millisecond).String())
	return done
}

// sendOutput sends what the command writes to one pipe as output events
// until the pipe ends. A rune cut by a read waits for its other bytes.
func sendOutput(out *commandStream, stream string, pipe io.Reader) {
	buf := make([]byte, commandChunk)
	held := 0
	for {
		n, err := pipe.Read(buf[held:])
		n += held
		cut := n
		if err == nil {
			cut = fullRunes(buf[:n])
		}
		if cut > 0 {
			out.send("output", map[string]string{"stream": stream, "data": string(buf[:cut])})
		}
		held = copy(buf, buf[cut:n])
		if err != nil {
			return
		}
	}
}

// fullRunes is the length of b without a rune its end cuts short.
func fullRunes(b []byte) int {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				return i
			}
			break
		}
	}
	return len(b)
}

// endGroup sends SIGTERM to the shell's process group, and SIGKILL when the
// shell has not exited within commandKillWait, then waits until the shell is
// reaped.
func endGroup(pid int, exited <-chan struct{}) {
	signal := func(sig syscall.Signal) {
		select {
		case <-exited:
		default:
			_ = syscall.Kill(-pid, sig)
		}
	}
	signal(syscall.SIGTERM)
	select {
	case <-exited:
		return
	case <-time.After(commandKillWait):
	}
	signal(syscall.SIGKILL)
	<-exited
}
