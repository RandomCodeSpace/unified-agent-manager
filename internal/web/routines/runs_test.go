package routines

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// A due firing starts a run on the schedule, named after the routine and the
// time, and moves the next run one step on.
func TestADueRoutineFires(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Deps"))
	c.check()
	if len(c.runs) != 0 {
		t.Fatal("fired before its time")
	}
	c.now = r.NextRun.Add(time.Second)
	c.check()
	got := c.routine(r.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != bySchedule || got.Runs[0].TaskID != "thread-1" || !got.NextRun.Equal(r.NextRun.Add(time.Hour)) {
		t.Fatalf("routine = %+v", got)
	}
	if run := c.runs[0]; run.name != "Deps · 2026-10-02 11:30" || run.prompt != "check the dependencies" || run.routine.ID != r.ID {
		t.Fatalf("started with %+v", run)
	}
	if c.changes != 0 {
		t.Fatalf("%d changes did not end", c.changes)
	}
}

// A firing while the previous run's Thread still works is recorded as skipped
// and starts nothing.
func TestRoutineRunsNeverOverlap(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Flaky tests"))
	first := c.fire(r.ID)
	if got := c.fire(r.ID); got.Outcome != skipped || got.Reason != "still running" || got.TaskID != "" {
		t.Fatalf("second run = %+v", got)
	}
	if len(c.runs) != 1 {
		t.Fatal("a skipped run started a Thread")
	}
	// The run ended, but the owner sent its Thread a follow-up: still running.
	c.end(first.TaskID, ThreadDone)
	c.check()
	c.threads[first.TaskID].Busy = true
	if got := c.fire(r.ID); got.Outcome != skipped {
		t.Fatalf("run beside a working follow-up = %+v", got)
	}
}

// Runs that started a Thread count against the day's limit; skips do not.
func TestRoutineDailyLimit(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	in := hourly("Twice a day")
	in.MaxRunsPerDay = new(2)
	r := c.create(in)
	first := c.fire(r.ID)
	if got := c.fire(r.ID); got.Outcome != skipped || got.Reason != "still running" {
		t.Fatalf("run while busy = %+v", got)
	}
	c.end(first.TaskID, ThreadDone)
	c.check()
	second := c.fire(r.ID)
	if second.TaskID == "" {
		t.Fatalf("second run = %+v, want a Thread: the skip must not count", second)
	}
	c.end(second.TaskID, ThreadDone)
	c.check()
	if got := c.fire(r.ID); got.Outcome != skipped || !strings.Contains(got.Reason, "limit of 2 runs a day") {
		t.Fatalf("third run = %+v", got)
	}
}

func TestRoutineSkipsCannotDisplaceRunLimits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, reason string
		limit        int
	}{
		{"daily", "limit of 1 run a day", 1},
		{"follow-up", "still running", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, c := newFake(t)
			in := hourly("Keep the previous run")
			in.MaxRunsPerDay = &tc.limit
			r := c.create(in)
			first := c.threads[c.fire(r.ID).TaskID]
			first.State, first.Busy = ThreadDone, tc.name == "follow-up"
			c.check()
			for i := range store.MaxRoutineRuns + 1 {
				if run := c.fire(r.ID); run.Outcome != skipped || !strings.Contains(run.Reason, tc.reason) {
					t.Fatalf("after %d skips: %+v", i, run)
				}
			}
			c.restart()
			history := c.routine(r.ID).Runs
			if len(history) != store.MaxRoutineRuns || history[len(history)-1].Outcome != skipped {
				t.Fatal("expected a full history of skipped runs")
			}
			if run := c.fire(r.ID); run.Outcome != skipped || !strings.Contains(run.Reason, tc.reason) {
				t.Fatalf("after restart: %+v", run)
			}
			if tc.name == "follow-up" {
				first.Busy = false
				if next := c.fire(r.ID); next.TaskID == "" {
					t.Fatalf("after follow-up finished: %+v", next)
				}
			}
		})
	}
}

