package web

import (
	"cmp"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// SinceSummary says what changed in a Task between two looks.
type SinceSummary struct {
	// Text is "the agent finished, ran the tests, and changed 3 files".
	Text string `json:"text"`
	// IDs are the main agent's items after the mark, oldest first.
	IDs []string `json:"ids"`
}

/* ---------- Since you left ---------- */

// series joins "a", "a and b", "a, b, and c".
func series(parts []string) string {
	if len(parts) < 3 {
		return strings.Join(parts, " and ")
	}
	return strings.Join(parts[:len(parts)-1], ", ") + ", and " + parts[len(parts)-1]
}

func count(n int, word string) string {
	return fmt.Sprintf("%d %s", n, feature.Plural(n, word, word+"s"))
}

// sinceYouLeft says what changed in s after mark (the owner's last look)
// and up to until (when they came back; what happens while they watch is
// seen): turns that finished, failed or stopped, the main agent's commands
// (the tests named) except those held for permission, the files the Task's
// edit tools changed, and the permissions and questions asked. Nil when the
// main agent did nothing in between.
func (s *webSession) sinceYouLeft(mark, until time.Time) *SinceSummary {
	after := func(t time.Time) bool { return t.After(mark) && !t.After(until) }
	fresh := s.turn.sortedEvidence(func(a activity) bool { return a.agent == "" && after(a.at) })
	if len(fresh) == 0 {
		return nil
	}
	var parts []string
	completed, last := 0, ""
	for _, t := range s.turn.timings {
		if !t.EndedAt.IsZero() && after(t.EndedAt) {
			last = t.State
			// A turn the provider began on its own (a background subagent's
			// result) is its prompt's work, not a turn of its own.
			if t.State == StateCompleted && t.UserItemID != "" {
				completed++
			}
		}
	}
	switch state := s.state(); {
	case state == StateWorking || state == StateStarting:
		parts = append(parts, "the agent is still working")
	case last == StateCompleted && completed > 1:
		parts = append(parts, fmt.Sprintf("the agent finished %d turns", completed))
	case last == StateCompleted:
		parts = append(parts, "the agent finished")
	case last == StateFailed:
		parts = append(parts, "the turn failed")
	case last == StateCancelled:
		parts = append(parts, "the turn was stopped")
	}
	// A main-agent command still waiting for permission, or denied it, did
	// not run; the permission it waits for is news of its own.
	held, permissions := map[string]bool{}, 0
	for _, ix := range s.asks.all {
		if ix.Kind != agentapi.InteractionPermission || ix.AgentID != "" {
			continue
		}
		if ix.State == agentapi.InteractionPending || ix.State == agentapi.InteractionRejected {
			held[ix.ToolCallID] = true
		}
		// One allowed by yolo or an assisted review never asked the owner.
		if !ix.claimed() && after(ix.Time) {
			permissions++
		}
	}
	commands, tests := 0, 0
	asked := map[string]bool{}
	for _, id := range fresh {
		a := s.turn.evidence[id]
		if a.shell && !held[id] {
			commands++
			if slices.ContainsFunc(a.checks, func(r checkRun) bool { return r.kind == checkTest }) {
				tests++
			}
		}
		// One that failed never reached the owner: the agent asks again.
		if a.question && a.status != agentapi.ToolFailed {
			asked[id] = true
		}
	}
	switch other := commands - tests; {
	case tests > 0 && other > 0:
		parts = append(parts, "ran the tests plus "+count(other, "other command"))
	case tests > 0:
		parts = append(parts, "ran the tests")
	case other > 0:
		parts = append(parts, "ran "+count(other, "command"))
	}
	files := map[string]bool{}
	for p, at := range s.files.edits {
		if after(at) {
			if !filepath.IsAbs(p) {
				p = filepath.Join(s.workdir, p)
			}
			files[filepath.Clean(p)] = true
		}
	}
	if len(files) > 0 {
		parts = append(parts, "changed "+count(len(files), "file"))
	}
	for _, ix := range s.asks.all {
		if ix.Kind == agentapi.InteractionQuestion && after(ix.Time) {
			asked[cmp.Or(ix.ToolCallID, ix.ID)] = true
		}
	}
	if permissions > 0 {
		parts = append(parts, "asked for permission")
	}
	switch n := len(asked); {
	case n == 1:
		parts = append(parts, "asked you a question")
	case n > 1:
		parts = append(parts, fmt.Sprintf("asked you %d questions", n))
	}
	if len(parts) == 0 {
		return nil
	}
	return &SinceSummary{Text: series(parts), IDs: fresh}
}
