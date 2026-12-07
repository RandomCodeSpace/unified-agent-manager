package mindmap

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

// seedMap runs one plan/apply: two global concepts sharing Threads A and B, one held project thought.
func seedMap(t *testing.T) *harness {
	h := setup(t)
	h.addPrompts("A", [2]string{"p1", "send each task to the model that fits it"}, [2]string{"p22", "keep the logs short please"},
		[2]string{"p333", "this repo uses tabs only"})
	h.addPrompts("B", [2]string{"p4444", "route tasks to the right model again"}, [2]string{"p55555", "logs should stay short"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0],
		unit("p1", "I route each task to the right model", "send each task", map[string]any{"new_label": "Route model by task"}),
		unit("p22", "I keep logs short", "keep the logs short", map[string]any{"new_label": "Short logs"}),
		unit("p333", "I use tabs in this repo", "tabs only", map[string]any{"scope": "project", "kind": "preference"}),
		unit("p4444", "I route tasks to the right model", "route tasks", nil),
		unit("p55555", "I keep my logs short", "logs should stay short", nil))
	h.table = map[string]map[string]pick{
		"I route tasks to the right model": {"match": {"Route model by task", 0.9}},
		"I keep my logs short":             {"match": {"Short logs", 0.9}},
	}
	h.apply(p.RunID)
	if !h.plan(nil).Done {
		t.Fatal("run not closed")
	}
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	logs := scalar[string](t, h.s, "select id from concepts where label = 'Short logs'")
	check(execAll(h.s.db, stmt("insert into links values(?, ?, 'tension')", route, logs),
		stmt("insert into shifts select id, concept_id from units where statement = 'I route tasks to the right model'")))
	return h
}

func TestGraph(t *testing.T) {
	h := seedMap(t)
	g := must(h.s.Graph())
	if len(g.Themes) != 6 || g.Themes[0].ID != "work" || len(g.Concepts) != 2 { // the held tabs thought stays off the map
		t.Fatalf("%+v", g)
	}
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	var c Concept
	for _, x := range g.Concepts {
		if x.ID == route {
			c = x
		}
	}
	if c.Weight != 5 || c.EvidenceCount != 2 || c.FirstSeen != "2026-12-02" || c.LastSeen != "2026-12-05" || c.Scope != "global" || c.Promoted {
		t.Fatalf("%+v", c)
	}
	if len(c.Evolution) != 2 || c.Evolution[0].Shift || !c.Evolution[1].Shift || c.Evolution[1].Text != "I route tasks to the right model" {
		t.Fatalf("evolution %+v", c.Evolution)
	}
	if len(c.Evidence) != 2 || c.Evidence[0].Date != "2026-12-05" || c.Evidence[0].ThreadID != "B" || deref(c.Evidence[0].Project) != "demo" {
		t.Fatalf("evidence %+v", c.Evidence)
	}
	kinds := map[string]int{}
	for _, l := range g.Links {
		kinds[l.Kind]++
		if l.Kind == "related" && l.A >= l.B {
			t.Fatal("related link not ordered", l)
		}
	}
	if kinds["tension"] != 1 || kinds["related"] != 1 {
		t.Fatalf("links %+v", g.Links)
	}
	if len(g.Motes.Concept) != 4 || len(g.Motes.Day) != 4 || g.Range.Start != "2026-12-02" ||
		g.Range.End != time.Now().UTC().Format(time.DateOnly) || g.Motes.Day[3] != 4 {
		t.Fatalf("motes %+v range %+v", g.Motes, g.Range)
	}
	body := string(must(json.Marshal(g)))
	for _, k := range []string{`"evidence_count":2`, `"first_seen":"2026-12-02"`, `"last_seen"`, `"thread_id":"B"`} {
		if !strings.Contains(body, k) {
			t.Fatal(k, body)
		}
	}
	if strings.Contains(body, `"promoted"`) || strings.Contains(body, `"agents"`) {
		t.Fatal("promoted shown for unpromoted concepts, or per-agent counts sent")
	}
	check(execAll(h.s.db, stmt("update concepts set promoted = 1 where id = ?", route)))
	if !strings.Contains(string(must(json.Marshal(must(h.s.Graph())))), `"promoted":true`) {
		t.Fatal("promoted not shown")
	}
}

func TestEmptyStore(t *testing.T) {
	h := setup(t)
	body := string(must(json.Marshal(must(h.s.Graph()))))
	for _, s := range []string{`"concepts":[]`, `"links":[]`, `"motes":{"concept":[],"day":[]}`} {
		if !strings.Contains(body, s) {
			t.Fatal(s, body)
		}
	}
	for name, v := range map[string]any{"inbox": must(h.s.Inbox()), "activity": must(h.s.Activity()), "runs": must(h.s.Runs()), "promoted": must(h.s.Promoted())} {
		if b := string(must(json.Marshal(v))); b != "[]" {
			t.Fatal(name, b)
		}
	}
	if r := must(h.s.OpenRun()); r != nil {
		t.Fatal(r)
	}
	if b := string(must(json.Marshal(must(h.s.Ask(""))))); b != `{"results":[]}` {
		t.Fatal(b)
	}
}

func TestConceptEvidence(t *testing.T) {
	h := seedMap(t)
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	ev := must(h.s.Evidence(route))
	if len(ev) != 2 || ev[0].Date != "2026-12-05" || ev[0].Agent != "copilot" || ev[1].Quote != "send each task" {
		t.Fatalf("%+v", ev)
	}
	if ev := must(h.s.Evidence("c-nope")); len(ev) != 0 {
		t.Fatal(ev)
	}
}

