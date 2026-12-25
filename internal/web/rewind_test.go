package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type rewindConversation struct {
	*agenttest.Conversation
	mu       sync.Mutex
	previews int
	calls    []string
	preview  func(string) (agentapi.RewindPreview, error)
	rewind   func(event, mode string) (agentapi.RewindResult, error)
}

func (c *rewindConversation) PreviewRewind(_ context.Context, user string) (agentapi.RewindPreview, error) {
	c.mu.Lock()
	c.previews++
	read := c.preview
	c.mu.Unlock()
	return read(user)
}

func (c *rewindConversation) Rewind(_ context.Context, event, mode string) (agentapi.RewindResult, error) {
	c.mu.Lock()
	c.calls = append(c.calls, event+" "+mode)
	run := c.rewind
	c.mu.Unlock()
	return run(event, mode)
}

func (c *rewindConversation) rewinds() int { c.mu.Lock(); defer c.mu.Unlock(); return len(c.calls) }

func secondTurnPreview(string) (agentapi.RewindPreview, error) {
	return agentapi.RewindPreview{UserEventID: "native-second", TailEventID: "native-tail", Turns: 2, Discarded: []string{"u-second", "u-third"}, FilesAvailable: true,
		Files: agentapi.NativeTurnChanges{Status: "available", EventID: "native-second", Files: 1, Additions: 4, Deletions: 1, Entries: []agentapi.NativeTurnFile{{Path: "/work/a.txt", Kind: "modified", Additions: 4, Deletions: 1}}}}, nil
}

// rewindManager has one open Task with three finished owner turns; the
// provider's record after a rewind keeps only the first.
func rewindManager(t *testing.T) (*Manager, *taskForkProvider, *store.Store, SessionSummary, *rewindConversation) {
	t.Helper()
	caps := allCaps
	caps.Fork, caps.Rewind = true, true
	p := &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}
	st := openTestStore(t)
	m := startManager(t, st, p)
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, t.TempDir()), Provider: "fake"})
	noErr(t, err)
	c := p.Last()
	for _, turn := range []string{"first", "second", "third"} {
		finishTurn(c, turn, "reply "+turn)
	}
	rc := &rewindConversation{Conversation: c, preview: secondTurnPreview}
	p.SetHistory(sum.ConversationID, agentapi.History{Items: []agentapi.Item{{ID: "u-first", Kind: agentapi.ItemUser, Text: "first"}, {ID: "a-first", Kind: agentapi.ItemAssistant, Text: "reply first"}}})
	m.mu.Lock()
	m.sessions[sum.ID].conv = rc
	m.mu.Unlock()
	return m, p, st, sum, rc
}

func previewToken(t *testing.T, m *Manager, id string) string {
	t.Helper()
	p, err := m.PreviewRewind(id, "u-second")
	noErr(t, err)
	if p.Turns != 2 || !p.FilesAvailable || p.Files.Files != 1 || p.Token == "" {
		t.Fatalf("preview = %+v", p)
	}
	return p.Token
}

func timingUsers(m *Manager, id string) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for _, t := range m.sessions[id].turn.timings {
		out = append(out, t.UserItemID)
	}
	return out
}

func storedRewind(t *testing.T, st *store.Store, id string) *store.WebRewind {
	t.Helper()
	cfg, err := st.Load()
	noErr(t, err)
	return cfg.Sessions[store.Key("fake", id)].Web.Rewind
}

