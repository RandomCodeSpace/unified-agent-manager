package mindmap

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// fakeMask replaces the word SECRET, as a stand-in for a real secret scanner.
func fakeMask(_ context.Context, texts []string) ([]string, error) {
	out := make([]string, len(texts))
	for i, t := range texts {
		out[i] = strings.ReplaceAll(t, "SECRET", "[secret:test]")
	}
	return out, nil
}

func TestNoteIsQueuedReadAndCanChangeTheCard(t *testing.T) {
	h := setup(t)
	h.s.Mask = fakeMask
	h.concepts("('c-a', 'Tabs for indentation', 'taste', 'preference', 'global', 'active')")
	h.addPrompts("A", [2]string{"p1", "this repo always uses tabs for indentation"})
	p := h.plan(nil)
	h.writeOut(p.Batches[0], unit("p1", "I indent with tabs", "always uses tabs", nil))
	h.table = map[string]map[string]pick{"I indent with tabs": {"match": {"Tabs for indentation", 0.6}}}
	h.apply(p.RunID)
	cardID := scalar[int64](t, h.s, "select id from cards")
	if a := scalar[string](t, h.s, "select applied from cards"); a != "merge" {
		t.Fatal(a)
	}

	check(h.s.SaveNote(context.Background(), cardID, "first draft of my note"))
	check(h.s.SaveNote(context.Background(), cardID, "Only this repo uses tabs; elsewhere I follow the formatter. SECRET"))
	if n := scalar[int](t, h.s, "select count(*) from prompts where id like 'note:%' and run_id is null"); n != 1 {
		t.Fatal("an unread earlier note must be replaced", n)
	}
	cs := must(h.s.Inbox())
	if !strings.HasSuffix(deref(cs[0].Note), "[secret:test]") || deref(cs[0].NoteStatus) != "queued" {
		t.Fatalf("%+v", cs[0])
	}
	if err := h.s.SaveNote(context.Background(), 999, "x"); !errors.Is(err, ErrNoCard) {
		t.Fatal(err)
	}
	if !errors.Is(h.s.SaveNote(context.Background(), cardID, strings.Repeat("b", noteChars+1)), ErrNoteTooLong) {
		t.Fatal("long note accepted")
	}

	p2 := h.plan(nil) // new run: locks the card; the note still gets read
	var payload struct {
		Prompts []struct{ ID, Source, Context, Text string }
	}
	check(json.Unmarshal(must(os.ReadFile(filepath.Join(h.dir, p2.Batches[0].File))), &payload))
	note := payload.Prompts[0]
	if note.Source != "note" || !strings.HasPrefix(note.Context, "Inbox card (merge)") || !strings.Contains(note.Context, "project = ") || strings.Contains(note.Text, "SECRET") {
		t.Fatalf("%+v", note)
	}
	out, _ := json.Marshal(map[string]any{"batch_id": p2.Batches[0].ID,
		"units": []any{unit(note.ID, "I follow each project's formatter", "elsewhere I follow the formatter", nil)},
		"card_decisions": []map[string]string{{"prompt_id": note.ID, "option": "project"}, {"prompt_id": note.ID, "option": "bogus"},
			{"prompt_id": "note:999:1", "option": "project"}}})
	h.writeRaw(p2.Batches[0], out)
	r := h.apply(p2.RunID)
	if r.NoteDecisions != 1 {
		t.Fatal("only the valid decision on a prompt in this batch counts:", r.NoteDecisions)
	}
	if applied, answer := scalar[string](t, h.s, "select applied from cards where id = ?", cardID), scalar[string](t, h.s, "select answer from cards where id = ?", cardID); applied != "project" || answer != "project" {
		t.Fatal(applied, answer)
	}
	// a thought from a note is deliberate: a new concept with its card at once, never held
	if c := h.cardsBy()["I follow each project's formatter"]; c.Type != "new" {
		t.Fatalf("%+v", c)
	}
	if n := scalar[int](t, h.s, "select count(*) from concepts where status = 'held'"); n != 0 {
		t.Fatal("note thought held")
	}

	check(h.s.SaveNote(context.Background(), cardID, "")) // clearing keeps what a run already read
	if scalar[*string](t, h.s, "select note from cards where id = ?", cardID) != nil || scalar[int](t, h.s, "select count(*) from prompts where id like 'note:%'") != 1 {
		t.Fatal("clear failed")
	}
}

