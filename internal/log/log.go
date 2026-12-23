package log

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync"
	"syscall"
	"time"
)

const (
	maxLogSize = int64(5 << 20)
	maxBackups = 3
	logName    = "uam.log"
)

var current *slog.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))

type rotatingFile struct {
	mu   sync.Mutex
	path string
	file *os.File
}

func Init() (io.Closer, error) {
	dir := cacheDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, logName)
	w, err := openRotatingFile(path)
	if err != nil {
		return nil, err
	}
	current = newLogger(w)
	current.Info("logger initialized", "path", path)
	return w, nil
}

func openRotatingFile(path string) (*rotatingFile, error) {
	unlock, err := lockLog(path)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := rotateIfNeeded(path); err != nil {
		return nil, err
	}
	f, err := openPrivateLog(path)
	if err != nil {
		return nil, err
	}
	return &rotatingFile{path: path, file: f}, nil
}

// The lock file must retain its inode while the active log and backups rotate.
func lockLog(path string) (func(), error) {
	f, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- UAM intentionally writes its own cache log lock path.
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		_ = f.Close()
		return nil, err
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, nil
}

func openLogFile(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600) // #nosec G304 -- UAM intentionally writes its own cache log path.
}

// Open the active log and check its backups before installing the handle.
func openPrivateLog(path string) (*os.File, error) {
	f, err := openLogFile(path)
	if err != nil {
		return nil, err
	}
	if err := enforcePrivateLogModes(path); err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

func (w *rotatingFile) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return 0, os.ErrClosed
	}
	unlock, err := lockLog(w.path)
	if err != nil {
		return 0, err
	}
	defer unlock()
	info, err := w.file.Stat()
	if err != nil {
		return 0, err
	}
	active, err := os.Stat(w.path)
	if err != nil && !os.IsNotExist(err) {
		return 0, err
	}
	if os.IsNotExist(err) || !os.SameFile(info, active) {
		f, err := openLogFile(w.path)
		if err != nil {
			return 0, err
		}
		_ = w.file.Close()
		w.file = f
		info, err = f.Stat()
		if err != nil {
			return 0, err
		}
	}
	if info.Size() > 0 && info.Size()+int64(len(p)) > maxLogSize {
		// Keep the old handle until its replacement is ready. On failure
		// the next write can retry rotation or detect a renamed file above.
		if err := rotateLogs(w.path); err != nil {
			return 0, err
		}
		f, err := openPrivateLog(w.path)
		if err != nil {
			return 0, err
		}
		old := w.file
		w.file = f
		if err := old.Close(); err != nil {
			return 0, err
		}
	}
	return w.file.Write(p)
}

func (w *rotatingFile) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

// UseStderr installs the non-file fallback used when Init cannot create or
// open the cache log. The caller remains responsible for printing the single
// initialization warning that explains why the fallback was selected.
func UseStderr(w io.Writer) {
	if w == nil {
		w = os.Stderr
	}
	current = newLogger(w)
}

func newLogger(w io.Writer) *slog.Logger {
	level := slog.LevelInfo
	if os.Getenv("UAM_DEBUG") != "" {
		level = slog.LevelDebug
	}
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level}))
}

func rotateIfNeeded(path string) error {
	info, err := os.Stat(path)
	if os.IsNotExist(err) {
		return enforcePrivateLogModes(path)
	}
	if err != nil {
		return err
	}
	if info.Size() < maxLogSize {
		return enforcePrivateLogModes(path)
	}
	return rotateLogs(path)
}

