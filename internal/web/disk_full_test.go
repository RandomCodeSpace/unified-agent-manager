package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// fillDisk leaves the disk of st's folder without space until the returned
// func is called.
func fillDisk(t *testing.T, st *store.Store) (free func()) {
	t.Helper()
	free = atomicfile.FailWrites(filepath.Dir(st.Path()), syscall.ENOSPC)
	t.Cleanup(free)
	return free
}

// wantNoSpace checks that err is an answer which says that the disk is full.
func wantNoSpace(t *testing.T, what string, err error) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), "no space left on device") {
		t.Fatalf("%s on a full disk = %v; want the reason", what, err)
	}
}

// An edit or a delete of a routine that cannot be saved is refused, and the
// routine stays as it is, here and after a restart.
func TestARoutineThatCannotBeSavedStaysAsItWas(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Night check"))
	free := fillDisk(t, st)
	_, err := m.features.routines.Update(r.ID, routines.Input{Name: new("Day check"), Enabled: new(false)}, nil)
	wantNoSpace(t, "an edit", err)
	wantNoSpace(t, "a delete", m.features.routines.Delete(r.ID, nil))
	if got := routine(t, m, project, r.ID); !reflect.DeepEqual(got, r) {
		t.Fatalf("routine = %+v, want %+v", got, r)
	}
	free()
	if got, err := m.features.routines.Update(r.ID, routines.Input{Name: new("Day check")}, nil); err != nil || got.Name != "Day check" {
		t.Fatalf("an edit with space again = %+v, %v", got, err)
	}
	noErr(t, m.features.routines.Delete(r.ID, nil))
	if cfg, err := st.Load(); err != nil || len(cfg.WebRoutines) != 0 {
		t.Fatalf("saved routines = %+v, %v", cfg.WebRoutines, err)
	}
}

// A routine that is due while the disk is full does not start: a run that is
// not saved would run again after a restart. It starts once there is space.
func TestARoutineDueOnAFullDiskRunsOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-time.Hour))
	m := c.start(t)
	project := addProject(t, m, t.TempDir())
	r := mustRoutine(t, m, project, once(due))
	hour := mustRoutine(t, m, project, hourly("Each hour"))
	free := fillDisk(t, c.st)
	c.set(due.Add(time.Second))
	checkRoutines(m)
	_, err := m.features.routines.Fire(hour.ID, nil)
	wantNoSpace(t, "Run now", err)
	pause()
	for _, want := range []routines.Routine{r, hour} {
		if got := routine(t, m, project, want.ID); !reflect.DeepEqual(got, want) || len(m.List()) != 0 {
			t.Fatalf("on a full disk: %+v, %d Threads; want %+v", got, len(m.List()), want)
		}
	}
	free()
	c.set(due.Add(time.Minute))
	checkRoutines(m)
	waitUntil(t, "the run's Thread", func() bool {
		got := routine(t, m, project, r.ID)
		return got.DoneRun != "" && len(got.Runs) == 1 && got.Runs[0].TaskID != ""
	})
}

// What a routine's run came to is saved later when the disk is full as it
// starts, so a restart does not call it one that never started.
func TestARunsThreadIsSavedOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Night check"))
	// The Thread's record is saved, and the link to it is not.
	var free func()
	prov.SetOpenHook(func(c *agenttest.Conversation) {
		c.SetSendHook(func(context.Context, string) error { free = fillDisk(t, st); return nil })
	})
	_, err := m.features.routines.Fire(r.ID, nil)
	noErr(t, err)
	waitUntil(t, "the run's Thread", func() bool { return routine(t, m, project, r.ID).Runs[0].TaskID != "" })
	saved := func() string {
		cfg, err := st.Load()
		noErr(t, err)
		return cfg.WebRoutines[r.ID].Runs[0].TaskID
	}
	if saved() != "" {
		t.Fatal("the full disk took the link")
	}
	free()
	checkRoutines(m)
	if saved() == "" {
		t.Fatal("the link was not saved once there was space")
	}
}

