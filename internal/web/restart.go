package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	// binaryPoll is how often the service looks at its binary on disk.
	binaryPoll = 30 * time.Second
	// binaryReadGap is the least time between the looks status reads ask for.
	binaryReadGap = 5 * time.Second
	// binaryVersionTimeout bounds one `<binary> version` run.
	binaryVersionTimeout = 10 * time.Second
	// restartTick is how often a pending restart looks for idle Tasks,
	// besides each Task change.
	restartTick = 5 * time.Second
	// maxVersionBytes bounds what `<binary> version` may print.
	maxVersionBytes = 4 << 10
	// maxBusyThreads bounds how many busy Threads ServiceStatus lists.
	maxBusyThreads = 20
)

// Service restart states, as the UI sees them.
const (
	restartNone       = "none"
	restartAvailable  = "available"
	restartPending    = "pending"
	restartRestarting = "restarting"
)

// errRestart ends runDaemon for RunDaemon to run the installed binary in
// its place.
var errRestart = errors.New("restart onto the installed binary")

// execve replaces the process image; tests replace it.
var execve = syscall.Exec

// BusyThread is a Thread that holds back a restart until idle, or that a
// forced restart stops.
type BusyThread struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	State string `json:"state"`
}

// ServiceStatus is the uam version the service runs, the one installed at
// its binary's path, and the restart onto it, as GET /api/service reports
// them.
type ServiceStatus struct {
	Running string `json:"running"`
	// Installed is the version at the binary's path, read when the file
	// changed; empty while it cannot be read (Error says why).
	Installed string `json:"installed,omitempty"`
	// Restart: none, available (Installed differs from Running), pending
	// (requested, waiting for no Task to work or wait) or restarting.
	Restart string `json:"restart"`
	Error   string `json:"error,omitempty"`
	// StartedAt is when this service process started; a change means a
	// restart happened even onto the same version.
	StartedAt time.Time `json:"started_at,omitzero"`
	// Busy lists up to maxBusyThreads Threads that a restart waits for or
	// stops. BusyTotal is the total count when any Thread is busy.
	Busy      []BusyThread `json:"busy,omitempty"`
	BusyTotal int          `json:"busy_total,omitempty"`
	// Backup is set while a backup or a restore runs, which a restart waits
	// for unless it is forced.
	Backup bool `json:"backup,omitempty"`
}

// binaryStamp identifies the file at the binary's path: replacing it changes
// the inode, and rewriting it the size or modification time.
type binaryStamp struct {
	size, mtime int64
	dev, ino    uint64
}

func statBinary(path string) (binaryStamp, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return binaryStamp{}, err
	}
	if !fi.Mode().IsRegular() {
		return binaryStamp{}, fmt.Errorf("%s is not a regular file", path)
	}
	st := binaryStamp{size: fi.Size(), mtime: fi.ModTime().UnixNano()}
	if sys, ok := fi.Sys().(*syscall.Stat_t); ok {
		// Dev is an int32 on macOS.
		st.dev, st.ino = uint64(sys.Dev), sys.Ino
	}
	return st, nil
}

// binaryWatch follows the uam binary the service started from: the path is
// resolved once at start, since a replaced binary leaves the running one's
// /proc/self/exe pointing at a deleted file.
type binaryWatch struct {
	path      string
	running   string
	startedAt time.Time
	// readVersion runs the binary's `version`; tests replace it.
	readVersion func(ctx context.Context, path string) (string, error)
	// requests asks the daemon to shut down and run the installed binary.
	requests chan struct{}
	// kick asks the loop to look for idle Tasks now.
	kick chan struct{}
	// wanted is set while a restart is requested and not yet begun.
	wanted atomic.Bool
	// looking serializes looks, so one file change runs `version` once.
	looking sync.Mutex

	mu         sync.Mutex
	stamp      binaryStamp
	lookedAt   time.Time
	installed  string
	err        string
	force      bool
	restarting bool
}

// newBinaryWatch follows path, which runs version running. An empty path
// means it could not be resolved; resolveErr says why.
func newBinaryWatch(path, running string, resolveErr error) *binaryWatch {
	w := &binaryWatch{
		path: path, running: running, startedAt: time.Now().UTC(), readVersion: runVersion,
		requests: make(chan struct{}, 1), kick: make(chan struct{}, 1),
		installed: running,
	}
	if resolveErr != nil {
		w.installed, w.err = "", shortError(fmt.Errorf("locate the uam binary: %w", resolveErr))
		return w
	}
	// The file at start is the one running; only a later change is read.
	st, err := statBinary(path)
	if err != nil {
		w.installed, w.err = "", shortError(err)
		return w
	}
	w.stamp = st
	return w
}