func TestRewindPreservesEveryNativeOutcome(t *testing.T) {
	t.Parallel()
	text := func(s string) *string { return &s }
	removed := func(n int64) *int64 { return &n }
	for _, tc := range []struct {
		result    agentapi.RewindResult
		state     string
		truncated bool
	}{
		{agentapi.RewindResult{Outcome: "success", EventsRemoved: removed(9), RestoredFiles: []string{"/work/a.txt"}, SkippedFiles: []agentapi.RewindSkip{}}, rewindApplied, true},
		{agentapi.RewindResult{Outcome: "checkpoint-cleanup-failed", Error: text("cleanup"), EventsRemoved: removed(9), RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, rewindApplied, true},
		{agentapi.RewindResult{Outcome: "snapshot-prune-failed", Error: text("prune"), EventsRemoved: removed(0), RestoredFiles: []string{"/work/a.txt"}, SkippedFiles: []agentapi.RewindSkip{}}, rewindApplied, true},
		{agentapi.RewindResult{Outcome: "truncation-failed", Error: text("truncate"), RestoredFiles: []string{"/work/a.txt"}, SkippedFiles: []agentapi.RewindSkip{{Path: "/work/b.txt", Reason: "user-modified"}, {Path: "/work/c.bin", Reason: "skipped-capture"}}}, rewindApplied, false},
		{agentapi.RewindResult{Outcome: "rollback-incomplete", Error: text("rollback"), RestoredFiles: []string{"/work/a.txt"}, SkippedFiles: []agentapi.RewindSkip{}}, rewindApplied, false},
		{agentapi.RewindResult{Outcome: "files-rolled-back", Error: text("restore"), RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, rewindDone, false},
		{agentapi.RewindResult{Outcome: "session-busy", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, rewindDone, false},
		{agentapi.RewindResult{Outcome: "file-change-tracking-disabled", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, rewindDone, false},
		{agentapi.RewindResult{Outcome: "unsupported-remote-session", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, rewindDone, false},
	} {
		t.Run(tc.result.Outcome, func(t *testing.T) {
			m, _, st, sum, rc := rewindManager(t)
			req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
			rc.rewind = func(event, mode string) (agentapi.RewindResult, error) {
				if r := storedRewind(t, st, sum.ID); r == nil || r.State != rewindPending || r.RequestID != req.RequestID || r.UserEventID != event || r.Mode != mode {
					return agentapi.RewindResult{}, errors.New("native rewind had no durable receipt")
				}
				return tc.result, nil
			}
			got, err := m.Rewind(sum.ID, req)
			noErr(t, err)
			if got.State != tc.state || got.Result == nil || !reflect.DeepEqual(*got.Result, tc.result) || rc.calls[0] != "native-second conversation-and-files" {
				t.Fatalf("receipt = %+v %+v, calls %v", got, got.Result, rc.calls)
			}
			want := []string{"u-first", "u-second", "u-third"}
			if tc.truncated {
				want = []string{"u-first"}
			}
			if users := timingUsers(m, sum.ID); !reflect.DeepEqual(users, want) {
				t.Fatalf("timings = %v, want %v", users, want)
			}
			if tc.state == rewindDone {
				if s := detail(t, m, sum.ID); s.Rewind != (RewindStatus{}) || !s.Open || len(s.Items) != 6 || rc.Closes() != 0 {
					t.Fatalf("unapplied outcome changed the task: %+v closes %d", s.SessionSummary, rc.Closes())
				}
				return
			}
			if rc.Closes() != 1 {
				t.Fatal("applied rewind kept the old conversation open")
			}
			waitUntil(t, "authoritative reread", func() bool {
				d, _ := m.Detail(sum.ID)
				return d.History == HistoryLoaded && len(d.Items) == 2 && d.Rewind == (RewindStatus{})
			})
			if r := storedRewind(t, st, sum.ID); r == nil || r.State != rewindDone && r.State != rewindApplied {
				t.Fatalf("stored = %+v", r)
			}
		})
	}
}

// An applied rewind reads the record again only once the old conversation
// has closed: closing is when the provider writes the usage total the reread
// reports, so a reread before it would show a lower total.
func TestRewindRereadsTheRecordAfterTheConversationClosed(t *testing.T) {
	t.Parallel()
	m, p, _, sum, rc := rewindManager(t)
	var mu sync.Mutex
	closed, early := false, false
	reading := make(chan struct{}, 1)
	rc.SetCloseHook(func(context.Context) {
		// A reread started before the close runs while the close waits.
		select {
		case <-reading:
		case <-time.After(500 * time.Millisecond):
		}
		mu.Lock()
		closed = true
		mu.Unlock()
	})
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		mu.Lock()
		early = early || !closed
		mu.Unlock()
		select {
		case reading <- struct{}{}:
		default:
		}
		return agentapi.History{Items: []agentapi.Item{{ID: "u-first", Kind: agentapi.ItemUser, Text: "first"}, {ID: "a-first", Kind: agentapi.ItemAssistant, Text: "reply first"}}}, nil
	})
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{Outcome: "success", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, nil
	}
	_, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)})
	noErr(t, err)
	waitUntil(t, "authoritative reread", func() bool {
		d, _ := m.Detail(sum.ID)
		return d.History == HistoryLoaded && len(d.Items) == 2
	})
	mu.Lock()
	defer mu.Unlock()
	if early || rc.Closes() != 1 {
		t.Fatalf("reread before the close: %t, closes %d", early, rc.Closes())
	}
}

