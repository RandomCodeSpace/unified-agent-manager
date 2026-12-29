package routines

import (
	"fmt"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// clockSchedules are the kinds that follow the clock again and again, each with
// the longest time between two of its runs.
var clockSchedules = map[string]struct {
	s      store.RoutineSchedule
	period time.Duration
}{
	"daily":    {store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "11:00"}, 24 * time.Hour},
	"weekdays": {store.RoutineSchedule{Kind: store.ScheduleWeekdays, Time: "11:00"}, 72 * time.Hour},
	"weekly":   {store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "11:00", Weekday: 5}, 7 * 24 * time.Hour},
	"hours":    {store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 2}, 2 * time.Hour},
}

// pass lets the clock go on for d with a check each ten minutes, and ends each
// run at once.
func (c *fakeCore) pass(d time.Duration) {
	c.t.Helper()
	for end := c.now.Add(d); c.now.Before(end); {
		c.now = c.now.Add(10 * time.Minute)
		c.check()
		for id := range c.threads {
			c.end(id, ThreadDone)
		}
	}
	c.check()
}

// The clock can be ahead at the start, until the network sets it. What ran by
// it ran, but the next run is near again: the second time that the schedule
// gives from now, as the first can have run already, or the third when a run by
// the wrong clock can be the one of the second.
func TestARoutineGoesOnAfterAClockThatWasAhead(t *testing.T) {
	t.Parallel()
	for name, k := range clockSchedules {
		for _, ahead := range []time.Duration{330 * time.Minute, 20 * 24 * time.Hour, 10 * 365 * 24 * time.Hour} {
			for _, restarted := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/%s/restarted=%t", name, ahead, restarted), func(t *testing.T) {
					t.Parallel()
					_, c := newFake(t)
					in := hourly("Deps")
					in.Schedule = &k.s
					r := c.create(in)
					c.pass(k.period)
					right := c.now
					c.now = right.Add(ahead)
					c.restart()
					c.pass(10 * time.Minute)
					c.now = right.Add(10 * time.Minute)
					if restarted {
						c.restart()
					}
					before := len(c.runs)
					c.check()
					if len(c.runs) != before {
						t.Fatal("the correction of the clock started a run")
					}
					if next := c.routine(r.ID).NextRun; !next.After(c.now) || next.Sub(c.now) > 3*k.period {
						t.Fatalf("at %s the next run is at %s", c.now, next)
					}
					if c.pass(3 * k.period); len(c.runs) == before {
						t.Fatalf("no run in three times %s", k.period)
					}
				})
			}
		}
	}
}

// A clock that goes back a little after a run, as when the network sets it,
// moves nothing: the time that comes again starts no second run.
func TestAClockThatGoesBackStartsNoSecondRun(t *testing.T) {
	t.Parallel()
	for name, k := range clockSchedules {
		for _, back := range []time.Duration{time.Second, 10 * time.Minute, k.period - 20*time.Minute} {
			t.Run(fmt.Sprintf("%s/%s", name, back), func(t *testing.T) {
				t.Parallel()
				_, c := newFake(t)
				in := hourly("Deps")
				in.Schedule = &k.s
				r := c.create(in)
				c.now = r.NextRun
				c.pass(0)
				for id := range c.threads {
					c.end(id, ThreadDone)
				}
				next := c.routine(r.ID).NextRun
				if len(c.runs) != 1 {
					t.Fatalf("%d runs at the due time", len(c.runs))
				}
				c.now = c.now.Add(-back)
				c.restart()
				c.pass(next.Sub(c.now) - 10*time.Minute)
				if got := c.routine(r.ID).NextRun; len(c.runs) != 1 || !got.Equal(next) {
					t.Fatalf("%d runs before %s, the next at %s", len(c.runs), next, got)
				}
				if c.pass(20 * time.Minute); len(c.runs) != 2 {
					t.Fatalf("%d runs after the next due time", len(c.runs))
				}
			})
		}
	}
}

// A clock that is far behind, as at the start of a computer that keeps no time,
// is not the one to go by: a next run by it would be due as soon as the clock is
// right again.
func TestAClockThatIsBehindMovesNoRun(t *testing.T) {
	t.Parallel()
	for name, k := range clockSchedules {
		for _, behind := range []time.Duration{6 * 365 * 24 * time.Hour, 3*k.period + 5*time.Minute} {
			t.Run(fmt.Sprintf("%s/%s", name, behind), func(t *testing.T) {
				t.Parallel()
				_, c := newFake(t)
				in := hourly("Deps")
				in.Schedule = &k.s
				r := c.create(in)
				c.pass(6 * k.period)
				right, next, runs := c.now, c.routine(r.ID).NextRun, len(c.runs)
				c.now = right.Add(-behind)
				c.restart()
				c.check()
				if got := c.routine(r.ID).NextRun; !got.Equal(next) {
					t.Fatalf("with the clock behind the next run went from %s to %s", next, got)
				}
				c.now = right
				if c.check(); len(c.runs) != runs {
					t.Fatal("the correction of the clock started a run")
				}
			})
		}
	}
}

// A routine on an event reads the repository by the clock too: one that was
// ahead does not stop it for hours.
func TestEventsAreReadAgainAfterAClockThatWasAhead(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	c.events = true
	in := hourly("Failed pipelines")
	in.Schedule = &store.RoutineSchedule{Kind: store.SchedulePipelineFailed}
	c.create(in)
	right := c.now
	c.now = right.Add(330 * time.Minute)
	c.check()
	c.now = right
	reads := c.reads
	if c.pass(20 * time.Minute); c.reads == reads {
		t.Fatal("no event was read in 20 minutes")
	}
}
