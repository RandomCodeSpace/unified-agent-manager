package web

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// after has a new Thread of o's Project start after o.
func after(t *testing.T, m *Manager, o SessionSummary) SessionSummary {
	t.Helper()
	return launchNamed(t, m, o.ProjectID, "after", func(r *CreateRequest) { r.StartAfter = o.ID })
}

// Each end of a check that sends nothing back lets the Thread that starts
// after this one go: no summary changes with it.
func TestTheEndOfACheckStartsTheThreadAfter(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"passed", "no command", "rounds used", "switched off"} {
		t.Run(end, func(t *testing.T) {
			t.Parallel()
			m, sum, conv, dir := gateThread(t, true)
			setCheck(t, dir, "FAIL\n", 1)
			switch end {
			case "passed":
				setCheck(t, dir, "ok\n", 0)
			case "no command":
				none := ""
				_, err := m.patchProject(sum.ProjectID, projectPatch{CheckCommand: &none})
				noErr(t, err)
			case "switched off":
				slow := "sleep 0.3; exit 0"
				_, err := m.patchProject(sum.ProjectID, projectPatch{CheckCommand: &slow})
				noErr(t, err)
			}
			ownerPrompt(t, m, sum, conv, "fix")
			w := after(t, m, sum)
			if w.Waiting.Reason != "" {
				t.Fatalf("it waits for a finished Thread: %+v", w.Waiting)
			}
			// The next turn edits, so its end runs the check.
			mustSubmit(t, m, sum.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
			w = after(t, m, sum)
			if w.Waiting.Reason != "thread" {
				t.Fatalf("waiting = %+v", w.Waiting)
			}
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(editItem("e1"))
			m.mu.Lock()
			if end == "rounds used" {
				m.sessions[sum.ID].loops.gateRounds = checkGateRounds
			}
			m.mu.Unlock()
			conv.EmitTurn(agentapi.TurnCompleted, "")
			if end == "switched off" {
				_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": false}})
				noErr(t, err)
			}
			waitWorks(t, m, w)
		})
	}
}

// A continuation that does not go ends the wait for it: the Thread that
// starts after says how the other one stands.
func TestAContinuationThatDoesNotGoIsSaid(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
	noErr(t, err)
	first := launchNamed(t, m, addProject(t, m, t.TempDir()), "first", nil)
	waitWorks(t, m, first)
	w := after(t, m, first)
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.SetOpenError(errors.New("no runtime"))
	next := startManager(t, st, p)
	waitUntil(t, "the refused continuation", func() bool { return mustSummary(t, next, first.ID).State == StateFailed })
	waitUntil(t, "how it ended", func() bool { return mustSummary(t, next, w.ID).Waiting.Ended == "failed" })
}

// What each field that takesPlace, inLineLocked and checkAfterLocked read
// holds back, and where its end calls startWaitingLocked. "summary" is a
// change that changedLocked publishes, which ends with that call.
//
//	limit.starting     releasePlace
//	queue.sending      drain's end, its refused peer message, and steerQueued's end
//	folder.setup       releaseSetupLocked, stopSetupLocked: summary (State)
//	opening, base, asks.all: summary (State)
//	backups.hold       releaseTurnsLocked
//	removed            forgetLocked
//	stage              restageLocked: summary (Stage)
//	queue.prompts, queue.paused, Waits: summary (every change sets queue.changed)
//	compaction.running EventCompaction: summary (Compacting); an open that clears it: summary (State)
//	conv               summary (Open)
//	sends.unconfirmed  checkSent
//	queue.refused      applyTurnLocked
//	budget.limit       setBudget and the end of a wrap-up: summary (Budget)
//	stop.ownerSeq      a Stop also pauses the queue; ResumeQueue and a new message: summary (queue)
//	limit.startAfter   checkAfterLocked itself: summary (Waiting)
//	retry.pending      sendRetry, and retry.cancelLocked's callers: summary (Retry)
//	loops.gate         startCheckGateLocked's end; loops.endGateLocked in a send (State), restageLocked (Stage) and forgetLocked
//	resume.interrupted resumeTurn; dropResumeLocked's callers: summary (queue)
//	peers.turn, peers.steered: summary (SubagentsRunning), as they hold only with a subagent that runs
//	subagents, execution.state: summary
//	sends.last, name, title: summary, or the durable key
//	settings           UpdateSettings
//	sign-in            applyAccount, checkAvailability, availableProvider
//	planned restart: binaryLoop, RequestRestart, CancelRestart
//
// The minute sweep looks too, for what this table forgot.
func TestTheMinuteSweepStartsAForgottenThread(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	w := launchNamed(t, m, project, "waits", nil)
	forgotten := after(t, m, first)
	// A place that got free, and an end, with no call.
	m.mu.Lock()
	s := m.sessions[first.ID]
	s.base = StateCompleted
	m.mu.Unlock()
	pause()
	wantWaiting(t, m, "limit", w)
	m.sweepMinute()
	waitWorks(t, m, w)
	convOf(t, prov, w).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, forgotten)
}

