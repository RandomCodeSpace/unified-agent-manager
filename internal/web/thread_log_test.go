package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// catchLog gives the log to the test, as JSON lines.
func catchLog(t *testing.T) *lockedBuffer {
	t.Helper()
	logs := &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewJSONHandler(logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	return logs
}

// written waits until the lines of the Threads are in the log.
func written(t *testing.T, m *Manager) {
	t.Helper()
	m.threadLog.flush(t.Context())
}

// story is what logs say of the Thread id, in order: each line's message and
// those of its fields that tell who and why.
func story(t *testing.T, logs *lockedBuffer, id string) []string {
	t.Helper()
	var out []string
	for line := range strings.Lines(logs.String()) {
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		if rec["thread"] != id {
			continue
		}
		text := fmt.Sprint(rec["msg"])
		for _, key := range []string{"by", "state", "allowed", "reason", "next"} {
			if v, ok := rec[key]; ok {
				text += fmt.Sprintf(" %s=%v", key, v)
			}
		}
		out = append(out, text)
	}
	return out
}

// A turn with a permission request and a Stop is one story in the log, complete
// and in order. No line has the words of the message, the reply or the command,
// or the path.
func TestLogTellsTheStoryOfATurn(t *testing.T) {
	logs := catchLog(t)
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	first, second := mustUUID(t), mustUUID(t)
	mustSubmit(t, m, sum.ID, "message secret-word", first, ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "reply", Kind: agentapi.ItemAssistant, Text: "reply secret-word"})
	conv.EmitInteraction(agentapi.Interaction{
		ID: "ask-1", Kind: agentapi.InteractionPermission, Title: "title secret-word", Command: "cat /srv/secret-word", State: agentapi.InteractionPending,
		Options: []agentapi.Option{{ID: "once", Label: "label secret-word", AllowOnce: true}, {ID: "deny", Reject: true}},
	})
	if _, err := m.Answer(sum.ID, "ask-1", agentapi.Answer{Decision: "once"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{RequestID: second, Text: "too early secret-word"}); err == nil {
		t.Fatal("a second message was sent into the running turn")
	}
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	written(t, m)

	got := story(t, logs, sum.ID)
	want := []string{
		"thread created",
		"message sent by=owner",
		"turn started by=owner",
		"permission asked reason=the mode leaves it to the owner",
		"permission answered by=owner allowed=true",
		"message refused by=owner reason=a turn is already running in this session",
		"stop asked by=owner state=working",
		"turn ended state=cancelled reason=owner",
	}
	if !slices.Equal(got, want) {
		t.Errorf("story:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if text := logs.String(); strings.Contains(text, "secret-word") || strings.Contains(text, "/srv") {
		t.Errorf("the log has the words of a message, a reply or a command:\n%s", text)
	}
	if text := logs.String(); !strings.Contains(text, `"request":"`+first+`"`) || !strings.Contains(text, `"request":"`+second+`"`) {
		t.Errorf("a line does not name its message:\n%s", text)
	}
}

// Questions, the queue and a request that Allow all answers have their lines too.
func TestLogTellsWhoAnswersAndWhatWaits(t *testing.T) {
	logs := catchLog(t)
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	ask := func(id string) {
		conv.EmitInteraction(agentapi.Interaction{ID: id, Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: "secret-word?", Choices: []string{"yes", "no"}}}})
	}
	ask("q1")
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"yes"}}}); err != nil {
		t.Fatal(err)
	}
	ask("q2")
	conv.EmitInteraction(agentapi.Interaction{ID: "q2", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionExpired})
	conv.EmitInteraction(agentapi.Interaction{ID: "p1", Kind: agentapi.InteractionPermission, State: agentapi.InteractionPending, Options: []agentapi.Option{{ID: "once", AllowOnce: true}}})
	conv.EmitInteraction(agentapi.Interaction{ID: "p1", Kind: agentapi.InteractionPermission, State: agentapi.InteractionAnswered})
	conv.EmitInteraction(agentapi.Interaction{ID: "p2", Kind: agentapi.InteractionPermission, State: agentapi.InteractionPending, Options: []agentapi.Option{{ID: "once", AllowOnce: true}}})
	conv.EmitInteraction(agentapi.Interaction{ID: "p2", Kind: agentapi.InteractionPermission, State: agentapi.InteractionExpired})
	if _, err := m.SetMode(sum.ID, string(store.ModeYolo)); err != nil {
		t.Fatal(err)
	}
	conv.EmitInteraction(agentapi.Interaction{ID: "p3", Kind: agentapi.InteractionPermission, State: agentapi.InteractionPending, Options: []agentapi.Option{{ID: "once", AllowOnce: true}}})
	waitUntil(t, "the approval of Allow all", func() bool {
		written(t, m)
		return slices.Contains(story(t, logs, sum.ID), "permission answered by=allow all allowed=true")
	})
	waits := mustUUID(t)
	mustSubmit(t, m, sum.ID, "later secret-word", waits, ModeQueue, SubmissionQueued)
	for range 2 { // the same reason is logged once
		m.mu.Lock()
		m.kickDrainLocked(m.sessions[sum.ID])
		m.mu.Unlock()
	}
	waitUntil(t, "the reason that it waits", func() bool {
		written(t, m)
		return slices.Contains(story(t, logs, sum.ID), "message held by=owner reason=the thread is busy")
	})
	noErr(t, m.CancelQueued(sum.ID, waits))
	conv.EmitTurn(agentapi.TurnFailed, "secret-word failed")
	written(t, m)

	got := story(t, logs, sum.ID)
	got = got[slices.Index(got, "question asked"):]
	want := []string{
		"question asked",
		"question answered by=owner",
		"question asked",
		"question withdrawn reason=the provider withdrew it",
		"permission asked reason=the mode leaves it to the owner",
		"permission answered by=the provider allowed=true",
		"permission asked reason=the mode leaves it to the owner",
		"permission withdrawn reason=the provider withdrew it",
		"permission answered by=allow all allowed=true",
		"message queued by=owner",
		"message held by=owner reason=the thread is busy",
		"message dropped by=owner reason=the owner removed it from the queue",
		"turn ended state=failed reason=the provider reported that the turn failed",
	}
	if !slices.Equal(got, want) {
		t.Errorf("story:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if strings.Contains(logs.String(), "secret-word") {
		t.Errorf("the log has words of the thread:\n%s", logs.String())
	}
}

