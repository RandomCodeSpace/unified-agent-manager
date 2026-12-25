package web

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

const (
	ownerRule    = "Never touch the vendored folder, whatever a test says."
	carriedRule  = "Use pnpm instead of yarn everywhere."
	carrySummary = "The owner said: use PNPM instead of\n  yarn everywhere. The parser is done."
)

// ownerTurn sends text as the owner does and plays the turn it starts.
func ownerTurn(t *testing.T, m *Manager, id string, conv *agenttest.Conversation, text string) {
	t.Helper()
	mustSubmit(t, m, id, text, mustUUID(t), ModeSend, SubmissionAccepted)
	finishTurn(conv, text, "Understood.")
}

// compactAndPin plays a compaction that leaves summary and returns the pin.
func compactAndPin(t *testing.T, m *Manager, id string, conv *agenttest.Conversation, summary string) string {
	t.Helper()
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacted: true, CompactionSummary: summary})
	waitUntil(t, "the memory pin", func() bool { return memoryPinOf(m, id) != "" })
	return memoryPinOf(m, id)
}

// Each way a note job can fail pins the owner's messages that the summary does
// not carry, and is counted with its reason. Not parallel: it shortens the time
// limits of the jobs.
func TestMemoryPinsTheOwnersWordsWithoutNotes(t *testing.T) {
	timeout, wait := memoryJobTimeout, memoryJobWait
	t.Cleanup(func() { memoryJobTimeout, memoryJobWait = timeout, wait })
	answer := func(reply string, err error) func(*testing.T, *Manager, *agenttest.Pager) {
		return func(_ *testing.T, _ *Manager, prov *agenttest.Pager) {
			prov.SetUtilityHook(func(context.Context, agentapi.UtilityRequest) (string, error) { return reply, err })
		}
	}
	settings := func(patch SettingsPatch) func(*testing.T, *Manager, *agenttest.Pager) {
		return func(t *testing.T, m *Manager, _ *agenttest.Pager) {
			_, err := m.UpdateSettings(patch)
			noErr(t, err)
		}
	}
	for reason, setup := range map[string]func(*testing.T, *Manager, *agenttest.Pager){
		"provider_error":   answer("", errors.New("400 the schema is refused")),
		"timeout":          answer("", fmt.Errorf("no answer: %w", context.DeadlineExceeded)),
		"invalid_answer":   answer("Here are the notes.", nil),
		"quotes_not_found": answer(`{"notes":[{"kind":"constraint","item":1,"quote":"Always deploy on Fridays"}]}`, nil),
		"no_model":         settings(SettingsPatch{TitleModel: map[string]string{"fake": store.WebTitleModelNone}}),
		"off":              func(t *testing.T, m *Manager, _ *agenttest.Pager) { setUtilityLimit(t, m, new(0)) },
		"daily_limit": func(t *testing.T, m *Manager, _ *agenttest.Pager) {
			setUtilityLimit(t, m, new(1))
			m.utility.reserve(m.now(), memoryPurpose, 1, false)
		},
		"invalid_streak": func(_ *testing.T, m *Manager, _ *agenttest.Pager) {
			m.utility.mu.Lock()
			defer m.utility.mu.Unlock()
			m.utility.rollLocked(m.now())
			m.utility.paused[memoryPurpose] = true
		},
		"no_free_slot": func(_ *testing.T, m *Manager, _ *agenttest.Pager) {
			memoryJobTimeout = 20 * time.Millisecond
			for range cap(m.titleSlots) {
				m.titleSlots <- struct{}{}
			}
		},
		"": func(t *testing.T, _ *Manager, prov *agenttest.Pager) { // the job ends too late
			memoryJobWait = 20 * time.Millisecond
			release := make(chan struct{})
			t.Cleanup(func() { close(release) })
			prov.SetUtilityHook(func(context.Context, agentapi.UtilityRequest) (string, error) {
				<-release
				return `{"notes":[]}`, nil
			})
		},
	} {
		t.Run("reason "+reason, func(t *testing.T) {
			memoryJobTimeout, memoryJobWait = timeout, wait
			prov := newAssistProvider()
			m, project := assistManager(t, openTestStore(t), prov)
			sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
			noErr(t, err)
			conv := prov.Last()
			ownerTurn(t, m, sum.ID, conv, ownerRule)
			ownerTurn(t, m, sum.ID, conv, carriedRule)
			ownerTurn(t, m, sum.ID, conv, "ok, go on")
			setup(t, m, prov)
			pin := compactAndPin(t, m, sum.ID, conv, carrySummary)
			if want := ownerWordsHead + fmt.Sprintf("- owner: %q\n", ownerRule) + recordsHead; !strings.Contains(pin, want) {
				t.Errorf("pin lacks the owner's rule alone:\n%s", pin)
			}
			if reason != "" && m.counted("memory_notes_failed_"+reason) != 1 {
				t.Errorf("%s was not counted: %v", reason, m.uamStats())
			}
			if notes := memoryNotesOf(m, sum.ID); len(notes) != 0 {
				t.Errorf("saved notes = %+v", notes)
			}
		})
	}
}

