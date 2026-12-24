package routines

import (
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestNextRun(t *testing.T) {
	t.Parallel()
	loc := time.FixedZone("test", 2*3600)
	// Friday 2026-10-02 10:30 local.
	now := time.Date(2026, 10, 2, 10, 30, 0, 0, loc)
	at := func(d, h, mi int) time.Time { return time.Date(2026, 10, d, h, mi, 0, 0, loc) }
	for _, tc := range []struct {
		name  string
		s     store.RoutineSchedule
		prev  time.Time
		want  time.Time
		after time.Time
	}{
		{"daily later today", store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "11:00"}, time.Time{}, at(2, 11, 0), now},
		{"daily passed today", store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}, time.Time{}, at(3, 9, 0), now},
		{"weekdays skips the weekend", store.RoutineSchedule{Kind: store.ScheduleWeekdays, Time: "09:00"}, time.Time{}, at(5, 9, 0), now},
		{"weekly on Wednesday", store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "08:15", Weekday: 3}, time.Time{}, at(7, 8, 15), now},
		{"weekly today later", store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "12:00", Weekday: 5}, time.Time{}, at(2, 12, 0), now},
		{"hours from now", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, time.Time{}, at(2, 16, 30), now},
		{"hours from the due firing", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, at(2, 10, 0), at(2, 16, 0), now},
		// Down for days: the next firing is the first step after now, not a backlog.
		{"hours after a long gap", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, at(1, 4, 0).Add(-48 * time.Hour), at(2, 16, 0), now},
	} {
		if got := nextRun(tc.s, tc.prev, tc.after); !got.Equal(tc.want) {
			t.Errorf("%s: next = %v, want %v", tc.name, got, tc.want)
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

// Event schedules take only their own field.
func TestRoutineEventScheduleValidation(t *testing.T) {
	t.Parallel()
	for _, s := range []store.RoutineSchedule{
		{Kind: store.ScheduleIssueLabel},
		{Kind: store.ScheduleIssueLabel, Label: " bug"},
		{Kind: store.ScheduleIssueLabel, Label: "bug", Time: "09:00"},
		{Kind: store.ScheduleRequestOpened, Label: "bug"},
		{Kind: store.SchedulePipelineFailed, Hours: 2},
		{Kind: store.ScheduleDaily, Time: "09:00", Label: "bug"},
	} {
		if s.Validate() == nil {
			t.Errorf("%+v is valid", s)
		}
	}
	for _, s := range []store.RoutineSchedule{{Kind: store.ScheduleIssueLabel, Label: "good first issue"}, {Kind: store.ScheduleRequestOpened}, {Kind: store.SchedulePipelineFailed}} {
		if err := s.Validate(); err != nil {
			t.Errorf("%+v: %v", s, err)
		}
	}
}
