package copilot

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// stampedReader reads fc's journal with the journal cache on. The journal's
// stamp is the returned number: a test adds to it when it changes fc.journal.
func stampedReader(t *testing.T, fc *fakeClient) (*webProvider, *atomic.Int64) {
	t.Helper()
	p, stamp := readerProvider(fc), &atomic.Int64{}
	p.journals.stamp = func(string) (journalStamp, bool) { return journalStamp{size: stamp.Load()}, true }
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p, stamp
}

func TestJournalCacheAnswersRepeatedReadsWithoutTheCLI(t *testing.T) {
	t.Parallel()
	journal := slices.Concat(windowJournal(8), subagentJournal(6), planJournal(t), []copilot.SessionEvent{
		ev("r1", &rpc.SessionFusionResolvedData{FusionID: "f1", SyntheticModel: "hydrafusion-max", Pattern: rpc.FusionPatternCritique, PrimaryModel: "claude-opus-5.5", PhasePlan: []rpc.FusionPhasePlanStep{{Kind: rpc.FusionPhaseKindDraft, Role: "solver"}}}),
		ev("p1", &rpc.AssistantFusionPhaseCompletedData{FusionID: "f1", PhaseID: "f1:phase:0", PhaseKind: rpc.FusionPhaseKindDraft, Role: "solver", Model: "claude-opus-5.5", Status: rpc.FusionPhaseStatusSucceeded, DurationMs: 90000}),
		agentEv("edit-1", "sub", editComplete(recordedEditPatch, true)),
		ev("am", &rpc.SessionAutoModeResolvedData{ChosenModel: "gpt-6-luna"}),
	})
	ctx, read := context.Background(), agentapi.ReadRequest{ConversationID: "c1"}
	diff := func(event string) func(*webProvider) (any, error) {
		return func(p *webProvider) (any, error) {
			return p.ReadItemDiff(ctx, agentapi.ItemDiffRequest{ReadRequest: read, AgentID: "sub", ItemID: "tool", EventID: event, Path: "/work/file.txt"})
		}
	}
	window := func(req agentapi.WindowRequest) func(*webProvider) (any, error) {
		req.ReadRequest = read
		return func(p *webProvider) (any, error) { return p.ReadHistoryWindow(ctx, req) }
	}
	reads := map[string]func(*webProvider) (any, error){
		"window around an item":  window(agentapi.WindowRequest{ItemID: "u004", Before: 4, After: 2}),
		"newest window":          window(agentapi.WindowRequest{Before: 3}),
		"window from the start":  window(agentapi.WindowRequest{ItemID: "u001", Before: 10}),
		"subagent's window":      window(agentapi.WindowRequest{AgentID: "sub", Before: 3}),
		"window of no such item": window(agentapi.WindowRequest{ItemID: "zzz", Before: 3}),
		"subagents": func(p *webProvider) (any, error) {
			return p.ReadSubagents(ctx, agentapi.SubagentRequest{ReadRequest: read, AgentID: "sa004", Before: 2})
		},
		"fusion": func(p *webProvider) (any, error) { return p.ReadFusion(ctx, read) },
		"plan":   func(p *webProvider) (any, error) { return p.ReadPlanReview(ctx, read, "r2") },
		"standard pick": func(p *webProvider) (any, error) {
			client, err := p.ensureStarted(ctx)
			mustOK(t, err)
			return p.readStandardPick(ctx, client, read.ConversationID)
		},
		"item diff":                  diff("edit-1"),
		"item diff of no such event": diff("zzz"),
		"branch boundary":            boundaryRead("u003"),
		"boundary of no such prompt": boundaryRead("zzz"),
	}
	for name, do := range reads {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			// No journal file: this provider keeps nothing.
			want, wantErr := do(readerProvider(&fakeClient{journal: journal, pageSize: 7}))
			if found := !strings.Contains(name, "no such"); found != (wantErr == nil) {
				t.Fatalf("the journal reads %+v, %v", want, wantErr)
			}
			fc := &fakeClient{journal: journal, pageSize: 7}
			p, _ := stampedReader(t, fc)
			for n := range 3 {
				got, err := do(p)
				if !reflect.DeepEqual(got, want) || fmt.Sprint(err) != fmt.Sprint(wantErr) {
					t.Fatalf("read %d = %+v, %v\nwant %+v, %v", n, got, err, want, wantErr)
				}
			}
			if pages := (len(journal) + 6) / 7; len(fc.reads) != pages {
				t.Fatalf("the CLI served %d pages for three reads, want one journal of %d", len(fc.reads), pages)
			}
		})
	}
}

