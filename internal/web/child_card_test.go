package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// cardKinds is the kinds of the events on the one card of creator, with
// each end's code.
func cardKinds(t *testing.T, m *Manager, creator string) string {
	t.Helper()
	got := detail(t, m, creator).ChildThreads
	if len(got) != 1 {
		t.Fatalf("cards = %+v", got)
	}
	var out []string
	for _, e := range got[0].Events {
		out = append(out, strings.TrimSpace(e.Kind+" "+e.End))
	}
	return strings.Join(out, ", ")
}

// Sending to a completed Thread whose conversation closed, when the
// provider refuses to open it again, ran no turn: its creator's card gets
// no end and its creator no note.
func TestChildReopenRefusedIsNoTurnEnd(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return cardKinds(t, m, caller.ID) == "started, end completed" })
	waitSends(t, conv, 1)
	conv.Request().Hooks.Prompt(t.Context())
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	prov.SetOpenError(errors.New("the conversation is gone"))
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionRejected)
	if k := cardKinds(t, m, caller.ID); k != "started, end completed" {
		t.Fatalf("after a refused reopen: %s", k)
	}
	m.mu.Lock()
	notes, queued := len(m.sessions[caller.ID].family.childNotes), len(m.sessions[caller.ID].queue.prompts)
	m.mu.Unlock()
	if notes != 0 || queued != 0 || len(conv.Sends()) != 1 {
		t.Fatalf("a refused reopen left %d notes, %d queued, sends %q", notes, queued, conv.Sends())
	}
}

// Every answer the owner gives before the creator's next delivery reaches
// it, in one note; the question still open is the one waiting note.
func TestChildAnswersAllReachTheCreator(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"Helper"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	for i := range 4 {
		child.EmitInteraction(agentapi.Interaction{ID: fmt.Sprintf("q%d", i), Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: fmt.Sprintf("Question %d?", i), Choices: []string{fmt.Sprintf("answer %d", i), "other"}}}})
	}
	waitUntil(t, "the questions", func() bool { return detail(t, m, sum.ID).Pending == 4 })
	for i := range 3 {
		if _, err := m.Answer(sum.ID, fmt.Sprintf("q%d", i), agentapi.Answer{Answers: [][]string{{fmt.Sprintf("answer %d", i)}}}); err != nil {
			t.Fatal(err)
		}
	}
	note := conv.Request().Hooks.Prompt(t.Context())
	for i := range 3 {
		if !strings.Contains(note, fmt.Sprintf(`"Question %d?" → answer %d`, i, i)) {
			t.Fatalf("answer %d did not reach the creator: %q", i, note)
		}
	}
	if strings.Count(note, "waits for the owner") != 1 || !strings.Contains(note, `waits for the owner: "Question 3?".`) || strings.Count(note, "uam thread:") != 2 {
		t.Fatalf("notes = %q", note)
	}
	if again := conv.Request().Hooks.Prompt(t.Context()); again != "" {
		t.Fatalf("delivered twice: %q", again)
	}
}

// A question uam itself asks in a started Thread (a form, a confirmation)
// is answered on the creator's card and in its notes like a provider's.
func TestChildOwnQuestionAnswerReachesTheCreator(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	done := make(chan error, 1)
	go func() {
		_, err := m.ask(t.Context(), sum.ID, "uam-confirm-", agentapi.Interaction{Title: "Confirm", Questions: []agentapi.Question{{Text: "Publish it?", Choices: []string{"Publish", confirmCancel}}}})
		done <- err
	}()
	waitUntil(t, "the question", func() bool { return detail(t, m, sum.ID).Pending == 1 })
	if _, err := m.Answer(sum.ID, detail(t, m, sum.ID).Interactions[0].ID, agentapi.Answer{Answers: [][]string{{"Publish"}}}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	card := detail(t, m, caller.ID).ChildThreads[0]
	if card.Answered != 1 || len(card.Events) != 2 || card.Events[1].Answer != "Publish" {
		t.Fatalf("card = %+v", card)
	}
	if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, `"Publish it?" → Publish`) || strings.Contains(note, "waits for the owner") {
		t.Fatalf("notes = %q", note)
	}
}

