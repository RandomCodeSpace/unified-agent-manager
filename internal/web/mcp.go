package web

import (
	"context"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	mcpTimeout       = 45 * time.Second
	maxMCPEntries    = 64
	maxMCPValue      = 8192
	signInTTL        = 10 * time.Minute
	signInRelayLimit = 15 * time.Second
)

// MCPSignIn is the answer to starting a sign-in. URL is empty when a kept
// sign-in sufficed. Relay is true when the browser may paste the address it
// ends on, for the service to pass to the provider's loopback listener.
// Callback means the browser completes directly at the configured HTTPS origin.
type MCPSignIn struct {
	URL      string `json:"url,omitempty"`
	Relay    bool   `json:"relay,omitempty"`
	Callback bool   `json:"callback,omitempty"`
}

func mcpFailure(err error) error {
	var webErr *Error
	switch {
	case err == nil:
		return nil
	case errors.As(err, &webErr):
		return err
	case errors.Is(err, agentapi.ErrUnsupported):
		return newError(http.StatusConflict, "this provider cannot manage MCP servers")
	case errors.Is(err, agentapi.ErrClosed):
		return newError(http.StatusConflict, msgConversationClosed)
	}
	return newError(http.StatusBadGateway, "%s", shortError(err))
}

func hasControl(s string) bool {
	return strings.ContainsFunc(s, unicode.IsControl)
}

// maxMCPName bounds the name of a listed server an action names.
const maxMCPName = 256

// listedMCPName reports whether name can name a server the provider lists.
func listedMCPName(name string) bool {
	return name != "" && len(name) <= maxMCPName && utf8.ValidString(name) && !hasControl(name)
}

// taskMCP opens the exact conversation of an active Task, as the command
// list does, and returns its MCP controls. Nothing is sent to the agent.
func (m *Manager) taskMCP(id string) (agentapi.MCPController, error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	return m.taskMCPLocked(s)
}

// taskMCPLocked retains the caller's operation lock across a metadata read.
func (m *Manager) taskMCPLocked(s *webSession) (agentapi.MCPController, error) {
	m.mu.Lock()
	err := s.readOnlyLocked()
	supported := m.infos[s.provider].Capabilities.MCP
	m.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if !supported {
		return nil, newError(http.StatusConflict, "this provider cannot manage MCP servers")
	}
	if err = m.checkHolder(s); err != nil {
		return nil, err
	}
	if err = m.openLocked(s, true); err != nil {
		return nil, err
	}
	m.mu.Lock()
	conv := s.conv
	m.mu.Unlock()
	if conv == nil {
		return nil, newError(http.StatusConflict, msgConversationNotOpen)
	}
	c, ok := conv.(agentapi.MCPController)
	if !ok {
		return nil, newError(http.StatusConflict, "this provider cannot manage MCP servers")
	}
	return c, nil
}