// resolveExecutable is the real path of the running binary.
func resolveExecutable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

// runVersion runs `path version` with a short timeout and a minimal
// environment and returns the version it prints.
func runVersion(ctx context.Context, path string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, binaryVersionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "version") // #nosec G204 -- the service's own binary path, resolved at start, with a fixed argument.
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	cmd.WaitDelay = time.Second
	out := cappedBuffer{limit: maxVersionBytes}
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("run %s version: %w", filepath.Base(path), err)
	}
	return parseVersion(out.buf.String())
}

// parseVersion takes the first line `uam version` prints: one word of
// printable characters.
func parseVersion(out string) (string, error) {
	line, _, _ := strings.Cut(out, "\n")
	v := strings.TrimSpace(line)
	if v == "" || len(v) > 128 || strings.IndexFunc(v, func(r rune) bool { return !unicode.IsPrint(r) || unicode.IsSpace(r) }) >= 0 {
		return "", fmt.Errorf("unexpected version output %q", clipRunes(v, 40))
	}
	return v, nil
}

// look stats the binary when gap has passed since the last look, and reads
// its version when the file changed or the last read failed. A missing
// file or a failed read cancels a requested restart.
func (w *binaryWatch) look(ctx context.Context, now time.Time, gap time.Duration) {
	if w.path == "" {
		return
	}
	w.looking.Lock()
	defer w.looking.Unlock()
	w.mu.Lock()
	if gap > 0 && now.Sub(w.lookedAt) < gap {
		w.mu.Unlock()
		return
	}
	w.lookedAt = now
	prev, known := w.stamp, w.err == ""
	w.mu.Unlock()
	st, err := statBinary(w.path)
	if err == nil && known && st == prev {
		return
	}
	v := ""
	if err == nil {
		v, err = w.readVersion(ctx, w.path)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.stamp = st
	if err != nil {
		if msg := shortError(err); msg != w.err {
			log.Warn("read the installed uam binary failed", "path", w.path, "error", err)
			w.err = msg
		}
		w.installed = ""
		w.wanted.Store(false)
		w.force = false
		return
	}
	if v != w.installed {
		log.Info("installed uam binary changed", "path", w.path, "version", v, "running", w.running)
	}
	w.installed, w.err = v, ""
}

// newerLocked reports whether a version other than the running one is installed.
// The caller holds w.mu.
func (w *binaryWatch) newerLocked() bool {
	return w.err == "" && w.installed != "" && w.installed != w.running
}

// runnableLocked reports whether an installed binary is readable. The caller
// holds w.mu.
func (w *binaryWatch) runnableLocked() bool {
	return w.err == "" && w.installed != ""
}

func (w *binaryWatch) status() ServiceStatus {
	w.mu.Lock()
	defer w.mu.Unlock()
	st := ServiceStatus{Running: w.running, Installed: w.installed, Error: w.err, Restart: restartNone, StartedAt: w.startedAt}
	switch {
	case w.restarting:
		st.Restart = restartRestarting
	case w.wanted.Load():
		st.Restart = restartPending
	case w.newerLocked():
		st.Restart = restartAvailable
	}
	return st
}

// request asks for a restart onto the installed binary (even the same version).
// When now is true, busy Threads do not hold the restart back.
func (w *binaryWatch) request(now bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	switch {
	case w.restarting:
		if now {
			w.force = true
		}
	case w.err != "":
		return newError(http.StatusConflict, "cannot restart: %s", w.err)
	case !w.runnableLocked():
		return newError(http.StatusConflict, "cannot restart: installed uam version is unknown")
	default:
		w.wanted.Store(true)
		if now {
			w.force = true
		}
	}
	return nil
}

// cancel clears a pending restart that has not begun. It reports whether
// one has begun, which it cannot stop.
func (w *binaryWatch) cancel() (restarting bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.wanted.Store(false)
	w.force = false
	return w.restarting
}

// forced reports whether the requested or active restart ignores busy Threads.
func (w *binaryWatch) forced() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.force
}