// boundaryRead reads the boundary of the root prompt user in c1, with its
// rewind suffix.
func boundaryRead(user string) func(*webProvider) (any, error) {
	return func(p *webProvider) (any, error) {
		client, err := p.ensureStarted(context.Background())
		if err != nil {
			return nil, err
		}
		boundary, suffix, turns, err := p.readBoundary(context.Background(), client, agentapi.ForkBoundaryRequest{ConversationID: "c1", UserItemID: user})
		return []any{boundary, suffix, turns}, err
	}
}

// The kept lookups read exactly what the journal does: over random journals
// of every event a boundary reads, of repeated and unusable IDs and of
// recorded edits, each read three times and again once the journal grew.
func TestKeptLookupsMatchTheJournal(t *testing.T) {
	t.Parallel()
	ctx, rng := context.Background(), rand.New(rand.NewPCG(3, 4))
	autopilot, steering := rpc.SessionModeAutopilot, rpc.UserMessageDeliverySteering
	outcomes := []rpc.TaskCompletionOutcome{rpc.TaskCompletionOutcomeCompleted, rpc.TaskCompletionOutcomeContinue, rpc.TaskCompletionOutcomeBlocked}
	agents, paths := []string{"", "", "", "child"}, []string{"/work/file.txt", "/work/other.txt"}
	seq := 0
	event := func() copilot.SessionEvent {
		seq++
		id := fmt.Sprint("e", seq)
		var data rpc.SessionEventData
		switch rng.IntN(9) {
		case 0, 1:
			m := userMessage(fmt.Sprint("u", rng.IntN(40)), rpc.UserMessageDeliveryIdle, "prompt")
			switch rng.IntN(8) {
			case 0:
				m.Delivery = &steering
			case 1:
				m.IsAutopilotContinuation = copilot.Bool(true)
			case 2:
				m.MessageID = nil // owned by its event ID
			}
			data = m
		case 2:
			data = &rpc.AssistantTurnStartData{TurnID: id}
		case 3:
			data = &rpc.AssistantMessageData{MessageID: id, ToolRequests: make([]rpc.AssistantMessageToolRequest, rng.IntN(2))}
		case 4:
			data = &rpc.AssistantTurnEndData{TurnID: id}
		case 5:
			d := &rpc.SessionTaskCompleteData{}
			if i := rng.IntN(len(outcomes) + 1); i < len(outcomes) {
				d.Outcome = &outcomes[i]
			}
			data = d
		case 6:
			d := &rpc.SessionIdleData{}
			if rng.IntN(2) == 0 {
				d.Mode = &autopilot
			}
			if rng.IntN(4) == 0 {
				d.Aborted = copilot.Bool(true)
			}
			data = d
		default:
			d := editComplete(recordedEditPatch, true)
			d.ToolCallID, d.FileEdits[0].Path = fmt.Sprint("tool", rng.IntN(2)), paths[rng.IntN(2)]
			if rng.IntN(6) == 0 {
				d.FileEdits = append(d.FileEdits, d.FileEdits[0]) // an ambiguous path
			}
			id, data = fmt.Sprint("edit", rng.IntN(12)), d // event IDs that repeat
		}
		if rng.IntN(400) == 0 {
			id = "" // an event without a usable ID
		}
		e := ev(id, data)
		if agent := agents[rng.IntN(len(agents))]; agent != "" {
			e.AgentID = &agent
		}
		return e
	}
	seen := map[string]int{}
	for round := range 150 {
		plain, fc := &fakeClient{}, &fakeClient{}
		uncached := readerProvider(plain)
		t.Cleanup(func() { _ = uncached.Shutdown(ctx) })
		p, stamp := stampedReader(t, fc)
		var journal []copilot.SessionEvent
		for version := 1; version <= 2; version++ {
			for range 20 + rng.IntN(50) {
				journal = append(journal, event())
			}
			for _, client := range []*fakeClient{plain, fc} {
				client.mu.Lock()
				client.journal = journal
				client.mu.Unlock()
			}
			// The grown journal shows in its file, or in an event of the
			// conversation open here.
			switch {
			case version == 1:
			case round%2 == 0:
				stamp.Add(1)
			default:
				p.journals.changed("c1")
			}
			reads := map[string]func(*webProvider) (any, error){}
			for range 8 {
				user := fmt.Sprint("u", rng.IntN(41))
				if rng.IntN(6) == 0 {
					user = fmt.Sprint("e", 1+rng.IntN(seq))
				}
				reads["boundary of "+user] = boundaryRead(user)
				req := agentapi.ItemDiffRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "c1"}, AgentID: agents[rng.IntN(len(agents))],
					ItemID: fmt.Sprint("tool", rng.IntN(2)), EventID: fmt.Sprint("edit", rng.IntN(12)), Path: paths[rng.IntN(2)]}
				reads[fmt.Sprintf("diff of %+v", req)] = func(p *webProvider) (any, error) { return p.ReadItemDiff(ctx, req) }
			}
			for name, read := range reads {
				want, wantErr := read(uncached)
				seen[strings.Fields(name)[0]+": "+fmt.Sprint(wantErr)]++
				for n := range 3 {
					got, err := read(p)
					if !reflect.DeepEqual(got, want) || fmt.Sprint(err) != fmt.Sprint(wantErr) {
						t.Fatalf("round %d, journal %d of %d events, read %d, %s:\n got %+v, %v\nwant %+v, %v", round, version, len(journal), n, name, got, err, want, wantErr)
					}
				}
			}
			// One read of the journal for the boundaries and one for the edits.
			if len(fc.reads) != 2*version {
				t.Fatalf("round %d: the CLI served the journal %d times by its version %d", round, len(fc.reads), version)
			}
		}
	}
	for _, outcome := range []string{"boundary: <nil>", "boundary: " + agentapi.ErrBusy.Error(), "boundary: " + agentapi.ErrItemNotFound.Error(),
		"boundary: the recorded branch boundary is ambiguous", "diff: <nil>", "diff: " + agentapi.ErrItemNotFound.Error()} {
		if seen[outcome] < 10 {
			t.Errorf("%d reads ended as %q, want many: %v", seen[outcome], outcome, seen)
		}
	}
}

