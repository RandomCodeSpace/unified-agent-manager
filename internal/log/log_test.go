package log

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestLoggerRotationAcrossProcesses(t *testing.T) {
	for _, concurrent := range []bool{false, true} {
		t.Run(fmt.Sprintf("concurrent=%t", concurrent), func(t *testing.T) {
			dir := t.TempDir()
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			t.Cleanup(cancel)
			type writer struct {
				input  io.WriteCloser
				output *bufio.Scanner
			}
			var writers []writer
			for i := range 3 {
				cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestLogRotationProcess$")
				cmd.Env = append(os.Environ(), "UAM_LOG_TEST_PROCESS=1", "UAM_CACHE_DIR="+dir, fmt.Sprintf("UAM_LOG_TEST_WRITER=%d", i))
				input, err := cmd.StdinPipe()
				if err != nil {
					t.Fatal(err)
				}
				output, err := cmd.StdoutPipe()
				if err != nil {
					t.Fatal(err)
				}
				var stderr bytes.Buffer
				cmd.Stderr = &stderr
				if err := cmd.Start(); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					_ = input.Close()
					if err := cmd.Wait(); err != nil {
						t.Errorf("log writer: %v: %s", err, stderr.String())
					}
				})
				scanner := bufio.NewScanner(output)
				if !scanner.Scan() || scanner.Text() != "ready" {
					t.Fatal("writer failed to initialize")
				}
				writers = append(writers, writer{input, scanner})
			}
			ack := func(w writer) {
				t.Helper()
				if !w.output.Scan() || w.output.Text() != "written" {
					t.Fatal("writer failed to append")
				}
			}
			for range 5 {
				for _, w := range writers {
					if _, err := io.WriteString(w.input, "write\n"); err != nil {
						t.Fatal(err)
					}
					if !concurrent {
						ack(w)
					}
				}
				if concurrent {
					for _, w := range writers {
						ack(w)
					}
				}
			}
			for _, w := range writers {
				if err := w.input.Close(); err != nil {
					t.Fatal(err)
				}
			}
			var logs strings.Builder
			for i := range maxBackups + 1 {
				path := filepath.Join(dir, "uam.log")
				if i > 0 {
					path += fmt.Sprintf(".%d", i)
				}
				data, err := os.ReadFile(path)
				if os.IsNotExist(err) {
					continue
				}
				if err != nil {
					t.Fatal(err)
				}
				if len(data) > int(maxLogSize) {
					t.Errorf("%s size = %d, exceeds %d", path, len(data), maxLogSize)
				}
				logs.Write(data)
			}
			for i := range writers {
				for n := range 5 {
					marker := fmt.Sprintf("writer-%d-entry-%d:", i, n)
					if got := strings.Count(logs.String(), marker); got != 1 {
						t.Errorf("%s occurs %d times, want 1", marker, got)
					}
				}
			}
		})
	}
}

func TestLogRotationProcess(t *testing.T) {
	if os.Getenv("UAM_LOG_TEST_PROCESS") != "1" {
		return
	}
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := c.Close(); err != nil {
			t.Errorf("close logger: %v", err)
		}
	})
	w := c.(io.Writer)
	fmt.Println("ready")
	scanner := bufio.NewScanner(os.Stdin)
	for n := 0; scanner.Scan(); n++ {
		marker := fmt.Sprintf("writer-%s-entry-%d:", os.Getenv("UAM_LOG_TEST_WRITER"), n)
		if _, err := w.Write([]byte(marker + strings.Repeat("x", (512<<10)-len(marker)-1) + "\n")); err != nil {
			t.Fatal(err)
		}
		fmt.Println("written")
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestInitAndLogging(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", dir)
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	Debug("debug")
	Info("info")
	Warn("warn")
	Error("error")
	if L() == nil {
		t.Fatal("nil logger")
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "uam.log")); err != nil {
		t.Fatal(err)
	}
}

func TestLoggingKeepsUntrustedFieldsInOneJSONRecord(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", dir)
	previous := L()
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = c.Close()
		SetLogger(previous)
	})
	input := "deny\r\n{\"level\":\"INFO\",\"msg\":\"forged\"}\n"
	providerErr := fmt.Errorf("unsupported decision: %s", input)
	Warn("answer failed", "error", providerErr)
	data, err := os.ReadFile(filepath.Join(dir, "uam.log"))
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.Split(bytes.TrimSuffix(data, []byte("\n")), []byte("\n"))
	if len(lines) != 2 { // Initialization and the warning, with no injected record.
		t.Fatalf("got %d log records, want 2: %q", len(lines), data)
	}
	var entry map[string]any
	if err := json.Unmarshal(lines[1], &entry); err != nil {
		t.Fatalf("warning is not a JSON record: %v", err)
	}
	if entry["level"] != "WARN" || entry["msg"] != "answer failed" || entry["error"] != providerErr.Error() {
		t.Fatalf("warning fields changed: %#v", entry)
	}
}

