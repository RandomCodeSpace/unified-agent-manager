package mindmap

import (
	"context"
	"strings"
	"time"
)

// tailChars is how much of the agent message a prompt answered is kept.
const tailChars = 600

// Prompt is one prompt the owner typed. Text and Context arrive masked.
type Prompt struct {
	ID, ThreadID, ThreadTitle, Project, Agent string
	TS                                        time.Time
	Text, Context                             string
}

// head and tail slice by code point, as the stored keys and limits were defined.
func head(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func tail(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[len(r)-n:])
}

func collapse(s string) string { return strings.Join(strings.Fields(s), " ") }

func dedupeKey(text string) string { return head(strings.ToLower(collapse(text)), 300) }

func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

// Known reports which prompt ids are stored already, counting those skipped
// as duplicates so the caller does not mask them again.
func (s *Store) Known(ids []string) (map[string]bool, error) {
	out := map[string]bool{}
	for start := 0; start < len(ids); start += 500 {
		part := ids[start:min(len(ids), start+500)]
		ph, args := in(part)
		found, err := strs(s.db, "select id from prompts where id in ("+ph+") union select id from duplicates where id in ("+ph+")", append(args, args...)...)
		if err != nil {
			return nil, err
		}
		for _, id := range found {
			out[id] = true
		}
	}
	return out, nil
}

// Ingest stores new prompts. A prompt whose text is stored already, under
// any id, is counted once: its id is only remembered as a duplicate.
func (s *Store) Ingest(ctx context.Context, ps []Prompt) (added int, err error) {
	known, err := s.Known(promptIDs(ps))
	if err != nil {
		return 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	for _, p := range ps {
		if known[p.ID] {
			continue
		}
		known[p.ID] = true
		k := dedupeKey(p.Text)
		if n, err := count(tx, "select count(*) from prompts where dedupe_key = ?", k); err != nil {
			return 0, err
		} else if n > 0 {
			if _, err := tx.ExecContext(ctx, "insert or ignore into duplicates(id) values(?)", p.ID); err != nil {
				return 0, err
			}
			continue
		}
		if _, err := tx.ExecContext(ctx, `insert into prompts(id, agent, thread_id, thread_title, project, ts, text, context, dedupe_key)
			values(?, ?, ?, nullif(?, ''), nullif(?, ''), ?, ?, nullif(?, ''), ?)`,
			p.ID, p.Agent, p.ThreadID, p.ThreadTitle, p.Project, stamp(p.TS), p.Text, tail(p.Context, tailChars), k); err != nil {
			return 0, err
		}
		added++
	}
	return added, tx.Commit()
}

func promptIDs(ps []Prompt) []string {
	out := make([]string, len(ps))
	for i, p := range ps {
		out[i] = p.ID
	}
	return out
}

// Pending counts the prompts no run has processed yet (too-short prompts never are).
func (s *Store) Pending() (prompts int, err error) {
	return count(s.db, "select count(*) from prompts where run_id is null and length(text) >= ?", minChars)
}
