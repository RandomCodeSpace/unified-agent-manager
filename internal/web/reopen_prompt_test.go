package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// settledThread is a Thread in its own worktree, settled by the merged-work
// sweep's name, whose worktree is removed. It had one turn.
func settledThread(t *testing.T) (ts *testServer, repo string, was SessionSummary) {
	t.Helper()
	repo = worktreeRepo(t)
	ts = newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	submitText(t, ts.m, sum.ID, "first", SubmissionAccepted)
	endTurn(ts.prov.Last())
	waitIdle(t, ts.m, sum.ID)
	ts.m.MarkRead([]string{sum.ID})
	s, err := ts.m.lookup(sum.ID)
	noErr(t, err)
	s.op.Lock()
	ts.m.mu.Lock()
	conv, err := ts.m.restageLocked(s, StageSettled, settledByMerged)
	ts.m.mu.Unlock()
	noErr(t, err)
	ts.m.closeConversation(conv)
	s.op.Unlock()
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(sum.Worktree.Path) })
	waitUntil(t, "removal logged", func() bool { return len(ts.m.removedLog()) == 1 })
	return ts, repo, summaryOf(t, ts.m, sum.ID)
}

// wantAsSettled checks that the Thread is settled exactly as was, that
// nothing of the prompt id is recorded, here and in the saved state, and that
// its conversation is closed again.
func wantAsSettled(t *testing.T, m *Manager, was SessionSummary, id string) {
	t.Helper()
	got := summaryOf(t, m, was.ID)
	if got.Stage != StageSettled || !got.SettledAt.Equal(was.SettledAt) || got.SettledBy != was.SettledBy {
		t.Errorf("the thread is %q since %v by %q, want settled since %v by %q", got.Stage, got.SettledAt, got.SettledBy, was.SettledAt, was.SettledBy)
	}
	if got.State != was.State || got.StateDetail != was.StateDetail || got.StopReason != was.StopReason || !got.UpdatedAt.Equal(was.UpdatedAt) || got.Model != was.Model {
		t.Errorf("state %q (%s), stop %q, model %q, updated %v; want %q (%s), %q, %q, %v", got.State, got.StateDetail, got.StopReason, got.Model, got.UpdatedAt, was.State, was.StateDetail, was.StopReason, was.Model, was.UpdatedAt)
	}
	m.mu.Lock()
	s := m.sessions[was.ID]
	sub, found := s.findRequest(id)
	open, unread := s.conv != nil, s.unseenEnd
	m.mu.Unlock()
	if found || open || unread {
		t.Errorf("recorded %+v (%t), open %t, unread %t", sub, found, open, unread)
	}
	// The one of its first turn.
	if n := countOf(m, "notices_failed") + countOf(m, "notices_finished"); n != 1 {
		t.Errorf("%d notices, want 1", n)
	}
}

