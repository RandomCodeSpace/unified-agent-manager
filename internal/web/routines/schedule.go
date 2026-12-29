package routines

import (
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// nextRun is a schedule's first firing after now. Every N hours steps from
// prev, the firing just due, or from now when there is none; the other kinds
// take the next clock time on a day they allow, in now's location
// (clockMoments). It is zero for a one-time schedule whose time has passed.
func nextRun(s store.RoutineSchedule, prev, now time.Time) time.Time {
	if s.Event() {
		// An event routine polls at once, then every EventPoll.
		if prev.IsZero() {
			return now
		}
		return now.Add(EventPoll)
	}
	if s.Kind == store.ScheduleHours {
		step := time.Duration(s.Hours) * time.Hour
		if prev.IsZero() {
			return now.Truncate(time.Minute).Add(step)
		}
		next := prev.Add(step)
		if !next.After(now) {
			next = next.Add(step * (now.Sub(next)/step + 1))
		}
		return next
	}
	if s.Kind == store.ScheduleOnce {
		for _, t := range onceMoments(s, now.Location()) {
			if t.After(now) {
				return t
			}
		}
		return time.Time{}
	}
	hour, minute, _ := s.Clock()
	for d := 0; d <= 7; d++ {
		// The first one: a time that comes twice runs once.
		t := clockMoments(now.Year(), now.Month(), now.Day()+d, hour, minute, now.Location())[0]
		if !t.After(now) {
			continue
		}
		switch wd := t.Weekday(); {
		case s.Kind == store.ScheduleWeekdays && (wd == time.Saturday || wd == time.Sunday):
			continue
		case s.Kind == store.ScheduleWeekly && int(wd) != s.Weekday:
			continue
		}
		return t
	}
	return now.Add(7 * 24 * time.Hour)
}

// soonerRun is when r is to run in place of its saved time, when that is later
// than its schedule can give from now: the clock was ahead as it was saved, such
// as at a start before the network set it. Else it is zero.
//
// It is the second time after now, and an earlier saved one stays: a clock that
// went back a little just after a run shows the time of that run again. A clock
// that is behind now moves nothing: the new time would be due at once when the
// clock is right again. So does a run in the history that can be the one of the
// new time: the saved time then comes soon after it.
func soonerRun(r *store.WebRoutine, now time.Time) time.Time {
	if !r.Enabled || r.NextRun.IsZero() || r.Schedule.Kind == store.ScheduleOnce || now.Before(r.CreatedAt) {
		return time.Time{}
	}
	after := func(t time.Time) time.Time { return nextRun(r.Schedule, t, t) }
	next := after(nextRun(r.Schedule, time.Time{}, now))
	if !r.NextRun.After(next) {
		return time.Time{}
	}
	ran := func(run store.WebRoutineRun) bool { return !run.At.Before(next) && run.At.Before(after(next)) }
	if slices.ContainsFunc(r.Runs, ran) {
		return time.Time{}
	}
	return next
}

// onceMoments are the clockMoments of a one-time schedule.
func onceMoments(s store.RoutineSchedule, loc *time.Location) []time.Time {
	day, _ := time.Parse(time.DateOnly, s.Date)
	hour, minute, _ := s.Clock()
	return clockMoments(day.Year(), day.Month(), day.Day(), hour, minute, loc)
}

// clockMoments are the moments at which the clock in loc shows a time: two
// when it goes back over it that day. When it goes forward over it, the time
// never comes, and the moment is that of the change.
func clockMoments(year int, month time.Month, day, hour, minute int, loc *time.Location) []time.Time {
	t := time.Date(year, month, day, hour, minute, 0, 0, loc)
	from, to := t.ZoneBounds()
	_, offset := t.Zone()
	want := time.Date(year, month, day, hour, minute, 0, 0, time.UTC)
	switch shown := t.Add(time.Duration(offset) * time.Second); {
	case shown.After(want):
		return []time.Time{from}
	case shown.Before(want):
		return []time.Time{to}
	}
	// The same time under the offset before, and after, this one.
	under := func(at time.Time) time.Time {
		_, other := at.Zone()
		return t.Add(time.Duration(offset-other) * time.Second)
	}
	if !from.IsZero() {
		if first := under(from.Add(-1)); first.Before(from) {
			return []time.Time{first, t}
		}
	}
	if !to.IsZero() {
		if second := under(to); !second.Before(to) {
			return []time.Time{t, second}
		}
	}
	return []time.Time{t}
}