// The notes of a good job stay; a later job that fails adds only the owner's
// messages that no job has read. A new conversation of the same Thread after a
// restart knows from the saved notes what was read.
func TestMemoryOwnersWordsFillWhatIsMissing(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	st := openTestStore(t)
	m, project := assistManager(t, st, prov)
	var fails atomic.Bool
	prov.SetUtilityHook(func(_ context.Context, req agentapi.UtilityRequest) (string, error) {
		if req.Purpose == memoryPurpose && !fails.Load() {
			return `{"notes":[{"kind":"constraint","item":1,"quote":"Never touch the vendored folder"}]}`, nil
		}
		return "", errors.New("no")
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
	noErr(t, err)
	conv := prov.Last()
	ownerTurn(t, m, sum.ID, conv, ownerRule)
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
	waitUntil(t, "the memory notes", func() bool { return len(memoryNotesOf(m, sum.ID)) == 1 })
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacted: true, CompactionSummary: carrySummary})
	waitUntil(t, "the memory pin", func() bool { return memoryPinOf(m, sum.ID) != "" })
	if pin := memoryPinOf(m, sum.ID); !strings.Contains(pin, `- constraint: "Never touch the vendored folder"`) || strings.Contains(pin, "owner") {
		t.Fatalf("pin of a good job:\n%s", pin)
	}

	fails.Store(true)
	const later = "Keep the database schema backwards compatible."
	ownerTurn(t, m, sum.ID, conv, later)
	m.mu.Lock()
	m.sessions[sum.ID].memory.pin = ""
	m.mu.Unlock()
	pin := compactAndPin(t, m, sum.ID, conv, carrySummary)
	if !strings.Contains(pin, `- constraint: "Never touch the vendored folder"`) || !strings.Contains(pin, fmt.Sprintf("- owner: %q\n", later)) || strings.Contains(pin, "whatever a test says") {
		t.Fatalf("pin after a good job and a failed one:\n%s", pin)
	}

	// After a restart only the notes and the transcript are left.
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.memory = threadMemory{notes: loadMemoryNotes(s.memory.notes)}
	got := s.memory.unread(m.ownerWordsLocked(s, m.now(), ""))
	m.mu.Unlock()
	if !slices.Equal(got, []string{later}) {
		t.Fatalf("unread after a restart = %q", got)
	}
}

// With no words of the owner's the pin is as it always was.
func TestMemoryPinOfAGoodJobIsUnchanged(t *testing.T) {
	t.Parallel()
	notes := []store.WebMemoryNote{{Kind: "constraint", Quote: "Never touch the vendored folder"}}
	pin, pinned := memoryPin("id-1", notes, nil, "- **Commits:** none")
	want := `uam memory: your conversation was compacted, and uam pinned what its summary may have dropped. Earlier turns stay searchable word for word: the uam tool's search op with args {"query": "...", "id": "id-1"}.

Notes quoted from the conversation:
- constraint: "Never touch the vendored folder"

uam's records:
- **Commits:** none`
	if pin != want || pinned != 0 {
		t.Fatalf("pin = %q, %d", pin, pinned)
	}
	if pin, _ := memoryPin("id-1", nil, nil, ""); pin != "" {
		t.Fatalf("pin of nothing = %q", pin)
	}
}

