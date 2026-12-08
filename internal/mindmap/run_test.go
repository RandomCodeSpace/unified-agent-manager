package mindmap

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// harness is a store, the run Thread's folder and a fake judge.
type harness struct {
	t     *testing.T
	s     *Store
	dir   string
	table map[string]map[string]pick
	mu    sync.Mutex
	calls map[string]int // judge calls per statement
	judge Judge
}

type pick struct {
	label string
	p     float64
}

func setup(t *testing.T) *harness {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	old := batchPrompts
	t.Cleanup(func() { batchPrompts = old })
	h := &harness{t: t, s: s, dir: t.TempDir(), calls: map[string]int{}}
	h.judge = h.fake
	return h
}

// fake answers from the table: statement -> question -> concept label with probability; anything else is "none".
func (h *harness) fake(_ context.Context, statement string, qs map[string]Question) (map[string]map[string]float64, string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.calls[statement]++
	out := map[string]map[string]float64{}
	for name, q := range qs {
		if len(q.Options) > 10 {
			h.t.Errorf("question %s has %d options", name, len(q.Options))
		}
		out[name] = map[string]float64{"none": 1}
		if pk, ok := h.table[statement][name]; ok {
			for k, l := range q.Options {
				if l == pk.label {
					out[name] = map[string]float64{k: pk.p, "none": 1 - pk.p}
				}
			}
		}
	}
	return out, "judge-test", nil
}