// Messages whose removal from the queue cannot be saved are back in it, and
// go as they would have.
func TestAQueueRemovalThatCannotBeSavedIsUndone(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	a, b := mustUUID(t), mustUUID(t)
	mustSubmit(t, m, sum.ID, "A", a, ModeQueue, SubmissionQueued)
	mustSubmit(t, m, sum.ID, "B", b, ModeQueue, SubmissionQueued)
	want := queueJSON(t, detail(t, m, sum.ID).Queue)
	free := fillDisk(t, st)
	for what, remove := range map[string]func() error{
		"Remove the first": func() error { return m.CancelQueued(sum.ID, a) },
		"Remove the last":  func() error { return m.CancelQueued(sum.ID, b) },
		"Clear":            func() error { return m.ClearQueue(sum.ID) },
	} {
		err := remove()
		wantNoSpace(t, what, err)
		if statusOf(err) != 503 {
			t.Errorf("%s = %d", what, statusOf(err))
		}
		if d := detail(t, m, sum.ID); queueJSON(t, d.Queue) != want || d.QueuePaused {
			t.Fatalf("%s: queue %q, paused %t", what, queueTexts(d), d.QueuePaused)
		}
	}
	// A page that lost the answer sends A again: it is not taken for removed.
	mustSubmit(t, m, sum.ID, "A", a, ModeQueue, SubmissionQueued)
	free()
	noErr(t, m.CancelQueued(sum.ID, a))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the other message", func() bool { return strings.Join(conv.Sends(), ",") == "first,B" })
}

// A turn that ends while a removal is being saved sends nothing until that is
// decided: a message that comes back goes before the one behind it.
func TestTheQueueWaitsForARemovalToBeSaved(t *testing.T) {
	t.Parallel()
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprintf("full=%t", full), func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			sum, conv := busySession(t, m, prov)
			a := mustUUID(t)
			mustSubmit(t, m, sum.ID, "A", a, ModeQueue, SubmissionQueued)
			mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeQueue, SubmissionQueued)
			free := func() {}
			if full {
				free = fillDisk(t, st)
			}
			// The save waits here, with the removal made.
			m.persistMu.Lock()
			removed := make(chan error, 1)
			go func() { removed <- m.CancelQueued(sum.ID, a) }()
			waitUntil(t, "the removal", func() bool { return queueTexts(detail(t, m, sum.ID)) == "B" })
			conv.EmitTurn(agentapi.TurnCompleted, "")
			pause()
			d := detail(t, m, sum.ID)
			m.persistMu.Unlock()
			if queueTexts(d) != "B" || d.State != StateCompleted {
				t.Fatalf("while the removal is saved: queue %q, state %s", queueTexts(d), d.State)
			}
			err := <-removed
			if !full {
				noErr(t, err)
				waitUntil(t, "the message behind it", func() bool { return strings.Join(conv.Sends(), ",") == "first,B" })
				return
			}
			wantNoSpace(t, "Remove", err)
			waitUntil(t, "both in the queue", func() bool {
				d := detail(t, m, sum.ID)
				return queueTexts(d) == "A,B" && d.QueuePaused
			})
			free()
			noErr(t, m.ResumeQueue(sum.ID))
			waitUntil(t, "the first message", func() bool { return strings.Join(conv.Sends(), ",") == "first,A" })
		})
	}
}

// What a removal of a waiting message ends goes on too when it cannot be
// saved: the Thread it starts after, and what it paused.
func TestAnUndoneQueueRemovalKeepsWhatTheMessageWaitsFor(t *testing.T) {
	t.Parallel()
	m, prov, st, project := limited(t, 0)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	after := launchNamed(t, m, project, "after", func(r *CreateRequest) { r.StartAfter = first.ID })
	id := detail(t, m, after.ID).Queue[0].RequestID
	free := fillDisk(t, st)
	wantNoSpace(t, "Remove", m.CancelQueued(after.ID, id))
	if got := mustSummary(t, m, after.ID); got.Waiting.Reason != "thread" || got.Waiting.Thread != first.ID {
		t.Fatalf("waiting = %+v", got.Waiting)
	}
	free()
	convOf(t, prov, first).EmitTurn(agentapi.TurnWorking, "")
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message", func() bool { return strings.Join(sentIn(prov, after), ",") == "after" })
}

// Another Thread's message whose removal cannot be saved still waits for its
// receiver, and its sender hears nothing.
func TestAnUndoneQueueRemovalKeepsAnotherThreadsMessage(t *testing.T) {
	t.Parallel()
	m, _, st, a, ca, b, _ := twoThreads(t)
	id := peerRequestPrefix + queuedMessage(t, m, ca, b).ID
	free := fillDisk(t, st)
	wantNoSpace(t, "Remove", m.CancelQueued(b.ID, id))
	if got := onlyMessage(t, m); got.Status != peerQueued || got.Detail != "" || promptNotes(m, a.ID) != "" {
		t.Fatalf("message = %+v", got)
	}
	free()
	noErr(t, m.CancelQueued(b.ID, id))
	if p := onlyMessage(t, m); p.Status != peerCancelled {
		t.Fatalf("after a saved removal = %+v", p)
	}
}