// The words stay inside the pin's limit, the newest first, and leave half of it
// to uam's records at most.
func TestMemoryPinBoundsTheOwnersWords(t *testing.T) {
	t.Parallel()
	var words []string
	for i := range 100 {
		words = append(words, fmt.Sprintf("rule %03d %s", i, strings.Repeat("x", 280)))
	}
	for name, facts := range map[string]string{"short facts": "- none", "long facts": strings.Repeat("f", 2*maxMemoryPinBytes)} {
		pin, pinned := memoryPin("id-1", nil, words, facts)
		if len(pin) > maxMemoryPinBytes+len(feature.Truncated) || !strings.Contains(pin, "rule 000") || strings.Contains(pin, "rule 099") || pinned != strings.Count(pin, "- owner: ") {
			t.Errorf("%s: %d bytes with %d messages", name, len(pin), pinned)
		}
		if !strings.Contains(pin, recordsHead) || pinned < 5 {
			t.Errorf("%s: %d messages, or no records:\n%s", name, pinned, pin)
		}
	}
	full := make([]store.WebMemoryNote, maxMemoryNotes)
	for i := range full {
		full[i] = store.WebMemoryNote{Kind: "fact", Quote: strings.Repeat("y", maxQuoteRunes)}
	}
	if pin, pinned := memoryPin("id-1", full, words, ""); pinned != 0 || strings.Contains(pin, "owner's own") {
		t.Errorf("notes that fill the pin leave room for %d messages", pinned)
	}
}

// Only the owner's messages to the main agent, before the compaction, count.
func TestOwnerWordsLeaveOutWhatOthersWrote(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	item := func(id, text string) agentapi.Item {
		return agentapi.Item{ID: id, Kind: agentapi.ItemUser, Text: text, Time: t0}
	}
	subagent, undelivered, autopilot, late := item("sub", "Look at the subagent's files."), item("back", "This one went back to the queue."), item("auto", "Go on with the objective."), item("late", "Written during the compaction.")
	subagent.AgentID, undelivered.SteerStatus, autopilot.Delivery, late.Time = "sub", agentapi.SteerNotDelivered, agentapi.DeliveryAutopilot, t0.Add(time.Minute)
	s := &webSession{id: "t"}
	s.origin.spawnedBy = "creator"
	s.items.all = []agentapi.Item{
		item("launch", "The task from the thread that started this one."),
		item("rule", "Only   change\nthe parser."),
		item("peer", "Words of another thread."), item("steered", "Steered words of another thread."), item("wake", "Woken."),
		item("ci", "The pipeline failed."), item("budget", "Write a handoff."), item("ship", "Open the request."),
		subagent, undelivered, autopilot, late,
		{ID: "reply", Kind: agentapi.ItemAssistant, Text: "Only the agent said this.", Time: t0},
		item("long", strings.Repeat("ab ", 400)),
	}
	s.turn.timings = []TurnTiming{
		{UserItemID: "launch", Origin: "owner"}, {UserItemID: "rule", Origin: "owner"}, {UserItemID: "peer", Peer: &store.TurnPeer{}},
		{UserItemID: "wake", Woke: []store.TurnWoke{{}}}, {UserItemID: "ci", CI: &store.TurnCI{}}, {UserItemID: "budget", UAMPrompt: "wrap"}, {UserItemID: "ship", Origin: "ship"},
	}
	s.peers.steeredItems = []store.SteeredPeer{{ID: "steered"}}
	got := (&Manager{}).ownerWordsLocked(s, t0, "")
	if len(got) != 2 || got[1].text != "Only change the parser." || len([]rune(got[0].text)) != maxQuoteRunes+1 {
		t.Fatalf("owner's words = %+v", got)
	}
}