// Standard's pick and the Fusion turns read one fold of the journal, and
// neither outlives the journal it was folded from.
func TestStandardPickSharesTheFusionFold(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{journal: []copilot.SessionEvent{
		ev("am1", &rpc.SessionAutoModeResolvedData{ChosenModel: "gpt-6-luna"}),
		ev("r1", &rpc.SessionFusionResolvedData{FusionID: "f1", SyntheticModel: "hydrafusion-max", Pattern: rpc.FusionPatternCritique, PrimaryModel: "claude-opus-5.5"}),
		ev("am2", &rpc.SessionAutoModeResolvedData{ChosenModel: "claude-opus-5.5"}),
	}}
	p, stamp := stampedReader(t, fc)
	ctx, read := context.Background(), agentapi.ReadRequest{ConversationID: "c1"}
	client, err := p.ensureStarted(ctx)
	mustOK(t, err)
	turns, err := p.ReadFusion(ctx, read)
	mustOK(t, err)
	pick, err := p.readStandardPick(ctx, client, "c1")
	if err != nil || pick == nil || pick.ID != "am2" || len(turns) != 1 || len(fc.reads) != 1 {
		t.Fatalf("pick %+v, %v, with %d turns after %d CLI reads", pick, err, len(turns), len(fc.reads))
	}
	fc.mu.Lock()
	fc.journal = append(fc.journal, ev("mc", &rpc.SessionModelChangeData{NewModel: "gpt-6-luna"}))
	fc.mu.Unlock()
	stamp.Add(1)
	pick, err = p.readStandardPick(ctx, client, "c1")
	turns, fusionErr := p.ReadFusion(ctx, read)
	if err != nil || fusionErr != nil || pick != nil || len(turns) != 1 || len(fc.reads) != 2 {
		t.Fatalf("after a model change: pick %+v, %v, with %d turns, %v, after %d CLI reads", pick, err, len(turns), fusionErr, len(fc.reads))
	}
}