func TestNoteFailsClosedWithoutMasking(t *testing.T) {
	h := setup(t)
	h.concepts("('c-a', 'Tabs for indentation', 'taste', 'preference', 'global', 'active')")
	check(execAll(h.s.db, stmt(`insert into cards(run_id, type, unit_ids, concept_id, statement, options, recommended, confidence)
		values(1, 'promote', '[]', 'c-a', 'Tabs for indentation', '[{"id":"later","label":"Not yet"}]', 'later', 0.6)`)))
	if err := h.s.SaveNote(context.Background(), 1, "a note"); err == nil {
		t.Fatal("saved without a masker")
	}
	h.s.Mask = func(context.Context, []string) ([]string, error) { return nil, errors.New("scanner missing") }
	if err := h.s.SaveNote(context.Background(), 1, "a note"); err == nil {
		t.Fatal("saved although masking failed")
	}
	if n := scalar[int](t, h.s, "select count(*) from prompts"); n != 0 || scalar[*string](t, h.s, "select note from cards") != nil {
		t.Fatal("stored unmasked text")
	}
}

func TestShiftAndTensionCardsCarryBothSidesInYourWords(t *testing.T) {
	h := seedShiftTension(t, nil)
	byType := map[string]InboxCard{}
	for _, c := range must(h.s.Inbox()) {
		byType[c.Type] = c
	}
	s := byType["shift"]
	if s.Previous == nil || s.Previous.Label != "Clean up first" || len(s.Previous.Evidence) != 1 || s.Previous.Evidence[0].Quote != "just clean the disk up" {
		t.Fatalf("shift context: %+v", s.Previous) // the card's own thought is attached too, but must not be shown as "before"
	}
	tn := byType["tension"]
	if len(tn.Sides) != 2 || tn.Sides[0].Label != "Clean up first" || tn.Sides[1].Label != "Keep disks lean" || tn.Sides[1].Evidence[0].Quote != "keep the disks lean" {
		t.Fatalf("tension sides: %+v", tn.Sides)
	}
	for _, e := range tn.Sides[0].Evidence {
		if e.Quote == "keep every log forever" {
			t.Fatal("the card's own thought leaked into a side")
		}
	}
}

// seedShiftTension leaves one open run with an applied wave that created a shift and a tension card.
func seedShiftTension(t *testing.T, budget *int) *harness {
	h := setup(t)
	h.concepts("('c-a', 'Clean up first', 'work', 'heuristic', 'global', 'active'), ('c-b', 'Keep disks lean', 'values', 'principle', 'global', 'active')")
	h.addPrompts("old", [2]string{"o1", "just clean the disk up, I don't care why"}, [2]string{"o22", "keep the disks lean at all times"})
	check(execAll(h.s.db, stmt("insert into units(prompt_id, run_id, statement, kind, quote, concept_id, status) values('o1', 0, 'I just want problems cleaned up', 'heuristic', 'just clean the disk up', 'c-a', 'attached'), ('o22', 0, 'I keep disks lean', 'principle', 'keep the disks lean', 'c-b', 'attached')")))
	check(execAll(h.s.db, stmt("update prompts set run_id = 0")))
	h.addPrompts("new", [2]string{"n333", "what is causing this much of disk issue?"}, [2]string{"n4444", "keep every log forever, disk is cheap"})
	p := h.plan(budget)
	h.writeOut(p.Batches[0],
		unit("n333", "I ask what caused a problem, not only for it to be cleaned up", "what is causing", nil),
		unit("n4444", "I keep every log forever instead of cleaning up", "keep every log forever", nil))
	h.table = map[string]map[string]pick{
		"I ask what caused a problem, not only for it to be cleaned up": {"reverses": {"Clean up first", 0.8}},
		"I keep every log forever instead of cleaning up":               {"match": {"Clean up first", 0.9}, "tension": {"Keep disks lean", 0.8}},
	}
	h.apply(p.RunID)
	return h
}

