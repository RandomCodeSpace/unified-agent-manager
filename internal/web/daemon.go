package web

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	// DefaultListen is the loopback address `uam web` binds by default.
	DefaultListen = "127.0.0.1:8260"

	stateFileName = "web.json"
	lockFileName  = "web.lock"
	// folderLockName is in the settings folder. It is not lockFileName: one
	// folder may be both the runtime and the settings folder.
	folderLockName = "service.lock"
	readyEnv       = "UAM_WEB_READY_FD"
	// readyWorking on the readiness pipe says that the start goes on.
	readyWorking = "working"

	shutdownTimeout = 15 * time.Second
	// stopWait outlasts shutdownTimeout, after which the service still stops
	// its runtimes and writes its state.
	stopWait = shutdownTimeout + 15*time.Second
)

// readyTimeout is how long a launcher waits for the service, since the last
// readyWorking, which the service sends once in workingEvery at most. Vars for
// tests.
var (
	readyTimeout = 45 * time.Second
	workingEvery = time.Second
	// importNotice is how long after the first readyWorking a launcher says why
	// the start takes long.
	importNotice = 4 * time.Second
)

// DaemonState is web.json: how to find and verify the running service. It
// never contains the access token.
type DaemonState struct {
	PID           int      `json:"pid"`
	StartTime     int64    `json:"start_time"`
	Listen        string   `json:"listen"`
	PublicOrigins []string `json:"public_origins,omitempty"`
	// LegacyNoAuth detects unsupported insecure daemons written by older
	// versions. New daemons never set this field.
	LegacyNoAuth bool `json:"no_auth,omitempty"`
	LogHeaders   bool `json:"log_headers,omitempty"`
	// NetworkEnv names the proxy and certificate variables the service has,
	// never their values.
	NetworkEnv []string  `json:"network_env,omitempty"`
	Version    string    `json:"version"`
	StartedAt  time.Time `json:"started_at"`
}

// URL is the address browsers on this host use (see LocalAddr).
func (st DaemonState) URL() string { return "http://" + st.LocalAddr() + "/" }

// Address is where a browser opens the service: the first public origin when
// one is set, else URL.
func (st DaemonState) Address() string {
	if len(st.PublicOrigins) > 0 {
		return st.PublicOrigins[0] + "/"
	}
	return st.URL()
}

// ThreadURL is the address of Thread id.
func (st DaemonState) ThreadURL(id string) string {
	return st.Address() + "#task=" + url.QueryEscape(id)
}

// LocalAddr is the host:port clients on this host connect to: the listen
// address, with an unspecified host replaced by loopback on the same port
// (0.0.0.0 by 127.0.0.1, :: by ::1).
func (st DaemonState) LocalAddr() string {
	host, port, err := net.SplitHostPort(st.Listen)
	ip := net.ParseIP(host)
	if err != nil || ip == nil || !ip.IsUnspecified() {
		return st.Listen
	}
	if ip.To4() != nil {
		return net.JoinHostPort("127.0.0.1", port)
	}
	return net.JoinHostPort("::1", port)
}

// DaemonConfig configures `uam __web`.
type DaemonConfig struct {
	Listen        string
	PublicOrigins []string
	Providers     []agentapi.Provider
	Version       string
	// LogHeaders logs every request's headers (see ServerConfig).
	LogHeaders bool
	// BootService tells how uam starts at boot, for the Health page.
	BootService func(context.Context) BootService
	// Executable is the real path of the uam binary, which Settings offers
	// to restart onto once another version is installed there. RunDaemon
	// resolves it when empty; runDaemon without one cannot restart.
	Executable string
	// executableErr is why the binary's path could not be resolved.
	executableErr error
}

// ValidateListen accepts an IP literal (loopback, unspecified or an interface
// address) or localhost, and returns host:port with an IP literal. Other host
// names are refused.
func ValidateListen(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("invalid --listen %q: %w", addr, err)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 0 || n > 65535 {
		return "", fmt.Errorf("invalid --listen %q: bad port", addr)
	}
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return "", fmt.Errorf("--listen %q is not an IP address; use an IP literal such as 127.0.0.1 or 0.0.0.0 (host names other than localhost are refused)", addr)
	}
	return net.JoinHostPort(ip.String(), port), nil
}

