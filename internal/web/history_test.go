package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// closedTasks creates one Task per stage in a first run ("" is an active
// Task that failed, so viewing does not open it), stops that run, and
// starts a second one whose provider has each conversation's record.
func closedTasks(t *testing.T, stages ...string) (*Manager, *agenttest.Provider, *store.Store, []SessionSummary) {
	t.Helper()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	project := addProject(t, m, t.TempDir())
	var tasks []SessionSummary
	for _, stage := range stages {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
		noErr(t, err)
		switch stage {
		case StageSettled:
			_, err = m.Settle(sum.ID)
		case StageArchived:
			_, err = m.Archive(sum.ID)
		default:
			prov.Last().EmitTurn(agentapi.TurnWorking, "")
			prov.Last().Emit(agentapi.Event{Kind: agentapi.EventExit, Error: "the CLI died"})
		}
		noErr(t, err)
		tasks = append(tasks, sum)
	}
	noErr(t, m.Shutdown(context.Background()))
	prov2 := agenttest.NewProvider("fake", allCaps)
	for i, task := range tasks {
		prov2.SetHistory(task.ConversationID, agentapi.History{
			Items: []agentapi.Item{
				{ID: fmt.Sprintf("u%d", i), Kind: agentapi.ItemUser, Text: "do it"},
				{ID: fmt.Sprintf("a%d", i), Kind: agentapi.ItemAssistant, Text: "done"},
				{ID: "s1", Kind: agentapi.ItemAssistant, Text: "sub", AgentID: "sa1"},
			},
			Subagents: []agentapi.Subagent{{ID: "sa1", Name: "explore", Status: agentapi.SubagentRunning}},
		})
	}
	m2 := startManager(t, st, prov2)
	for i := range tasks {
		tasks[i] = mustSummary(t, m2, tasks[i].ID)
	}
	return m2, prov2, st, tasks
}

func mustSummary(t *testing.T, m *Manager, id string) SessionSummary {
	t.Helper()
	s, err := m.Summary(id)
	noErr(t, err)
	return s
}

func waitHistory(t *testing.T, m *Manager, id, want string) SessionDetail {
	t.Helper()
	var d SessionDetail
	waitUntil(t, "history "+want, func() bool {
		d = detail(t, m, id)
		return d.History == want
	})
	return d
}

func TestClosedTasksShowTheirTranscriptReadOnlyAfterRestart(t *testing.T) {
	t.Parallel()
	m, prov, st, tasks := closedTasks(t, StageSettled, StageArchived, "")
	before, err := st.Load()
	noErr(t, err)
	for _, task := range tasks {
		sub, snapshot, err := m.Subscribe(task.ID)
		noErr(t, err)
		var snap struct {
			Session SessionDetail `json:"session"`
		}
		noErr(t, json.Unmarshal(parseFrame(t, snapshot).data["session"], &snap.Session))
		if snap.Session.History != HistoryLoading || len(snap.Session.Items) != 0 {
			t.Fatalf("%s snapshot = history %q, %d items", task.Stage, snap.Session.History, len(snap.Session.Items))
		}
		f := frameOf(t, sub, "history")
		var ev historyEvent
		raw, _ := json.Marshal(f.data)
		noErr(t, json.Unmarshal(raw, &ev))
		if ev.SessionID != task.ID || ev.History != HistoryLoaded || len(ev.Items) != 2 || ev.Items[1].Text != "done" ||
			len(ev.Subagents) != 1 || ev.Subagents[0].Status != agentapi.SubagentCancelled {
			t.Fatalf("history event = %+v", ev)
		}
		m.Unsubscribe(sub)

		d := detail(t, m, task.ID)
		if d.History != HistoryLoaded || len(d.Items) != 2 || d.Stage != task.Stage || d.State != task.State || d.Open || !d.UpdatedAt.Equal(task.UpdatedAt) {
			t.Fatalf("%s detail = %+v", task.Stage, d)
		}
		sa, err := m.Subagent(task.ID, "sa1")
		if err != nil || len(sa.Items) != 1 || sa.Items[0].Text != "sub" {
			t.Fatalf("subagent = %+v, %v", sa, err)
		}
	}
	if len(prov.Opens()) != 0 || len(prov.Reads()) != 3 {
		t.Fatalf("viewing opened %d conversations and read %d", len(prov.Opens()), len(prov.Reads()))
	}
	// Still read-only: nothing is sent, and the settings stay as they are.
	for _, task := range tasks[:2] {
		if _, err := m.Submit(task.ID, PromptRequest{Text: "more", RequestID: mustUUID(t), Mode: ModeSend}); statusOf(err) != http.StatusConflict {
			t.Fatalf("prompt to a %s task = %v", task.Stage, err)
		}
		if _, err := m.SetMode(task.ID, "yolo"); statusOf(err) != http.StatusConflict {
			t.Fatalf("mode change of a %s task = %v", task.Stage, err)
		}
	}
	noErr(t, m.flush())
	after, err := st.Load()
	noErr(t, err)
	for key, rec := range before.Sessions {
		got := after.Sessions[key]
		// Opening records the Task as read for the badge; nothing else.
		if rec.Web != nil && got.Web != nil && rec.Web.UnseenEnd && !got.Web.UnseenEnd {
			web := *rec.Web
			web.UnseenEnd = false
			rec.Web = &web
		}
		was, _ := json.Marshal(rec)
		now, _ := json.Marshal(got)
		if string(was) != string(now) {
			t.Fatalf("viewing changed %s:\n%s\n%s", key, was, now)
		}
	}
}