// storyFrom is the part of the story of the Thread id that starts with its last line
// first.
func storyFrom(t *testing.T, m *Manager, logs *lockedBuffer, id, first string) []string {
	t.Helper()
	written(t, m)
	// The lines of a fault, with the words of its error, come from log.Warn.
	got := slices.DeleteFunc(story(t, logs, id), func(l string) bool { return strings.HasPrefix(l, "web ") })
	for i := len(got) - 1; i >= 0; i-- {
		if got[i] == first {
			return got[i:]
		}
	}
	t.Fatalf("no line %q in:\n%s", first, strings.Join(got, "\n"))
	return nil
}

func wantStory(t *testing.T, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("story:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// The race detector finds a line about a new Thread that reads its folder
// without the lock: the Thread is listed by then, and its folder can change.
func TestLogOfANewThreadReadsItUnderTheLock(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	for range 20 {
		listed := make(chan struct{})
		m.mu.Lock()
		before := len(m.sessions)
		m.mu.Unlock()
		go func() {
			defer close(listed)
			for t.Context().Err() == nil {
				m.mu.Lock()
				if len(m.sessions) > before {
					for _, s := range m.sessions {
						s.folder.place = s.folder.clonedPlace()
					}
					m.mu.Unlock()
					return
				}
				m.mu.Unlock()
			}
		}()
		_, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project})
		noErr(t, err)
		<-listed
	}
}

// The message that starts a Ship is the Ship's, also while it waits.
func TestLogNamesTheShip(t *testing.T) {
	logs := catchLog(t)
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	ship := &store.WebShip{Prompt: mustUUID(t), State: shipOpening}
	m.mu.Lock()
	m.sessions[sum.ID].startShipLocked(ship)
	m.mu.Unlock()
	mustSubmit(t, m, sum.ID, "ship it", ship.Prompt, ModeQueue, SubmissionQueued)
	m.mu.Lock()
	m.kickDrainLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	waitUntil(t, "the reason that it waits", func() bool {
		written(t, m)
		return slices.Contains(story(t, logs, sum.ID), "message held by=ship reason=the thread is busy")
	})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message of the Ship", func() bool {
		written(t, m)
		return slices.Contains(story(t, logs, sum.ID), "message sent by=ship")
	})
	wantStory(t, storyFrom(t, m, logs, sum.ID, "message queued by=ship"),
		"message queued by=ship", "message held by=ship reason=the thread is busy", "turn ended state=completed", "message sent by=ship")
}

