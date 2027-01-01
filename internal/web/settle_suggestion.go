package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The settle suggestion (docs/guide/threads.md "Settle suggestion"): a mark
// on a Thread whose work looks finished. Local state decides first; the
// settle check, every Settings interval or on demand, puts each quiet
// Thread's last completed turn to the decision model once, and the verdict
// is kept with that turn. A Thread with no new turn is not checked again
// unless the owner forces it. Nothing is settled because of it: the owner's
// Settle, with its guard, does that.

// purposeSettle names the verdict calls in the Utility log, as
// decision-settle.
const purposeSettle = "settle"

// settleDone is the option that makes the suggestion.
const settleDone = "done"

// settleFloor is the least probability of settleDone for the suggestion to
// show. The live probe (settle_suggestion_live_test.go) gave the finished
// ending 1.0 and the four other endings 0.09 at most.
const settleFloor = 0.7

// maxSettleMessageRunes bounds each message the model reads: the start of
// the owner's request, the end of each reply, where each says what was asked
// and how it ended.
const maxSettleMessageRunes = 4000

// Three messages leave 1,384 bytes of the decision's 16 KiB for the tags,
// counts and outcome (at most maxOutcomeRunes plus an ellipsis).
const maxSettleMessageBytes = 5000

// settleReason is the suggestion's line. The decision model picks an option
// and writes nothing, so the line is the picked option's, in the owner's
// terms.
const settleReason = "The work you asked for looks finished, and nothing waits on you."

var settleQuestion = ChoiceQuestion{
	Name:         "end",
	Instructions: "A coding agent finished a turn for its owner. From the agent's previous reply, the owner's request that followed it, the agent's reply to that request, the todo list and how the turn ended, pick how the turn left the work.",
	Options: []DecisionOption{
		{ID: settleDone, Description: "Everything the owner asked for is finished, and the reply leaves nothing for the owner to answer, choose, approve or decide. Telling the owner the work can be settled or closed, or an optional note such as a cleanup tip, still counts as finished."},
		{ID: "asks", Description: "The reply asks the owner a question, offers a choice or more work the agent could do next, or waits for the owner's approval or decision."},
		{ID: "unfinished", Description: "The agent stopped before finishing, or part of what the owner asked for is still to do."},
		{ID: "failed", Description: "The work failed, or the reply reports an error or a blocker that was not resolved."},
	},
}

// threadSettle is when and why a Thread settled, and whether uam suggests it.
type threadSettle struct {
	at time.Time
	// by is settledByAuto when the quiet-Task sweep settled it,
	// settledByMerged when the merged-work sweep did, settledByReviewed when
	// the former done check's sweep did, "" when the owner did or it is not
	// settled.
	by string
	// reopening is set while a prompt that makes a settled Thread active again
	// may still fail (settleAgainLocked).
	reopening *settledAs
	// off keeps the settle check and its suggestion off the Task, as the
	// owner asked; like webSession.pinned, it is not activity.
	off bool
	// verdict is the decision model's verdict on the last completed turn; one
	// with no choice marks a turn checked without one. checking is the claim
	// of the check in flight, 0 for none.
	verdict  *store.WebSettleVerdict
	checking uint64
}

// suggestSettle reports whether Threads are marked as ready to settle.
func (s Settings) suggestSettle() bool { return s.SuggestSettle == nil || *s.SuggestSettle }

// settleCheckMinutes is the settle check's interval in minutes.
func (s Settings) settleCheckMinutes() int {
	if s.SettleCheckMinutes != nil {
		return *s.SettleCheckMinutes
	}
	return store.DefaultSettleCheckMinutes
}

// settleTurn follows a turn transition: a turn that starts drops the
// verdict on the one before it, and the result of a check in flight.
func (s *webSession) settleTurn(state agentapi.TurnState) {
	if state == agentapi.TurnWorking {
		s.settle.verdict, s.settle.checking = nil, 0
	}
}

// settleQuietLocked reports whether s is an active Task whose last turn
// completed and that runs and waits for nothing: no turn, request, queued
// prompt, subagent, background task or unreconciled rewind. The caller
// holds mu.
func (s *webSession) settleQuietLocked() bool {
	return !s.removed && s.stage == StageActive && s.opening == nil && s.state() == StateCompleted &&
		!s.runsOrWaitsLocked() && s.rewindHoldLocked() == nil
}