// The stderr fallback uses the same JSON handler: control characters in
// untrusted values stay escaped inside the one record.
func TestStderrFallbackKeepsUntrustedFieldsInOneJSONRecord(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf bytes.Buffer
	UseStderr(&buf)
	input := "v\r\n{\"level\":\"ERROR\",\"msg\":\"forged\"}\n\x1b[2K "
	Info("web request", "path", input, "headers", map[string][]string{"X-Evil": {input}})
	record := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	if bytes.ContainsAny(record, "\r\n\x1b ") {
		t.Fatalf("raw control characters reached the log: %q", buf.Bytes())
	}
	var entry struct {
		Msg     string              `json:"msg"`
		Path    string              `json:"path"`
		Headers map[string][]string `json:"headers"`
	}
	if err := json.Unmarshal(record, &entry); err != nil {
		t.Fatalf("record is not one JSON object: %v", err)
	}
	if entry.Msg != "web request" || entry.Path != input || len(entry.Headers["X-Evil"]) != 1 || entry.Headers["X-Evil"][0] != input {
		t.Fatalf("record fields changed: %+v", entry)
	}
}

func TestInitError(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("UAM_CACHE_DIR", filepath.Join(file, "child"))
	if _, err := Init(); err == nil {
		t.Fatal("expected init error")
	}
}

func TestInitEnforcesPrivateLogPermissions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "uam.log")
	if err := os.WriteFile(path, []byte("old log\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("UAM_CACHE_DIR", dir)
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := c.Close(); err != nil {
			t.Errorf("close logger: %v", err)
		}
	})
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("uam.log mode = %o, want 600", got)
	}
}

func TestInitRotatesOversizedLogAndRetainsThreePrivateBackups(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "uam.log")
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, maxLogSize); err != nil {
		t.Fatal(err)
	}
	for i, body := range []string{"backup-one", "backup-two", "backup-three"} {
		if err := os.WriteFile(path+"."+string(rune('1'+i)), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("UAM_CACHE_DIR", dir)
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}

	wantBodies := map[string]string{
		path + ".2": "backup-one",
		path + ".3": "backup-two",
	}
	for _, candidate := range []string{path, path + ".1", path + ".2", path + ".3"} {
		info, err := os.Stat(candidate)
		if err != nil {
			t.Fatalf("stat %s: %v", candidate, err)
		}
		if got := info.Mode().Perm(); got != 0o600 {
			t.Fatalf("%s mode = %o, want 600", candidate, got)
		}
		if want, ok := wantBodies[candidate]; ok {
			got, err := os.ReadFile(candidate)
			if err != nil {
				t.Fatal(err)
			}
			if string(got) != want {
				t.Fatalf("%s = %q, want %q", candidate, got, want)
			}
		}
	}
	rotated, err := os.Stat(path + ".1")
	if err != nil {
		t.Fatal(err)
	}
	if rotated.Size() != maxLogSize {
		t.Fatalf("rotated size = %d, want %d", rotated.Size(), maxLogSize)
	}
}

func TestLoggerRotatesWhenActiveLogCrossesSizeLimit(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", dir)
	c, err := Init()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := c.Close(); err != nil {
			t.Errorf("close logger: %v", err)
		}
	})

	Info("fill", "data", strings.Repeat("x", int(maxLogSize-1024)))
	Info("after rotation", "marker", "new-log", "padding", strings.Repeat("y", 2048))

	rotated, err := os.ReadFile(filepath.Join(dir, "uam.log.1"))
	if err != nil {
		t.Fatalf("read rotated log: %v", err)
	}
	if !strings.Contains(string(rotated), "fill") {
		t.Fatal("rotated log does not contain the pre-limit entry")
	}
	current, err := os.ReadFile(filepath.Join(dir, "uam.log"))
	if err != nil {
		t.Fatalf("read current log: %v", err)
	}
	if !strings.Contains(string(current), "new-log") {
		t.Fatal("current log does not contain the post-rotation entry")
	}
}