// A prompt that reopens a settled Thread is one step with it: what fails
// before the agent has the message leaves the Thread settled as it was, names
// the cause and records nothing, so the same request goes once the cause is
// gone.
func TestAFailedReopenLeavesTheThreadSettled(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		// fail makes the prompt fail and returns what ends the cause.
		fail   func(t *testing.T, ts *testServer, repo string, was SessionSummary) (mend func())
		change func(*PromptRequest)
		status int
		cause  string
	}{
		"its branch is gone": {fail: func(t *testing.T, _ *testServer, repo string, was SessionSummary) func() {
			tip := gitOutput(t, repo, "rev-parse", was.Worktree.Branch)
			gitIn(t, repo, "branch", "-D", was.Worktree.Branch)
			return func() { gitIn(t, repo, "branch", was.Worktree.Branch, tip) }
		}, status: http.StatusConflict, cause: "is gone, and uam has no record of removing it"},
		"the agent does not start": {fail: func(_ *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			ts.prov.SetOpenError(errors.New("no runtime"))
			return func() { ts.prov.SetOpenError(nil) }
		}, status: http.StatusBadGateway, cause: "no runtime"},
		"the conversation does not take the model": {fail: func(_ *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			ts.prov.SetOpenSetModelError(errors.New("no such model today"))
			return func() { ts.prov.SetOpenSetModelError(nil) }
		}, change: func(r *PromptRequest) { r.Settings = &PromptSettings{Model: "other"} }, cause: "no such model today"},
		"a file is not there": {fail: func(t *testing.T, _ *testServer, repo string, was SessionSummary) func() {
			return func() {
				tip := gitOutput(t, repo, "rev-parse", "feature")
				// Git forgets the worktree after its folder is gone.
				waitUntil(t, "the worktree to go again", func() bool {
					return worktreeGone(was.Worktree.Path) && !strings.Contains(gitOutput(t, repo, "worktree", "list"), was.Worktree.Path)
				})
				gitIn(t, repo, "branch", "-f", was.Worktree.Branch, tip)
			}
		}, change: func(r *PromptRequest) { r.Files = []string{"feature-only.go"} }, status: http.StatusBadRequest, cause: "does not exist"},
		"the save fails": {fail: func(t *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			free := fillDisk(t, ts.m.store)
			return free
		}, status: http.StatusServiceUnavailable, cause: "no space left on device"},
		"the queue cannot be saved": {fail: func(t *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			setLimit(t, ts.m, 1)
			project := addProject(t, ts.m, t.TempDir())
			waitWorks(t, ts.m, launchNamed(t, ts.m, project, "other", nil)) // has the only place
			free := fillDisk(t, ts.m.store)
			return func() {
				free()
				setLimit(t, ts.m, 0)
			}
		}, status: http.StatusServiceUnavailable, cause: "no space left on device"},
		"a backup runs, and its worktree is to be made": {fail: func(_ *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			ts.m.mu.Lock()
			defer ts.m.mu.Unlock()
			ts.m.backups.hold = make(chan struct{})
			return func() {
				ts.m.mu.Lock()
				defer ts.m.mu.Unlock()
				ts.m.releaseTurnsLocked()
			}
		}, status: http.StatusConflict, cause: errBackupRunning.Error()},
		"the agent refuses the message": {fail: func(_ *testing.T, ts *testServer, _ string, _ SessionSummary) func() {
			ts.prov.SetOpenHook(func(c *agenttest.Conversation) {
				c.SetSendHook(func(context.Context, string) error { return errors.New("not signed in") })
			})
			return func() { ts.prov.SetOpenHook(nil) }
		}, status: http.StatusBadGateway, cause: "not signed in"},
		"the budget is reached meanwhile": {fail: func(_ *testing.T, ts *testServer, _ string, was SessionSummary) func() {
			reached := func(on bool) {
				ts.m.mu.Lock()
				defer ts.m.mu.Unlock()
				ts.m.sessions[was.ID].budget.limit.Reached = on
			}
			ts.prov.SetOpenHook(func(*agenttest.Conversation) { reached(true) })
			return func() { ts.prov.SetOpenHook(nil); reached(false) }
		}, status: statusOf(errBudgetReached), cause: errBudgetReached.Error()},
		"the owner stops it": {fail: func(t *testing.T, ts *testServer, _ string, was SessionSummary) func() {
			ts.prov.SetOpenWait(func(ctx context.Context, _ agentapi.OpenRequest) error {
				if _, err := ts.m.Cancel(was.ID); err != nil {
					t.Errorf("stop = %v", err)
				}
				<-ctx.Done()
				return ctx.Err()
			})
			return func() { ts.prov.SetOpenWait(nil) }
		}, status: http.StatusConflict, cause: errStoppedFirst.Error()},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts, repo, was := settledThread(t)
			ts.prov.SetModels([]agentapi.Model{{ID: "other", Name: "Other"}}, nil)
			ts.m.mu.Lock()
			delete(ts.m.modelsAt, ts.prov.Name())
			ts.m.mu.Unlock()
			<-ts.m.RefreshModels()
			mend := tc.fail(t, ts, repo, was)
			before := len(ts.prov.Conversations())
			req := PromptRequest{Text: "go on", RequestID: mustUUID(t), Reopen: true}
			if tc.change != nil {
				tc.change(&req)
			}
			got, err := ts.m.Submit(was.ID, req)
			if err == nil || !strings.Contains(err.Error(), tc.cause) || tc.status != 0 && statusOf(err) != tc.status {
				t.Errorf("prompt = %+v, %d %v; want %d with %q", got, statusOf(err), err, tc.status, tc.cause)
			}
			wantAsSettled(t, ts.m, was, req.RequestID)
			for _, conv := range ts.prov.Conversations()[before:] {
				if conv.Closes() == 0 {
					t.Error("the conversation it opened is still open")
				}
			}
			waitUntil(t, "the worktree to go again", func() bool { return worktreeGone(was.Worktree.Path) })
			mend()
			if again, err := ts.m.Submit(was.ID, req); err != nil || again.Status != SubmissionAccepted && again.Status != SubmissionQueued {
				t.Fatalf("the same request, the cause gone = %+v, %v", again, err)
			}
			waitSends(t, ts.prov.Last(), 1)
			if now := summaryOf(t, ts.m, was.ID); now.Stage != StageActive || !now.SettledAt.IsZero() {
				t.Errorf("after the message: %q, settled at %v", now.Stage, now.SettledAt)
			}
		})
	}
}

