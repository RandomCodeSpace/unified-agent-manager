package web

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	federationWorkloadPrefix = "/api/federation/workload/"
	bearerPrefix             = "Bearer "
)

var federationCoreCapabilities = []string{"workload-grants-v1", "expected-instance-v1", "local-workload-v1", "events-v1"}

type federationDescriptor struct {
	InstanceID    string   `json:"instance_id"`
	ProtocolMajor int      `json:"protocol_major"`
	Version       string   `json:"version"`
	Capabilities  []string `json:"capabilities"`
}

type federationPairResponse struct {
	federationDescriptor
	GrantID    string `json:"grant_id"`
	Credential string `json:"credential"`
	// Account is the target's linked Copilot account, absent when it has none
	// or predates the one-account rule.
	Account *fleetAccount `json:"account,omitempty"`
}

func (s *Server) federationDescriptor() federationDescriptor {
	capabilities := append(slices.Clone(federationCoreCapabilities), "files-v1", "terminal-v1", "configuration-v1", "provider-accounts-v1", "routines-v1", "usage-v1", "project-location-v1", "unarchive-v1", "gitlab-status-v1", "gitlab-pipelines-v1", "gitlab-reviews-v1", "worktrees-v1", "gitlab-mr-prompt-v1", "git-rules-v1", "output-style-v1", "thread-skills-v1", "gitlab-items-v1", "branch-switch-v1", "session-stats-v1", "thread-budget-v1", "time-split-v1", "thread-messages-v1", "routine-place-v1", "routine-budget-v1", "autopilot-setting-v1", "review-held-v1", "assisted-default-v1", "branch-prefix-v1")
	if s.notices != nil {
		capabilities = append(capabilities, "notices-v1")
	}
	return federationDescriptor{InstanceID: s.connections.InstanceID(), ProtocolMajor: 1, Version: s.version, Capabilities: capabilities}
}

func (s *Server) connectionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/connections", s.handleConnections)
	mux.HandleFunc("POST /api/connections", s.handleAddConnection)
	mux.HandleFunc("PATCH /api/connections/{connection}", s.handleUpdateConnection)
	mux.HandleFunc("DELETE /api/connections/{connection}", s.handleRemoveConnection)
	mux.HandleFunc("POST /api/federation/pair", s.handleFederationPair)
	mux.HandleFunc("GET /api/federation/grants", s.handleWorkloadGrants)
	mux.HandleFunc("DELETE /api/federation/grants/{grant}", s.handleRevokeWorkloadGrant)
	// Self-revocation is separately authorized by the scoped bearer boundary.
	mux.HandleFunc("DELETE /api/federation/grants/self", s.handleRevokeSelf)
	s.federationMux = http.NewServeMux()
	s.federationMux.HandleFunc("GET /api/sessions/{id}/files/view/{path...}", s.handleRemoteViewFile)
	s.federationMux.HandleFunc(grantKeyRoute, s.handleRemoteGrantFile)
	s.federationMux.HandleFunc(artifactViewRoute, s.handleRemoteArtifactFile)
	s.federationMux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) })
}

func cleanConnectionLabel(label string) (string, error) {
	label = strings.TrimSpace(label)
	if label == "" || utf8.RuneCountInString(label) > 80 || strings.IndexFunc(label, unicode.IsControl) >= 0 {
		return "", connectionError(400, "invalid_connection", "instance label must contain 1 to 80 printable characters")
	}
	return label, nil
}

