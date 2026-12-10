package web

import (
	"context"
	"fmt"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The settle suggestion (docs/guide/threads.md "Settle suggestion"): a mark
// on a Thread whose work looks finished. Local state decides first; only a
// completed turn that left nothing running or waiting is put to the
// decision model, once, and its verdict is kept with that turn. Nothing is
// settled because of it: the owner's Settle, with its guard, does that.

// purposeSettle names the verdict calls in the Utility log, as
// decision-settle.
const purposeSettle = "settle"

// settleDone is the option that makes the suggestion.
const settleDone = "done"

// settleFloor is the least probability of settleDone for the suggestion to
// show. The live probe (settle_suggestion_live_test.go) gave the finished
// ending 1.0 and the four other endings 0.09 at most.
const settleFloor = 0.7

// Bounds of what the model reads: the start of the owner's request and the
// end of the reply, where each says what was asked and how it ended.
const (
	maxSettleRequestRunes = 600
	maxSettleReplyRunes   = 1200
)

// settleReason is the suggestion's line. The decision model picks an option
// and writes nothing, so the line is the picked option's, in the owner's
// terms.
const settleReason = "The work you asked for looks finished, and nothing waits on you."

var settleQuestion = ChoiceQuestion{
	Name:         "end",
	Instructions: "A coding agent finished a turn for its owner. From the owner's request, the end of the agent's reply, the todo list and how the turn ended, pick how the turn left the work.",
	Options: []DecisionOption{
		{ID: settleDone, Description: "Everything the owner asked for is finished, and the reply leaves nothing for the owner to answer, choose, approve or decide."},
		{ID: "asks", Description: "The reply asks the owner a question, offers a choice or a next step, or waits for the owner's approval or decision."},
		{ID: "unfinished", Description: "The agent stopped before finishing, or part of what the owner asked for is still to do."},
		{ID: "failed", Description: "The work failed, or the reply reports an error or a blocker that was not resolved."},
	},
}

// suggestSettle reports whether Threads are marked as ready to settle.
func (s Settings) suggestSettle() bool { return s.SuggestSettle == nil || *s.SuggestSettle }

// settleTurn follows a turn transition: a turn that starts drops the
// verdict on the one before it, and one that completes is due for its own.
func (s *webSession) settleTurn(state agentapi.TurnState) {
	if state == agentapi.TurnWorking {
		s.settleVerdict, s.settleJudging = nil, ""
	}
	s.settleDue = state == agentapi.TurnCompleted
}

// settleQuietLocked reports whether s is an active Task whose last turn
// completed and that runs and waits for nothing: no turn, request, queued
// prompt, subagent, background task or unreconciled rewind. The caller
// holds mu.
func (s *webSession) settleQuietLocked() bool {
	return !s.removed && s.stage == StageActive && s.opening == nil && s.state() == StateCompleted &&
		!s.runsOrWaitsLocked() && s.rewindHoldLocked() == nil
}

// kickSettleVerdictLocked asks the decision model about s's last turn once
// that turn completed here and s went quiet (settleQuietLocked): at most
// one call per finished turn, never for a turn that already has a verdict.
// Without a decision model none is made. The caller holds mu.
func (m *Manager) kickSettleVerdictLocked(s *webSession) {
	if !s.settleDue || m.closed || !m.settings.suggestSettle() || !s.settleQuietLocked() {
		return
	}
	s.settleDue = false
	key := s.finishedItemLocked()
	if key == "" || s.settleVerdict != nil && s.settleVerdict.ItemID == key {
		return
	}
	if _, _, why := m.mindMapDeciderLocked(); why != "" {
		return
	}
	s.settleJudging = key
	input := s.settleInput(s.lastMainItem())
	// Shutdown waits for the call.
	m.titles.Add(1)
	go func() {
		defer log.Recover("settle verdict", &m.mu)
		defer m.titles.Done()
		result, err := m.DecideChoices(context.Background(), ChoicesRequest{Purpose: purposeSettle, Input: input, Questions: []ChoiceQuestion{settleQuestion}, TaskID: s.id})
		m.mu.Lock()
		defer m.mu.Unlock()
		// A turn that started meanwhile dropped the call's verdict with it.
		if s.settleJudging != key {
			return
		}
		s.settleJudging = ""
		if err != nil || m.closed || s.removed {
			// A failed call leaves no mark and no error: the turn has no verdict.
			return
		}
		before := m.summaryLocked(s)
		choice, score := topChoice(result.Probabilities[settleQuestion.Name], settleQuestion.Options)
		s.settleVerdict = &store.WebSettleVerdict{ItemID: key, Choice: choice, Score: score}
		m.persistLocked(s)
		m.changedLocked(s, before)
	}()
}

// topChoice is the likeliest option of probs and its probability; the
// choice is "" when another option is exactly as likely, or probs is empty
// (a refused question).
func topChoice(probs map[string]float64, options []DecisionOption) (string, float64) {
	choice, score, tied := "", 0.0, false
	for _, o := range options {
		switch p, ok := probs[o.ID]; {
		case !ok:
		case choice == "" || p > score:
			choice, score, tied = o.ID, p, false
		case p == score:
			tied = true
		}
	}
	if tied {
		choice = ""
	}
	return choice, score
}

// settleInput is what the decision model reads of s, whose main transcript
// ends with the reply at last: the owner's last request, the end of that
// reply, the todo counts while known, and how the turn ended.
func (s *webSession) settleInput(last int) string {
	request := ""
	for i := last; i >= 0 && request == ""; i-- {
		if ownerMessage(s.items[i]) {
			request = s.items[i].Text
		}
	}
	clean := func(text string) string { return strings.TrimSpace(displaytext.Sanitize(text)) }
	var b strings.Builder
	b.WriteString("<owner_request>\n" + clipRunes(clean(request), maxSettleRequestRunes) + "\n</owner_request>\n")
	b.WriteString("<agent_reply_end>\n" + tailRunes(clean(s.items[last].Text), maxSettleReplyRunes) + "\n</agent_reply_end>\n")
	if todos := s.turnActivity.Todos; todos.Known && todos.Counts.Total > 0 {
		c := todos.Counts
		fmt.Fprintf(&b, "Todo list: %d done, %d in progress, %d pending, %d blocked\n", c.Done, c.InProgress, c.Pending, c.Blocked)
	}
	b.WriteString("Turn ended: completed")
	if s.outcome != "" {
		b.WriteString(" (" + s.outcome + ")")
	}
	return b.String()
}

// settleSuggestionLocked is s's settle suggestion, "" for none: the
// decision model picked settleDone for the last turn with at least
// settleFloor, s is still quiet (settleQuietLocked), and Settle's guard
// would find no unsaved work in what the summary knows of it (putAwayWork):
// the worktree's unsaved git work for a Thread in its own, else the
// Thread's own changed files. The guard itself still runs on Settle. The
// caller holds mu.
func (m *Manager) settleSuggestionLocked(s *webSession) string {
	v := s.settleVerdict
	if v == nil || v.Choice != settleDone || v.Score < settleFloor || !m.settings.suggestSettle() || !s.settleQuietLocked() {
		return ""
	}
	if s.place != nil && s.place.Worktree != "" {
		if p := m.gitPending[m.pendingTop[s.workdir]]; p != nil && *p != (GitPending{}) {
			return ""
		}
	} else if s.diff != nil && s.diff.Files > 0 {
		return ""
	}
	return settleReason
}

// loadSettleVerdict keeps a stored verdict that is well formed.
func loadSettleVerdict(stored *store.WebSettleVerdict) *store.WebSettleVerdict {
	if stored == nil || stored.ItemID == "" || len(stored.ItemID) > maxToolCallID || len(stored.Choice) > 64 || !(stored.Score >= 0 && stored.Score <= 1) {
		return nil
	}
	v := *stored
	return &v
}
