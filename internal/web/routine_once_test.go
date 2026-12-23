package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// onceClock is a service whose clock the test sets; start opens it, again on
// the same store after a stop.
type onceClock struct {
	at   atomic.Pointer[time.Time]
	st   *store.Store
	prov *agenttest.Provider
}

func newOnceClock(t *testing.T, at time.Time) *onceClock {
	t.Helper()
	c := &onceClock{st: openTestStore(t), prov: agenttest.NewProvider("fake", allCaps)}
	c.prov.SetModels(routineModels, nil)
	c.set(at)
	return c
}

func (c *onceClock) set(at time.Time) { c.at.Store(&at) }

func (c *onceClock) start(t *testing.T) *Manager {
	t.Helper()
	m := NewManager(c.st, []agentapi.Provider{c.prov})
	m.now = func() time.Time { return *c.at.Load() }
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	return m
}

func onceAt(at time.Time) *store.RoutineSchedule {
	return &store.RoutineSchedule{Kind: store.ScheduleOnce, Date: at.Format(time.DateOnly), Time: at.Format("15:04")}
}

func once(at time.Time) RoutineInput {
	in := hourly("Tonight")
	in.Schedule = onceAt(at)
	return in
}

// A one-time routine runs at its time, then is off with the run that used it
// up. Neither a clock set back nor a restart runs it again; a new time does.
func TestOnceRoutineRunsOneTime(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-10*time.Hour))
	m := c.start(t)
	project := addProject(t, m, t.TempDir())
	r := mustRoutine(t, m, project, once(due))
	if !r.Enabled || !r.NextRun.Equal(due) || r.DoneRun != "" {
		t.Fatalf("created = %+v", r)
	}
	c.set(due.Add(-time.Second))
	m.checkRoutines()
	if got := routine(t, m, project, r.ID); len(got.Runs) != 0 {
		t.Fatalf("ran before its time: %+v", got.Runs)
	}

	c.set(due.Add(5 * time.Second))
	m.checkRoutines()
	got := routine(t, m, project, r.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != TriggerSchedule || got.Enabled || !got.NextRun.IsZero() || got.DoneRun != got.Runs[0].ID {
		t.Fatalf("at its time = %+v", got)
	}
	waitUntil(t, "the run's task", func() bool { return routine(t, m, project, r.ID).Runs[0].TaskID != "" })
	taskConv(t, c.prov, routine(t, m, project, r.ID).Runs[0].TaskID).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the result", func() bool {
		m.checkRoutines()
		return routine(t, m, project, r.ID).Runs[0].Outcome == RunFinished
	})

	// The clock goes back, and the service restarts before and after the time.
	for _, at := range []time.Time{due.Add(-time.Hour), due.Add(time.Hour)} {
		c.set(at)
		m.checkRoutines()
		noErr(t, m.Shutdown(context.Background()))
		m = c.start(t)
		m.checkRoutines()
		if got := routine(t, m, project, r.ID); len(got.Runs) != 1 || got.Enabled || got.DoneRun != got.Runs[0].ID {
			t.Fatalf("after a restart at %v = %+v", at, got)
		}
	}

	// Its other fields change without a new time, also with the old one sent along.
	done := got.DoneRun
	got, err := m.UpdateRoutine(r.ID, RoutineInput{Name: ptr("Later"), Schedule: onceAt(due)})
	if err != nil || got.Name != "Later" || got.Enabled || got.DoneRun != done {
		t.Fatalf("renamed = %+v, %v", got, err)
	}
	// The clock is before the time again: that is no new time.
	c.set(due.Add(-time.Hour))
	for _, in := range []RoutineInput{{Enabled: ptr(true)}, {Enabled: ptr(true), Schedule: onceAt(due)}} {
		if _, err := m.UpdateRoutine(r.ID, in); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "Set a new date and time") {
			t.Fatalf("resumed without a new time: %v", err)
		}
	}
	c.set(due.Add(time.Hour))
	again := due.Add(26 * time.Hour)
	got, err = m.UpdateRoutine(r.ID, RoutineInput{Schedule: onceAt(again)})
	if err != nil || !got.Enabled || !got.NextRun.Equal(again) || got.DoneRun != "" || len(got.Runs) != 1 {
		t.Fatalf("with a new time = %+v, %v", got, err)
	}
	c.set(again)
	m.checkRoutines()
	if got := routine(t, m, project, r.ID); len(got.Runs) != 2 || got.Enabled || got.DoneRun != got.Runs[0].ID {
		t.Fatalf("at the new time = %+v", got)
	}
	// A new time leaves a routine the owner paused paused.
	other := mustRoutine(t, m, project, once(again.Add(time.Hour)))
	_, err = m.UpdateRoutine(other.ID, RoutineInput{Enabled: ptr(false)})
	noErr(t, err)
	if got, err := m.UpdateRoutine(other.ID, RoutineInput{Schedule: onceAt(again.Add(2 * time.Hour))}); err != nil || got.Enabled {
		t.Fatalf("paused, then moved = %+v, %v", got, err)
	}
}