// connectionView is a registration as the registry lists it: Status is
// account_mismatch, with its Reason, when the connection breaks the
// one-Copilot-account rule.
type connectionView struct {
	Connection
	Status string `json:"status,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func (s *Server) handleConnections(w http.ResponseWriter, r *http.Request) {
	list := s.connections.List()
	s.checkFleetAccounts(r.Context(), list)
	// The check may have recorded what an upgraded instance now reports.
	list = s.connections.List()
	views := make([]connectionView, len(list))
	for i, c := range list {
		views[i].Connection = c
		if reason := s.fleetAccountReason(c); c.Enabled && reason != "" {
			views[i].Status, views[i].Reason = codeAccountMismatch, reason
		}
	}
	writeJSON(w, http.StatusOK, struct {
		InstanceID  string           `json:"instance_id"`
		Connections []connectionView `json:"connections"`
	}{s.connections.InstanceID(), views})
}

func (s *Server) handleAddConnection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label        string `json:"label"`
		BaseURL      string `json:"base_url"`
		Token        string `json:"token"`
		AllowPrivate bool   `json:"allow_private"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	label, err := cleanConnectionLabel(body.Label)
	if err != nil {
		writeFailure(w, err)
		return
	}
	base, err := normalizeConnectionURL(body.BaseURL)
	if err != nil {
		writeFailure(w, err)
		return
	}
	target := connectionTarget{Connection: Connection{ID: uuid.NewString(), Label: label, BaseURL: base, Enabled: true, AllowPrivate: body.AllowPrivate}}
	target, peer, err := s.pairConnection(r.Context(), target, body.Token)
	if err != nil {
		writeFailure(w, err)
		return
	}
	out, err := s.connections.put(target, 0)
	if err != nil {
		s.revokeRemote(target)
		writeFailure(w, err)
		return
	}
	s.adoptFleetAccount(peer, target.InstanceID)
	writeJSON(w, http.StatusCreated, out)
}