// BeyondLoopback reports whether listen (host:port) binds a non-loopback IP,
// which other machines may reach.
func BeyondLoopback(listen string) bool {
	host, _, err := net.SplitHostPort(listen)
	ip := net.ParseIP(host)
	return err == nil && ip != nil && !ip.IsLoopback()
}

// listenNetwork binds exactly the listen address's family: plain "tcp" would
// turn 0.0.0.0 into a dual-stack [::] listener.
func listenNetwork(listen string) string {
	host, _, _ := net.SplitHostPort(listen)
	if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
		return "tcp6"
	}
	return "tcp4"
}

func statePath(dir string) string { return filepath.Join(dir, stateFileName) }

// ReadRunning returns the running service's state after verifying that its
// PID still names the same process. A stale file reports not running.
func ReadRunning(dir string) (DaemonState, bool) {
	var st DaemonState
	if err := daemonruntime.VerifyDir(dir); err != nil {
		return st, false
	}
	data, err := os.ReadFile(statePath(dir)) // #nosec G304 -- fixed file name inside the verified owner-only runtime dir.
	if err != nil {
		return st, false
	}
	if err := json.Unmarshal(data, &st); err != nil {
		return DaemonState{}, false
	}
	if !processMatches(st.PID, st.StartTime) {
		return DaemonState{}, false
	}
	return st, true
}

// processMatches is fail-closed: both the recorded and live start identity
// must be known and equal before the PID is trusted, let alone signalled.
func processMatches(pid int, start int64) bool {
	if pid <= 0 || start == 0 || !daemonruntime.ProcAlive(pid) {
		return false
	}
	return daemonruntime.ProcStartTime(pid) == start
}

func writeStateFile(dir string, st DaemonState) error {
	data, err := json.Marshal(st)
	if err != nil {
		return err
	}
	return atomicfile.Write(statePath(dir), stateFileName+".tmp.*", data)
}

// folderLockWait is how long a start waits for a service that is ending to
// let go of the settings folder; a var for tests.
var folderLockWait = 5 * time.Second

var errLockHeld = errors.New("locked by another process")

// lockFile creates path if it must and locks it, or returns errLockHeld. The
// lock belongs to the open file, so it ends with the process however that
// ends; a file left behind holds nobody back.
func lockFile(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- fixed file names in uam's own runtime and settings folders.
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errLockHeld
		}
		return nil, err
	}
	return f, nil
}

// lockDaemon takes the runtime folder's single-instance lock for the
// service's lifetime.
func lockDaemon(dir string) (*os.File, error) {
	f, err := lockFile(filepath.Join(dir, lockFileName))
	if errors.Is(err, errLockHeld) {
		return nil, errors.New("uam web is already running")
	}
	if err != nil {
		return nil, fmt.Errorf("open web lock: %w", err)
	}
	return f, nil
}

// lockFolder takes the settings folder's lock for the service's lifetime, so
// no two services write the same data. The runtime folder's lock does not
// ensure that: it is in the temp folder, which can differ between shells and
// be cleaned. A held lock is waited for up to folderLockWait.
func lockFolder(dir string) (*os.File, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create the settings folder: %w", err)
	}
	path := filepath.Join(dir, folderLockName)
	for deadline := time.Now().Add(folderLockWait); ; time.Sleep(50 * time.Millisecond) {
		f, err := lockFile(path)
		if err == nil {
			// Only names this service in the refusal of the next one.
			err := f.Truncate(0)
			if err == nil {
				_, err = f.WriteString(strconv.Itoa(os.Getpid()) + "\n")
			}
			if err != nil {
				log.Warn("name this service in the settings folder's lock", "error", err)
			}
			return f, nil
		}
		if !errors.Is(err, errLockHeld) {
			return nil, fmt.Errorf("lock the settings folder: %w", err)
		}
		if !time.Now().Before(deadline) {
			return nil, folderInUse(dir)
		}
	}
}

// folderInUse says that another service holds dir and what to do. uam web
// stop cannot end one whose runtime folder is another, so it names the
// process.
func folderInUse(dir string) error {
	data, _ := os.ReadFile(filepath.Join(dir, folderLockName)) // #nosec G304 -- uam's own lock file.
	name, stop := "another UAM service", "Stop it"
	if pid, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil && pid > 0 {
		name += fmt.Sprintf(" (process %d)", pid)
		stop += fmt.Sprintf(" with kill %d", pid)
	}
	return fmt.Errorf("%s uses the settings folder %s. %s and start UAM again, or set UAM_CONFIG_DIR to another folder for this service", name, dir, stop)
}

