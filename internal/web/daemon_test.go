package web

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// lockedBuffer collects log records written from the service's goroutines.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// shutdownFails is a provider that stops but reports a shutdown failure.
type shutdownFails struct{ *agenttest.Provider }

func (p shutdownFails) Shutdown(ctx context.Context) error {
	_ = p.Provider.Shutdown(ctx)
	return errors.New("provider did not stop cleanly")
}

// ownerOnlyDir returns a fresh 0700 directory: t.TempDir creates it 0777
// minus the umask, which ReadRunning refuses.
func ownerOnlyDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	noErr(t, os.Chmod(dir, 0o700))
	return dir
}

// serveDaemon runs the service in this process until the test stops it, and
// returns once it reported ready. Signals to this process are safe only from
// then on: the service registers for them just before it reports ready.
func serveDaemon(t *testing.T, cfg DaemonConfig) (dir string, done <-chan error, logs *lockedBuffer) {
	t.Helper()
	dir = ownerOnlyDir(t)
	t.Setenv("UAM_SESSION_DIR", dir)
	t.Setenv("UAM_CONFIG_DIR", t.TempDir())
	// The service counts the usage of the tools in the home folder: with the
	// developer's own it writes to the settings folder all through a test.
	t.Setenv("HOME", t.TempDir())
	logs = &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	r, w, err := os.Pipe()
	noErr(t, err)
	t.Cleanup(func() { _ = r.Close(); _ = w.Close() })
	result := make(chan error, 1)
	go func() { result <- runDaemon(cfg, w) }()
	ready := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(r).ReadString('\n'); ready <- line }()
	select {
	case line := <-ready:
		if line != "ok\n" {
			t.Fatalf("readiness report = %q", line)
		}
	case err := <-result:
		t.Fatalf("service ended before it was ready: %v", err)
	case <-time.After(30 * time.Second):
		t.Fatal("service did not report ready")
	}
	return dir, result, logs
}

// stopDaemon stops the service with Stop and returns runDaemon's result.
func stopDaemon(t *testing.T, dir string, done <-chan error) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if running, err := Stop(ctx, dir); !running || err != nil {
		t.Fatalf("Stop = %v, %v; want a stopped service", running, err)
	}
	select {
	case err := <-done:
		return err
	case <-time.After(20 * time.Second):
		t.Fatal("service did not return after Stop")
		return nil
	}
}

// daemonClient opens a fresh connection per request, so a stopped service
// cannot answer from a pooled one.
var daemonClient = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}

func getAuth(url string) (int, string, error) {
	resp, err := daemonClient.Get(url + "api/auth")
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(body)), err
}