func (s *Server) handleUpdateConnection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label        *string `json:"label"`
		BaseURL      *string `json:"base_url"`
		Token        *string `json:"token"`
		Enabled      *bool   `json:"enabled"`
		AllowPrivate *bool   `json:"allow_private"`
		Generation   *uint64 `json:"generation"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	old, err := s.connections.lookup(r.PathValue("connection"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	if body.Generation != nil && *body.Generation != old.Generation {
		writeFailure(w, connectionError(409, "connection_changed", "connection changed; reload before saving"))
		return
	}
	next := cloneTarget(old)
	if body.Label != nil {
		next.Label, err = cleanConnectionLabel(*body.Label)
		if err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.Enabled != nil {
		next.Enabled = *body.Enabled
	}
	if body.BaseURL != nil {
		next.BaseURL, err = normalizeConnectionURL(*body.BaseURL)
		if err != nil {
			writeFailure(w, err)
			return
		}
	}
	if body.AllowPrivate != nil {
		next.AllowPrivate = *body.AllowPrivate
	}
	repair := body.Token != nil || next.BaseURL != old.BaseURL || next.AllowPrivate != old.AllowPrivate
	var peer *fleetAccount
	if repair {
		if body.Token == nil {
			writeFailure(w, connectionError(400, "invalid_connection", "enter the target access key to change its URL or private-address approval"))
			return
		}
		next, peer, err = s.pairConnection(r.Context(), next, *body.Token)
		if err != nil {
			writeFailure(w, err)
			return
		}
	}
	out, err := s.connections.put(next, old.Generation)
	if err != nil {
		if repair {
			s.revokeRemote(next)
		}
		writeFailure(w, err)
		return
	}
	if repair && old.Credential != next.Credential {
		s.revokeRemote(old)
	}
	s.adoptFleetAccount(peer, next.InstanceID)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRemoveConnection(w http.ResponseWriter, r *http.Request) {
	old, err := s.connections.lookup(r.PathValue("connection"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	if err := s.connections.remove(old.ID, old.Generation); err != nil {
		writeFailure(w, err)
		return
	}
	// Forgetting is durable even when the removed destination is unreachable.
	s.revokeRemote(old)
	w.WriteHeader(http.StatusNoContent)
}

// pairConnection pairs with the target, sending this instance's linked
// Copilot account, and returns the target's linked account, if any.
func (s *Server) pairConnection(parent context.Context, target connectionTarget, master string) (connectionTarget, *fleetAccount, error) {
	master = strings.TrimSpace(master)
	if ValidateToken(master) != nil {
		return target, nil, connectionError(400, "invalid_connection", "enter a valid target access key")
	}
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	allowed, err := connectionAddresses(ctx, target.BaseURL, target.AllowPrivate)
	if err != nil {
		return target, nil, err
	}
	target.AllowedAddresses = allowed
	transport, err := s.connectionTransport(target)
	if err != nil {
		return target, nil, err
	}
	if closer, ok := transport.(interface{ CloseIdleConnections() }); ok {
		defer closer.CloseIdleConnections()
	}
	body, _ := json.Marshal(struct {
		Token            string        `json:"token"`
		ClientInstanceID string        `json:"client_instance_id"`
		Label            string        `json:"label"`
		Account          *fleetAccount `json:"account,omitempty"`
	}{master, s.connections.InstanceID(), target.Label, s.linkedFleetAccount()})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.BaseURL+"/api/federation/pair", bytes.NewReader(body))
	if err != nil {
		return target, nil, connectionError(400, "invalid_connection", "invalid target URL")
	}
	req.Header.Set("Content-Type", "application/json")
	if target.InstanceID != "" {
		req.Header.Set(headerUAMInstance, target.InstanceID)
	}
	response, err := transport.RoundTrip(req)
	if err != nil {
		return target, nil, connectionError(502, "remote_unavailable", "could not securely connect to the target instance")
	}
	defer func() { _ = response.Body.Close() }()
	switch response.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return target, nil, connectionError(424, "remote_auth_required", "the target refused the supplied access key")
	case http.StatusTooManyRequests:
		return target, nil, connectionError(http.StatusTooManyRequests, "rate_limited", "the target is limiting pairing attempts; try again later")
	case http.StatusConflict:
		if err := s.pairAccountRefusal(response.Body, target.Label); err != nil {
			return target, nil, err
		}
		return target, nil, connectionError(409, "identity_mismatch", "the target refused the expected instance identity")
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		return target, nil, connectionError(409, "unsupported_remote", "the target does not support connected instances")
	case http.StatusCreated:
	default:
		return target, nil, connectionError(502, "remote_unavailable", "the target could not create a workload grant")
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 64<<10+1))
	var paired federationPairResponse
	if err != nil || len(raw) > 64<<10 || json.Unmarshal(raw, &paired) != nil || !validInstanceID(paired.InstanceID) || !validInstanceID(paired.GrantID) || paired.ProtocolMajor != 1 || len(paired.Credential) > 512 || !strings.HasPrefix(paired.Credential, paired.GrantID+".") {
		return target, nil, connectionError(409, "unsupported_remote", "the target returned an unsupported pairing response")
	}
	for _, capability := range federationCoreCapabilities {
		if !slices.Contains(paired.Capabilities, capability) {
			return target, nil, connectionError(409, "unsupported_remote", "the target is missing a required workload capability")
		}
	}
	if target.InstanceID != "" && paired.InstanceID != target.InstanceID {
		return target, nil, connectionError(409, "identity_mismatch", "the target instance identity changed")
	}
	target.InstanceID = paired.InstanceID
	target.Credential = paired.Credential
	target.Version = paired.Version
	target.ProtocolMajor = paired.ProtocolMajor
	target.Capabilities = slices.Clone(paired.Capabilities)
	return target, paired.Account, nil
}

// refreshDescriptor re-reads what the connection reports of itself through
// its workload grant and records it under the same generation, so an
// upgraded instance's version and capabilities show without re-pairing.
// A read that fails or reports another instance keeps what was known.
func (s *Server) refreshDescriptor(ctx context.Context, target connectionTarget) {
	transport, err := s.connectionTransport(target)
	if err != nil {
		return
	}
	if idle, ok := transport.(interface{ CloseIdleConnections() }); ok {
		defer idle.CloseIdleConnections()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.BaseURL+federationWorkloadPrefix+"api/meta", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+target.Credential)
	req.Header.Set(headerUAMInstance, target.InstanceID)
	response, err := transport.RoundTrip(req)
	if err != nil {
		return
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 1<<20+1))
	var d federationDescriptor
	if err != nil || len(raw) > 1<<20 || json.Unmarshal(raw, &d) != nil || d.InstanceID != target.InstanceID || d.ProtocolMajor != 1 || len(d.Version) > 256 || len(d.Capabilities) > 64 {
		return
	}
	for _, capability := range federationCoreCapabilities {
		if !slices.Contains(d.Capabilities, capability) {
			return
		}
	}
	_ = s.connections.describe(target.ID, target.Generation, d)
}

func (s *Server) revokeRemote(target connectionTarget) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	transport, err := s.connectionTransport(target)
	if err != nil {
		return
	}
	if closer, ok := transport.(interface{ CloseIdleConnections() }); ok {
		defer closer.CloseIdleConnections()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, target.BaseURL+"/api/federation/grants/self", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", bearerPrefix+target.Credential)
	req.Header.Set(headerUAMInstance, target.InstanceID)
	response, err := transport.RoundTrip(req)
	if err == nil {
		_ = response.Body.Close()
	}
}

func (s *Server) handleFederationPair(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxLoginBytes)
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
	var body struct {
		Token            string `json:"token"`
		ClientInstanceID string `json:"client_instance_id"`
		Label            string `json:"label"`
		// Account is the pairing instance's linked Copilot account; an
		// instance that predates the one-account rule sends none.
		Account *fleetAccount `json:"account"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if wait := s.signIns.admit(r); wait > 0 {
		setRetryAfter(w, wait)
		writeFailure(w, connectionError(http.StatusTooManyRequests, "rate_limited", "too many pairing attempts; try again later"))
		return
	}
	if subtle.ConstantTimeCompare([]byte(credentialHash(strings.TrimSpace(body.Token))), []byte(credentialHash(s.token))) != 1 {
		writeFailure(w, connectionError(401, "remote_auth_required", "invalid access key"))
		return
	}
	s.signIns.succeeded(r)
	if !validInstanceID(body.ClientInstanceID) {
		writeFailure(w, connectionError(400, "invalid_connection", "invalid client instance identity"))
		return
	}
	if body.ClientInstanceID == s.connections.InstanceID() {
		writeFailure(w, connectionError(409, "duplicate_instance", "cannot attach this instance to itself"))
		return
	}
	if expected := r.Header.Get(headerUAMInstance); expected != "" && expected != s.connections.InstanceID() {
		writeFailure(w, connectionError(409, "identity_mismatch", "target instance identity changed"))
		return
	}
	label, err := cleanConnectionLabel(body.Label)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if body.Account != nil && !body.Account.valid() {
		writeFailure(w, connectionError(400, "invalid_connection", "invalid linked account"))
		return
	}
	// Every connected instance uses one Copilot account: both linked to
	// different ones is refused; one unlinked adopts the other's link.
	if link, linked := s.m.accountLink(fleetProvider); linked && body.Account != nil && !body.Account.same(link) {
		log.Warn("refused pairing with an instance linked to another account", "provider", fleetProvider, "login", body.Account.Login, "linked", link.Login, "instance", body.ClientInstanceID)
		writeJSON(w, http.StatusConflict, struct {
			Error   string       `json:"error"`
			Code    string       `json:"code"`
			Account fleetAccount `json:"account"`
		}{fmt.Sprintf("This instance is linked to Copilot account %s; the pairing instance is linked to %s. Both must use the same account.", link.Login, body.Account.Login), codeAccountMismatch, fleetAccount{Login: link.Login, Host: link.Host}})
		return
	}
	grant, credential, err := s.connections.issue(body.ClientInstanceID, label)
	if err != nil {
		writeFailure(w, err)
		return
	}
	s.adoptFleetAccount(body.Account, body.ClientInstanceID)
	writeJSON(w, http.StatusCreated, federationPairResponse{s.federationDescriptor(), grant.ID, credential, s.linkedFleetAccount()})
}