// A message the agent may have got keeps the Thread active and its outcome
// recorded: the same request never goes twice.
func TestAReopenWithAnUncertainSendStaysActive(t *testing.T) {
	t.Parallel()
	ts, _, was := settledThread(t)
	ts.prov.SetOpenHook(func(c *agenttest.Conversation) {
		c.SetSendHook(func(context.Context, string) error {
			return fmt.Errorf("connection lost: %w", agentapi.ErrSubmissionUncertain)
		})
	})
	req := PromptRequest{Text: "go on", RequestID: mustUUID(t), Reopen: true}
	for range 2 {
		if sub, err := ts.m.Submit(was.ID, req); err != nil || sub.Status != SubmissionUncertain {
			t.Fatalf("prompt = %+v, %v", sub, err)
		}
		if got := summaryOf(t, ts.m, was.ID); got.Stage != StageActive || len(ts.prov.Last().Sends()) != 1 {
			t.Fatalf("the thread is %q, sent %q", got.Stage, ts.prov.Last().Sends())
		}
	}
}

// The service that stops before the agent has the message saves the Thread
// settled as it was: the next start knows nothing of the prompt.
func TestAReopenTheServiceStopsInLeavesTheThreadSettled(t *testing.T) {
	t.Parallel()
	ts, _, was := settledThread(t)
	opening := make(chan struct{})
	ts.prov.SetOpenWait(func(ctx context.Context, _ agentapi.OpenRequest) error {
		close(opening)
		<-ctx.Done()
		return ctx.Err()
	})
	id := mustUUID(t)
	answer := make(chan error, 1)
	go func() {
		_, err := ts.m.Submit(was.ID, PromptRequest{Text: "go on", RequestID: id, Reopen: true})
		answer <- err
	}()
	<-opening
	noErr(t, ts.m.Shutdown(t.Context()))
	if err := <-answer; !errors.Is(err, errShuttingDown) {
		t.Errorf("prompt = %v, want %v", err, errShuttingDown)
	}
	wantAsSettled(t, ts.m, was, id)
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	saved := onDisk(t, ts.m.store)
	if web := cfg.Sessions[store.Key(ts.prov.Name(), was.ID)].Web; web.Stage != StageSettled || !web.SettledAt.Equal(was.SettledAt) || web.SettledBy != was.SettledBy || web.Turn != was.State || strings.Contains(saved, id) {
		t.Errorf("saved = %q since %v by %q, turn %q, the prompt %t", web.Stage, web.SettledAt, web.SettledBy, web.Turn, strings.Contains(saved, id))
	}
}

// A stop between the record of the prompt and its send, or just before the
// record: the agent never got the prompt, so nothing of it is saved and the same
// request goes after the restart.
func TestAStopAroundTheRecordOfAReopeningPromptRecordsNothing(t *testing.T) {
	t.Parallel()
	for _, recorded := range []bool{true, false} {
		ts, _, was := settledThread(t)
		s, err := ts.m.lookup(was.ID)
		noErr(t, err)
		id := mustUUID(t)
		sent, saved := ts.m.sentPromptOf(s, turnInput{text: "go on"}, nil, id, false)
		ts.m.mu.Lock()
		err = ts.m.reopenForPromptLocked(s)
		ts.m.mu.Unlock()
		noErr(t, err)
		if recorded {
			noErr(t, ts.m.reservePrompt(s, id, sent, saved, true))
		}
		noErr(t, ts.m.Shutdown(t.Context()))
		if !recorded {
			if err := ts.m.reservePrompt(s, id, sent, saved, true); !errors.Is(err, errShuttingDown) {
				t.Errorf("record after the stop = %v, want %v", err, errShuttingDown)
			}
		}
		wantAsSettled(t, ts.m, was, id)
		if strings.Contains(string(stateJSON(t, ts.m.store)), id) {
			t.Errorf("recorded before the stop %t: the saved state still names the prompt", recorded)
		}
	}
}

