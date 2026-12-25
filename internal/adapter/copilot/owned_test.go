package copilot

import (
	"context"
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// hungRuntime is a CLI that never answers a read of a session, nor of its
// journal: each one ends when it is given up. reads has each read as it starts.
type hungRuntime struct {
	*fakeClient
	reads chan string
}

func (r hungRuntime) hang(ctx context.Context, s *fakeSession, read string) error {
	r.reads <- read
	<-ctx.Done()
	time.Sleep(time.Millisecond) // the read ends a moment after
	s.mu.Lock()
	defer s.mu.Unlock()
	s.toolCalls = append(s.toolCalls, read+" given up")
	return ctx.Err()
}

func (r hungRuntime) ReadEvents(ctx context.Context, _ *rpc.SessionsReadPersistedEventsRequest) (*rpc.EventsReadResult, error) {
	r.mu.Lock()
	s := r.sessions[0]
	r.mu.Unlock()
	return nil, r.hang(ctx, s, "standard pick")
}

type hungSession struct {
	*fakeSession
	runtime hungRuntime
}

func (s hungSession) ListTasks(ctx context.Context) ([]rpc.TaskInfo, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "tasks")
}

func (s hungSession) ReadTodos(ctx context.Context) (*rpc.PlanReadSQLTodosWithDependenciesResult, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "todos")
}

func (s hungSession) ReadPlan(ctx context.Context) (*rpc.PlanReadResult, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "plan")
}

func (s hungSession) ListSchedules(ctx context.Context) ([]rpc.ScheduleEntry, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "schedules")
}

func (s hungSession) SandboxState(ctx context.Context) (*rpc.SessionSandboxGetStateResult, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "sandbox")
}

func (s hungSession) ToolCatalog(ctx context.Context) ([]rpc.CurrentToolMetadata, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "tool catalog")
}

// hungModeSession hangs on the read of the mode too, which an open waits for.
type hungModeSession struct{ hungSession }

func (s hungModeSession) Execution(ctx context.Context) (*agentapi.ExecutionState, error) {
	return nil, s.runtime.hang(ctx, s.fakeSession, "mode")
}

func (hungModeSession) SetExecutionMode(context.Context, rpc.SessionMode) error { return nil }

// openHung resumes a conversation on a CLI that answers no read, and returns
// it once every read of an open hangs.
func openHung(t *testing.T) (*conversation, hungSession) {
	t.Helper()
	runtime := hungRuntime{&fakeClient{}, make(chan string, 16)}
	var s hungSession
	runtime.wrap = func(fs *fakeSession) sdkSession {
		s = hungSession{fs, runtime}
		return s
	}
	p := newWebProvider(func() (sdkClient, error) { return runtime, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", ConversationID: "s-1", Workdir: "/work", Model: fusionModel, Events: &recSink{},
		ValidateFile: func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }})
	mustOK(t, err)
	awaitReads(t, s, "plan", "sandbox", "schedules", "standard pick", "tasks", "todos", "tool catalog")
	return conv.(*conversation), s
}

// awaitReads waits until the reads want, in the order of their names, hang.
func awaitReads(t *testing.T, s hungSession, want ...string) {
	t.Helper()
	var got []string
	for range want {
		got = append(got, <-s.runtime.reads)
	}
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("reads in flight = %q, want %q", got, want)
	}
}

// callsOf is what the session was asked for so far, but for reads that hang.
func callsOf(s hungSession) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.toolCalls)
}

// Close gives up every read that hangs, at once, and detaches the session only
// after the last of them ended: nothing calls the session after that.
func TestWebCloseGivesUpEveryReadThatHangs(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		c, s := openHung(t)
		c.mu.Lock()
		c.sess = hungModeSession{s}
		c.checkExecutionLocked()
		c.mu.Unlock()
		awaitReads(t, s, "mode")
		began := time.Now()
		mustOK(t, c.Close(context.Background()))
		if took := time.Since(began); took > 10*time.Millisecond {
			t.Errorf("Close took %v", took)
		}
		calls := callsOf(s)
		if n := len(calls); n != 9 || calls[n-1] != "disconnect" {
			t.Errorf("calls = %q, want the 8 reads given up, then the detach", calls)
		}
		time.Sleep(time.Minute)
		if after := callsOf(s); len(after) != len(calls) || len(s.runtime.reads) != 0 {
			t.Errorf("after Close: calls %q, %d reads started, %v since Close", after[len(calls):], len(s.runtime.reads), time.Since(began))
		}
	})
}

// A read can wait for another call that hangs and that Close does not end: a
// caller has it. Close does not wait for that read, and it never starts.
func TestWebCloseDoesNotWaitForAReadBehindAnotherCall(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		order func(*conversation) *sync.Mutex
		check func(*conversation)
	}{
		"tasks": {func(c *conversation) *sync.Mutex { return &c.taskRPC }, (*conversation).checkTasksLocked},
		"mode":  {func(c *conversation) *sync.Mutex { return &c.control }, (*conversation).checkExecutionLocked},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			s := hungSession{h.fs, hungRuntime{h.fc, make(chan string, 16)}}
			c := h.conv.(*conversation)
			order := tc.order(c)
			order.Lock()
			c.mu.Lock()
			c.sess = hungModeSession{s}
			tc.check(c)
			c.mu.Unlock()
			time.Sleep(20 * time.Millisecond) // the read gets to the lock
			began := time.Now()
			mustOK(t, c.Close(context.Background()))
			if took := time.Since(began); took > 5*time.Second {
				t.Errorf("Close took %v", took)
			}
			order.Unlock()
			time.Sleep(50 * time.Millisecond)
			if calls := callsOf(s); !slices.Equal(calls, []string{"disconnect"}) || len(s.runtime.reads) != 0 {
				t.Errorf("calls = %q and %d reads, want the detach only", calls, len(s.runtime.reads))
			}
		})
	}
}

