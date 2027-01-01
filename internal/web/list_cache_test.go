package web

import (
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The first list snapshot after a service restart has the last report even
// when the owner has not opened a single Thread.
func TestListCacheInColdSnapshot(t *testing.T) {
	t.Parallel()
	m, p := startUsageManager(t, nil, nil)
	row, conv := createSession(t, m, p)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCompleted, Model: "claude-opus"}})
	noErr(t, m.flush())
	// These arrive after the turn's durable change.
	conv.Emit(agentapi.Event{Kind: agentapi.EventUsage, Usage: &agentapi.Usage{AIUnits: 35}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventModelUsage, Models: []agentapi.ModelUsage{{Model: "claude-opus", AIUnits: 32}, {Model: "gpt-5", AIUnits: 3}}})
	diff := DiffStat{Files: 2, Additions: 47, Deletions: 5}
	setSession(m, row.ID, func(s *webSession) { m.setDiffLocked(s, &diff, 2) })
	before := mustSummary(t, m, row.ID)
	noErr(t, m.Shutdown(t.Context()))

	fresh := agenttest.NewProvider("fake", p.Capabilities())
	next := startManager(t, m.store, fresh)
	sub, snapshot, err := next.subscribeView("", true, true, true)
	noErr(t, err)
	defer next.Unsubscribe(sub)
	var rows []SessionSummary
	decodeField(t, parseFrame(t, snapshot), "sessions", &rows)
	if len(rows) != 1 || rows[0].Open || len(fresh.Opens()) != 0 || len(fresh.Reads()) != 0 {
		t.Fatalf("unexpected sessions or provider reads: %d rows, %d opens, %d reads", len(rows), len(fresh.Opens()), len(fresh.Reads()))
	}
	got := rows[0]
	if got.Usage == nil || got.Usage.AIUnits != 35 || got.ModelsUsed == nil || !sameModels(*got.ModelsUsed, *before.ModelsUsed) ||
		got.LastModel != "claude-opus" || got.Diff == nil || *got.Diff != diff || !got.EventAt.Equal(usageT0) || !got.UpdatedAt.Equal(before.UpdatedAt) {
		t.Fatalf("cold row = %+v", got)
	}

	// The last report is for display. A live report replaces it even
	// when it reports less usage or no files.
	setSession(next, row.ID, func(s *webSession) {
		if s.usage.total != nil || s.usage.models != nil || s.budgetSpent() != 0 || s.files.diff != nil || s.files.diffUnsaved != 0 {
			t.Error("the cache changed live accounting or unsaved work")
		}
		next.installHistoryLocked(s, agentapi.History{
			Usage:  &agentapi.Usage{AIUnits: 12},
			Models: []agentapi.ModelUsage{{Model: "gpt-5", Requests: 1}},
		}, nil)
	})
	waitUntil(t, "empty record clears cached changes", func() bool {
		return mustSummary(t, next, row.ID).Diff == nil
	})
	got = mustSummary(t, next, row.ID)
	if got.Usage == nil || got.Usage.AIUnits != 12 || got.ModelsUsed == nil || len(*got.ModelsUsed) != 1 || (*got.ModelsUsed)[0].Model != "gpt-5" || got.Diff != nil {
		t.Fatalf("fresh report = %+v", got)
	}
	noErr(t, next.flush())
	record, _ := loadRecord(t, m.store, "fake", row.ID)
	if c := record.Web.ListCache; c == nil || c.Diff != nil || c.Usage == nil || c.Usage.AIUnits != 12 {
		t.Fatalf("saved cache = %+v", c)
	}
}

func TestListCacheLeavesWithActiveThread(t *testing.T) {
	t.Parallel()
	m, p := startUsageManager(t, nil, nil)
	for _, move := range []func(string) (SessionSummary, error){m.Settle, m.Archive} {
		row, conv := createSession(t, m, p)
		conv.Emit(agentapi.Event{Kind: agentapi.EventUsage, Usage: &agentapi.Usage{AIUnits: 17}})
		noErr(t, m.flush())
		if rec, _ := loadRecord(t, m.store, "fake", row.ID); rec.Web.ListCache == nil {
			t.Fatal("active row was not saved")
		}
		_, err := move(row.ID)
		noErr(t, err)
		if rec, _ := loadRecord(t, m.store, "fake", row.ID); rec.Web.ListCache != nil {
			t.Fatalf("cache kept for a %s thread", rec.Web.Stage)
		}
	}
}