// Two pages that write in one settled Thread at once: each message goes, or
// its page hears why not, and the first failure does not take the second.
func TestTwoPagesReopenAThreadAtOnce(t *testing.T) {
	t.Parallel()
	ts, _, was := settledThread(t)
	opening, open := make(chan struct{}), make(chan error)
	ts.prov.SetOpenWait(func(context.Context, agentapi.OpenRequest) error {
		opening <- struct{}{}
		return <-open
	})
	send := func(text string) chan error {
		answer := make(chan error, 1)
		go func() {
			sub, err := ts.m.Submit(was.ID, PromptRequest{Text: text, RequestID: mustUUID(t), Reopen: true})
			if err == nil && sub.Status != SubmissionAccepted {
				err = errors.New(sub.Status + ": " + sub.Error)
			}
			answer <- err
		}()
		return answer
	}
	one := send("one")
	<-opening
	two := send("two")
	open <- errors.New("no runtime")
	if err := <-one; err == nil || !strings.Contains(err.Error(), "no runtime") {
		t.Errorf("the first = %v", err)
	}
	// The second opens the Thread again by itself.
	<-opening
	three := send("three")
	open <- nil
	noErr(t, <-two)
	if err := <-three; !errors.Is(err, errTurnRunning) {
		t.Errorf("the third = %v, want %v", err, errTurnRunning)
	}
	if got := ts.prov.Last().Sends(); len(got) != 1 || got[0] != "two" {
		t.Errorf("sent %q", got)
	}
	if got := summaryOf(t, ts.m, was.ID); got.Stage != StageActive {
		t.Errorf("the thread is %q", got.Stage)
	}
}

// Only the owner's message reopens a settled Thread: another Thread's is refused
// at once. One that comes while the owner's message reopens it waits. When the
// owner's does not go, the Thread is settled as it was, and the sender hears
// that no answer comes: nothing waits in a settled Thread.
func TestAMessageOfAThreadMeetsAReopen(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		// during has message called while the owner's message is on its way,
		// which then fails with the cause, or goes without one.
		during func(ts *testServer, message func())
		cause  string
	}{
		"the agent does not start": {during: func(ts *testServer, message func()) {
			ts.prov.SetOpenWait(func(context.Context, agentapi.OpenRequest) error {
				message()
				return errors.New("no runtime")
			})
		}, cause: "no runtime"},
		"the agent refuses the owner's message": {during: func(ts *testServer, message func()) {
			ts.prov.SetOpenHook(func(c *agenttest.Conversation) {
				c.SetSendHook(func(context.Context, string) error {
					message()
					return errors.New("not signed in")
				})
			})
		}, cause: "not signed in"},
		"the owner's message goes": {during: func(ts *testServer, message func()) {
			ts.prov.SetOpenWait(func(context.Context, agentapi.OpenRequest) error {
				message()
				return nil
			})
		}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts, _, was := settledThread(t)
			messagesOn(t, ts.m)
			sender, conv := createSession(t, ts.m, ts.prov)
			tagAll(ts.m)
			setSession(ts.m, sender.ID, func(*webSession) { ts.m.settings.SendDefault = store.WebSendQueue })
			if res := sendTo(t, conv, "c1", was.ID, "early"); !res.Failed || !strings.Contains(res.Text, "is settled") || len(outboxOf(ts.m, sender.ID)) != 0 {
				t.Fatalf("a message to a settled thread = %+v, kept %+v", res, outboxOf(ts.m, sender.ID))
			}
			id := mustUUID(t)
			wantAsSettled(t, ts.m, was, id)
			tc.during(ts, func() {
				if res := sendTo(t, conv, "c2", was.ID, "count the files"); res.Failed {
					t.Errorf("a message to a thread that reopens = %+v", res)
				}
			})
			_, err := ts.m.Submit(was.ID, PromptRequest{Text: "go on", RequestID: id, Reopen: true})
			ts.prov.SetOpenWait(nil)
			ts.prov.SetOpenHook(nil)
			if tc.cause == "" {
				noErr(t, err)
				got := ts.prov.Last()
				runTurn(got, "o1", "done")
				if sends := waitSends(t, got, 2); sends[0] != "go on" || !strings.Contains(sends[1], "count the files") {
					t.Fatalf("sent %q", sends)
				}
				runTurn(got, "p1", "42 files")
				if sends := waitSends(t, conv, 1); !strings.Contains(sends[0], "42 files") {
					t.Fatalf("the sender got %q", sends)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.cause) {
				t.Fatalf("the owner's message = %v, want %q", err, tc.cause)
			}
			drainNow(ts.m, was.ID)
			wantAsSettled(t, ts.m, was, id)
			if queue := detail(t, ts.m, was.ID).Queue; len(queue) != 0 {
				t.Errorf("in the settled thread waits %+v", queue)
			}
			if x := onlyMessage(t, ts.m); x.Status != peerUndelivered || x.Detail != "it was settled" {
				t.Errorf("the message = %+v", x)
			}
			waitSends(t, conv, 1) // the note wakes the sender
			if note := promptNotes(ts.m, sender.ID); strings.Count(note, "did not answer your message") != 1 || !strings.Contains(note, "it was settled") {
				t.Errorf("note = %q", note)
			}
			waitUntil(t, "the worktree to go again", func() bool { return worktreeGone(was.Worktree.Path) })
			// The owner's message opens it later, alone.
			_, err = ts.m.Submit(was.ID, PromptRequest{Text: "go on", RequestID: id, Reopen: true})
			noErr(t, err)
			runTurn(ts.prov.Last(), "o1", "done")
			drainNow(ts.m, was.ID)
			if sends := ts.prov.Last().Sends(); len(sends) != 1 || sends[0] != "go on" {
				t.Errorf("sent %q", sends)
			}
		})
	}
}