func TestRewindRefusesStalePreviewWithoutNativeRequest(t *testing.T) {
	t.Parallel()
	m, _, st, sum, rc := rewindManager(t)
	token := previewToken(t, m, sum.ID)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		t.Fatal("stale rewind reached the provider")
		return agentapi.RewindResult{}, nil
	}
	rc.preview = func(user string) (agentapi.RewindPreview, error) {
		p, _ := secondTurnPreview(user)
		p.Files.Entries[0].Additions, p.Files.Additions = 5, 5
		return p, nil
	}
	if _, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: token, RequestID: mustUUID(t)}); !errors.Is(err, errRewindStale) {
		t.Fatalf("changed files = %v", err)
	}
	rc.preview = secondTurnPreview
	token = previewToken(t, m, sum.ID)
	m.mu.Lock()
	m.sessions[sum.ID].gen++
	m.mu.Unlock()
	if _, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: token, RequestID: mustUUID(t)}); !errors.Is(err, errRewindStale) {
		t.Fatalf("new generation = %v", err)
	}
	if rc.rewinds() != 0 || storedRewind(t, st, sum.ID) != nil {
		t.Fatal("stale preview left a receipt or reached the provider")
	}
}

func TestRewindDuplicateSubmitRunsOnce(t *testing.T) {
	t.Parallel()
	m, _, _, sum, rc := rewindManager(t)
	release := make(chan struct{})
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		<-release
		n := int64(4)
		return agentapi.RewindResult{Outcome: "success", EventsRemoved: &n, RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, nil
	}
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	const clients = 6
	got := make([]RewindReceipt, clients)
	errs := make([]error, clients)
	var wg sync.WaitGroup
	for i := range clients {
		wg.Go(func() { got[i], errs[i] = m.Rewind(sum.ID, req) })
	}
	waitUntil(t, "native rewind started", func() bool { return rc.rewinds() == 1 })
	close(release)
	wg.Wait()
	for i := range clients {
		if errs[i] != nil || got[i].RequestID != req.RequestID || got[i].Result == nil || got[i].Result.Outcome != "success" {
			t.Fatalf("client %d = %+v, %v", i, got[i], errs[i])
		}
	}
	if rc.rewinds() != 1 {
		t.Fatalf("native rewinds = %d", rc.rewinds())
	}
	req.Mode = agentapi.RewindConversationAndFiles
	if _, err := m.Rewind(sum.ID, req); statusOf(err) != http.StatusConflict || rc.rewinds() != 1 {
		t.Fatalf("reused request ID = %v", err)
	}
}

func TestRewindLostResultHoldsTaskUntilReconciled(t *testing.T) {
	t.Parallel()
	m, p, st, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{}, fmt.Errorf("%w: connection lost", agentapi.ErrRewindUncertain)
	}
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	got, err := m.Rewind(sum.ID, req)
	if err != nil || got.State != rewindUncertain || got.Result != nil {
		t.Fatalf("lost result = %+v, %v", got, err)
	}
	if again, err := m.Rewind(sum.ID, req); err != nil || again.State != rewindUncertain || rc.rewinds() != 1 {
		t.Fatalf("retry = %+v, %v, rewinds %d", again, err, rc.rewinds())
	}
	waitUntil(t, "reread after uncertain result", func() bool { d, _ := m.Detail(sum.ID); return d.History == HistoryLoaded && len(d.Items) == 2 })
	if d := detail(t, m, sum.ID); d.Rewind.State != rewindUncertain || d.Rewind.RequestID != req.RequestID || d.Open {
		t.Fatalf("summary = %+v", d.SessionSummary)
	}
	if users := timingUsers(m, sum.ID); len(users) != 3 {
		t.Fatalf("uncertain rewind pruned timings: %v", users)
	}
	_, err = m.Submit(sum.ID, PromptRequest{Text: "edited", RequestID: mustUUID(t), Mode: ModeSend})
	var webErr *Error
	if !errors.As(err, &webErr) || webErr.Code != "rewind_unreconciled" {
		t.Fatalf("send while uncertain = %v", err)
	}
	if _, err := m.Fork(sum.ID, ForkRequest{UserItemID: "u-first", RequestID: mustUUID(t)}); !errors.Is(err, errRewindUnreconciled) {
		t.Fatalf("fork while uncertain = %v", err)
	}
	if _, err := m.PreviewRewind(sum.ID, "u-first"); !errors.Is(err, errRewindUnreconciled) {
		t.Fatalf("rewind while uncertain = %v", err)
	}
	if len(p.Opens()) != 1 || rc.rewinds() != 1 {
		t.Fatal("uncertain state resumed or rewound again")
	}
	if r := storedRewind(t, st, sum.ID); r == nil || r.State != rewindUncertain || !reflect.DeepEqual(r.Discarded, []string{"u-second", "u-third"}) {
		t.Fatalf("stored = %+v", r)
	}

	// Explicit reconcile proves the boundary is gone before pruning, rereads,
	// and only then releases the Task.
	p.readHook = func(req agentapi.ForkBoundaryRequest) error {
		if req.UserItemID != "u-second" || req.ConversationID != sum.ConversationID {
			return errors.New("wrong boundary check")
		}
		return agentapi.ErrItemNotFound
	}
	if _, err := m.ReconcileRewind(sum.ID, mustUUID(t)); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown request = %v", err)
	}
	done, err := m.ReconcileRewind(sum.ID, req.RequestID)
	if err != nil || done.State != rewindDone {
		t.Fatalf("reconcile = %+v, %v", done, err)
	}
	if users := timingUsers(m, sum.ID); !reflect.DeepEqual(users, []string{"u-first"}) {
		t.Fatalf("timings = %v", users)
	}
	if rc.rewinds() != 1 {
		t.Fatal("reconcile repeated the rewind")
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "edited", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatalf("send after reconcile = %v", err)
	}
}

