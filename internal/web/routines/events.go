package routines

import (
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Event routines (Settings › routine_events) fire on their Project
// repository's events instead of the clock: Run reads the events of each one
// every EventPoll (Core.RepoEvents), remembers in the routine what it saw, and
// fires one run per new event. See docs/guide/agents-and-automation.md
// "Routines".

// EventPoll is how often the events of a routine are read.
const EventPoll = 5 * time.Minute

// Event is an event of a repository.
type Event struct {
	// Key is what the routine remembers it by, and Event what its run is told.
	Key   string
	Event store.RoutineEvent
	// Allowed, when set, reports whether someone who may start the run
	// caused the event; an error means "not known yet". It asks the host, so
	// it is called without Feature.mu.
	Allowed func() (bool, error)
}

// poll reads r's events in its Project's folder, then, under mu, takes them as
// seen on a first poll, or fires r on the oldest one not seen yet unless r is
// still running: the others wait for the next polls. A firing the limits skip
// still counts the event as seen.
func (f *Feature) poll(r store.WebRoutine) {
	dir, err := f.core.ProjectDir(r.ProjectID)
	if err != nil || !f.core.RoutineEventsOn() {
		return
	}
	events, err := f.core.RepoEvents(dir, r.Schedule)
	if err != nil {
		log.Debug("routine events not read", "routine", r.ID, "error", err)
		return
	}
	refused, checked, ok := f.refuse(r.ID, events)
	if !ok {
		return
	}
	// Reading changes nothing; what follows waits for a backup or restore.
	done, err := f.core.AwaitChange()
	if err != nil {
		return
	}
	defer done()
	f.mu.Lock()
	defer f.mu.Unlock()
	held := f.list[r.ID]
	if held == nil || !held.Enabled || held.Schedule != r.Schedule || !f.core.RoutineEventsOn() {
		return
	}
	var s start
	fired, restore := false, f.keep()
	if held.Events != nil {
		held.Events.Seen = append(held.Events.Seen, refused...)
	}
	if held.Events == nil {
		held.Events = &store.WebRoutineEvents{Seen: []string{}}
		for _, e := range events {
			held.Events.Seen = append(held.Events.Seen, e.Key)
		}
	} else if i := slices.IndexFunc(events, func(e Event) bool { return !slices.Contains(held.Events.Seen, e.Key) }); i >= 0 && events[i].Key == checked && !f.busy(held) {
		s, fired = f.fire(held, byEvent, f.core.Now())
		held.Runs[len(held.Runs)-1].Event, s.run.Event = events[i].Event, events[i].Event
		s.routine.Runs = slices.Clone(held.Runs)
		held.Events.Seen = append(held.Events.Seen, events[i].Key)
	} else if len(refused) == 0 {
		return
	}
	held.Events.Seen = trimSeen(held.Events.Seen, events)
	if f.save(r.ID) != nil {
		// A restart would fire it again: the next poll does.
		restore()
		fired = false
	}
	if fired {
		f.launch(s)
	}
}

// refuse checks who caused the events that would fire next on routine id,
// oldest first, up to the first one allowed: it returns the keys of those
// refused and the exact key approved. A concurrent poll may have changed Seen
// before the caller takes the lock again. ok is false when nothing should
// happen this poll: the routine is busy, or a check failed and is retried
// on the next poll, never fired on.
func (f *Feature) refuse(id string, events []Event) (refused []string, checked string, ok bool) {
	f.mu.Lock()
	held := f.list[id]
	if held == nil || held.Events == nil {
		f.mu.Unlock()
		return nil, "", true
	}
	seen := slices.Clone(held.Events.Seen)
	busy := f.busy(held)
	f.mu.Unlock()
	if busy {
		return nil, "", false
	}
	for _, e := range events {
		if slices.Contains(seen, e.Key) {
			continue
		}
		if e.Allowed == nil {
			return refused, e.Key, true
		}
		allowed, err := e.Allowed()
		if err != nil {
			log.Debug("routine event not checked", "routine", id, "event", e.Key, "error", err)
			return nil, "", false
		}
		if allowed {
			return refused, e.Key, true
		}
		log.Debug("routine event skipped: caused without access", "routine", id, "event", e.Key)
		refused = append(refused, e.Key)
	}
	return refused, "", true
}

// trimSeen drops the oldest keys past store.MaxRoutineSeen, except those
// still listed, which would otherwise fire again.
func trimSeen(seen []string, events []Event) []string {
	drop := len(seen) - store.MaxRoutineSeen
	return slices.DeleteFunc(seen, func(k string) bool {
		if drop <= 0 || slices.ContainsFunc(events, func(e Event) bool { return e.Key == k }) {
			return false
		}
		drop--
		return true
	})
}
