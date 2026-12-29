package browser

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// testCore stands for the service.
type testCore struct {
	mu                       sync.Mutex
	owner, server, noSandbox bool
	port                     int
	workdir                  string
	cards                    []string
	asked                    int                                // for a Thread, just before a call takes its session
	open                     int                                // cards on a Thread now
	goOn                     chan struct{}                      // presses the button of a card
	stops                    map[string]context.CancelCauseFunc // by Thread
	counts                   map[string]int
	refused                  error // the owner's browser, to a Thread
}

func (c *testCore) BrowserOn() bool         { c.mu.Lock(); defer c.mu.Unlock(); return c.owner }
func (c *testCore) ServerBrowserOn() bool   { c.mu.Lock(); defer c.mu.Unlock(); return c.server }
func (c *testCore) BrowserFor(string) error { c.mu.Lock(); defer c.mu.Unlock(); return c.refused }
func (c *testCore) ServerBrowserNoSandbox() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.noSandbox
}
func (c *testCore) BrowserPort() int  { c.mu.Lock(); defer c.mu.Unlock(); return c.port }
func (c *testCore) Count(name string) { c.mu.Lock(); defer c.mu.Unlock(); c.counts[name]++ }

func (c *testCore) Thread(id string) (feature.Thread, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.asked++
	return feature.Thread{ID: id, Workdir: c.workdir}, nil
}

func (c *testCore) StartTurnCall(ctx context.Context, id string) (context.Context, func(), error) {
	ctx, cancel := context.WithCancelCause(ctx)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stops[id] = cancel
	return ctx, func() { cancel(nil) }, nil
}

func (c *testCore) AskOwner(ctx context.Context, _, _, _, text, _ string) error {
	change := func(n int) { c.mu.Lock(); defer c.mu.Unlock(); c.open += n }
	change(1)
	defer change(-1)
	c.mu.Lock()
	c.cards = append(c.cards, text)
	c.mu.Unlock()
	select {
	case <-c.goOn:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *testCore) cardsNow() (open, all int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.open, len(c.cards)
}

// fakeCLI is a playwright-cli that logs what it is asked. Like the real one, it
// leaves a process with its arguments for each session, which here ends with the file
// of the session beside it. While the file ask is there, a connection waits for allow.
const fakeCLI = `#!/bin/sh
here=$(dirname "$0")
if [ "$1" = --version ]; then echo asked >> "$here/versions"; cat "$here/version"; exit; fi
name= verb=
for a; do case $a in -s=*) name=${a#-s=} ;; attach|open|tab-list|tab-new) verb=$a ;; esac; done
[ $verb = tab-list ] || echo "$*" >> "$here/log"
case $verb in
attach|open)
  trap 'echo "stopped $name" >> "$here/log"; exit 0' TERM
  env | grep ^PLAYWRIGHT_ | sort > "$here/env-$name"
  if [ -e "$here/ask" ]; then
    while [ ! -e "$here/allow" ]; do sleep 0.02; done
  fi
  if [ -e "$here/fail" ]; then cat "$here/fail"; exit 1; fi
  echo 'the page of the owner' > "$PLAYWRIGHT_MCP_OUTPUT_DIR/page.yml"
  : > "$here/session-$name"
  "$here/session" "$here/session-$name" "$@" >/dev/null 2>&1 & ;;
tab-list) [ ! -e "$here/deaf" ] && [ -e "$here/session-$name" ] ;;
esac
`

const fakeSession = `#!/bin/sh
while [ -e "$1" ]; do sleep 0.02; done
`

// fakeChrome writes its port in the profile, and ends at a signal.
const fakeChrome = `#!/bin/sh
if [ "$1" = --version ]; then echo 'Google Chrome 149.0.1'; exit; fi
here=$(dirname "$0")
if [ -e "$here/chrome-fails" ]; then cat "$here/chrome-fails" >&2; exit 1; fi
echo "$*" >> "$here/chromes"
for a; do case $a in --user-data-dir=*) printf '4567\n/devtools/browser/x' > "${a#*=}/DevToolsActivePort" ;; esac; done
trap 'echo ended >> "$here/chromes"; exit 0' TERM
while :; do sleep 0.02; done
`

type fixture struct {
	*Feature
	t    *testing.T
	core *testCore
	bin  string // the folder of the fake programs, with what they log
}

func newFixture(t *testing.T, port int) *fixture {
	t.Helper()
	bin := t.TempDir()
	core := &testCore{owner: true, server: true, port: port, workdir: t.TempDir(), goOn: make(chan struct{}), stops: map[string]context.CancelCauseFunc{}, counts: map[string]int{}}
	f := &fixture{New(core, filepath.Join(t.TempDir(), "browser")), t, core, bin}
	f.write(cliName, fakeCLI)
	f.write("session", fakeSession)
	f.write("chrome", fakeChrome)
	f.write("version", minCLI)
	f.find = func(name string) (string, error) { return exec.LookPath(filepath.Join(bin, name)) }
	f.findChrome = func() string { return filepath.Join(bin, "chrome") }
	t.Cleanup(func() {
		f.Stop()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		f.Wait(ctx)
		if left, _ := os.ReadDir(f.dir); len(left) > 0 || f.sessionsRun() > 0 || ctx.Err() != nil {
			t.Errorf("left after the stop: %v, %d sessions, %v", left, f.sessionsRun(), ctx.Err())
		}
	})
	return f
}

func (f *fixture) write(name, text string) {
	f.t.Helper()
	// Linux starts no program that is open for writing, also not when a process
	// that another test starts now has the open file too.
	syscall.ForkLock.RLock()
	defer syscall.ForkLock.RUnlock()
	path := filepath.Join(f.bin, name)
	if err := errors.Join(os.WriteFile(path+".new", []byte(text), 0o700), os.Rename(path+".new", path)); err != nil { // #nosec G306 -- a program.
		f.t.Fatal(err)
	}
}

// sessionsRun is how many processes of sessions run.
func (f *fixture) sessionsRun() (n int) {
	for _, id := range []string{threadA, threadB} {
		for _, owner := range []bool{true, false} {
			n += len(processes(configArg + filepath.Join(f.dir, key{id, owner}.name(), configName)))
		}
	}
	return n
}

func (f *fixture) remove(name string) { _ = os.Remove(filepath.Join(f.bin, name)) }

func (f *fixture) read(name string) string {
	text, _ := os.ReadFile(filepath.Join(f.bin, name))
	return string(text)
}

const (
	threadA = "aaaaaaaa-0000-4000-8000-000000000000"
	threadB = "bbbbbbbb-0000-4000-8000-000000000000"
)

func (f *fixture) use(id, browser string) agentapi.HostToolResult {
	args, _ := json.Marshal(map[string]string{"browser": browser})
	return f.Call(context.Background(), Offer{Owner: true, Server: true}, id, agentapi.HostToolCall{Name: ToolName, TaskID: id, CallID: "call", Arguments: args})
}

// start is use in the background.
func (f *fixture) start(id, browser string) <-chan agentapi.HostToolResult {
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- f.use(id, browser) }()
	return done
}

