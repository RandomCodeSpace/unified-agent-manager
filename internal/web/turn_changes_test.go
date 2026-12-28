package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type turnChangeConversation struct {
	agentapi.Conversation
	read func(context.Context, string) (agentapi.NativeTurnChanges, error)
}

func (c *turnChangeConversation) TurnChanges(ctx context.Context, user string) (agentapi.NativeTurnChanges, error) {
	return c.read(ctx, user)
}

func nativeTurnFacts(event string, added int64) agentapi.NativeTurnChanges {
	return agentapi.NativeTurnChanges{Status: "available", EventID: event, Files: 1, Additions: added, Deletions: 1, Entries: []agentapi.NativeTurnFile{{Path: "/work/same.txt", Kind: "modified", Additions: added, Deletions: 1}}}
}
func waitTurnChanges(t *testing.T, m *Manager, id, status string) TurnTiming {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		timings := detail(t, m, id).TurnTimings
		if len(timings) > 0 && timings[len(timings)-1].Changes != nil && timings[len(timings)-1].Changes.Status == status {
			return timings[len(timings)-1]
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("native turn snapshot did not settle")
	return TurnTiming{}
}
func ownTurnChangeReader(m *Manager, id string, c *agenttest.Conversation, read func(context.Context, string) (agentapi.NativeTurnChanges, error)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	s.files.native = true
	s.conv = &turnChangeConversation{Conversation: c, read: read}
	// The native rows name files in /work: the Thread's folder for them.
	s.workdir, s.realWorkdir = "/work", ""
}

// The capture keeps one read slot until after its final locked application.
// Occupying the other slots, then acquiring the last one, waits for that work
// without changing any production guard through shutdown or a new SDK event.
func finishTurnChangeCapture(t *testing.T, m *Manager, unblock func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for range maxHistoryReads - 1 {
		release, err := m.readSlot(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer release()
	}
	unblock()
	release, err := m.readSlot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
}

func TestTurnChangesTwoTurnsStayImmutableThroughCloseAndReload(t *testing.T) {
	t.Parallel()
	m, p, st := newTestManager(t)
	sum, c := createSession(t, m, p)
	var reads atomic.Int64
	ownTurnChangeReader(m, sum.ID, c, func(_ context.Context, user string) (agentapi.NativeTurnChanges, error) {
		reads.Add(1)
		if user == "first" {
			return nativeTurnFacts("native-first", 2), nil
		}
		return nativeTurnFacts("native-second", 7), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "first", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	first := waitTurnChanges(t, m, sum.ID, "available")
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "second", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnFailed, "partial failure")
	second := waitTurnChanges(t, m, sum.ID, "available")
	for range 40 {
		c.Emit(agentapi.Event{Kind: agentapi.EventTokens, Tokens: &agentapi.TokenUsage{Input: 1, Output: 1}})
	}
	c.EmitTurn(agentapi.TurnCompleted, "") // Duplicate end cannot recapture an older suffix.
	if reads.Load() != 2 {
		t.Fatalf("native reads on tokens/duplicate end=%d", reads.Load())
	}
	encoded, err := json.Marshal(detail(t, m, sum.ID))
	if err != nil || strings.Contains(string(encoded), "/work/same.txt") {
		t.Fatalf("detail retained file rows=%s,%v", encoded, err)
	}
	if first.Changes.Additions != 2 || second.Changes.Additions != 7 || first.ID == second.ID {
		t.Fatalf("owner facts=%+v/%+v", first, second)
	}
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(p.Opens())
	got, err := m.TurnChanges(sum.ID, first.ID)
	if err != nil || got.Counts != *first.Changes || got.Files[0].Additions != 2 {
		t.Fatalf("closed historic=%+v,%v", got, err)
	}
	got.Files[0].Path = "mutated"
	d := detail(t, m, sum.ID)
	d.TurnTimings[0].Changes.Additions = 999
	again, err := m.TurnChanges(sum.ID, first.ID)
	if err != nil || again.Files[0].Path != "/work/same.txt" || again.Counts.Additions != 2 || len(p.Opens()) != opens {
		t.Fatalf("readonly ownership=%+v,%v", again, err)
	}
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	persisted := cfg.Sessions[store.Key(p.Name(), sum.ID)].Web.TurnTimings
	if len(persisted) != 2 || persisted[0].Changes.Additions != 2 {
		t.Fatalf("persisted=%+v", persisted)
	}
	loaded := sessionFromRecord(cfg.Sessions[store.Key(p.Name(), sum.ID)])
	persisted[0].Changes.Additions = 999
	if loaded.turn.timings[0].Changes.Additions != 2 {
		t.Fatal("loaded pointer aliases config")
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	// The rows are read against the Thread's folder: the /work ownTurnChangeReader set, kept for the restart.
	noErr(t, st.Update(func(cfg *store.Config) error {
		rec := cfg.Sessions[store.Key(p.Name(), sum.ID)]
		rec.Workdir = "/work"
		cfg.Sessions[store.Key(p.Name(), sum.ID)] = rec
		return nil
	}))
	restarted := startManager(t, st, agenttest.NewProvider(p.Name(), allCaps))
	after, err := restarted.TurnChanges(sum.ID, first.ID)
	if err != nil || after.Counts.Additions != 2 || after.Files[0].Path != "/work/same.txt" {
		t.Fatalf("reloaded=%+v,%v", after, err)
	}
}

func TestTurnChangesInFlightRejectsLaterActivityAndGeneration(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		invalidate func(*Manager, *webSession, *agenttest.Conversation)
	}{
		{"new owner", func(_ *Manager, _ *webSession, c *agenttest.Conversation) {
			c.EmitItem(agentapi.Item{ID: "new-owner", Kind: agentapi.ItemUser})
		}},
		{"working", func(_ *Manager, _ *webSession, c *agenttest.Conversation) { c.EmitTurn(agentapi.TurnWorking, "") }},
		{"conversation generation", func(m *Manager, s *webSession, _ *agenttest.Conversation) { m.mu.Lock(); s.gen++; m.mu.Unlock() }},
		{"history generation", func(m *Manager, s *webSession, _ *agenttest.Conversation) {
			m.mu.Lock()
			s.history.gen++
			m.mu.Unlock()
		}},
		{"close", func(m *Manager, s *webSession, _ *agenttest.Conversation) { _, _ = m.Close(s.id) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, p, _ := newTestManager(t)
			sum, c := createSession(t, m, p)
			entered, release := make(chan struct{}), make(chan struct{})
			ownTurnChangeReader(m, sum.ID, c, func(ctx context.Context, _ string) (agentapi.NativeTurnChanges, error) {
				close(entered)
				select {
				case <-release:
				case <-ctx.Done():
					return agentapi.NativeTurnChanges{}, ctx.Err()
				}
				return nativeTurnFacts("native", 4), nil
			})
			c.EmitTurn(agentapi.TurnWorking, "")
			c.EmitItem(agentapi.Item{ID: "owner", Kind: agentapi.ItemUser})
			c.EmitTurn(agentapi.TurnCompleted, "")
			select {
			case <-entered:
			case <-time.After(time.Second):
				t.Fatal("read did not start")
			}
			m.mu.Lock()
			s := m.sessions[sum.ID]
			m.mu.Unlock()
			tc.invalidate(m, s, c)
			finishTurnChangeCapture(t, m, func() { close(release) })
			m.mu.Lock()
			got := s.turn.timings[0].Changes
			m.mu.Unlock()
			if got == nil || got.Status != "unknown" {
				t.Fatalf("stale native facts=%+v", got)
			}
		})
	}
}

func TestTurnChangesInFlightRejectsBlockedNextSendBeforeSDKEvents(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	entered, release := make(chan struct{}), make(chan struct{})
	ownTurnChangeReader(m, sum.ID, c, func(ctx context.Context, _ string) (agentapi.NativeTurnChanges, error) {
		close(entered)
		select {
		case <-release:
			return nativeTurnFacts("native-owner", 4), nil
		case <-ctx.Done():
			return agentapi.NativeTurnChanges{}, ctx.Err()
		}
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "owner", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("capture did not start")
	}
	m.mu.Lock()
	s := m.sessions[sum.ID]
	seq, revision, gen, history := s.turn.seq, s.files.nativeRevision, s.gen, s.history.gen
	m.mu.Unlock()
	sendEntered, sendRelease := make(chan struct{}), make(chan struct{})
	c.SetSendHook(func(ctx context.Context, _ string) error {
		close(sendEntered)
		select {
		case <-sendRelease:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	requestID := mustUUID(t)
	sendDone := make(chan error, 1)
	defer func() {
		close(sendRelease)
		select {
		case err := <-sendDone:
			if err != nil {
				t.Errorf("next Send: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Error("next Send did not finish after release")
		}
	}()
	go func() {
		_, err := m.Submit(sum.ID, PromptRequest{Text: "next", RequestID: requestID})
		sendDone <- err
	}()
	select {
	case <-sendEntered:
	case <-time.After(time.Second):
		t.Fatal("next Send did not start")
	}
	m.mu.Lock()
	if s.turn.seq == seq || s.base != StateWorking || s.turn.activeTiming != -1 || s.files.nativeRevision != revision || s.gen != gen || s.history.gen != history || len(s.turn.timings) != 1 || s.turn.timings[0].UserItemID != "owner" {
		m.mu.Unlock()
		t.Fatal("fixture did not preserve the pre-SDK-event submission gap")
	}
	m.mu.Unlock()
	finishTurnChangeCapture(t, m, func() { close(release) })
	m.mu.Lock()
	got := *s.turn.timings[0].Changes
	m.mu.Unlock()
	if got.Status != "unknown" {
		t.Fatalf("old native capture published during next Send: %+v", got)
	}
	// The assertion above runs while Send is blocked, before any event or
	// teardown can independently invalidate the capture.
	select {
	case err := <-sendDone:
		t.Fatalf("Send unexpectedly finished: %v", err)
	default:
	}
}

func TestTurnChangesBoundsUnknownAndHTTPBinding(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, c := createSession(t, ts.m, ts.prov)
	ownTurnChangeReader(ts.m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return nativeTurnFacts("native", 3), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "owner", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCancelled, "")
	timing := waitTurnChanges(t, ts.m, sum.ID, "available")
	path := "/api/sessions/" + sum.ID + "/turns/" + timing.ID + "/changes"
	unauth := ts.do(http.MethodGet, path, "")
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("auth=%d", unauth.Code)
	}
	w := ts.do(http.MethodGet, path, "", withCookie(ts))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("route=%d %s", w.Code, w.Body)
	}
	var rec TurnChanges
	if err := json.Unmarshal(w.Body.Bytes(), &rec); err != nil || rec.Counts.Additions != 3 {
		t.Fatalf("route facts=%+v,%v", rec, err)
	}
	if strings.Contains(w.Body.String(), "patch") {
		t.Fatal("snapshot leaked patch")
	}
	other, _ := createSession(t, ts.m, ts.prov)
	wrong := ts.do(http.MethodGet, "/api/sessions/"+other.ID+"/turns/"+timing.ID+"/changes", "", withCookie(ts))
	if wrong.Code != http.StatusNotFound {
		t.Fatalf("cross Task=%d", wrong.Code)
	}
	f := nativeTurnFacts("native", 3)
	f.Entries[0].Path = strings.Repeat("a", agentapi.MaxTurnChangePathBytes+1)
	if got := checkedTurnChanges(timing, f); got.Counts.Status != "unknown" || len(got.Files) != 0 {
		t.Fatalf("oversized=%+v", got)
	}
	for _, status := range []string{"unknown", "busy", "unsupported"} {
		f := agentapi.NativeTurnChanges{Status: status, Files: 999}
		got := checkedTurnChanges(timing, f)
		if got.Counts.Status != status || got.Counts.Files != 0 {
			t.Fatalf("unavailable=%+v", got)
		}
	}
	clone := store.CloneTurnTimings([]TurnTiming{timing})
	if reflect.ValueOf(clone[0].Changes).Pointer() == reflect.ValueOf(timing.Changes).Pointer() {
		t.Fatal("snapshot pointer aliases")
	}
}

// A tool result landing while no turn runs may postdate a read in flight: that
// read is never applied, a later one is.
func TestTurnChangesInFlightReadsAgainAfterIdleToolResult(t *testing.T) {
	saved := turnChangeRetryWaits
	turnChangeRetryWaits = []time.Duration{5 * time.Millisecond}
	t.Cleanup(func() { turnChangeRetryWaits = saved })
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	entered, release := make(chan struct{}), make(chan struct{})
	var reads atomic.Int64
	ownTurnChangeReader(m, sum.ID, c, func(ctx context.Context, _ string) (agentapi.NativeTurnChanges, error) {
		if reads.Add(1) > 1 {
			return nativeTurnFacts("native", 5), nil
		}
		close(entered)
		select {
		case <-release:
		case <-ctx.Done():
			return agentapi.NativeTurnChanges{}, ctx.Err()
		}
		return nativeTurnFacts("native", 4), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "owner", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("read did not start")
	}
	c.EmitItem(agentapi.Item{ID: "partial", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Status: agentapi.ToolFailed}})
	close(release)
	if got := waitTurnChanges(t, m, sum.ID, "available"); got.Changes.Additions != 5 || reads.Load() != 2 {
		t.Fatalf("changes=%+v reads=%d", got.Changes, reads.Load())
	}
}

// A background subagent still running when the owner's turn ends leaves the
// provider busy, and its result comes in a turn the provider begins on its own.
// The capture reads again once that settled, through the subagent's tool
// results and the CLI's own read of its result landing between the two turns;
// the provider's own turn, with no prompt, has no changes of its own.
func TestTurnChangesReadAgainAfterBusyThroughAProviderTurn(t *testing.T) {
	saved := turnChangeRetryWaits
	turnChangeRetryWaits = make([]time.Duration, 200)
	for i := range turnChangeRetryWaits {
		turnChangeRetryWaits[i] = 5 * time.Millisecond
	}
	t.Cleanup(func() { turnChangeRetryWaits = saved })
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	var settled atomic.Bool
	var reads atomic.Int64
	ownTurnChangeReader(m, sum.ID, c, func(_ context.Context, user string) (agentapi.NativeTurnChanges, error) {
		// The first read is always busy: the background subagent is still running.
		if reads.Add(1) == 1 || !settled.Load() {
			return agentapi.NativeTurnChanges{Status: "busy"}, nil
		}
		return nativeTurnFacts("native-first", 2), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "first", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	c.EmitItem(agentapi.Item{ID: "sub-edit", AgentID: "sub-1", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Status: agentapi.ToolCompleted}})
	c.EmitItem(agentapi.Item{ID: "handover", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "read_agent", Status: agentapi.ToolCompleted}})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the provider's own turn", func() bool {
		timings := detail(t, m, sum.ID).TurnTimings
		return len(timings) == 2 && !timings[1].EndedAt.IsZero()
	})
	if timings := detail(t, m, sum.ID).TurnTimings; timings[0].UserItemID != "first" || timings[0].Changes == nil || timings[0].Changes.Status == "available" || timings[1].UserItemID != "" || timings[1].Changes != nil {
		t.Fatalf("timings before settling = %+v", timings)
	}
	finished := detail(t, m, sum.ID).UpdatedAt
	settled.Store(true)
	deadline := time.Now().Add(3 * time.Second)
	for {
		session := detail(t, m, sum.ID)
		timings := session.TurnTimings
		if timings[0].Changes != nil && timings[0].Changes.Status == "available" {
			if !session.UpdatedAt.Equal(finished) {
				t.Fatalf("late file counts changed thread activity from %v to %v", finished, session.UpdatedAt)
			}
			if timings[0].Changes.Additions != 2 || timings[1].Changes != nil || reads.Load() < 2 {
				t.Fatalf("settled timings = %+v; reads %d", timings, reads.Load())
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the owner turn's changes did not settle: %+v %+v; reads %d", timings[0].Changes, timings[1], reads.Load())
		}
		time.Sleep(time.Millisecond)
	}
}

func TestTurnChangesEmptyDetailPreservesTimingArray(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, _ := createSession(t, m, p)
	encoded, err := json.Marshal(detail(t, m, sum.ID))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(encoded), `"turn_timings":[]`) {
		t.Fatalf("empty timing array changed: %s", encoded)
	}
}

// A file the agent wrote outside the Thread's folder (its session state, the
// temp folder) is no change of the Thread's: the counts leave it out.
func TestTurnChangesLeaveOutFilesOutsideTheThreadFolder(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return agentapi.NativeTurnChanges{Status: "available", EventID: "native", Files: 2, Additions: 25, Deletions: 1, Entries: []agentapi.NativeTurnFile{
			{Path: "/home/u/.copilot/session-state/s1/go-test-all.log", Kind: "created", Additions: 23},
			{Path: "/work/same.txt", Kind: "modified", Additions: 2, Deletions: 1},
		}}, nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "first", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	timing := waitTurnChanges(t, m, sum.ID, "available")
	if got := *timing.Changes; got.Files != 1 || got.Additions != 2 || got.Deletions != 1 {
		t.Fatalf("counts = %+v", got)
	}
	got, err := m.TurnChanges(sum.ID, timing.ID)
	if err != nil || len(got.Files) != 1 || got.Files[0].Path != "/work/same.txt" {
		t.Fatalf("files = %+v, %v", got, err)
	}
}

// A file a shell command wrote counts in the outcome line once the turn's
// native changes list it, as the turn's change chip counts it, and still
// after a turn the provider began on its own. The finish card's "Changed in
// this turn" rows stay the recorded edits.
// The Project's folder is kept by its real path; the agent can name a file in
// it through a link, and the CLI reports the name the agent used.
func TestTurnChangesKeepFilesWrittenThroughALinkToTheFolder(t *testing.T) {
	t.Parallel()
	root := resolvedPath(t.TempDir())
	dir, link := filepath.Join(root, "work"), filepath.Join(root, "link")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir, link); err != nil {
		t.Skipf("symbolic links are unavailable: %v", err)
	}
	facts := agentapi.NativeTurnChanges{Status: "available", EventID: "native", Files: 4, Additions: 10, Deletions: 1, Entries: []agentapi.NativeTurnFile{
		{Path: filepath.Join(link, "new.txt"), Kind: "created", Additions: 1},
		{Path: filepath.Join(dir, "both.txt"), Kind: "created", Additions: 2},
		{Path: filepath.Join(link, "both.txt"), Kind: "modified", Additions: 3, Deletions: 1},
		{Path: filepath.Join(root, "outside.txt"), Kind: "created", Additions: 4},
	}}
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) { return facts, nil })
	m.mu.Lock()
	m.sessions[sum.ID].workdir = dir
	m.mu.Unlock()
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "turn", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	timing := waitTurnChanges(t, m, sum.ID, "available")
	if got := *timing.Changes; got.Files != 2 || got.Additions != 6 || got.Deletions != 1 {
		t.Fatalf("counts=%+v, want the folder's 2 files, +6 -1", got)
	}
	// The rows name each file once, by the folder's own path.
	rec, err := m.TurnChanges(sum.ID, timing.ID)
	want := []agentapi.NativeTurnFile{
		{Path: filepath.Join(dir, "new.txt"), Kind: "created", Additions: 1},
		{Path: filepath.Join(dir, "both.txt"), Kind: "created", Additions: 5, Deletions: 1},
	}
	if err != nil || !slices.Equal(rec.Files, want) {
		t.Fatalf("rows=%+v, %v; want %+v", rec.Files, err, want)
	}
}

func TestOutcomeCountsFilesTheTurnsNativeChangesList(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return nativeTurnFacts("native-shell", 1), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser, Text: "write same.txt"})
	c.EmitItem(agentapi.Item{ID: "sh", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Input: `{"command":"printf done > same.txt"}`, Status: agentapi.ToolCompleted, ExitCode: codeOf(0)}})
	c.EmitItem(agentapi.Item{ID: "a", Kind: agentapi.ItemAssistant, Text: "Wrote same.txt."})
	c.EmitTurn(agentapi.TurnCompleted, "")
	waitTurnChanges(t, m, sum.ID, "available")
	if got := summaryOf(t, m, sum.ID).Outcome; got != "1 file changed" {
		t.Fatalf("outcome after the native changes = %q", got)
	}
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "a2", Kind: agentapi.ItemAssistant, Text: "The background task ended."})
	c.EmitTurn(agentapi.TurnCompleted, "")
	if got := summaryOf(t, m, sum.ID).Outcome; got != "1 file changed" {
		t.Fatalf("outcome after the provider's own turn = %q", got)
	}
	ev, err := m.TurnEvidence(t.Context(), sum.ID, time.Time{}, time.Time{})
	if err != nil || len(ev.Files) != 0 {
		t.Fatalf("evidence files = %+v, %v", ev.Files, err)
	}
}