// What uam itself queued in a Thread that reopens leaves with the message of
// another Thread, when the service stops first: the note of its child stays for
// the owner's next message, and the sender's next start tells of the message.
func TestAStopDuringAReopenEndsWhatWaits(t *testing.T) {
	t.Parallel()
	ts, _, was := settledThread(t)
	messagesOn(t, ts.m)
	sender, conv := createSession(t, ts.m, ts.prov)
	tagAll(ts.m)
	setSession(ts.m, was.ID, func(s *webSession) {
		noErr(t, ts.m.reopenForPromptLocked(s))
		ts.m.addChildNoteLocked(s, store.WebChildNote{Key: "k", Thread: "gone", Name: "Child", Text: "uam thread: it ended", Wake: true})
		ts.m.backups.hold = make(chan struct{}) // nothing starts
		ts.m.wakeCreatorLocked(s)
	})
	if res := sendTo(t, conv, "c1", was.ID, "count the files"); res.Failed {
		t.Fatalf("send = %+v", res)
	}
	if queue := detail(t, ts.m, was.ID).Queue; len(queue) != 2 {
		t.Fatalf("waiting = %+v", queue)
	}
	noErr(t, ts.m.Shutdown(t.Context()))
	wantAsSettled(t, ts.m, was, "")
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	saved := cfg.Sessions[store.Key(ts.prov.Name(), was.ID)].Web
	if saved.Stage != StageSettled || len(saved.Queue) != 0 || len(saved.ChildNotes) != 1 {
		t.Errorf("saved %q, queue %s, notes %+v", saved.Stage, saved.Queue, saved.ChildNotes)
	}
	if web := cfg.Sessions[store.Key(ts.prov.Name(), sender.ID)].Web; len(web.SentMessages) != 1 || web.SentMessages[0].Status != peerUndelivered || len(web.ChildNotes) != 1 {
		t.Errorf("the sender's messages %+v, notes %+v", web.SentMessages, web.ChildNotes)
	}
}

// A message with a project file goes to a settled Thread whose worktree was
// removed: the file is looked for once the worktree is back, and until then
// the @ list reads the files of its branch.
func TestReopenWithAFileOfTheRemovedWorktree(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, filepath.Join(repo, "docs"), "")
	path := sum.Worktree.Path
	writeRepoFile(t, path, "docs/notes.md", "only on the branch\n")
	gitIn(t, path, "add", ".")
	gitIn(t, path, "commit", "-q", "-m", "notes")
	_, err := ts.m.Settle(sum.ID)
	noErr(t, err)
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(path) })
	list, err := ts.m.Files(t.Context(), sum.ID, "notes", 50)
	if err != nil || len(list.Files) != 1 || list.Files[0] != (FileEntry{Path: "notes.md", Type: "file"}) {
		t.Errorf("the @ list = %+v, %v", list, err)
	}
	sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Files: []string{"notes.md"}, Reopen: true})
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	prompts := ts.prov.Last().Prompts()
	if len(prompts) != 1 || len(prompts[0].Files) != 1 || prompts[0].Files[0].Path != filepath.Join(path, "docs", "notes.md") {
		t.Fatalf("sent %+v", prompts)
	}
	if _, err := os.Stat(prompts[0].Files[0].Path); err != nil {
		t.Error(err)
	}
}