// The end of a backup says again why each Thread waits.
func TestTheEndOfABackupShowsTheLineAgain(t *testing.T) {
	t.Parallel()
	m, _, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	w := launchNamed(t, m, project, "waits", nil)
	shown := func() WaitingToStart {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[w.ID].limit.shownWaiting
	}
	m.mu.Lock()
	m.backups.hold = make(chan struct{})
	m.mu.Unlock()
	_, err := m.Rename(first.ID, "renamed")
	noErr(t, err)
	if got := shown(); got.Reason != "" {
		t.Fatalf("during the backup: %+v", got)
	}
	m.mu.Lock()
	m.releaseTurnsLocked()
	m.mu.Unlock()
	if got := shown(); got.Reason != "limit" {
		t.Fatalf("after the backup: %+v", got)
	}
}

// A page that opens the waiting Thread of a routine after a restart opens its
// conversation without autopilot: the start turns it on again.
func TestAPageDoesNotTakeTheAutopilotOfAWaitingRun(t *testing.T) {
	t.Parallel()
	m, _, project := newCommandRoutineManager(t)
	setLimit(t, m, 1)
	busy := launchNamed(t, m, project, "busy", nil)
	waitWorks(t, m, busy)
	in := hourly("Unattended")
	in.Autopilot = ptr(true)
	sum := mustSummary(t, m, runNow(t, m, project, mustRoutine(t, m, project, in).ID).TaskID)
	typed := launchNamed(t, m, project, "typed", nil)
	wantWaiting(t, m, "limit", sum, typed)
	st := m.store
	noErr(t, m.Shutdown(context.Background()))
	prov := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	prov.SetModels(routineModels, nil)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
	prov.AddConversation(busy.ConversationID, nil)
	next := startManager(t, st, prov)
	waitWorks(t, next, typed)
	wantWaiting(t, next, "limit", sum)
	noErr(t, next.View(context.Background(), sum.ID))
	if !mustSummary(t, next, sum.ID).Open {
		t.Fatal("the page did not open the conversation")
	}
	convOf(t, prov.Provider, typed).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, next, sum)
	if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", got)
	}
	if got := prov.sentNoAutopilot(); !slices.Equal(got, []bool{true, false}) {
		t.Fatalf("prompts sent with NoAutopilot = %v", got)
	}
}

// A reply that waits behind a marked prompt ends with a restart, as its
// message does: it is not kept in the queue too.
func TestAReplyBehindAWaitingPromptIsNotKeptOverARestart(t *testing.T) {
	t.Parallel()
	m, _, st, project := limited(t, 1)
	busy := launchNamed(t, m, project, "busy", nil)
	waitWorks(t, m, busy)
	w := launchNamed(t, m, project, "waits", nil)
	msg := store.WebPeerMessage{ID: mustUUID(t), To: busy.ID, Status: peerReplying, At: m.now(), UpdatedAt: m.now()}
	m.mu.Lock()
	m.settings.ThreadMessages = true
	m.sessions[w.ID].peers.outbox = []store.WebPeerMessage{msg}
	m.persistLocked(m.sessions[w.ID])
	m.enqueuePeerLocked(m.sessions[w.ID], m.peerFromLocked(msg.ID, m.sessions[busy.ID], true), "the reply", "")
	s := m.sessions[w.ID]
	for i := range s.queue.prompts {
		s.queue.prompts[i].Waits = true
	}
	saved := s.savedQueue()
	m.mu.Unlock()
	if len(saved) != 1 || saved[0].Text != "waits" {
		t.Fatalf("saved = %+v", saved)
	}
	// Nor is one that an earlier build saved taken back.
	if q := (QueuedPrompt{RequestID: replyRequestPrefix + "x", Text: "the reply", Waits: true}); q.waitedForAgent() {
		t.Fatal("a saved reply is loaded")
	}
	noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ThreadMessages = true; return nil }))
	noErr(t, m.Shutdown(context.Background()))
	next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	waitWorks(t, next, w)
	// What waits now is the news that no answer comes, not the reply.
	if d := detail(t, next, w.ID); slices.ContainsFunc(d.Queue, func(q QueuedPrompt) bool { return !q.wakes() }) {
		t.Fatalf("queue = %+v", d.Queue)
	}
	if got := onlyMessage(t, next); got.Status != peerInterrupted {
		t.Fatalf("message = %+v", got)
	}
}