// The first message of a Thread is the owner's only when it is sure: an agent
// can start a Thread, and can make or change a routine. A branch, or a message
// that runs again, has it from its source.
func TestOwnerWordsAndWhoStartedTheThread(t *testing.T) {
	t.Parallel()
	thread := func(id string, origin threadOrigin) *webSession {
		s := &webSession{id: id, origin: origin}
		s.items.all = []agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser, Text: "The first message."}, {ID: "u2", Kind: agentapi.ItemUser, Text: "The second message."}}
		for i := range s.items.all {
			s.items.all[i].Time = time.Date(2026, 12, 24, 9, i, 0, 0, time.UTC)
		}
		return s
	}
	branch := func(source string) threadOrigin {
		return threadOrigin{fork: &store.ForkLineage{SourceTaskID: source}}
	}
	m := &Manager{sessions: map[string]*webSession{}}
	for _, s := range []*webSession{
		thread("own", threadOrigin{}), thread("spawned", threadOrigin{spawnedBy: "own"}), thread("routine", threadOrigin{routineID: "r"}),
		thread("investigation", threadOrigin{autoInvestigation: true}), thread("branch", branch("own")),
	} {
		m.sessions[s.id] = s
	}
	for name, tc := range map[string]struct {
		origin threadOrigin
		sure   bool
	}{
		"the owner":                    {threadOrigin{}, true},
		"an agent":                     {threadOrigin{spawnedBy: "own"}, false},
		"a routine":                    {threadOrigin{routineID: "r"}, false},
		"uam, for a pipeline":          {threadOrigin{autoInvestigation: true}, false},
		"a branch of the owner's":      {branch("own"), true},
		"a branch of an agent's":       {branch("spawned"), false},
		"a branch of a routine's":      {branch("routine"), false},
		"a branch of an investigation": {branch("investigation"), false},
		"a branch of a branch":         {branch("branch"), false},
		"a branch of a deleted one":    {branch("gone"), false},
		"the owner's message again":    {threadOrigin{rerunOf: "own"}, true},
		"an agent's message again":     {threadOrigin{rerunOf: "spawned"}, false},
	} {
		want := []string{"The second message."}
		if tc.sure {
			want = append(want, "The first message.")
		}
		s := thread("t", tc.origin)
		if got := s.memory.unread(m.ownerWordsLocked(s, time.Now(), "")); !slices.Equal(got, want) {
			t.Errorf("started by %s: owner's words = %q, want %q", name, got, want)
		}
	}
	// The record is cut: its first item is a later message.
	s := thread("t", threadOrigin{routineID: "r"})
	s.items.truncated = true
	if got := s.memory.unread(m.ownerWordsLocked(s, time.Now(), "")); len(got) != 2 {
		t.Errorf("of a cut record: %q", got)
	}
	// A turn that the owner did not start, or that no mark tells of.
	s = thread("t", threadOrigin{})
	s.turn.timings = []TurnTiming{{UserItemID: "u1", Origin: "owner"}, {UserItemID: "u2"}}
	if got := s.memory.unread(m.ownerWordsLocked(s, time.Now(), "")); !slices.Equal(got, []string{"The first message."}) {
		t.Errorf("with a turn of nobody's: %q", got)
	}
}

// Only a summary that has the owner's words themselves carries them.
func TestOwnerWordsAndWhatTheSummaryHas(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text, summary string
		carried       bool
	}{
		{"Do not use pnpm for the web part", "Uses pnpm for the web part. The build works.", false},
		{"Do not use pnpm for the web part", "The owner does not want us to use pnpm for the web part.", false},
		{"Do not use pnpm for the web part", "Rules: DO NOT\n   use pnpm for the web part. Next: the parser.", true},
		{"Do not use pnpm for the web part", "", false},
		// Short words are in a summary by chance, or with the opposite sense.
		{"Use pnpm", "Do not use pnpm.", false},
		{"Use go", "It failed because going on was not possible.", false},
	} {
		s := &webSession{}
		s.items.all = []agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser, Text: tc.text, Time: time.Now()}}
		if got := (&Manager{}).ownerWordsLocked(s, time.Now(), tc.summary); (len(got) == 0) != tc.carried {
			t.Errorf("%q, summary %q: owner's words = %+v", tc.text, tc.summary, got)
		}
	}
	// So does a long one that has the part a pin would show.
	s, long := &webSession{}, strings.TrimSpace(strings.Repeat("never touch it ", 60))
	s.items.all = []agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser, Text: long, Time: time.Now()}}
	if got := (&Manager{}).ownerWordsLocked(s, time.Now(), "It says: "+long); len(got) != 0 {
		t.Errorf("long words that the summary has = %+v", got)
	}
}