// A routine whose runs each get a worktree waits while ten of them are on disk.
// Runs in the Project's folder are never limited.
func TestWorktreesOfEarlierRunsHoldTheNext(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	in := hourly("Deps")
	in.Place = &Place{Mode: "worktree", Base: "main", Remote: true}
	r := c.create(in)
	if *r.Place != *in.Place {
		t.Fatalf("place = %+v", r.Place)
	}
	c.worktrees = maxWorktrees
	if run := c.fire(r.ID); run.Outcome != skipped || !strings.HasPrefix(run.Reason, "10 earlier runs still have worktrees.") {
		t.Fatalf("run = %+v", run)
	}
	_, err := f.Update(r.ID, Input{Place: &Place{Mode: "current"}}, nil)
	noErr(t, err)
	if run := c.fire(r.ID); run.TaskID == "" {
		t.Fatalf("in the Project's folder: %+v", run)
	}
}

func TestRoutineOldHistoryAndLocalMidnight(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	now := time.Date(2026, 10, 2, 23, 59, 0, 0, time.FixedZone("local", 5*3600))
	c.now = now
	// A pre-upgrade record has no daily count or separate Thread link.
	f.Load(map[string]store.WebRoutine{
		"r": {ID: "r", MaxRunsPerDay: 2, Runs: []store.WebRoutineRun{
			{At: now.Add(-24 * time.Hour), Outcome: finished},
			{At: now.Add(-time.Hour), Outcome: finished, TaskID: "previous"},
			{At: now.Add(-time.Minute), Outcome: failed},
			{At: now, Outcome: skipped},
		}},
	})
	f.mu.Lock()
	defer f.mu.Unlock()
	r := f.list["r"]
	if r.RunsOnDay != 2 || r.LastTask.TaskID != "previous" {
		t.Fatalf("restored %d attempts, last Thread %q", r.RunsOnDay, r.LastTask.TaskID)
	}
	if s, ok := f.fire(r, bySchedule, now); ok || s.run.Outcome != skipped {
		t.Fatalf("scheduled before midnight: %+v", s.run)
	}
	if s, ok := f.fire(r, byEvent, now.Add(time.Minute)); !ok || r.RunsOnDay != 1 {
		t.Fatalf("event at local midnight: %+v, counted %d", s.run, r.RunsOnDay)
	}
}

// The switch counts for the Thread of the run that goes on, and for the first
// turn of any of the routine's Threads.
func TestRoutineRunWithoutSubagents(t *testing.T) {
	t.Parallel()
	f, _ := newFake(t)
	r := &store.WebRoutine{ID: "r", NoSubagents: true}
	f.list["r"] = r
	check := func(when string, thread, other, first bool) {
		t.Helper()
		if got := [3]bool{f.Alone("r", "a", false), f.Alone("r", "b", false), f.Alone("r", "b", true)}; got != [3]bool{thread, other, first} {
			t.Errorf("%s: the run's Thread, another one, its first turn = %t", when, got)
		}
	}
	check("no run", false, false, true)
	f.active["r"] = &activeRun{id: "run"}
	check("the Thread is made", false, false, true)
	f.active["r"].thread = "a"
	check("the run goes on", true, false, true)
	r.NoSubagents = false
	check("switched on", false, false, false)
	if f.Alone("", "a", true) {
		t.Error("a Thread of no routine has no subagents")
	}
}