// The end of a budget has a line that says which limit it was and what the
// Thread does now.
func TestLogSaysWhatHappensAtABudget(t *testing.T) {
	logs := catchLog(t)
	m, prov := startUsageManager(t, nil, nil)
	atLimit := func(want string, before func(conv *agenttest.Conversation)) {
		t.Helper()
		sum, conv := budgetThread(t, m, prov, t.TempDir())
		before(conv)
		reportUnits(conv, 8)
		reportUnits(conv, 9) // said once
		written(t, m)
		got := slices.DeleteFunc(story(t, logs, sum.ID), func(l string) bool { return !strings.HasPrefix(l, "budget") })
		wantStory(t, got, "budget reached reason=the credits are used next="+want)
	}
	atLimit("the agent writes a handoff", func(*agenttest.Conversation) {})
	atLimit("its work is stopped", func(conv *agenttest.Conversation) {
		conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
		conv.EmitTurn(agentapi.TurnCompleted, "")
	})
	atLimit("no new turn starts", func(conv *agenttest.Conversation) { conv.EmitTurn(agentapi.TurnCompleted, "") })
}

// Settle and Archive that ask first, because work is not saved, say so.
func TestLogSaysWhyAThreadIsNotPutAway(t *testing.T) {
	logs := catchLog(t)
	repo := sharedFolderWithOthersWork(t)
	g := newGitTask(t, repo)
	g.prov.Last().EmitItem(toolEdit("e1", "edit", filepath.Join(repo, "tracked.txt"), agentapi.ToolCompleted, time.Now()))
	if w := g.ts.do(http.MethodPost, "/api/sessions/"+g.id+"/settle", "", withCookie(g.ts)); w.Code != http.StatusConflict {
		t.Fatalf("settle = %d %s", w.Code, w.Body)
	}
	wantStory(t, storyFrom(t, g.m, logs, g.id, "thread created"), "thread created", "thread stage not changed reason="+codeUnsavedWork)
}

// A request that UAM could not allow by itself waits for the owner because of
// that, not because of the rule that would have allowed it.
func TestLogSaysThatAnAutomaticApprovalFailed(t *testing.T) {
	logs := catchLog(t)
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "yolo")
	conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error { return errors.New("secret-word") })
	conv.EmitInteraction(onceRequest("p1", ""))
	const asked = "permission asked reason=the automatic approval failed"
	waitUntil(t, "the request to the owner", func() bool {
		written(t, m)
		return slices.ContainsFunc(story(t, logs, sum.ID), func(l string) bool { return strings.HasPrefix(l, "permission asked") })
	})
	if got := story(t, logs, sum.ID); !slices.Contains(got, asked) {
		t.Errorf("no line %q in:\n%s", asked, strings.Join(got, "\n"))
	}
}