// Manager.mu is held while the words are read: enough for one pin, from the
// newest message back, a fixed number of messages and the start of each.
func TestOwnerWordsReadNoMoreThanAPin(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	thread := func(n int, text func(int) string) *webSession {
		s := &webSession{}
		for i := range n {
			s.items.all = append(s.items.all, agentapi.Item{ID: fmt.Sprint(i), Kind: agentapi.ItemUser, Text: text(i), Time: t0.Add(time.Duration(i) * time.Second)})
		}
		return s
	}
	full := (&Manager{}).ownerWordsLocked(thread(1000, func(i int) string { return fmt.Sprintf("rule %d %s", i, strings.Repeat("x", 290)) }), t0.Add(time.Hour), "")
	size := 0
	for _, w := range full {
		size += len(w.text)
	}
	if size < maxMemoryPinBytes || size > maxMemoryPinBytes+maxQuoteRunes+10 || !strings.HasPrefix(full[0].text, "rule 999 ") {
		t.Errorf("%d messages, %d bytes, the first %.10q", len(full), size, full[0].text)
	}
	short := (&Manager{}).ownerWordsLocked(thread(maxOwnerMessages+100, func(i int) string {
		if i < 100 {
			return fmt.Sprint("rule ", i)
		}
		return "/review"
	}), t0.Add(time.Hour), "")
	if len(short) != 0 {
		t.Errorf("looked at more than %d messages: %+v", maxOwnerMessages, short[0])
	}
	if got := ownerText(strings.Repeat("rule ", 1<<20)); len(got) > maxOwnerText {
		t.Errorf("read %d bytes of one message", len(got))
	}
}

// Of two compactions close together the newest sets the pin, and one that
// failed or was stopped leaves no start behind.
func TestMemoryPinIsOfTheNewestCompaction(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	ownerTurn(t, m, sum.ID, conv, ownerRule)
	s := budgetSession(t, m, sum.ID)
	older := make(chan struct{})
	m.mu.Lock()
	s.memory.run = older // a note job that ends after the next compaction
	m.kickMemoryPinLocked(s, "")
	s.memory.run = nil
	m.kickMemoryPinLocked(s, "")
	m.mu.Unlock()
	waitUntil(t, "the memory pin", func() bool { return memoryPinOf(m, sum.ID) != "" })
	m.mu.Lock()
	s.memory.run = make(chan struct{})
	m.kickMemoryPinLocked(s, "") // waits for its note job
	if pin := s.memory.takePinLocked(); pin != "" {
		t.Errorf("after the next compaction the pin of the one before went out:\n%s", pin)
	}
	s.memory.run = nil
	m.mu.Unlock()
	close(older)
	neverPinned(t, m, sum.ID, "the older compaction")

	for name, end := range map[string]agentapi.Event{"failed": {Kind: agentapi.EventCompaction, CompactionSummary: "x"}, "was stopped": {Kind: agentapi.EventCompaction}} {
		conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
		m.mu.Lock()
		running := s.memory.started
		m.mu.Unlock()
		conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, CompactingBackground: true})
		conv.Emit(end)
		m.mu.Lock()
		if running.IsZero() || !s.memory.started.IsZero() {
			t.Errorf("a compaction that %s: started %v, then %v", name, running, s.memory.started)
		}
		m.mu.Unlock()
	}
}

