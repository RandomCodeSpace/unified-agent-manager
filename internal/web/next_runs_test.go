package web

import (
	"slices"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func nextRunNames(runs []NextRun) []string {
	names := []string{}
	for _, r := range runs {
		names = append(names, r.Name)
	}
	return names
}

func TestNextRunsAreInTheSnapshotAndToldWhenTheyChange(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	other := addProject(t, m, t.TempDir())
	every := func(name string, hours int) RoutineInput {
		in := hourly(name)
		in.Schedule = &store.RoutineSchedule{Kind: store.ScheduleHours, Hours: hours}
		return in
	}
	mustRoutine(t, m, project, every("last", 8))
	first := mustRoutine(t, m, project, every("first", 1))
	sub, snapshot, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	var runs []NextRun
	decodeField(t, parseFrame(t, snapshot), "next_runs", &runs)
	if got := nextRunNames(runs); !slices.Equal(got, []string{"first", "last"}) {
		t.Fatalf("snapshot = %v, want the soonest first", got)
	}
	if runs[0].RoutineID != first.ID || runs[0].ProjectID != project || !runs[0].At.Equal(first.NextRun) {
		t.Fatalf("run = %+v, want %+v", runs[0], first)
	}
	next := func(want ...string) {
		t.Helper()
		var told []NextRun
		decodeField(t, frameOf(t, sub, "next_runs"), "next_runs", &told)
		if got := nextRunNames(told); !slices.Equal(got, want) {
			t.Fatalf("told = %v, want %v", got, want)
		}
	}
	mustRoutine(t, m, project, every("second", 2))
	next("first", "second", "last")
	// Three of each Project: one more of this one is not told, one of another is.
	mustRoutine(t, m, project, every("fourth", 9))
	mustRoutine(t, m, other, every("elsewhere", 4))
	next("first", "second", "elsewhere", "last")
	if _, err := m.UpdateRoutine(first.ID, RoutineInput{Enabled: ptr(false)}); err != nil {
		t.Fatal(err)
	}
	next("second", "elsewhere", "last", "fourth")
	noErr(t, m.RemoveProject(project))
	next("elsewhere")
}

func TestNextRunsLeaveOutEventRoutines(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("on a time"))
	m.routines.mu.Lock()
	m.routines.list["event"] = &store.WebRoutine{ID: "event", ProjectID: project, Name: "on an event", Enabled: true, NextRun: time.Now(), Schedule: store.RoutineSchedule{Kind: store.ScheduleIssueLabel}}
	m.tellNextRuns()
	m.routines.mu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.nextRuns) != 1 || m.nextRuns[0].RoutineID != r.ID {
		t.Fatalf("next runs = %+v", m.nextRuns)
	}
}
