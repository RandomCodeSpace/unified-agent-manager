package web

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// onceClock is a service whose clock the test sets; start opens it, again on
// the same store after a stop.
type onceClock struct {
	at   atomic.Pointer[time.Time]
	st   *store.Store
	prov *agenttest.Provider
}

func newOnceClock(t *testing.T, at time.Time) *onceClock {
	t.Helper()
	c := &onceClock{st: openTestStore(t), prov: agenttest.NewProvider("fake", allCaps)}
	c.prov.SetModels(routineModels, nil)
	c.set(at)
	return c
}

func (c *onceClock) set(at time.Time) { c.at.Store(&at) }

func (c *onceClock) start(t *testing.T) *Manager {
	t.Helper()
	m := NewManager(c.st, []agentapi.Provider{c.prov})
	m.now = func() time.Time { return *c.at.Load() }
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	return m
}

func onceAt(at time.Time) *store.RoutineSchedule {
	return &store.RoutineSchedule{Kind: store.ScheduleOnce, Date: at.Format(time.DateOnly), Time: at.Format("15:04")}
}

func once(at time.Time) routines.Input {
	in := hourly("Tonight")
	in.Schedule = onceAt(at)
	return in
}

// An agent plans one run with the routine op's schedule; changing the time of
// one that ran sets it again.
func TestAgentPlansAOneTimeRoutine(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-time.Hour))
	m := c.start(t)
	caller, conv := createTask(t, m, c.prov, "yolo")
	do := func(args string) map[string]any {
		t.Helper()
		res, card := routineCall(t, m, conv, args, "")
		if card != "" {
			t.Fatalf("%s showed a card: %s", args, card)
		}
		return routineRow(t, res)
	}
	made := do(`{"do":"create","name":"Tonight","prompt":"Run the long tests","schedule":{"kind":"once","date":"2026-12-24","time":"02:00"}}`)
	id := made["id"].(string)
	if r := routine(t, m, caller.ProjectID, id); !r.NextRun.Equal(due) || made["next_run"] == nil {
		t.Fatalf("made = %+v, row %+v", r, made)
	}
	c.set(due)
	checkRoutines(m)
	if r := routine(t, m, caller.ProjectID, id); r.DoneRun == "" {
		t.Fatalf("at its time = %+v", r)
	}
	if row := do(fmt.Sprintf(`{"do":"change","id":%q,"schedule":{"kind":"once","date":"2026-12-25","time":"02:00"}}`, id)); row["enabled"] != true {
		t.Fatalf("set again = %+v", row)
	}
	// The owner's card says when, and no daily limit: it runs one time.
	_, safe := createTask(t, m, c.prov, "safe")
	res, card := routineCall(t, m, safe, `{"do":"create","name":"Tonight","prompt":"Run the long tests","schedule":{"kind":"once","date":"2026-12-26","time":"02:00"}}`, confirmCancel)
	if want := "It runs once, on 2026-12-26 at 02:00, in Safe mode, on Model one. Its first message:"; !res.Failed || !strings.Contains(card, want) {
		t.Fatalf("card %q, want %q", card, want)
	}
	// A change of one that is done says that it stays done.
	done := mustRoutine(t, m, caller.ProjectID, once(due.Add(time.Hour)))
	safeRoutine := routines.Input{Mode: ptr("safe")}
	_, err := m.features.routines.Update(done.ID, safeRoutine, nil)
	noErr(t, err)
	c.set(due.Add(time.Hour))
	checkRoutines(m)
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeSafe })
	_, card = routineCall(t, m, conv, fmt.Sprintf(`{"do":"change","id":%q,"prompt":"Run them twice"}`, done.ID), "Change routine")
	if want := `Change the routine "Tonight"? It is done and stays so without a new date and time. Its first message: Run them twice`; card != want {
		t.Fatalf("card %q, want %q", card, want)
	}
	if !slices.Contains(uamOps, "routine") || strings.Contains(uamHelp, "once") {
		t.Fatal("the tool's definition grew")
	}
}