// A fold too large to keep is not kept: every read of such a journal reaches
// the CLI.
func TestLookupFoldsTooLargeAreNotKept(t *testing.T) {
	t.Parallel()
	huge := strings.Repeat("x", journalCacheBytes+1)
	fc := &fakeClient{journal: []copilot.SessionEvent{
		ev("e1", userMessage(huge, rpc.UserMessageDeliveryIdle, "prompt")),
		ev("e2", editComplete(huge, true)),
		ev("e3", &rpc.SessionIdleData{}),
	}}
	p, _ := stampedReader(t, fc)
	for range 2 {
		for _, read := range []func(*webProvider) (any, error){boundaryRead("zzz"), func(p *webProvider) (any, error) {
			return p.ReadItemDiff(context.Background(), agentapi.ItemDiffRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "c1"}, ItemID: "tool", EventID: "zzz", Path: "/work/file.txt"})
		}} {
			if _, err := read(p); !errors.Is(err, agentapi.ErrItemNotFound) {
				t.Fatal(err)
			}
		}
	}
	if len(fc.reads) != 4 || len(p.journals.entries) != 0 {
		t.Fatalf("%d CLI reads with %d folds kept, want four reads and none kept", len(fc.reads), len(p.journals.entries))
	}
}

func TestJournalCacheFollowsTheJournalAndSharesNothing(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{journal: windowJournal(4)}
	p, stamp := stampedReader(t, fc)
	ctx, req := context.Background(), agentapi.WindowRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "c1"}, Before: 50}
	// Both the read that folds the journal and one answered from the fold
	// hand out items the caller may change.
	for n := range 3 {
		w, err := p.ReadHistoryWindow(ctx, req)
		mustOK(t, err)
		if got := itemIDs(w.Items); len(got) != 12 || got[11] != "a003" || w.Items[1].Tool.Output != "ok 000" || w.Items[2].Text != "answer 000" || len(fc.reads) != 1 {
			t.Fatalf("read %d = %v, tool %+v, after %d CLI reads", n, got, w.Items[1].Tool, len(fc.reads))
		}
		w.Items[1].Tool.Output, w.Items[2].Text = "changed", "changed"
	}
	fc.mu.Lock()
	fc.journal = append(fc.journal, ev("e-new", &rpc.AssistantMessageData{MessageID: "new", Content: "newest"}))
	fc.mu.Unlock()
	stamp.Add(1)
	w, err := p.ReadHistoryWindow(ctx, req)
	mustOK(t, err)
	if w.Items[len(w.Items)-1].ID != "new" || len(fc.reads) != 2 {
		t.Fatalf("after the journal grew: %v after %d CLI reads", itemIDs(w.Items), len(fc.reads))
	}
	// An event of the conversation open here outdates what is kept before
	// the journal file shows it; one read later the journal is kept again.
	p.journals.changed("c1")
	for range 2 {
		_, err := p.ReadHistoryWindow(ctx, req)
		mustOK(t, err)
	}
	if len(fc.reads) != 3 {
		t.Fatalf("%d CLI reads, want one after the live event", len(fc.reads))
	}
	// A journal that changes while it is read is not kept.
	p.journals.stamp = func(string) (journalStamp, bool) { return journalStamp{size: stamp.Add(1)}, true }
	for range 2 {
		_, err := p.ReadHistoryWindow(ctx, req)
		mustOK(t, err)
	}
	if len(fc.reads) != 5 {
		t.Fatalf("%d CLI reads, want every read of a changing journal to reach the CLI", len(fc.reads))
	}
}