// hasUnsavedWorkLocked reports whether Settle's guard (putAwayWork) would
// find unsaved work, from what the summary knows of it: the worktree's
// unsaved git work for a Thread in its own, else the Thread's own files not
// committed yet. The caller holds mu.
func (m *Manager) hasUnsavedWorkLocked(s *webSession) bool {
	if s.folder.place != nil && s.folder.place.Worktree != "" {
		p := m.gitPending[m.pendingTop[s.workdir]]
		return p != nil && *p != (GitPending{})
	}
	return s.files.diff != nil && s.files.diffUnsaved > 0
}

// SettleCheckResult is a Thread's last settle check (SessionSummary).
type SettleCheckResult struct {
	Choice string    `json:"choice,omitempty"`
	At     time.Time `json:"at,omitzero"`
}

// checkResult is the last settle check, zero for none.
func (settle *threadSettle) checkResult() SettleCheckResult {
	if v := settle.verdict; v != nil {
		return SettleCheckResult{Choice: v.Choice, At: v.At}
	}
	return SettleCheckResult{}
}

// SettleCheck is what a settle check started: the Threads it checks.
type SettleCheck struct {
	Threads int `json:"threads"`
}

// settleCheckableLocked says why no settle check can run now. The caller
// holds mu.
func (m *Manager) settleCheckableLocked() error {
	if m.closed {
		return errShuttingDown
	}
	if !m.settings.suggestSettle() {
		return newError(http.StatusConflict, "Suggest settling is off in Settings → Conversation")
	}
	if _, ok := customDecisionModel(m.settings.CustomModels, m.settings.DecisionModel); ok {
		return nil
	}
	for _, name := range m.order {
		if _, ok := m.providers[name].(agentapi.ChoicesRunner); ok && m.infos[name].Available && m.infos[name].Capabilities.DecisionModel != "" {
			return nil
		}
	}
	return errDecisionUnavailable
}

// claimSettleLocked marks s as checked by a new check and returns its
// claim; a turn that starts drops it (settleTurn). The caller holds mu.
func (m *Manager) claimSettleLocked(s *webSession) uint64 {
	m.settleClaims++
	s.settle.checking = m.settleClaims
	return s.settle.checking
}

// settleCheckTick runs the settle check once its interval passed since the
// last one.
func (m *Manager) settleCheckTick() {
	m.mu.Lock()
	due := m.now().Sub(m.settleCheckedAt) >= time.Duration(m.settings.settleCheckMinutes())*time.Minute
	m.mu.Unlock()
	if due {
		_, _ = m.CheckSettle()
	}
}

// CheckSettle starts the settle check of every quiet Thread without unsaved
// work whose last turn has not been checked (no verdict) and is not being
// checked, judging them one at a time in the background, and reports how many it checks.
func (m *Manager) CheckSettle() (SettleCheck, error) {
	m.mu.Lock()
	m.settleCheckedAt = m.now()
	if err := m.settleCheckableLocked(); err != nil {
		m.mu.Unlock()
		return SettleCheck{}, err
	}
	type due struct {
		s     *webSession
		claim uint64
	}
	var all []due
	for _, s := range m.sessions {
		if s.settle.checking == 0 && s.settle.verdict == nil && !s.settle.off && s.settleQuietLocked() && !m.hasUnsavedWorkLocked(s) {
			all = append(all, due{s, m.claimSettleLocked(s)})
		}
	}
	if len(all) == 0 {
		m.mu.Unlock()
		return SettleCheck{}, nil
	}
	// Shutdown waits for the calls.
	m.titles.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.titles.Done()
		// After a panic or a stop, the Threads not judged wait for the next check.
		defer func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			for _, d := range all {
				if d.s.settle.checking == d.claim {
					d.s.settle.checking = 0
				}
			}
		}()
		defer log.Recover("settle check", &m.mu)
		for _, d := range all {
			// The rest would most likely fail or be refused too.
			if stop, _ := m.checkSettle(d.s, d.claim); stop {
				return
			}
		}
	}()
	return SettleCheck{Threads: len(all)}, nil
}