// So does an answer that waits in the queue of the Thread that asked.
func TestAnUndoneQueueRemovalKeepsAnAnswer(t *testing.T) {
	t.Parallel()
	m, _, st, a, ca, b, cb := twoThreads(t)
	setSession(m, a.ID, func(s *webSession) { s.queue.paused = true })
	sendTo(t, ca, "c1", b.ID, "one")
	waitSends(t, cb, 1)
	runTurn(cb, "b1", "an answer")
	waitUntil(t, "the answer to wait", func() bool { return len(detail(t, m, a.ID).Queue) == 1 })
	free := fillDisk(t, st)
	wantNoSpace(t, "Remove", m.CancelQueued(a.ID, replyRequestPrefix+onlyMessage(t, m).ID))
	if got := onlyMessage(t, m); got.Status != peerReplying || promptNotes(m, a.ID) != "" {
		t.Fatalf("message = %+v", got)
	}
	free()
}

// The turn that takes news to a creator still goes when its removal cannot be
// saved.
func TestAnUndoneQueueRemovalKeepsTheNewsToTake(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	id := wakeRequestPrefix + mustUUID(t)
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.family.childNotes = []store.WebChildNote{{Key: "k", Text: "news", Wake: true}, {Key: "seen", Text: "old"}}
	s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: id, Text: wakePrompt, QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: "default"}})
	m.mu.Unlock()
	free := fillDisk(t, st)
	wantNoSpace(t, "Remove", m.CancelQueued(sum.ID, id))
	free()
	m.mu.Lock()
	notes := slices.Clone(s.family.childNotes)
	m.mu.Unlock()
	if !notes[0].Wake || notes[1].Wake {
		t.Fatalf("notes = %+v", notes)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the news", func() bool { return len(conv.Sends()) == 2 })
}

// Each request that a full disk refuses tells the page the reason, and what
// the owner can do.
func TestAFullDiskAnswersWithTheReason(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m, prov: prov}
	sum, _ := busySession(t, m, prov)
	r := mustRoutine(t, m, project, hourly("Night check"))
	mustSubmit(t, m, sum.ID, "A", mustUUID(t), ModeQueue, SubmissionQueued)
	auth := withCookie(ts)
	fillDisk(t, m.store)
	for _, q := range []struct{ method, path, body string }{
		{"PATCH", "/api/settings", `{"thread_limit":5}`},
		{"PATCH", "/api/routines/" + r.ID, `{"name":"Day check"}`},
		{"DELETE", "/api/routines/" + r.ID, ""},
		{"POST", "/api/sessions/" + sum.ID + "/queue/clear", ""},
		{"POST", "/api/sessions/" + sum.ID + "/prompt", `{"text":"B","mode":"queue","request_id":"` + mustUUID(t) + `"}`},
		{"POST", "/api/sessions", `{"provider":"fake","project_id":"` + project + `","prompt":"new","request_id":"` + mustUUID(t) + `"}`},
	} {
		w := ts.want(t, 503, q.method, q.path, q.body, auth)
		if body := w.Body.String(); !strings.Contains(body, "no space left") {
			t.Errorf("%s %s = %s", q.method, q.path, body)
		}
	}
}

// On a full disk nothing that was saved is lost, each change that cannot be
// saved says so, and the page shows the reason. With space again the service
// goes on, without a restart.
func TestAFullDiskLosesNothing(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "A", mustUUID(t), ModeQueue, SubmissionQueued)
	mustRoutine(t, m, project, hourly("Night check"))
	_, err := m.UpdateSettings(SettingsPatch{ThreadLimit: new(3)})
	noErr(t, err)
	noErr(t, m.flush())
	good, err := os.ReadFile(st.Path())
	noErr(t, err)

	free := fillDisk(t, st)
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	wantNoSpace(t, "a setting", err)
	if n := m.Settings().ThreadLimit; n != 3 {
		t.Fatalf("limit = %d after a failed save", n)
	}
	_, err = m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeQueue})
	wantNoSpace(t, "a queued message", err)
	_, err = m.features.routines.Create(project, hourly("Second"), nil)
	wantNoSpace(t, "a routine", err)
	_, err = m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "new", RequestID: mustUUID(t)})
	wantNoSpace(t, "a new Thread", err)
	// The turn ends, and its queue's message cannot be reserved: it is not
	// sent, and waits.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message back in the queue", func() bool {
		d := detail(t, m, sum.ID)
		return queueTexts(d) == "A" && d.QueuePaused
	})
	if sent := conv.Sends(); len(sent) != 1 {
		t.Fatalf("sent %q without a record", sent)
	}
	if got := saveError(m); !strings.Contains(got, "no space left on device") {
		t.Fatalf("the page is told %q", got)
	}
	if got, err := os.ReadFile(st.Path()); err != nil || string(got) != string(good) {
		t.Fatalf("the state file changed on a full disk (%v)", err)
	}
	// A save that is tried again at this moment has one until it failed.
	waitUntil(t, "no temporary file left", func() bool {
		left, _ := filepath.Glob(filepath.Join(filepath.Dir(st.Path()), "*.tmp*"))
		return len(left) == 0
	})
	// A crash now loses only what came after the last good save.
	copied := crashCopy(t, st)

	free()
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "the message", func() bool { return strings.Join(conv.Sends(), ",") == "first,A" })
	waitUntil(t, "a good save", func() bool { return saveError(m) == "" })
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	noErr(t, err)

	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	next := startManager(t, copied, p)
	if d := detail(t, next, sum.ID); queueTexts(d) != "A" || d.State != StateInterrupted || next.Settings().ThreadLimit != 3 || len(next.features.routines.List("")) != 1 {
		t.Fatalf("after a crash: queue %q, state %s, limit %d, %d routines", queueTexts(d), d.State, next.Settings().ThreadLimit, len(next.features.routines.List("")))
	}
}

