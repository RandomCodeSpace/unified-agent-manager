package web

import (
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// nextRunsEvent tells the pages a change of the routines' coming runs. The
// snapshot has them too, so no page asks for them.
type nextRunsEvent struct {
	Seq      uint64             `json:"seq"`
	NextRuns []routines.NextRun `json:"next_runs"`
}

// TellNextRuns keeps the coming runs, soonest first, and tells the pages when
// they changed.
func (c core) TellNextRuns(runs []routines.NextRun) {
	m := c.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || slices.EqualFunc(runs, m.nextRuns, func(a, b routines.NextRun) bool {
		return a.RoutineID == b.RoutineID && a.Name == b.Name && a.At.Equal(b.At)
	}) {
		return
	}
	m.nextRuns = runs
	m.broadcastLocked("next_runs", "", func(seq uint64) any { return nextRunsEvent{Seq: seq, NextRuns: runs} })
}