// begin turns a wanted restart into one under way and asks the daemon for
// it. It reports false when none is wanted or the binary cannot be read.
func (w *binaryWatch) begin() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.wanted.Load() || w.restarting {
		return false
	}
	if !w.runnableLocked() {
		w.wanted.Store(false)
		w.force = false
		return false
	}
	w.wanted.Store(false)
	w.restarting = true
	select {
	case w.requests <- struct{}{}:
	default:
	}
	return true
}

// postpone puts a restart the daemon could not begin back to pending.
func (w *binaryWatch) postpone() {
	w.mu.Lock()
	w.restarting = false
	w.wanted.Store(true)
	force := w.force
	w.mu.Unlock()
	if force {
		w.nudge()
	}
}

// nudge asks the loop to look for idle Tasks while a restart is pending. It
// never blocks, so it runs with Manager.mu held.
func (w *binaryWatch) nudge() {
	if !w.wanted.Load() {
		return
	}
	select {
	case w.kick <- struct{}{}:
	default:
	}
}

// pending reports whether a restart is requested or under way.
func (w *binaryWatch) pending() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.wanted.Load() || w.restarting
}

// busyTasksLocked counts the Tasks that work or wait for anything: a backup
// or a restore runs without them. The caller holds mu.
func (m *Manager) busyTasksLocked() int {
	n := 0
	for _, s := range m.sessions {
		if s.runsOrWaitsLocked() {
			n++
		}
	}
	return n
}

// holdsRestartLocked reports whether a restart waits for s. One that only
// waits to start does not hold it: its place in the line is saved. The caller
// holds mu.
func (m *Manager) holdsRestartLocked(s *webSession) bool {
	return s.runsOrWaitsLocked() && !m.onlyWaitsLocked(s)
}

// restartWaitsLocked reports whether a restart that is not forced waits: for a
// Thread, or for what it would end halfway, which is a backup or a restore, or
// work such as the creation of a Thread that is not listed yet (beginChange).
// The caller holds mu.
func (m *Manager) restartWaitsLocked() bool {
	if m.backups.hold != nil || m.backups.changes.Load() > 0 {
		return true
	}
	for _, s := range m.sessions {
		if m.holdsRestartLocked(s) {
			return true
		}
	}
	return false
}

// busyThreadsLocked returns up to maxBusyThreads Threads that hold a restart
// (most recently active first) and their total count. The caller holds mu.
func (m *Manager) busyThreadsLocked() ([]BusyThread, int) {
	var sessions []*webSession
	for _, s := range m.sessions {
		if m.holdsRestartLocked(s) {
			sessions = append(sessions, s)
		}
	}
	total := len(sessions)
	if total == 0 {
		return nil, 0
	}
	slices.SortFunc(sessions, func(a, b *webSession) int {
		if c := b.updatedAt.Compare(a.updatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.id, b.id)
	})
	if len(sessions) > maxBusyThreads {
		sessions = sessions[:maxBusyThreads]
	}
	out := make([]BusyThread, len(sessions))
	for i, s := range sessions {
		out[i] = BusyThread{
			ID:    s.id,
			Title: cmp.Or(s.name, s.title, "New thread"),
			State: busyThreadStateLocked(s),
		}
	}
	return out, total
}

func busyThreadStateLocked(s *webSession) string {
	if st := s.state(); busy(st) {
		return st
	}
	if s.subagents.running() > 0 || s.runningBackgroundTasks() > 0 || s.asking || s.queue.sending != nil ||
		(s.subagents.backgroundTasks != nil && s.conv != nil && !s.subagents.backgroundTasks.Known) ||
		(s.conv != nil && s.execution.state != nil && s.execution.state.Objective != nil && s.execution.state.Objective.Status == "active") {
		return StateWorking
	}
	if slices.ContainsFunc(s.asks.all, func(ix *interaction) bool { return ix.State == agentapi.InteractionPending }) {
		return StateAwaitingPermission
	}
	return "queued"
}

func (m *Manager) serviceStatus() ServiceStatus {
	st := m.binary.status()
	m.mu.Lock()
	st.Busy, st.BusyTotal = m.busyThreadsLocked()
	st.Backup = m.backups.hold != nil
	m.mu.Unlock()
	return st
}

// updatingCLI reports whether a provider's CLI update is installing: a
// restart would end the install halfway.
func (m *Manager) updatingCLI() bool {
	m.cli.mu.Lock()
	defer m.cli.mu.Unlock()
	for _, st := range m.cli.by {
		if st.State == cliUpdating {
			return true
		}
	}
	return false
}