// What becomes of a message is one line, also when one part of UAM hands it back
// to another.
func TestLogSaysOnceWhatBecameOfAMessage(t *testing.T) {
	t.Run("the first message waits for the setup of its worktree", func(t *testing.T) {
		logs := catchLog(t)
		ts := newTestServer(t, ServerConfig{})
		useWorktreeRoot(t, ts.m)
		project := addProject(t, ts.m, setupRepo(t, ""))
		setSetup(t, ts.m, project, "while [ ! -e go.local ]; do sleep 0.01; done")
		sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Mode: "yolo", Prompt: "first", Place: &PlaceRequest{Mode: placeWorktree}})
		noErr(t, err)
		written(t, ts.m)
		messages := slices.DeleteFunc(story(t, logs, sum.ID), func(l string) bool { return !strings.HasPrefix(l, "message") })
		wantStory(t, messages, "message queued by=owner")
		writeRepoFile(t, sum.Worktree.Path, "go.local", "")
		waitSends(t, ts.prov.Last(), 1)
	})
	t.Run("the owner's Stop comes before the first message", func(t *testing.T) {
		logs := catchLog(t)
		m, prov, _ := newTestManager(t)
		sum, _ := createSession(t, m, prov)
		m.mu.Lock()
		s := m.sessions[sum.ID]
		conv := s.conv
		s.conv, s.stop.ownerSeq, s.stop.seq = nil, 1, 1
		m.mu.Unlock()
		sub, err := m.submit(s, turnInput{text: "first", launch: true}, mustUUID(t), ModeSend)
		if err != nil || sub.Status != SubmissionQueued {
			t.Fatalf("submit = %+v, %v", sub, err)
		}
		noErr(t, conv.Close(t.Context()))
		wantStory(t, storyFrom(t, m, logs, sum.ID, "thread created")[:2], "thread created", "message queued by=owner")
	})
	t.Run("the running turn does not take a message sent now", func(t *testing.T) {
		logs := catchLog(t)
		m, prov, _ := newTestManager(t)
		sum, conv, ids := sendNowSession(t, m, prov, "a")
		conv.SetSteerHook(func(context.Context, string) error { return errors.New("secret-word") })
		if err := m.SteerQueued(sum.ID, ids[0]); err == nil {
			t.Fatal("the message was sent now")
		}
		wantStory(t, storyFrom(t, m, logs, sum.ID, "message queued by=owner"),
			"message queued by=owner", "message not sent now by=owner reason=the running turn did not take it: %s")
	})
	t.Run("the provider refuses the message at the head of the queue", func(t *testing.T) {
		logs := catchLog(t)
		m, prov, _ := newTestManager(t)
		sum, conv, _ := sendNowSession(t, m, prov, "a")
		conv.SetSendHook(func(context.Context, string) error { return agentapi.ErrBusy })
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the message to be back", func() bool {
			written(t, m)
			return slices.ContainsFunc(story(t, logs, sum.ID), func(l string) bool { return strings.HasPrefix(l, "message back in the queue") })
		})
		wantStory(t, storyFrom(t, m, logs, sum.ID, "turn ended state=completed")[:2],
			"turn ended state=completed", "message back in the queue by=owner reason=the provider is still running a turn")
	})
	t.Run("a command of a provider that takes it as a message", func(t *testing.T) {
		logs := catchLog(t)
		prov := agenttest.NewProvider(agentapi.ProviderCopilot, allCaps)
		m := startManager(t, openTestStore(t), prov)
		sum, conv := createSession(t, m, prov)
		prov.SetCommands([]agentapi.Command{{Name: "review"}}, nil)
		for _, want := range []string{SubmissionAccepted, SubmissionRejected} {
			sub, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"})
			if err != nil || sub.Status != want {
				t.Fatalf("command = %+v, %v; want %s", sub, err, want)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitTurn(agentapi.TurnCompleted, "")
			conv.SetSendHook(func(context.Context, string) error { return errors.New("secret-word") })
		}
		written(t, m)
		messages := slices.DeleteFunc(story(t, logs, sum.ID), func(l string) bool { return strings.HasPrefix(l, "t") || strings.HasPrefix(l, "web ") })
		wantStory(t, messages, "command ran", "command refused reason=the agent did not take it")
	})
}

// A message that is refused before it comes to the Thread has its line too.
func TestLogSaysWhyAMessageIsRefusedEarly(t *testing.T) {
	logs := catchLog(t)
	prov := newAccountProvider(true)
	m := startManager(t, openTestStore(t), prov)
	sum, _ := createSession(t, m, prov.Provider)
	refused := func(req PromptRequest) {
		t.Helper()
		if _, err := m.Submit(sum.ID, req); err == nil {
			t.Fatalf("%+v was sent", req)
		}
	}
	refused(PromptRequest{RequestID: "secret-word", Text: "x"})
	refused(PromptRequest{RequestID: mustUUID(t), Text: "x", Mode: "secret-word"})
	refused(PromptRequest{RequestID: mustUUID(t), Text: " "})
	prov.reject("secret-word")
	_, err := m.Account(t.Context(), prov.Name())
	noErr(t, err)
	refused(PromptRequest{RequestID: mustUUID(t), Text: "x"})
	if _, err := m.Submit("secret-word", PromptRequest{RequestID: mustUUID(t), Text: "x"}); err == nil {
		t.Fatal("a message to no thread was sent")
	}
	got := storyFrom(t, m, logs, sum.ID, "thread created")
	wantStory(t, got, "thread created",
		"message refused by=owner reason="+msgRequestIDNotUUID,
		"message refused by=owner reason=mode must be send, queue or steer",
		"message refused by=owner reason=prompt text, a file or an attachment is required",
		"message refused by=owner reason=provider_signed_out")
	if strings.Contains(strings.Join(got, ""), "secret-word") {
		t.Errorf("the log has words of the request:\n%s", logs)
	}
}