// A branch through a wake turn keeps that turn marked as uam's: the branch
// has its prompt and no timing of its own.
func TestForkKeepsWakeTurnsMarked(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	woke := []store.TurnWoke{{Thread: "child", Name: "Helper", End: "finished"}}
	m.mu.Lock()
	s := m.sessions[source.ID]
	s.turn.timings = append(s.turn.timings,
		TurnTiming{ID: "t-wake", UserItemID: "u-wake", StartedAt: time.Unix(100, 0).UTC(), State: StateCompleted, Woke: woke},
		TurnTiming{ID: "t-later", UserItemID: "u-later", StartedAt: time.Unix(200, 0).UTC(), State: StateCompleted, Woke: woke})
	m.mu.Unlock()
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		p.SetHistory("native-copy", agentapi.History{Items: []agentapi.Item{{ID: "u-wake", Kind: agentapi.ItemUser, Text: wakePrompt}}})
		return "native-copy", nil
	}
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-wake", Model: "a", RequestID: mustUUID(t)})
	if err != nil {
		t.Fatal(err)
	}
	d := detail(t, m, branch.ID)
	data, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Wakes []struct {
			User string           `json:"user_item_id"`
			Woke []store.TurnWoke `json:"woke"`
		} `json:"fork_wakes"`
	}
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	// Only the turns up to the branch point; the branch has still run none.
	if len(got.Wakes) != 1 || got.Wakes[0].User != "u-wake" || !slices.Equal(got.Wakes[0].Woke, woke) || !d.NotStarted || len(d.TurnTimings) != 0 {
		t.Fatalf("branch wakes = %+v, not started %v, timings %+v", got.Wakes, d.NotStarted, d.TurnTimings)
	}
}

// A wake turn names every started Thread whose note it delivered, also one
// that ended while the turn's prompt was on its way.
func TestWakeTurnNamesEveryDeliveredChild(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	one, first := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true,"name":"One"}`, target))
	two, second := spawnOK(t, m, prov, conv, "call-2", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true,"name":"Two"}`, target))
	first.EmitTurn(agentapi.TurnWorking, "")
	second.EmitTurn(agentapi.TurnWorking, "")
	// The fake lists a send before its hook runs, so the second note is waited
	// for on its own.
	noted := make(chan struct{})
	conv.SetSendHook(func(context.Context, string) error {
		defer close(noted)
		second.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the second end note", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[caller.ID].family.childNotes) == 2
		})
		return nil
	})
	first.EmitTurn(agentapi.TurnCompleted, "")
	waitSends(t, conv, 1)
	<-noted
	if note := conv.Request().Hooks.Prompt(t.Context()); strings.Count(note, "ended its turn: completed") != 2 {
		t.Fatalf("the wake turn got %q", note)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	tt := detail(t, m, caller.ID).TurnTimings
	want := []store.TurnWoke{{Thread: one.ID, Name: "One", End: "finished"}, {Thread: two.ID, Name: "Two", End: "finished"}}
	if got := tt[len(tt)-1].Woke; !slices.Equal(got, want) {
		t.Fatalf("woke = %+v, want %+v", got, want)
	}
}

