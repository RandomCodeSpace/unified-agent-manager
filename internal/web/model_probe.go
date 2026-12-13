package web

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Discovery authorizes a short-lived test of the same draft connection.
// Keep no credentials and never accept a new destination in a test request.
type probeTarget struct {
	name, baseURL, wireAPI, keyEnv string
	expires                        time.Time
}

func (s *Server) probeTarget(req DiscoverRequest, modelID string) (string, bool) {
	var savedURL string
	for _, c := range s.m.Settings().CustomModels {
		if c.Name == req.Name && c.BaseURL == req.BaseURL && c.WireAPI == req.WireAPI && c.APIKeyEnv == req.APIKeyEnv {
			if c.ModelID == modelID {
				return c.BaseURL, c.SystemOne
			}
			savedURL = c.BaseURL
		}
	}
	if savedURL != "" {
		return savedURL, false
	}
	s.probeMu.Lock()
	defer s.probeMu.Unlock()
	for _, c := range s.probeTargets {
		if c.name == req.Name && c.baseURL == req.BaseURL && c.wireAPI == req.WireAPI && c.keyEnv == req.APIKeyEnv && time.Now().Before(c.expires) {
			return c.baseURL, false
		}
	}
	return "", false
}

// The owner can test a draft connection with fixed evidence, never a Thread.
func (s *Server) handleTestDecisionModel(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DiscoverRequest
		Model     string `json:"model_id"`
		SystemOne *bool  `json:"system_one"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	if !store.ValidHiddenModel(req.Model) || strings.ContainsFunc(req.Model, unicode.IsSpace) {
		writeError(w, 400, "invalid model ID")
		return
	}
	baseURL, systemOne := s.probeTarget(req.DiscoverRequest, req.Model)
	if req.SystemOne != nil {
		systemOne = *req.SystemOne
	}
	if baseURL == "" {
		writeError(w, http.StatusBadRequest, "load models or save this provider before testing its decision model")
		return
	}
	key, err := s.m.endpointKey(req.DiscoverRequest)
	if err != nil {
		writeFailure(w, err)
		return
	}
	select {
	case discoverSlots <- struct{}{}:
		defer func() { <-discoverSlots }()
	default:
		writeError(w, 429, "another model test or list is busy")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	endpoint := modelEndpoint{baseURL: baseURL, wireAPI: req.WireAPI, model: req.Model, key: key, systemOne: systemOne}
	q := ChoiceQuestion{Name: "colour", Instructions: "Which colour is explicitly named?", Options: []DecisionOption{{ID: "blue", Description: "Blue"}, {ID: "red", Description: "Red"}}}
	result, err := endpoint.decide(ctx, agentapi.ChoicesRequest{Input: "The car is blue.", Questions: []ChoiceQuestion{q}})
	winner, _ := topChoice(result.Probabilities[q.Name], q.Options)
	switch {
	case ctx.Err() != nil:
		writeError(w, 504, "the model test timed out")
	case errors.Is(err, ErrInvalidDecision):
		writeError(w, 502, "the model did not return valid decision probabilities")
	case err != nil:
		writeFailure(w, err)
	case winner != "blue":
		writeError(w, 502, "the model did not pick the correct option for the sample decision")
	default:
		writeJSON(w, 200, map[string]bool{"ok": true})
	}
}