func TestRewindCancelsFailureRetry(t *testing.T) {
	t.Parallel()
	for _, when := range []string{"during", "after"} {
		t.Run(when, func(t *testing.T) {
			m, p, _, sum, rc := rewindManager(t)
			retryOn(t, m, true)
			failTurn(rc.Conversation, agentapi.ErrorRateLimit)
			waitUntil(t, "retry", func() bool { return pendingRetry(m, sum.ID) != nil })
			s, err := m.lookup(sum.ID)
			noErr(t, err)
			r := pendingRetry(m, sum.ID)
			rc.rewind = func(string, string) (agentapi.RewindResult, error) {
				if when == "during" {
					go m.sendRetry(s, r) // it waits for the rewind
				}
				return rewindResult("success"), nil
			}
			_, err = m.Rewind(sum.ID, resendRequest(t, m, sum.ID, agentapi.RewindConversation).Rewind)
			noErr(t, err)
			if pendingRetry(m, sum.ID) != nil {
				t.Fatal("retry still pending after rewind")
			}
			m.sendRetry(s, r)
			m.mu.Lock()
			queued := len(s.queue.prompts) != 0 || s.queue.sending != nil
			m.mu.Unlock()
			if queued || len(p.Opens()) != 1 {
				t.Fatal("failed turn continued after rewind")
			}
		})
	}
}

func TestRewindPendingReceiptLoadsUncertainAfterRestart(t *testing.T) {
	t.Parallel()
	m, p, st, sum, _ := rewindManager(t)
	noErr(t, m.flush())
	if err := st.Update(func(cfg *store.Config) error {
		rec := cfg.Sessions[store.Key("fake", sum.ID)]
		rec.Web.Rewind = &store.WebRewind{RequestID: "11111111-1111-4111-8111-111111111111", UserItemID: "u-second", State: rewindPending, Mode: agentapi.RewindConversation}
		cfg.Sessions[store.Key("fake", sum.ID)] = rec
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	restarted := startManager(t, st, p)
	got, err := restarted.Summary(sum.ID)
	if err != nil || got.Rewind.State != rewindUncertain {
		t.Fatalf("restart = %+v, %v", got.Rewind, err)
	}
}

func TestRewindReconciliationWakesWriter(t *testing.T) {
	t.Parallel()
	// Leave the persistence loop stopped so no other write can mask a missed wake.
	p := agenttest.NewProvider("fake", allCaps)
	p.SetHistory("conv", agentapi.History{})
	m := NewManager(openTestStore(t), []agentapi.Provider{p})
	defer m.cancel()
	s := newSession("thread", "fake", "test", t.TempDir(), "conv", time.Now())
	s.rewind = &store.WebRewind{RequestID: mustUUID(t), State: rewindUncertain}
	s.persisted = s.key()
	m.sessions[s.id] = s

	done, err := m.ReconcileRewind(s.id, s.rewind.RequestID)
	noErr(t, err)
	if _, dirty := m.dirty[s.id]; !dirty || done.State != rewindDone || len(m.wake) == 0 {
		t.Fatalf("reconciliation: state %q, dirty %v, writer wakes %d", done.State, dirty, len(m.wake))
	}
}

func TestRewindRefusalsChangeNothing(t *testing.T) {
	t.Parallel()
	m, _, st, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) { return agentapi.RewindResult{}, agentapi.ErrBusy }
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	if _, err := m.Rewind(sum.ID, req); statusOf(err) != http.StatusConflict || rc.rewinds() != 1 {
		t.Fatalf("definite refusal = %v", err)
	}
	if r := storedRewind(t, st, sum.ID); r != nil || detail(t, m, sum.ID).Rewind != (RewindStatus{}) {
		t.Fatalf("refused rewind kept its receipt: %+v", r)
	}
	rc.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.PreviewRewind(sum.ID, "u-second"); statusOf(err) != http.StatusConflict {
		t.Fatalf("busy = %v", err)
	}
	rc.EmitTurn(agentapi.TurnCompleted, "")
	rc.EmitInteraction(agentapi.Interaction{ID: "ask", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Title: "?"})
	if _, err := m.PreviewRewind(sum.ID, "u-second"); statusOf(err) != http.StatusConflict {
		t.Fatalf("pending interaction = %v", err)
	}
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	previews := rc.previews
	if _, err := m.PreviewRewind(sum.ID, "u-second"); statusOf(err) != http.StatusConflict || rc.previews != previews {
		t.Fatalf("closed conversation = %v", err)
	}
	if _, err := m.PreviewRewind(sum.ID, "bad\nid"); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("invalid owner = %v", err)
	}
}