func (f *fixture) must(res agentapi.HostToolResult, failed bool, words ...string) {
	f.t.Helper()
	if res.Failed != failed || slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(res.Text, w) }) {
		f.t.Fatalf("failed %v: %s\nwant failed %v with %q", res.Failed, res.Text, failed, words)
	}
}

func (f *fixture) result(done <-chan agentapi.HostToolResult) agentapi.HostToolResult {
	f.t.Helper()
	select {
	case res := <-done:
		return res
	case <-time.After(20 * time.Second):
		f.t.Fatal("the call did not return")
		return agentapi.HostToolResult{}
	}
}

func (f *fixture) until(what string, is func() bool) {
	f.t.Helper()
	for end := time.Now().Add(20 * time.Second); !is(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			f.t.Fatalf("no %s\n%s", what, f.read("log"))
		}
	}
}

// http answers a request to a route of the feature.
func (f *fixture) http(method, path string) status {
	f.t.Helper()
	mux := http.NewServeMux()
	f.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(method, path, http.NoBody))
	var s status
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
			f.t.Fatal(err)
		}
	} else if w.Code != http.StatusNoContent {
		f.t.Fatalf("%s %s = %d %s", method, path, w.Code, w.Body)
	}
	return s
}

// port listens like a browser that answers /json/version with code and body.
func port(t *testing.T, code int, body string) int {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(s.Close)
	return s.Listener.Addr().(*net.TCPAddr).Port
}

// asks is a browser with the switch in its settings, and quiet one that was
// started with a port. The latter names an address on the owner's computer.
func asks(t *testing.T) int { return port(t, http.StatusNotFound, "") }

func quiet(t *testing.T) int {
	return port(t, http.StatusOK, `{"webSocketDebuggerUrl":"ws://localhost:9229/devtools/browser/12-ab"}`)
}
