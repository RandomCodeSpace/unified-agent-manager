package mindmap

// Read models for the web UI. JSON names are the snake_case wire contract.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"
	"time"
)

// Evidence is one verbatim prompt fragment that supports a concept.
type Evidence struct {
	Quote    string  `json:"quote"`
	Date     string  `json:"date"`
	Agent    string  `json:"agent"`
	Project  *string `json:"project,omitempty"`
	ThreadID string  `json:"thread_id"`
}

// EvolutionStep is a concept's first statement or a change of mind about it.
type EvolutionStep struct {
	Date  string `json:"date"`
	Text  string `json:"text"`
	Shift bool   `json:"shift,omitempty"`
}

// Concept is one node of the map.
type Concept struct {
	ID            string          `json:"id"`
	Label         string          `json:"label"`
	Theme         string          `json:"theme"`
	Kind          string          `json:"kind"`
	Scope         string          `json:"scope"`
	Project       *string         `json:"project,omitempty"`
	Weight        int             `json:"weight"` // 1..5
	FirstSeen     string          `json:"first_seen"`
	LastSeen      string          `json:"last_seen"`
	EvidenceCount int             `json:"evidence_count"`
	Evolution     []EvolutionStep `json:"evolution"`
	Evidence      []Evidence      `json:"evidence"` // newest 5
	Promoted      bool            `json:"promoted,omitempty"`
}

// Link joins two concepts: "related" or "tension".
type Link struct {
	A    string `json:"a"`
	B    string `json:"b"`
	Kind string `json:"kind"`
}

// Theme groups concepts.
type Theme struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Motes are every attached thought, as parallel arrays: concept index and
// days since Range.Start.
type Motes struct {
	Concept []int `json:"concept"`
	Day     []int `json:"day"`
}

// Range is the map's date span.
type Range struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

// Graph is the whole global map.
type Graph struct {
	Themes   []Theme   `json:"themes"`
	Concepts []Concept `json:"concepts"`
	Links    []Link    `json:"links"`
	Motes    Motes     `json:"motes"`
	Range    Range     `json:"range"`
}

// evidenceCols must match scanEvidence; units u join prompts p.
const evidenceCols = "u.quote, substr(p.ts, 1, 10), p.agent, p.project, p.thread_id"

func scanEvidence(rows *sql.Rows, extra ...any) (Evidence, error) {
	var e Evidence
	return e, rows.Scan(append([]any{&e.Quote, &e.Date, &e.Agent, &e.Project, &e.ThreadID}, extra...)...)
}