// While the service was off at the time: up to 12 hours later the next start
// runs it, once; later it is recorded as missed, and Run now still works.
func TestOnceRoutineMissedWhileOff(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	for _, tc := range []struct {
		name string
		late time.Duration
		runs bool
	}{
		{"soon after", time.Hour, true},
		{"12 hours later", 12 * time.Hour, true},
		{"later", 12*time.Hour + time.Minute, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			c := newOnceClock(t, due.Add(-time.Hour))
			m := c.start(t)
			project := addProject(t, m, t.TempDir())
			r := mustRoutine(t, m, project, once(due))
			noErr(t, m.Shutdown(context.Background()))
			c.set(due.Add(tc.late))
			m = c.start(t)
			m.checkRoutines()
			got := routine(t, m, project, r.ID)
			if len(got.Runs) != 1 || got.Runs[0].Trigger != TriggerMissed || got.Enabled || !got.NextRun.IsZero() || got.DoneRun != got.Runs[0].ID {
				t.Fatalf("after the start = %+v", got)
			}
			if tc.runs {
				waitUntil(t, "the run's task", func() bool { return routine(t, m, project, r.ID).Runs[0].TaskID != "" })
				return
			}
			if run := got.Runs[0]; run.Outcome != RunSkipped || !run.At.Equal(due) || run.TaskID != "" || !strings.Contains(run.Reason, "12 hours") {
				t.Fatalf("missed run = %+v", run)
			}
			if run := runNow(t, m, project, r.ID); run.Trigger != TriggerManual || run.TaskID == "" {
				t.Fatalf("Run now = %+v", run)
			}
			if after := routine(t, m, project, r.ID); after.DoneRun != got.DoneRun || after.Enabled {
				t.Fatalf("after Run now = %+v", after)
			}
		})
	}
}

// A time that has passed is refused, whether the routine is new, changed or
// resumed, and the answer names the server's time.
func TestOnceRoutineRefusesAPastTime(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 23, 15, 40, 0, 0, time.Local)
	c := newOnceClock(t, now)
	m := c.start(t)
	project := addProject(t, m, t.TempDir())
	refused := func(what string, err error) {
		t.Helper()
		if statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "has passed") {
			t.Fatalf("%s: %v", what, err)
		}
	}
	for _, at := range []time.Time{now.Add(-time.Minute), now} {
		_, err := m.CreateRoutine(project, once(at))
		refused("create", err)
		if !strings.Contains(err.Error(), "2026-12-23 15:40") {
			t.Fatalf("the server's time is not named: %v", err)
		}
	}
	off := once(now.Add(-time.Hour))
	off.Enabled = ptr(false)
	_, err := m.CreateRoutine(project, off)
	refused("create paused", err)

	r := mustRoutine(t, m, project, once(now.Add(time.Hour)))
	_, err = m.UpdateRoutine(r.ID, RoutineInput{Schedule: onceAt(now.Add(-time.Hour))})
	refused("change", err)
	_, err = m.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(false)})
	noErr(t, err)
	c.set(now.Add(2 * time.Hour))
	_, err = m.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(true)})
	refused("resume", err)
	if got := routine(t, m, project, r.ID); got.Enabled || got.DoneRun != "" || got.Schedule != *onceAt(now.Add(time.Hour)) {
		t.Fatalf("after the refusals = %+v", got)
	}
	// Another kind takes no date, and once takes one that exists.
	for _, s := range []store.RoutineSchedule{
		{Kind: store.ScheduleOnce, Time: "09:00"},
		{Kind: store.ScheduleOnce, Date: "2027-02-30", Time: "09:00"},
		{Kind: store.ScheduleOnce, Date: "2027-02-20"},
		{Kind: store.ScheduleOnce, Date: "2027-02-20", Time: "09:00", Weekday: 1},
		{Kind: store.ScheduleDaily, Date: "2027-02-20", Time: "09:00"},
		{Kind: store.ScheduleHours, Hours: 1, Date: "2027-02-20"},
		{Kind: store.ScheduleRequestOpened, Date: "2027-02-20"},
	} {
		in := hourly("x")
		in.Schedule = &s
		if _, err := m.CreateRoutine(project, in); statusOf(err) != http.StatusBadRequest || strings.Contains(err.Error(), "has passed") {
			t.Errorf("schedule %+v: err = %v, want 400", s, err)
		}
	}
}