// The owner's devices follow the same rule. A routine that is gone gives its run
// none, as nothing says that it may have them.
func TestRoutineRunWithTheOwnersDevices(t *testing.T) {
	t.Parallel()
	f, _ := newFake(t)
	r := &store.WebRoutine{ID: "r", MyComputer: true}
	f.list["r"], f.active["r"] = r, &activeRun{id: "run", thread: "a"}
	check := func(when, thread string, first, computer, browser bool) {
		t.Helper()
		if c, b := f.OwnerDevices("r", thread, first); c != computer || b != browser {
			t.Errorf("%s: computer %t, browser %t", when, c, b)
		}
	}
	check("the run goes on", "a", false, true, false)
	check("the first turn of the next run", "b", true, true, false)
	check("the Thread of an earlier run", "b", false, true, true)
	r.MyComputer, r.MyBrowser = false, true
	check("the other way round", "a", false, false, true)
	delete(f.active, "r")
	check("after the run", "a", false, true, true)
	delete(f.list, "r")
	check("the routine is gone in the first turn", "a", true, false, false)
	check("the routine is gone", "a", false, true, true)
}

// The service hears of each saved change, once the routines are free again.
func TestAChangedRoutineTellsTheService(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r, err := f.Create("p", hourly("Deps"), nil)
	noErr(t, err)
	if _, err := f.Update(r.ID, Input{Name: new("")}, nil); err == nil || len(c.changed) != 0 {
		t.Fatalf("a refused change: %v, told %v", err, c.changed)
	}
	_, err = f.Update(r.ID, Input{MyComputer: new(true)}, nil)
	noErr(t, err)
	if len(c.changed) != 1 || c.changed[0] != r.ID {
		t.Fatalf("told %v", c.changed)
	}
}

func TestRoutineRestartWithOnlySkipsInHistory(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	now := c.now
	last := store.RoutineTask{RunID: "run", TaskID: "thread", At: now.Add(-time.Hour), Outcome: running}
	f.Load(map[string]store.WebRoutine{
		"r": {ID: "r", LastTask: last, Runs: []store.WebRoutineRun{{At: now, Outcome: skipped}}},
	})
	active := f.active["r"]
	if active == nil || active.id != last.RunID || active.thread != last.TaskID || !active.started.Equal(last.At) {
		t.Fatalf("restored active run: %+v", active)
	}
	r := f.list["r"]
	endRun(r, last.RunID, timeLimit, "deadline", now)
	if r.LastTask.Outcome != timeLimit || r.Runs[0].Outcome != skipped {
		t.Fatalf("after deadline: last Thread %+v, history %+v", r.LastTask, r.Runs)
	}
}

// After a restart a run without a Thread failed, and the time of one whose
// Thread still waits to start counts from now.
func TestRestartWithARunningRun(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Cut"))
	_, err := c.f.Fire(r.ID, nil)
	noErr(t, err)
	c.restart()
	if run := c.routine(r.ID).Runs[0]; run.Outcome != failed || !strings.Contains(run.Reason, "stopped before the thread started") || run.EndedAt.IsZero() {
		t.Fatalf("a run without a Thread = %+v", run)
	}
	run := c.fire(r.ID)
	c.threads[run.TaskID].Unbegun = true
	c.now = c.now.Add(time.Hour)
	if f := c.restart(); !f.active[r.ID].started.Equal(c.now) {
		t.Fatalf("active = %+v", f.active[r.ID])
	}
}

