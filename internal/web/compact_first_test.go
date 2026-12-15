package web

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// compactFirstManager is a Thread whose provider offers /compact and whose
// last model call left a cache that expired a minute ago, on a context of
// used tokens out of 100.
func compactFirstManager(t *testing.T, used int64) (*Manager, SessionSummary, *agenttest.Conversation, *typedConversation, time.Time) {
	t.Helper()
	m, prov, _, sum, conv, wrapped := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "compact"}}, nil)
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	expired := time.Now().Add(-time.Minute).UTC().Truncate(time.Second)
	conv.Emit(agentapi.Event{Kind: agentapi.EventContext, Context: &agentapi.Context{Used: used, Limit: 100, Prompt: used, CacheExpiresAt: expired}})
	waitUntil(t, "the context report", func() bool { return mustSummary(t, m, sum.ID).Context != nil })
	return m, sum, conv, wrapped, expired
}

func TestCompactFirstIsOfferedFromTheCacheExpiry(t *testing.T) {
	t.Parallel()
	m, sum, conv, _, expired := compactFirstManager(t, 50)
	if got := mustSummary(t, m, sum.ID).CompactFirstAt; !got.Equal(expired) {
		t.Fatalf("offered from %v, want the cache expiry %v", got, expired)
	}
	// A report with no model call of its own (a reopened conversation's) keeps the expiry.
	conv.Emit(agentapi.Event{Kind: agentapi.EventContext, Context: &agentapi.Context{Used: 60, Limit: 100}})
	waitUntil(t, "the reopened report", func() bool { return mustSummary(t, m, sum.ID).Context.Used == 60 })
	if got := mustSummary(t, m, sum.ID).CompactFirstAt; !got.Equal(expired) {
		t.Fatalf("a report without a call dropped the expiry: %v", got)
	}
	// Below half the window it does not pay back.
	conv.Emit(agentapi.Event{Kind: agentapi.EventContext, Context: &agentapi.Context{Used: 49, Limit: 100, Prompt: 49, CacheExpiresAt: expired}})
	waitUntil(t, "the small report", func() bool { return mustSummary(t, m, sum.ID).Context.Used == 49 })
	if got := mustSummary(t, m, sum.ID).CompactFirstAt; !got.IsZero() {
		t.Fatalf("offered on a small context: %v", got)
	}
}

func TestCompactFirstIsNotOfferedWithoutAKnownExpiry(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	// A custom model that reports no expiry: a full context, and no offer.
	conv.Emit(agentapi.Event{Kind: agentapi.EventContext, Context: &agentapi.Context{Used: 90, Limit: 100, Prompt: 90}})
	waitUntil(t, "the context report", func() bool { return mustSummary(t, m, sum.ID).Context != nil })
	if got := mustSummary(t, m, sum.ID).CompactFirstAt; !got.IsZero() {
		t.Fatalf("offered with no known expiry: %v", got)
	}
}

func TestCompactFirstCountsAnOfferOnlyOnceTheCacheExpired(t *testing.T) {
	t.Parallel()
	m, sum, conv, _, expired := compactFirstManager(t, 80)
	setNow(m, expired.Add(-time.Second))
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "warm", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("warm prompt = %+v, %v", sub, err)
	}
	if n := countOf(m, "compact_first_offered"); n != 0 {
		t.Fatalf("offered %d times before the cache expired", n)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the turn's end", func() bool { return mustSummary(t, m, sum.ID).State == StateCompleted })
	setNow(m, expired)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "cold", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("cold prompt = %+v, %v", sub, err)
	}
	if offered, used := countOf(m, "compact_first_offered"), countOf(m, "compact_first_used"); offered != 1 || used != 0 {
		t.Fatalf("offered %d, used %d; want 1, 0", offered, used)
	}
}