// portInUse says that another program has listen's port, and the command that
// takes the next one.
func portInUse(listen string) error {
	host, port, _ := net.SplitHostPort(listen)
	used, _ := strconv.Atoi(port)
	next := used + 1
	if used == 65535 {
		next = 8261
	}
	return fmt.Errorf("listen on %s: another program uses this port; on a shared computer it can be the UAM of another user. Take another port: uam web --listen %s", listen, net.JoinHostPort(host, strconv.Itoa(next)))
}

// lockFree reports whether no service holds the lock (it is released when
// the service process exits, however it exits).
func lockFree(dir string) bool {
	f, err := lockDaemon(dir)
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

// Spawn starts `uam __web` detached, exactly like a session host: its own
// session, stdio on /dev/null, readiness reported on fd 3, and its own
// systemd scope where userScope finds one fitting. It returns once the
// service is serving or with the error the service reported. A long import of
// old files gets one line on out.
func Spawn(ctx context.Context, exe string, args []string, out io.Writer) error {
	argv := append([]string{exe, "__web"}, args...)
	if run := userScope(); run != "" {
		unit := "uam-web-" + strconv.Itoa(os.Getpid()) + "-" + strconv.FormatInt(time.Now().UnixNano(), 36)
		err := spawn(ctx, out, append([]string{run, "--user", "--scope", "--quiet", "--collect", "--unit=" + unit, "--"}, argv...), UserBusEnv()...)
		// systemd-run exits without a word when it cannot make the scope
		// (no user bus here): start the service as before.
		if !errors.Is(err, io.EOF) {
			return err
		}
	}
	return spawn(ctx, out, argv)
}

// UserBusEnv returns what to add to this process's environment for
// systemctl --user and systemd-run --user: a launcher with a cleared
// environment still runs under the user's manager, whose bus is at the
// standard place.
func UserBusEnv() []string {
	if runtime := "/run/user/" + strconv.Itoa(os.Getuid()); os.Getenv("XDG_RUNTIME_DIR") == "" && os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" {
		if _, err := os.Stat(filepath.Join(runtime, "bus")); err == nil {
			// An empty but set bus address makes systemd-run refuse the bus.
			return []string{"XDG_RUNTIME_DIR=" + runtime, "DBUS_SESSION_BUS_ADDRESS=unix:path=" + filepath.Join(runtime, "bus")}
		}
	}
	return nil
}

// userScope returns systemd-run when the launcher runs under the user's
// systemd manager (user@UID.service), typically inside another service such
// as an editor or agent server. The service then gets its own transient
// scope there, so stopping or restarting the launcher's unit, which kills
// its whole cgroup, leaves it running. A login session (session-N.scope)
// keeps the service where it is: under the manager it would end with the
// manager, at logout unless lingering is on.
func userScope() string {
	cgroup, err := os.ReadFile("/proc/self/cgroup")
	if err != nil || !strings.Contains(string(cgroup), "/user@"+strconv.Itoa(os.Getuid())+".service/") {
		return ""
	}
	run, err := execpath.Resolve("systemd-run")
	if err != nil {
		return ""
	}
	return run
}

// spawn runs argv detached, with env added to this process's environment,
// and waits for its readiness report.
func spawn(ctx context.Context, out io.Writer, argv []string, env ...string) error {
	devIn, err := os.Open(os.DevNull)
	if err != nil {
		return fmt.Errorf("open %s: %w", os.DevNull, err)
	}
	defer func() { _ = devIn.Close() }()
	devOut, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		return fmt.Errorf("open %s: %w", os.DevNull, err)
	}
	defer func() { _ = devOut.Close() }()
	r, w, err := os.Pipe()
	if err != nil {
		return fmt.Errorf("create readiness pipe: %w", err)
	}
	defer func() { _ = r.Close() }()
	base, err := daemonruntime.WorkEnv()
	if err != nil {
		return err
	}
	cmd := exec.Command(argv[0], argv[1:]...) // #nosec G204 -- the running uam binary, or systemd-run from a fixed path running it; args are built without a shell.
	// The service must outlive the launching terminal and SSH session, and
	// the directory it was started from.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Dir = daemonruntime.WorkDir()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = devIn, devOut, devOut
	cmd.Env = append(append(base, env...), readyEnv+"=3")
	cmd.ExtraFiles = []*os.File{w}
	if err := cmd.Start(); err != nil {
		_ = w.Close()
		return fmt.Errorf("spawn uam web service: %w", err)
	}
	_ = w.Close()
	// Reap it whenever it exits so it never lingers as a zombie of a
	// long-lived launcher.
	go func() { _ = cmd.Wait() }()
	return waitReady(ctx, r, cmd.Process, out)
}