func TestRewindHoldRefusesCommands(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _, wrapped := commandManager(t)
	var calls int
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		calls++
		return &agentapi.CommandResult{Kind: "text", Text: "ran"}, nil
	}
	m.mu.Lock()
	m.sessions[sum.ID].rewind = &store.WebRewind{RequestID: "11111111-1111-4111-8111-111111111111", UserItemID: "u", Mode: agentapi.RewindConversation, State: rewindUncertain}
	m.mu.Unlock()
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); !errors.Is(err, errRewindUnreconciled) || calls != 0 {
		t.Fatalf("command while uncertain = %v, calls %d", err, calls)
	}
}

func TestRewindRefusesAConversationHeldElsewhere(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Fork, caps.Rewind, caps.Import = true, true, true
	p := &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}
	st := openTestStore(t)
	m := startManager(t, st, p)
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, t.TempDir()), Provider: "fake"})
	noErr(t, err)
	c := p.Last()
	for _, turn := range []string{"first", "second", "third"} {
		finishTurn(c, turn, "reply "+turn)
	}
	rc := &rewindConversation{Conversation: c, preview: secondTurnPreview, rewind: func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{Outcome: "success", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, nil
	}}
	m.mu.Lock()
	m.sessions[sum.ID].conv, m.sessions[sum.ID].origin.imported = rc, true
	m.mu.Unlock()
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	p.SetInUse([]string{sum.ConversationID}, nil)
	if _, err := m.Rewind(sum.ID, req); !errors.Is(err, errHeldElsewhere) {
		t.Fatalf("held rewind = %v", err)
	}
	if rc.rewinds() != 0 || storedRewind(t, st, sum.ID) != nil {
		t.Fatal("a conversation held elsewhere was rewound")
	}
}

func TestRewindReleaseOnlyAfterAFailedReconcile(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		err  error
	}{
		{"ambiguous boundary", errors.New("the recorded branch boundary is ambiguous")},
		{"missing conversation", agentapi.ErrConversationNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, p, st, sum, rc := rewindManager(t)
			rc.rewind = func(string, string) (agentapi.RewindResult, error) {
				return agentapi.RewindResult{}, fmt.Errorf("%w: lost", agentapi.ErrRewindUncertain)
			}
			req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
			if got, err := m.Rewind(sum.ID, req); err != nil || got.State != rewindUncertain {
				t.Fatalf("rewind = %+v, %v", got, err)
			}
			if _, err := m.ReleaseRewind(sum.ID, req.RequestID); statusOf(err) != http.StatusConflict {
				t.Fatalf("release before a failed reconcile = %v", err)
			}
			p.readHook = func(agentapi.ForkBoundaryRequest) error { return tc.err }
			if _, err := m.ReconcileRewind(sum.ID, req.RequestID); err == nil {
				t.Fatal("reconcile established an unreadable boundary")
			}
			if d := detail(t, m, sum.ID); d.Rewind.State != rewindUncertain || !d.Rewind.ReconcileFailed {
				t.Fatalf("after failed reconcile = %+v", d.Rewind)
			}
			noErr(t, m.flush())
			if r := storedRewind(t, st, sum.ID); r == nil || !r.ReconcileFailed {
				t.Fatalf("stored = %+v", r)
			}
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeSend}); !errors.Is(err, errRewindUnreconciled) {
				t.Fatalf("send while held = %v", err)
			}
			if _, err := m.ReleaseRewind(sum.ID, mustUUID(t)); statusOf(err) != http.StatusNotFound {
				t.Fatalf("other request = %v", err)
			}
			got, err := m.ReleaseRewind(sum.ID, req.RequestID)
			if err != nil || got.State != rewindDone || !got.Released || got.Result != nil {
				t.Fatalf("release = %+v, %v", got, err)
			}
			if rc.rewinds() != 1 {
				t.Fatal("release repeated the native rewind")
			}
			if users := timingUsers(m, sum.ID); len(users) != 3 {
				t.Fatalf("release pruned timings without proof: %v", users)
			}
			waitUntil(t, "history refreshed after release", func() bool {
				d, _ := m.Detail(sum.ID)
				return d.History == HistoryLoaded && d.Rewind == (RewindStatus{})
			})
			if r := storedRewind(t, st, sum.ID); r == nil || !r.Released || r.State != rewindDone {
				t.Fatalf("stored = %+v", r)
			}
			if _, err := m.Submit(sum.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
				t.Fatalf("send after release = %v", err)
			}
		})
	}
}