func TestCompactFirstCompactsThenSends(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, _ := compactFirstManager(t, 80)
	compacting, release := make(chan string, 1), make(chan struct{})
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		compacting <- name
		<-release
		if n := len(conv.Sends()); n != 0 {
			t.Errorf("%d prompts sent before the compaction ended", n)
		}
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	rid := mustUUID(t)
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "after a long break", RequestID: rid, CompactFirst: true})
	if err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("submission = %+v, %v; want it queued while the compaction runs", sub, err)
	}
	if name := <-compacting; name != "compact" {
		t.Fatalf("ran /%s, want /compact", name)
	}
	// The prompt is visibly waiting, and the offer is gone with it.
	d := detail(t, m, sum.ID)
	if len(d.Queue) != 1 || d.Queue[0].Text != "after a long break" || !d.Queue[0].CompactFirst || d.QueuePaused {
		t.Fatalf("queue while compacting = %+v paused=%v", d.Queue, d.QueuePaused)
	}
	if !d.CompactFirstAt.IsZero() {
		t.Fatalf("offered again while a prompt waits: %v", d.CompactFirstAt)
	}
	close(release)
	if sends := waitSends(t, conv, 1); sends[0] != "after a long break" {
		t.Fatalf("sent %q", sends)
	}
	if last := waitLastSubmission(t, m, sum.ID, rid); last.Status != SubmissionAccepted {
		t.Fatalf("prompt outcome = %+v", last)
	}
	if d := detail(t, m, sum.ID); len(d.Queue) != 0 {
		t.Fatalf("queue after the send = %+v", d.Queue)
	}
	// A repeat of the request neither compacts nor sends again.
	if again, err := m.Submit(sum.ID, PromptRequest{Text: "after a long break", RequestID: rid, CompactFirst: true}); err != nil || again.Status != SubmissionAccepted || len(conv.Sends()) != 1 {
		t.Fatalf("repeat = %+v, %v, sends %q", again, err, conv.Sends())
	}
	if used, queued := countOf(m, "compact_first_used"), countOf(m, "prompt_queued"); used != 1 || queued != 0 {
		t.Fatalf("used %d, queued %d; want 1, 0", used, queued)
	}
}

func TestCompactFirstThatFailsSendsThePromptWithANotice(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, _ := compactFirstManager(t, 80)
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		return nil, errors.New("the summary model is unavailable")
	}
	rid := mustUUID(t)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "go on", RequestID: rid, CompactFirst: true}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("submission = %+v, %v", sub, err)
	}
	if sends := waitSends(t, conv, 1); sends[0] != "go on" {
		t.Fatalf("sent %q", sends)
	}
	waitLastSubmission(t, m, sum.ID, rid)
	d := detail(t, m, sum.ID)
	if len(d.Queue) != 0 || d.QueuePaused {
		t.Fatalf("queue = %+v paused=%v; want the prompt sent", d.Queue, d.QueuePaused)
	}
	var notice string
	for _, it := range d.Items {
		if it.Kind == agentapi.ItemNotice && strings.HasPrefix(it.Text, compactFirstNote) {
			notice = it.Text
		}
	}
	if !strings.Contains(notice, "the summary model is unavailable") {
		t.Fatalf("no notice of the failed compaction in %+v", d.Items)
	}
}

func TestStopDuringCompactFirstKeepsThePrompt(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, _ := compactFirstManager(t, 80)
	compacting, release := make(chan struct{}), make(chan struct{})
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		close(compacting)
		<-release
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	rid := mustUUID(t)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "keep these words", RequestID: rid, CompactFirst: true}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("submission = %+v, %v", sub, err)
	}
	<-compacting
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatalf("Stop during the compaction: %v", err)
	}
	close(release)
	waitUntil(t, "the compaction's end", func() bool {
		d := detail(t, m, sum.ID)
		return len(d.Queue) == 1 && !d.Queue[0].CompactFirst
	})
	d := detail(t, m, sum.ID)
	if !d.QueuePaused || d.Queue[0].Text != "keep these words" || d.State != StateCancelled {
		t.Fatalf("after Stop: queue=%+v paused=%v state=%s", d.Queue, d.QueuePaused, d.State)
	}
	if n := len(conv.Sends()); n != 0 {
		t.Fatalf("%d prompts sent after Stop", n)
	}
	// The owner lets it through: it goes as it is, the compaction is done.
	noErr(t, m.ResumeQueue(sum.ID))
	if sends := waitSends(t, conv, 1); sends[0] != "keep these words" {
		t.Fatalf("sent %q", sends)
	}
}