// ownGoroutine lists the functions that start a goroutine without goOwned, and
// what ends it. A new one belongs here only when goOwned cannot start it.
var ownGoroutine = map[string]string{
	"goOwned": "it is the way to start one",

	// Of a conversation. They begin, or are counted in acting, by themselves.
	"abortStartedLocked":     "the abort must reach Copilot: Close waits for it and does not cut it short",
	"answerNobodyLocked":     "the withdrawal must reach Copilot: Close waits for it and does not cut it short",
	"leaveAutopilotLater":    "it begins once it has control, and logs why when it does nothing",
	"proveFirst":             "it begins, and frees the proof's lock for a waiting message also when it cannot",
	"observeMCPStatusLocked": "shareMCPSignIn begins each conversation it signs in",

	// The detach itself, which comes after what the conversation owns.
	"release":               "it waits for acting, then detaches",
	"sessionShutDownLocked": "it calls release",
	"disconnectBounded":     "a session with no conversation; a reopen waits for the detach",
	"endUtility":            "a Utility session has no conversation; titleDeleteTimeout bounds the wait",

	// Of the provider.
	"startLocked": "the CLI's start: Shutdown cancels it and waits",
	"runStart":    "the watchdog: it ends when the provider closes stop",
	"stopClient":  "the CLI's stop: webStopTimeout bounds the wait, then the CLI is killed",
}

// Every goroutine of the package has an owner that ends it.
func TestEveryGoroutineHasAnOwner(t *testing.T) {
	t.Parallel()
	paths, err := filepath.Glob("*.go")
	mustOK(t, err)
	starts := map[string]bool{}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		mustOK(t, err)
		for name := range goroutineStarts(file) {
			starts[name] = true
		}
	}
	for _, name := range slices.Sorted(maps.Keys(starts)) {
		if ownGoroutine[name] == "" {
			t.Errorf("%s starts a goroutine that can outlive its conversation: start it with goOwned", name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(ownGoroutine)) {
		if !starts[name] {
			t.Errorf("%s starts no goroutine: take it off the list", name)
		}
	}
}

// goroutineStarts is the functions of file with a go statement or a call of a
// WaitGroup's Go, which has one function without parameters.
func goroutineStarts(file *ast.File) map[string]bool {
	starts := map[string]bool{}
	for _, decl := range file.Decls {
		name := "a package variable"
		if fn, ok := decl.(*ast.FuncDecl); ok {
			name = fn.Name.Name
		}
		ast.Inspect(decl, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.GoStmt:
				starts[name] = true
			case *ast.CallExpr:
				if sel, ok := n.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "Go" {
					starts[name] = true
				}
			}
			return true
		})
	}
	return starts
}

func TestGoroutineStarts(t *testing.T) {
	t.Parallel()
	file, err := parser.ParseFile(token.NewFileSet(), "", `package p
var v = func() { go f() }
func (c *C) statement() { if x { go c.read() } }
func (c *C) nested() { f(func() { go func() {}() }) }
func (c *C) group() { c.acting.Go(func() {}) }
func (c *C) owned() { c.goOwned("read", nil, c.read) }`, 0)
	mustOK(t, err)
	if got, want := slices.Sorted(maps.Keys(goroutineStarts(file))), []string{"a package variable", "group", "nested", "statement"}; !slices.Equal(got, want) {
		t.Errorf("starts = %q, want %q", got, want)
	}
}

type hungLogSession struct {
	*fakeSession
	runtime hungRuntime
}

func (s hungLogSession) Log(ctx context.Context, _ string) error {
	return s.runtime.hang(ctx, s.fakeSession, "log")
}

// A notice that the CLI does not take ends with the conversation, and the
// detach waits for it. After the end there is none.
func TestANoticeEndsWithTheConversation(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		c := h.conv.(*conversation)
		runtime := hungRuntime{fakeClient: h.fc, reads: make(chan string, 2)}
		c.sess = hungLogSession{h.fs, runtime}
		start := time.Now()
		go c.logNotice("uam trail: a note")
		<-runtime.reads
		mustOK(t, c.Close(context.Background()))
		if waited := time.Since(start); waited >= time.Second {
			t.Errorf("the close waited %s for the notice", waited)
		}
		h.fs.mu.Lock()
		calls := slices.Clone(h.fs.toolCalls)
		h.fs.mu.Unlock()
		if !slices.Contains(calls, "log given up") {
			t.Errorf("the conversation is detached while its notice runs: %q", calls)
		}
		c.logNotice("uam trail: too late")
		if len(runtime.reads) != 0 {
			t.Error("a closed conversation logs a notice")
		}
	})
}