// A turn whose only writer was a subagent's shell reads by its file count
// once the native changes land, not "Answered; 1 file changed".
func TestOutcomeDropsAnsweredOnceNativeChangesCountFiles(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return nativeTurnFacts("native-sub", 1), nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser, Text: "have a helper write same.txt"})
	c.EmitItem(agentapi.Item{ID: "a", Kind: agentapi.ItemAssistant, Text: "The helper wrote same.txt."})
	c.EmitTurn(agentapi.TurnCompleted, "")
	waitTurnChanges(t, m, sum.ID, "available")
	if got := summaryOf(t, m, sum.ID).Outcome; got != "1 file changed" {
		t.Fatalf("outcome after the native changes = %q", got)
	}
}

// The evidence's "Changed in this turn" rows count the turn's own native
// change of each file, not the file against HEAD, before and after the
// record is written to disk; an edited file the native rows do not list
// gets no counts (F-04).
func TestTurnEvidenceFilesCountTheTurnsOwnChange(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return agentapi.NativeTurnChanges{Status: "available", EventID: "native", Files: 1, Additions: 17, Deletions: 17, Entries: []agentapi.NativeTurnFile{{Path: "/work/calc.py", Kind: "modified", Additions: 17, Deletions: 17}}}, nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser, Text: "edit both"})
	c.EmitItem(agentapi.Item{ID: "e1", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Status: agentapi.ToolCompleted, Input: `{"path":"/work/calc.py"}`}})
	c.EmitItem(agentapi.Item{ID: "e2", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Status: agentapi.ToolCompleted, Input: `{"path":"/work/notes.md"}`}})
	c.EmitTurn(agentapi.TurnCompleted, "")
	waitTurnChanges(t, m, sum.ID, "available")
	check := func(when string) {
		t.Helper()
		ev, err := m.TurnEvidence(t.Context(), sum.ID, time.Time{}, time.Time{})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, f := range ev.Files {
			if f.Additions == nil || f.Deletions == nil {
				got = append(got, f.Path)
				continue
			}
			got = append(got, fmt.Sprintf("%s +%d -%d", f.Path, *f.Additions, *f.Deletions))
		}
		if !slices.Equal(got, []string{"calc.py +17 -17", "notes.md"}) {
			t.Fatalf("%s: files = %q", when, got)
		}
	}
	check("queued")
	noErr(t, m.flush())
	waitUntil(t, "the record written", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sessions[sum.ID].turn.unsavedChanges) == 0
	})
	check("on disk")
}