// A released rewind whose record was not read again before a restart still
// drops the notes of what it removed, once the record is read, and only then.
func TestRewindReleasedBeforeARestartDropsTheOldNotes(t *testing.T) {
	t.Parallel()
	m, p, st, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{}, fmt.Errorf("%w: lost", agentapi.ErrRewindUncertain)
	}
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	for _, id := range []string{"u-first", "a-third"} {
		s.memory.notes = append(s.memory.notes, store.WebMemoryNote{Kind: "fact", Quote: "a quote of " + id, ItemID: id, At: s.items.all[s.items.index[id]].Time})
	}
	m.mu.Unlock()
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	// The provider cannot give the record until after the restart.
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		return agentapi.History{}, errors.New("the record is busy")
	})
	_, err := m.Rewind(sum.ID, req)
	noErr(t, err)
	if _, err := m.ReconcileRewind(sum.ID, req.RequestID); err == nil {
		t.Fatal("reconcile read an unreadable record")
	}
	if _, err := m.ReleaseRewind(sum.ID, req.RequestID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Shutdown(t.Context()))
	p.SetReadHook(nil)
	again := startManager(t, st, p)
	if notes := memoryNotesOf(again, sum.ID); len(notes) != 2 {
		t.Fatalf("notes before the record is read = %+v", notes)
	}
	_, err = again.Detail(sum.ID)
	noErr(t, err)
	waitUntil(t, "the notes of the record", func() bool { return len(memoryNotesOf(again, sum.ID)) == 1 })
	if notes := memoryNotesOf(again, sum.ID); notes[0].ItemID != "u-first" {
		t.Errorf("notes = %+v", notes)
	}
	noErr(t, again.flush())
	if r := storedRewind(t, st, sum.ID); r == nil || r.State != rewindDone || !r.Released || rereadOwed(r) {
		t.Errorf("stored = %+v", r)
	}
}

// The native preview reports only the recorded changes, so an outside edit
// of a previewed file after the preview leaves it unchanged. The token also
// binds each previewed file's state on disk: such an edit, even one keeping
// the size and modification time, makes the confirmation stale.
func TestRewindRefusesATokenTakenBeforeAnOutsideEdit(t *testing.T) {
	t.Parallel()
	m, _, st, sum, rc := rewindManager(t)
	own := filepath.Join(t.TempDir(), "a.txt")
	noErr(t, os.WriteFile(own, []byte("agent edit"), 0o600))
	rc.preview = func(user string) (agentapi.RewindPreview, error) {
		p, err := secondTurnPreview(user)
		p.Files.Entries[0].Path = own
		return p, err
	}
	token := previewToken(t, m, sum.ID)
	info, err := os.Stat(own)
	noErr(t, err)
	noErr(t, os.WriteFile(own, []byte("owner edit"), 0o600))
	noErr(t, os.Chtimes(own, info.ModTime(), info.ModTime()))
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		t.Fatal("stale rewind reached the provider")
		return agentapi.RewindResult{}, nil
	}
	for _, mode := range []string{agentapi.RewindConversationAndFiles, agentapi.RewindConversation} {
		if _, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: mode, Token: token, RequestID: mustUUID(t)}); !errors.Is(err, errRewindStale) {
			t.Fatalf("%s after an outside edit = %v", mode, err)
		}
	}
	if rc.rewinds() != 0 || storedRewind(t, st, sum.ID) != nil {
		t.Fatal("stale preview left a receipt or reached the provider")
	}
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{Outcome: "applied"}, nil
	}
	if _, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}); err != nil || rc.rewinds() != 1 {
		t.Fatalf("fresh preview = %v; rewinds %d", err, rc.rewinds())
	}
}