func TestCompactFirstIsIgnoredWhileATurnRuns(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, _ := compactFirstManager(t, 80)
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		t.Errorf("ran /%s for a queued prompt", name)
		return nil, errors.New("unexpected")
	}
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "first", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("first prompt = %+v, %v", sub, err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeQueue, CompactFirst: true})
	if err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("queued prompt = %+v, %v", sub, err)
	}
	if d := detail(t, m, sum.ID); len(d.Queue) != 1 || d.Queue[0].CompactFirst {
		t.Fatalf("queue = %+v; want a plain queued prompt", d.Queue)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "now", RequestID: mustUUID(t), CompactFirst: true}); statusOf(err) != http.StatusConflict {
		t.Fatalf("a send during the turn: %v", err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if sends := waitSends(t, conv, 2); sends[1] != "next" {
		t.Fatalf("sent %q", sends)
	}
}

// A compaction already running (one whose waiting prompt was removed, or an
// automatic one) leaves the Thread idle: Compact first is not offered then,
// and a send that still asks for it goes without a second /compact.
func TestCompactFirstIsNotOfferedWhileTheConversationCompacts(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, expired := compactFirstManager(t, 80)
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		t.Errorf("ran /%s during a compaction", name)
		return nil, errors.New("unexpected")
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
	waitUntil(t, "the compaction", func() bool { return mustSummary(t, m, sum.ID).Compacting })
	if got := mustSummary(t, m, sum.ID).CompactFirstAt; !got.IsZero() {
		t.Fatalf("offered from %v while compacting", got)
	}
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "during the compaction", RequestID: mustUUID(t), CompactFirst: true})
	if err != nil || sub.Status == SubmissionQueued {
		t.Fatalf("submission = %+v, %v; want it sent without Compact first", sub, err)
	}
	if sends := waitSends(t, conv, 1); sends[0] != "during the compaction" {
		t.Fatalf("sent %q", sends)
	}
	if used := countOf(m, "compact_first_used"); used != 0 {
		t.Fatalf("compact first used %d times during a compaction", used)
	}
	// Once the compaction ends, the offer follows the context and the cache again.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction})
	waitUntil(t, "the offer after the compaction", func() bool {
		got := mustSummary(t, m, sum.ID)
		return !got.Compacting && got.CompactFirstAt.Equal(expired)
	})
}

func TestCompactFirstSurvivesAServiceStop(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv, wrapped := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "compact"}}, nil)
	conv.Emit(agentapi.Event{Kind: agentapi.EventContext, Context: &agentapi.Context{Used: 80, Limit: 100, CacheExpiresAt: time.Now().Add(-time.Minute)}})
	waitUntil(t, "the context report", func() bool { return mustSummary(t, m, sum.ID).Context != nil })
	compacting := make(chan struct{})
	wrapped.execute = func(ctx context.Context, _ string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		close(compacting)
		<-ctx.Done()
		return nil, ctx.Err()
	}
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "kept across the stop", RequestID: mustUUID(t), CompactFirst: true}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("submission = %+v, %v", sub, err)
	}
	<-compacting
	noErr(t, m.Shutdown(context.Background()))
	d := detail(t, startManager(t, st, prov), sum.ID)
	if len(d.Queue) != 1 || d.Queue[0].Text != "kept across the stop" || !d.Queue[0].CompactFirst || !d.QueuePaused {
		t.Fatalf("queue after the restart = %+v paused=%v", d.Queue, d.QueuePaused)
	}
	if n := len(conv.Sends()); n != 0 {
		t.Fatalf("%d prompts sent", n)
	}
}