func saveError(m *Manager) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.saveError
}

// A start on a full disk sends nothing by itself, as it cannot save that it
// did. Once there is space the interrupted Threads go on, without a restart.
func TestAStartOnAFullDiskContinuesOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	for _, limit := range []int{0, 1} {
		t.Run(fmt.Sprintf("limit=%d", limit), func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
			noErr(t, err)
			sum, _ := busySession(t, m, prov)
			mustSubmit(t, m, sum.ID, "later", mustUUID(t), ModeQueue, SubmissionQueued)
			st = restartEnds["crash"](t, m, st)
			storeLimit(t, st, limit)
			free := fillDisk(t, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			m = startManager(t, st, p)
			pause()
			if sent := sentIn(p, sum); len(sent) != 0 {
				t.Fatalf("sent %q without a record", sent)
			}
			free()
			if sent := recovered(t, m, p, sum.ID); len(sent) != 1 || !strings.HasPrefix(sent[0], "UAM restarted during your last turn") {
				t.Fatalf("sent %q", sent)
			}
			if d := detail(t, m, sum.ID); queueTexts(d) != "later" || d.QueuePaused {
				t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
			}
		})
	}
}

// A start on a full disk also holds what goes on by itself without a turn to
// continue: a failed turn's retry, which uses up none of its tries meanwhile,
// and a message that waits in the queue to go. Once there is space both go.
func TestAStartOnAFullDiskHoldsRetriesAndQueues(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	failed, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, failed.ID).Retry != nil })
	waits, _ := createSession(t, m, prov)
	noErr(t, m.Shutdown(context.Background()))
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.Sessions[store.Key("fake", failed.ID)].Web.Retry.At = time.Now().Add(-time.Hour)
		web := cfg.Sessions[store.Key("fake", waits.ID)].Web
		web.Ship = &store.WebShip{Prompt: mustUUID(t), State: shipOpening, StartedAt: time.Now(), Branch: "b", Base: "main"}
		web.Queue, _ = json.Marshal([]QueuedPrompt{{RequestID: web.Ship.Prompt, Text: "ship it", QueuedAt: time.Now(), Settings: PromptSettings{ContextSize: "default"}}})
		cfg.WebSettings.Ship = true
		return nil
	}))
	free := fillDisk(t, st)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(failed.ConversationID, nil)
	p.AddConversation(waits.ConversationID, nil)
	m = startManager(t, st, p)
	pause()
	timer := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[failed.ID].retry.timer != nil
	}
	d := detail(t, m, waits.ID)
	if timer() || len(p.Opens()) != 0 || queueTexts(d) != "ship it" || d.QueuePaused || d.State != StateCompleted && d.State != StateIdle {
		t.Fatalf("on a full disk: retry armed %t, %d opened, queue %q, paused %t, state %s", timer(), len(p.Opens()), queueTexts(d), d.QueuePaused, d.State)
	}
	setNow(m, time.Now()) // the clock stands: the retry, spread from now on, falls due only below
	free()
	waitUntil(t, "the message that waited", func() bool { return strings.Join(sentIn(p, waits), ",") == "ship it" })
	waitUntil(t, "the retry to be armed", timer)
	if r := mustSummary(t, m, failed.ID).Retry; r == nil || r.Attempt != 1 {
		t.Fatalf("retry = %+v", r)
	}
	fireRetry(t, m, failed.ID)
	waitUntil(t, "the retry", func() bool { return strings.Join(sentIn(p, failed), ",") == rateContinuation })
}