// The time of a routine's run counts from the start of its first turn, also
// after a restart, and a later wait inside the run does not stop the clock.
func TestRoutineTimeCountsFromItsFirstTurn(t *testing.T) {
	t.Parallel()
	m, _, project := newCommandRoutineManager(t)
	setLimit(t, m, 1)
	st := m.store
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	in := hourly("Run")
	in.MaxMinutes = ptr(5)
	r := mustRoutine(t, m, project, in)
	sum := mustSummary(t, m, runNow(t, m, project, r.ID).TaskID)
	wantWaiting(t, m, "limit", sum)
	noErr(t, m.Shutdown(context.Background()))
	// It has waited for longer than its limit.
	noErr(t, st.Update(func(cfg *store.Config) error {
		saved := cfg.WebRoutines[r.ID]
		saved.Runs[0].At = saved.Runs[0].At.Add(-6 * time.Minute)
		saved.LastTask.At = saved.Runs[0].At
		cfg.WebRoutines[r.ID] = saved
		return nil
	}))
	p := agenttest.NewProvider("fake", allCaps)
	p.SetModels(routineModels, nil)
	next := startManager(t, st, p)
	waitWorks(t, next, sum)
	next.routines.mu.Lock()
	run := next.routines.active[r.ID]
	next.routines.mu.Unlock()
	if run == nil {
		t.Fatalf("the run ended: %+v", mustSummary(t, next, sum.ID).StateDetail)
	}
	over := func(at time.Time) bool {
		t.Helper()
		next.routines.mu.Lock()
		defer next.routines.mu.Unlock()
		run.limited, run.cancelAt = false, time.Time{}
		_, _, cancel := next.runOutcome(next.routines.list[r.ID], run, at)
		return cancel
	}
	if over(next.now()) {
		t.Fatal("a run that waited over a restart is stopped as it starts")
	}
	conv := convOf(t, p, sum)
	conv.EmitTurn(agentapi.TurnWorking, "")
	began := detail(t, next, sum.ID).TurnTimings[0].StartedAt
	if over(began.Add(4*time.Minute)) || !over(began.Add(6*time.Minute)) {
		t.Fatal("the time does not count from the first turn")
	}
	// Its queued prompt waits for a place later in the run.
	mustSubmit(t, next, sum.ID, "more", mustUUID(t), ModeQueue, SubmissionQueued)
	other := launchNamed(t, next, project, "other", nil)
	next.mu.Lock()
	next.sessions[other.ID].queue.prompts[0].QueuedAt = began.Add(-time.Hour)
	next.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, next, other)
	// Its own drain finds that no place is left, a moment after the turn ended.
	waitUntil(t, "the rest of the run to wait", func() bool { return mustSummary(t, next, sum.ID).Waiting.Reason != "" })
	wantWaiting(t, next, "limit", sum)
	if over(began.Add(4*time.Minute)) || !over(began.Add(6*time.Minute)) {
		t.Fatal("a later wait set the time again")
	}
}

// A Thread restored from the archive as finished lets the other one start.
func TestStartAfterARestoredThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	first := launchNamed(t, m, addProject(t, m, t.TempDir()), "first", nil)
	waitWorks(t, m, first)
	w := after(t, m, first)
	convOf(t, prov, first).EmitTurn(agentapi.TurnFailed, "")
	_, err := m.Archive(first.ID)
	noErr(t, err)
	if got := mustSummary(t, m, w.ID).Waiting; got.Ended != "archived" {
		t.Fatalf("after the archive: %+v", got)
	}
	_, err = m.Unarchive(first.ID)
	noErr(t, err)
	waitWorks(t, m, w)
}