func TestInboxAndAnswer(t *testing.T) {
	h := seedMap(t)
	h.addPrompts("C", [2]string{"p6", "pick a model per task maybe"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p6", "I pick a model per task", "pick a model per task", nil))
	h.table = map[string]map[string]pick{"I pick a model per task": {"match": {"Route model by task", 0.6}}}
	h.apply(p.RunID)
	cs := must(h.s.Inbox()) // the first run's cards were locked by plan
	if len(cs) != 1 {
		t.Fatalf("%+v", cs)
	}
	m := cs[0]
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	if m.Type != "merge" || m.Kind != "heuristic" || m.Suggested == nil || m.Suggested.ConceptID != route || m.Suggested.Similarity != 0.6 ||
		m.Group != "demo" || m.Evidence.Quote != "pick a model per task" || m.Evidence.ThreadID != "C" || len(m.Options) != 4 ||
		m.Recommended != "merge" || m.Answer != nil || m.ConflictsWith != nil {
		t.Fatalf("%+v", m)
	}
	body := string(must(json.Marshal(m)))
	if !strings.Contains(body, `"id":"`+m.ID+`"`) || !strings.Contains(body, `"suggested":{"concept_id":"`+route+`"`) {
		t.Fatal(body)
	}
	id := must(json.Number(m.ID).Int64())
	if err := h.s.Answer(id, "bogus"); !errors.Is(err, ErrBadOption) {
		t.Fatal(err)
	}
	if err := h.s.Answer(999, "merge"); !errors.Is(err, ErrNoCard) {
		t.Fatal(err)
	}
	check(h.s.Answer(id, "new"))
	if a := must(h.s.Inbox())[0].Answer; deref(a) != "new" {
		t.Fatal(a)
	}
	if got := must(h.s.Ask("pick model")).Results; len(got) < 2 { // re-indexed after the answer
		t.Fatal(got)
	}
	check(execAll(h.s.db, stmt("update cards set locked = 1")))
	if err := h.s.Answer(id, "merge"); !errors.Is(err, ErrLocked) {
		t.Fatal(err)
	}
}

func TestRunsActivityAsk(t *testing.T) {
	h := seedMap(t)
	h.addPrompts("C", [2]string{"p666666", "a pending prompt for the next run"}, [2]string{"q7", "ok"})
	if n := must(h.s.Pending()); n != 1 {
		t.Fatal(n)
	}
	runs := must(h.s.Runs())
	if len(runs) != 1 || runs[0].Status != "complete" || runs[0].Provider != "copilot" || runs[0].Model != "gpt-test" || runs[0].ThreadID != "thread-1" ||
		runs[0].Prompts != 5 || runs[0].Cards != 2 || runs[0].MatchCalls != 2 || runs[0].MatchModel != "judge-test" || runs[0].Date == "" {
		t.Fatalf("%+v", runs)
	}
	body := string(must(json.Marshal(runs[0])))
	for _, k := range []string{`"id":`, `"match_model"`, `"thread_id"`, `"match_calls"`, `"auto_applied"`} {
		if !strings.Contains(body, k) {
			t.Fatal(k, body)
		}
	}
	weeks := must(h.s.Activity())
	if len(weeks) != 2 || weeks[0] != (ActivityWeek{"2026-11-30", 6}) || weeks[1] != (ActivityWeek{"2026-12-07", 1}) {
		t.Fatalf("%+v", weeks)
	}
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	if r := must(h.s.Ask("route model")).Results; len(r) == 0 || r[0].ConceptID != route || r[0].Rank != 0 {
		t.Fatalf("%+v", r)
	}
}

func TestAcceptRecommendations(t *testing.T) {
	h := seedMap(t)
	h.addPrompts("C", [2]string{"p6", "pick a model per task maybe"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p6", "I pick a model per task", "pick a model per task", nil))
	h.table = map[string]map[string]pick{"I pick a model per task": {"match": {"Route model by task", 0.6}}}
	h.apply(p.RunID)
	open := must(h.s.Inbox())
	id := must(json.Number(open[0].ID).Int64())
	locked := scalar[int64](t, h.s, "select id from cards where locked = 1 limit 1")
	if n := must(h.s.Accept([]int64{id, locked}, false)); n != 1 {
		t.Fatal("locked card must not be accepted:", n)
	}
	if a := must(h.s.Inbox())[0].Answer; a == nil || *a != open[0].Recommended {
		t.Fatal("accept not persisted", a)
	}
	if n := must(h.s.Accept([]int64{id}, true)); n != 1 {
		t.Fatal(n)
	}
	if a := must(h.s.Inbox())[0].Answer; a != nil {
		t.Fatal("undo not persisted", *a)
	}
}

func TestPromoted(t *testing.T) {
	h := seedMap(t)
	h.concepts("('c-z', 'Keep commits small', 'work', 'principle', 'global', 'active')")
	route := scalar[string](t, h.s, "select id from concepts where label = 'Route model by task'")
	check(execAll(h.s.db, stmt("update concepts set promoted = 1 where id in ('c-z', ?)", route)))
	got := must(h.s.Promoted())
	if len(got) != 2 || got[0] != (PromotedConcept{"c-z", "Keep commits small"}) || got[1] != (PromotedConcept{route, "I route tasks to the right model"}) {
		t.Fatalf("%+v", got) // the newest attached statement, else the label
	}
}
