package web

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// maxDeniedScan bounds how many of the newest items endingDenial reads for a
// reply after the denial.
const maxDeniedScan = 400

func (s *Server) sessionGrantRoutes(mux *http.ServeMux) {
	mux.HandleFunc("DELETE /api/sessions/{id}/session-grants", func(w http.ResponseWriter, r *http.Request) {
		respond(w, http.StatusOK)(s.m.ClearSessionGrants(r.PathValue("id")))
	})
}

// activeGrant matches sessionGrants in the browser's permission menu.
func (asks *threadAsks) activeGrant(ix *interaction) bool {
	if ix.Kind != agentapi.InteractionPermission || ix.State != agentapi.InteractionAnswered {
		return false
	}
	at := ix.DecidedAt
	if at.IsZero() {
		at = ix.Time
	}
	return at.After(asks.grantsClearedAt) && slices.ContainsFunc(ix.Options, func(o agentapi.Option) bool {
		return o.ID == "approve_session" && ix.Resolution == o.Label
	})
}

// ClearSessionGrants drops every session grant ("Allow all … in this session")
// of the Thread's open conversation. The provider cannot drop one grant alone,
// so Revoke on any grant clears them all. The grants given before the clear no
// longer show (GrantsClearedAt).
func (m *Manager) ClearSessionGrants(id string) (SessionSummary, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if err := s.readOnlyLocked(); err != nil {
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	conv := s.conv
	m.mu.Unlock()
	if conv == nil {
		return SessionSummary{}, newError(http.StatusConflict, msgConversationNotOpen)
	}
	r, ok := conv.(agentapi.SessionApprovalsResetter)
	if !ok {
		return SessionSummary{}, newError(http.StatusConflict, "this provider cannot clear session grants")
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := r.ResetSessionApprovals(ctx)
	cancel()
	switch {
	case errors.Is(err, agentapi.ErrUnsupported):
		return SessionSummary{}, newError(http.StatusConflict, "Copilot did not clear the session grants")
	case errors.Is(err, agentapi.ErrClosed):
		return SessionSummary{}, newError(http.StatusConflict, msgConversationNotOpen)
	case err != nil:
		return SessionSummary{}, newError(http.StatusBadGateway, "clearing the session grants failed: %s", shortError(err))
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sessions[id] != s {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	before := m.summaryLocked(s)
	s.asks.grantsClearedAt = m.now()
	m.changedLocked(s, before)
	return m.summaryLocked(s), nil
}

// deniedLast names the request of endingDenial while the Thread rests on that
// turn: the first line of its detail, else its title.
func (s *webSession) deniedLast() string {
	if s.state() != StateCompleted {
		return ""
	}
	ix := s.endingDenial()
	if ix == nil {
		// Preserve the reason after a restart without saving the
		// contents of a command or a permission request.
		if id, turns := s.listCache.deniedTurn, s.turn.timings; id != "" && len(turns) > 0 && turns[len(turns)-1].ID == id {
			return "a request"
		}
		return ""
	}
	detail, _, _ := strings.Cut(strings.TrimSpace(ix.Detail), "\n\n")
	return clipRunes(firstNonEmpty(firstLine(detail), ix.Title), maxAskRunes)
}

// letsQueueGoOn reports whether the Thread rests on a completed turn that the
// owner did not end with a Deny: that stops the work, as their Stop does.
func (s *webSession) letsQueueGoOn() bool {
	return s.state() == StateCompleted && s.endingDenial() == nil
}

// endingDenial is the request the owner denied that ended the Thread's last
// turn. It is nil unless the turn completed with that denial as the main
// agent's last request and no reply after it.
func (s *webSession) endingDenial() *interaction {
	if len(s.turn.timings) == 0 {
		return nil
	}
	turn := s.turn.timings[len(s.turn.timings)-1]
	if turn.State != StateCompleted {
		return nil
	}
	var last *interaction
	for i := len(s.asks.all) - 1; i >= 0; i-- {
		if ix := s.asks.all[i]; ix.AgentID == "" && ix.Kind != agentapi.InteractionPlanReview {
			last = ix
			break
		}
	}
	if last == nil || !last.ownerDenied || last.Time.Before(turn.StartedAt) {
		return nil
	}
	for i, n := len(s.items.all)-1, 0; i >= 0 && n < maxDeniedScan; i, n = i-1, n+1 {
		it := &s.items.all[i] // items are large; never copy them to look
		if it.Time.Before(last.Time) {
			break
		}
		if it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			return nil
		}
	}
	return last
}
