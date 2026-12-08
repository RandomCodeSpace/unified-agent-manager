package mindmap

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var themes = []Theme{{"work", "How I work"}, {"values", "What I value"}, {"taste", "Design taste"},
	{"build", "What I build"}, {"limits", "Constraints"}, {"questions", "Open questions"}}

var kinds = []string{"principle", "heuristic", "preference", "decision", "goal", "constraint", "question", "idea"}

const minChars = 15 // "yes", "continue", "1" carry no thinking

// Batches pack several threads: each extraction call carries overhead, so fewer, fuller calls save usage.
var batchPrompts = 80

const (
	batchChars, promptChars, contextChars = 40_000, 1_500, 400
	wave                                  = 8 // batches per Plan call
	promoteMin                            = 12
	// Judge probabilities: attach a thought silently, ask with a merge card,
	// propose a shift or tension.
	attachAt, suggestAt, relationAt = 0.8, 0.55, 0.7
	// The decision API takes at most 10 options: 9 concepts plus "none".
	shortlistSize = 9
)

const instructions = `You extract how a person thinks from prompts they typed to AI coding agents.
For each prompt, output zero or more thought units: principles, heuristics, preferences, decisions, constraints,
goals, open questions or ideas that would still hold beyond this one task. Skip pure commands ("pull latest",
"deploy it", "fix the test"), status questions and pleasantries. Most prompts produce no unit.
` + "`context`" + ` is the agent message the prompt answered; use it only to understand the prompt.
Prompts from several threads may share a batch; ` + "`thread`" + ` and ` + "`project`" + ` tell them apart.

For each unit:
- statement: first person, general, at most 15 words, e.g. "I route each task to the model best suited for it".
- quote: copied verbatim from the prompt text; the shortest span that shows the thought.
- kind; theme (one of the theme ids); scope: "project" if it only makes sense for that project, else "global".
- new_label: a 2-6 word name for the concept.
A prompt with "source": "note" is the person's own written clarification on one of their inbox cards; its context
describes the card (statement, applied option, all options). Extract the thinking it states like any prompt; it is
deliberate, so it usually yields units. If the note says the applied option is wrong, also add
{"prompt_id": <the note's id>, "option": <the option id that matches what they said>} to card_decisions.
Write only JSON that matches output_schema. No prose, no markdown fences.`

const outputSchema = `{"$defs": {"UnitOut": {"properties": {"prompt_id": {"title": "Prompt Id", "type": "string"}, "statement": {"maxLength": 160, "minLength": 3, "title": "Statement", "type": "string"}, "kind": {"enum": ["principle", "heuristic", "preference", "decision", "goal", "constraint", "question", "idea"], "title": "Kind", "type": "string"}, "quote": {"title": "Quote", "type": "string"}, "theme": {"enum": ["work", "values", "taste", "build", "limits", "questions"], "title": "Theme", "type": "string"}, "scope": {"enum": ["global", "project"], "title": "Scope", "type": "string"}, "new_label": {"anyOf": [{"maxLength": 80, "type": "string"}, {"type": "null"}], "default": null, "title": "New Label"}}, "required": ["prompt_id", "statement", "kind", "quote", "theme", "scope"], "title": "UnitOut", "type": "object"}}, "properties": {"batch_id": {"title": "Batch Id", "type": "string"}, "units": {"items": {"$ref": "#/$defs/UnitOut"}, "title": "Units", "type": "array"}, "card_decisions": {"items": {"properties": {"prompt_id": {"type": "string"}, "option": {"type": "string"}}, "required": ["prompt_id", "option"], "type": "object"}, "title": "Card Decisions", "type": "array", "default": []}}, "required": ["batch_id", "units"], "title": "BatchOut", "type": "object"}`

type unitOut struct {
	PromptID  *string `json:"prompt_id"`
	Statement *string `json:"statement"`
	Kind      *string `json:"kind"`
	Quote     *string `json:"quote"`
	Theme     *string `json:"theme"`
	Scope     *string `json:"scope"`
	NewLabel  *string `json:"new_label"`
}

type cardDecision struct {
	PromptID string `json:"prompt_id"`
	Option   string `json:"option"`
}

type batchOut struct {
	CardDecisions []cardDecision `json:"card_decisions"`
	BatchID       *string        `json:"batch_id"`
	Units         *[]unitOut     `json:"units"`
}

// validate enforces output_schema on an extraction output; any violation fails the whole batch.
func validate(b batchOut) error {
	if b.BatchID == nil || b.Units == nil {
		return errors.New("batch_id and units are required")
	}
	for i, u := range *b.Units {
		switch {
		case u.PromptID == nil || u.Statement == nil || u.Kind == nil || u.Quote == nil || u.Theme == nil || u.Scope == nil:
			return fmt.Errorf("unit %d: missing required field", i)
		case utf8.RuneCountInString(*u.Statement) < 3 || utf8.RuneCountInString(*u.Statement) > 160:
			return fmt.Errorf("unit %d: statement length", i)
		case !slices.Contains(kinds, *u.Kind):
			return fmt.Errorf("unit %d: kind", i)
		case !slices.ContainsFunc(themes, func(t Theme) bool { return t.ID == *u.Theme }):
			return fmt.Errorf("unit %d: theme", i)
		case *u.Scope != "global" && *u.Scope != "project":
			return fmt.Errorf("unit %d: scope", i)
		case u.NewLabel != nil && utf8.RuneCountInString(*u.NewLabel) > 80:
			return fmt.Errorf("unit %d: new_label length", i)
		}
	}
	return nil
}

func now() string { return stamp(time.Now()) }

func norm(s string) string { return strings.ToLower(collapse(s)) }

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// ------------------------------------------------------------------ plan

