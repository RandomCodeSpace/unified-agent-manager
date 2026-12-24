package routines

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestRoutineScheduleValidation(t *testing.T) {
	t.Parallel()
	f, _ := newFake(t)
	for _, s := range []store.RoutineSchedule{
		{Kind: "cron", Time: "09:00"},
		{Kind: store.ScheduleDaily, Time: "9am"},
		{Kind: store.ScheduleDaily, Time: "25:00"},
		{Kind: store.ScheduleHours, Hours: 0},
		{Kind: store.ScheduleHours, Hours: 25},
		{Kind: store.ScheduleWeekly, Time: "09:00", Weekday: 7},
		{Kind: store.ScheduleDaily, Time: "09:00", Weekday: 2},
	} {
		in := hourly("x")
		in.Schedule = &s
		if _, err := f.Create("p", in, nil); statusOf(err) != http.StatusBadRequest {
			t.Errorf("schedule %+v: err = %v, want 400", s, err)
		}
	}
	if _, err := f.Create("nope", hourly("x"), nil); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown project: err = %v", err)
	}
}

// Each field is checked, and the answer says what is wrong with it. An edit
// that is refused changes nothing.
func TestAWrongFieldIsRefused(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Kept"))
	for want, in := range map[string]Input{
		"name is required":                        {Name: new(" \n")},
		"name is longer than 100 characters":      {Name: new(strings.Repeat("n", 101))},
		"prompt is required":                      {Prompt: new(" ")},
		"turn on Event triggers for routines":     {Schedule: &store.RoutineSchedule{Kind: store.ScheduleRequestOpened}},
		"mode must be safe or yolo":               {Mode: new("assisted")},
		"runs a day must be 1 to":                 {MaxRunsPerDay: new(0)},
		"minutes a run must be 1 to":              {MaxMinutes: new(0)},
		"no such place":                           {Place: &Place{Mode: "branch"}},
		"budget credits must be 0 to 1000000 and": {Budget: &Budget{Credits: new(-1.0)}},
		"model is required":                       {Model: new("")},
		`model "other" is not offered`:            {Model: new("other")},
	} {
		if _, err := f.Update(r.ID, in, nil); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), want) {
			t.Errorf("err = %v, want %q", err, want)
		}
	}
	if got := c.routine(r.ID); got.Name != "Kept" || got.Budget != nil || got.Place != nil {
		t.Fatalf("after the refusals = %+v", got)
	}
	if _, err := f.Create("p", Input{Name: new("x")}, nil); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "name, prompt and schedule are required") {
		t.Fatalf("without a prompt: %v", err)
	}
	if _, err := f.Update("gone", Input{}, nil); statusOf(err) != http.StatusNotFound {
		t.Fatalf("an edit of a routine that is gone: %v", err)
	}
}

// A limit of the budget that an edit leaves out stays, and zero removes it.
func TestTheBudgetOfARoutine(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	in := hourly("Capped")
	in.Budget = &Budget{Credits: new(5.0), QuotaPercent: new(80.0)}
	r := c.create(in)
	for _, step := range []struct {
		change Budget
		want   store.Budget
	}{
		{Budget{Credits: new(7.0)}, store.Budget{Credits: 7, QuotaPercent: 80}},
		{Budget{Credits: new(0.0)}, store.Budget{QuotaPercent: 80}},
	} {
		if got, err := f.Update(r.ID, Input{Budget: &step.change}, nil); err != nil || got.Budget == nil || *got.Budget != step.want {
			t.Fatalf("budget = %+v, %v; want %+v", got.Budget, err, step.want)
		}
	}
	if got, err := f.Update(r.ID, Input{Budget: &Budget{QuotaPercent: new(0.0)}}, nil); err != nil || got.Budget != nil || c.saved[r.ID].Budget != nil {
		t.Fatalf("without a limit: %+v, %v", got.Budget, err)
	}
}

// Pausing clears the next run and stops firings; resuming sets the next one.
func TestRoutinePauseAndResume(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Pausable"))
	paused, err := f.Update(r.ID, Input{Enabled: new(false)}, nil)
	if err != nil || paused.Enabled || !paused.NextRun.IsZero() {
		t.Fatalf("paused = %+v, %v", paused, err)
	}
	c.now = c.now.Add(3 * time.Hour)
	if c.check(); len(c.runs) != 0 {
		t.Fatal("a paused routine fired")
	}
	resumed, err := f.Update(r.ID, Input{Enabled: new(true), Mode: new("yolo")}, nil)
	if err != nil || !resumed.Enabled || !resumed.NextRun.After(c.now) || resumed.Mode != "yolo" {
		t.Fatalf("resumed = %+v, %v", resumed, err)
	}
	noErr(t, f.Delete(r.ID, nil))
	if list := f.List("p"); len(list) != 0 || len(c.saved) != 0 {
		t.Fatalf("routines after delete = %+v, saved %+v", list, c.saved)
	}
	if err := f.Delete(r.ID, nil); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a second delete: %v", err)
	}
}