// A flush clones the queued turn records, appends them outside the manager
// lock and then takes them from the queues' front. A rewind that prunes the
// same queues waits for it: pruning in between would leave the flush taking
// more records than the queues hold.
func TestRewindWaitsForAFlushAppendingTheTurnRecordsItPrunes(t *testing.T) {
	t.Parallel()
	for _, reconciled := range []bool{false, true} {
		t.Run(fmt.Sprintf("reconciled=%v", reconciled), func(t *testing.T) {
			m, p, _, sum, rc := rewindManager(t)
			req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
			s := budgetSession(t, m, sum.ID)
			// While the provider answers, the turns' records are queued (a late
			// change capture lands) and a flush gets as far as cloning the
			// queues, as flush does, before the rewind goes on to prune them.
			var todos keptTodos
			var changes keptTurnChanges
			flushing := make(chan struct{})
			flush := func() {
				m.persistMu.Lock()
				m.mu.Lock()
				for _, timing := range s.turn.timings {
					s.todos.unsaved = append(s.todos.unsaved, TurnTodos{TimingID: timing.ID, EndedAt: timing.EndedAt})
					s.turn.unsavedChanges = append(s.turn.unsavedChanges, TurnChanges{TimingID: timing.ID, EndedAt: timing.EndedAt})
				}
				timings := store.CloneTurnTimings(s.turn.timings)
				todos = keptTodos{s: s, records: slices.Clone(s.todos.unsaved), timings: timings}
				changes = keptTurnChanges{s: s, records: cloneTurnChanges(s.turn.unsavedChanges), timings: timings}
				m.mu.Unlock()
				close(flushing)
			}
			run := func() error { _, err := m.Rewind(sum.ID, req); return err }
			rc.rewind = func(string, string) (agentapi.RewindResult, error) {
				flush()
				return agentapi.RewindResult{Outcome: "success"}, nil
			}
			if reconciled {
				// The result was lost: the prune waits for the reconcile.
				rc.rewind = func(string, string) (agentapi.RewindResult, error) {
					return agentapi.RewindResult{}, fmt.Errorf("%w: connection lost", agentapi.ErrRewindUncertain)
				}
				noErr(t, run())
				p.readHook = func(agentapi.ForkBoundaryRequest) error {
					flush()
					return agentapi.ErrItemNotFound
				}
				run = func() error { _, err := m.ReconcileRewind(sum.ID, req.RequestID); return err }
			}
			done := make(chan error, 1)
			go func() { done <- run() }()
			<-flushing
			if len(todos.records) != 3 || len(changes.records) != 3 {
				t.Fatalf("the flush cloned %d and %d queued records, want 3 of each", len(todos.records), len(changes.records))
			}
			queued := func() int {
				m.mu.Lock()
				defer m.mu.Unlock()
				return len(s.todos.unsaved) + len(s.turn.unsavedChanges)
			}
			// A rewind that does not wait prunes within microseconds of the provider's answer.
			pruned := false
			for deadline := time.Now().Add(100 * time.Millisecond); !pruned && time.Now().Before(deadline); time.Sleep(time.Millisecond) {
				pruned = queued() < len(todos.records)+len(changes.records)
			}
			if !pruned {
				m.appendTurnTodos(todos)
				m.appendTurnChanges(changes)
			}
			m.persistMu.Unlock()
			noErr(t, <-done)
			if pruned {
				t.Fatal("the rewind pruned queued turn records while a flush was appending them")
			}
			if users := timingUsers(m, sum.ID); !reflect.DeepEqual(users, []string{"u-first"}) || queued() != 0 {
				t.Fatalf("after the rewind: timings %v, %d queued turn records", users, queued())
			}
		})
	}
}

func TestRewindRefusesABadRequest(t *testing.T) {
	t.Parallel()
	m, _, _, sum, rc := rewindManager(t)
	good := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	for name, change := range map[string]func(*RewindRequest){
		"request ID": func(r *RewindRequest) { r.RequestID = "again" },
		"message":    func(r *RewindRequest) { r.UserItemID = "bad\nid" },
		"mode":       func(r *RewindRequest) { r.Mode = "files" },
	} {
		req := good
		change(&req)
		if _, err := m.Rewind(sum.ID, req); statusOf(err) != http.StatusBadRequest || rc.rewinds() != 0 {
			t.Errorf("%s = %v, rewinds %d", name, err, rc.rewinds())
		}
	}
}

// earlierRewind gives the Thread the receipt of a rewind that ended before.
func earlierRewind(t *testing.T, m *Manager, id string) *store.WebRewind {
	t.Helper()
	r := &store.WebRewind{RequestID: mustUUID(t), UserItemID: "u-old", Mode: agentapi.RewindConversation, State: rewindDone}
	m.mu.Lock()
	m.sessions[id].rewind = r
	m.dirty[id] = struct{}{}
	m.mu.Unlock()
	noErr(t, m.flush())
	return r
}