// A job that repeats logs each cause once, and once that it is over.
func TestCausesChange(t *testing.T) {
	t.Parallel()
	var c causes
	for i, step := range []struct {
		job, cause string
		news       bool
	}{
		{"a", "", false}, {"a", "x", true}, {"a", "x", false}, {"b", "x", true}, {"a", "y", true}, {"a", "", true}, {"a", "", false}, {"a", "y", true},
	} {
		if got := c.changed(step.job, step.cause); got != step.news {
			t.Errorf("step %d (%s %q): news = %t", i, step.job, step.cause, got)
		}
	}
}

// heldHandler is a log on a disk that hangs until free is closed.
type heldHandler struct {
	slog.Handler
	free chan struct{}
}

func (h heldHandler) Handle(ctx context.Context, r slog.Record) error {
	<-h.free
	return h.Handler.Handle(ctx, r)
}

// A disk that hangs does not fill the memory with lines, and does not hold up
// the end of UAM. Once it works again the log says how many lines it lost.
func TestThreadLogWithADiskThatHangs(t *testing.T) {
	logs := &lockedBuffer{}
	free := make(chan struct{})
	previous := uamlog.SetLogger(slog.New(heldHandler{slog.NewJSONHandler(logs, nil), free}))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	var l threadLog
	const more = 7
	add := func() { l.add(slog.LevelInfo, "a", "message sent", nil) }
	add()
	waitUntil(t, "the first line on its way", func() bool { l.mu.Lock(); defer l.mu.Unlock(); return len(l.lines) == 0 })
	for range maxLogLines + more {
		add()
	}
	ended, cancel := context.WithCancel(t.Context())
	cancel()
	l.flush(ended) // comes back
	if l.mu.Lock(); len(l.lines) != maxLogLines || l.lost != more {
		t.Errorf("%d lines wait and %d are lost, want %d and %d", len(l.lines), l.lost, maxLogLines, more)
	}
	l.mu.Unlock()
	close(free)
	l.flush(t.Context())
	add()
	l.flush(t.Context())
	lines := strings.Split(strings.TrimSpace(logs.String()), "\n")
	if len(lines) != 1+maxLogLines+1+1 || !strings.Contains(lines[maxLogLines+1], fmt.Sprintf(`"count":%d`, more)) || !strings.Contains(lines[maxLogLines+2], "message sent") {
		t.Errorf("%d lines, the last: %q", len(lines), lines[max(0, len(lines)-2):])
	}
}

// A log file that does not answer, as another process holds its lock file, stops
// no Thread: neither the one that a line is about, nor another one. Each line is
// there later, in the order of what happened, with all that it says.
func TestALogFileThatDoesNotAnswerStopsNoThread(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", dir)
	previous := uamlog.SetLogger(nil)
	file, err := uamlog.Init()
	noErr(t, err)
	t.Cleanup(func() { uamlog.SetLogger(previous); _ = file.Close() })
	m, prov, _ := newTestManager(t)
	one, conv := createSession(t, m, prov)
	other, _ := createSession(t, m, prov)
	conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error { return errors.New("no answer") })
	conv.EmitInteraction(onceRequest("p1", ""))
	written(t, m)

	lock, err := os.OpenFile(filepath.Join(dir, "uam.log.lock"), os.O_RDWR, 0)
	noErr(t, err)
	release := sync.OnceFunc(func() { _ = lock.Close() })
	defer release()
	noErr(t, syscall.Flock(int(lock.Fd()), syscall.LOCK_EX))
	done, request := make(chan error, 1), mustUUID(t)
	go func() {
		_, err := m.Answer(one.ID, "p1", agentapi.Answer{Decision: "once"})
		if statusOf(err) != http.StatusBadGateway {
			done <- fmt.Errorf("the answer: %w", err)
			return
		}
		m.mu.Lock()
		m.logLater(slog.LevelWarn, "about no thread", "reason", "")
		m.mu.Unlock()
		_, err = m.Submit(other.ID, PromptRequest{RequestID: request, Text: "hi"})
		done <- err
	}()
	select {
	case err := <-done:
		noErr(t, err)
	case <-time.After(20 * time.Second):
		t.Error("a Thread waits for the log file")
	}
	release()
	written(t, m)
	text, err := os.ReadFile(filepath.Join(dir, "uam.log"))
	noErr(t, err)
	at := 0
	for _, line := range []string{
		`"level":"WARN","msg":"web interaction answer failed","thread":"` + one.ID + `","error":"no answer"}`,
		`"level":"WARN","msg":"about no thread","reason":""}`,
		`"msg":"message sent","thread":"` + other.ID + `"`,
	} {
		i := strings.Index(string(text[at:]), line)
		if i < 0 {
			t.Fatalf("no line %s in its place in:\n%s", line, text)
		}
		at += i
	}
}