// A weekly routine on Sunday keeps its day in what the page reads: weekday 0
// is a day, not an empty value.
func TestWeeklyRoutineOnSundayListsItsDay(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	in := hourly("Sunday review")
	in.Schedule = &store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "09:00", Weekday: 0}
	r := c.create(in)
	body, err := json.Marshal(c.routine(r.ID))
	noErr(t, err)
	if !strings.Contains(string(body), `"schedule":{"kind":"weekly","time":"09:00","weekday":0}`) {
		t.Fatalf("listed routine = %s", body)
	}
}

func TestNextRunsLeaveOutEventRoutines(t *testing.T) {
	t.Parallel()
	_, c := newFake(t)
	c.events = true
	r := c.create(hourly("on a time"))
	in := hourly("on an event")
	in.Schedule = &store.RoutineSchedule{Kind: store.ScheduleIssueLabel, Label: "bug"}
	c.create(in)
	if len(c.told) != 1 || c.told[0].RoutineID != r.ID {
		t.Fatalf("next runs = %+v", c.told)
	}
}

// The pages are told three runs of each Project, soonest first.
func TestNextRunsAreTheSoonestOfEachProject(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	for name, hours := range map[string]int{"a": 1, "c": 3, "d": 4, "e": 5} {
		in := hourly(name)
		in.Schedule.Hours = hours
		c.create(in)
	}
	in := hourly("elsewhere")
	in.Schedule.Hours = 6
	_, err := f.Create("q", in, nil)
	noErr(t, err)
	names := []string{}
	for _, run := range c.told {
		names = append(names, run.Name)
	}
	if want := []string{"a", "c", "d", "elsewhere"}; !slices.Equal(names, want) {
		t.Fatalf("told %v, want %v", names, want)
	}
}

// The routines of a Project go with it: not when it cannot be removed, and with
// the lock held, so none is made or fires meanwhile.
func TestRemoveProjectForgetsItsRoutines(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Here"))
	c.fire(r.ID)
	there, err := f.Create("q", hourly("There"), nil)
	noErr(t, err)
	if err := f.RemoveProject("p", func() error { return errDiskFull }); !errors.Is(err, errDiskFull) || len(f.List("")) != 2 || f.active[r.ID] == nil {
		t.Fatalf("a removal that failed: %v, %d routines", err, len(f.List("")))
	}
	noErr(t, f.RemoveProject("p", func() error {
		if f.mu.TryLock() {
			f.mu.Unlock()
			t.Error("the lock is free while the Project goes")
		}
		return nil
	}))
	if list := f.List(""); len(list) != 1 || list[0].ID != there.ID || len(f.active) != 0 || len(c.told) != 1 {
		t.Fatalf("after the removal: %+v, told %+v", list, c.told)
	}
}

// A routine is not made in a Project that went between the check and the save.
func TestCreateInAProjectThatWent(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	gone := func(Routine, int) error { delete(c.projects, "p"); return nil }
	if _, err := f.Create("p", hourly("Late"), gone); statusOf(err) != http.StatusNotFound || err.Error() != "project not found" || len(f.List("")) != 0 {
		t.Fatalf("err = %v, %d routines", err, len(f.List("")))
	}
}

// A change that cannot be saved is refused, and the routine is as it was.
func TestAChangeThatCannotBeSaved(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Night check"))
	c.saveErr = errDiskFull
	if _, err := f.Create("p", hourly("Other"), nil); err == nil || !strings.HasPrefix(err.Error(), "save routine: ") {
		t.Errorf("create = %v", err)
	}
	if _, err := f.Update(r.ID, Input{Name: new("Day check")}, nil); statusOf(err) != http.StatusServiceUnavailable || !strings.Contains(err.Error(), "the routine is as it was") {
		t.Errorf("update = %v", err)
	}
	if err := f.Delete(r.ID, nil); statusOf(err) != http.StatusServiceUnavailable {
		t.Errorf("delete = %v", err)
	}
	if _, err := f.Fire(r.ID, nil); statusOf(err) != http.StatusServiceUnavailable || !strings.Contains(err.Error(), "the routine did not start") {
		t.Errorf("run now = %v", err)
	}
	c.settle()
	if got := f.List(""); len(got) != 1 || got[0].Name != "Night check" || len(got[0].Runs) != 0 || len(c.runs) != 0 || len(f.active) != 0 {
		t.Fatalf("on a full disk: %+v, %d runs started", got, len(c.runs))
	}
	c.saveErr = nil
	if run := c.fire(r.ID); run.TaskID == "" {
		t.Fatalf("with space again: %+v", run)
	}
}

