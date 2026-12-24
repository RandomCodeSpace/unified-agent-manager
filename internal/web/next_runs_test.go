package web

import (
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

func nextRunNames(runs []routines.NextRun) []string {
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
	every := func(name string, hours int) routines.Input {
		in := hourly(name)
		in.Schedule = &store.RoutineSchedule{Kind: store.ScheduleHours, Hours: hours}
		return in
	}
	mustRoutine(t, m, project, every("last", 8))
	first := mustRoutine(t, m, project, every("first", 1))
	sub, snapshot, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	var runs []routines.NextRun
	decodeField(t, parseFrame(t, snapshot), "next_runs", &runs)
	if got := nextRunNames(runs); !slices.Equal(got, []string{"first", "last"}) {
		t.Fatalf("snapshot = %v, want the soonest first", got)
	}
	if runs[0].RoutineID != first.ID || runs[0].ProjectID != project || !runs[0].At.Equal(first.NextRun) {
		t.Fatalf("run = %+v, want %+v", runs[0], first)
	}
	next := func(want ...string) {
		t.Helper()
		var told []routines.NextRun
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
	if _, err := m.features.routines.Update(first.ID, routines.Input{Enabled: ptr(false)}, nil); err != nil {
		t.Fatal(err)
	}
	next("second", "elsewhere", "last", "fourth")
	noErr(t, m.RemoveProject(project))
	next("elsewhere")
}