func TestJournalCacheFollowsLiveEvents(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := &h.p.journals
	c.stamp = func(string) (journalStamp, bool) { return journalStamp{}, true }
	key := journalKey{conv: "s-1"}
	_, keep := c.open(key)
	keep("fold", 1)
	h.fs.onEvent(agentEv("d1", "child", &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "x"})) // recorded: not marked ephemeral
	if fold, _ := c.open(key); fold != nil {
		t.Fatalf("a fold from before a recorded event read %v", fold)
	}
	// An event that arrives while the journal is read: the read is not kept.
	_, keep = c.open(key)
	h.fs.onEvent(ev("e2", &rpc.AssistantMessageData{MessageID: "m2", Content: "recorded"}))
	keep("stale", 1)
	if fold, _ := c.open(key); fold != nil {
		t.Fatalf("a read an event overtook was kept: %v", fold)
	}
	_, keep = c.open(key)
	keep("fresh", 1)
	ephemeral := ev("d2", &rpc.AssistantMessageDeltaData{MessageID: "m3", DeltaContent: "x"})
	ephemeral.Ephemeral = copilot.Bool(true)
	h.fs.onEvent(ephemeral)
	if fold, _ := c.open(key); fold != "fresh" {
		t.Fatalf("an ephemeral event outdated the journal: %v", fold)
	}
	mustOK(t, h.conv.Close(context.Background()))
	if _, live := c.live["s-1"]; live {
		t.Fatal("a closed conversation is still followed")
	}
}

func TestJournalCacheIsBounded(t *testing.T) {
	t.Parallel()
	c := &journalCache{stamp: func(string) (journalStamp, bool) { return journalStamp{}, true }}
	put := func(conv string, bytes int) {
		if _, keep := c.open(journalKey{conv: conv}); keep != nil {
			keep(conv, bytes)
		}
	}
	kept := func() []string {
		var out []string
		for _, e := range c.entries {
			out = append(out, e.key.conv)
		}
		return out
	}
	for i := range journalCacheEntries + 2 {
		put(fmt.Sprint(i), 1)
	}
	if got := kept(); len(got) != journalCacheEntries || got[0] != "2" || c.bytes != journalCacheEntries {
		t.Fatalf("kept %v holding %d", got, c.bytes)
	}
	put("too large", journalCacheBytes+1)
	put("half", journalCacheBytes/2+1)
	put("other half", journalCacheBytes/2+1)
	if got := kept(); !slices.Equal(got, []string{"other half"}) || c.bytes != journalCacheBytes/2+1 {
		t.Fatalf("kept %v holding %d, want the newest fold that fits", got, c.bytes)
	}
	if fold, keep := c.open(journalKey{conv: "other half"}); fold != "other half" || keep != nil {
		t.Fatalf("kept fold = %v", fold)
	}
	c.stamp = func(string) (journalStamp, bool) { return journalStamp{}, false }
	if fold, keep := c.open(journalKey{conv: "other half"}); fold != nil || keep != nil {
		t.Fatalf("a journal without a stamp read %v", fold)
	}
	if fold, keep := (&journalCache{}).open(journalKey{}); fold != nil || keep != nil {
		t.Fatalf("a cache without stamps read %v", fold)
	}
}