// must and check panic on error; the test framework reports the panic as a failure.
func must[T any](v T, err error) T {
	check(err)
	return v
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func (h *harness) addPrompts(thread string, rows ...[2]string) {
	h.t.Helper()
	for _, r := range rows {
		must(h.s.db.Exec("insert into prompts(id, agent, thread_id, project, ts, text, dedupe_key) values(?,?,?,?,?,?,?)",
			r[0], "copilot", thread, "demo", fmt.Sprintf("2026-12-0%dT00:00:00Z", len(r[0])), r[1], strings.ToLower(r[1])))
	}
}

func (h *harness) concepts(sqlValues string) {
	check(execAll(h.s.db, stmt("insert into concepts(id, label, theme, kind, scope, status) values"+sqlValues)))
	check(indexConcepts(h.s.db))
}

func (h *harness) plan(budget *int) *PlanOut {
	return must(h.s.Plan(context.Background(), PlanRequest{Dir: h.dir, Budget: budget, Provider: "copilot", Model: "gpt-test", ThreadID: "thread-1"}))
}

func (h *harness) apply(runID int64) *ApplyResult {
	return must(h.s.Apply(context.Background(), ApplyRequest{RunID: runID, Dir: h.dir, Judge: h.judge, MatchCap: 100}))
}

func unit(pid, statement, quote string, kw map[string]any) map[string]any {
	u := map[string]any{"prompt_id": pid, "statement": statement, "kind": "heuristic", "quote": quote, "theme": "work", "scope": "global"}
	for k, v := range kw {
		u[k] = v
	}
	return u
}

func (h *harness) writeOut(b BatchRef, units ...map[string]any) {
	h.t.Helper()
	if units == nil {
		units = []map[string]any{}
	}
	data, _ := json.Marshal(map[string]any{"batch_id": b.ID, "units": units})
	h.writeRaw(b, data)
}

func (h *harness) writeRaw(b BatchRef, data []byte) {
	h.t.Helper()
	if err := os.WriteFile(filepath.Join(h.dir, b.OutputFile), data, 0o600); err != nil {
		h.t.Fatal(err)
	}
}

type cardRow struct {
	ID              int64
	Type, UnitIDs   string
	ConceptID       *string
	Applied, Answer *string
}

func (h *harness) cardsBy() map[string]cardRow {
	h.t.Helper()
	rows := must(h.s.db.Query("select id, type, unit_ids, concept_id, applied, answer, statement from cards"))
	out := map[string]cardRow{}
	var all []cardRow
	var sts []string
	for rows.Next() {
		var c cardRow
		var st string
		check(rows.Scan(&c.ID, &c.Type, &c.UnitIDs, &c.ConceptID, &c.Applied, &c.Answer, &st))
		all, sts = append(all, c), append(sts, st)
	}
	check(rows.Close())
	for i := range all {
		out[sts[i]] = all[i]
	}
	return out
}

func scalar[T any](t *testing.T, s *Store, query string, args ...any) T {
	t.Helper()
	var v T
	if err := s.db.QueryRow(query, args...).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestFirstRunHoldsSingleThoughtsUntilASecondArrives(t *testing.T) {
	h := setup(t)
	h.addPrompts("A", [2]string{"p1", "Send docs to the small model and code to the big one"}, [2]string{"p2", "again: use the right model for each task"},
		[2]string{"p3", "keep the logs short so they stay readable please"}, [2]string{"p4", "ok"}, [2]string{"p5", "some prompt text here"})
	p := h.plan(nil)
	if len(p.Batches) != 1 || p.Batches[0].File != filepath.Join("runs", fmt.Sprint(p.RunID), p.Batches[0].ID+".json") {
		t.Fatalf("plan: %+v", p)
	}
	info := must(os.Stat(filepath.Join(h.dir, "runs", fmt.Sprint(p.RunID))))
	if info.Mode().Perm() != 0o700 || must(os.Stat(filepath.Join(h.dir, p.Batches[0].File))).Mode().Perm() != 0o600 {
		t.Fatal("batch files must be owner-only")
	}
	var payload struct{ Prompts []struct{ ID string } }
	check(json.Unmarshal(must(os.ReadFile(filepath.Join(h.dir, p.Batches[0].File))), &payload))
	var ids []string
	for _, x := range payload.Prompts {
		ids = append(ids, x.ID)
	}
	if strings.Join(ids, ",") != "p1,p2,p3,p5" { // 'ok' is too short to send
		t.Fatalf("payload ids %v", ids)
	}
	h.table = map[string]map[string]pick{"I pick the model for each task": {"match": {"Route model by task", 0.9}}}
	h.writeOut(p.Batches[0],
		unit("p1", "I route each task to the right model", "Send docs to the small model", map[string]any{"new_label": "Route model by task"}),
		unit("p2", "I pick the model for each task", "right model for each task", map[string]any{"new_label": "route model by task!"}),
		unit("p3", "I keep logs short", "keep the logs short", map[string]any{"scope": "project", "theme": "values"}),
		unit("p5", "I invented this quote", "text I never typed", nil),
		unit("nope", "unit for a prompt outside the batch", "x", nil))
	r := h.apply(p.RunID)
	if r.Units != 4 || r.Cards != 1 || r.MatchCalls != 1 {
		t.Fatalf("apply: %+v", r)
	}
	done := h.plan(nil) // same run, nothing left -> closes it
	if !done.Done || done.RunID != p.RunID || !strings.Contains(done.Message, "complete") {
		t.Fatalf("done: %+v", done)
	}
	if _, err := os.Stat(filepath.Join(h.dir, "runs", fmt.Sprint(p.RunID))); !os.IsNotExist(err) {
		t.Fatal("run folder kept:", err)
	}
	cs := h.cardsBy()
	route := cs["I route each task to the right model"]
	var units []int64
	check(json.Unmarshal([]byte(route.UnitIDs), &units))
	if route.Type != "new" || len(units) != 2 || deref(route.Applied) != "global" || route.Answer != nil {
		t.Fatalf("route: %+v", route)
	}
	if len(cs) != 1 { // the logs and the invented thought have one thought each: held, no card
		t.Fatalf("cards: %+v", cs)
	}
	if n := scalar[int](t, h.s, "select count(*) from concepts where status = 'held'"); n != 2 {
		t.Fatal("held", n)
	}
	g := must(h.s.Graph())
	if len(g.Concepts) != 1 || g.Concepts[0].Label != "Route model by task" {
		t.Fatalf("graph: %+v", g.Concepts)
	}
	if res := must(h.s.Ask("keep logs short")); len(res.Results) != 0 {
		t.Fatal("a held concept was found by search:", res)
	}
	if q := scalar[string](t, h.s, "select quote from units where statement = 'I invented this quote'"); q != "some prompt text here" {
		t.Fatal(q)
	}
	if n := scalar[int](t, h.s, "select count(*) from prompts where run_id is null"); n != 1 { // only 'ok'
		t.Fatal(n)
	}

	// a later thought finds the held concept and releases it as a normal new concept
	h.addPrompts("B", [2]string{"p66", "logs should stay short, really"})
	p2 := h.plan(nil)
	h.writeOut(p2.Batches[0], unit("p66", "I keep my logs short", "logs should stay short", nil))
	h.table = map[string]map[string]pick{"I keep my logs short": {"match": {"I keep logs short", 0.6}}}
	if r := h.apply(p2.RunID); r.Cards != 1 {
		t.Fatalf("%+v", r)
	}
	logs := h.cardsBy()["I keep logs short"]
	check(json.Unmarshal([]byte(logs.UnitIDs), &units))
	if logs.Type != "new" || len(units) != 2 || deref(logs.Applied) != "project" { // the first thought's scope wins the tie
		t.Fatalf("logs: %+v", logs)
	}
	if n := scalar[int](t, h.s, "select count(*) from units where concept_id = ? and status = 'attached'", logs.ConceptID); n != 2 {
		t.Fatal(n)
	}

	// changing your mind re-applies cleanly, and back again
	check(h.s.Answer(logs.ID, "ignore"))
	if st := scalar[string](t, h.s, "select status from concepts where id = ?", logs.ConceptID); st != "rejected" {
		t.Fatal(st)
	}
	check(h.s.Answer(logs.ID, "global"))
	if st := scalar[string](t, h.s, "select status from concepts where id = ?", logs.ConceptID); st != "active" {
		t.Fatal(st)
	}
	if n := scalar[int](t, h.s, "select count(*) from units where concept_id = ?", logs.ConceptID); n != 2 {
		t.Fatal(n)
	}
	if err := h.s.Answer(logs.ID, "not-an-option"); !errors.Is(err, ErrBadOption) {
		t.Fatal(err)
	}
}

func TestSecondRunMatchesExistingConceptsAndLocksOldCards(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Route model by task', 'work', 'heuristic', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "Send docs to the small model and code to the big one"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p1", "I route each task to the right model", "Send docs", nil))
	h.table = map[string]map[string]pick{"I route each task to the right model": {"match": {"Route model by task", 0.6}}}
	h.apply(p.RunID)
	if !h.plan(nil).Done {
		t.Fatal("first run not closed")
	}
	first := h.cardsBy()["I route each task to the right model"]

	h.addPrompts("B", [2]string{"p22", "route this task to the right model again"}, [2]string{"p333", "maybe pick a model per task?"})
	p2 := h.plan(nil)
	if err := h.s.Answer(first.ID, "ignore"); !errors.Is(err, ErrLocked) { // planning locked the previous run's card
		t.Fatal(err)
	}
	h.writeOut(p2.Batches[0],
		unit("p22", "I route tasks to the right model", "route this task", nil),
		unit("p333", "I pick a model per task", "pick a model per task", nil))
	h.table = map[string]map[string]pick{
		"I route tasks to the right model": {"match": {"Route model by task", 0.92}},
		"I pick a model per task":          {"match": {"Route model by task", 0.6}},
	}
	r := h.apply(p2.RunID)
	if r.AutoAttached != 1 || r.Cards != 1 {
		t.Fatalf("%+v", r)
	}
	if m := h.cardsBy()["I pick a model per task"]; m.Type != "merge" || deref(m.Applied) != "merge" {
		t.Fatalf("%+v", m)
	}
	if n := scalar[int](t, h.s, "select count(*) from units where concept_id = 'c-a'"); n != 3 {
		t.Fatal(n)
	}
	run := must(h.s.OpenRun())
	if run == nil || run.ID != p2.RunID || run.AutoApplied != 1 || run.MatchCalls != 2 || run.MatchModel != "judge-test" || run.ThreadID != "thread-1" {
		t.Fatalf("%+v", run)
	}
}

func TestFailedBatchIsRetriedNextRun(t *testing.T) {
	h := setup(t)
	h.addPrompts("A", [2]string{"p1", "a thought worth keeping, maybe"})
	p := h.plan(nil)
	h.writeRaw(p.Batches[0], []byte("not json at all"))
	r := h.apply(p.RunID)
	if len(r.Failed) != 1 || r.Failed[0] != p.Batches[0].ID {
		t.Fatal(r.Failed)
	}
	closing := h.plan(nil) // not retried within the same run
	if !closing.Done || !strings.Contains(closing.Message, "partial") {
		t.Fatalf("%+v", closing)
	}
	if scalar[*int64](t, h.s, "select run_id from prompts") != nil {
		t.Fatal("prompt marked processed")
	}
	if n := len(h.plan(nil).Batches); n != 1 { // next run picks it up
		t.Fatal(n)
	}
}

func TestFencedJSONAndBudget(t *testing.T) {
	h := setup(t)
	batchPrompts = 1 // force one prompt per batch
	h.addPrompts("A", [2]string{"p1", "first thread thought here"})
	h.addPrompts("B", [2]string{"p22", "second thread thought here"})
	p := h.plan(new(1))
	if len(p.Batches) != 1 {
		t.Fatalf("%+v", p)
	}
	body, _ := json.Marshal(map[string]any{"batch_id": p.Batches[0].ID, "units": []any{}})
	h.writeRaw(p.Batches[0], []byte("```json\n"+string(body)+"\n```"))
	if r := h.apply(p.RunID); len(r.Failed) != 0 {
		t.Fatal(r.Failed)
	}
	closing := h.plan(nil) // budget of 1 batch spent
	if !closing.Done || !strings.Contains(closing.Message, "partial") || !strings.Contains(closing.Message, "1 prompts left") {
		t.Fatalf("%+v", closing)
	}
	if n := must(h.s.Pending()); n != 1 {
		t.Fatal(n)
	}
}

func TestValidateRejectsSchemaViolations(t *testing.T) {
	for _, bad := range []string{
		`{"units": []}`,
		`{"batch_id": "b", "units": [{"prompt_id": "p", "statement": "ok fine", "kind": "nope", "quote": "q", "theme": "work", "scope": "global"}]}`,
		`{"batch_id": "b", "units": [{"prompt_id": "p", "statement": "ok fine", "kind": "idea", "theme": "work", "scope": "global"}]}`,
		`{"batch_id": "b", "units": [{"prompt_id": "p", "statement": "no", "kind": "idea", "quote": "q", "theme": "work", "scope": "global"}]}`,
	} {
		var b batchOut
		if json.Unmarshal([]byte(bad), &b) == nil && validate(b) == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestJudgeShiftAndTension(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Route model by task', 'work', 'heuristic', 'global', 'active'), ('c-b', 'Keep model costs low', 'values', 'principle', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "always use the strongest model for every task"}, [2]string{"p22", "use the strongest model even if it costs more"}, [2]string{"p333", "pick the right model for each task"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0],
		unit("p1", "I use the strongest model for every task", "always use the strongest model", nil),
		unit("p22", "I pick the strongest model whatever the cost", "strongest model even if it costs more", nil),
		unit("p333", "I pick the model for each task", "right model for each task", nil))
	h.table = map[string]map[string]pick{
		"I use the strongest model for every task":     {"reverses": {"Route model by task", 0.8}},
		"I pick the strongest model whatever the cost": {"match": {"Route model by task", 0.9}, "tension": {"Keep model costs low", 0.75}},
		"I pick the model for each task":               {"match": {"Route model by task", 0.96}, "reverses": {"Route model by task", 0.8}}, // restating scored as reversing
	}
	r := h.apply(p.RunID)
	if r.Cards != 2 || r.AutoAttached != 1 {
		t.Fatalf("%+v", r)
	}
	cs := h.cardsBy()
	if c := cs["I use the strongest model for every task"]; c.Type != "shift" || deref(c.ConceptID) != "c-a" || deref(c.Applied) != "evolve" {
		t.Fatalf("shift %+v", c)
	}
	if n := scalar[int](t, h.s, "select count(*) from shifts where concept_id = 'c-a'"); n != 1 {
		t.Fatal("shift not recorded", n)
	}
	if c := cs["I pick the strongest model whatever the cost"]; c.Type != "tension" || deref(c.Applied) != "confirm" {
		t.Fatalf("tension %+v", c)
	}
	if n := scalar[int](t, h.s, "select count(*) from links where a = 'c-a' and b = 'c-b' and kind = 'tension'"); n != 1 {
		t.Fatal("tension link missing")
	}
	if n := scalar[int](t, h.s, "select count(*) from units where concept_id = 'c-a' and status = 'attached'"); n != 3 {
		t.Fatal("units not attached", n)
	}
}

func TestJudgeFailureKeepsThoughtsQueuedForARetry(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Route model by task', 'work', 'heuristic', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "route every task to the right model"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p1", "I route each task to the right model", "route every task", nil))
	down := func(context.Context, string, map[string]Question) (map[string]map[string]float64, string, error) {
		return nil, "", errors.New("judge down")
	}
	if _, err := h.s.Apply(context.Background(), ApplyRequest{RunID: p.RunID, Dir: h.dir, Judge: down, MatchCap: 10}); err == nil {
		t.Fatal("apply succeeded without a judge")
	}
	if st := scalar[string](t, h.s, "select status from units"); st != "queued" {
		t.Fatal(st)
	}
	if n := scalar[int](t, h.s, "select match_calls from runs"); n != 0 {
		t.Fatal("a failed call counted", n)
	}
	h.table = map[string]map[string]pick{"I route each task to the right model": {"match": {"Route model by task", 0.9}}}
	if r := h.apply(p.RunID); r.AutoAttached != 1 {
		t.Fatalf("%+v", r)
	}
	if h.calls["I route each task to the right model"] != 1 {
		t.Fatal(h.calls)
	}
}

func TestMatchCapLeavesThoughtsForTheNextRun(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Route model by task', 'work', 'heuristic', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "route docs to a small model"}, [2]string{"p22", "route code to a big model"}, [2]string{"p333", "route reviews to a third model"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0],
		unit("p1", "I route docs to a small model", "route docs", nil),
		unit("p22", "I route code to a big model", "route code", nil),
		unit("p333", "I route reviews to a third model", "route reviews", nil))
	h.table = map[string]map[string]pick{}
	for _, st := range []string{"I route docs to a small model", "I route code to a big model", "I route reviews to a third model"} {
		h.table[st] = map[string]pick{"match": {"Route model by task", 0.9}}
	}
	r := must(h.s.Apply(context.Background(), ApplyRequest{RunID: p.RunID, Dir: h.dir, Judge: h.judge, MatchCap: 2}))
	if r.MatchCalls != 2 || r.AutoAttached != 2 || !r.Done || !strings.Contains(r.Message, "partial") || !strings.Contains(r.Message, "1 thoughts wait") {
		t.Fatalf("%+v", r)
	}
	runs := must(h.s.Runs())
	if len(runs) != 1 || runs[0].Status != "partial" || runs[0].MatchCalls != 2 || must(h.s.OpenRun()) != nil {
		t.Fatalf("%+v", runs)
	}
	if n := scalar[int](t, h.s, "select count(*) from units where status = 'queued'"); n != 1 {
		t.Fatal(n)
	}

	p2 := h.plan(nil) // nothing to extract, but a thought waits: not done
	if p2.Done || p2.RunID == p.RunID || len(p2.Batches) != 0 {
		t.Fatalf("%+v", p2)
	}
	if r := h.apply(p2.RunID); r.MatchCalls != 1 || r.AutoAttached != 1 || r.Done {
		t.Fatalf("%+v", r)
	}
	if !h.plan(nil).Done {
		t.Fatal("run not closed")
	}
	for st, n := range h.calls {
		if n != 1 {
			t.Fatalf("%q judged %d times", st, n)
		}
	}
	if n := scalar[int](t, h.s, "select count(*) from units where concept_id = 'c-a' and status = 'attached'"); n != 3 {
		t.Fatal("a thought was lost", n)
	}
}

func TestAnswerSucceedsWhileTheJudgeIsBlocked(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Route model by task', 'work', 'heuristic', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "maybe pick a model per task"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p1", "I pick a model per task", "pick a model per task", nil))
	h.table = map[string]map[string]pick{"I pick a model per task": {"match": {"Route model by task", 0.6}}}
	h.apply(p.RunID)
	cardID := h.cardsBy()["I pick a model per task"].ID

	h.addPrompts("B", [2]string{"p22", "route tasks to the right model"}) // a second wave in the same run
	p2 := h.plan(nil)
	h.writeOut(p2.Batches[0], unit("p22", "I route tasks to the right model", "route tasks", nil))
	entered, release := make(chan struct{}), make(chan struct{})
	blocked := func(ctx context.Context, st string, qs map[string]Question) (map[string]map[string]float64, string, error) {
		close(entered)
		<-release
		return h.fake(ctx, st, qs)
	}
	done := make(chan error, 1)
	go func() {
		_, err := h.s.Apply(context.Background(), ApplyRequest{RunID: p2.RunID, Dir: h.dir, Judge: blocked, MatchCap: 10})
		done <- err
	}()
	<-entered
	answered := make(chan error, 1)
	go func() {
		if _, err := h.s.Inbox(); err != nil {
			answered <- err
			return
		}
		answered <- h.s.Answer(cardID, "new")
	}()
	select {
	case err := <-answered:
		check(err)
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("answering a card waited for the judge")
	}
	close(release)
	check(<-done)
	if a := h.cardsBy()["I pick a model per task"]; deref(a.Answer) != "new" {
		t.Fatalf("%+v", a)
	}
}

// The run Thread can write its folder. A link it plants there never leads
// a batch file out of the folder, nor an outside file in as an output.
func TestRunFolderLinksNeverLeaveIt(t *testing.T) {
	h := setup(t)
	h.addPrompts("A", [2]string{"p1", "route docs to a small model"})
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(h.dir, "runs")); err != nil {
		t.Fatal(err)
	}
	if _, err := h.s.Plan(context.Background(), PlanRequest{Dir: h.dir}); err == nil {
		t.Fatal("Plan wrote through a link that leaves the run folder")
	}
	if left, err := os.ReadDir(outside); err != nil || len(left) != 0 {
		t.Fatalf("outside the folder: %v, %v", left, err)
	}
	if err := os.Remove(filepath.Join(h.dir, "runs")); err != nil {
		t.Fatal(err)
	}

	p := h.plan(nil)
	secret := filepath.Join(outside, "elsewhere.json")
	if err := os.WriteFile(secret, []byte(`{"batch_id":"`+p.Batches[0].ID+`","units":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(h.dir, p.Batches[0].OutputFile)); err != nil {
		t.Fatal(err)
	}
	r := must(h.s.Apply(context.Background(), ApplyRequest{RunID: p.RunID, Dir: h.dir, Judge: h.judge, MatchCap: 5}))
	if len(r.Failed) != 1 || r.Batches != 0 {
		t.Fatalf("Apply read an output through a link that leaves the run folder: %+v", r)
	}
}