func TestHistoryLoadsAreSharedAndAtMostTwoRun(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, StageSettled, StageSettled, StageArchived)
	release := make(chan struct{})
	var mu sync.Mutex
	running, peak := 0, 0
	prov.SetReadHook(func(ctx context.Context, req agentapi.ReadRequest) (agentapi.History, error) {
		mu.Lock()
		running++
		peak = max(peak, running)
		mu.Unlock()
		defer func() { mu.Lock(); running--; mu.Unlock() }()
		select {
		case <-release:
		case <-ctx.Done():
			return agentapi.History{}, ctx.Err()
		}
		return agentapi.History{Items: []agentapi.Item{{ID: "u", Kind: agentapi.ItemUser, Text: req.ConversationID}}}, nil
	})
	for range 3 {
		for _, task := range tasks {
			if d := detail(t, m, task.ID); d.History != HistoryLoading {
				t.Fatalf("detail = %q, want loading at once", d.History)
			}
		}
	}
	waitUntil(t, "two reads", func() bool { return len(prov.Reads()) == 2 })
	time.Sleep(50 * time.Millisecond)
	if n := len(prov.Reads()); n != 2 {
		t.Fatalf("%d reads started, want 2 while both slots are busy", n)
	}
	close(release)
	for _, task := range tasks {
		if d := waitHistory(t, m, task.ID, HistoryLoaded); len(d.Items) != 1 || d.Items[0].Text != task.ConversationID {
			t.Fatalf("items = %+v", d.Items)
		}
	}
	if n := len(prov.Reads()); n != 3 || peak != 2 {
		t.Fatalf("reads = %d, peak = %d; want one per task and at most two at once", n, peak)
	}
	if reads := prov.Reads(); reads[0].Workdir == "" || !slices.ContainsFunc(reads, func(r agentapi.ReadRequest) bool { return r.ConversationID == tasks[0].ConversationID }) {
		t.Fatalf("reads = %+v", reads)
	}
}

func TestFailedHistoryReadLeavesTheTaskAsItWas(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, StageSettled)
	task := tasks[0]
	prov.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		return agentapi.History{}, errors.New("CLI \x1b[31mcrashed")
	})
	detail(t, m, task.ID)
	d := waitHistory(t, m, task.ID, HistoryUnavailable)
	if d.HistoryReason != "could not read the recorded transcript: CLI crashed" || d.Stage != StageSettled || d.State != task.State || len(d.Items) != 0 {
		t.Fatalf("detail = %+v", d)
	}
	// Viewing again soon does not read again; after historyRetry it does.
	detail(t, m, task.ID)
	if n := len(prov.Reads()); n != 1 {
		t.Fatalf("reads = %d", n)
	}
	prov.SetReadHook(nil)
	prov.ForgetConversation(task.ConversationID)
	later := time.Now().Add(historyRetry + time.Second)
	m.mu.Lock()
	m.now = func() time.Time { return later }
	m.mu.Unlock()
	detail(t, m, task.ID)
	waitUntil(t, "second read", func() bool { return len(prov.Reads()) == 2 })
	d = waitHistory(t, m, task.ID, HistoryUnavailable)
	if !strings.Contains(d.HistoryReason, "no longer exists") || d.Stage != StageSettled {
		t.Fatalf("detail = %+v", d)
	}
}