// binaryLoop looks at the binary every binaryPoll and, while a restart is
// pending, begins it once no Task works or waits and no backup runs: on each
// Task change, at a backup's end and every restartTick.
func (m *Manager) binaryLoop() {
	w := m.binary
	poll := time.NewTicker(binaryPoll)
	defer poll.Stop()
	tick := time.NewTicker(restartTick)
	defer tick.Stop()
	pending := false
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-poll.C:
			w.look(m.ctx, m.now(), 0)
		case <-tick.C:
		case <-w.kick:
		}
		m.tryRestart()
		if p := w.pending(); p != pending {
			pending = p
			m.restartChanged()
		}
	}
}

// restartChanged has the Threads that wait to start hold for a restart, or go
// on once none is pending.
func (m *Manager) restartChanged() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.startWaitingLocked()
}

// tryRestart begins a pending restart when no CLI update runs and either the
// restart is forced or no Task works or waits and no backup runs. The daemon
// checks again under mu as it shuts down.
func (m *Manager) tryRestart() {
	w := m.binary
	if !w.wanted.Load() {
		return
	}
	if m.updatingCLI() {
		return
	}
	if !w.forced() {
		m.mu.Lock()
		waits := m.restartWaitsLocked()
		m.mu.Unlock()
		if waits {
			return
		}
	}
	// The file may have changed again since its version was read.
	w.look(m.ctx, m.now(), 0)
	if w.begin() {
		log.Info("uam web restart begins", "version", w.status().Installed, "forced", w.forced())
	}
}

// restartRequests delivers each restart begun; nil without a binary watch.
func (m *Manager) restartRequests() <-chan struct{} {
	if m.binary == nil {
		return nil
	}
	return m.binary.requests
}

// ServiceStatus reports the running and installed uam and the restart. look
// reads the binary first, at most once per binaryReadGap.
func (m *Manager) ServiceStatus(ctx context.Context, look bool) (ServiceStatus, error) {
	if m.binary == nil {
		return ServiceStatus{}, newError(http.StatusNotFound, "this service cannot restart itself")
	}
	if look {
		m.binary.look(ctx, m.now(), binaryReadGap)
	}
	return m.serviceStatus(), nil
}

// serviceMeta is the restart status for GET /api/meta, without a look.
func (m *Manager) serviceMeta() *ServiceStatus {
	if m.binary == nil {
		return nil
	}
	st := m.serviceStatus()
	return &st
}

// RequestRestart restarts the service onto the installed binary now when no
// CLI update runs and either now is true or no Task works or waits and no
// backup runs; otherwise it waits until allowed. It is refused when the
// installed binary cannot be read.
func (m *Manager) RequestRestart(ctx context.Context, now bool) (ServiceStatus, error) {
	if m.binary == nil {
		return ServiceStatus{}, newError(http.StatusNotFound, "this service cannot restart itself")
	}
	m.binary.look(ctx, m.now(), 0)
	if err := m.binary.request(now); err != nil {
		return ServiceStatus{}, err
	}
	m.tryRestart()
	m.restartChanged()
	return m.serviceStatus(), nil
}

// CancelRestart clears a pending restart that has not begun, and the
// restore armed for it.
func (m *Manager) CancelRestart() (ServiceStatus, error) {
	if m.binary == nil {
		return ServiceStatus{}, newError(http.StatusNotFound, "this service cannot restart itself")
	}
	// A restore being armed finishes first, so its restart request cannot
	// follow this cancel.
	m.backups.arm.Lock()
	defer m.backups.arm.Unlock()
	if !m.binary.cancel() {
		m.disarmRestore()
	}
	m.restartChanged()
	return m.serviceStatus(), nil
}

// restartService replaces this process with path, run with args and env:
// the PID, flags and environment stay. It returns only when that fails.
func restartService(path string, args, env []string) error {
	log.Info("uam web restarting", "path", path)
	err := execve(path, append([]string{path}, args...), env)
	log.Error("uam web restart failed", "path", path, "error", err)
	return fmt.Errorf("restart uam web onto %s: %w", path, err)
}

func (s *Server) handleService(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.ServiceStatus(r.Context(), true))
}

func (s *Server) handleRestartService(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Now bool `json:"now"`
	}
	if !decodeOptionalBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.RequestRestart(r.Context(), body.Now))
}

func (s *Server) handleCancelRestartService(w http.ResponseWriter, _ *http.Request) {
	respond(w, http.StatusOK)(s.m.CancelRestart())
}