// BatchRef is one batch file to extract (or explain) and where its output goes,
// both relative to the run Thread's folder.
type BatchRef struct {
	ID         string `json:"id"`
	File       string `json:"file"`
	OutputFile string `json:"output_file"`
}

// PlanOut is the next wave of batches, or Done with the closing message.
type PlanOut struct {
	RunID   int64      `json:"run_id"`
	Batches []BatchRef `json:"batches"`
	Done    bool       `json:"done"`
	Message string     `json:"message,omitempty"`
}

// PlanRequest starts or continues the open run. Dir is the run Thread's
// working folder; Budget caps the run's extraction batches (nil: no cap).
type PlanRequest struct {
	Dir                       string
	Budget                    *int
	Provider, Model, ThreadID string
}

// runDir is where a run's batch files live, relative to the run Thread's folder.
func runDir(runID int64) string { return filepath.Join("runs", strconv.FormatInt(runID, 10)) }

// Plan returns the next wave of batches. Calls continue the open run until
// nothing is left or its budget is spent, then close it.
func (s *Store) Plan(ctx context.Context, req PlanRequest) (*PlanOut, error) {
	s.runMu.Lock()
	defer s.runMu.Unlock()
	if req.Dir == "" {
		return nil, errors.New("plan: no run folder")
	}
	var runID int64
	var runBudget sql.NullInt64
	budget := req.Budget
	err := s.db.QueryRowContext(ctx, "select id, budget from runs where status = 'open'").Scan(&runID, &runBudget)
	if errors.Is(err, sql.ErrNoRows) {
		err = s.inTx(func(tx *sql.Tx) error {
			// last run's unanswered cards keep their recommendation; shift / tension cards wait until they're explained
			if _, err := tx.Exec("update cards set locked = 1 where locked = 0 and not (type in ('shift', 'tension') and explanation is null)"); err != nil {
				return err
			}
			res, err := tx.Exec("insert into runs(started, provider, model, thread_id, status, budget) values(?, nullif(?, ''), nullif(?, ''), nullif(?, ''), 'open', ?)",
				now(), req.Provider, req.Model, req.ThreadID, budget)
			if err != nil {
				return err
			}
			runID, err = res.LastInsertId()
			return err
		})
		if err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	} else {
		budget = nil
		if runBudget.Valid {
			budget = new(int(runBudget.Int64))
		}
	}
	if _, err := s.db.Exec("update batches set status = 'failed' where status = 'planned'"); err != nil { // a wave that was never applied is retried next run
		return nil, err
	}
	used, err := count(s.db, "select count(*) from batches where run_id = ? and kind = 'extract'", runID)
	if err != nil {
		return nil, err
	}
	groups, err := pending(s.db, &runID)
	if err != nil {
		return nil, err
	}
	groups = groups[:min(len(groups), wave)]
	if budget != nil {
		groups = groups[:min(len(groups), max(0, *budget-used))]
	}
	// shift / tension cards from earlier waves get explained; explain batches don't count against the budget
	exp, err := explainPending(s.db, runID)
	if err != nil {
		return nil, err
	}
	if len(exp) > 0 && len(groups) == wave {
		groups = groups[:wave-1]
	}
	if len(groups) == 0 && len(exp) == 0 {
		// thoughts an earlier run's match cap left unjudged: Apply judges them first
		if waiting, err := count(s.db, "select count(*) from units where status = 'queued'"); err != nil {
			return nil, err
		} else if waiting > 0 {
			return &PlanOut{RunID: runID, Batches: []BatchRef{}, Message: fmt.Sprintf("%d thoughts wait to be matched: apply the run.", waiting)}, nil
		}
		msg, err := s.finish(req.Dir, runID)
		return &PlanOut{RunID: runID, Batches: []BatchRef{}, Done: true, Message: msg}, err
	}

	// The run Thread can write its folder: every file is reached through a
	// root, so a link it planted there never leads a write or a read outside.
	root, err := os.OpenRoot(req.Dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	d := runDir(runID)
	rel := d
	if err := root.MkdirAll(d, 0o700); err != nil {
		return nil, err
	}
	for _, p := range []string{"runs", d} {
		if err := root.Chmod(p, 0o700); err != nil {
			return nil, err
		}
	}
	type promptIn struct {
		ID      string  `json:"id"`
		Thread  string  `json:"thread"`
		Project *string `json:"project"`
		TS      string  `json:"ts"`
		Text    string  `json:"text"`
		Context *string `json:"context"`
		Source  string  `json:"source,omitempty"`
	}
	out := []BatchRef{}
	err = s.inTx(func(tx *sql.Tx) error {
		for i, g := range groups {
			bid := fmt.Sprintf("r%d-b%03d", runID, used+i)
			ps, ids := make([]promptIn, len(g)), make([]string, len(g))
			for j, r := range g {
				ps[j] = promptIn{ID: r.ID, Thread: r.ThreadID, Project: r.Project, TS: r.TS, Text: head(r.Text, promptChars)}
				if c := tail(deref(r.Context), contextChars); c != "" {
					ps[j].Context = &c
				}
				if _, isNote := noteCard(r.ID); isNote {
					ps[j].Source, ps[j].Context = "note", r.Context
				}
				ids[j] = r.ID
			}
			payload := struct {
				BatchID      string          `json:"batch_id"`
				Instructions string          `json:"instructions"`
				OutputSchema json.RawMessage `json:"output_schema"`
				Themes       []Theme         `json:"themes"`
				Prompts      []promptIn      `json:"prompts"`
			}{bid, instructions, json.RawMessage(outputSchema), themes, ps}
			if err := writeJSONFile(root, filepath.Join(d, bid+".json"), payload); err != nil {
				return err
			}
			idsJSON, _ := json.Marshal(ids)
			if _, err := tx.Exec("insert into batches(id, run_id, prompt_ids, status, kind) values(?, ?, ?, 'planned', 'extract')", bid, runID, string(idsJSON)); err != nil {
				return err
			}
			out = append(out, BatchRef{bid, filepath.Join(rel, bid+".json"), filepath.Join(rel, bid+".out.json")})
		}
		if len(exp) > 0 {
			n, err := count(tx, "select count(*) from batches where run_id = ? and kind = 'explain'", runID)
			if err != nil {
				return err
			}
			bid := fmt.Sprintf("r%d-x%03d", runID, n)
			if err := writeExplainBatch(tx, root, d, runID, bid, exp); err != nil {
				return err
			}
			out = append(out, BatchRef{bid, filepath.Join(rel, bid+".json"), filepath.Join(rel, bid+".out.json")})
		}
		_, err := tx.Exec("update runs set calls = calls + ? where id = ?", len(out), runID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &PlanOut{RunID: runID, Batches: out}, nil
}

// writeJSONFile writes v owner-only, without HTML escaping: extraction quotes verbatim.
func writeJSONFile(root *os.Root, path string, v any) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	if err := root.WriteFile(path, bytes.TrimRight(buf.Bytes(), "\n"), 0o600); err != nil {
		return err
	}
	return root.Chmod(path, 0o600)
}

type pendingPrompt struct {
	ID, ThreadID, TS, Text string
	Context, Project       *string
}

// pending packs unprocessed prompts into batches, thread by thread. Prompts whose batch already failed in this run wait for the next run.
func pending(db q, runID *int64) ([][]pendingPrompt, error) {
	rows, err := db.Query(`select id, thread_id, ts, text, context, project from prompts
        where run_id is null and length(text) >= ? and id not in (
          select j.value from batches b, json_each(b.prompt_ids) j where b.run_id = ? and b.status = 'failed' and b.kind = 'extract')
        order by thread_id, ts`, minChars, runID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var groups [][]pendingPrompt
	var cur []pendingPrompt
	chars := 0
	for rows.Next() {
		var r pendingPrompt
		if err := rows.Scan(&r.ID, &r.ThreadID, &r.TS, &r.Text, &r.Context, &r.Project); err != nil {
			return nil, err
		}
		size := min(utf8.RuneCountInString(r.Text), promptChars) + min(utf8.RuneCountInString(deref(r.Context)), contextChars)
		if len(cur) > 0 && (len(cur) >= batchPrompts || chars+size > batchChars) {
			groups = append(groups, cur)
			cur, chars = nil, 0
		}
		cur = append(cur, r)
		chars += size
	}
	if len(cur) > 0 {
		groups = append(groups, cur)
	}
	return groups, rows.Err()
}

// finish closes the run and removes its batch folder.
func (s *Store) finish(dir string, runID int64) (string, error) {
	failed, err := count(s.db, "select count(*) from batches where run_id = ? and status = 'failed'", runID)
	if err != nil {
		return "", err
	}
	left, err := s.Pending()
	if err != nil {
		return "", err
	}
	waiting, err := count(s.db, "select count(*) from units where status = 'queued'")
	if err != nil {
		return "", err
	}
	prompts, err := count(s.db, "select count(*) from prompts where run_id = ?", runID)
	if err != nil {
		return "", err
	}
	status := "partial"
	if failed == 0 && left == 0 && waiting == 0 {
		status = "complete"
	}
	if _, err := s.db.Exec("update runs set status = ?, finished = ?, prompts = ? where id = ?", status, now(), prompts, runID); err != nil {
		return "", err
	}
	var calls, matchCalls, auto, cards int
	if err := s.db.QueryRow("select calls, match_calls, auto_applied, cards from runs where id = ?", runID).Scan(&calls, &matchCalls, &auto, &cards); err != nil {
		return "", err
	}
	if dir != "" {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return "", err
		}
		err = root.RemoveAll(runDir(runID))
		_ = root.Close()
		if err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("Run %d %s: %d prompts in %d calls, %d match calls, %d thoughts attached, "+
		"%d cards (already applied with recommendations), %d failed batches, %d prompts left and %d thoughts wait for the next run.",
		runID, status, prompts, calls, matchCalls, auto, cards, failed, left, waiting), nil
}

// ------------------------------------------------------------------ options

// CardOption is one choice on a card.
type CardOption struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Detail string `json:"detail,omitempty"`
}

func labelOf(db q, id string) (s string, err error) {
	err = db.QueryRow("select label from concepts where id = ?", id).Scan(&s)
	return
}

func options(db q, ctype string, conceptID, otherID, project *string) ([]CardOption, error) {
	proj := deref(project)
	if proj == "" {
		proj = "this project"
	}
	switch ctype {
	case "merge":
		l, err := labelOf(db, deref(conceptID))
		return []CardOption{{"merge", "Merge into “" + l + "”", "Adds this as evidence; no new node."},
			{"new", "Keep as a separate concept", ""},
			{"project", "Project-only note (" + proj + ")", "Kept off the global map."},
			{"ignore", "Not how I think", ""}}, err
	case "new":
		o := []CardOption{{"global", "Add to the map: how I think", ""}, {"project", "Project-only (" + proj + ")", "Kept off the global map."}}
		if otherID != nil {
			l, err := labelOf(db, *otherID)
			if err != nil {
				return nil, err
			}
			o = append(o, CardOption{"merge", "Merge into “" + l + "”", ""})
		}
		return append(o, CardOption{"ignore", "Not how I think", ""}), nil
	case "shift":
		return []CardOption{{"evolve", "I changed my mind", "Newest view wins; history keeps the old one."},
			{"both", "Both true, in different contexts", ""}, {"ignore", "One-off, ignore", ""}}, nil
	case "tension":
		return []CardOption{{"confirm", "Real tension, show it on the map", ""}, {"dismiss", "Not a tension", ""}}, nil
	case "promote":
		return []CardOption{{"promote", "Promote to agent rules", "Files change only when you choose to write them."},
			{"later", "Not yet", ""}, {"never", "Never as a rule", ""}}, nil
	}
	return nil, fmt.Errorf("unknown card type %q", ctype)
}

type card struct {
	ID, RunID          int64
	Type               string
	Units              []int64
	ConceptID, OtherID *string
	Options            string
	Locked             bool
}

func loadCard(db q, id int64) (*card, error) {
	var c card
	var units string
	err := db.QueryRow("select id, run_id, type, unit_ids, concept_id, other_id, options, locked from cards where id = ?", id).
		Scan(&c.ID, &c.RunID, &c.Type, &units, &c.ConceptID, &c.OtherID, &c.Options, &c.Locked)
	if err != nil {
		return nil, err
	}
	return &c, json.Unmarshal([]byte(units), &c.Units)
}

func (c *card) hasOption(opt string) bool {
	var opts []CardOption
	return json.Unmarshal([]byte(c.Options), &opts) == nil && slices.ContainsFunc(opts, func(o CardOption) bool { return o.ID == opt })
}

type cardSpec struct {
	ctype                       string
	units                       []int64
	statement, recommended      string
	confidence                  float64
	conceptID, otherID, project *string
}

func newCard(db q, runID int64, s cardSpec) (int64, error) {
	opts, err := options(db, s.ctype, s.conceptID, s.otherID, s.project)
	if err != nil {
		return 0, err
	}
	optsJSON, _ := json.Marshal(opts)
	unitsJSON, _ := json.Marshal(s.units)
	res, err := db.Exec("insert into cards(run_id, type, unit_ids, concept_id, other_id, statement, options, recommended, confidence) values(?,?,?,?,?,?,?,?,?)",
		runID, s.ctype, string(unitsJSON), s.conceptID, s.otherID, s.statement, string(optsJSON), s.recommended, math.Round(s.confidence*100)/100)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	return id, reapply(db, id, s.recommended)
}

// reapply returns the card's rows to the state they had when it was created, then applies opt.
func reapply(db q, cardID int64, opt string) error {
	c, err := loadCard(db, cardID)
	if err != nil {
		return err
	}
	if err := reset(db, c); err != nil {
		return err
	}
	if c, err = loadCard(db, cardID); err != nil {
		return err
	}
	return applyOption(db, c, opt)
}

// in builds "?,?,?" and the args for an id list, with extra args first.
func in[T any](ids []T, first ...any) (string, []any) {
	args := append([]any{}, first...)
	for _, u := range ids {
		args = append(args, u)
	}
	return strings.TrimSuffix(strings.Repeat("?,", len(ids)), ","), args
}

func execAll(db q, stmts ...[]any) error {
	for _, s := range stmts {
		if _, err := db.Exec(s[0].(string), s[1:]...); err != nil {
			return err
		}
	}
	return nil
}

func stmt(query string, args ...any) []any { return append([]any{query}, args...) }

// reset returns the card's rows to the state they had when the card was created.
func reset(db q, c *card) error {
	ph, units := in(c.Units)
	_, withConcept := in(c.Units, c.ConceptID)
	switch c.Type {
	case "merge":
		s := [][]any{stmt("update units set concept_id = null, status = 'pending' where id in ("+ph+")", units...)}
		if deref(c.OtherID) != "" { // concept created by "keep separate"
			s = append(s, stmt("update concepts set status = 'rejected' where id = ?", c.OtherID))
		}
		return execAll(db, s...)
	case "new":
		return execAll(db, stmt("update concepts set status = 'active', scope = 'global' where id = ?", c.ConceptID),
			stmt("update units set concept_id = ?, status = 'attached' where id in ("+ph+")", withConcept...))
	case "shift":
		return execAll(db, stmt("update units set concept_id = ?, status = 'attached' where id in ("+ph+")", withConcept...),
			stmt("delete from shifts where unit_id in ("+ph+")", units...))
	case "tension":
		return execAll(db, stmt("delete from links where a = ? and b = ? and kind = 'tension'", c.ConceptID, c.OtherID))
	case "promote":
		return execAll(db, stmt("update concepts set promoted = 0 where id = ?", c.ConceptID))
	}
	return nil
}

func applyOption(db q, c *card, opt string) error {
	ph, units := in(c.Units)
	var s [][]any
	switch c.Type {
	case "merge":
		switch opt {
		case "merge":
			_, a := in(c.Units, c.ConceptID)
			s = append(s, stmt("update units set concept_id = ?, status = 'attached' where id in ("+ph+")", a...))
		case "new":
			newID := deref(c.OtherID)
			if newID == "" {
				var th string
				if err := db.QueryRow("select theme from concepts where id = ?", c.ConceptID).Scan(&th); err != nil {
					return err
				}
				var err error
				if newID, err = newConcept(db, c.RunID, c.Units, nil, th, "principle", "global", nil, "active"); err != nil {
					return err
				}
			}
			_, a := in(c.Units, newID)
			s = append(s, stmt("update concepts set status = 'active' where id = ?", newID),
				stmt("update cards set other_id = ? where id = ?", newID, c.ID),
				stmt("update units set concept_id = ?, status = 'attached' where id in ("+ph+")", a...))
		case "project", "ignore":
			st := "ignored"
			if opt == "project" {
				st = "project"
			}
			_, a := in(c.Units, st)
			s = append(s, stmt("update units set status = ? where id in ("+ph+")", a...))
		}
	case "new":
		switch opt {
		case "project":
			s = append(s, stmt("update concepts set scope = 'project' where id = ?", c.ConceptID))
		case "merge":
			_, a := in(c.Units, c.OtherID)
			s = append(s, stmt("update units set concept_id = ? where id in ("+ph+")", a...),
				stmt("update concepts set status = 'rejected' where id = ?", c.ConceptID))
		case "ignore":
			s = append(s, stmt("update concepts set status = 'rejected' where id = ?", c.ConceptID),
				stmt("update units set concept_id = null, status = 'ignored' where id in ("+ph+")", units...))
		}
	case "shift":
		switch opt {
		case "evolve":
			for _, u := range c.Units {
				s = append(s, stmt("insert or replace into shifts values(?, ?)", u, c.ConceptID))
			}
		case "ignore":
			s = append(s, stmt("update units set concept_id = null, status = 'ignored' where id in ("+ph+")", units...))
		}
	case "tension":
		if opt == "confirm" {
			s = append(s, stmt("insert or ignore into links values(?, ?, 'tension')", c.ConceptID, c.OtherID))
		}
	case "promote":
		v := map[string]int{"promote": 1, "never": -1}[opt]
		s = append(s, stmt("update concepts set promoted = ? where id = ?", v, c.ConceptID))
	}
	s = append(s, stmt("update cards set applied = ? where id = ?", opt, c.ID))
	return execAll(db, s...)
}

// Answer applies the owner's choice on an open card, replacing what was applied.
func (s *Store) Answer(cardID int64, option string) error {
	return s.inTx(func(tx *sql.Tx) error {
		c, err := loadCard(tx, cardID)
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%w: %d", ErrNoCard, cardID)
		} else if err != nil {
			return err
		}
		if c.Locked {
			return ErrLocked
		}
		if !c.hasOption(option) {
			return fmt.Errorf("%w %q", ErrBadOption, option)
		}
		if err := reapply(tx, cardID, option); err != nil {
			return err
		}
		if _, err := tx.Exec("update cards set answer = ? where id = ?", option, cardID); err != nil {
			return err
		}
		return indexConcepts(tx)
	})
}

// Accept records the recommendation as the answer on open cards (it is
// already applied, so nothing re-applies). undo clears exactly those
// confirmations again. It returns how many cards changed.
func (s *Store) Accept(ids []int64, undo bool) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	ph, args := in(ids)
	query := "update cards set answer = recommended where locked = 0 and answer is null and id in (" + ph + ")" // #nosec G202 -- only "?" placeholders are joined in; the values are bound.
	if undo {
		query = "update cards set answer = null where locked = 0 and answer = recommended and id in (" + ph + ")"
	}
	res, err := s.db.Exec(query, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func newConcept(db q, runID int64, unitIDs []int64, label *string, theme, kind, scope string, project *string, status string) (string, error) {
	var l string
	if label != nil {
		l = *label
	} else {
		if err := db.QueryRow("select statement from units where id = ?", unitIDs[0]).Scan(&l); err != nil {
			return "", err
		}
		l = head(l, 60)
	}
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	id := "c-" + hex.EncodeToString(b)
	_, err := db.Exec("insert into concepts(id, label, theme, kind, scope, project, status, created_run) values(?,?,?,?,?,?,?,?)",
		id, l, theme, kind, scope, project, status, runID)
	return id, err
}

// ------------------------------------------------------------------ judge

// Question is one choice question: Options maps an option id to its label, at most 10.
type Question struct {
	Instructions string
	Options      map[string]string
}

// Judge returns, per question name, the probability of each option id, and the model that answered.
type Judge func(ctx context.Context, statement string, questions map[string]Question) (probs map[string]map[string]float64, model string, err error)

// top is the most likely option and its probability.
func top(p map[string]float64) (best string, prob float64) {
	for k, v := range p {
		if v > prob || (v == prob && k < best) {
			best, prob = k, v
		}
	}
	return
}

var words = regexp.MustCompile(`[a-z0-9]+`)

// indexConcepts rebuilds the full-text index of active and held concepts: label plus the statements attached to it.
func indexConcepts(db q) error {
	return execAll(db, stmt("delete from concept_fts"),
		stmt(`insert into concept_fts(id, body) select c.id, c.label || ' ' || coalesce(group_concat(u.statement, ' '), '')
			from concepts c left join units u on u.concept_id = c.id and u.status in ('attached', 'held')
			where c.status in ('active', 'held') group by c.id`))
}

type candidate struct{ id, label, status string }

// shortlist returns the concepts that best share words with text, best
// first. held adds concepts still waiting for a second thought.
func shortlist(db q, text string, held bool) ([]candidate, error) {
	toks := words.FindAllString(strings.ToLower(text), -1)
	slices.Sort(toks)
	var terms []string
	for _, w := range slices.Compact(toks) {
		if len(w) >= 3 {
			terms = append(terms, `"`+w+`"`)
		}
	}
	if len(terms) == 0 {
		return nil, nil
	}
	statuses := "'active'"
	if held {
		statuses += ", 'held'"
	}
	rows, err := db.Query(`select c.id, c.label, c.status from concept_fts join concepts c on c.id = concept_fts.id
		where concept_fts match ? and c.status in (`+statuses+`) order by rank limit ?`, strings.Join(terms, " OR "), shortlistSize)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.id, &c.label, &c.status); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

type verdict struct {
	match, reverses, tension    candidate // id "" = none
	pMatch, pReverses, pTension float64
}

func ask(ctx context.Context, judge Judge, cands []candidate, statement string) (verdict, string, error) {
	var v verdict
	opts := map[string]string{"none": "None of these"}
	for i, c := range cands {
		opts[fmt.Sprintf("c%d", i)] = c.label
	}
	ans, model, err := judge(ctx, statement, map[string]Question{
		"match":    {"Which concept states the same idea as this statement, possibly in other words?", opts},
		"reverses": {"Which concept does this statement reverse, showing the person changed their mind about it?", opts},
		"tension":  {"Which concept does this statement pull against, so both cannot fully hold at once?", opts},
	})
	if err != nil {
		return v, "", err
	}
	pick := func(q string) (candidate, float64) {
		k, p := top(ans[q])
		var i int
		if _, err := fmt.Sscanf(k, "c%d", &i); err != nil || i < 0 || i >= len(cands) {
			return candidate{}, p
		}
		return cands[i], p
	}
	v.match, v.pMatch = pick("match")
	v.reverses, v.pReverses = pick("reverses")
	v.tension, v.pTension = pick("tension")
	return v, model, nil
}

// ------------------------------------------------------------------ apply

// ApplyRequest applies the planned batches of the open run. MatchCap caps the
// run's judge calls (0 allows none); a thought the cap leaves unjudged waits
// for the next run.
type ApplyRequest struct {
	RunID    int64
	Dir      string
	Judge    Judge
	MatchCap int
}

// ApplyResult counts what one Apply did. Done is set when the match cap
// ended the run, with Message saying how many thoughts wait.
type ApplyResult struct {
	RunID         int64    `json:"run_id"`
	Batches       int64    `json:"batches"`
	Prompts       int64    `json:"prompts"`
	Units         int64    `json:"units"`
	AutoAttached  int64    `json:"auto_attached"`
	Cards         int64    `json:"cards"`
	NoteDecisions int64    `json:"note_decisions"`
	Explained     int64    `json:"explained"`
	MatchCalls    int64    `json:"match_calls"`
	Failed        []string `json:"failed"`
	Done          bool     `json:"done"`
	Message       string   `json:"message,omitempty"`
}

var fences = regexp.MustCompile("(?s)```(?:json)?\\s*(.*?)```")

func stripFences(s string) string {
	if m := fences.FindStringSubmatch(s); m != nil {
		return m[1]
	}
	return s
}

// readBatch loads a planned batch's validated extraction output.
func readBatch(root *os.Root, d, bid string) (batchOut, error) {
	var out batchOut
	raw, err := readOutput(root, filepath.Join(d, bid+".out.json"))
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal([]byte(stripFences(string(raw))), &out); err != nil {
		return out, err
	}
	return out, validate(out)
}

func removeBatchFiles(root *os.Root, d, bid string) {
	_ = root.Remove(filepath.Join(d, bid+".json"))
	_ = root.Remove(filepath.Join(d, bid+".out.json"))
}

// maxOutputBytes bounds an output file: the run Thread wrote it.
const maxOutputBytes = 8 << 20

// readOutput reads an output file the run Thread wrote, inside root.
func readOutput(root *os.Root, path string) ([]byte, error) {
	f, err := root.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, maxOutputBytes+1))
	if err == nil && len(raw) > maxOutputBytes {
		err = fmt.Errorf("%s is larger than %d bytes", path, maxOutputBytes)
	}
	return raw, err
}

// Apply stores the outputs of the run's planned batches, then judges the
// queued thoughts one by one. No transaction is open during a judge call:
// each batch, and each judged thought, is written in its own short
// transaction, so the inbox stays readable and answerable meanwhile.
func (s *Store) Apply(ctx context.Context, req ApplyRequest) (*ApplyResult, error) {
	s.runMu.Lock()
	defer s.runMu.Unlock()
	runID := req.RunID
	if n, err := count(s.db, "select count(*) from runs where id = ? and status = 'open'", runID); err != nil {
		return nil, err
	} else if n == 0 {
		return nil, fmt.Errorf("run %d is not open", runID)
	}
	if req.Judge == nil {
		return nil, errors.New("apply: no judge")
	}
	root, err := os.OpenRoot(req.Dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	d := runDir(runID)
	type batch struct {
		id, kind string
		ids      []string
	}
	var planned []batch
	rows, err := s.db.Query("select id, prompt_ids, kind from batches where run_id = ? and status = 'planned' order by id", runID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var b batch
		var ids string
		if err := rows.Scan(&b.id, &ids, &b.kind); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if err := json.Unmarshal([]byte(ids), &b.ids); err != nil {
			_ = rows.Close()
			return nil, err
		}
		planned = append(planned, b)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	res := &ApplyResult{RunID: runID, Failed: []string{}}
	fail := func(bid string) error {
		res.Failed = append(res.Failed, bid)
		_, err := s.db.Exec("update batches set status = 'failed' where id = ?", bid)
		return err
	}
	for _, b := range planned {
		if b.kind == "explain" {
			out, err := readExplain(root, d, b.id)
			if err != nil {
				if err := fail(b.id); err != nil {
					return nil, err
				}
				continue
			}
			err = s.inTx(func(tx *sql.Tx) error {
				n, err := applyExplain(tx, b.ids, out)
				res.Explained += n
				if err != nil {
					return err
				}
				_, err = tx.Exec("update batches set status = 'applied' where id = ?", b.id)
				return err
			})
			if err != nil {
				return nil, err
			}
			removeBatchFiles(root, d, b.id)
			res.Batches++
			continue
		}
		out, err := readBatch(root, d, b.id)
		if err != nil {
			if err := fail(b.id); err != nil {
				return nil, err
			}
			continue
		}
		if err := s.inTx(func(tx *sql.Tx) error { return storeBatch(tx, runID, b.id, b.ids, out, res) }); err != nil {
			return nil, err
		}
		removeBatchFiles(root, d, b.id)
		res.Batches++
	}

	if err := s.inTx(func(tx *sql.Tx) error { return indexConcepts(tx) }); err != nil {
		return nil, err
	}
	capped, err := s.judgeQueued(ctx, req, res)
	if err != nil {
		return nil, err
	}
	err = s.inTx(func(tx *sql.Tx) error {
		n, err := promotions(tx, runID)
		if err != nil {
			return err
		}
		res.Cards += n
		_, err = tx.Exec("update runs set cards = cards + ? where id = ?", n, runID)
		return err
	})
	if err != nil {
		return nil, err
	}
	if capped {
		if res.Message, err = s.finish(req.Dir, runID); err != nil {
			return nil, err
		}
		res.Done = true
	}
	return res, nil
}

// storeBatch queues one batch's thought units for judging, applies its note
// decisions and marks its prompts processed.
func storeBatch(tx *sql.Tx, runID int64, bid string, ids []string, out batchOut, res *ApplyResult) error {
	type pr struct {
		text    string
		project *string
	}
	prompts := map[string]pr{}
	ph, args := in(ids)
	rows, err := tx.Query("select id, text, project from prompts where id in ("+ph+")", args...) // #nosec G202 -- only "?" placeholders are joined in; the values are bound.
	if err != nil {
		return err
	}
	for rows.Next() {
		var id string
		var p pr
		if err := rows.Scan(&id, &p.text, &p.project); err != nil {
			_ = rows.Close()
			return err
		}
		prompts[id] = p
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, u := range *out.Units {
		p, ok := prompts[*u.PromptID]
		if !ok {
			continue
		}
		if !strings.Contains(norm(p.text), norm(*u.Quote)) { // never show a quote the owner didn't type
			u.Quote = new(head(p.text, 200))
		}
		if _, err := tx.Exec("insert into units(prompt_id, run_id, statement, kind, quote, theme, scope, label, status) values(?,?,?,?,?,?,?,?, 'queued')",
			u.PromptID, runID, u.Statement, u.Kind, u.Quote, u.Theme, u.Scope, u.NewLabel); err != nil {
			return err
		}
		res.Units++
	}
	n, err := applyNoteDecisions(tx, func(id string) bool { _, ok := prompts[id]; return ok }, out.CardDecisions)
	if err != nil {
		return err
	}
	res.NoteDecisions += n
	for id := range prompts {
		if _, err := tx.Exec("update prompts set run_id = ? where id = ?", runID, id); err != nil {
			return err
		}
		res.Prompts++
	}
	_, err = tx.Exec("update batches set status = 'applied' where id = ?", bid)
	return err
}

type queuedUnit struct {
	id                                      int64
	promptID, statement, kind, theme, scope string
	label, project                          *string
}

// judgeQueued judges queued thoughts, oldest first, until none is left or the
// run's match cap is reached; it reports whether the cap stopped it. A
// thought's verdict and the call that produced it are written in one
// transaction, so a thought is judged at most once.
func (s *Store) judgeQueued(ctx context.Context, req ApplyRequest, res *ApplyResult) (capped bool, err error) {
	for {
		var u queuedUnit
		err := s.db.QueryRow(`select u.id, u.prompt_id, u.statement, u.kind, u.theme, u.scope, u.label, p.project
			from units u join prompts p on p.id = u.prompt_id where u.status = 'queued' order by u.id limit 1`).
			Scan(&u.id, &u.promptID, &u.statement, &u.kind, &u.theme, &u.scope, &u.label, &u.project)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		} else if err != nil {
			return false, err
		}
		cands, err := shortlist(s.db, u.statement+" "+deref(u.label), true)
		if err != nil {
			return false, err
		}
		var v verdict
		model, called := "", len(cands) > 0
		if called { // no candidates, no call
			calls, err := count(s.db, "select match_calls from runs where id = ?", req.RunID)
			if err != nil {
				return false, err
			}
			if calls >= req.MatchCap {
				return true, nil
			}
			if v, model, err = ask(ctx, req.Judge, cands, u.statement); err != nil {
				return false, err
			}
		}
		err = s.inTx(func(tx *sql.Tx) error {
			if called {
				if _, err := tx.Exec("update runs set match_calls = match_calls + 1, match_model = coalesce(nullif(?, ''), match_model) where id = ?", model, req.RunID); err != nil {
					return err
				}
				res.MatchCalls++
			}
			return place(tx, req.RunID, u, v, res)
		})
		if err != nil {
			return false, err
		}
	}
}

// place files one judged thought: attached, held, or on a new card.
func place(tx *sql.Tx, runID int64, u queuedUnit, v verdict, res *ApplyResult) error {
	attach := func(conceptID string) error {
		_, err := tx.Exec("update units set concept_id = ?, status = 'attached' where id = ?", conceptID, u.id)
		return err
	}
	// a concept held for a second thought is no side of a shift or tension yet
	if v.reverses.status == "held" {
		v.reverses = candidate{}
	}
	if v.tension.status == "held" {
		v.tension = candidate{}
	}
	var spec *cardSpec
	cards := int64(0)
	switch {
	case v.reverses.id != "" && v.pReverses >= relationAt && !(v.reverses.id == v.match.id && v.pMatch >= suggestAt): // can't reverse what it restates
		spec = &cardSpec{"shift", []int64{u.id}, u.statement, "evolve", v.pReverses, &v.reverses.id, nil, nil}
	case v.match.status == "held" && v.pMatch >= suggestAt:
		if err := release(tx, runID, v.match.id, u); err != nil {
			return err
		}
		cards++
	case v.match.id != "" && v.pMatch >= suggestAt && v.tension.id != "" && v.tension.id != v.match.id && v.pTension >= relationAt:
		if err := attach(v.match.id); err != nil {
			return err
		}
		spec = &cardSpec{"tension", []int64{u.id}, u.statement, "confirm", v.pTension, &v.match.id, &v.tension.id, nil}
	case v.match.id != "" && v.pMatch >= attachAt:
		if err := attach(v.match.id); err != nil {
			return err
		}
		res.AutoAttached++
		if _, err := tx.Exec("update runs set auto_applied = auto_applied + 1 where id = ?", runID); err != nil {
			return err
		}
	case v.match.id != "" && v.pMatch >= suggestAt:
		spec = &cardSpec{"merge", []int64{u.id}, u.statement, "merge", v.pMatch, &v.match.id, nil, u.project}
	default:
		label := head(u.statement, 60)
		if deref(u.label) != "" {
			label = head(*u.label, 60)
		}
		_, isNote := noteCard(u.promptID) // a note is deliberate: never held
		status := "held"
		if isNote {
			status = "active"
		}
		cid, err := newConcept(tx, runID, []int64{u.id}, &label, u.theme, u.kind, "global", u.project, status)
		if err != nil {
			return err
		}
		if _, err := tx.Exec("insert into concept_fts(id, body) values(?, ?)", cid, label+" "+u.statement); err != nil {
			return err
		}
		var near *string
		if v.match.id != "" && v.match.status != "held" { // the judge's best pick, too weak to merge: offered as "merge into" on the card
			near = &v.match.id
		}
		if isNote {
			rec := "global"
			if u.scope == "project" {
				rec = "project"
			}
			spec = &cardSpec{"new", []int64{u.id}, u.statement, rec, 0.7, &cid, near, u.project}
		} else {
			if _, err := tx.Exec("update concepts set near = ? where id = ?", near, cid); err != nil {
				return err
			}
			if _, err := tx.Exec("update units set concept_id = ?, status = 'held' where id = ?", cid, u.id); err != nil {
				return err
			}
		}
	}
	if spec != nil {
		if _, err := newCard(tx, runID, *spec); err != nil {
			return err
		}
		cards++
	}
	if tx.QueryRow("select 1 from units where id = ? and status = 'queued'", u.id).Scan(new(int)) == nil {
		// a card left the thought unfiled (it reset it); mark it so it is never judged again
		if _, err := tx.Exec("update units set status = 'pending' where id = ?", u.id); err != nil {
			return err
		}
	}
	res.Cards += cards
	_, err := tx.Exec("update runs set cards = cards + ? where id = ?", cards, runID)
	return err
}

// release turns a held concept into a normal new concept once a second
// thought matches it: both thoughts, one new card.
func release(tx *sql.Tx, runID int64, conceptID string, u queuedUnit) error {
	var lead struct {
		id                int64
		statement, scope  string
		project, nearByID *string
	}
	err := tx.QueryRow(`select u.id, u.statement, u.scope, p.project, c.near from units u join prompts p on p.id = u.prompt_id
		join concepts c on c.id = u.concept_id where u.concept_id = ? and u.status = 'held' order by u.id limit 1`, conceptID).
		Scan(&lead.id, &lead.statement, &lead.scope, &lead.project, &lead.nearByID)
	if err != nil {
		return err
	}
	if lead.nearByID != nil { // the weak match may have gone since
		if st, err := strs(tx, "select status from concepts where id = ?", *lead.nearByID); err != nil {
			return err
		} else if len(st) == 0 || st[0] != "active" {
			lead.nearByID = nil
		}
	}
	if _, err := tx.Exec("update concepts set status = 'active', near = null where id = ?", conceptID); err != nil {
		return err
	}
	rec := "global" // most common scope, first seen wins ties: with two thoughts, the first
	if lead.scope == "project" {
		rec = "project"
	}
	_, err = newCard(tx, runID, cardSpec{"new", []int64{lead.id, u.id}, lead.statement, rec, 0.8, &conceptID, lead.nearByID, lead.project})
	return err
}

// promotions proposes a rule for concepts with enough evidence from at least 2 Threads.
func promotions(db q, runID int64) (int64, error) {
	type row struct {
		id, label string
		n         int
	}
	var rs []row
	rows, err := db.Query(`select c.id, c.label, count(u.id) n, count(distinct p.thread_id) threads from concepts c
        join units u on u.concept_id = c.id and u.status = 'attached' join prompts p on p.id = u.prompt_id
        where c.status = 'active' and c.scope = 'global' and c.promoted = 0
          and c.id not in (select concept_id from cards where type = 'promote')
        group by c.id having n >= ? and threads >= 2`, promoteMin)
	if err != nil {
		return 0, err
	}
	for rows.Next() {
		var r row
		var threads int
		if err := rows.Scan(&r.id, &r.label, &r.n, &threads); err != nil {
			_ = rows.Close()
			return 0, err
		}
		rs = append(rs, r)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, r := range rs {
		ids, err := strs(db, "select id from units where concept_id = ? and status = 'attached' limit 50", r.id)
		if err != nil {
			return 0, err
		}
		units := make([]int64, len(ids))
		for i, s := range ids {
			units[i], _ = strconv.ParseInt(s, 10, 64)
		}
		rec, conf := "later", 0.65
		if r.n >= 2*promoteMin {
			rec, conf = "promote", 0.9
		}
		if _, err := newCard(db, runID, cardSpec{"promote", units, r.label, rec, conf, new(r.id), nil, nil}); err != nil {
			return 0, err
		}
	}
	return int64(len(rs)), nil
}