// CheckThreadSettle forces the settle check of one quiet Thread, also when
// its last turn was checked already, and returns its summary once the
// verdict is in.
func (m *Manager) CheckThreadSettle(id string) (SessionSummary, error) {
	m.mu.Lock()
	s := m.sessions[id]
	switch {
	case s == nil:
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	case !s.settleQuietLocked():
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "only a finished thread that waits for nothing can be checked")
	case s.settle.off:
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "settle suggestions are off for this thread")
	case m.hasUnsavedWorkLocked(s):
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "the thread has unsaved work; commit it before it can settle")
	}
	if err := m.settleCheckableLocked(); err != nil {
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	// A pass that claimed s meanwhile drops its own result.
	claim := m.claimSettleLocked(s)
	m.mu.Unlock()
	if _, err := m.checkSettle(s, claim); err != nil {
		return SessionSummary{}, err
	}
	return m.Summary(id)
}

// SuggestSettle turns the settle suggestion on or off for one Thread. Off,
// the settle check skips it and no suggestion shows; on again, its next
// finished turn is checked as usual.
func (m *Manager) SuggestSettle(id string, on bool) (SessionSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if err := s.readOnlyLocked(); err != nil {
		return SessionSummary{}, err
	}
	if s.settle.off == on {
		before := m.summaryLocked(s)
		s.settle.off = !on
		m.changedLocked(s, before)
		m.persistLocked(s)
	}
	return m.summaryLocked(s), nil
}

func (s *Server) handleSettleCheck(w http.ResponseWriter, _ *http.Request) {
	respond(w, http.StatusAccepted)(s.m.CheckSettle())
}

// checkSettle asks the decision model about s's last completed turn under
// claim and keeps the verdict. An answer with nothing usable in it still
// checks the turn: its verdict has no choice. A call that failed or was
// never made (no decision model, Background AI paused, an error) leaves
// the turn unchecked and reports stop. A turn that started meanwhile drops
// the result.
func (m *Manager) checkSettle(s *webSession, claim uint64) (stop bool, err error) {
	key, input, err := m.settleTranscript(s, claim)
	if err != nil || key == "" {
		m.endSettleCheck(s, claim, nil)
		return false, err
	}
	verdict := &store.WebSettleVerdict{ItemID: key}
	if input != "" {
		result, err := m.DecideChoices(context.Background(), ChoicesRequest{Purpose: purposeSettle, Input: input, Questions: []ChoiceQuestion{settleQuestion}, TaskID: s.id})
		if err != nil && !errors.Is(err, ErrInvalidDecision) {
			m.endSettleCheck(s, claim, nil)
			return true, err
		}
		verdict.Choice, verdict.Score = topChoice(result.Probabilities[settleQuestion.Name], settleQuestion.Options)
		m.endSettleCheck(s, claim, verdict)
		return false, err
	}
	m.endSettleCheck(s, claim, verdict)
	return false, nil
}

// settleTranscript is the settle input of s's transcript (settleInput): the
// one in memory, else the record, read without opening the conversation,
// whose edits it notes for Settle's guard. Both are "" once claim no longer
// holds or s is no longer quiet.
func (m *Manager) settleTranscript(s *webSession, claim uint64) (key, input string, err error) {
	m.mu.Lock()
	if len(s.items.all) > 0 || s.settle.checking != claim || !s.settleQuietLocked() {
		defer m.mu.Unlock()
		if s.settle.checking != claim || !s.settleQuietLocked() {
			return "", "", nil
		}
		key, input = settleInput(s.items.all, s.turn.activity.Todos, s.assist.outcome)
		return key, input, nil
	}
	reader, _ := m.providers[s.provider].(agentapi.HistoryReader)
	convID, workdir := s.convID, s.workdir
	m.mu.Unlock()
	if reader == nil || convID == "" {
		return "", "", nil
	}
	h, err := m.readHistory(m.ctx, reader, convID, workdir)
	if err != nil {
		// shortcut: an unreadable record is read again at every check; mark the turn checked if that gets costly.
		return "", "", newError(http.StatusUnprocessableEntity, "%s", historyFailure(err, convID))
	}
	notes := notesOf(h.Items)
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.settle.checking != claim || !s.settleQuietLocked() {
		return "", "", nil
	}
	m.noteHistoryLocked(s, h, notes, true)
	key, input = settleInput(h.Items, s.turn.activity.Todos, s.assist.outcome)
	return key, input, nil
}