func TestListCacheOldActiveRecordsUseTimingAndTrackedFiles(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	m, id := taskInDir(t, repo)
	noErr(t, m.Shutdown(t.Context()))
	ended := time.Date(2026, 9, 24, 12, 5, 12, 0, time.UTC)
	noErr(t, m.store.Update(func(cfg *store.Config) error {
		web := cfg.Sessions[store.Key("fake", id)].Web
		web.ListCache = nil
		web.TurnTimings = []store.TurnTiming{
			{ID: "first", Model: "gpt-5", EndedAt: ended.Add(-time.Hour), NanoAIU: 123, Calls: 3},
			{ID: "second", EndedAt: ended},
		}
		web.NativePaths = &store.WebNativePaths{Paths: []string{"tracked.txt"}}
		return nil
	}))
	p := agenttest.NewProvider("fake", allCaps)
	next := startManager(t, m.store, p)
	got := mustSummary(t, next, id)
	if got.LastModel != "gpt-5" || !got.EventAt.Equal(ended.Truncate(time.Minute)) || got.ModelsUsed != nil || got.Usage != nil {
		t.Fatalf("legacy timing = %+v", got)
	}
	waitUntil(t, "cached changes of tracked files", func() bool {
		return mustSummary(t, next, id).Diff != nil
	})
	got = mustSummary(t, next, id)
	if *got.Diff != (DiffStat{Files: 1, Additions: 2, Deletions: 1}) || len(p.Opens()) != 0 || len(p.Reads()) != 0 {
		t.Fatalf("legacy diff = %+v, %d opens, %d reads", got.Diff, len(p.Opens()), len(p.Reads()))
	}
}

func TestListCacheOtherRowFacts(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	mr := MergeRequestState{IID: 13, State: "opened", Draft: true}
	s := newSession("thread", "fake", "name", "", "conv", time.Now())
	s.base = StateCompleted
	s.budget.limit = store.Budget{Credits: 25, From: 10}
	s.turn.timings = []TurnTiming{{ID: "old", State: StateCompleted}}
	s.loadListMetadata(&store.WebState{ListCache: &store.WebListCache{
		MergeRequest: mr, Usage: &store.WebListUsage{AIUnits: 27}, Denied: true,
		Diff: &store.WebListDiff{Files: 1, Additions: 2},
	}})
	v := m.budgetViewLocked(s, s.listMetadata().usage)
	if v == nil || v.Spent != 17 || v.Left == nil || *v.Left != 8 || s.budgetSpent() != 0 || m.budgetOverLocked(s) != "" {
		t.Fatalf("cached budget affected enforcement or failed to display: %+v", v)
	}
	if s.deniedLast() != "a request" || s.endingDenial() != nil {
		t.Fatal("cached refusal lost or used as a live refusal")
	}
	s.settle.verdict = &store.WebSettleVerdict{Choice: settleDone, Score: 1}
	if got := m.settleSuggestionLocked(s); got != "" {
		t.Fatalf("showed %q while changes may be unsaved", got)
	}
	if got := s.savedListCache(); got.MergeRequest != mr || !got.Denied || got.Committed {
		t.Fatalf("saved row = %+v", got)
	}
	s.usage.total = &agentapi.Usage{AIUnits: 30}
	s.folder.mergeRequest = MergeRequestState{}
	s.turn.timings = append(s.turn.timings, TurnTiming{ID: "new", State: StateCompleted})
	if got := s.savedListCache(); got.MergeRequest.IID != 0 || got.Denied || got.Usage.AIUnits != 30 {
		t.Fatalf("old values outlived the new report: %+v", got)
	}
}