// A time the clock shows twice, or never, on the day it changes is the next
// real moment, west and east of UTC. A daily routine takes the first one, so
// it runs once that day.
func TestOnceOnTheDayTheClockChanges(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ zone, day, clock, now, want string }{
		// Back: 01:00 to 02:00 comes twice, and 02:00 to 03:00.
		{"America/New_York", "2026-11-01", "01:30", "2026-10-31T12:00:00Z", "2026-11-01T05:30:00Z"},
		{"America/New_York", "2026-11-01", "01:30", "2026-11-01T05:45:00Z", "2026-11-01T06:30:00Z"},
		{"America/New_York", "2026-11-01", "01:30", "2026-11-01T06:30:00Z", ""},
		{"Europe/Berlin", "2026-10-25", "02:30", "2026-10-24T12:00:00Z", "2026-10-25T00:30:00Z"},
		{"Europe/Berlin", "2026-10-25", "02:30", "2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"},
		{"Europe/Berlin", "2026-10-25", "02:30", "2026-10-25T01:30:00Z", ""},
		// Forward: 02:00 to 03:00 never comes. It is then 03:00.
		{"America/New_York", "2027-03-14", "02:30", "2027-03-13T12:00:00Z", "2027-03-14T07:00:00Z"},
		{"America/New_York", "2027-03-14", "02:00", "2027-03-13T12:00:00Z", "2027-03-14T07:00:00Z"},
		{"Europe/Berlin", "2027-03-28", "02:30", "2027-03-27T12:00:00Z", "2027-03-28T01:00:00Z"},
		// The hours beside it are as on every day.
		{"America/New_York", "2026-11-01", "00:59", "2026-10-31T12:00:00Z", "2026-11-01T04:59:00Z"},
		{"America/New_York", "2026-11-01", "02:00", "2026-10-31T12:00:00Z", "2026-11-01T07:00:00Z"},
		{"America/New_York", "2027-03-14", "01:59", "2027-03-13T12:00:00Z", "2027-03-14T06:59:00Z"},
		{"America/New_York", "2027-03-14", "03:00", "2027-03-13T12:00:00Z", "2027-03-14T07:00:00Z"},
		{"Europe/Berlin", "2027-03-28", "03:30", "2027-03-27T12:00:00Z", "2027-03-28T01:30:00Z"},
		{"Asia/Singapore", "2027-03-28", "02:30", "2027-03-27T12:00:00Z", "2027-03-27T18:30:00Z"},
	} {
		loc, err := time.LoadLocation(tc.zone)
		noErr(t, err)
		now, err := time.Parse(time.RFC3339, tc.now)
		noErr(t, err)
		want := time.Time{}
		if tc.want != "" {
			want, err = time.Parse(time.RFC3339, tc.want)
			noErr(t, err)
		}
		if got := nextRun(store.RoutineSchedule{Kind: store.ScheduleOnce, Date: tc.day, Time: tc.clock}, time.Time{}, now.In(loc)); !got.Equal(want) {
			t.Errorf("%s %s %s after %s = %v, want %v", tc.zone, tc.day, tc.clock, tc.now, got.UTC(), want)
		}
	}
	for zone, clock := range map[string]string{"America/New_York": "01:30", "Europe/Berlin": "02:30"} {
		loc, err := time.LoadLocation(zone)
		noErr(t, err)
		at, days := time.Date(2026, 10, 20, 12, 0, 0, 0, loc), map[string]int{}
		for at.Before(time.Date(2027, 4, 1, 0, 0, 0, 0, loc)) {
			at = nextRun(store.RoutineSchedule{Kind: store.ScheduleDaily, Time: clock}, time.Time{}, at)
			days[at.Format(time.DateOnly)]++
		}
		if len(days) != 163 {
			t.Errorf("%s: daily ran on %d days, want 163", zone, len(days))
		}
		for day, n := range days {
			if n != 1 {
				t.Errorf("%s: daily ran %d times on %s", zone, n, day)
			}
		}
	}
}