// The service publishes web.json and holds the single-instance lock while it
// serves with the owner's token, ignores SIGHUP (a closing terminal), and on
// SIGTERM from Stop stops serving, removes web.json, releases the lock and
// shuts its providers down.
func TestDaemonServesUntilStopped(t *testing.T) {
	prov := agenttest.NewProvider("fake", allCaps)
	dir, done, logs := serveDaemon(t, DaemonConfig{
		Listen: "127.0.0.1:0", PublicOrigins: []string{"https://UAM.example.com/"}, LogHeaders: true,
		Providers: []agentapi.Provider{prov}, Version: "test",
	})
	stopped := false
	t.Cleanup(func() {
		if !stopped {
			_, _ = Stop(context.Background(), dir)
		}
	})

	st, running := ReadRunning(dir)
	if !running || st.PID != os.Getpid() || strings.HasSuffix(st.Listen, ":0") || !strings.HasPrefix(st.Listen, "127.0.0.1:") {
		t.Fatalf("published state = %+v, %v", st, running)
	}
	if !slices.Equal(st.PublicOrigins, []string{"https://uam.example.com"}) || !st.LogHeaders || st.Version != "test" || st.LegacyNoAuth {
		t.Fatalf("published settings = %+v", st)
	}
	token, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	if data, err := os.ReadFile(statePath(dir)); err != nil || strings.Contains(string(data), token) {
		t.Fatalf("web.json = %q, %v; it must not hold the access token", data, err)
	}
	if code, body, err := getAuth(st.URL()); err != nil || code != http.StatusOK || body != `{"authenticated":false,"required":true}` {
		t.Fatalf("/api/auth = %d %q, %v", code, body, err)
	}
	login, err := http.NewRequest(http.MethodPost, st.URL()+"api/login", strings.NewReader(`{"token":"`+token+`"}`))
	noErr(t, err)
	login.Header.Set("Content-Type", "application/json")
	resp, err := daemonClient.Do(login)
	noErr(t, err)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || len(resp.Cookies()) != 2 {
		t.Fatalf("login with the token file's token = %d", resp.StatusCode)
	}

	// A second service refuses while this one holds the lock.
	if err := runDaemon(DaemonConfig{Listen: "127.0.0.1:0"}, nil); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second service = %v, want already running", err)
	}
	if again, ok := ReadRunning(dir); !ok || again.PID != st.PID || again.Listen != st.Listen {
		t.Fatalf("refused second service changed the state: %+v, %v", again, ok)
	}

	noErr(t, syscall.Kill(os.Getpid(), syscall.SIGHUP))
	waitUntil(t, "SIGHUP to be ignored", func() bool { return strings.Contains(logs.String(), "uam web ignoring SIGHUP") })
	select {
	case err := <-done:
		t.Fatalf("SIGHUP stopped the service: %v", err)
	default:
	}
	if code, _, err := getAuth(st.URL()); err != nil || code != http.StatusOK {
		t.Fatalf("after SIGHUP /api/auth = %d, %v", code, err)
	}

	stopped = true
	if err := stopDaemon(t, dir, done); err != nil {
		t.Fatalf("service result = %v", err)
	}
	if _, err := os.Stat(statePath(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("web.json after stop: %v", err)
	}
	if _, running := ReadRunning(dir); running || !lockFree(dir) {
		t.Fatal("a stopped service still looks running or holds the lock")
	}
	if prov.ShutdownCalls() != 1 {
		t.Fatalf("provider shutdown calls = %d", prov.ShutdownCalls())
	}
	if _, _, err := getAuth(st.URL()); err == nil {
		t.Fatal("the service still answers after stop")
	}
	if out := logs.String(); !strings.Contains(out, "uam web stopping") || !strings.Contains(out, "signal=terminated") || !strings.Contains(out, "uam web stopped") {
		t.Fatalf("stop was not logged: %q", out)
	}
}

// A provider that fails to shut down is logged; the service still stops
// cleanly and leaves no running state.
// The start tells its launcher of each step of an import, and then that it is ready.
func TestDaemonReportsAnImport(t *testing.T) {
	before := workingEvery
	workingEvery = 0
	t.Cleanup(func() { workingEvery = before })
	dir, config := ownerOnlyDir(t), t.TempDir()
	t.Setenv("UAM_SESSION_DIR", dir)
	t.Setenv("UAM_CONFIG_DIR", config)
	t.Setenv("HOME", t.TempDir())
	noErr(t, os.WriteFile(filepath.Join(config, store.LegacyName), []byte(`{"schema_version":4,"sessions":{}}`), 0o600))
	r, w, err := os.Pipe()
	noErr(t, err)
	t.Cleanup(func() { _ = r.Close(); _ = w.Close() })
	done := make(chan error, 1)
	go func() {
		done <- runDaemon(DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}}, w)
	}()
	noErr(t, r.SetReadDeadline(time.Now().Add(30*time.Second)))
	steps := 0
	for in := bufio.NewScanner(r); in.Scan() && in.Text() != "ok"; steps++ {
		if in.Text() != readyWorking {
			t.Fatalf("report %q", in.Text())
		}
	}
	if steps < 5 {
		t.Errorf("%d steps", steps)
	}
	noErr(t, stopDaemon(t, dir, done))
}

func TestDaemonStopsDespiteAProviderShutdownFailure(t *testing.T) {
	prov := shutdownFails{agenttest.NewProvider("fake", allCaps)}
	dir, done, logs := serveDaemon(t, DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{prov}})
	if err := stopDaemon(t, dir, done); err != nil {
		t.Fatalf("service result = %v", err)
	}
	if prov.ShutdownCalls() != 1 {
		t.Fatalf("provider shutdown calls = %d", prov.ShutdownCalls())
	}
	if out := logs.String(); !strings.Contains(out, "uam web manager shutdown") || !strings.Contains(out, "provider did not stop cleanly") {
		t.Fatalf("shutdown failure was not logged: %q", out)
	}
	if _, running := ReadRunning(dir); running || !lockFree(dir) {
		t.Fatal("the service left running state behind")
	}
}

