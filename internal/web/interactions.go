package web

import (
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func clampInteraction(ix agentapi.Interaction, now time.Time) agentapi.Interaction {
	ix.Plan = clampPlanReview(ix.Plan, ix.State == agentapi.InteractionPending || ix.State == "")
	ix.Title = clampText(ix.Title, maxLabelText)
	ix.Detail = clampText(ix.Detail, maxInteractionText)
	ix.Resolution = clampText(ix.Resolution, maxLabelText)
	ix.Assisted.Recommendation = clampText(ix.Assisted.Recommendation, maxLabelText)
	ix.Assisted.Model = clampText(ix.Assisted.Model, maxLabelText)
	ix.Assisted.Reason = clampText(ix.Assisted.Reason, maxInteractionText)
	if !validToolCallID(ix.ToolCallID) {
		ix.ToolCallID = ""
	}
	cloneInteraction(&ix)
	if ix.Elicitation != nil {
		ix.Elicitation.Source = clampText(ix.Elicitation.Source, maxLabelText)
	}
	if ix.Secret != nil {
		command, cwd := clampText(ix.Secret.Command, maxInteractionText), clampText(ix.Secret.Cwd, maxLabelText)
		ix.Secret.Inexact = ix.Secret.Inexact || command != ix.Secret.Command || cwd != ix.Secret.Cwd
		ix.Secret.Command, ix.Secret.Cwd = command, cwd
	}
	if ix.State == "" {
		ix.State = agentapi.InteractionPending
	}
	if ix.Time.IsZero() {
		ix.Time = now
	}
	return ix
}

// cloneInteraction gives ix its own copy of every list and nested value.
func cloneInteraction(ix *agentapi.Interaction) {
	ix.Options = slices.Clone(ix.Options)
	ix.Questions = slices.Clone(ix.Questions)
	for i := range ix.Questions {
		ix.Questions[i].Choices = slices.Clone(ix.Questions[i].Choices)
		ix.Questions[i].Field = ix.Questions[i].Field.Clone()
	}
	ix.Elicitation = ix.Elicitation.Clone()
	if ix.Secret != nil {
		secret := *ix.Secret
		ix.Secret = &secret
	}
}

// validToolCallID reports whether a provider's tool call ID may reach a
// browser. The browser matches it to a tool item's ID, so an unfit one is
// dropped, not cleaned: a changed ID would name no tool call.
func validToolCallID(id string) bool {
	return len(id) <= maxToolCallID && utf8.ValidString(id) &&
		!strings.ContainsFunc(id, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

// upsertInteractionLocked records a provider interaction. A resolved
// interaction never returns to pending.
func (m *Manager) upsertInteractionLocked(s *webSession, in agentapi.Interaction) {
	ix := clampInteraction(in, m.now())
	if sa := s.subagents.index[ix.AgentID]; ix.AgentID != "" && ix.State == agentapi.InteractionPending &&
		(s.subagents.stopped[ix.AgentID] || sa != nil && sa.Status == agentapi.SubagentCancelled) {
		ix.State, ix.Resolution = agentapi.InteractionExpired, "the subagent was stopped"
	}
	m.showSavedLocked(s, &ix)
	cur := s.asks.index[ix.ID]
	asked := cur == nil && ix.State == agentapi.InteractionPending
	elsewhere := cur != nil && cur.State == agentapi.InteractionPending && !cur.answering
	if cur != nil {
		if cur.State != agentapi.InteractionPending && ix.State == agentapi.InteractionPending {
			return
		}
		ix.DecidedAt = cur.DecidedAt
		if cur.State == agentapi.InteractionPending && ix.State != agentapi.InteractionPending && ix.DecidedAt.IsZero() {
			ix.DecidedAt = m.now()
		}
		if cur.yolo && ix.State == agentapi.InteractionAnswered {
			ix.Resolution = autoResolution(cur)
		}
		cur.Interaction = ix
		if ix.State == agentapi.InteractionExpired {
			m.childAskExpiredLocked(s, ix.ID)
			if elsewhere {
				m.logWithdrawnLocked(s, cur, "the provider withdrew it")
			}
		} else if elsewhere && ix.State != agentapi.InteractionPending {
			m.logAnsweredLocked(s, cur, "the provider")
		}
	} else {
		cur = &interaction{Interaction: ix}
		m.countAsked(ix)
		s.asks.all = append(s.asks.all, cur)
		s.asks.index[ix.ID] = cur
		s.asks.trim()
		m.keepPlanReviewLocked(s, ix)
	}
	// Claimed first, so the browser never sees a yolo request wait for the user.
	asked = asked || cur.judged()
	m.autoAllowLocked(s, cur)
	m.giveSavedLocked(s, cur)
	if asked && !cur.claimed() {
		m.childAskLocked(s, cur)
	}
	m.publishInteractionLocked(s, cur)
}

// public are the questions, permissions and plans as a browser gets them.
func (asks *threadAsks) public() []agentapi.Interaction {
	out := make([]agentapi.Interaction, 0, len(asks.all))
	for _, ix := range asks.all {
		out = append(out, ix.public())
	}
	return out
}

// trim forgets the oldest resolved interactions beyond the cap. Keep the
// requests that still wait and the grants that the owner can still revoke.
func (asks *threadAsks) trim() {
	excess := len(asks.all) - maxInteractions
	if excess <= 0 {
		return
	}
	kept := asks.all[:0]
	for _, ix := range asks.all {
		if excess > 0 && ix.State != agentapi.InteractionPending && !asks.activeGrant(ix) {
			delete(asks.index, ix.ID)
			excess--
			continue
		}
		kept = append(kept, ix)
	}
	asks.all = kept
}

func (m *Manager) publishInteractionLocked(s *webSession, ix *interaction) {
	snapshot := ix.public()
	m.broadcastLocked("interaction", s.id, func(seq uint64) any {
		return interactionEvent{Seq: seq, SessionID: s.id, Interaction: snapshot}
	})
}

func (m *Manager) expireLocked(s *webSession, ix *interaction, reason string) {
	ix.State = agentapi.InteractionExpired
	ix.Plan = clampPlanReview(ix.Plan, false)
	ix.Resolution = reason
	ix.answering = false
	if ix.reply != nil {
		close(ix.reply)
		ix.reply = nil
	}
	m.logWithdrawnLocked(s, ix, reason)
	m.childAskExpiredLocked(s, ix.ID)
	m.publishInteractionLocked(s, ix)
}

// expirePendingLocked ends every pending interaction without an answer.
func (m *Manager) expirePendingLocked(s *webSession, reason string) {
	for _, ix := range s.asks.all {
		if ix.State == agentapi.InteractionPending {
			m.expireLocked(s, ix, reason)
		}
	}
}

// expireSubagentLocked ends only this subagent's pending interactions.
func (m *Manager) expireSubagentLocked(s *webSession, agentID string) {
	for _, ix := range s.asks.all {
		if ix.AgentID == agentID && ix.State == agentapi.InteractionPending {
			m.expireLocked(s, ix, "the subagent was stopped")
		}
	}
}
