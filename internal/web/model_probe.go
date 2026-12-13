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

// The owner can test a draft connection with fixed evidence, never a Thread.
func (s *Server) handleTestDecisionModel(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DiscoverRequest
		Model string `json:"model_id"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	if !store.ValidHiddenModel(req.Model) || strings.ContainsFunc(req.Model, unicode.IsSpace) {
		writeError(w, 400, "invalid model ID")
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
	endpoint := modelEndpoint{req.DiscoverRequest, req.Model, key}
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