// The service refuses to start without a usable runtime directory and lock,
// and a refusal publishes nothing.
func TestDaemonStartupRefusals(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(t *testing.T, dir string) string // returns UAM_SESSION_DIR
		want  string
	}{
		{"runtime dir is a file", func(t *testing.T, dir string) string {
			file := filepath.Join(dir, "file")
			noErr(t, os.WriteFile(file, []byte("x"), 0o600))
			return file
		}, "not a directory"},
		{"lock is not a file", func(t *testing.T, dir string) string {
			noErr(t, os.Mkdir(filepath.Join(dir, lockFileName), 0o700))
			return dir
		}, "open web lock"},
		{"lock is held", func(t *testing.T, dir string) string {
			lock, err := lockDaemon(dir)
			noErr(t, err)
			t.Cleanup(func() { _ = lock.Close() })
			return dir
		}, "uam web is already running"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := ownerOnlyDir(t)
			runtimeDir := tc.setup(t, dir)
			t.Setenv("UAM_SESSION_DIR", runtimeDir)
			t.Setenv("UAM_CONFIG_DIR", t.TempDir())
			prov := agenttest.NewProvider("fake", allCaps)
			if err := runDaemon(DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{prov}}, nil); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("startup = %v, want %q", err, tc.want)
			}
			if runtimeDir == dir && lockFree(dir) {
				t.Fatal("the lock reads as free")
			}
			if _, err := os.Stat(statePath(dir)); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("refused start published web.json: %v", err)
			}
			if prov.ShutdownCalls() != 0 {
				t.Fatal("refused start ran the providers")
			}
		})
	}
}