func (s *Server) handleWorkloadGrants(w http.ResponseWriter, r *http.Request) {
	type grantInfo struct {
		ID               string    `json:"id"`
		ClientInstanceID string    `json:"client_instance_id"`
		Label            string    `json:"label"`
		CreatedAt        time.Time `json:"created_at"`
	}
	out := []grantInfo{}
	s.connections.mu.Lock()
	for _, g := range s.connections.data.Grants {
		out = append(out, grantInfo{g.ID, g.ClientInstanceID, g.Label, g.CreatedAt})
	}
	s.connections.mu.Unlock()
	slices.SortFunc(out, func(a, b grantInfo) int { return strings.Compare(a.ID, b.ID) })
	writeJSON(w, http.StatusOK, struct {
		Grants []grantInfo `json:"grants"`
	}{out})
}
func (s *Server) handleRevokeWorkloadGrant(w http.ResponseWriter, r *http.Request) {
	if err := s.connections.revoke(r.PathValue("grant")); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
func (s *Server) handleRevokeSelf(w http.ResponseWriter, r *http.Request) {
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), bearerPrefix)
	grant, _, err := s.connections.authenticate(token)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if err := s.connections.revoke(grant.ID); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// serveFederation handles only the explicit remote boundary. Ordinary cookie
// routes still use the standalone authentication and CSRF path unchanged.
func (s *Server) serveFederation(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path == "/api/federation/pair" {
		s.mux.ServeHTTP(w, r)
		return true
	}
	workload := strings.HasPrefix(r.URL.Path, federationWorkloadPrefix)
	source := r.URL.Path == "/api/federation/notices" && r.Method == http.MethodGet
	revoke := r.URL.Path == "/api/federation/grants/self" && r.Method == http.MethodDelete
	if !workload && !source && !revoke {
		return false
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), bearerPrefix)
	if !ok {
		writeFailure(w, connectionError(401, "remote_auth_required", "workload authentication required"))
		return true
	}
	_, life, err := s.connections.authenticate(token)
	if err != nil {
		writeFailure(w, err)
		return true
	}
	if r.Header.Get(headerUAMInstance) != s.connections.InstanceID() {
		writeFailure(w, connectionError(409, "identity_mismatch", "expected instance identity is required and must match"))
		return true
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(life, cancel)
	defer stop()
	if life.Err() != nil {
		writeFailure(w, connectionError(401, "remote_auth_required", "workload credential was revoked"))
		return true
	}
	request := r.Clone(ctx)
	writer := &workloadResponseWriter{ResponseWriter: w, ctx: ctx}
	w.Header().Set(headerUAMInstance, s.connections.InstanceID())
	if !workload {
		s.mux.ServeHTTP(writer, request)
		return true
	}
	localPath := "/" + strings.TrimPrefix(r.URL.Path, federationWorkloadPrefix)
	raw := strings.ToLower(r.URL.EscapedPath())
	if path.Clean(localPath) != strings.TrimSuffix(localPath, "/") || strings.ContainsAny(localPath, "\\\x00") || strings.Contains(raw, "%2f") || strings.Contains(raw, "%5c") {
		writeError(w, 400, "invalid workload path")
		return true
	}
	request.URL.Path, request.URL.RawPath = localPath, ""
	request.RequestURI = request.URL.RequestURI()
	_, pattern := s.mux.Handler(request)
	if !connectedWorkloadPatternAllowed(pattern) {
		writeError(w, 403, "this route is not available to connected instances")
		return true
	}
	// The remote credential has already authenticated the WebSocket before a shell opens.
	// Origin headers are retained; the single-hop home proxy sends server requests without them.
	serveCompressed(writer, request, s.federationMux)
	return true
}

type workloadResponseWriter struct {
	http.ResponseWriter
	ctx context.Context
}

func (w *workloadResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *workloadResponseWriter) Flush()                      { _ = http.NewResponseController(w.ResponseWriter).Flush() }
func (w *workloadResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		context.AfterFunc(w.ctx, func() { _ = conn.Close() })
	}
	return conn, rw, err
}