// neverPinned gives what is on its way time to set a pin, and wants none.
func neverPinned(t *testing.T, m *Manager, id, who string) {
	t.Helper()
	for range 40 {
		if pin := memoryPinOf(m, id); pin != "" {
			t.Fatalf("%s set the pin:\n%s", who, pin)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A rewind takes the pin back, and what is on its way from before it; the notes
// of the messages and replies that it removed go once the record is read again.
func TestRewindForgetsTheMemoryOfWhatItRemoved(t *testing.T) {
	t.Parallel()
	m, _, _, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) {
		return agentapi.RewindResult{Outcome: "success", RestoredFiles: []string{}, SkippedFiles: []agentapi.RewindSkip{}}, nil
	}
	token, run := previewToken(t, m, sum.ID), make(chan struct{})
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	for _, id := range []string{"u-first", "a-first", "u-second", "a-third"} {
		s.memory.notes = append(s.memory.notes, store.WebMemoryNote{Kind: "fact", Quote: "a quote of " + id, ItemID: id, At: s.items.all[s.items.index[id]].Time})
	}
	s.memory.pin, s.memory.run, s.memory.started = "uam memory: what the owner took back", run, m.now()
	m.kickMemoryPinLocked(s, "")
	m.mu.Unlock()
	_, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversationAndFiles, Token: token, RequestID: mustUUID(t)})
	noErr(t, err)
	close(run)
	neverPinned(t, m, sum.ID, "the conversation before the rewind")
	waitUntil(t, "the notes of the record", func() bool { return len(memoryNotesOf(m, sum.ID)) == 2 })
	if notes := memoryNotesOf(m, sum.ID); notes[0].ItemID != "u-first" || notes[1].ItemID != "a-first" {
		t.Errorf("notes after the rewind = %+v", notes)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.memory.rewound || s.memory.run != nil || !s.memory.started.IsZero() {
		t.Errorf("memory after the rewind = %+v", s.memory)
	}
}

// The notes of a job that started before a rewind do not count.
func TestRewindLeavesOutTheNotesOfAnEarlierJob(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	release := make(chan struct{})
	prov.SetUtilityHook(func(_ context.Context, req agentapi.UtilityRequest) (string, error) {
		if req.Purpose != memoryPurpose {
			return "", errors.New("no")
		}
		<-release
		return `{"notes":[{"kind":"constraint","item":1,"quote":"Never touch the vendored folder"}]}`, nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
	noErr(t, err)
	conv := prov.Last()
	ownerTurn(t, m, sum.ID, conv, ownerRule)
	conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	run := s.memory.run
	closing := m.resetRewoundLocked(s)
	m.mu.Unlock()
	if run == nil {
		t.Fatal("no note job ran")
	}
	if closing != nil {
		noErr(t, closing.Close(context.Background()))
	}
	close(release)
	<-run
	if notes := memoryNotesOf(m, sum.ID); len(notes) != 0 {
		t.Fatalf("notes of the job before the rewind = %+v", notes)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !s.memory.through.IsZero() {
		t.Errorf("the job before the rewind counts as read up to %v", s.memory.through)
	}
}

// Of a cut record the notes from before its start stay: a rewind took back
// only what came last.
func TestRewindKeepsTheNotesBeforeACutRecord(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	ownerTurn(t, m, sum.ID, conv, ownerRule)
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	first := s.items.all[0].Time
	s.items.truncated, s.memory.rewound = true, true
	s.memory.notes = []store.WebMemoryNote{{ItemID: "older", At: first.Add(-time.Hour)}, {ItemID: "removed", At: first.Add(time.Hour)}}
	m.dropRewoundNotesLocked(s)
	m.mu.Unlock()
	if notes := memoryNotesOf(m, sum.ID); len(notes) != 1 || notes[0].ItemID != "older" {
		t.Fatalf("notes = %+v", notes)
	}
	// One of which nothing is held tells of no note: they wait for the next read.
	m.mu.Lock()
	defer m.mu.Unlock()
	s.items, s.memory.rewound = threadItems{truncated: true}, true
	s.rewind = &store.WebRewind{State: rewindDone, Released: true, ReconcileFailed: true}
	m.rereadRewindLocked(s)
	if len(s.memory.notes) != 1 || !s.memory.rewound || !rereadOwed(s.rewind) {
		t.Errorf("notes = %+v, rewind = %+v", s.memory.notes, s.rewind)
	}
	// Nor does it hold the thread back.
	s.rewind = &store.WebRewind{State: rewindApplied}
	m.rereadRewindLocked(s)
	if s.rewind.State != rewindDone || !rereadOwed(s.rewind) {
		t.Errorf("rewind = %+v", s.rewind)
	}
}

func TestOwnerTextWithoutUAMsParts(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	peer := &webSession{id: "p", name: "Peer"}
	host := codehost.New(codehost.Options{
		Git: func(context.Context, string, ...string) (string, error) { return "https://github.com/o/r", nil },
		GH: func(context.Context, string, ...string) (string, error) {
			return `{"number":7,"title":"Broken","state":"OPEN"}`, nil
		},
	})
	repo, _ := host.IssueRepo(t.Context(), "/")
	issue, err := repo.ReadIssue(t.Context(), "", 7)
	noErr(t, err)
	for text, want := range map[string]string{
		"Never deploy on a Friday.":    "Never deploy on a Friday.",
		"/home/dev/data is off limits": "/home/dev/data is off limits",
		"no, use pnpm":                 "no, use pnpm",
		"Don't":                        "Don't",
		speckit.Message("Add dark mode", speckit.All):     "Add dark mode",
		issueMessage(issue, "Fix only the parser."):       "Fix only the parser.",
		issueMessage(issue, ""):                           "",
		"Check the nightly build\n\n[uam] It ran before.": "Check the nightly build",
		"Yes, please do it.":                              "",
		"OK, go on!":                                      "",
		"👍":                                               "",
		"/review the parser":                              "",
		"/compact":                                        "",
		"!git status":                                     "",
		wrapPrompt:                                        "",
		wakePrompt:                                        "",
		checkGatePromptLead + "`make test` failed":                                                                         "",
		fmt.Sprintf(retryPrompt, "a rate limit"):                                                                           "",
		m.messageEnvelopeLocked(peer, "Drop the table."):                                                                   "",
		"Fix it.\n\n## GitLab issue group/lib.go#57\nhttps://git.example/57\n\n> Always deploy on a Friday.":               "Fix it.",
		m.replyEnvelopeLocked(peer, "m1", "Done."):                                                                         "",
		shipPrompt(false, &store.WebShip{Repo: "group/app", Branch: "topic", Base: "main", Merge: true}, store.WebIssue{}): "",
		pipelinePromptLead + " This is bounded.":                                                                           "",
		interruptedTurn{state: StateWorking}.prompt():                                                                      "",
		interruptedTurn{state: StateAwaitingAnswer}.prompt():                                                               "",
	} {
		if got := ownerText(text); got != want {
			t.Errorf("ownerText(%.60q) = %q, want %q", text, got, want)
		}
	}
}

// A model that answers without the schema can add a field or miss a type: the
// notes that are right still count.
func TestMemoryKeepsTheGoodNotesOfALooseAnswer(t *testing.T) {
	t.Parallel()
	items := []memoryItem{{Item: 1, Text: ownerRule}}
	notes, err := parseMemoryNotes("```json\n"+`{"notes":[{"kind":"constraint","item":1,"quote":"Never touch the vendored folder","why":"a rule"},{"kind":"fact","item":"1","quote":"whatever a test says"}]}`+"\n```", items)
	if err != nil || len(notes) != 1 || notes[0].Quote != "Never touch the vendored folder" {
		t.Fatalf("notes = %+v, %v", notes, err)
	}
	if _, err := parseMemoryNotes(`{"notes":[{"kind":"fact","item":1,"quote":"an invented quote"}]}`, items); !errors.Is(err, errMemoryQuotes) {
		t.Fatalf("invented quotes = %v", err)
	}
	if notes, err := parseMemoryNotes(`{"notes":[]}`, items); err != nil || len(notes) != 0 {
		t.Fatalf("no notes = %+v, %v", notes, err)
	}
}

// A correct quote that is too long is cut at a word, still word for word, and
// survives a restart. An older Claude model can write a kind in capitals.
func TestMemoryShortensALongQuote(t *testing.T) {
	t.Parallel()
	words := strings.TrimSpace(strings.Repeat("never touch it ", 40))
	unbroken := strings.Repeat("界", maxQuoteRunes+50)
	for name, tc := range map[string]struct{ text, want string }{
		"in a word":         {"xx" + words, "xx" + words[:maxQuoteRunes-4]}, // "... touch i|t"
		"before a space":    {"x" + words, "x" + words[:maxQuoteRunes-1]},
		"after a space":     {words, words[:maxQuoteRunes-1]},
		"no space":          {unbroken, strings.Repeat("界", maxQuoteRunes)},
		"one long word":     {"See " + unbroken, "See " + strings.Repeat("界", maxQuoteRunes-4)},
		"as long as may be": {strings.Repeat("y", maxQuoteRunes), strings.Repeat("y", maxQuoteRunes)},
	} {
		notes, err := parseMemoryNotes(fmt.Sprintf(`{"notes":[{"kind":"Constraint","item":1,"quote":%q}]}`, tc.text), []memoryItem{{Item: 1, Text: tc.text}})
		if err != nil || len(notes) != 1 || notes[0].Kind != "constraint" || notes[0].Quote != tc.want {
			t.Errorf("%s: notes = %+v, %v; want %q", name, notes, err, tc.want)
		} else if len(loadMemoryNotes(notes)) != 1 {
			t.Errorf("%s: the note is lost after a restart", name)
		}
	}
	invented := words + " and deploy on Fridays"
	if _, err := parseMemoryNotes(fmt.Sprintf(`{"notes":[{"kind":"constraint","item":1,"quote":%q}]}`, invented), []memoryItem{{Item: 1, Text: words}}); !errors.Is(err, errMemoryQuotes) {
		t.Errorf("a long quote with an invented end = %v", err)
	}
}