// The owner's message is one event on the creator's card however often its
// request comes, and it stands before what the message started.
func TestChildCardLogsEachOwnerMessageOnceAndFirst(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return cardKinds(t, m, caller.ID) == "started, end completed" })

	// The same request twice at once, both come before either is taken.
	rid := mustUUID(t)
	m.mu.Lock()
	c := m.sessions[sum.ID]
	m.mu.Unlock()
	c.op.Lock()
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() { mustSubmit(t, m, sum.ID, "carry on", rid, ModeSend, SubmissionAccepted) })
	}
	time.Sleep(50 * time.Millisecond)
	c.op.Unlock()
	wg.Wait()
	if k := cardKinds(t, m, caller.ID); k != "started, end completed, message" {
		t.Fatalf("one request sent twice: %s", k)
	}
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the second end", func() bool { return cardKinds(t, m, caller.ID) == "started, end completed, message, end completed" })

	// A question the turn asks before the send returns comes after its message.
	child.SetSendHook(func(context.Context, string) error {
		child.EmitTurn(agentapi.TurnWorking, "")
		child.EmitInteraction(agentapi.Interaction{ID: "q1", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Which port?"}}})
		waitUntil(t, "the question", func() bool { return strings.HasSuffix(cardKinds(t, m, caller.ID), "ask") })
		return nil
	})
	mustSubmit(t, m, sum.ID, "once more", mustUUID(t), ModeSend, SubmissionAccepted)
	if k := cardKinds(t, m, caller.ID); k != "started, end completed, message, end completed, message, ask" {
		t.Fatalf("a question asked during the send: %s", k)
	}
}

// Archiving a settled Thread shows on its creator's card; the creator has
// its note from the settle and gets no second one.
func TestChildCardFollowsSettledToArchived(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "was settled") {
		t.Fatalf("settle note %q", note)
	}
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	if k := cardKinds(t, m, caller.ID); k != "started, end completed, end settled, end archived" {
		t.Fatalf("card after the archive: %s", k)
	}
	if note := conv.Request().Hooks.Prompt(t.Context()); note != "" {
		t.Fatalf("archiving a settled thread queued %q", note)
	}
}

// A count of changed files that comes after the turn's end reaches the end
// on the creator's card, while that end is the card's newest event.
func TestChildCardEndTakesALaterFileCount(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return cardKinds(t, m, caller.ID) == "started, end completed" })
	files := func() int {
		e := detail(t, m, caller.ID).ChildThreads[0].Events
		return e[len(e)-1].Files
	}
	m.mu.Lock()
	m.setDiffLocked(m.sessions[sum.ID], &DiffStat{Files: 4}, 0)
	m.mu.Unlock()
	if got := files(); got != 4 {
		t.Fatalf("the end has %d files after the recount, want 4", got)
	}
	// A recount that finds nothing changed clears it, and a new count sets it again.
	m.mu.Lock()
	m.setDiffLocked(m.sessions[sum.ID], nil, 0)
	m.mu.Unlock()
	if got := files(); got != 0 {
		t.Fatalf("the end has %d files after an empty recount, want 0", got)
	}
	m.mu.Lock()
	m.setDiffLocked(m.sessions[sum.ID], &DiffStat{Files: 4}, 0)
	m.mu.Unlock()
	// After a restart the cache is empty while the card has a count: an
	// empty recount still clears it.
	m.mu.Lock()
	m.sessions[sum.ID].files.diff = nil
	m.setDiffLocked(m.sessions[sum.ID], nil, 0)
	m.mu.Unlock()
	if got := files(); got != 0 {
		t.Fatalf("the end has %d files after an empty recount on a cold cache, want 0", got)
	}
	m.mu.Lock()
	m.setDiffLocked(m.sessions[sum.ID], &DiffStat{Files: 4}, 0)
	m.mu.Unlock()
	// Not once something newer stands after it.
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
	m.mu.Lock()
	m.setDiffLocked(m.sessions[sum.ID], &DiffStat{Files: 9}, 0)
	m.mu.Unlock()
	if e := detail(t, m, caller.ID).ChildThreads[0].Events; e[1].Files != 4 || e[2].Kind != "message" || e[2].Files != 0 {
		t.Fatalf("a count after a newer event changed the card: %+v", e)
	}
}