// A conversation the provider no longer has is warned about once per
// process: the reads after historyRetry are debug lines.
func TestGoneConversationIsWarnedAboutOnce(t *testing.T) {
	logs := &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	m, prov, _, tasks := closedTasks(t, StageSettled)
	task := tasks[0]
	prov.ForgetConversation(task.ConversationID)
	start := time.Now()
	for i := range 3 {
		later := start.Add(time.Duration(i) * (historyRetry + time.Second))
		m.mu.Lock()
		m.now = func() time.Time { return later }
		m.mu.Unlock()
		detail(t, m, task.ID)
		waitUntil(t, "the read", func() bool { return len(prov.Reads()) == i+1 })
		if d := waitHistory(t, m, task.ID, HistoryUnavailable); !strings.Contains(d.HistoryReason, "no longer exists") {
			t.Fatalf("detail = %+v", d)
		}
	}
	count := func(level string) int {
		return strings.Count(logs.String(), "level="+level+` msg="read web task transcript failed"`)
	}
	if warned, debug := count("WARN"), count("DEBUG"); warned != 1 || debug != 2 {
		t.Fatalf("three failed reads logged %d at warn and %d at debug, want 1 and 2", warned, debug)
	}
}

func TestIdleHistoryIsDroppedAndReadAgain(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, StageSettled, StageArchived)
	settled, archived := tasks[0], tasks[1]
	detail(t, m, settled.ID)
	detail(t, m, archived.ID)
	waitHistory(t, m, settled.ID, HistoryLoaded)
	waitHistory(t, m, archived.ID, HistoryLoaded)
	watch, _, err := m.Subscribe(archived.ID)
	noErr(t, err)
	later := time.Now().Add(historyIdle + time.Second)
	m.mu.Lock()
	m.now = func() time.Time { return later }
	m.mu.Unlock()
	m.evictHistories()
	m.mu.Lock()
	s, a := m.sessions[settled.ID], m.sessions[archived.ID]
	settledGone, archivedKept := len(s.items) == 0 && len(s.subagents) == 0 && s.history == "", len(a.items) == 3
	m.mu.Unlock()
	if !settledGone || !archivedKept {
		t.Fatalf("after idle: settled dropped %v, watched archived kept %v", settledGone, archivedKept)
	}
	m.Unsubscribe(watch)
	if d := detail(t, m, settled.ID); d.History != HistoryLoading {
		t.Fatalf("view after eviction = %q", d.History)
	}
	waitHistory(t, m, settled.ID, HistoryLoaded)
	if n := len(prov.Reads()); n != 3 {
		t.Fatalf("reads = %d, want the dropped transcript read again", n)
	}
}

func TestOpenTranscriptsAreNotDropped(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "hi"})
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(historyIdle + time.Hour)
	m.mu.Lock()
	m.now = func() time.Time { return later }
	m.mu.Unlock()
	m.evictHistories()
	if d := detail(t, m, sum.ID); d.History != HistoryLoaded || len(d.Items) != 1 || len(prov.Reads()) != 0 {
		t.Fatalf("detail = %+v, reads %d", d, len(prov.Reads()))
	}
}

func TestHistoryBoundCountsEncodedBytes(t *testing.T) {
	original := maxHistoryBytes
	t.Cleanup(func() { maxHistoryBytes = original })
	size := func(v any) int {
		data, err := json.Marshal(v)
		noErr(t, err)
		return len(data) + 1
	}
	child := &agentapi.Subagent{ID: "child<&>"}
	old := &agentapi.Subagent{ID: strings.Repeat("x", 4096)}
	item := agentapi.Item{ID: "new", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Output: strings.Repeat("<&>\n\xff\u2028", 32)}}
	for _, extra := range []int{0, 1} {
		maxHistoryBytes = size(child) + size(item) - extra
		s := &webSession{subagents: []*agentapi.Subagent{old, child}, items: []agentapi.Item{item}}
		(&Manager{}).boundHistoryLocked(s)
		want := size(child) + (1-extra)*size(item)
		if !s.truncated || len(s.subagents) != 1 || s.subIdx[child.ID] != child || len(s.items) != 1-extra || s.historyBytes != want {
			t.Fatalf("limit %d retained %d children, %d items and %d bytes, want %d bytes", maxHistoryBytes, len(s.subagents), len(s.items), s.historyBytes, want)
		}
	}
}