// A turn kept before files outside the Thread's folder were left out (an
// agent's session-state log) loses that file from its chip counts once a
// viewer reads the Thread, and from its rows when they are read (R-019).
func TestStoredTurnChangesLeaveOutFilesOutsideTheFolder(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, c := createSession(t, m, p)
	scratch := agentapi.NativeTurnFile{Path: "/home/u/.copilot/session-state/s/go-test-all.log", Kind: "created", Additions: 23}
	own := agentapi.NativeTurnFile{Path: "/work/same.txt", Kind: "modified", Additions: 2, Deletions: 1}
	ownTurnChangeReader(m, sum.ID, c, func(context.Context, string) (agentapi.NativeTurnChanges, error) {
		return agentapi.NativeTurnChanges{Status: "available", EventID: "native", Files: 1, Additions: 2, Deletions: 1, Entries: []agentapi.NativeTurnFile{own}}, nil
	})
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser})
	c.EmitTurn(agentapi.TurnCompleted, "")
	timing := waitTurnChanges(t, m, sum.ID, "available")
	noErr(t, m.flush())
	waitUntil(t, "the record written", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sessions[sum.ID].turn.unsavedChanges) == 0
	})
	// What an older build kept: the scratch file in the rows and the counts.
	old := TurnChanges{TimingID: timing.ID, EndedAt: timing.EndedAt, Counts: store.TurnChangeCounts{Status: "available", EventID: "native", Files: 2, Additions: 25, Deletions: 1}, Files: []agentapi.NativeTurnFile{own, scratch}}
	line, err := json.Marshal(old)
	noErr(t, err)
	m.mu.Lock()
	s := m.sessions[sum.ID]
	path := filepath.Join(m.taskUploadDir(sum.ID), turnChangesFile)
	counts := old.Counts
	s.turn.timings[len(s.turn.timings)-1].Changes = &counts
	s.turn.changesOwned = false
	m.mu.Unlock()
	noErr(t, m.store.Records().Write(path, "", append(line, '\n')))

	got, err := m.TurnChanges(sum.ID, timing.ID)
	if err != nil || len(got.Files) != 1 || got.Files[0].Path != own.Path || got.Counts.Files != 1 || got.Counts.Additions != 2 {
		t.Fatalf("rows = %+v, %v", got, err)
	}
	detail(t, m, sum.ID)
	waitUntil(t, "the chip counts filtered", func() bool {
		ch := detail(t, m, sum.ID).TurnTimings[0].Changes
		return ch != nil && ch.Files == 1 && ch.Additions == 2 && ch.Deletions == 1
	})
	if got, err := m.TurnChanges(sum.ID, timing.ID); err != nil || len(got.Files) != 1 || got.Counts.Files != 1 {
		t.Fatalf("rows after the counts = %+v, %v", got, err)
	}
}