// Notes an older uam saved, one for each question, load within today's
// bounds whatever note is last: of each Thread its answers in one note and
// its newest question still waiting.
func TestOlderChildNotesLoadWithinTheBounds(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	caller, _ := createSession(t, m, prov)
	if err := m.Shutdown(t.Context()); err != nil {
		t.Fatal(err)
	}
	head := func(id string) string { return fmt.Sprintf("uam thread: Thread %q (%s), which you started, ", id, id) }
	var old []store.WebChildNote
	for i := range 3 {
		old = append(old, store.WebChildNote{Key: fmt.Sprintf("a/q%d", i), Text: head("a") + fmt.Sprintf("waits for the owner: %q.", fmt.Sprintf("Ask %d?", i))})
	}
	for i := range 2 {
		old = append(old, store.WebChildNote{Key: fmt.Sprintf("b/q%d", i), Text: head("b") + fmt.Sprintf("got the owner's answer to %q: yes %d.", fmt.Sprintf("Ask %d?", i), i)})
	}
	old = append(old, store.WebChildNote{Key: "a/end", Text: head("a") + "ended its turn: completed.", End: StateCompleted, Wake: true}, store.WebChildNote{Text: "an end note without a key"})
	if err := st.Update(func(cfg *store.Config) error {
		cfg.Sessions[store.Key(prov.Name(), caller.ID)].Web.ChildNotes = old
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	want := head("a") + `waits for the owner: "Ask 2?".` + "\n\n" +
		head("b") + "got the owner's answers to 2 questions.\n" + `"Ask 0?" → yes 0` + "\n" + `"Ask 1?" → yes 1` + "\n\n" +
		head("a") + "ended its turn: completed.\n\nan end note without a key"
	if got := m2.takeChildNotes(m2.sessions[caller.ID]); got != want {
		t.Fatalf("loaded notes = %q\nwant %q", got, want)
	}
}

// A form's chosen action reaches the creator with the fields it went with.
func TestChildFormAnswerKeepsItsAction(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	child := &webSession{id: "c", name: "c", origin: threadOrigin{spawnedBy: parent.id}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
	for i, action := range []string{"deploy", "hold"} {
		ix := &interaction{Interaction: agentapi.Interaction{ID: fmt.Sprintf("f%d", i), Kind: agentapi.InteractionQuestion, State: agentapi.InteractionAnswered,
			Questions: []agentapi.Question{{Text: "Environment"}}, Options: []agentapi.Option{{ID: "deploy", Label: "Deploy"}, {ID: "hold", Label: "Hold"}}}}
		m.childAnswerLocked(child, ix, agentapi.Answer{Decision: action, Answers: [][]string{{"staging"}}})
	}
	if n := parent.family.childNotes; len(n) != 1 || !strings.Contains(n[0].Text, `"Environment" → Deploy: staging`) || !strings.Contains(n[0].Text, `"Environment" → Hold: staging`) {
		t.Fatalf("notes %+v", n)
	}
}

// A turn the provider runs while a Thread is still opening ends on its
// creator's card when the open returns.
func TestChildTurnDuringOpenEnds(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	child := &webSession{id: "c", name: "c", origin: threadOrigin{spawnedBy: parent.id}, turn: threadTurn{activeTiming: -1}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
	m.childEventLocked(child, store.WebChildEvent{Kind: "started"}, nil)
	starting := SessionSummary{State: StateStarting}
	m.observeTurnTimingLocked(child, agentapi.TurnWorking)
	m.childEndLocked(child, starting, starting)
	m.childEndLocked(child, starting, SessionSummary{State: StateCompleted})
	if e := parent.family.childThreads[0].Events; len(e) != 2 || e[1].Kind != "end" || e[1].End != StateCompleted || len(parent.family.childNotes) != 1 {
		t.Fatalf("events %+v, notes %+v", e, parent.family.childNotes)
	}
}

// The owner's answers to an active Thread outlast end notes of Threads that
// left the active stage undelivered.
func TestChildAnswersOutlastOtherEnds(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent}}
	child := func(id string) *webSession {
		c := &webSession{id: id, name: id, origin: threadOrigin{spawnedBy: parent.id}, family: threadFamily{wakeCreator: true}}
		m.sessions[id] = c
		return c
	}
	for i := range maxChildNotes {
		m.childEndLocked(child(fmt.Sprintf("s%d", i)), SessionSummary{Stage: StageActive}, SessionSummary{Stage: StageSettled})
	}
	ix := &interaction{Interaction: agentapi.Interaction{ID: "q", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionAnswered, Questions: []agentapi.Question{{Text: "Port?"}}}}
	m.childAnswerLocked(child("x"), ix, agentapi.Answer{Answers: [][]string{{"8080"}}})
	if n := parent.family.childNotes; len(n) != maxChildNotes || !slices.ContainsFunc(n, func(o store.WebChildNote) bool { return o.Key == "x/answers" && strings.Contains(o.Text, "8080") }) {
		t.Fatalf("notes %+v", n)
	}
}

// The waiting note names the newest question the owner still has to answer,
// after an answer, an expiry or a delivery of a newer one.
func TestChildWaitingNoteFollowsTheOpenQuestions(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent}}
	waiting := func(id string) string {
		i := slices.IndexFunc(parent.family.childNotes, func(o store.WebChildNote) bool { return o.Key == id+"/ask" })
		if i < 0 {
			return ""
		}
		return parent.family.childNotes[i].Text
	}
	for _, id := range []string{"answered", "expired"} {
		c := &webSession{id: id, name: id, origin: threadOrigin{spawnedBy: parent.id}}
		m.sessions[id] = c
		var asked []*interaction
		for _, q := range []string{"Older?", "Newer?"} {
			ix := &interaction{Interaction: agentapi.Interaction{ID: q, Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: q}}}}
			c.asks.all = append(c.asks.all, ix)
			m.childAskLocked(c, ix)
			asked = append(asked, ix)
		}
		parent.family.childNotes = nil // delivered
		if id == "answered" {
			asked[1].State = agentapi.InteractionAnswered
			m.childAnswerLocked(c, asked[1], agentapi.Answer{Answers: [][]string{{"yes"}}})
		} else {
			m.expireLocked(c, asked[1], "the session was closed")
		}
		if !strings.Contains(waiting(id), `"Older?"`) {
			t.Fatalf("%s: waiting note %q", id, waiting(id))
		}
		asked[0].State = agentapi.InteractionAnswered
		m.childAnswerLocked(c, asked[0], agentapi.Answer{Answers: [][]string{{"yes"}}})
		if waiting(id) != "" {
			t.Fatalf("%s: a waiting note with no open question: %q", id, waiting(id))
		}
	}
}

