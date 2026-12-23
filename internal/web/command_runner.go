package web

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

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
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

var errTerminalOff = newError(http.StatusNotFound, "the terminal is turned off in Settings")

// commandRun is one running command. ctx ends, with the reason as its cause,
// when the request goes away, its sign-in ends, the command is cancelled, the
// service stops or the setting is turned off.
type commandRun struct {
	id, projectID, dir string
	ctx                context.Context
	cancel             context.CancelCauseFunc
}

// startCommandRun reserves one of maxCommandRuns for a Project, in cwd when
// one is given, else in the folder of its Thread taskID when one is named (a
// worktree), else in the Project's; finishCommandRun must follow. The run
// ends with ctx.
func (m *Manager) startCommandRun(ctx context.Context, projectID, taskID, cwd, runID string) (*commandRun, error) {
	m.mu.Lock()
	on, p := m.settings.Terminal, m.projects[projectID]
	var dir string
	if p != nil {
		dir = p.Dir
	}
	s := m.sessions[taskID]
	if s != nil && s.projectID == projectID {
		dir = s.workdir
	}
	m.mu.Unlock()
	switch {
	case !on:
		return nil, errTerminalOff
	case p == nil:
		return nil, errProjectNotFound
	case taskID != "" && (s == nil || s.projectID != projectID):
		return nil, newError(http.StatusNotFound, msgSessionNotFound)
	case cwd != "" && (!filepath.IsAbs(cwd) || filepath.Clean(cwd) != cwd):
		return nil, newError(http.StatusConflict, "cwd must be an absolute, clean path")
	}
	// Order the directory check and reservation together with worktree removal.
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	resolvedDir, ok := m.resolveCommandDir(dir, cwd)
	if !ok {
		missing := dir
		if cwd != "" {
			missing = cwd
		}
		return nil, newError(http.StatusConflict, "the directory %s no longer exists", missing)
	}
	dir = resolvedDir
	if runID == "" {
		runID = uuid.NewString()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case m.closed:
		return nil, errShuttingDown
	case !m.settings.Terminal:
		return nil, errTerminalOff
	case len(m.cmdRuns) >= maxCommandRuns:
		return nil, newError(http.StatusTooManyRequests, "too many commands running")
	case m.cmdRuns[runID] != nil:
		return nil, newError(http.StatusConflict, "a command with this run_id is already running")
	}
	r := &commandRun{id: runID, projectID: projectID, dir: dir}
	r.ctx, r.cancel = context.WithCancelCause(ctx)
	if m.cmdRuns == nil {
		m.cmdRuns = make(map[string]*commandRun)
	}
	m.cmdRuns[runID] = r
	m.sharedSetupLocked(dir)
	m.cmdRunWG.Add(1)
	m.count("terminal_opens")
	return r, nil
}

func (m *Manager) finishCommandRun(r *commandRun) {
	r.cancel(nil)
	m.mu.Lock()
	delete(m.cmdRuns, r.id)
	m.mu.Unlock()
	m.cmdRunWG.Done()
}

// cancelCommandRun ends the running command runID of a Project.
func (m *Manager) cancelCommandRun(projectID, runID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.cmdRuns[runID]
	if r == nil || r.projectID != projectID {
		return newError(http.StatusNotFound, "command not found")
	}
	r.cancel(context.Canceled)
	return nil
}

// cancelCommandRunsLocked ends every running command for reason.
func (m *Manager) cancelCommandRunsLocked(reason error) {
	for _, r := range m.cmdRuns {
		r.cancel(reason)
	}
}

const maxCommandCwds = 64

// recordCommandCwd remembers a directory a shell actually ended in (from fd 3)
// so a later command can continue there even when outside the Project folder.
func (m *Manager) recordCommandCwd(dir string) {
	if dir == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cmdCwds == nil {
		m.cmdCwds = make(map[string]struct{})
	} else if len(m.cmdCwds) >= maxCommandCwds {
		clear(m.cmdCwds)
	}
	m.cmdCwds[dir] = struct{}{}
}