func rotateLogs(path string) error {
	if err := os.Remove(path + ".3"); err != nil && !os.IsNotExist(err) {
		return err
	}
	for i := maxBackups - 1; i >= 1; i-- {
		oldPath := path + "." + string(rune('0'+i))
		newPath := path + "." + string(rune('1'+i))
		if err := os.Rename(oldPath, newPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if err := os.Rename(path, path+".1"); err != nil && !os.IsNotExist(err) {
		return err
	}
	return enforcePrivateLogModes(path)
}

func enforcePrivateLogModes(path string) error {
	for i := 0; i <= maxBackups; i++ {
		candidate := path
		if i > 0 {
			candidate += "." + string(rune('0'+i))
		}
		if err := os.Chmod(candidate, 0o600); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func L() *slog.Logger { return current }

// SetLogger swaps the package logger and returns the previous one, so callers
// (chiefly tests) can install a capturing handler and restore it afterwards.
func SetLogger(l *slog.Logger) *slog.Logger {
	prev := current
	if l != nil {
		current = l
	}
	return prev
}

func Debug(msg string, args ...any) { current.Debug(msg, args...) }
func Info(msg string, args ...any)  { current.Info(msg, args...) }
func Warn(msg string, args ...any)  { current.Warn(msg, args...) }
func Error(msg string, args ...any) { current.Error(msg, args...) }

// Recover, deferred first thing in a background goroutine, logs a panic there
// with its stack and ends only that goroutine, so the daemon and every other
// session keep running: `defer log.Recover("what", &m.mu)`. locks are the
// mutexes the goroutine's code may hold without a deferred unlock; one still
// held after the panic would hang every later caller, so the process exits
// instead, as an unrecovered panic would have.
func Recover(what string, locks ...Lock) {
	if r := recover(); r != nil {
		current.Error("background goroutine panicked", "goroutine", what, "panic", fmt.Sprint(r), "stack", string(debug.Stack()))
		checkLocks(what, r, locks)
	}
}

// Lock is a mutex a recovered panic may have left held.
type Lock interface {
	TryLock() bool
	Unlock()
}

// exit and lockWait are replaced by tests.
var (
	exit     = os.Exit
	lockWait = 10 * time.Second
)

// checkLocks waits up to lockWait for each lock to be free and exits the
// process when one is not.
func checkLocks(what string, r any, locks []Lock) {
	deadline := time.Now().Add(lockWait)
	for _, l := range locks {
		for !l.TryLock() {
			if time.Now().After(deadline) {
				current.Error("a lock was left held after a panic; exiting so the service can be restarted", "goroutine", what, "panic", fmt.Sprint(r))
				exit(1)
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		l.Unlock()
	}
}

// superviseWait is the first pause before a panicked loop runs again; each
// further panic doubles it up to superviseMaxWait.
var superviseWait, superviseMaxWait = time.Second, time.Minute

// Supervise runs fn, a long-running loop, until it returns or ctx ends. A
// panic in fn is handled as Recover does and fn runs again after a backoff,
// so a loop the service depends on is never left stopped.
func Supervise(ctx context.Context, what string, fn func(), locks ...Lock) {
	wait := superviseWait
	for panicked(what, fn, locks) && ctx.Err() == nil {
		current.Warn("restarting background goroutine after a panic", "goroutine", what, "in", wait.String())
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
		wait = min(wait*2, superviseMaxWait)
	}
}

// Requests wraps an HTTP handler so a panic in a request is handled as
// Recover handles one in a background goroutine: it is logged with its stack
// and the process exits when one of locks was left held. With the locks free
// the request fails with a 500 when nothing was sent yet; otherwise its
// connection is dropped. http.ErrAbortHandler keeps its meaning: the
// connection is dropped without a log line. The record names the route next
// matched, not the path, which can carry a file key.
func Requests(next http.Handler, locks ...Lock) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		guarded := &guardedResponse{ResponseWriter: w}
		defer func() {
			p := recover()
			if p == nil {
				return
			}
			if p != http.ErrAbortHandler {
				current.Error("request handler panicked", "method", r.Method, "route", r.Pattern, "panic", fmt.Sprint(p), "stack", string(debug.Stack()))
			}
			checkLocks("http request", p, locks)
			if p == http.ErrAbortHandler || guarded.sent {
				panic(http.ErrAbortHandler)
			}
			http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		}()
		next.ServeHTTP(guarded, r)
	})
}

// guardedResponse records whether anything reached the client, so a panic
// handler knows if an error response can still be sent.
type guardedResponse struct {
	http.ResponseWriter
	sent bool
}

func (w *guardedResponse) WriteHeader(code int) {
	w.sent = true
	w.ResponseWriter.WriteHeader(code)
}

func (w *guardedResponse) Write(b []byte) (int, error) {
	w.sent = true
	return w.ResponseWriter.Write(b)
}

// Flush, FlushError and Hijack commit the response too, so they are seen
// here instead of being reached through Unwrap.
func (w *guardedResponse) Flush() { _ = w.FlushError() }

func (w *guardedResponse) FlushError() error {
	w.sent = true
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *guardedResponse) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	w.sent = w.sent || err == nil
	return conn, rw, err
}

// Unwrap lets http.ResponseController reach deadlines and full duplex.
func (w *guardedResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// panicked runs fn and reports whether it ended in a panic, logged by Recover.
func panicked(what string, fn func(), locks []Lock) (p bool) {
	p = true
	defer Recover(what, locks...)
	fn()
	return false
}

func cacheDir() string {
	if v := os.Getenv("UAM_CACHE_DIR"); v != "" {
		return v
	}
	if v := os.Getenv("XDG_CACHE_HOME"); v != "" {
		return filepath.Join(v, "uam")
	}
	if dir, err := os.UserCacheDir(); err == nil && dir != "" {
		return filepath.Join(dir, "uam")
	}
	return filepath.Join(".uam", "cache")
}
