package web

import (
	"cmp"
	"slices"
	"strings"
	"time"
)

// maxNextRuns is how many coming runs of each Project the pages are told of:
// Home shows that many, also while it lists one Project.
const maxNextRuns = 3

// NextRun is a routine's coming run at a time, for Home: the snapshot carries
// them and a next_runs event tells a change, so no page asks for them.
type NextRun struct {
	RoutineID string    `json:"routine_id"`
	ProjectID string    `json:"project_id"`
	Name      string    `json:"name"`
	At        time.Time `json:"at"`
}

type nextRunsEvent struct {
	Seq      uint64    `json:"seq"`
	NextRuns []NextRun `json:"next_runs"`
}

// tellNextRuns keeps the coming runs, soonest first, and tells the pages when
// they changed. A routine on a repository event has no time to tell. The
// caller holds routines.mu.
func (m *Manager) tellNextRuns() {
	runs := []NextRun{}
	for _, r := range m.routines.list {
		if r.Enabled && !r.NextRun.IsZero() && !r.Schedule.Event() {
			runs = append(runs, NextRun{RoutineID: r.ID, ProjectID: r.ProjectID, Name: r.Name, At: r.NextRun})
		}
	}
	slices.SortFunc(runs, func(a, b NextRun) int {
		return cmp.Or(a.At.Compare(b.At), strings.Compare(a.RoutineID, b.RoutineID))
	})
	shown := map[string]int{}
	runs = slices.DeleteFunc(runs, func(r NextRun) bool {
		shown[r.ProjectID]++
		return shown[r.ProjectID] > maxNextRuns
	})
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || slices.EqualFunc(runs, m.nextRuns, func(a, b NextRun) bool {
		return a.RoutineID == b.RoutineID && a.Name == b.Name && a.At.Equal(b.At)
	}) {
		return
	}
	m.nextRuns = runs
	m.broadcastLocked("next_runs", "", func(seq uint64) any { return nextRunsEvent{Seq: seq, NextRuns: runs} })
}
