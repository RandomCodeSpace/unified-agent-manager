package mindmap

// Explain step: the run's own model rewrites each shift / tension card as a
// plain account of what happened, using the owner's prompts and the agent
// messages they answered. The judge only scores; it cannot explain.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

const explainMax = 40 // cards per explain batch

const explainInstructions = `You help a person review cards about how they think, built from prompts they typed to AI coding agents.
Each card says their view seems to have changed ("shift") or that two of their views pull against each other ("tension").
For each card you get the new thought with the prompt they typed and the agent message it answered, plus the earlier
view (shift) or the two conflicting views (tension), each with prompts they typed, dates and context.

Write for that person, in second person and plain words:
- what_happened: 2-3 sentences. What they said before and in what situation, what they said now and in what situation,
  and what seems to drive the difference: a different project, a new constraint, a real change of mind, or just another
  angle on the same idea. Quote at most a few words; never restate whole prompts. Use only the material given.
- decide: one short question they are really answering, in their own terms.
- recommend: the option id that fits best, or null to keep the applied one. If it is not really a change of mind or a
  conflict, say so in what_happened and recommend "both" or "ignore" (shift) or "dismiss" (tension).
Write only JSON that matches output_schema. No prose, no markdown fences.`

const explainSchema = `{"properties": {"batch_id": {"type": "string"}, "explanations": {"items": {"properties": {"card_id": {"type": "string"}, "what_happened": {"maxLength": 600, "type": "string"}, "decide": {"maxLength": 200, "type": "string"}, "recommend": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": null}}, "required": ["card_id", "what_happened", "decide"], "type": "object"}, "type": "array"}}, "required": ["batch_id", "explanations"], "type": "object"}`

type explainSaid struct {
	Thought string  `json:"thought"`           // the extracted statement
	Prompt  string  `json:"prompt"`            // what they typed (start)
	Context *string `json:"context,omitempty"` // the agent message it answered (end)
	Date    string  `json:"date"`
	Project *string `json:"project,omitempty"`
}

type explainView struct {
	Label string        `json:"label"`
	Said  []explainSaid `json:"said"` // newest first
}

type explainItem struct {
	CardID  string        `json:"card_id"`
	Type    string        `json:"type"`
	Now     []explainSaid `json:"now"`
	Before  *explainView  `json:"before,omitempty"` // shift
	Views   []explainView `json:"views,omitempty"`  // tension
	Options []CardOption  `json:"options"`
	Applied string        `json:"applied"`
}

// explainPending lists open shift / tension cards without an explanation.
// Each card gets one attempt per run, whatever the outcome: explain batches
// sit outside the budget, so a card the model skips must not be re-queued in
// a loop.
func explainPending(db q, runID int64) ([]int64, error) {
	ids, err := strs(db, `select id from cards where type in ('shift', 'tension') and explanation is null and locked = 0
		and cast(id as text) not in (select j.value from batches b, json_each(b.prompt_ids) j where b.run_id = ? and b.kind = 'explain')
		order by id limit ?`, runID, explainMax)
	out := make([]int64, len(ids))
	for i, s := range ids {
		out[i], _ = strconv.ParseInt(s, 10, 64)
	}
	return out, err
}