// ReadRunning trusts web.json only when it parses and names a live process
// with a known, matching start identity.
func TestReadRunningRefusesUnusableState(t *testing.T) {
	t.Parallel()
	start := daemonruntime.ProcStartTime(os.Getpid())
	if start == 0 {
		t.Skip("process start identity is unavailable")
	}
	self := DaemonState{PID: os.Getpid(), StartTime: start, Listen: "127.0.0.1:8260", Version: "test"}
	pid, startTime := strconv.Itoa(self.PID), strconv.FormatInt(start, 10)
	for _, tc := range []struct {
		name, data string
		running    bool
	}{
		{"live", `{"pid":` + pid + `,"start_time":` + startTime + `,"listen":"127.0.0.1:8260","version":"test"}`, true},
		{"corrupt", `{"pid":`, false},
		{"no pid", `{"pid":0,"start_time":` + startTime + `,"listen":"127.0.0.1:8260"}`, false},
		{"unknown start identity", `{"pid":` + pid + `,"listen":"127.0.0.1:8260"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := ownerOnlyDir(t)
			noErr(t, os.WriteFile(statePath(dir), []byte(tc.data), 0o600))
			st, running := ReadRunning(dir)
			want := DaemonState{}
			if tc.running {
				want = self
			}
			if running != tc.running || !reflect.DeepEqual(st, want) {
				t.Fatalf("ReadRunning = %+v, %v; want %+v, %v", st, running, want, tc.running)
			}
		})
	}
	missing := filepath.Join(ownerOnlyDir(t), "missing")
	if err := writeStateFile(missing, self); err == nil {
		t.Fatal("web.json was published into a missing directory")
	}
	if _, err := os.Stat(missing); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("publishing created the runtime directory: %v", err)
	}
}

// Stop gives up when its caller does: a service that holds the lock but has
// not exited yet is reported as running, with the caller's error.
func TestStopReturnsWhenTheCallerGivesUp(t *testing.T) {
	t.Parallel()
	start := daemonruntime.ProcStartTime(os.Getpid())
	if start == 0 {
		t.Skip("process start identity is unavailable")
	}
	dir := ownerOnlyDir(t)
	lock, err := lockDaemon(dir)
	noErr(t, err)
	defer func() { _ = lock.Close() }()
	if _, err := lockDaemon(dir); err == nil || err.Error() != "uam web is already running" {
		t.Fatalf("second lock = %v, want already running", err)
	}
	// This process stands in for the service: web.json names it and it
	// absorbs the SIGTERM that Stop sends.
	terms := make(chan os.Signal, 1)
	signal.Notify(terms, syscall.SIGTERM)
	defer signal.Stop(terms)
	noErr(t, writeStateFile(dir, DaemonState{PID: os.Getpid(), StartTime: start, Listen: "127.0.0.1:8260"}))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if running, err := Stop(ctx, dir); !running || !errors.Is(err, context.Canceled) {
		t.Fatalf("Stop = %v, %v; want running with the caller's error", running, err)
	}
	select {
	case <-terms:
	case <-time.After(10 * time.Second):
		t.Fatal("Stop did not signal the service")
	}
	if _, running := ReadRunning(dir); !running {
		t.Fatal("an unfinished stop removed the service's state")
	}
}

// folderFiles reads every file under dir, so a test can prove none changed. It
// leaves out the memory that the readers of the usage database share: a running
// service changes it when it only reads.
func folderFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	files := map[string]string{}
	noErr(t, filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasSuffix(path, ".db-shm") {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		files[path] = info.ModTime().String() + " " + string(data)
		return err
	}))
	return files
}

// A second service with another runtime folder is refused while the first one
// uses the settings folder: it names the problem and the next step and changes
// no file.
func TestDaemonRefusesASettingsFolderInUse(t *testing.T) {
	setFolderLockWait(t, 100*time.Millisecond)
	dir, done, _ := serveDaemon(t, DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}})
	config := filepath.Dir(TokenPath())
	before := folderFiles(t, config)

	second := ownerOnlyDir(t)
	t.Setenv("UAM_SESSION_DIR", second)
	prov := agenttest.NewProvider("fake", allCaps)
	err := runDaemon(DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{prov}}, nil)
	pid := strconv.Itoa(os.Getpid())
	for _, want := range []string{"another UAM service (process " + pid + ")", "settings folder " + config, "kill " + pid, "UAM_CONFIG_DIR"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("second service = %v, want it to say %q", err, want)
		}
	}
	if strings.Contains(err.Error(), "\n") {
		t.Fatalf("the readiness report takes one line, got %q", err)
	}
	if after := folderFiles(t, config); !maps.Equal(after, before) {
		t.Fatalf("a refused service changed the settings folder:\n%v\n%v", before, after)
	}
	if _, running := ReadRunning(second); running || !lockFree(second) || prov.ShutdownCalls() != 0 {
		t.Fatal("a refused service left running state behind or used its providers")
	}
	noErr(t, stopDaemon(t, dir, done))
}

// The settings folder's lock is the kernel's: a lock file a crashed service
// left does not hold the next one back, and a start waits for a service that
// is ending.
func TestDaemonTakesTheSettingsFolderOver(t *testing.T) {
	config := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(config, folderLockName), []byte("4242\n"), 0o600))
	setFolderLockWait(t, 0)
	first, err := lockFolder(config)
	if err != nil {
		t.Fatalf("a lock file nobody holds refused the start: %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(config, folderLockName)); err != nil || string(data) != strconv.Itoa(os.Getpid())+"\n" {
		t.Fatalf("lock file = %q, %v; want this process", data, err)
	}
	setFolderLockWait(t, 30*time.Second)
	go func() { time.Sleep(150 * time.Millisecond); _ = first.Close() }()
	second, err := lockFolder(config)
	if err != nil {
		t.Fatalf("a start did not wait for the ending service: %v", err)
	}
	// Held by a service that has not named itself yet.
	noErr(t, second.Truncate(0))
	setFolderLockWait(t, 0)
	if _, err := lockFolder(config); err == nil || !strings.Contains(err.Error(), "another UAM service uses the settings folder "+config) {
		t.Fatalf("held, unnamed lock = %v", err)
	}
	noErr(t, second.Close())
	noErr(t, os.Remove(filepath.Join(config, folderLockName)))
	noErr(t, os.Mkdir(filepath.Join(config, folderLockName), 0o700))
	if _, err := lockFolder(config); err == nil || !strings.Contains(err.Error(), "lock the settings folder") {
		t.Fatalf("unusable lock file = %v", err)
	}
}

func setFolderLockWait(t *testing.T, d time.Duration) {
	t.Helper()
	previous := folderLockWait
	folderLockWait = d
	t.Cleanup(func() { folderLockWait = previous })
}

// The port is taken before anything is written: a start on a taken port
// leaves the saved Threads and a restore waiting to be applied as they are.
func TestDaemonTakesThePortBeforeItWrites(t *testing.T) {
	config := t.TempDir()
	t.Setenv("UAM_SESSION_DIR", ownerOnlyDir(t))
	t.Setenv("UAM_CONFIG_DIR", config)
	_, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	st, err := store.Open(store.DefaultPath())
	noErr(t, err)
	defer func() { _ = st.Close() }()
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.PutSession("fake:t1", store.SessionRecord{ID: "t1", Agent: "fake", Workdir: t.TempDir(), Surface: store.SurfaceWeb, Web: &store.WebState{Turn: StateWorking}})
		return nil
	}))
	staged := filepath.Join(config, backup.DirName, backup.StagingName)
	noErr(t, os.MkdirAll(filepath.Join(staged, "uam"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(staged, "uam", "sessions.json"), []byte(`{"schema_version":4}`), 0o600))
	noErr(t, backup.WritePlan(staged, backup.Plan{Replace: []string{"sessions.json"}, Included: []string{"sessions.json"}}))
	before := folderFiles(t, config)

	busyPort, err := net.Listen("tcp4", "127.0.0.1:0")
	noErr(t, err)
	defer func() { _ = busyPort.Close() }()
	if err := runDaemon(DaemonConfig{Listen: busyPort.Addr().String(), Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}}, nil); err == nil || err.Error() != portInUse(busyPort.Addr().String()).Error() {
		t.Fatalf("start on a taken port = %v", err)
	}
	after := folderFiles(t, config)
	delete(after, filepath.Join(config, folderLockName))
	if !maps.Equal(after, before) {
		t.Fatalf("a start on a taken port changed the settings folder:\n%v\n%v", before, after)
	}
}

// A start on a used port names the command that takes the next one.
func TestPortInUseNamesTheNextPort(t *testing.T) {
	for listen, want := range map[string]string{
		"127.0.0.1:8260": "uam web --listen 127.0.0.1:8261",
		"[::1]:8260":     "uam web --listen [::1]:8261",
		"0.0.0.0:65535":  "uam web --listen 0.0.0.0:8261",
	} {
		if err := portInUse(listen); !strings.Contains(err.Error(), "listen on "+listen+": another program uses this port") || !strings.HasSuffix(err.Error(), want) {
			t.Errorf("portInUse(%s) = %q, want %q", listen, err, want)
		}
	}
}

// pipes is a listener whose connections are in memory, so they run on the
// clock of a synctest bubble.
type pipes struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func (p *pipes) Accept() (net.Conn, error) {
	select {
	case c := <-p.conns:
		return c, nil
	case <-p.closed:
		return nil, net.ErrClosed
	}
}

func (p *pipes) Close() error { p.once.Do(func() { close(p.closed) }); return nil }

func (p *pipes) Addr() net.Addr { return &net.UnixAddr{Name: "pipe"} }

func (p *pipes) dial() net.Conn {
	client, server := net.Pipe()
	p.conns <- server
	return client
}

// The stop does not wait for a connection that a browser opened ahead, but
// does for a request that is being answered.
func TestStopClosesConnectionsWithoutARequest(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		const work = 2 * time.Second
		srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(work)
			_, _ = io.WriteString(w, "done")
		})}
		closeUnasked(srv)
		ln := &pipes{conns: make(chan net.Conn), closed: make(chan struct{})}
		served := make(chan error, 1)
		go func() { served <- srv.Serve(ln) }()

		ahead, asked := ln.dial(), ln.dial()
		answer := make(chan string, 1)
		go func() {
			_, _ = io.WriteString(asked, "GET / HTTP/1.1\r\nHost: x\r\n\r\n")
			data, _ := io.ReadAll(asked)
			answer <- string(data)
		}()
		synctest.Wait()

		started := time.Now()
		noErr(t, srv.Shutdown(t.Context()))
		if took := time.Since(started); took < work || took > work+time.Second {
			t.Errorf("the stop took %v, want the %v of the request", took, work)
		}
		if n, err := ahead.Read(make([]byte, 1)); n != 0 || !errors.Is(err, io.EOF) {
			t.Errorf("the unused connection read %d bytes, %v; want its end", n, err)
		}
		if got := <-answer; !strings.HasSuffix(got, "done") {
			t.Errorf("the request got %q", got)
		}
		if err := <-served; !errors.Is(err, http.ErrServerClosed) {
			t.Errorf("Serve = %v", err)
		}
	})
}