func TestOpenLogRefusesUnusableBackup(t *testing.T) {
	dir := t.TempDir()
	if f, err := openPrivateLog(dir); err == nil {
		_ = f.Close()
		t.Fatal("opened a directory as the log")
	}
	path := filepath.Join(dir, "uam.log")
	// A loop prevents checking the backup's mode even when running as root.
	if err := os.Symlink("uam.log.1", path+".1"); err != nil {
		t.Fatal(err)
	}
	if f, err := openPrivateLog(path); err == nil {
		_ = f.Close()
		t.Fatal("opened log with inaccessible backup")
	}
	if err := os.Remove(path + ".1"); err != nil {
		t.Fatal(err)
	}
	f, err := openPrivateLog(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestRotationRetriesAfterBackupFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uam.log")
	w, err := openRotatingFile(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	if err := os.Truncate(path, maxLogSize); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path+".3", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".3/keep", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("blocked")); err == nil {
		t.Fatal("expected rotation to fail")
	}
	if err := os.Remove(path + ".3/keep"); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("recovered")); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "recovered" {
		t.Fatalf("active log = %d bytes, %v", len(got), err)
	}
}

func TestCacheDirFallbacks(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", "")
	t.Setenv("XDG_CACHE_HOME", dir)
	if got := cacheDir(); got != filepath.Join(dir, "uam") {
		t.Fatalf("%s", got)
	}
	t.Setenv("XDG_CACHE_HOME", "")
	t.Setenv("HOME", dir)
	home := filepath.Join(dir, ".cache", "uam")
	if runtime.GOOS == "darwin" {
		home = filepath.Join(dir, "Library", "Caches", "uam")
	}
	if got := cacheDir(); got != home {
		t.Fatalf("home cache dir = %s", got)
	}
	UseStderr(nil)
	Debug("stderr fallback debug path")
}

// A supervised loop that panics runs again after a doubling pause, and stops
// for good when it returns or its context ends.
func TestSuperviseRestartsAPanickedLoop(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf bytes.Buffer
	UseStderr(&buf)
	wait, maxWait := superviseWait, superviseMaxWait
	superviseWait, superviseMaxWait = time.Millisecond, 2*time.Millisecond
	t.Cleanup(func() { superviseWait, superviseMaxWait = wait, maxWait })

	runs := 0
	Supervise(context.Background(), "flaky loop", func() {
		runs++
		if runs <= 2 {
			panic("boom")
		}
	})
	if runs != 3 || strings.Count(buf.String(), "background goroutine panicked") != 2 || strings.Count(buf.String(), "restarting background goroutine") != 2 {
		t.Fatalf("runs=%d logs=%s", runs, buf.String())
	}

	ctx, cancel := context.WithCancel(context.Background())
	superviseWait = time.Hour
	runs = 0
	done := make(chan struct{})
	go func() {
		defer close(done)
		Supervise(ctx, "always panics", func() { runs++; panic("boom") })
	}()
	time.Sleep(10 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Supervise did not stop on cancel")
	}
	if runs != 1 {
		t.Fatalf("runs after cancel = %d", runs)
	}

	cancelled, stop := context.WithCancel(context.Background())
	stop()
	runs = 0
	Supervise(cancelled, "panics after stop", func() { runs++; panic("boom") })
	if runs != 1 {
		t.Fatalf("a loop that panics after its context ended ran %d times", runs)
	}
}

// A panic that leaves a probed mutex held exits the process; one that leaves
// it free restarts the loop and never exits.
func TestSuperviseExitsWhenAPanicLeavesALockHeld(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf bytes.Buffer
	UseStderr(&buf)
	wait, held, oldExit := superviseWait, lockWait, exit
	t.Cleanup(func() { superviseWait, lockWait, exit = wait, held, oldExit })
	superviseWait, lockWait = time.Millisecond, 30*time.Millisecond
	exits := 0
	exit = func(code int) {
		if code != 1 {
			t.Errorf("exit code %d", code)
		}
		exits++
	}

	var mu sync.Mutex
	runs := 0
	Supervise(context.Background(), "free lock", func() {
		runs++
		if runs == 1 {
			mu.Lock()
			defer mu.Unlock()
			panic("boom")
		}
	}, &mu)
	if runs != 2 || exits != 0 {
		t.Fatalf("free lock: runs=%d exits=%d", runs, exits)
	}

	runs = 0
	Supervise(context.Background(), "held lock", func() {
		runs++
		if runs == 1 {
			mu.Lock()
			panic("boom")
		}
	}, &mu)
	if exits != 1 || !strings.Contains(buf.String(), "a lock was left held after a panic") {
		t.Fatalf("held lock: exits=%d logs=%s", exits, buf.String())
	}
}