// While a planned restart waits for the running turns, the line stands still
// and says why, and does not hold the restart back. Start now still starts.
func TestAPlannedRestartHoldsTheLine(t *testing.T) {
	t.Parallel()
	for _, act := range []string{"restart", "cancel", "start now", "reply"} {
		t.Run(act, func(t *testing.T) {
			t.Parallel()
			_, w, _ := fakeBinary(t, "v1")
			m, prov, ts, auth := restartManager(t, w)
			setLimit(t, m, 1)
			project := addProject(t, m, t.TempDir())
			first := launchNamed(t, m, project, "first", nil)
			waitWorks(t, m, first)
			second, third := launchNamed(t, m, project, "second", nil), launchNamed(t, m, project, "third", nil)
			wantWaiting(t, m, "limit", second, third)
			if act == "reply" {
				// It would be lost, so its Thread starts before the restart.
				m.mu.Lock()
				s := m.sessions[second.ID]
				s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: replyRequestPrefix + "x", Text: "reply", QueuedAt: m.now(), From: &store.TurnPeer{Reply: true}})
				m.mu.Unlock()
			}
			if code, st, body := serviceCall(t, ts, auth, "POST", "/api/service/restart"); code != 200 || st.Restart != restartPending || st.BusyTotal != 1 && act != "reply" {
				t.Fatalf("restart = %d %+v %s", code, st, body)
			}
			if act != "reply" {
				wantWaiting(t, m, "restart", second)
			}
			wantWaiting(t, m, "restart", third)
			switch act {
			case "start now":
				noErr(t, m.SteerQueued(third.ID, detail(t, m, third.ID).Queue[0].RequestID))
				waitWorks(t, m, third)
				convOf(t, prov, third).EmitTurn(agentapi.TurnCompleted, "")
			case "cancel":
				if code, _, body := serviceCall(t, ts, auth, "DELETE", "/api/service/restart"); code != 200 {
					t.Fatalf("cancel = %d %s", code, body)
				}
				wantWaiting(t, m, "limit", second, third)
				convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
				waitWorks(t, m, second)
				return
			}
			convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
			if act == "reply" {
				waitWorks(t, m, second)
				if restartBegun(w) {
					t.Fatal("the restart did not wait for the reply")
				}
				return
			}
			waitUntil(t, "the restart", func() bool { return restartBegun(w) })
			wantWaiting(t, m, "restart", second)
			if sent := sentIn(prov, second); len(sent) != 0 {
				t.Fatalf("sent %q before the restart", sent)
			}
			// The daemon asks once more, and stops.
			stopped, err := m.shutdownForRestart(context.Background(), false)
			noErr(t, err)
			if !stopped {
				t.Fatal("the waiting Threads hold the restart")
			}
			p := agenttest.NewProvider("fake", allCaps)
			next := startManager(t, m.store, p)
			waitWorks(t, next, second)
		})
	}
}

// lineOf is a manager with n Threads, all but one waiting for a place.
func lineOf(tb testing.TB, n int) (*Manager, *webSession) {
	tb.Helper()
	st, err := store.Open(tb.TempDir() + "/sessions.json")
	noErr(tb, err)
	m := NewManager(st, []agentapi.Provider{agenttest.NewProvider("fake", allCaps)})
	m.lineOpen = true
	m.infos["fake"] = ProviderInfo{Name: "fake", Available: true}
	var first *webSession
	for i := range n {
		s := newSession(fmt.Sprintf("s%04d", i), "fake", "task", "/tmp", "conv", time.Now())
		s.stage = StageActive
		m.sessions[s.id] = s
		if first == nil {
			first, s.base = s, StateWorking
		}
	}
	return m, first
}

func fillLine(m *Manager, first *webSession) {
	m.settings.ThreadLimit = 1
	for _, s := range m.sessions {
		if s != first {
			s.queue.prompts = []QueuedPrompt{{RequestID: s.id, Text: "x", QueuedAt: s.createdAt}}
			m.holdHeadLocked(s)
		}
	}
}

// One change of what 400 waiting Threads show is one pass over them and a
// second one to see that nothing is left, not one pass for each.
func TestAChangeOfTheLineIsNotAPassForEachThread(t *testing.T) {
	m, first := lineOf(t, 400)
	m.mu.Lock()
	defer m.mu.Unlock()
	fillLine(m, first)
	m.startWaitingLocked()
	looks := m.lineLooks
	m.settings.ThreadLimit = 2
	first.limit.starting = true // both places stay taken
	other := m.sessions["s0001"]
	other.limit.starting = true
	m.startWaitingLocked()
	for _, s := range m.sessions {
		if s != first && s != other && s.limit.shownWaiting.Limit != 2 {
			t.Fatalf("%s shows %+v", s.id, s.limit.shownWaiting)
		}
	}
	if n := m.lineLooks - looks; n > 2 {
		t.Fatalf("%d passes for one change", n)
	}
	// With nobody left in the line, a change looks at no Thread.
	for _, s := range m.sessions {
		s.queue.prompts = nil
	}
	m.startWaitingLocked()
	looks = m.lineLooks
	m.startWaitingLocked()
	if m.lineLooks != looks {
		t.Fatal("an empty line is looked at")
	}
}

func BenchmarkLineWithNobodyWaiting(b *testing.B) {
	m, _ := lineOf(b, 400)
	m.mu.Lock()
	defer m.mu.Unlock()
	for b.Loop() {
		m.startWaitingLocked()
	}
}

func BenchmarkLineLimitChange(b *testing.B) {
	m, first := lineOf(b, 400)
	m.mu.Lock()
	defer m.mu.Unlock()
	fillLine(m, first)
	m.settings.ThreadLimit = 1
	first.limit.starting = true
	m.sessions["s0001"].limit.starting = true
	for i := 0; b.Loop(); i++ {
		m.settings.ThreadLimit = 1 + i%2
		m.startWaitingLocked()
	}
}
