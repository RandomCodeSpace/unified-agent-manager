package routines

import (
	"cmp"
	"slices"
	"strings"
	"time"
)

// maxNextRuns is how many coming runs of each Project the pages are told of:
// Home shows that many, also while it lists one Project.
const maxNextRuns = 3

// NextRun is a routine's coming run at a time, for Home.
type NextRun struct {
	RoutineID string    `json:"routine_id"`
	ProjectID string    `json:"project_id"`
	Name      string    `json:"name"`
	At        time.Time `json:"at"`
}

// tellNextRuns gives the pages the coming runs, soonest first. A routine on a
// repository event has no time to tell. The caller holds mu.
func (f *Feature) tellNextRuns() {
	runs := []NextRun{}
	for _, r := range f.list {
		if r.Enabled && !r.NextRun.IsZero() && !r.Schedule.Event() {
			runs = append(runs, NextRun{RoutineID: r.ID, ProjectID: r.ProjectID, Name: r.Name, At: r.NextRun})
		}
	}
	slices.SortFunc(runs, func(a, b NextRun) int {
		return cmp.Or(a.At.Compare(b.At), strings.Compare(a.RoutineID, b.RoutineID))
	})
	shown := map[string]int{}
	f.core.TellNextRuns(slices.DeleteFunc(runs, func(r NextRun) bool {
		shown[r.ProjectID]++
		return shown[r.ProjectID] > maxNextRuns
	}))
}
