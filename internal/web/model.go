package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// SetModel changes the supplied settings together for the Task's next turns.
// An omitted effort or context size survives a model change when supported.
// With the conversation open, settings are stored only after provider success;
// otherwise the next open applies them. Changes during a turn are refused.
func (m *Manager) SetModel(id string, model, effort, contextSize *string) (SessionSummary, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	return m.setModelLocked(s, model, effort, contextSize)
}

// The caller holds s.op, shared by command invocation and Stop.
func (m *Manager) setModelLocked(s *webSession, model, effort, contextSize *string) (SessionSummary, error) {
	id := s.id
	m.mu.Lock()
	// Signed out, a Task switches only to a custom model.
	switching := model != nil && *model != s.model && m.infos[s.provider].SignedOut
	m.mu.Unlock()
	if switching {
		if _, err := m.availableProvider(s.provider, *model); err != nil {
			return SessionSummary{}, err
		}
	}
	m.mu.Lock()
	if s.removed {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if s.stage != StageActive {
		m.mu.Unlock()
		return SessionSummary{}, s.readOnlyLocked()
	}
	if model != nil && *model == "" {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusBadRequest, "model must be an offered model ID")
	}
	nextModel, nextEffort, nextSize := s.model, s.effort, cmp.Or(s.contextSize, "default")
	if model != nil {
		nextModel = *model
	}
	if effort != nil {
		nextEffort = *effort
	}
	if contextSize != nil {
		nextSize = cmp.Or(*contextSize, "default")
	}
	if nextModel != s.model {
		mo := m.modelLocked(s.provider, nextModel)
		if effort == nil && !slices.Contains(mo.Efforts, nextEffort) {
			nextEffort = ""
		}
		if contextSize == nil && !slices.ContainsFunc(mo.ContextSizes, func(size agentapi.ContextSize) bool { return size.ID == nextSize }) {
			nextSize = "default"
		}
	}
	if err := m.validateSelectionLocked(s.provider, nextModel, nextEffort, nextSize); err != nil {
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	if s.model == nextModel && s.effort == nextEffort && cmp.Or(s.contextSize, "default") == nextSize {
		m.mu.Unlock()
		return m.Summary(id)
	}
	if busy(s.state()) {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "the model, effort or context size cannot change while a turn is running")
	}
	conv := s.conv
	m.mu.Unlock()
	if conv != nil {
		ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
		err := conv.SetModel(ctx, nextModel, nextEffort, nextSize)
		cancel()
		switch {
		case err == nil, errors.Is(err, agentapi.ErrClosed):
			// The next open reapplies the selection if the conversation closed.
		case errors.Is(err, agentapi.ErrUnsupported):
			return SessionSummary{}, newError(http.StatusConflict, "this provider does not support changing the model settings")
		default:
			log.Warn("web model switch failed", "thread", id, "error", err)
			return SessionSummary{}, newError(http.StatusBadGateway, "could not change the model settings: %s", shortError(err))
		}
	}
	m.mu.Lock()
	before := m.summaryLocked(s)
	s.model, s.effort, s.contextSize = nextModel, nextEffort, nextSize
	s.usage.context = nil
	m.changedLocked(s, before)
	m.mu.Unlock()
	return m.Summary(id)
}

// modelLocked returns metadata only for an offered model.
func (m *Manager) modelLocked(provider, model string) agentapi.Model {
	for _, mo := range m.infos[provider].Models {
		if mo.ID == model {
			return mo
		}
	}
	return agentapi.Model{}
}

func (m *Manager) validateSelectionLocked(provider, model, effort, contextSize string) error {
	mo := m.modelLocked(provider, model)
	if model != "" && mo.ID == "" {
		return newError(http.StatusBadRequest, "model %q is not offered by this provider", model)
	}
	// Copilot Fusion ("auto") offers its levels as efforts.
	if effort != "" && (model == "" || !slices.Contains(mo.Efforts, effort)) {
		return newError(http.StatusBadRequest, "effort %q is not offered by model %q", effort, model)
	}
	if contextSize != "default" && (!m.infos[provider].Capabilities.ContextSize || model == "" || model == "auto" || !slices.ContainsFunc(mo.ContextSizes, func(size agentapi.ContextSize) bool { return size.ID == contextSize && size.Tokens > 0 })) {
		return newError(http.StatusBadRequest, "context size %q is not offered by model %q", contextSize, model)
	}
	return nil
}

// handlePatch applies Task settings. The model settings change first: this is
// the part that can be refused, and a refused request should change nothing.
func (s *Server) handlePatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name        *string `json:"name"`
		Model       *string `json:"model"`
		Effort      *string `json:"effort"`
		ContextSize *string `json:"context_size"`
		Mode        *string `json:"mode"`
		Agent       *string `json:"agent"`
		Budget      *struct {
			Credits      float64 `json:"credits"`
			QuotaPercent float64 `json:"quota_percent"`
		} `json:"budget"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Name == nil && body.Model == nil && body.Effort == nil && body.ContextSize == nil && body.Mode == nil && body.Agent == nil && body.Budget == nil {
		writeError(w, http.StatusBadRequest, "name, model, effort, context_size, mode, agent or budget is required")
		return
	}
	if body.Name != nil {
		if _, err := cleanTaskName(*body.Name); err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.Mode != nil {
		if _, err := parseMode(*body.Mode); err != nil {
			writeFailure(w, err)
			return
		}
	}
	id := r.PathValue("id")
	var summary SessionSummary
	var err error
	if body.Model != nil || body.Effort != nil || body.ContextSize != nil {
		if summary, err = s.m.SetModel(id, body.Model, body.Effort, body.ContextSize); err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.Agent != nil {
		if summary, err = s.m.SetAgent(id, *body.Agent); err != nil {
			writeFailure(w, err)
			return
		}
	}

	if body.Mode != nil {
		if summary, err = s.m.SetMode(id, *body.Mode); err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.Name != nil {
		if summary, err = s.m.Rename(id, *body.Name); err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.Budget != nil {
		if summary, err = s.m.SetBudget(id, body.Budget.Credits, body.Budget.QuotaPercent); err != nil {
			writeFailure(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, summary)
}