// resolveCommandDir verifies the directory a command runs in without passing
// untrusted HTTP paths directly to os.Stat: empty cwd checks baseDir; a cwd
// inside baseDir is verified through os.OpenRoot(baseDir); a cwd outside
// baseDir must match a directory recorded from an earlier command's fd 3.
func (m *Manager) resolveCommandDir(baseDir, cwd string) (string, bool) {
	if cwd == "" {
		return baseDir, isDir(baseDir)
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
	m.mu.Lock()
	var known string
	for d := range m.cmdCwds {
		if d == cwd {
			known = d
			break
		}
	}
	m.mu.Unlock()
	if known == "" {
		return "", false
	}
	return known, isDir(known)
}

// isDir reports whether a server-known dir is an existing directory.
func isDir(dir string) bool {
	info, err := os.Stat(dir) // #nosec G703 -- dir is a server-known project/worktree directory or a directory reported by the shell on fd 3.
	return err == nil && info.IsDir()
}

// handleRunCommand runs one command and streams it: a start event, output
// events as the command prints, and a done event with how it ended.
func (s *Server) handleRunCommand(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Command string `json:"command"`
		Cwd     string `json:"cwd"`
		TaskID  string `json:"task_id"`
		RunID   string `json:"run_id"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	switch {
	case strings.TrimSpace(body.Command) == "":
		writeError(w, http.StatusBadRequest, "command is required")
		return
	case len(body.Command) > maxCommandBytes:
		writeError(w, http.StatusBadRequest, "command is too long")
		return
	case len(body.RunID) > maxRunIDBytes:
		writeError(w, http.StatusBadRequest, "run_id is too long")
		return
	}
	run, err := s.m.startCommandRun(r.Context(), r.PathValue("id"), body.TaskID, body.Cwd, body.RunID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer s.m.finishCommandRun(run)
	h := w.Header()
	h.Set(headerContentType, "text/event-stream")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	out := &commandStream{w: w, rc: http.NewResponseController(w), gone: func() { run.cancel(context.Canceled) }}
	out.send("start", map[string]string{"run_id": run.id, "cwd": run.dir})
	done := run.exec(body.Command, out, s.heartbeat)
	if done.Cwd != "" && done.Cwd != run.dir {
		s.m.recordCommandCwd(done.Cwd)
	}
	out.send("done", done)
}

func (s *Server) handleCancelCommand(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RunID string `json:"run_id"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.m.cancelCommandRun(r.PathValue("id"), body.RunID); err != nil {
		writeFailure(w, err)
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
	_ = c.rc.SetWriteDeadline(time.Now().Add(streamWriteWait))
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
	shell, err := terminalShell()
	// Only the terminal prepends cwdTrap. Checks and charts can use other shells.
	if err == nil && !slices.Contains(shellNames, filepath.Base(shell)) {
		shell, err = fallbackShell()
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
	cmd.Env = commandEnv()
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
			out.write(keepAliveFrame)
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
	done.ExitCode = exitCode(cmd.ProcessState)
	// The trap has written by now, if it ran at all: one read, not to EOF.
	_ = rd[2].SetReadDeadline(time.Now().Add(commandDrainWait))
	buf := make([]byte, 4096)
	n, _ := rd[2].Read(buf)
	if dir := strings.TrimSuffix(string(buf[:n]), "\n"); filepath.IsAbs(dir) && isDir(dir) {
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

// terminalShell is $SHELL when it is an absolute path to an executable, else
// bash, else sh, from fixed system directories.
func terminalShell() (string, error) {
	if shell := os.Getenv("SHELL"); execpath.ValidateAbsoluteExecutable(shell) == nil {
		return shell, nil
	}
	return fallbackShell()
}

func fallbackShell() (string, error) {
	if bash, err := execpath.Resolve("bash"); err == nil {
		return bash, nil
	}
	return execpath.Resolve("sh")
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

// exitCode is the shell's exit status, or 128 plus the signal that ended
// it, as shells report it.
func exitCode(state *os.ProcessState) int {
	if state == nil {
		return -1
	}
	if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
		return 128 + int(status.Signal())
	}
	return state.ExitCode()
}