// waitReady waits for the readiness report on r. It ends a service that gives
// no sign of life for readyTimeout, however long the work before that took: the
// first start after an upgrade can import old files for minutes.
func waitReady(ctx context.Context, r *os.File, proc *os.Process, out io.Writer) error {
	type result struct {
		line string
		err  error
	}
	ch, done := make(chan result), make(chan struct{})
	defer close(done)
	go func() {
		for in := bufio.NewReader(r); ; {
			line, err := in.ReadString('\n')
			select {
			case ch <- result{line: strings.TrimSpace(line), err: err}:
			case <-done:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	timer := time.NewTimer(readyTimeout)
	defer timer.Stop()
	var long <-chan time.Time
	for {
		select {
		case <-long:
			_, _ = fmt.Fprintln(out, "UAM imports the saved data of an older version. This can take some minutes. Let it finish.")
		case res := <-ch:
			if res.line == readyWorking && res.err == nil {
				timer.Reset(readyTimeout)
				if long == nil {
					long = time.After(importNotice)
				}
				continue
			}
			if res.line == "ok" {
				return nil
			}
			if msg, found := strings.CutPrefix(res.line, "error: "); found {
				return fmt.Errorf("start uam web: %s", msg)
			}
			if res.err != nil {
				return fmt.Errorf("start uam web: service exited before it was ready: %w", res.err)
			}
			return fmt.Errorf("start uam web: unexpected response %q", res.line)
		case <-timer.C:
			// os.Process.Kill is pidfd-backed and refuses a reaped child, so it
			// can never hit a recycled PID.
			_ = proc.Kill()
			return fmt.Errorf("start uam web: the service did not become ready. It did nothing for %s, so it was stopped. Look at the end of its log, uam.log, which is normally in ~/.cache/uam. Then run uam web again", readyTimeout)
		case <-ctx.Done():
			_ = proc.Kill()
			return ctx.Err()
		}
	}
}

// reportWork returns what tells the launcher behind ready that the start goes
// on. A quick start reports nothing but its end.
func reportWork(ready *os.File) func() {
	last := time.Now()
	return func() {
		if ready != nil && time.Since(last) >= workingEvery {
			last = time.Now()
			_, _ = fmt.Fprintln(ready, readyWorking)
		}
	}
}

// Stop asks the verified running service to shut down gracefully and waits
// for it. It reports false when nothing was running.
func Stop(ctx context.Context, dir string) (bool, error) {
	st, running := ReadRunning(dir)
	if !running {
		if lockFree(dir) {
			_ = os.Remove(statePath(dir))
		}
		return false, nil
	}
	if err := syscall.Kill(st.PID, syscall.SIGTERM); err != nil {
		return true, fmt.Errorf("signal uam web (pid %d): %w", st.PID, err)
	}
	deadline := time.NewTimer(stopWait)
	defer deadline.Stop()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		if lockFree(dir) || !processMatches(st.PID, st.StartTime) {
			return true, nil
		}
		select {
		case <-ctx.Done():
			return true, ctx.Err()
		case <-deadline.C:
			return true, fmt.Errorf("uam web (pid %d) did not stop within %s", st.PID, stopWait)
		case <-tick.C:
		}
	}
}

// RunDaemon is `uam __web`: it serves until SIGTERM or SIGINT, then shuts
// down gracefully. Startup errors are reported on the readiness pipe. A
// restart requested in Settings shuts down the same way, then runs the
// binary installed at the service's path in this process, with the same
// arguments and environment; when that fails it returns the error.
func RunDaemon(cfg DaemonConfig) error {
	var ready *os.File
	if os.Getenv(readyEnv) == "3" {
		ready = os.NewFile(3, "ready")
		// Provider runtimes started by this service must not inherit the
		// launcher's pipe (or learn about it): an inherited write end would
		// hide this process's exit from the waiting launcher.
		syscall.CloseOnExec(3)
		_ = os.Unsetenv(readyEnv)
	}
	// Resolved before anything can replace the file: afterwards the running
	// binary's link names a deleted file.
	if cfg.Executable == "" {
		cfg.Executable, cfg.executableErr = resolveExecutable()
	}
	env := os.Environ() // with the custom model keys, for a restart
	store.TakeCustomModelKeys()
	err := runDaemon(cfg, ready)
	if errors.Is(err, errRestart) {
		return restartService(cfg.Executable, os.Args[1:], env)
	}
	if err != nil && ready != nil {
		_, _ = fmt.Fprintf(ready, "error: %v\n", err)
		_ = ready.Close()
	}
	return err
}

// httpErrors logs what net/http reports, which can hold an address or a
// panic's text, as a field: a log message is always one of uam's own.
type httpErrors struct{}

func (httpErrors) Write(p []byte) (int, error) {
	log.Warn("web http server", "error", strings.TrimSpace(string(p)))
	return len(p), nil
}

// closeUnasked makes the Shutdown of srv close the connections that sent no
// request yet, as it closes the idle ones. On its own it waits until such a
// connection is five seconds old, and browsers open them ahead: a stop or a
// restart would take that much longer.
func closeUnasked(srv *http.Server) {
	var mu sync.Mutex
	conns, stopping := map[net.Conn]struct{}{}, false
	srv.ConnState = func(c net.Conn, state http.ConnState) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case state != http.StateNew:
			delete(conns, c)
		case stopping:
			_ = c.Close()
		default:
			conns[c] = struct{}{}
		}
	}
	srv.RegisterOnShutdown(func() {
		mu.Lock()
		defer mu.Unlock()
		stopping = true
		for c := range conns {
			_ = c.Close()
		}
	})
}