// A command whose request cannot be saved does not run and leaves no record:
// sent again with the same request ID it runs.
func TestACommandThatCannotBeReservedRunsWhenSentAgain(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, _, conv := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "usage"}}, nil)
	ran := 0
	conv.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		ran++
		return &agentapi.CommandResult{Kind: "text", Text: "used"}, nil
	}
	last := detail(t, m, sum.ID).LastSubmission
	free := fillDisk(t, st)
	req := CommandRequest{RequestID: mustUUID(t), Name: "usage"}
	_, err := m.Command(sum.ID, req)
	wantNoSpace(t, "a command", err)
	if got := detail(t, m, sum.ID).LastSubmission; !reflect.DeepEqual(got, last) || ran != 0 {
		t.Fatalf("last = %+v, ran %d times", got, ran)
	}
	free()
	if sub, err := m.Command(sum.ID, req); err != nil || sub.Status != SubmissionAccepted || ran != 1 {
		t.Fatalf("sent again = %+v, %v, ran %d times", sub, err, ran)
	}
}

// What a full disk did not take is saved once there is space, also when
// nothing changes any more.
func TestAFailedSaveIsTriedAgainByItself(t *testing.T) {
	old := lazyFlushDelay
	lazyFlushDelay = 50 * time.Millisecond
	t.Cleanup(func() { lazyFlushDelay = old })
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	free := fillDisk(t, st)
	_, err := m.Settle(sum.ID)
	noErr(t, err)
	waitUntil(t, "the reason on the page", func() bool { return strings.Contains(saveError(m), "no space left on device") })
	time.Sleep(4 * persistCoalesce) // the change's own try is over
	free()
	waitUntil(t, "a good save", func() bool { return saveError(m) == "" })
	cfg, err := st.Load()
	noErr(t, err)
	if got := cfg.Sessions[store.Key(prov.Name(), sum.ID)].Web.Stage; got != StageSettled {
		t.Fatalf("saved stage = %q", got)
	}
}

// The end of a branch's record that cannot be saved is saved later: after a
// restart an owner's branch of that name must not count as uam's.
func TestADroppedBranchRecordIsSavedOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	m.recordBranch("/repo/.git", "feat/x")
	m.recordBranch("/other/.git", "feat/y")
	free := fillDisk(t, st)
	m.forgetBranch("/repo/.git", "feat/x")
	m.recordBranch("/other/.git", "feat/z")
	free()
	m.forgetBranch("/other/.git") // the hourly sweep found no branch gone
	cfg, err := st.Load()
	noErr(t, err)
	if want := map[string][]string{"/other/.git": {"feat/y", "feat/z"}}; !reflect.DeepEqual(cfg.WebBranches, want) {
		t.Fatalf("saved = %v, want %v", cfg.WebBranches, want)
	}
}

// Notifications that could not be turned on stay off. The browsers a sign-out
// forgot stay forgotten, also when that is saved only later.
func TestPushSubscriptionsFollowWhatWasSaved(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), pushFileName)
	p, browser := &pushStore{path: path}, newPushReceiver(t)
	fill := func() (free func()) {
		free = atomicfile.FailWrites(filepath.Dir(path), syscall.ENOSPC)
		t.Cleanup(free)
		return free
	}
	subscribe := func(name string) error {
		return p.subscribe(t.Context(), pushSubscription{Subscription: browser.subscription("https://push.example/" + name)})
	}
	free := fill()
	p.setFullDisks([]string{diskSettings})
	_, err := p.publicKey()
	wantNoSpace(t, "the key", err)
	if told := p.fullDisks(); len(told) != 1 {
		t.Fatalf("a failed key forgot the announced disks: %q", told)
	}
	free()
	_, err = p.publicKey()
	noErr(t, err)
	noErr(t, subscribe("a"))
	free = fill()
	wantNoSpace(t, "turn on", subscribe("b"))
	if subs := p.file.Subscriptions; len(subs) != 1 || !strings.HasSuffix(subs[0].Endpoint, "/a") {
		t.Fatalf("subscriptions = %+v", subs)
	}
	wantNoSpace(t, "sign out the others", p.keepOnly(""))
	free()
	p.setFullDisks([]string{diskSettings}) // the next disk check, nothing new
	next := &pushStore{path: path}
	if told := next.fullDisks(); len(told) != 1 || len(next.file.Subscriptions) != 0 {
		t.Fatalf("after a restart: %d browsers, disks %q", len(next.file.Subscriptions), told)
	}
}