// endSettleCheck ends claim's check of s and keeps verdict, when not nil,
// while claim still holds.
func (m *Manager) endSettleCheck(s *webSession, claim uint64, verdict *store.WebSettleVerdict) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.settle.checking != claim {
		return
	}
	s.settle.checking = 0
	if verdict == nil || m.closed || s.removed {
		return
	}
	before := m.summaryLocked(s)
	verdict.At = m.now()
	s.settle.verdict = verdict
	m.persistLocked(s)
	m.changedLocked(s, before)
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

// settleInput is what the decision model reads of items, a main transcript
// that ends with a completed turn: the agent's reply before the owner's
// last request, that request, and the turn's final reply, each bounded by
// maxSettleMessageRunes; the todo counts while known, and how the turn
// ended. key is the ID of the transcript's last main item, "" for none;
// input is "" when that item is not a reply.
func settleInput(items []agentapi.Item, todos TodoView, outcome string) (key, input string) {
	last := lastMainItemOf(items)
	if last < 0 {
		return "", ""
	}
	key = items[last].ID
	reply := func(it agentapi.Item) bool {
		return it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != ""
	}
	if !reply(items[last]) {
		return key, ""
	}
	request, previous := -1, -1
	for i := last - 1; i >= 0 && previous < 0; i-- {
		switch {
		case request < 0 && ownerMessage(items[i]):
			request = i
		case request >= 0 && reply(items[i]):
			previous = i
		}
	}
	message := func(text string, request bool) string {
		text = strings.TrimSpace(displaytext.Sanitize(text))
		if request {
			text = clipRunes(text, maxSettleMessageRunes)
			if len(text) > maxSettleMessageBytes {
				text = strings.ToValidUTF8(text[:maxSettleMessageBytes], "")
			}
			return text
		}
		text = tailRunes(text, maxSettleMessageRunes)
		if len(text) > maxSettleMessageBytes {
			text = strings.ToValidUTF8(text[len(text)-maxSettleMessageBytes:], "")
		}
		return text
	}
	var b strings.Builder
	if previous >= 0 {
		b.WriteString("<previous_agent_reply>\n" + message(items[previous].Text, false) + "\n</previous_agent_reply>\n")
	}
	if request >= 0 {
		b.WriteString("<owner_request>\n" + message(items[request].Text, true) + "\n</owner_request>\n")
	}
	b.WriteString("<agent_reply>\n" + message(items[last].Text, false) + "\n</agent_reply>\n")
	if todos.Known && todos.Counts.Total > 0 {
		c := todos.Counts
		fmt.Fprintf(&b, "Todo list: %d done, %d in progress, %d pending, %d blocked\n", c.Done, c.InProgress, c.Pending, c.Blocked)
	}
	b.WriteString("Turn ended: completed")
	if outcome != "" {
		b.WriteString(" (" + outcome + ")")
	}
	return key, b.String()
}

// settleSuggestionLocked is s's settle suggestion, "" for none: the
// decision model picked settleDone for the last turn with at least
// settleFloor, s is still quiet (settleQuietLocked) and it has no unsaved
// work (hasUnsavedWorkLocked). Settle's guard itself still runs on Settle.
// The caller holds mu.
func (m *Manager) settleSuggestionLocked(s *webSession) string {
	// Keep the suggestion out of the list until the saved changes
	// are known to be committed. Settle itself checks the live files.
	if s.listCache.diff != nil && !s.listCache.committed {
		return ""
	}
	v := s.settle.verdict
	if v == nil || s.settle.off || v.Choice != settleDone || v.Score < settleFloor || !m.settings.suggestSettle() || !s.settleQuietLocked() || m.hasUnsavedWorkLocked(s) {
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

// tailRunes is the last n runes of s.
func tailRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[len(r)-n:])
	}
	return s
}