func TestExplainBatchWritesPlainContextAndCanCorrectTheRecommendation(t *testing.T) {
	h := seedShiftTension(t, new(1)) // budget spent by the extract batch: explain still runs
	p := h.plan(nil)
	if p.Done || len(p.Batches) != 1 || !strings.Contains(p.Batches[0].ID, "-x") {
		t.Fatalf("expected one explain batch: %+v", p)
	}
	var payload struct {
		Cards []explainItem `json:"cards"`
	}
	check(json.Unmarshal(must(os.ReadFile(filepath.Join(h.dir, p.Batches[0].File))), &payload))
	var shift, tension explainItem
	for _, c := range payload.Cards {
		if c.Type == "shift" {
			shift = c
		} else {
			tension = c
		}
	}
	if shift.Before == nil || len(shift.Before.Said) != 1 || !strings.Contains(shift.Before.Said[0].Prompt, "I don't care why") || len(shift.Now) != 1 {
		t.Fatalf("shift payload: %+v", shift)
	}
	if len(tension.Views) != 2 || tension.Views[1].Label != "Keep disks lean" {
		t.Fatalf("tension payload: %+v", tension.Views)
	}
	out, _ := json.Marshal(map[string]any{"batch_id": p.Batches[0].ID, "explanations": []map[string]any{
		{"card_id": shift.CardID, "what_happened": "Before, you wanted disk problems cleaned up without digging in. Now you asked what causes them.", "decide": "Do you still clean up first?", "recommend": "both"},
		{"card_id": tension.CardID, "what_happened": "You keep logs forever but also want lean disks.", "decide": "Which wins when space runs out?", "recommend": nil},
		{"card_id": "999", "what_happened": "not in this batch", "decide": "?"},
	}})
	h.writeRaw(p.Batches[0], out)
	r := h.apply(p.RunID)
	if r.Explained != 2 {
		t.Fatal(r.Explained)
	}
	if rec, applied := scalar[string](t, h.s, "select recommended from cards where id = ?", shift.CardID), scalar[string](t, h.s, "select applied from cards where id = ?", shift.CardID); rec != "both" || applied != "both" {
		t.Fatal("recommendation not corrected:", rec, applied)
	}
	if n := scalar[int](t, h.s, "select count(*) from shifts"); n != 0 {
		t.Fatal("'both' must undo the evolve shift row", n)
	}
	for _, c := range must(h.s.Inbox()) {
		if c.Explanation == nil || c.Explanation.WhatHappened == "" || c.Explanation.Decide == "" {
			t.Fatalf("card %s lacks explanation", c.ID)
		}
	}
	if !h.plan(nil).Done {
		t.Fatal("run should close once everything is explained")
	}
}

func TestFailedExplainBatchIsNotRetriedInTheSameRun(t *testing.T) {
	h := seedShiftTension(t, nil)
	p := h.plan(nil)
	h.writeRaw(p.Batches[0], []byte("nonsense"))
	if r := h.apply(p.RunID); len(r.Failed) != 1 {
		t.Fatal(r.Failed)
	}
	if done := h.plan(nil); !done.Done || !strings.Contains(done.Message, "partial") {
		t.Fatalf("%+v", done)
	}
}

func TestUnexplainedCardsFromAnOlderRunGetExplainedNotLocked(t *testing.T) {
	h := seedShiftTension(t, nil)
	check(execAll(h.s.db, stmt("update batches set status = 'applied'"), stmt("update runs set status = 'complete'")))
	h.addPrompts("later", [2]string{"l1", "another prompt for the next run"})
	p := h.plan(nil)
	if n := scalar[int](t, h.s, "select count(*) from cards where type in ('shift', 'tension') and locked = 0"); n != 2 {
		t.Fatal("unexplained cards were locked", n)
	}
	if !slices.ContainsFunc(p.Batches, func(b BatchRef) bool { return strings.Contains(b.ID, "-x") }) {
		t.Fatalf("new run should explain them: %+v", p.Batches)
	}
}

func TestCardTheModelSkipsIsNotRequeuedInTheSameRun(t *testing.T) {
	h := seedShiftTension(t, nil)
	p := h.plan(nil)
	out, _ := json.Marshal(map[string]any{"batch_id": p.Batches[0].ID, "explanations": []any{}}) // valid output, every card skipped
	h.writeRaw(p.Batches[0], out)
	h.apply(p.RunID)
	if next := h.plan(nil); !next.Done {
		t.Fatalf("skipped cards were re-queued: %+v", next.Batches)
	}
}