// Not parallel: it replaces lookupEnv.
func TestJournalFileStampFollowsTheJournalFile(t *testing.T) {
	home, old := t.TempDir(), lookupEnv
	lookupEnv = func(name string) (string, bool) { return home, name == "COPILOT_HOME" }
	t.Cleanup(func() { lookupEnv = old })
	for _, conv := range []string{"c1", "", "..", "../c1", "a/b"} {
		if _, ok := journalFileStamp(conv); ok {
			t.Fatalf("conversation %q without a journal file has a stamp", conv)
		}
	}
	file := filepath.Join(home, "session-state", "c1", "events.jsonl")
	mustOK(t, os.MkdirAll(filepath.Dir(file), 0o700))
	mustOK(t, os.WriteFile(file, []byte("{}\n"), 0o600))
	first, ok := journalFileStamp("c1")
	if again, _ := journalFileStamp("c1"); !ok || first.size != 3 || again != first {
		t.Fatalf("stamp = %+v, %v, then %+v", first, ok, again)
	}
	mustOK(t, os.WriteFile(file, []byte("{}\n{}\n"), 0o600))
	if grown, ok := journalFileStamp("c1"); !ok || grown == first {
		t.Fatalf("stamp of the grown journal = %+v, %v", grown, ok)
	}
}

// A kept fold reads every window exactly as the journal fold does: over
// random item streams with updates of old items, texts large enough to trim
// both sides by bytes, and every kind of request.
func TestItemFoldWindowsMatchTheJournalFold(t *testing.T) {
	t.Parallel()
	texts := []string{"small", strings.Repeat("m", 300<<10), strings.Repeat("l", 1500<<10), strings.Repeat("h", 3<<20)}
	sizes, bounds := append(make([]int, 34), 1, 1, 1, 2, 2, 3), []int{-1, 0, 1, 2, 5, 50}
	rng := rand.New(rand.NewPCG(1, 2))
	pick := func(of []int) int { return of[rng.IntN(len(of))] }
	compared := 0
	for round := range 400 {
		ids, rec := 2+rng.IntN(40), &itemFold{byID: map[string]int{}}
		var emits []agentapi.Item
		for range 10 + rng.IntN(150) {
			it := agentapi.Item{ID: fmt.Sprint(rng.IntN(ids)), Text: texts[pick(sizes)]}
			emits = append(emits, it)
			rec.add(it)
		}
		if rec.bytes > journalCacheBytes {
			continue // too large to keep, so never read
		}
		compared++
		for range 40 {
			req := agentapi.WindowRequest{ItemID: fmt.Sprint(rng.IntN(ids + 1)), Before: pick(bounds), After: pick(bounds)}
			if rng.IntN(8) == 0 {
				req.ItemID = ""
			}
			f := newWindowFold(req)
			for _, it := range emits {
				f.add(it)
			}
			want, wantErr := f.window()
			got, err := rec.window(req)
			if !reflect.DeepEqual(got, want) || fmt.Sprint(err) != fmt.Sprint(wantErr) {
				t.Fatalf("round %d, %d emits, request %+v:\n got %v at %d start %v next %q, %v\nwant %v at %d start %v next %q, %v", round, len(emits), req,
					itemIDs(got.Items), got.At, got.Start, got.Next, err, itemIDs(want.Items), want.At, want.Start, want.Next, wantErr)
			}
		}
	}
	if compared < 300 || compared == 400 {
		t.Fatalf("compared %d of 400 folds, want most of them and some too large to keep", compared)
	}
	// An agent without items reads as the journal fold leaves it.
	empty := &itemFold{byID: map[string]int{}}
	if got, err := empty.window(agentapi.WindowRequest{Before: 5, After: 5}); err != nil || !reflect.DeepEqual(got, agentapi.HistoryWindow{Start: true}) {
		t.Fatalf("window of no items = %+v, %v", got, err)
	}
	// A fold too large to keep stops growing, and a read that keeps nothing
	// records nothing.
	var none *itemFold
	full := &itemFold{byID: map[string]int{}, bytes: journalCacheBytes + 1}
	none.add(agentapi.Item{ID: "ignored"})
	full.add(agentapi.Item{ID: "ignored"})
	if len(full.emits) != 0 {
		t.Fatalf("a full fold grew to %d emits", len(full.emits))
	}
}

