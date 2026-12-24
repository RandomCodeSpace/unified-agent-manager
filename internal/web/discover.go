package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Discovery bounds: the whole request, the response body, and the IDs kept.
var discoverTimeout = 10 * time.Second

const (
	maxDiscoverBytes = 1 << 20
	maxDiscoverIDs   = 500
)

// DiscoverRequest names an OpenAI-compatible endpoint whose models to list.
type DiscoverRequest struct {
	Name      string `json:"name"`
	APIKey    string `json:"api_key"`
	BaseURL   string `json:"base_url"`
	APIKeyEnv string `json:"api_key_env"`
	WireAPI   string `json:"wire_api"`
}

// DiscoverResult is what the endpoint lists: sorted, distinct model IDs
// that could be stored, at most maxDiscoverIDs (Truncated when more were
// listed). KeyPresent is true: discovery refuses a missing key.
type DiscoverResult struct {
	Models     []string `json:"models"`
	Truncated  bool     `json:"truncated,omitempty"`
	KeyPresent bool     `json:"key_present"`
}

var errRedirect = errors.New("redirect refused")

// discoverSlots bounds concurrent discoveries, so callers cannot hold many
// outbound requests carrying an operator's key at once.
var discoverSlots = make(chan struct{}, 2)

// Never forward a custom provider credential to a redirect target.
var discoverClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return errRedirect }}

// DiscoverModels lists the models a custom endpoint serves with
// one GET of base_url + "/models", authenticated with a supplied or saved
// key, or the key read from the named UAM_BYOM_ variable. Only the IDs come back; an upstream failure is
// reported by status line or kind, never by its body.
func (m *Manager) DiscoverModels(ctx context.Context, req DiscoverRequest) (DiscoverResult, error) {
	key, err := m.endpointKey(req)
	if err != nil {
		return DiscoverResult{}, err
	}
	select {
	case discoverSlots <- struct{}{}:
		defer func() { <-discoverSlots }()
	default:
		return DiscoverResult{}, newError(http.StatusTooManyRequests, "another model list is loading; try again in a moment")
	}
	ctx, cancel := context.WithTimeout(ctx, discoverTimeout)
	defer cancel()
	hreq, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(req.BaseURL, "/")+"/models", nil)
	if err != nil {
		return DiscoverResult{}, newError(http.StatusBadRequest, "base URL is not usable")
	}
	hreq.Header.Set("Authorization", "Bearer "+key)
	hreq.Header.Set("Accept", "application/json")
	resp, err := discoverClient.Do(hreq)
	if err != nil {
		reason := "could not reach the endpoint"
		switch {
		case errors.Is(err, errRedirect):
			reason = "the endpoint answered with a redirect, which is not followed; use the final URL as the base URL"
		case errors.Is(err, context.DeadlineExceeded):
			reason = fmt.Sprintf("the endpoint did not answer within %s", discoverTimeout)
		}
		log.Warn("custom model discovery failed", "base_url", req.BaseURL, "reason", reason)
		return DiscoverResult{}, newError(http.StatusBadGateway, "%s", reason)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode/100 != 2 {
		log.Warn("custom model discovery failed", "base_url", req.BaseURL, "status", resp.StatusCode)
		return DiscoverResult{}, newError(http.StatusBadGateway, "the endpoint answered %d %s", resp.StatusCode, http.StatusText(resp.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxDiscoverBytes+1))
	switch {
	case err != nil:
		return DiscoverResult{}, newError(http.StatusBadGateway, "could not read the endpoint's model list")
	case len(body) > maxDiscoverBytes:
		return DiscoverResult{}, newError(http.StatusBadGateway, "the endpoint's model list is larger than 1 MiB")
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if json.Unmarshal(body, &list) != nil || (list.Data == nil && list.Models == nil) {
		return DiscoverResult{}, newError(http.StatusBadGateway, "the endpoint did not return an OpenAI model list (data[].id) or a System One list (models[].name)")
	}
	ids := make([]string, 0, len(list.Data)+len(list.Models))
	for _, d := range list.Data {
		ids = append(ids, d.ID)
	}
	for _, model := range list.Models {
		ids = append(ids, model.Name)
	}
	ids = slices.DeleteFunc(ids, func(id string) bool {
		return !store.ValidHiddenModel(id) || strings.ContainsFunc(id, unicode.IsSpace)
	})
	slices.Sort(ids)
	ids = slices.Compact(ids)
	out := DiscoverResult{Models: ids, KeyPresent: true}
	if len(ids) > maxDiscoverIDs {
		out.Models, out.Truncated = ids[:maxDiscoverIDs], true
	}
	return out, nil
}

func (m *Manager) endpointKey(req DiscoverRequest) (string, error) {
	probe := store.WebCustomModel{Name: "discover", ModelID: "discover", BaseURL: req.BaseURL, WireAPI: req.WireAPI, APIKeyEnv: req.APIKeyEnv, APIKey: req.APIKey}
	if probe.APIKeyEnv == "" && probe.APIKey == "" && req.Name != "" {
		cfg, err := m.store.Load()
		if err != nil {
			return "", fmt.Errorf("load custom model settings: %w", err)
		}
		probe.APIKey = savedCustomKey(cfg.WebSettings.CustomModels, req.Name, req.BaseURL, req.WireAPI)
	}
	if err := store.ValidCustomModel(probe); err != nil {
		return "", newError(http.StatusBadRequest, "%s", err.Error())
	}
	key := probe.APIKey
	if req.APIKeyEnv != "" {
		key = store.CustomModelKey(req.APIKeyEnv)
	}
	if key == "" {
		return "", newError(http.StatusBadRequest, "%s is not set in the uam web service's environment; export it where the service starts and restart the service", req.APIKeyEnv)
	}
	return key, nil
}

func (s *Server) handleDiscoverModels(w http.ResponseWriter, r *http.Request) {
	var req DiscoverRequest
	if !decodeBody(w, r, &req) {
		return
	}
	result, err := s.m.DiscoverModels(r.Context(), req)
	if err == nil && len(result.Models) > 0 {
		s.probeMu.Lock()
		copy(s.probeTargets[1:], s.probeTargets[:])
		s.probeTargets[0] = probeTarget{req.Name, req.BaseURL, req.WireAPI, req.APIKeyEnv, time.Now().Add(10 * time.Minute)}
		s.probeMu.Unlock()
	}
	respond(w, http.StatusOK)(result, err)
}