func runDaemon(cfg DaemonConfig, ready *os.File) error {
	listen, err := ValidateListen(cfg.Listen)
	if err != nil {
		return err
	}
	origins, err := publicOrigins(cfg.PublicOrigins)
	if err != nil {
		return err
	}
	dir := daemonruntime.DefaultDir()
	if err := daemonruntime.EnsureDir(dir); err != nil {
		return err
	}
	lock, err := lockDaemon(dir)
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()
	// Both before anything reads or writes the saved data: a start that
	// cannot serve leaves it, and a restore waiting for a start, as it is.
	folderLock, err := lockFolder(filepath.Dir(store.DefaultPath()))
	if err != nil {
		return err
	}
	defer func() { _ = folderLock.Close() }()
	ln, err := net.Listen(listenNetwork(listen), listen)
	if errors.Is(err, syscall.EADDRINUSE) {
		return portInUse(listen)
	}
	if err != nil {
		return fmt.Errorf("listen on %s: %w", listen, err)
	}
	defer func() { _ = ln.Close() }()
	token, err := LoadOrCreateToken(TokenPath())
	if err != nil {
		return err
	}
	st, err := openRestoredStore(reportWork(ready))
	if err != nil {
		return err
	}
	defer func() { _ = st.Close() }()
	mgr, err := daemonManager(st, cfg, ln.Addr().String(), origins)
	if err != nil {
		return err
	}
	if err := mgr.Start(context.Background()); err != nil {
		return err
	}
	srv, err := NewServer(ServerConfig{Manager: mgr, Token: token, PublicOrigins: origins, LogHeaders: cfg.LogHeaders, Version: cfg.Version})
	if err != nil {
		_ = mgr.Shutdown(context.Background())
		return err
	}
	defer srv.Close()
	state := DaemonState{
		PID: os.Getpid(), StartTime: daemonruntime.ProcStartTime(os.Getpid()), Listen: ln.Addr().String(),
		PublicOrigins: origins, LogHeaders: cfg.LogHeaders, NetworkEnv: daemonruntime.NetworkEnvSet(), Version: cfg.Version, StartedAt: time.Now().UTC(),
	}
	if err := writeStateFile(dir, state); err != nil {
		_ = mgr.Shutdown(context.Background())
		return fmt.Errorf("write %s: %w", stateFileName, err)
	}
	defer func() { _ = os.Remove(statePath(dir)) }()

	httpSrv := daemonServer(srv, mgr)
	// Notify (not Ignore) keeps default dispositions for anything this
	// process starts: providers must not inherit an ignored SIGHUP.
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	defer signal.Stop(signals)
	serveErr := make(chan error, 1)
	go func() { serveErr <- httpSrv.Serve(ln) }()

	if ready != nil {
		_, _ = fmt.Fprintln(ready, "ok")
		_ = ready.Close()
	}
	log.Info("uam web started", "pid", state.PID, "listen", state.Listen)

	runErr := serveUntilStopped(mgr, signals, serveErr)
	ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	srv.Close()
	if err := httpSrv.Shutdown(ctx); err != nil {
		log.Warn("uam web http shutdown", "error", err)
	}
	if err := mgr.Shutdown(ctx); err != nil {
		log.Warn("uam web manager shutdown", "error", err)
	}
	log.Info("uam web stopped", "pid", state.PID)
	return runErr
}