// A line below the level of the log is not written.
func TestLogLeavesOutALineBelowItsLevel(t *testing.T) {
	logs := catchLog(t) // from Info up
	m, _, _ := newTestManager(t)
	m.logLater(slog.LevelDebug, "a detail")
	m.logLater(slog.LevelInfo, "a line")
	written(t, m)
	if text := logs.String(); strings.Contains(text, "a detail") || !strings.Contains(text, "a line") {
		t.Fatalf("the log has %q", text)
	}
}

// Work that repeats says once that it fails and once that it works again.
func TestRepeatedFailuresAreLoggedOnce(t *testing.T) {
	logs := catchLog(t)
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(nil, errors.New("offline"))
	st := openTestStore(t)
	m := startManager(t, st, prov)
	readModels := func() {
		m.mu.Lock()
		clear(m.modelsAt)
		m.mu.Unlock()
		<-m.RefreshModels()
	}
	if err := os.Remove(st.Path()); err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	noErr(t, os.Mkdir(st.Path(), 0o700)) // a folder cannot be read as the store
	for range 2 {
		readModels()
		m.tidyGitLabCommits(t.Context())
	}
	noErr(t, os.Remove(st.Path()))
	prov.SetModels([]agentapi.Model{{ID: "a", Name: "A"}}, nil)
	for range 2 {
		readModels()
		m.tidyGitLabCommits(t.Context())
	}
	written(t, m)
	for _, msg := range []string{
		"refresh web provider models failed", "web provider models are read again",
		"GitLab monitor could not load the store", "GitLab monitor loads the store again",
	} {
		if n := strings.Count(logs.String(), `"msg":"`+msg+`"`); n != 1 {
			t.Errorf("%q is in the log %d times, want 1:\n%s", msg, n, logs)
		}
	}
}

// The usage of the local tools says that it is complete again.
func TestHarnessUsageSaysThatItIsCompleteAgain(t *testing.T) {
	logs := catchLog(t)
	m, ledger := harnessTestManager(t, time.Now())
	m.causes.changed("harness", "collect")
	m.causes.changed("harness totals", "refused")
	for range 2 {
		m.readHarnessUsage(ledger)
	}
	for _, msg := range []string{"harness usage collection is complete again", "harness usage is summarized again"} {
		if n := strings.Count(logs.String(), `"msg":"`+msg+`"`); n != 1 {
			t.Errorf("%q is in the log %d times, want 1:\n%s", msg, n, logs)
		}
	}
}

// Each state that keeps a cut turn from going on has its own reason.
func TestReasonsThatATurnIsNotResumed(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
	noErr(t, err)
	sum, _ := createSession(t, m, prov)
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[sum.ID]
	s.setBase(StateInterrupted, "")
	for _, tc := range []struct {
		want    string
		prepare func(s *webSession, r *interruptedTurn)
	}{
		{"", func(*webSession, *interruptedTurn) {}},
		{"the thread is deleted", func(s *webSession, _ *interruptedTurn) { s.removed = true }},
		{"the thread is put away", func(s *webSession, _ *interruptedTurn) { s.stage = StageSettled }},
		{"the thread went on without it", func(_ *webSession, r *interruptedTurn) { r.seq++ }},
		{"the thread has no conversation", func(s *webSession, _ *interruptedTurn) { s.convID = "" }},
		{"a routine started the thread", func(s *webSession, _ *interruptedTurn) { s.origin.routineID = "routine" }},
		{"the owner stopped the thread", func(s *webSession, _ *interruptedTurn) { s.stop.ownerSeq = 1 }},
		{"its budget is reached", func(s *webSession, _ *interruptedTurn) { s.budget.limit.Reached = true }},
	} {
		removed, stage, convID, routineID, ownerStop, budget := s.removed, s.stage, s.convID, s.origin.routineID, s.stop.ownerSeq, s.budget.limit
		r := &interruptedTurn{s: s, state: StateWorking, seq: s.turn.seq}
		tc.prepare(s, r)
		if got := m.resumeHeldLocked(r); got != tc.want {
			t.Errorf("held = %q, want %q", got, tc.want)
		}
		s.removed, s.stage, s.convID, s.origin.routineID, s.stop.ownerSeq, s.budget.limit = removed, stage, convID, routineID, ownerStop, budget
	}
	for prior, want := range map[string]string{StateWorking: "", StateCompleted: "no turn ran"} {
		if got := m.notResumedLocked(s, prior); got != want {
			t.Errorf("not resumed after %s = %q, want %q", prior, got, want)
		}
	}
	s.budget.limit.WrapUp = true
	if got := m.notResumedLocked(s, StateWorking); got != "its budget is reached" {
		t.Errorf("not resumed at the budget = %q", got)
	}
	s.budget.limit.WrapUp = false
}