func TestHistoryFrameStaysBelowSubscriberLimit(t *testing.T) {
	origHist, origSub := maxHistoryBytes, subscriberBytes
	maxHistoryBytes, subscriberBytes = 32<<10, 64<<10
	t.Cleanup(func() { maxHistoryBytes, subscriberBytes = origHist, origSub })
	m, prov, _, tasks := closedTasks(t, StageArchived)
	h := agentapi.History{}
	for i := range 10 {
		h.Items = append(h.Items, agentapi.Item{ID: fmt.Sprint(i), Kind: agentapi.ItemAssistant, Text: strings.Repeat("<", 2<<10)})
	}
	unbounded, err := encodeFrame("history", historyEvent{Items: h.Items})
	if err != nil || len(unbounded) <= subscriberBytes {
		t.Fatalf("fixture frame size = %d, %v", len(unbounded), err)
	}
	prov.SetHistory(tasks[0].ConversationID, h)
	sub, _, err := m.Subscribe(tasks[0].ID)
	noErr(t, err)
	t.Cleanup(func() { m.Unsubscribe(sub) })
	f := frameOf(t, sub, "history")
	frame, err := json.Marshal(f.data)
	noErr(t, err)
	var event historyEvent
	noErr(t, json.Unmarshal(frame, &event))
	if len(frame) >= subscriberBytes || !event.Truncated || len(event.Items) == 0 || event.Items[len(event.Items)-1].ID != "9" {
		t.Fatalf("history frame = %d bytes, truncated %v, items %d", len(frame), event.Truncated, len(event.Items))
	}
	d := detail(t, m, tasks[0].ID)
	if d.Seq < event.Seq || d.Seq == 0 {
		t.Fatalf("detail seq %d before history %d", d.Seq, event.Seq)
	}
}

func TestHistoryBudgetEvictsLeastRecentlyViewed(t *testing.T) {
	origBudget := maxCachedHistoryBytes
	maxCachedHistoryBytes = 64 << 10
	t.Cleanup(func() { maxCachedHistoryBytes = origBudget })
	m, prov, _, tasks := closedTasks(t, StageArchived, StageArchived, StageArchived, StageArchived, StageArchived, StageArchived)
	h := agentapi.History{}
	for i := range 3 {
		h.Items = append(h.Items, agentapi.Item{ID: fmt.Sprint(i), Kind: agentapi.ItemAssistant, Text: strings.Repeat("x", 4<<10)})
	}
	for _, task := range tasks {
		prov.SetHistory(task.ConversationID, h)
	}
	for _, task := range tasks[:5] {
		waitHistory(t, m, task.ID, HistoryLoaded)
	}
	// Refresh the oldest: the second Task is now the eviction candidate.
	_ = detail(t, m, tasks[0].ID)
	waitHistory(t, m, tasks[5].ID, HistoryLoaded)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sessions[tasks[0].ID].history != HistoryLoaded || m.sessions[tasks[1].ID].history != "" {
		t.Fatal("budget did not evict the least recently viewed history")
	}
	total := 0
	for _, s := range m.sessions {
		if s.historyRead {
			total += s.historyBytes
		}
	}
	if total > maxCachedHistoryBytes {
		t.Fatalf("cached %d bytes", total)
	}
}

func TestDeleteCancelsHistoryLoad(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, StageArchived)
	started, cancelled := make(chan struct{}), make(chan struct{})
	prov.SetReadHook(func(ctx context.Context, _ agentapi.ReadRequest) (agentapi.History, error) {
		close(started)
		<-ctx.Done()
		close(cancelled)
		return agentapi.History{}, ctx.Err()
	})
	_ = detail(t, m, tasks[0].ID)
	<-started
	noErr(t, m.Delete(tasks[0].ID))
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("deleted Task kept reading history")
	}
}