func TestOwnItemsCopiesWhatAFoldShares(t *testing.T) {
	t.Parallel()
	kept := agentapi.Item{
		Tool:        &agentapi.ToolCall{Output: "kept", FileEdits: []agentapi.FileEdit{{Path: "kept"}}},
		Completion:  &agentapi.TaskCompletion{Summary: "kept", Blocker: &agentapi.CompletionBlocker{Reason: "kept"}},
		Plan:        &agentapi.PlanReview{Summary: "kept", Actions: []agentapi.PlanAction{"kept"}},
		Attachments: []agentapi.Attachment{{Name: "kept"}},
		Images:      []agentapi.Image{{Name: "kept"}},
	}
	want := agentapi.Item{
		Tool:        &agentapi.ToolCall{Output: "kept", FileEdits: []agentapi.FileEdit{{Path: "kept"}}},
		Completion:  &agentapi.TaskCompletion{Summary: "kept", Blocker: &agentapi.CompletionBlocker{Reason: "kept"}},
		Plan:        &agentapi.PlanReview{Summary: "kept", Actions: []agentapi.PlanAction{"kept"}},
		Attachments: []agentapi.Attachment{{Name: "kept"}},
		Images:      []agentapi.Image{{Name: "kept"}},
	}
	own := []agentapi.Item{kept, {}}
	ownItems(own)
	if !reflect.DeepEqual(own[0], want) || !reflect.DeepEqual(own[1], agentapi.Item{}) {
		t.Fatalf("copies = %+v", own)
	}
	it := &own[0]
	it.Tool.Output, it.Tool.FileEdits[0].Path, it.Completion.Summary, it.Completion.Blocker.Reason = "changed", "changed", "changed", "changed"
	it.Plan.Summary, it.Plan.Actions[0], it.Attachments[0].Name, it.Images[0].Name = "changed", "changed", "changed", "changed"
	if !reflect.DeepEqual(kept, want) {
		t.Fatalf("a change to a copy reached the kept item: %+v", kept)
	}
}

// heldBytes follows the text an event holds, whatever its type, and
// allocates nothing for an event without maps. Not parallel: it counts
// allocations.
func TestHeldBytesFollowsAnEventsText(t *testing.T) {
	text, agent := strings.Repeat("x", 1<<20), "child"
	for name, data := range map[string]rpc.SessionEventData{
		"user message": &rpc.UserMessageData{Content: text},
		"tool result":  &rpc.ToolExecutionCompleteData{ToolCallID: "t", Result: &rpc.ToolExecutionCompleteResult{Content: "ok", DetailedContent: &text}},
		"tool input":   &rpc.ToolExecutionStartData{ToolCallID: "t", Arguments: map[string]any{"command": []any{text}}},
		"binary asset": &rpc.SessionBinaryAssetData{Data: text},
		"unknown type": &rpc.RawSessionEventData{Raw: []byte(text)},
	} {
		e := agentEv("e1", agent, data)
		if got := heldBytes(reflect.ValueOf(e)); got < len(text) || got > len(text)+4<<10 {
			t.Errorf("%s holds %d bytes, want its %d of text and little more", name, got, len(text))
		}
	}
	e := ev("e1", &rpc.AssistantMessageData{MessageID: "m", Content: text, ReasoningText: &text})
	if got := heldBytes(reflect.ValueOf(e)); got < 2*len(text) {
		t.Errorf("a message and its reasoning hold %d bytes", got)
	}
	if allocs := testing.AllocsPerRun(10, func() { heldBytes(reflect.ValueOf(e)) }); allocs > 1 {
		t.Errorf("measuring an event allocated %v times", allocs)
	}
}