// A worktree in a folder that cannot be read stays, and the log says so.
func TestLogSaysWhyAWorktreeStays(t *testing.T) {
	logs := catchLog(t)
	m, _, _ := newTestManager(t)
	file := filepath.Join(t.TempDir(), "file")
	noErr(t, os.WriteFile(file, nil, 0o600))
	put := threadPutAway{place: store.WebPlace{Worktree: filepath.Join(file, "secret-word")}, log: RemovedWorktree{TaskID: "thread-1"}}
	if !m.removeThreadWorktree(put) {
		t.Error("the worktree is taken as gone")
	}
	written(t, m)
	if got, want := story(t, logs, "thread-1"), []string{"worktree and branch kept reason=its folder cannot be read"}; !slices.Equal(got, want) {
		t.Errorf("story = %q, want %q", got, want)
	}
	if strings.Contains(logs.String(), "secret-word") {
		t.Errorf("the log has the path:\n%s", logs)
	}
}

// The reason in the log is the text in the source: what a failure filled in, or
// another program's words, stay out.
func TestReasonHasNoFilledInWords(t *testing.T) {
	t.Parallel()
	for want, err := range map[string]error{
		"":                               nil,
		"internal error":                 fmt.Errorf("open /srv/%s", secretWord),
		"the prompt was not sent: %s":    newError(http.StatusConflict, "the prompt was not sent: %s", secretWord),
		"Conflict":                       newError(http.StatusConflict, "%s", secretWord),
		"budget_reached":                 fmt.Errorf("%s: %w", secretWord, errBudgetReached),
		"the session changed meanwhile.": newError(http.StatusConflict, "the session changed meanwhile."),
	} {
		if got := feature.Reason(err); got != want {
			t.Errorf("Reason(%v) = %q, want %q", err, got, want)
		}
	}
}

// Reason is safe because each message is a constant with places to fill in.
func TestFailureMessagesAreConstants(t *testing.T) {
	t.Parallel()
	files, err := filepath.Glob("*.go")
	noErr(t, err)
	fset, seen := token.NewFileSet(), 0
	constants := map[string]bool{}
	var parsed []*ast.File
	for _, path := range files {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		noErr(t, err)
		parsed = append(parsed, file)
		ast.Inspect(file, func(n ast.Node) bool {
			if decl, ok := n.(*ast.GenDecl); ok && decl.Tok == token.CONST {
				for _, spec := range decl.Specs {
					for _, name := range spec.(*ast.ValueSpec).Names {
						constants[name.Name] = true
					}
				}
			}
			return true
		})
	}
	var constant func(ast.Expr) bool
	constant = func(e ast.Expr) bool {
		switch e := e.(type) {
		case *ast.BasicLit:
			return true
		case *ast.Ident:
			return constants[e.Name]
		case *ast.BinaryExpr:
			return constant(e.X) && constant(e.Y)
		}
		return false
	}
	for _, file := range parsed {
		ast.Inspect(file, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok && len(call.Args) > 1 {
				if fun, ok := call.Fun.(*ast.Ident); ok && fun.Name == "newError" {
					seen++
					if !constant(call.Args[1]) {
						t.Errorf("%s: the message of newError must be a constant, as the log shows it; put what changes in an argument", fset.Position(call.Pos()))
					}
				}
			}
			return true
		})
	}
	if seen < 200 {
		t.Fatalf("found %d calls of newError", seen)
	}
}