// Notes an older uam kept with no key, or keyed by a question named "ask",
// load as today's end and answers notes.
func TestOlderChildNotesKeepTheirKind(t *testing.T) {
	t.Parallel()
	got := loadChildNotes([]store.WebChildNote{
		{Thread: "a", End: "completed", Wake: true, Text: "uam thread: a ended its turn: completed."},
		{Key: "a/ask", Thread: "a", Text: `uam thread: a got the owner's answer to "Port?": 8080.`},
	})
	keys := make([]string, len(got))
	for i, n := range got {
		keys[i] = n.Key
	}
	if !slices.Equal(keys, []string{"a/end", "a/answers"}) || !strings.Contains(got[1].Text, `"Port?" → 8080`) {
		t.Fatalf("notes %+v", got)
	}
	// Today's waiting note stays one, whatever its question says.
	ask := store.WebChildNote{Key: "a/ask", Thread: "a", Text: `uam thread: a waits for the owner: "Who got the owner's answer to the first question?".`}
	if got := loadChildNotes([]store.WebChildNote{ask}); len(got) != 1 || got[0].Key != ask.Key || got[0].Text != ask.Text {
		t.Fatalf("waiting note loaded as %+v", got)
	}
}

// A newer end note of a Thread still says how many of its answers the
// notes' bound left out.
func TestChildEndNoteKeepsTheAnswersLeftOut(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent"}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent}}
	end := store.WebChildNote{Key: "a/end", Thread: "a", End: StateCompleted, Text: "uam thread: a ended its turn: completed."}
	leftOut(&end, 2)
	parent.family.childNotes = []store.WebChildNote{end}
	m.addChildNoteLocked(parent, store.WebChildNote{Key: "a/end", Thread: "a", End: StageSettled, Text: "uam thread: a was settled."})
	if n := parent.family.childNotes; len(n) != 1 || n[0].Text != "uam thread: a was settled. The owner's answers to 2 of its questions were left out." || n[0].Dropped != 2 {
		t.Fatalf("notes %+v", n)
	}
	leftOut(&parent.family.childNotes[0], 1)
	if n := parent.family.childNotes[0]; n.Text != "uam thread: a was settled. The owner's answers to 3 of its questions were left out." {
		t.Fatalf("note %q", n.Text)
	}
}

