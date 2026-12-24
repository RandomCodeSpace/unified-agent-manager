package routines

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func onceAt(at time.Time) *store.RoutineSchedule {
	return &store.RoutineSchedule{Kind: store.ScheduleOnce, Date: at.Format(time.DateOnly), Time: at.Format("15:04")}
}

func once(at time.Time) Input {
	in := hourly("Tonight")
	in.Schedule = onceAt(at)
	return in
}

// A one-time routine runs at its time, then is off with the run that used it
// up. Neither a clock set back nor a restart runs it again; a new time does.
func TestOnceRoutineRunsOneTime(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	f, c := newFake(t)
	c.now = due.Add(-10 * time.Hour)
	r := c.create(once(due))
	if !r.Enabled || !r.NextRun.Equal(due) || r.DoneRun != "" {
		t.Fatalf("created = %+v", r)
	}
	c.now = due.Add(-time.Second)
	c.check()
	if got := c.routine(r.ID); len(got.Runs) != 0 {
		t.Fatalf("ran before its time: %+v", got.Runs)
	}

	c.now = due.Add(5 * time.Second)
	c.check()
	got := c.routine(r.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != bySchedule || got.Enabled || !got.NextRun.IsZero() || got.DoneRun != got.Runs[0].ID {
		t.Fatalf("at its time = %+v", got)
	}
	if got.Runs[0].TaskID == "" {
		t.Fatalf("the run has no Thread: %+v", got.Runs[0])
	}
	c.end(got.Runs[0].TaskID, ThreadDone)
	c.check()
	if run := c.routine(r.ID).Runs[0]; run.Outcome != finished {
		t.Fatalf("the result = %+v", run)
	}

	// The clock goes back, and the service restarts before and after the time.
	for _, at := range []time.Time{due.Add(-time.Hour), due.Add(time.Hour)} {
		c.now = at
		c.check()
		f = c.restart()
		c.check()
		if got := c.routine(r.ID); len(got.Runs) != 1 || got.Enabled || got.DoneRun != got.Runs[0].ID {
			t.Fatalf("after a restart at %v = %+v", at, got)
		}
	}

	// Its other fields change without a new time, also with the old one sent along.
	done := got.DoneRun
	got, err := f.Update(r.ID, Input{Name: new("Later"), Schedule: onceAt(due)}, nil)
	if err != nil || got.Name != "Later" || got.Enabled || got.DoneRun != done {
		t.Fatalf("renamed = %+v, %v", got, err)
	}
	// The clock is before the time again: that is no new time.
	c.now = due.Add(-time.Hour)
	for _, in := range []Input{{Enabled: new(true)}, {Enabled: new(true), Schedule: onceAt(due)}} {
		if _, err := f.Update(r.ID, in, nil); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "Set a new date and time") {
			t.Fatalf("resumed without a new time: %v", err)
		}
	}
	c.now = due.Add(time.Hour)
	again := due.Add(26 * time.Hour)
	got, err = f.Update(r.ID, Input{Schedule: onceAt(again)}, nil)
	if err != nil || !got.Enabled || !got.NextRun.Equal(again) || got.DoneRun != "" || len(got.Runs) != 1 {
		t.Fatalf("with a new time = %+v, %v", got, err)
	}
	c.now = again
	c.check()
	if got := c.routine(r.ID); len(got.Runs) != 2 || got.Enabled || got.DoneRun != got.Runs[0].ID {
		t.Fatalf("at the new time = %+v", got)
	}
	// A new time leaves a routine the owner paused paused.
	other := c.create(once(again.Add(time.Hour)))
	_, err = f.Update(other.ID, Input{Enabled: new(false)}, nil)
	noErr(t, err)
	if got, err := f.Update(other.ID, Input{Schedule: onceAt(again.Add(2 * time.Hour))}, nil); err != nil || got.Enabled {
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
			_, c := newFake(t)
			c.now = due.Add(-time.Hour)
			r := c.create(once(due))
			c.now = due.Add(tc.late)
			c.restart()
			c.check()
			got := c.routine(r.ID)
			if len(got.Runs) != 1 || got.Runs[0].Trigger != byMissed || got.Enabled || !got.NextRun.IsZero() || got.DoneRun != got.Runs[0].ID {
				t.Fatalf("after the start = %+v", got)
			}
			if tc.runs {
				if got.Runs[0].TaskID == "" {
					t.Fatalf("the run has no Thread: %+v", got.Runs[0])
				}
				return
			}
			if run := got.Runs[0]; run.Outcome != skipped || !run.At.Equal(due) || run.TaskID != "" || !strings.Contains(run.Reason, "12 hours") {
				t.Fatalf("missed run = %+v", run)
			}
			if run := c.fire(r.ID); run.Trigger != byOwner || run.TaskID == "" {
				t.Fatalf("Run now = %+v", run)
			}
			if after := c.routine(r.ID); after.DoneRun != got.DoneRun || after.Enabled {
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
	f, c := newFake(t)
	c.now = now
	refused := func(what string, err error) {
		t.Helper()
		if statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "has passed") {
			t.Fatalf("%s: %v", what, err)
		}
	}
	for _, at := range []time.Time{now.Add(-time.Minute), now} {
		_, err := f.Create("p", once(at), nil)
		refused("create", err)
		if !strings.Contains(err.Error(), "2026-12-23 15:40") {
			t.Fatalf("the server's time is not named: %v", err)
		}
	}
	off := once(now.Add(-time.Hour))
	off.Enabled = new(false)
	_, err := f.Create("p", off, nil)
	refused("create paused", err)

	r := c.create(once(now.Add(time.Hour)))
	_, err = f.Update(r.ID, Input{Schedule: onceAt(now.Add(-time.Hour))}, nil)
	refused("change", err)
	_, err = f.Update(r.ID, Input{Enabled: new(false)}, nil)
	noErr(t, err)
	c.now = now.Add(2 * time.Hour)
	_, err = f.Update(r.ID, Input{Enabled: new(true)}, nil)
	refused("resume", err)
	if got := c.routine(r.ID); got.Enabled || got.DoneRun != "" || got.Schedule != *onceAt(now.Add(time.Hour)) {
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
		if _, err := f.Create("p", in, nil); statusOf(err) != http.StatusBadRequest || strings.Contains(err.Error(), "has passed") {
			t.Errorf("schedule %+v: err = %v, want 400", s, err)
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
			_, c := newFake(t)
			c.now = due.Add(-2 * time.Hour)
			r := c.create(once(due))
			held := c.saved[r.ID]
			held.NextRun = time.Time{}
			if tc.done {
				held.DoneRun = "before"
			}
			c.saved[r.ID] = held
			c.now = due.Add(tc.at)
			c.restart()
			c.check()
			got := c.routine(r.ID)
			state := "off"
			switch {
			case got.Enabled && got.NextRun.Equal(due) && len(got.Runs) == 0:
				state = "waits"
			case got.Enabled:
				state = "waits without a time"
			case len(got.Runs) == 1 && got.Runs[0].Outcome == skipped:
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

// The state file has the date and the run that used the routine up, and a
// routine of another kind has neither.
func TestOnceRoutineIsStored(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	_, c := newFake(t)
	c.now = due.Add(-time.Hour)
	r, plain := c.create(once(due)), c.create(hourly("Plain"))
	c.now = due
	c.check()
	if got := c.saved[r.ID]; got.Schedule.Date != "2026-12-24" || got.DoneRun == "" || got.Enabled {
		t.Fatalf("stored = %+v", got)
	}
	raw, err := json.Marshal(c.saved[plain.ID])
	noErr(t, err)
	if strings.Contains(string(raw), "date") || strings.Contains(string(raw), "done_run") {
		t.Fatalf("another kind's record changed: %s", raw)
	}
}