// A panicking background goroutine is logged with its stack and ends alone:
// the test process, standing in for the daemon, keeps running.
func TestRecoverLogsPanicAndKeepsProcess(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf bytes.Buffer
	UseStderr(&buf)
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer Recover("test loop")
		panic("boom")
	}()
	<-done
	Recover("no panic") // a goroutine that ends normally logs nothing
	var entry struct {
		Msg, Goroutine, Panic, Stack string
	}
	if err := json.Unmarshal(bytes.TrimSuffix(buf.Bytes(), []byte("\n")), &entry); err != nil {
		t.Fatalf("want one panic record, got %q: %v", buf.String(), err)
	}
	if entry.Msg != "background goroutine panicked" || entry.Goroutine != "test loop" || entry.Panic != "boom" || !strings.Contains(entry.Stack, "TestRecoverLogsPanicAndKeepsProcess") {
		t.Fatalf("panic record = %+v", entry)
	}
}

// The panic record names the request's route, not its path: a path can carry
// a file key.
func TestRequestsLogsTheRouteOfAPanic(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf lockedBuffer
	UseStderr(&buf)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /files/{key}/{path...}", func(http.ResponseWriter, *http.Request) { panic("boom") })
	handler := Requests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/early/abc123" {
			panic("boom")
		}
		mux.ServeHTTP(w, r)
	}))
	for _, target := range []string{"/files/abc123/report.html", "/early/abc123"} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, target, nil))
	}
	if got := buf.String(); strings.Contains(got, "abc123") || !strings.Contains(got, "GET /files/{key}/{path...}") || strings.Count(got, "request handler panicked") != 2 {
		t.Fatalf("panic records: %s", got)
	}
}

// A request panic with the locks free fails that request with a 500 when
// nothing was sent, drops the connection when something was, and leaves the
// process up; one that leaves a lock held exits, as a background one does.
func TestRequestsHandlesAPanicAsRecoverDoes(t *testing.T) {
	previous := L()
	t.Cleanup(func() { SetLogger(previous) })
	var buf lockedBuffer
	UseStderr(&buf)
	held, oldExit := lockWait, exit
	t.Cleanup(func() { lockWait, exit = held, oldExit })
	lockWait = 30 * time.Millisecond
	var exits atomic.Int32
	exit = func(int) { exits.Add(1) }

	var mu sync.Mutex
	srv := httptest.NewServer(Requests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/free":
			mu.Lock()
			defer mu.Unlock()
			panic("boom")
		case "/sent":
			_, _ = io.WriteString(w, "partial")
			_ = http.NewResponseController(w).Flush()
			panic("boom")
		case "/abort":
			panic(http.ErrAbortHandler)
		case "/held":
			mu.Lock()
			panic("boom")
		}
		_, _ = io.WriteString(w, "ok")
	}), &mu))
	t.Cleanup(srv.Close)
	get := func(path string) (*http.Response, error) {
		res, err := http.Get(srv.URL + path)
		if err == nil {
			_, err = io.ReadAll(res.Body)
			_ = res.Body.Close()
		}
		return res, err
	}

	if res, err := get("/free"); err != nil || res.StatusCode != http.StatusInternalServerError {
		t.Fatalf("free lock: %v, %v", res, err)
	}
	if !strings.Contains(buf.String(), "request handler panicked") || !strings.Contains(buf.String(), `"method":"GET"`) {
		t.Fatalf("panic not logged: %s", buf.String())
	}
	if _, err := get("/sent"); err == nil {
		t.Fatal("a response cut by a panic read as complete")
	}
	buf.Reset()
	if _, err := get("/abort"); err == nil || buf.Len() != 0 {
		t.Fatalf("abort: err=%v logs=%s", err, buf.String())
	}
	if res, err := get("/ok"); err != nil || res.StatusCode != http.StatusOK || exits.Load() != 0 {
		t.Fatalf("after panics: %v, %v, exits=%d", res, err, exits.Load())
	}
	_, _ = get("/held")
	if exits.Load() != 1 || !strings.Contains(buf.String(), "a lock was left held after a panic") {
		t.Fatalf("held lock: exits=%d logs=%s", exits.Load(), buf.String())
	}
}

// lockedBuffer is a log sink a server goroutine and the test share.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string { b.mu.Lock(); defer b.mu.Unlock(); return b.buf.String() }
func (b *lockedBuffer) Reset()         { b.mu.Lock(); b.buf.Reset(); b.mu.Unlock() }
func (b *lockedBuffer) Len() int       { b.mu.Lock(); defer b.mu.Unlock(); return b.buf.Len() }