// Graph returns the global map: active global concepts with attached thoughts.
func (s *Store) Graph() (Graph, error) {
	g := Graph{Themes: themes, Concepts: []Concept{}, Links: []Link{}, Motes: Motes{Concept: []int{}, Day: []int{}}}
	today := time.Now().UTC().Format(time.DateOnly)
	g.Range = Range{today, today}

	rows, err := s.db.Query(`select c.id, c.label, c.theme, c.kind, c.scope, c.project, c.promoted = 1 from concepts c
		where c.status = 'active' and c.scope = 'global'
		  and exists(select 1 from units u where u.concept_id = c.id and u.status = 'attached') order by c.id`)
	if err != nil {
		return g, err
	}
	idx := map[string]int{}
	for rows.Next() {
		c := Concept{Evolution: []EvolutionStep{}, Evidence: []Evidence{}}
		if err := rows.Scan(&c.ID, &c.Label, &c.Theme, &c.Kind, &c.Scope, &c.Project, &c.Promoted); err != nil {
			_ = rows.Close()
			return g, err
		}
		idx[c.ID] = len(g.Concepts)
		g.Concepts = append(g.Concepts, c)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return g, err
	}

	shifted := map[int64]string{}
	rows, err = s.db.Query("select unit_id, concept_id from shifts")
	if err != nil {
		return g, err
	}
	for rows.Next() {
		var u int64
		var c string
		if err := rows.Scan(&u, &c); err != nil {
			_ = rows.Close()
			return g, err
		}
		shifted[u] = c
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return g, err
	}

	// Attached units oldest first: one pass fills counts, dates, evolution, evidence and motes.
	rows, err = s.db.Query(`select ` + evidenceCols + `, u.id, u.concept_id, u.statement from units u join prompts p on p.id = u.prompt_id
		where u.status = 'attached' and u.concept_id is not null order by p.ts, u.id`)
	if err != nil {
		return g, err
	}
	threads := map[string]map[int]bool{} // thread -> concept indexes
	var dates []string
	for rows.Next() {
		var uid int64
		var cid, statement string
		e, err := scanEvidence(rows, &uid, &cid, &statement)
		if err != nil {
			_ = rows.Close()
			return g, err
		}
		i, ok := idx[cid]
		if !ok {
			continue
		}
		c := &g.Concepts[i]
		if c.EvidenceCount == 0 {
			c.FirstSeen = e.Date
			c.Evolution = append(c.Evolution, EvolutionStep{e.Date, statement, shifted[uid] == cid})
		} else if shifted[uid] == cid {
			c.Evolution = append(c.Evolution, EvolutionStep{e.Date, statement, true})
		}
		c.LastSeen = e.Date
		c.EvidenceCount++
		c.Evidence = append(c.Evidence, e)
		if threads[e.ThreadID] == nil {
			threads[e.ThreadID] = map[int]bool{}
		}
		threads[e.ThreadID][i] = true
		g.Motes.Concept = append(g.Motes.Concept, i)
		dates = append(dates, e.Date)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return g, err
	}

	if len(dates) > 0 {
		g.Range.Start = slices.Min(dates)
	}
	start, _ := time.Parse(time.DateOnly, g.Range.Start)
	for _, d := range dates {
		t, _ := time.Parse(time.DateOnly, d)
		g.Motes.Day = append(g.Motes.Day, max(0, int(t.Sub(start).Hours()/24)))
	}
	maxN := 0
	for _, c := range g.Concepts {
		maxN = max(maxN, c.EvidenceCount)
	}
	for i := range g.Concepts {
		c := &g.Concepts[i]
		c.Weight = 1
		if maxN > 1 {
			c.Weight = 1 + int(math.Round(4*math.Log(float64(c.EvidenceCount))/math.Log(float64(maxN))))
		}
		slices.Reverse(c.Evidence)
		c.Evidence = c.Evidence[:min(5, len(c.Evidence))]
	}

	rows, err = s.db.Query("select a, b from links where kind = 'tension' order by a, b")
	if err != nil {
		return g, err
	}
	for rows.Next() {
		var l Link
		if err := rows.Scan(&l.A, &l.B); err != nil {
			_ = rows.Close()
			return g, err
		}
		if _, ok := idx[l.A]; ok {
			if _, ok := idx[l.B]; ok {
				l.Kind = "tension"
				g.Links = append(g.Links, l)
			}
		}
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return g, err
	}

	// related: concepts whose units share >= 2 threads, top 3 per concept by shared-thread count
	shared := map[[2]int]int{}
	for _, cs := range threads {
		for a := range cs {
			for b := range cs {
				if a < b {
					shared[[2]int{a, b}]++
				}
			}
		}
	}
	type pair struct {
		k [2]int
		n int
	}
	per := map[int][]pair{}
	for k, n := range shared {
		if n >= 2 {
			per[k[0]] = append(per[k[0]], pair{k, n})
			per[k[1]] = append(per[k[1]], pair{k, n})
		}
	}
	keep := map[[2]int]bool{}
	for _, ps := range per {
		slices.SortFunc(ps, func(x, y pair) int {
			if x.n != y.n {
				return y.n - x.n
			}
			return slices.Compare(x.k[:], y.k[:])
		})
		for _, p := range ps[:min(3, len(ps))] {
			keep[p.k] = true
		}
	}
	var related [][2]int
	for k := range keep {
		related = append(related, k)
	}
	slices.SortFunc(related, func(x, y [2]int) int { return slices.Compare(x[:], y[:]) })
	for _, k := range related {
		g.Links = append(g.Links, Link{g.Concepts[k[0]].ID, g.Concepts[k[1]].ID, "related"})
	}
	return g, nil
}

// Evidence returns every attached thought of a concept, newest first. An
// unknown concept returns an empty list.
func (s *Store) Evidence(conceptID string) ([]Evidence, error) {
	return conceptEvidence(s.db, conceptID)
}