// said returns what the owner said for the matching units, newest first, at most 3.
func said(db q, where string, args ...any) ([]explainSaid, error) {
	rows, err := db.Query(`select u.statement, p.text, p.context, p.ts, p.project from units u join prompts p on p.id = u.prompt_id
		where `+where+` order by p.ts desc, u.id desc limit 3`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []explainSaid{}
	for rows.Next() {
		var s explainSaid
		if err := rows.Scan(&s.Thought, &s.Prompt, &s.Context, &s.Date, &s.Project); err != nil {
			return nil, err
		}
		s.Prompt = head(s.Prompt, 600)
		if s.Context != nil {
			s.Context = new(tail(*s.Context, contextChars))
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func loadView(db q, conceptID *string, units []int64, before string) (*explainView, error) {
	if conceptID == nil {
		return nil, nil
	}
	v := &explainView{}
	if err := db.QueryRow("select label from concepts where id = ?", *conceptID).Scan(&v.Label); errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	ph, args := in(units, *conceptID)
	where := "u.concept_id = ? and u.status = 'attached'"
	if len(units) > 0 {
		where += " and u.id not in (" + ph + ")"
	}
	if before != "" {
		where += " and p.ts < ?"
		args = append(args, before)
	}
	var err error
	v.Said, err = said(db, where, args...)
	return v, err
}

// writeExplainBatch writes one explain batch for the given cards into d and records it as planned.
func writeExplainBatch(tx q, root *os.Root, d string, runID int64, bid string, cardIDs []int64) error {
	var items []explainItem
	for _, id := range cardIDs {
		c, err := loadCard(tx, id)
		if err != nil {
			return err
		}
		it := explainItem{CardID: strconv.FormatInt(id, 10), Type: c.Type}
		if err := json.Unmarshal([]byte(c.Options), &it.Options); err != nil {
			return err
		}
		if err := tx.QueryRow("select coalesce(applied, recommended) from cards where id = ?", id).Scan(&it.Applied); err != nil {
			return err
		}
		ph, args := in(c.Units)
		if it.Now, err = said(tx, "u.id in ("+ph+")", args...); err != nil {
			return err
		}
		earliest := ""
		for _, s := range it.Now {
			if earliest == "" || s.Date < earliest {
				earliest = s.Date
			}
		}
		if c.Type == "shift" {
			if it.Before, err = loadView(tx, c.ConceptID, c.Units, earliest); err != nil {
				return err
			}
		} else {
			for _, cid := range []*string{c.ConceptID, c.OtherID} {
				v, err := loadView(tx, cid, c.Units, "")
				if err != nil {
					return err
				}
				if v != nil {
					it.Views = append(it.Views, *v)
				}
			}
		}
		items = append(items, it)
	}
	payload := struct {
		BatchID      string          `json:"batch_id"`
		Instructions string          `json:"instructions"`
		OutputSchema json.RawMessage `json:"output_schema"`
		Cards        []explainItem   `json:"cards"`
	}{bid, explainInstructions, json.RawMessage(explainSchema), items}
	if err := writeJSONFile(root, filepath.Join(d, bid+".json"), payload); err != nil {
		return err
	}
	ids := make([]string, len(cardIDs))
	for i, id := range cardIDs {
		ids[i] = strconv.FormatInt(id, 10)
	}
	idsJSON, _ := json.Marshal(ids)
	_, err := tx.Exec("insert into batches(id, run_id, prompt_ids, status, kind) values(?, ?, ?, 'planned', 'explain')", bid, runID, string(idsJSON))
	return err
}

type explanation struct {
	CardID       string  `json:"card_id"`
	WhatHappened string  `json:"what_happened"`
	Decide       string  `json:"decide"`
	Recommend    *string `json:"recommend"`
}

var errBadExplain = errors.New("explain output does not match its schema")

// readExplain loads an explain batch's output.
func readExplain(root *os.Root, d, bid string) ([]explanation, error) {
	raw, err := readOutput(root, filepath.Join(d, bid+".out.json"))
	if err != nil {
		return nil, errBadExplain
	}
	var out struct {
		BatchID      *string        `json:"batch_id"`
		Explanations *[]explanation `json:"explanations"`
	}
	if json.Unmarshal([]byte(stripFences(string(raw))), &out) != nil || out.BatchID == nil || out.Explanations == nil {
		return nil, errBadExplain
	}
	return *out.Explanations, nil
}

// applyExplain stores the explanations of one explain batch. A
// recommendation change re-applies the card only while the owner hasn't
// answered it.
func applyExplain(tx q, cardIDs []string, exps []explanation) (int64, error) {
	var n int64
	for _, e := range exps {
		what, decide := strings.TrimSpace(e.WhatHappened), strings.TrimSpace(e.Decide)
		if !slices.Contains(cardIDs, e.CardID) || what == "" || decide == "" {
			continue
		}
		id, _ := strconv.ParseInt(e.CardID, 10, 64)
		exp, _ := json.Marshal(Explanation{head(what, 600), head(decide, 200)})
		if _, err := tx.Exec("update cards set explanation = ? where id = ?", string(exp), id); err != nil {
			return n, err
		}
		n++
		if e.Recommend == nil {
			continue
		}
		c, err := loadCard(tx, id)
		if err != nil {
			return n, err
		}
		var cur string
		var answered bool
		if err := tx.QueryRow("select recommended, answer is not null from cards where id = ?", id).Scan(&cur, &answered); err != nil {
			return n, err
		}
		if answered || c.Locked || *e.Recommend == cur || !c.hasOption(*e.Recommend) {
			continue
		}
		if _, err := tx.Exec("update cards set recommended = ? where id = ?", *e.Recommend, id); err != nil {
			return n, err
		}
		if err := reapply(tx, id, *e.Recommend); err != nil {
			return n, err
		}
	}
	return n, nil
}