// How a run ends depends on its Thread, and on whether it was asked to stop at
// its limit.
func TestRunEndsAsItsThreadSays(t *testing.T) {
	t.Parallel()
	const limit = "cancelled after the limit of 30 minutes"
	for name, tc := range map[string]struct {
		progress       Progress
		outcome        string
		reason         string
		atLimit, after string
	}{
		"works":   {Progress{State: ThreadWorks}, "", "", "", ""},
		"waits":   {Progress{State: ThreadWaits}, "", "", "", ""},
		"goes on": {Progress{State: ThreadGoesOn}, "", "", "", ""},
		"gone":    {Progress{State: ThreadGone}, failed, "the thread was deleted", failed, "the thread was deleted"},
		"done":    {Progress{State: ThreadDone}, finished, "", timeLimit, limit},
		"stopped": {Progress{State: ThreadStopped}, cancelled, "stopped in the thread", timeLimit, limit},
		"failed":  {Progress{State: ThreadFailed, Reason: "why"}, failed, "why", failed, "why"},
		"unsent":  {Progress{State: ThreadUnsent, Reason: "why"}, failed, "why", timeLimit, limit},
		"overdue": {Progress{State: ThreadOverdue}, timeLimit, limit, timeLimit, limit},
	} {
		f, c := newFake(t)
		c.threads["thread"] = &fakeThread{Progress: tc.progress}
		r := &store.WebRoutine{MaxMinutes: 30}
		if outcome, reason, cancel := f.outcome(r, &activeRun{thread: "thread", started: c.now}, c.now); outcome != tc.outcome || reason != tc.reason || cancel {
			t.Errorf("%s: %q, %q, cancel %t", name, outcome, reason, cancel)
		}
		if outcome, reason, _ := f.outcome(r, &activeRun{thread: "thread", started: c.now, limited: true}, c.now); outcome != tc.atLimit || reason != tc.after {
			t.Errorf("%s at the limit: %q, %q", name, outcome, reason)
		}
	}
	f, c := newFake(t)
	if outcome, _, cancel := f.outcome(&store.WebRoutine{}, &activeRun{}, c.now); outcome != "" || cancel {
		t.Error("a run ended before it had a Thread")
	}
}

// The time of a run counts from its Thread's first turn, not while it waits.
// Past the limit its turn is cancelled, again each minute, until it ends.
func TestTheTimeLimitOfARun(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	in := hourly("Long one")
	in.MaxMinutes = new(5)
	r := c.create(in)
	run := c.fire(r.ID)
	thread := c.threads[run.TaskID]
	pass := func(d time.Duration, stops int) {
		t.Helper()
		c.now = c.now.Add(d)
		c.check()
		if len(c.stops) != stops {
			t.Fatalf("at %v: %d cancels, want %d", c.now.Sub(friday), len(c.stops), stops)
		}
	}
	thread.Progress = Progress{State: ThreadWaits}
	pass(20*time.Minute, 0)
	if f.OverLimit(r.ID, run.TaskID) {
		t.Fatal("over its limit while it waits")
	}
	thread.Progress = Progress{State: ThreadWorks, Began: c.now.Add(time.Minute)}
	pass(5*time.Minute, 0)
	if last := thread.last; last.Began || last.Limit != 5*time.Minute {
		t.Fatalf("asked with %+v", last)
	}
	pass(time.Minute, 1)
	if want := run.TaskID + ": Stopped at the routine's time limit (5 min)"; c.stops[0] != want {
		t.Fatalf("stopped with %q, want %q", c.stops[0], want)
	}
	if !f.OverLimit(r.ID, run.TaskID) || f.OverLimit(r.ID, "other") || f.OverLimit("other", run.TaskID) {
		t.Fatal("OverLimit is about another run")
	}
	pass(30*time.Second, 1)
	c.stopErr = errors.New("busy")
	pass(30*time.Second, 2)
	if last := thread.last; !last.Began || !last.Limited {
		t.Fatalf("asked with %+v", last)
	}
	c.end(run.TaskID, ThreadStopped)
	pass(0, 2)
	if got := c.routine(r.ID).Runs[0]; got.Outcome != timeLimit || got.Reason != "cancelled after the limit of 5 minutes" {
		t.Fatalf("run = %+v", got)
	}
}

// A run that did not start its Thread failed with the reason; one whose Thread
// was made keeps its link. The next run starts.
func TestARunThatDoesNotStart(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Deps"))
	c.startErr, c.unmade = feature.Errorf(502, "no quota"), true
	if run := c.fire(r.ID); run.Outcome != failed || run.Reason != "no quota" || run.TaskID != "" {
		t.Fatalf("without a Thread: %+v", run)
	}
	c.unmade = false
	run := c.fire(r.ID)
	if run.Outcome != failed || run.TaskID == "" {
		t.Fatalf("with a Thread: %+v", run)
	}
	c.startErr = nil
	c.end(run.TaskID, ThreadUnsent)
	if run := c.fire(r.ID); run.Outcome != running {
		t.Fatalf("next run = %+v", run)
	}
}