func conceptEvidence(db q, id string) ([]Evidence, error) {
	rows, err := db.Query(`select `+evidenceCols+` from units u join prompts p on p.id = u.prompt_id
		where u.concept_id = ? and u.status = 'attached' order by p.ts desc, u.id desc`, id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Evidence{}
	for rows.Next() {
		e, err := scanEvidence(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// Suggestion is the concept a merge card proposes.
type Suggestion struct {
	ConceptID  string  `json:"concept_id"`
	Similarity float64 `json:"similarity"`
}

// Explanation is the run model's account of a shift or tension card.
type Explanation struct {
	WhatHappened string `json:"what_happened"`
	Decide       string `json:"decide"`
}

// Side is a concept in the owner's words: its label and their most recent quotes for it.
type Side struct {
	ConceptID     string     `json:"concept_id"`
	Label         string     `json:"label"`
	EvidenceCount int        `json:"evidence_count"`
	Evidence      []Evidence `json:"evidence"` // newest first, at most 3, without the card's own thought
}

// InboxCard is one open single-choice card. Its recommended option is
// applied as soon as the card exists; Answer overrides it until the next run
// locks the card.
type InboxCard struct {
	ID            string       `json:"id"`
	Type          string       `json:"type"` // new | merge | shift | tension | promote
	Statement     string       `json:"statement"`
	Kind          string       `json:"kind"`
	Evidence      Evidence     `json:"evidence"`
	Context       *string      `json:"context,omitempty"`
	Suggested     *Suggestion  `json:"suggested,omitempty"`
	ConflictsWith *string      `json:"conflicts_with,omitempty"`
	Group         string       `json:"group"` // Thread title
	Options       []CardOption `json:"options"`
	Recommended   string       `json:"recommended"`
	Confidence    float64      `json:"confidence"`
	Answer        *string      `json:"answer,omitempty"`
	Explanation   *Explanation `json:"explanation,omitempty"`
	Previous      *Side        `json:"previous,omitempty"` // shift: the view this one replaces
	Sides         []Side       `json:"sides,omitempty"`    // tension: the two views that pull against each other
	Note          *string      `json:"note,omitempty"`
	NoteStatus    *string      `json:"note_status,omitempty"` // queued until a run reads it, then reviewed
}

// cardSide loads a side; onlyEarlier keeps quotes older than the card's own thought (a shift's "before").
func cardSide(db q, conceptID *string, exclude []int64, onlyEarlier bool) (*Side, error) {
	if conceptID == nil {
		return nil, nil
	}
	s := &Side{ConceptID: *conceptID, Evidence: []Evidence{}}
	err := db.QueryRow("select label from concepts where id = ?", *conceptID).Scan(&s.Label)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	ph, args := in(exclude, *conceptID)
	notIn := ""
	if len(exclude) > 0 {
		notIn = " and u.id not in (" + ph + ")"
		if onlyEarlier {
			notIn += " and p.ts < (select min(p2.ts) from units u2 join prompts p2 on p2.id = u2.prompt_id where u2.id in (" + ph + "))"
			_, more := in(exclude)
			args = append(args, more...)
		}
	}
	rows, err := db.Query(`select `+evidenceCols+` from units u join prompts p on p.id = u.prompt_id
		where u.concept_id = ? and u.status = 'attached'`+notIn+` order by p.ts desc, u.id desc`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		e, err := scanEvidence(rows)
		if err != nil {
			return nil, err
		}
		if s.EvidenceCount++; len(s.Evidence) < 3 {
			s.Evidence = append(s.Evidence, e)
		}
	}
	return s, rows.Err()
}

// Inbox returns the open cards, newest first.
func (s *Store) Inbox() ([]InboxCard, error) {
	type row struct {
		c                  InboxCard
		units              string
		conceptID, otherID *string
	}
	var cs []row
	rows, err := s.db.Query(`select id, type, statement, options, recommended, confidence, answer, unit_ids, concept_id, other_id, note, explanation,
		  case when note is null then null
		    when exists(select 1 from prompts where id like 'note:' || cards.id || ':%' and run_id is null) then 'queued'
		    else 'reviewed' end
		from cards where locked = 0 order by id desc`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var r row
		var id int64
		var opts string
		var exp *string
		if err := rows.Scan(&id, &r.c.Type, &r.c.Statement, &opts, &r.c.Recommended, &r.c.Confidence, &r.c.Answer, &r.units, &r.conceptID, &r.otherID, &r.c.Note, &exp, &r.c.NoteStatus); err != nil {
			_ = rows.Close()
			return nil, err
		}
		r.c.ID = strconv.FormatInt(id, 10)
		if err := json.Unmarshal([]byte(opts), &r.c.Options); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if exp != nil {
			r.c.Explanation = &Explanation{}
			if err := json.Unmarshal([]byte(*exp), r.c.Explanation); err != nil {
				_ = rows.Close()
				return nil, err
			}
		}
		cs = append(cs, r)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := []InboxCard{}
	for _, r := range cs { // the single pooled connection is free again: per-card queries can run
		c := r.c
		var units []int64
		if err := json.Unmarshal([]byte(r.units), &units); err != nil {
			return nil, err
		}
		switch c.Type {
		case "merge":
			c.Suggested = &Suggestion{deref(r.conceptID), c.Confidence}
		case "shift":
			c.ConflictsWith = r.conceptID
			prev, err := cardSide(s.db, r.conceptID, units, true)
			if err != nil {
				return nil, err
			}
			c.Previous = prev
		case "tension":
			c.ConflictsWith = r.otherID
			for _, id := range []*string{r.conceptID, r.otherID} {
				sd, err := cardSide(s.db, id, units, false)
				if err != nil {
					return nil, err
				}
				if sd != nil {
					c.Sides = append(c.Sides, *sd)
				}
			}
		case "promote":
			if err := s.db.QueryRow("select kind from concepts where id = ?", r.conceptID).Scan(&c.Kind); err != nil {
				return nil, err
			}
		}
		if len(units) > 0 {
			ph, args := in(units)
			rows, err := s.db.Query(`select `+evidenceCols+`, u.id, u.kind, p.context,
				coalesce(nullif(p.thread_title, ''), nullif(p.project, ''), 'Untitled')
				from units u join prompts p on p.id = u.prompt_id where u.id in (`+ph+`) order by p.ts, u.id`, args...) // #nosec G202 -- only "?" placeholders are joined in; the values are bound.
			if err != nil {
				return nil, err
			}
			for rows.Next() { // oldest first, so the last row is the most recent
				var uid int64
				var kind string
				e, err := scanEvidence(rows, &uid, &kind, &c.Context, &c.Group)
				if err != nil {
					_ = rows.Close()
					return nil, err
				}
				if uid == units[0] && c.Type != "promote" {
					c.Kind = kind
				}
				c.Evidence = e
			}
			_ = rows.Close()
			if err := rows.Err(); err != nil {
				return nil, err
			}
		}
		if c.Group == "" {
			c.Group = "Untitled"
		}
		out = append(out, c)
	}
	return out, nil
}

// RunRecord is one run as the Runs list shows it.
type RunRecord struct {
	ID          int64  `json:"id"`
	Date        string `json:"date"`
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	MatchModel  string `json:"match_model"`
	ThreadID    string `json:"thread_id"`
	Prompts     int    `json:"prompts"`
	Calls       int    `json:"calls"`
	MatchCalls  int    `json:"match_calls"`
	Cards       int    `json:"cards"`
	AutoApplied int    `json:"auto_applied"`
	Status      string `json:"status"` // open | complete | partial
}

const runCols = `id, started, coalesce(provider, ''), coalesce(model, ''), coalesce(match_model, ''), coalesce(thread_id, ''),
	prompts, calls, match_calls, cards, auto_applied, status`

func scanRun(sc interface{ Scan(...any) error }) (RunRecord, error) {
	var r RunRecord
	return r, sc.Scan(&r.ID, &r.Date, &r.Provider, &r.Model, &r.MatchModel, &r.ThreadID, &r.Prompts, &r.Calls, &r.MatchCalls, &r.Cards, &r.AutoApplied, &r.Status)
}

// Runs lists every run, newest first.
func (s *Store) Runs() ([]RunRecord, error) {
	rows, err := s.db.Query("select " + runCols + " from runs order by id desc")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []RunRecord{}
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// OpenRun returns the open run, or nil when there is none.
func (s *Store) OpenRun() (*RunRecord, error) {
	r, err := scanRun(s.db.QueryRow("select " + runCols + " from runs where status = 'open'"))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// ActivityWeek is how many prompts the owner typed in the week starting Monday Week.
type ActivityWeek struct {
	Week    string `json:"week"`
	Prompts int    `json:"prompts"`
}

// Activity counts typed prompts per week, oldest first; notes don't count.
func (s *Store) Activity() ([]ActivityWeek, error) {
	rows, err := s.db.Query(`select date(ts, '-6 days', 'weekday 1') w, count(*) from prompts
		where date(ts) is not null and id not like 'note:%' group by w order by w`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []ActivityWeek{}
	for rows.Next() {
		var w ActivityWeek
		if err := rows.Scan(&w.Week, &w.Prompts); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// AskHit is one concept matching a search, Rank 0 best.
type AskHit struct {
	ConceptID string `json:"concept_id"`
	Rank      int    `json:"rank"`
}

// AskResult is the concepts that best share words with a question.
type AskResult struct {
	Results []AskHit `json:"results"`
}

// Ask finds the map's concepts that best share words with q; no model is involved.
func (s *Store) Ask(q string) (AskResult, error) {
	out := AskResult{Results: []AskHit{}}
	cands, err := shortlist(s.db, q, false)
	for i, c := range cands {
		out.Results = append(out.Results, AskHit{c.id, i})
	}
	return out, err
}

// PromotedConcept is a concept promoted to an agent rule, with the rule sentence.
type PromotedConcept struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

// Promoted lists promoted global concepts; each rule is the newest attached
// statement, else the label, on one line.
func (s *Store) Promoted() ([]PromotedConcept, error) {
	rows, err := s.db.Query(`select c.id, coalesce((
		select u.statement from units u join prompts p on p.id = u.prompt_id
		where u.concept_id = c.id and u.status = 'attached' order by p.ts desc, u.id desc limit 1
	), c.label)
	from concepts c where c.status = 'active' and c.scope = 'global' and c.promoted = 1
	order by c.label, c.id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []PromotedConcept{}
	for rows.Next() {
		var p PromotedConcept
		if err := rows.Scan(&p.ID, &p.Text); err != nil {
			return nil, err
		}
		p.Text = collapse(p.Text)
		out = append(out, p)
	}
	return out, rows.Err()
}