// An enabled one-time routine that has no next run in the file, as after a
// hand edit, takes its time from the schedule: it waits for it, runs up to 12
// hours after it, and is missed later. One that is done stays off.
func TestOnceRoutineWithoutANextRun(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	for name, tc := range map[string]struct {
		at   time.Duration
		done bool
		want string
	}{
		"before": {-time.Hour, false, "waits"},
		"soon":   {time.Hour, false, "runs"},
		"late":   {13 * time.Hour, false, "missed"},
		"done":   {-time.Hour, true, "off"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newOnceClock(t, due.Add(-2*time.Hour))
			m := c.start(t)
			project := addProject(t, m, t.TempDir())
			r := mustRoutine(t, m, project, once(due))
			noErr(t, m.Shutdown(context.Background()))
			noErr(t, c.st.Update(func(cfg *store.Config) error {
				held := cfg.WebRoutines[r.ID]
				held.NextRun = time.Time{}
				if tc.done {
					held.DoneRun = "before"
				}
				cfg.WebRoutines[r.ID] = held
				return nil
			}))
			c.set(due.Add(tc.at))
			m = c.start(t)
			m.checkRoutines()
			got := routine(t, m, project, r.ID)
			state := "off"
			switch {
			case got.Enabled && got.NextRun.Equal(due) && len(got.Runs) == 0:
				state = "waits"
			case got.Enabled:
				state = "waits without a time"
			case len(got.Runs) == 1 && got.Runs[0].Outcome == RunSkipped:
				state = "missed"
			case len(got.Runs) == 1:
				state = "runs"
			}
			if state != tc.want {
				t.Fatalf("%s, want %s: %+v", state, tc.want, got)
			}
		})
	}
}

// An agent plans one run with the routine op's schedule; changing the time of
// one that ran sets it again.
func TestAgentPlansAOneTimeRoutine(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-time.Hour))
	m := c.start(t)
	caller, conv := createTask(t, m, c.prov, "yolo")
	do := func(args string) map[string]any {
		t.Helper()
		res, card := routineCall(t, m, conv, args, "")
		if card != "" {
			t.Fatalf("%s showed a card: %s", args, card)
		}
		return routineRow(t, res)
	}
	made := do(`{"do":"create","name":"Tonight","prompt":"Run the long tests","schedule":{"kind":"once","date":"2026-12-24","time":"02:00"}}`)
	id := made["id"].(string)
	if r := routine(t, m, caller.ProjectID, id); !r.NextRun.Equal(due) || made["next_run"] == nil {
		t.Fatalf("made = %+v, row %+v", r, made)
	}
	c.set(due)
	m.checkRoutines()
	if r := routine(t, m, caller.ProjectID, id); r.DoneRun == "" {
		t.Fatalf("at its time = %+v", r)
	}
	if row := do(fmt.Sprintf(`{"do":"change","id":%q,"schedule":{"kind":"once","date":"2026-12-25","time":"02:00"}}`, id)); row["enabled"] != true {
		t.Fatalf("set again = %+v", row)
	}
	// The owner's card says when, and no daily limit: it runs one time.
	_, safe := createTask(t, m, c.prov, "safe")
	res, card := routineCall(t, m, safe, `{"do":"create","name":"Tonight","prompt":"Run the long tests","schedule":{"kind":"once","date":"2026-12-26","time":"02:00"}}`, confirmCancel)
	if want := "It runs once, on 2026-12-26 at 02:00, in Safe mode, on Model one. Its first message:"; !res.Failed || !strings.Contains(card, want) {
		t.Fatalf("card %q, want %q", card, want)
	}
	// A change of one that is done says that it stays done.
	done := mustRoutine(t, m, caller.ProjectID, once(due.Add(time.Hour)))
	safeRoutine := RoutineInput{Mode: ptr("safe")}
	_, err := m.UpdateRoutine(done.ID, safeRoutine)
	noErr(t, err)
	c.set(due.Add(time.Hour))
	m.checkRoutines()
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeSafe })
	_, card = routineCall(t, m, conv, fmt.Sprintf(`{"do":"change","id":%q,"prompt":"Run them twice"}`, done.ID), "Change routine")
	if want := `Change the routine "Tonight"? It is done and stays so without a new date and time. Its first message: Run them twice`; card != want {
		t.Fatalf("card %q, want %q", card, want)
	}
	if !slices.Contains(uamOps, "routine") || strings.Contains(uamHelp, "once") {
		t.Fatal("the tool's definition grew")
	}
}

// The state file has the date and the run that used the routine up, and a
// routine of another kind has neither.
func TestOnceRoutineIsStored(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-time.Hour))
	m := c.start(t)
	project := addProject(t, m, t.TempDir())
	r, plain := mustRoutine(t, m, project, once(due)), mustRoutine(t, m, project, hourly("Plain"))
	c.set(due)
	m.checkRoutines()
	cfg, err := c.st.Load()
	noErr(t, err)
	if got := cfg.WebRoutines[r.ID]; got.Schedule.Date != "2026-12-24" || got.DoneRun == "" || got.Enabled {
		t.Fatalf("stored = %+v", got)
	}
	raw, err := json.Marshal(cfg.WebRoutines[plain.ID])
	noErr(t, err)
	if strings.Contains(string(raw), "date") || strings.Contains(string(raw), "done_run") {
		t.Fatalf("another kind's record changed: %s", raw)
	}
}