// TaskMCP lists a Task's servers with their state and tools.
func (m *Manager) TaskMCP(id string) ([]agentapi.MCPStatus, error) {
	c, err := m.taskMCP(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(m.ctx, mcpTimeout)
	defer cancel()
	out, err := c.MCPStatus(ctx)
	if err != nil {
		return nil, mcpFailure(err)
	}
	if out == nil {
		out = []agentapi.MCPStatus{}
	}
	return out, nil
}

// ReconnectTaskMCP refreshes a quiet Task's configuration in its open
// conversation. A provider without reload support retains the close/reopen
// fallback; a reload that failed may have partially applied changes.
func (m *Manager) ReconnectTaskMCP(id string) error {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	s.op.Lock()
	m.mu.Lock()
	err = s.readOnlyLocked()
	if err == nil {
		err = s.settleableLocked()
	}
	m.mu.Unlock()
	if err == nil {
		err = m.checkHolder(s)
	}
	m.mu.Lock()
	if err == nil {
		err = s.readOnlyLocked()
	}
	if err == nil {
		err = s.settleableLocked()
	}
	conv, gen := s.conv, s.gen
	m.mu.Unlock()
	if err != nil {
		s.op.Unlock()
		return err
	}
	var agentErr error
	if reload, ok := conv.(agentapi.CustomizationsReloader); ok {
		ctx, cancel := context.WithTimeout(m.ctx, mcpTimeout)
		err = reload.ReloadCustomizations(ctx)
		cancel()
		// A Task whose custom agent the reload lost is disconnected: its
		// next open selects the agent again or fails.
		if errors.Is(err, agentapi.ErrAgentUnavailable) {
			agentErr = err
		} else if !errors.Is(err, agentapi.ErrUnsupported) {
			s.op.Unlock()
			return mcpFailure(err)
		}
	}
	m.mu.Lock()
	err = s.settleableLocked()
	if s.gen != gen {
		err = newError(http.StatusConflict, "the thread's conversation changed while reloading configuration; try again")
	}
	conv = nil
	if err == nil {
		// The next open turns the built-in servers back to their saved
		// settings, ending the Thread's own switches.
		s.mcp.applySaved = true
	}
	if err == nil && s.conv != nil {
		before := m.summaryLocked(s)
		conv = m.disconnectLocked(s, "the MCP servers changed")
		m.changedLocked(s, before)
	}
	m.mu.Unlock()
	s.op.Unlock()
	if err != nil {
		return err
	}
	if conv != nil {
		m.closeConversation(conv)
	}
	if err := m.flush(); err != nil {
		log.Warn("persist reconnected web session failed", "thread", id, "error", err)
	}
	if agentErr != nil {
		return newError(http.StatusConflict, "%s", shortError(agentErr))
	}
	return nil
}

// TaskMCPAction runs enable, disable or restart on a Task's conversation.
// They last until the conversation closes.
func (m *Manager) TaskMCPAction(id, name, action string) error {
	if !listedMCPName(name) {
		return newError(http.StatusNotFound, "MCP server not found")
	}
	c, err := m.taskMCP(id)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(m.ctx, mcpTimeout)
	defer cancel()
	switch action {
	case "enable", "disable":
		err = c.SetMCPServerEnabled(ctx, name, action == "enable")
	case "restart":
		err = c.RestartMCPServer(ctx, name)
	default:
		return newError(http.StatusNotFound, "not found")
	}
	if err != nil {
		return mcpFailure(err)
	}
	return nil
}

// mcpSignIns are the sign-ins waiting for a public SDK callback or the
// browser's pasted loopback address, by Task and server.
type mcpSignIns struct {
	mu      sync.Mutex
	pending map[string]*signIn
}

type signIn struct {
	// callback is the loopback redirect_uri of the authorization URL the
	// provider issued; state is its state parameter.
	callback *url.URL
	state    string
	expires  time.Time
	// Public callbacks bind SDK state to one exact Task conversation.
	id, name string
	convID   string
	gen      uint64
	public   bool
}

func signInKey(id, name string) string { return id + "\x00" + name }

// sweepLocked drops the expired sign-ins, so ones abandoned, or left by a
// deleted Task, are not held until the service restarts. The caller holds mu.
func (p *mcpSignIns) sweepLocked(now time.Time) {
	maps.DeleteFunc(p.pending, func(_ string, s *signIn) bool { return now.After(s.expires) })
}

// StartMCPSignIn asks the Task's provider for a sign-in address. When its
// redirect is a loopback address of this host, the browser, which may be on
// another machine, can paste the address it ends on to FinishMCPSignIn.
func (m *Manager) StartMCPSignIn(id, name string, again bool) (MCPSignIn, error) {
	if !listedMCPName(name) {
		return MCPSignIn{}, newError(http.StatusNotFound, "MCP server not found")
	}
	c, err := m.taskMCP(id)
	if err != nil {
		return MCPSignIn{}, err
	}
	ctx, cancel := context.WithTimeout(m.ctx, mcpTimeout)
	defer cancel()
	address, err := c.MCPSignIn(ctx, name, again)
	if err != nil {
		return MCPSignIn{}, mcpFailure(err)
	}
	key := signInKey(id, name)
	m.signIns.mu.Lock()
	defer m.signIns.mu.Unlock()
	m.signIns.sweepLocked(time.Now())
	delete(m.signIns.pending, key)
	if address == "" {
		return MCPSignIn{}, nil
	}
	auth, err := url.Parse(address)
	if err != nil || (auth.Scheme != "https" && auth.Scheme != "http") {
		return MCPSignIn{}, newError(http.StatusBadGateway, "the provider returned an unusable sign-in address")
	}
	out := MCPSignIn{URL: address}
	// Relay only an address with one redirect_uri and one state, as
	// startMCPSignIn requires, so the relay target is never ambiguous.
	q, qErr := url.ParseQuery(auth.RawQuery)
	if qErr != nil || len(q["redirect_uri"]) != 1 || len(q["state"]) != 1 {
		return out, nil
	}
	callback, err := url.Parse(q.Get("redirect_uri"))
	if err == nil && loopbackCallback(callback) {
		if m.signIns.pending == nil {
			m.signIns.pending = map[string]*signIn{}
		}
		m.signIns.pending[key] = &signIn{callback: callback, state: q.Get("state"), expires: time.Now().Add(signInTTL)}
		out.Relay = true
	}
	return out, nil
}

// loopbackCallback reports whether u is a plain-HTTP address with a port on
// a loopback host, as a native app's OAuth redirect is.
func loopbackCallback(u *url.URL) bool {
	if u.Scheme != "http" || u.Port() == "" || u.User != nil {
		return false
	}
	return loopbackHost(u.Hostname())
}

func loopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// FinishMCPSignIn passes the pasted callback address to the provider's
// loopback listener. Only the pending sign-in's exact listener (port and
// path) and state are accepted; the pending entry is used once.
func (m *Manager) FinishMCPSignIn(id, name, pasted string) error {
	key := signInKey(id, name)
	m.signIns.mu.Lock()
	m.signIns.sweepLocked(time.Now())
	p := m.signIns.pending[key]
	if p == nil || p.public {
		m.signIns.mu.Unlock()
		return newError(http.StatusConflict, "no sign-in is waiting for this server; start it again")
	}
	target, err := callbackTarget(p, strings.TrimSpace(pasted))
	if err != nil {
		m.signIns.mu.Unlock()
		return err
	}
	delete(m.signIns.pending, key)
	m.signIns.mu.Unlock()
	return relaySignIn(m.ctx, target)
}

// callbackTarget checks a pasted address against the pending sign-in and
// returns the address to request: the pending callback with the pasted
// query, so only the code and state come from the browser.
func callbackTarget(p *signIn, pasted string) (*url.URL, error) {
	u, err := url.Parse(pasted)
	if err != nil || u.Scheme != "http" || !loopbackHost(u.Hostname()) {
		return nil, newError(http.StatusBadRequest, "paste the whole address from the browser's address bar, starting with http://127.0.0.1 or http://localhost")
	}
	if u.Port() != p.callback.Port() || u.EscapedPath() != p.callback.EscapedPath() {
		return nil, newError(http.StatusBadRequest, "that address is not this sign-in's; paste the address the browser ended on after this sign-in")
	}
	q := u.Query()
	if q.Get("state") != p.state {
		return nil, newError(http.StatusBadRequest, "that address belongs to another sign-in; start the sign-in again")
	}
	if q.Get("code") == "" && q.Get("error") == "" {
		return nil, newError(http.StatusBadRequest, "that address has no sign-in result; finish signing in first")
	}
	target := *p.callback
	target.RawQuery = u.RawQuery
	target.Fragment = ""
	return &target, nil
}

// relaySignIn requests target, a validated loopback address, without
// following redirects and with a dialer that reaches loopback addresses
// only. Its query holds the sign-in code: it is never logged.
func relaySignIn(ctx context.Context, target *url.URL) error {
	dialer := &net.Dialer{Timeout: 5 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
			return errors.New("not a loopback address")
		}
		return nil
	}}
	client := &http.Client{
		Timeout:       signInRelayLimit,
		Transport:     &http.Transport{DialContext: dialer.DialContext, Proxy: nil},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return newError(http.StatusBadRequest, "that address cannot be used")
	}
	res, err := client.Do(req)
	if err != nil {
		return newError(http.StatusBadGateway, "the sign-in is no longer waiting on the server (it may have timed out); start it again")
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	_ = res.Body.Close()
	if res.StatusCode >= 300 {
		return newError(http.StatusBadGateway, "the provider did not accept the sign-in (HTTP %d); start it again", res.StatusCode)
	}
	return nil
}