func TestSendCancelsReadWithoutOverwritingLiveHistory(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, "")
	started, cancelled := make(chan struct{}), make(chan struct{})
	prov.SetReadHook(func(ctx context.Context, _ agentapi.ReadRequest) (agentapi.History, error) {
		close(started)
		<-ctx.Done()
		close(cancelled)
		return agentapi.History{Items: []agentapi.Item{{ID: "stale", Text: "stale"}}}, nil
	})
	_ = detail(t, m, tasks[0].ID)
	<-started
	if sub, err := m.Submit(tasks[0].ID, PromptRequest{Text: "go", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("send = %+v, %v", sub, err)
	}
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("send left read running")
	}
	if d := detail(t, m, tasks[0].ID); d.History != HistoryLoaded || slices.ContainsFunc(d.Items, func(it agentapi.Item) bool { return it.ID == "stale" }) {
		t.Fatalf("detail after send = %+v", d)
	}
}

// checkRecord is a provider record of n completed test commands, each with
// about 4 KB of output and no exit code: the items that cost most to read.
func checkRecord(n int) []agentapi.Item {
	out := strings.Repeat("ok  \texample.com/pkg/thing\t0.123s\n--- PASS: TestThing (0.00s)\n", 80)[:4<<10]
	items := make([]agentapi.Item, n)
	for i := range items {
		items[i] = agentapi.Item{ID: fmt.Sprint("t", i), Kind: agentapi.ItemTool, Time: usageT0.Add(time.Duration(i) * time.Second),
			Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"go test ./internal/..."}`, Output: out}}
	}
	return items
}

// longestLockWait runs run and reports the longest anything waited for the
// manager lock meanwhile, and how long run took.
func longestLockWait(m *Manager, run func()) (waited, ran time.Duration) {
	stop, result := make(chan struct{}), make(chan time.Duration)
	go func() {
		var longest time.Duration
		for {
			select {
			case <-stop:
				result <- longest
				return
			default:
			}
			start := time.Now()
			m.mu.Lock()
			_ = m.closed
			m.mu.Unlock()
			longest = max(longest, time.Since(start))
			time.Sleep(100 * time.Microsecond)
		}
	}()
	start := time.Now()
	run()
	ran = time.Since(start)
	close(stop)
	return <-result, ran
}

// Reading a long record's evidence (commands, exit codes, test counts) is the
// slow part of showing or reopening a Thread. It runs before the manager lock
// is taken, so every other Thread's events and requests go on meanwhile.
func TestLongRecordIsReadOutsideTheManagerLock(t *testing.T) {
	t.Parallel()
	m, prov, _, tasks := closedTasks(t, "", "")
	// The record is sized to take about half a second to read however fast
	// this run is (the race detector slows the read many times over), so
	// reading it is most of what showing or reopening the Thread takes.
	sample := checkRecord(8)
	notesOf(sample)
	start := time.Now()
	notesOf(sample)
	each := time.Since(start)/time.Duration(len(sample)) + 1
	items := checkRecord(min(max(int(500*time.Millisecond/each), len(sample)), 1000))
	// Not Detail: copying the whole transcript holds the lock too.
	noted := func(id string) int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sessions[id].activity)
	}
	for i, tc := range []struct {
		what string
		run  func(id string)
	}{
		{"showing a closed Thread", func(id string) {
			_ = detail(t, m, id)
			waitUntil(t, "the record", func() bool { return noted(id) > 0 })
		}},
		{"reopening a Thread", func(id string) {
			if sub, err := m.Submit(id, PromptRequest{Text: "go", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
				t.Fatalf("send = %+v, %v", sub, err)
			}
		}},
	} {
		id := tasks[i].ID
		prov.SetHistory(tasks[i].ConversationID, agentapi.History{Items: items})
		waited, ran := longestLockWait(m, func() { tc.run(id) })
		if got := noted(id); got < len(items) {
			t.Fatalf("%s noted %d of %d items", tc.what, got, len(items))
		}
		// Read under the lock, the record would hold it for most of the time.
		if waited > ran/3 {
			t.Errorf("%s took %v and held the manager lock for %v of it", tc.what, ran, waited)
		}
	}
}