// A told request yolo mode claimed and failed to approve is the newest the
// owner has again, after the owner answered another one meanwhile.
func TestChildFailedRetryWaitsAgain(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitInteraction(onceRequest("perm", ""))
	child.EmitInteraction(agentapi.Interaction{ID: "q", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Port?", Choices: []string{"8080", "9090"}}}})
	waitUntil(t, "both asks", func() bool { return cardKinds(t, m, caller.ID) == "started, ask, ask" })
	release := make(chan struct{})
	var released sync.Once
	t.Cleanup(func() { released.Do(func() { close(release) }) })
	child.SetRespondHook(func(_ context.Context, id string, _ agentapi.Answer) error {
		if id != "perm" {
			return nil
		}
		<-release
		return errors.New("provider unavailable")
	})
	if _, err := m.SetMode(sum.ID, string(store.ModeYolo)); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the automatic approval", func() bool { return len(child.Responds()) == 1 })
	if _, err := m.Answer(sum.ID, "q", agentapi.Answer{Answers: [][]string{{"8080"}}}); err != nil {
		t.Fatal(err)
	}
	released.Do(func() { close(release) })
	waitUntil(t, "the failed approvals", func() bool { return len(child.Responds()) == 3 })
	waitUntil(t, "the waiting note", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return slices.ContainsFunc(m.sessions[caller.ID].family.childNotes, func(n store.WebChildNote) bool { return n.Key == sum.ID+"/ask" })
	})
}

// A branch of a branch inherits the wake turns up to its branch point only.
func TestForkOfAForkKeepsWakesBeforeItsPoint(t *testing.T) {
	t.Parallel()
	woke := []store.TurnWoke{{Thread: "t", End: "finished"}}
	s := &webSession{
		origin: threadOrigin{fork: &store.ForkLineage{Wakes: []store.ForkWake{{UserItemID: "wake-early", Woke: woke}, {UserItemID: "wake-later", Woke: woke}}}},
		items:  threadItems{all: []agentapi.Item{{ID: "wake-early"}, {ID: "owner"}, {ID: "wake-later"}, {ID: "local-later"}}},
		turn:   threadTurn{timings: []TurnTiming{{UserItemID: "local-later", Woke: woke}}},
	}
	for user, want := range map[string][]string{"wake-early": {"wake-early"}, "owner": {"wake-early"}, "local-later": {"wake-early", "wake-later", "local-later"}} {
		var got []string
		for _, w := range s.forkWakes(user) {
			got = append(got, w.UserItemID)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("at %s: %v, want %v", user, got, want)
		}
	}
}

// A request yolo mode failed to approve is the owner's: the creator hears
// it waits, and of the owner's answer.
func TestChildFailedAutomaticApprovalReachesTheCreator(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	m.mu.Lock()
	m.sessions[sum.ID].mode = store.ModeYolo
	m.mu.Unlock()
	child.SetRespondHook(func(context.Context, string, agentapi.Answer) error { return errors.New("provider unavailable") })
	child.EmitInteraction(onceRequest("retry", ""))
	waitUntil(t, "the failed approvals", func() bool { return len(child.Responds()) == 2 })
	waitUntil(t, "the ask on the card", func() bool { return cardKinds(t, m, caller.ID) == "started, ask" })
	m.mu.Lock()
	waits := slices.ContainsFunc(m.sessions[caller.ID].family.childNotes, func(n store.WebChildNote) bool { return n.Key == sum.ID+"/ask" })
	m.mu.Unlock()
	if !waits {
		t.Fatal("no waiting note for the request")
	}
	child.SetRespondHook(nil)
	ix := interactionOf(t, m, sum.ID, "retry")
	if _, err := m.Answer(sum.ID, "retry", agentapi.Answer{Decision: ix.Options[0].ID}); err != nil {
		t.Fatal(err)
	}
	if e := detail(t, m, caller.ID).ChildThreads[0].Events; e[1].Answer == "" {
		t.Fatalf("the owner's answer is not on the card: %+v", e)
	}
}

// A wake turn names the Threads whose notes its prompt delivered, whether the
// turn's start is known before the prompt or after it. A note that a tool call
// delivers came while the turn worked, and is none of what started it.
func TestWakeTurnNamesOnlyWhatItsPromptDelivered(t *testing.T) {
	t.Parallel()
	for _, startsFirst := range []bool{false, true} {
		t.Run(fmt.Sprint("start first ", startsFirst), func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			caller, conv := createSession(t, m, prov)
			target := namedProject(t, m, "Target")
			var kids []SessionSummary
			end := map[string]func(){}
			for _, name := range []string{"One", "Two", "Three"} {
				kid, kc := spawnOK(t, m, prov, conv, "call-"+name, fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true,"name":%q}`, target, name))
				kc.EmitTurn(agentapi.TurnWorking, "")
				kids = append(kids, kid)
				end[name] = func() { kc.EmitTurn(agentapi.TurnCompleted, "") }
			}
			end["One"]()
			waitSends(t, conv, 1)
			waitUntil(t, "the send", func() bool { return !queueSends(m, caller.ID) })
			end["Two"]()
			if startsFirst {
				conv.EmitTurn(agentapi.TurnWorking, "")
			}
			if note := conv.Request().Hooks.Prompt(t.Context()); strings.Count(note, "ended its turn: completed") != 2 {
				t.Fatalf("the prompt got %q", note)
			}
			end["Three"]()
			if v := conv.Request().Hooks.Pre(t.Context(), agentapi.ToolUse{Tool: "view"}); !strings.Contains(v.Context, "Three") {
				t.Fatalf("the tool call got %q", v.Context)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			tt := detail(t, m, caller.ID).TurnTimings
			want := []store.TurnWoke{{Thread: kids[0].ID, Name: "One", End: "finished"}, {Thread: kids[1].ID, Name: "Two", End: "finished"}}
			if got := tt[len(tt)-1].Woke; !slices.Equal(got, want) {
				t.Fatalf("woke = %+v, want %+v", got, want)
			}
		})
	}
}

// queueSends reports whether a prompt from the queue of id is on its way.
func queueSends(m *Manager, id string) (sending bool) {
	setSession(m, id, func(s *webSession) { sending = s.queue.sending != nil })
	return sending
}

// A turn that fails while a closed Thread opens again ends on its creator's
// card as failed.
func TestChildTurnFailedDuringOpenEnds(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, namedProject(t, m, "Target")))
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return cardKinds(t, m, caller.ID) == "started, end completed" })
	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	prov.SetOpenHook(func(c *agenttest.Conversation) {
		prov.SetOpenHook(nil)
		c.EmitTurn(agentapi.TurnWorking, "")
		c.EmitTurn(agentapi.TurnFailed, "boom")
	})
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
	waitUntil(t, "the failed end", func() bool {
		return strings.HasPrefix(cardKinds(t, m, caller.ID), "started, end completed, message, end failed")
	})
}

// The words of a program that asks for a password stay in its own Thread.
func TestChildCardNamesAPasswordRequestByItsTitle(t *testing.T) {
	t.Parallel()
	ix := agentapi.Interaction{
		Kind: agentapi.InteractionQuestion, Title: "Secret for TOKEN", Detail: "deploy asks",
		Questions: []agentapi.Question{{Text: "Token of the shop:"}},
	}
	if got := askText(ix); got != "Token of the shop:" {
		t.Fatalf("a question = %q", got)
	}
	ix.Secret = &agentapi.SecretRequest{Name: "TOKEN", Input: agentapi.SecretInputSecret}
	if got := askText(ix); got != ix.Title {
		t.Fatalf("a password request = %q", got)
	}
}
