package mindmap

// Free-text notes on inbox cards: the owner's own words, queued as a prompt
// for the next run's model to read.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const noteChars = 4000

func notePrefix(cardID int64) string { return fmt.Sprintf("note:%d:", cardID) }

// noteCard returns the card a note prompt belongs to ("note:<card>:<ts>").
func noteCard(promptID string) (int64, bool) {
	parts := strings.Split(promptID, ":")
	if len(parts) != 3 || parts[0] != "note" {
		return 0, false
	}
	id, err := strconv.ParseInt(parts[1], 10, 64)
	return id, err == nil
}

// SaveNote stores the note on the card and queues it, masked, as a prompt
// for the next run. An earlier note no run has read yet is replaced; an
// empty note just clears it. Without a working Mask nothing is stored.
func (s *Store) SaveNote(ctx context.Context, cardID int64, text string) error {
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) > noteChars {
		return ErrNoteTooLong
	}
	c, err := loadCard(s.db, cardID)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("%w: %d", ErrNoCard, cardID)
	} else if err != nil {
		return err
	}
	var statement, applied string
	if err := s.db.QueryRow("select statement, coalesce(applied, recommended) from cards where id = ?", cardID).Scan(&statement, &applied); err != nil {
		return err
	}
	thread, project := "note:"+strconv.FormatInt(cardID, 10), ""
	if len(c.Units) > 0 {
		var t string
		var p *string
		if err := s.db.QueryRow("select p.thread_id, p.project from units u join prompts p on p.id = u.prompt_id where u.id = ?", c.Units[0]).Scan(&t, &p); err == nil {
			thread, project = t, deref(p)
		}
	}
	var opts []CardOption
	if err := json.Unmarshal([]byte(c.Options), &opts); err != nil {
		return err
	}
	var o []string
	for _, x := range opts {
		o = append(o, x.ID+" = "+x.Label)
	}
	noteCtx := fmt.Sprintf("Inbox card (%s): %q. Applied option: %s. Options: %s.", c.Type, statement, applied, strings.Join(o, "; "))
	masked := ""
	if text != "" {
		if s.Mask == nil {
			return errors.New("note not saved: no secret masking available")
		}
		m, err := s.Mask(ctx, []string{text, noteCtx})
		if err != nil {
			return fmt.Errorf("note not saved: %w", err)
		}
		if len(m) != 2 {
			return errors.New("note not saved: masking returned the wrong number of texts")
		}
		masked, noteCtx = m[0], m[1]
	}
	return s.inTx(func(tx *sql.Tx) error {
		if _, err := tx.Exec("delete from prompts where id like ? and run_id is null", notePrefix(cardID)+"%"); err != nil {
			return err
		}
		if masked != "" {
			id := notePrefix(cardID) + strconv.FormatInt(time.Now().UnixNano(), 10)
			// a note bypasses the dedupe: the owner's deliberate words are always read
			if _, err := tx.Exec(`insert into prompts(id, agent, thread_id, project, ts, text, context, dedupe_key) values(?, 'me', ?, nullif(?, ''), ?, ?, ?, ?)`,
				id, thread, project, now(), masked, noteCtx, dedupeKey(masked)); err != nil {
				return err
			}
		}
		// the card shows the masked text, exactly what the model will read
		_, err := tx.Exec("update cards set note = nullif(?, '') where id = ?", masked, cardID)
		return err
	})
}

// applyNoteDecisions re-applies cards whose note, as read by the run's model,
// asks for a different option. The owner's own words outrank the
// recommendation, so this also changes cards that have locked since.
func applyNoteDecisions(db q, inBatch func(promptID string) bool, ds []cardDecision) (int64, error) {
	var n int64
	for _, d := range ds {
		cardID, ok := noteCard(d.PromptID)
		if !ok || !inBatch(d.PromptID) {
			continue
		}
		c, err := loadCard(db, cardID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		} else if err != nil {
			return n, err
		}
		if !c.hasOption(d.Option) {
			continue
		}
		if err := reapply(db, cardID, d.Option); err != nil {
			return n, err
		}
		if _, err := db.Exec("update cards set answer = ? where id = ?", d.Option, cardID); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}