// A routine that went, or whose run is another one, as the Thread is made, does
// not get the Thread.
func TestARoutineThatGoesAsItsRunStarts(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Gone"))
	_, err := f.Fire(r.ID, nil)
	noErr(t, err)
	noErr(t, f.Delete(r.ID, nil))
	c.settle()
	if len(c.runs) != 1 || len(f.List("")) != 0 || len(c.saved) != 0 {
		t.Fatalf("%d runs, routines %+v", len(c.runs), f.List(""))
	}
}

// Nothing fires while a backup runs or once the service stops, and what is due
// does after it.
func TestNothingFiresDuringABackupOrAStop(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Deps"))
	c.now = c.now.Add(2 * time.Hour)
	c.backup = errors.New("a backup runs")
	c.check()
	if _, err := f.Fire(r.ID, nil); !errors.Is(err, c.backup) {
		t.Errorf("run now during a backup = %v", err)
	}
	if n := len(c.routine(r.ID).Runs); n != 0 {
		t.Fatalf("%d runs during the backup", n)
	}
	c.backup = nil
	c.check()
	if n := len(c.routine(r.ID).Runs); n != 1 {
		t.Fatalf("%d runs after the backup", n)
	}
	// The stop comes between the firing and the start of its Thread.
	c.end("thread-1", ThreadDone)
	c.check()
	_, err := f.Fire(r.ID, func(Routine, int) error { c.closed = true; return nil })
	noErr(t, err)
	c.settle()
	if len(c.runs) != 1 {
		t.Fatal("a service that stops started a Thread")
	}
	if c.restart(); c.routine(r.ID).Runs[0].Outcome != failed {
		t.Fatalf("after the restart: %+v", c.routine(r.ID).Runs[0])
	}
}

// A due routine that cannot be saved does not start: a restart would start it
// again. The next check does.
func TestADueRoutineThatCannotBeSaved(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Deps"))
	c.now = r.NextRun
	c.saveErr = errDiskFull
	c.check()
	if got := c.routine(r.ID); len(got.Runs) != 0 || !got.NextRun.Equal(r.NextRun) || len(c.runs) != 0 {
		t.Fatalf("on a full disk: %+v", got)
	}
	c.saveErr = nil
	if c.check(); len(c.runs) != 1 {
		t.Fatal("did not start with space again")
	}
}

// A run's first message names the previous run's outcome and quotes what its
// Thread came to.
func TestPromptNamesThePreviousRun(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	r := c.create(hourly("Deps"))
	first := c.fire(r.ID)
	c.fire(r.ID) // skipped, so not the previous run
	c.end(first.TaskID, ThreadFailed)
	c.threads[first.TaskID].Reason = "the turn failed"
	c.threads[first.TaskID].Outcome = "Bumped 2 modules\nand no more"
	c.check()
	c.fire(r.ID)
	want := "check the dependencies\n\n[uam] The previous run of this routine (2026-10-02 10:30) ended failed: the turn failed. Its thread's outcome, quoted:\n> Bumped 2 modules\n> and no more"
	if got := c.runs[1].prompt; got != want {
		t.Fatalf("sent %q, want %q", got, want)
	}
}

// The loop checks at once when it starts, and as soon as it is woken.
func TestRunChecksWhenItIsWoken(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	checks := make(chan struct{})
	wake := make(chan struct{}, 1)
	f := New(ctx, wake, wakeCore{&fakeCore{t: t}, checks})
	done := make(chan struct{})
	go func() { f.Run(); close(done) }()
	<-checks
	wake <- struct{}{}
	<-checks
	stop()
	<-done
}

// wakeCore tells of each check.
type wakeCore struct {
	*fakeCore
	checks chan struct{}
}

func (c wakeCore) BeginChange() (func(), error) {
	c.checks <- struct{}{}
	return nil, errors.New("no check here")
}