// currentRewind is the receipt the Thread has now.
func currentRewind(m *Manager, id string) *store.WebRewind {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].rewind
}

// The receipt is saved before the agent is asked: a rewind whose receipt
// cannot be saved is not asked for, and the receipt before it stays.
func TestRewindThatCannotBeSavedChangesNothing(t *testing.T) {
	t.Parallel()
	m, _, st, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{Outcome: "success", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, nil
	}
	earlier := earlierRewind(t, m, sum.ID)
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	free := fillDisk(t, st)
	_, err := m.Rewind(sum.ID, req)
	wantNoSpace(t, "a rewind", err)
	if statusOf(err) != http.StatusServiceUnavailable || rc.rewinds() != 0 || currentRewind(m, sum.ID) != earlier || len(timingUsers(m, sum.ID)) != 3 {
		t.Fatalf("rewind = %v, rewinds %d, receipt %+v", err, rc.rewinds(), currentRewind(m, sum.ID))
	}
	free()
	if got, err := m.Rewind(sum.ID, req); err != nil || got.State != rewindApplied || rc.rewinds() != 1 {
		t.Fatalf("with space again = %+v, %v, rewinds %d", got, err, rc.rewinds())
	}
}

// A conversation that is replaced while the receipt is saved is not the one
// that was previewed: it is not rewound.
func TestRewindOfAConversationReplacedDuringTheSaveChangesNothing(t *testing.T) {
	t.Parallel()
	m, _, _, sum, rc := rewindManager(t)
	earlier := earlierRewind(t, m, sum.ID)
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	m.persistMu.Lock()
	result := make(chan error, 1)
	go func() {
		_, err := m.Rewind(sum.ID, req)
		result <- err
	}()
	waitUntil(t, "the receipt", func() bool { r := currentRewind(m, sum.ID); return r != nil && r.State == rewindPending })
	m.mu.Lock()
	m.sessions[sum.ID].gen++
	m.mu.Unlock()
	m.persistMu.Unlock()
	if err := <-result; !errors.Is(err, errRewindStale) || rc.rewinds() != 0 || currentRewind(m, sum.ID) != earlier {
		t.Fatalf("rewind = %v, rewinds %d, receipt %+v", err, rc.rewinds(), currentRewind(m, sum.ID))
	}
}

// A provider that turns out to have no rewind is no longer offered one, and
// the write gate of the folder is open again.
func TestRewindUnsupportedIsNoLongerOffered(t *testing.T) {
	t.Parallel()
	m, _, _, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{}, agentapi.ErrUnsupported
	}
	earlier := earlierRewind(t, m, sum.ID)
	req := RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: previewToken(t, m, sum.ID), RequestID: mustUUID(t)}
	if _, err := m.Rewind(sum.ID, req); statusOf(err) != http.StatusConflict || rc.rewinds() != 1 {
		t.Fatalf("rewind = %v, rewinds %d", err, rc.rewinds())
	}
	m.mu.Lock()
	offered, writes := m.infos["fake"].Capabilities.Rewind, len(m.gitWrites)
	m.mu.Unlock()
	if offered || writes != 0 || currentRewind(m, sum.ID) != earlier {
		t.Fatalf("offered %t, write gates %d, receipt %+v", offered, writes, currentRewind(m, sum.ID))
	}
	if _, err := m.PreviewRewind(sum.ID, "u-second"); statusOf(err) != http.StatusConflict {
		t.Fatalf("preview = %v", err)
	}
}

// The check under the write gate sees a Thread that came to the folder after
// the preview, and restores no files under it.
func TestRewindUnderTheGateRefusesAFolderThatIsNowShared(t *testing.T) {
	t.Parallel()
	m, _, _, sum, _ := rewindManager(t)
	s := budgetSession(t, m, sum.ID)
	r, err := m.readRewind(s, "u-second")
	noErr(t, err)
	noErr(t, m.refuseSharedRewind(s, r))
	_, err = m.Create(CreateRequest{ProjectID: sum.ProjectID, Provider: "fake", Name: "Newcomer"})
	noErr(t, err)
	var refusal *Error
	if err := m.refuseSharedRewind(s, r); !errors.As(err, &refusal) || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "Newcomer") {
		t.Fatalf("shared folder = %v", err)
	}
	r.top = ""
	if err := m.refuseSharedRewind(s, r); !errors.As(err, &refusal) || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "could not verify") {
		t.Fatalf("folder that cannot be checked = %v", err)
	}
}