// The last check sees the routine as it will be, and how many its Project has.
// Refused there, nothing happens.
func TestTheLastCheck(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Mine"))
	no := errors.New("no")
	var seen Routine
	var kept int
	refuse := func(next Routine, n int) error { seen, kept = next, n; return no }
	if _, err := f.Create("p", hourly("New"), refuse); !errors.Is(err, no) || seen.Name != "New" || kept != 1 {
		t.Errorf("create = %v, saw %q of %d", err, seen.Name, kept)
	}
	if _, err := f.Update(r.ID, Input{Name: new("Renamed")}, refuse); !errors.Is(err, no) || seen.Name != "Renamed" {
		t.Errorf("update = %v, saw %q", err, seen.Name)
	}
	if _, err := f.Fire(r.ID, refuse); !errors.Is(err, no) {
		t.Errorf("run now = %v", err)
	}
	if err := f.Delete(r.ID, refuse); !errors.Is(err, no) {
		t.Errorf("delete = %v", err)
	}
	if got := f.List(""); len(got) != 1 || got[0].Name != "Mine" || len(got[0].Runs) != 0 {
		t.Fatalf("routines = %+v", got)
	}
}

// A preview is the routine as a create or an edit would leave it, not saved.
func TestPreview(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	r := c.create(hourly("Mine"))
	if got, err := f.Preview("p", "", hourly("New"), nil); err != nil || got.Name != "New" || got.NextRun.IsZero() {
		t.Errorf("a new one = %+v, %v", got, err)
	}
	if got, err := f.Preview("p", r.ID, Input{Name: new("Renamed")}, nil); err != nil || got.Name != "Renamed" {
		t.Errorf("an edit = %+v, %v", got, err)
	}
	if _, err := f.Preview("q", r.ID, Input{}, nil); err == nil || err.Error() != "no routine of this project has that id" {
		t.Errorf("of another project = %v", err)
	}
	if got := f.List(""); len(got) != 1 || got[0].Name != "Mine" {
		t.Fatalf("routines = %+v", got)
	}
}

func TestRoutes(t *testing.T) {
	t.Parallel()
	f, c := newFake(t)
	mux := http.NewServeMux()
	f.Routes(mux)
	do := func(method, path, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("%s %s = %d %s, want %d", method, path, w.Code, w.Body, want)
		}
		return w.Body.String()
	}
	const input = `{"name":"Check","prompt":"look","schedule":{"kind":"hours","hours":2}}`
	var made Routine
	noErr(t, json.Unmarshal([]byte(do("POST", "/api/projects/p/routines", input, http.StatusCreated)), &made))
	if made.Name != "Check" || made.ProjectID != "p" || made.Provider != "fake" || made.Model != "m1" || made.Mode != "yolo" || made.MaxRunsPerDay != 24 || made.MaxMinutes != 30 {
		t.Fatalf("made = %+v", made)
	}
	do("POST", "/api/projects/p/routines", "{", http.StatusBadRequest)
	do("POST", "/api/projects/gone/routines", input, http.StatusNotFound)
	for path, want := range map[string]bool{"/api/routines": true, "/api/projects/p/routines": true, "/api/projects/q/routines": false} {
		if got := do("GET", path, "", http.StatusOK); strings.Contains(got, made.ID) != want || !strings.HasPrefix(got, `{"routines":[`) {
			t.Errorf("%s = %s", path, got)
		}
	}
	do("GET", "/api/projects/gone/routines", "", http.StatusNotFound)
	one := "/api/routines/" + made.ID
	if got := do("PATCH", one, `{"name":"Renamed"}`, http.StatusOK); !strings.Contains(got, `"name":"Renamed"`) {
		t.Errorf("edit = %s", got)
	}
	do("PATCH", one, "[", http.StatusBadRequest)
	if got := do("POST", one+"/run", "", http.StatusAccepted); !strings.Contains(got, `"trigger":"manual"`) {
		t.Errorf("run = %s", got)
	}
	c.settle()
	do("DELETE", one, "", http.StatusNoContent)
	do("DELETE", one, "", http.StatusNotFound)
	do("POST", one+"/run", "", http.StatusNotFound)
}