// publicOrigins returns origins in the form that a browser sends them, or the
// error of the first one that is none.
func publicOrigins(origins []string) ([]string, error) {
	out := make([]string, 0, len(origins))
	for _, o := range origins {
		normalized, err := NormalizePublicOrigin(o)
		if err != nil {
			return nil, err
		}
		out = append(out, normalized)
	}
	return out, nil
}

// openRestoredStore puts in place the backup whose restore waits for a start,
// if any, and opens the saved data. It calls step while it imports old files.
func openRestoredStore(step func()) (*store.Store, error) {
	copilotHome, err := (&Manager{}).copilotHomeDir()
	if err != nil {
		log.Warn("a restore leaves the Copilot sessions out", "error", err)
		copilotHome = ""
	}
	if err := applyStagedRestore(store.DefaultPath(), copilotHome); err != nil {
		return nil, err
	}
	st, err := store.OpenReporting(store.DefaultPath(), step)
	if err != nil {
		return nil, err
	}
	if err = st.RestoreDaily(); err != nil {
		_ = st.Close()
		return nil, fmt.Errorf("restore daily copy: %w", err)
	}
	return st, nil
}

// daemonManager is the Manager of the service that listens on addr, not started.
func daemonManager(st *store.Store, cfg DaemonConfig, addr string, origins []string) (*Manager, error) {
	mgr := NewManager(st, cfg.Providers)
	mgr.bootService = cfg.BootService
	// Before Start: a Thread it opens must know this service's address.
	mgr.setOwnAPI(addr, origins)
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("locate harness usage: %w", err)
	}
	mgr.usageHome = home
	if cfg.Executable != "" || cfg.executableErr != nil {
		mgr.binary = newBinaryWatch(cfg.Executable, cfg.Version, cfg.executableErr)
	}
	return mgr, nil
}

// daemonServer is the HTTP server that serves srv, not started.
func daemonServer(srv *Server, mgr *Manager) *http.Server {
	httpSrv := &http.Server{
		Handler:           log.Requests(srv, &mgr.mu),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          stdlog.New(httpErrors{}, "", 0),
	}
	closeUnasked(httpSrv)
	// Event streams never go idle on their own; end them so Shutdown can
	// finish. Browsers reconnect to the next service. A Terminal command lives
	// as long as its request, and a test of the alerts waits for its address.
	httpSrv.RegisterOnShutdown(mgr.DropSubscribers)
	httpSrv.RegisterOnShutdown(mgr.features.stop)
	return httpSrv
}

// serveUntilStopped waits for what ends the service: a signal, a restart that
// Settings asked for, or a server that failed. It returns errRestart for the
// second and the server's error for the third.
func serveUntilStopped(mgr *Manager, signals <-chan os.Signal, serveErr <-chan error) error {
	for {
		select {
		case <-mgr.restartRequests():
			if stopForRestart(mgr) {
				return errRestart
			}
		case sig := <-signals:
			if sig == syscall.SIGHUP {
				log.Info("uam web ignoring SIGHUP")
				continue
			}
			log.Info("uam web stopping", "signal", sig.String())
			return nil
		case err := <-serveErr:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			log.Error("uam web server failed", "error", err)
			return fmt.Errorf("serve: %w", err)
		}
	}
}

// stopForRestart stops mgr for the restart that was asked for, and reports
// whether it did: one that has to wait is asked for again later.
func stopForRestart(mgr *Manager) bool {
	// Decided under the manager's lock: no Task starts in between.
	ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	stopped, err := mgr.shutdownForRestart(ctx, mgr.binary.forced())
	cancel()
	if !stopped {
		mgr.binary.postpone()
		return false
	}
	if err != nil {
		log.Warn("uam web manager shutdown", "error", err)
	}
	log.Info("uam web stopping to restart")
	return true
}