func (s *Server) mcpRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/mcp", s.handleTaskMCP)
	mux.HandleFunc("POST /api/sessions/{id}/mcp/reconnect", s.handleReconnectTaskMCP)
	mux.HandleFunc("GET /api/sessions/{id}/mcp/servers/{name}/tools", s.handleTaskMCPTools)
	mux.HandleFunc("POST /api/sessions/{id}/mcp/servers/{name}/enable", s.handleTaskMCPAction("enable"))
	mux.HandleFunc("POST /api/sessions/{id}/mcp/servers/{name}/disable", s.handleTaskMCPAction("disable"))
	mux.HandleFunc("POST /api/sessions/{id}/mcp/servers/{name}/restart", s.handleTaskMCPAction("restart"))
	mux.HandleFunc("POST /api/sessions/{id}/mcp/servers/{name}/sign-in", s.handleMCPSignIn)
	mux.HandleFunc("POST /api/sessions/{id}/mcp/servers/{name}/sign-in/finish", s.handleFinishMCPSignIn)
}

func (s *Server) handleTaskMCP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("summary") == "1" {
		snapshot, err := s.m.TaskMCPStatus(r.PathValue("id"))
		if err != nil {
			writeFailure(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"servers": snapshot.Servers, "mcp_status": snapshot})
		return
	}
	servers, err := s.m.TaskMCP(r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"servers": servers})
}

func (s *Server) handleTaskMCPTools(w http.ResponseWriter, r *http.Request) {
	tools, err := s.m.TaskMCPTools(r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tools": tools})
}

func (s *Server) handleTaskMCPAction(action string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := s.m.TaskMCPAction(r.PathValue("id"), r.PathValue("name"), action); err != nil {
			writeFailure(w, err)
			return
		}
		s.handleTaskMCP(w, r)
	}
}

func (s *Server) handleReconnectTaskMCP(w http.ResponseWriter, r *http.Request) {
	if err := s.m.ReconnectTaskMCP(r.PathValue("id")); err != nil {
		writeFailure(w, err)
		return
	}
	s.handleTaskMCP(w, r)
}

func (s *Server) handleMCPSignIn(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Again bool `json:"again"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	respond(w, http.StatusOK)(s.m.startMCPSignIn(r.PathValue("id"), r.PathValue("name"), in.Again, s.mcpCallbackURI(r.Host)))
}

func (s *Server) handleFinishMCPSignIn(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL string `json:"url"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	writeNoContent(w, s.m.FinishMCPSignIn(r.PathValue("id"), r.PathValue("name"), in.URL))
}
