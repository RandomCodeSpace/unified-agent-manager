package copilot

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// mcpStatuses maps the CLI's MCP server states to the contract's.
var mcpStatuses = map[rpc.MCPServerStatus]string{
	rpc.MCPServerStatusConnected:     agentapi.MCPConnected,
	rpc.MCPServerStatusFailed:        agentapi.MCPFailed,
	rpc.MCPServerStatusNeedsAuth:     agentapi.MCPNeedsAuth,
	rpc.MCPServerStatusPending:       agentapi.MCPPending,
	rpc.MCPServerStatusDisabled:      agentapi.MCPDisabled,
	rpc.MCPServerStatusStopped:       agentapi.MCPStopped,
	rpc.MCPServerStatusNotConfigured: agentapi.MCPNotConfigured,
}

// mcpStatus is the contract's state for the CLI's; a state the contract does
// not know yet, from a newer CLI, passes through as the CLI spells it.
func mcpStatus(s rpc.MCPServerStatus) string {
	return cmp.Or(mcpStatuses[s], string(s))
}

// githubMCPServer is the CLI's built-in GitHub MCP server. Sessions start it
// only while the owner turns it on: connecting it took over a second of every
// open and reopen on CLI 1.0.93.
const githubMCPServer = "github-mcp-server"

// SetGitHubMCP turns the built-in GitHub MCP server on or off for sessions
// opened or resumed afterwards, and in the open ones through the session's
// own switch, which their Task's MCP dialog also turns.
func (p *webProvider) SetGitHubMCP(on bool) {
	p.customMu.Lock()
	changed := p.githubMCP != on
	p.githubMCP = on
	p.customMu.Unlock()
	if !changed {
		return
	}
	p.mu.Lock()
	convs := slices.Collect(maps.Keys(p.convs))
	p.mu.Unlock()
	for _, c := range convs {
		go c.syncGitHubMCP(context.Background())
	}
}

// disabledMCPServers lists the servers a session opened now leaves off.
func (p *webProvider) disabledMCPServers() []string {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	if p.githubMCP {
		return nil
	}
	return []string{githubMCPServer}
}

// syncGitHubMCP turns the server in c on or off as the setting is when it
// runs, after any earlier switch of c ended. mcpSwitchTimeout bounds it, not
// ctx's cancellation.
func (c *conversation) syncGitHubMCP(ctx context.Context) {
	defer log.Recover("copilot github mcp sync", &c.mu, &c.p.mu)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mcpSwitchTimeout)
	defer cancel()
	c.githubSwitch.Lock()
	defer c.githubSwitch.Unlock()
	on := len(c.p.disabledMCPServers()) == 0
	if err := c.SetMCPServerEnabled(ctx, githubMCPServer, on); err != nil && !errors.Is(err, agentapi.ErrClosed) {
		log.Warn("switch copilot github mcp server failed", "conversation", c.id, "on", on, "error", err)
	}
}

// mcpSwitchTimeout bounds turning a server on or off in an open session.
const mcpSwitchTimeout = 45 * time.Second

// mcpSignInMessage is what the CLI's loopback page says once a sign-in
// finished; the browser that sees it may be on another machine.
const mcpSignInMessage = "Signed in. You can close this tab and return to uam."

// mcpConfigReader supplies remote and sign-in details for the Thread's server list.
type mcpConfigReader interface {
	MCPConfigList(ctx context.Context) (map[string]rpc.MCPSerializableServerConfig, error)
}

// mcpSession is the experimental session.mcp.* surface of one session.
// sdkSessionAdapter implements it.
type mcpSession interface {
	MCPList(ctx context.Context) ([]rpc.MCPServer, error)
	MCPTools(ctx context.Context, name string) ([]rpc.MCPTools, error)
	MCPEnable(ctx context.Context, name string, enabled bool) error
	MCPRestart(ctx context.Context, name string) error
	MCPLogin(ctx context.Context, req *rpc.MCPOauthLoginRequest) (*rpc.MCPOauthLoginResult, error)
}

func (a sdkClientAdapter) MCPConfigList(ctx context.Context) (map[string]rpc.MCPSerializableServerConfig, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	res, err := server.MCP.Config().List(ctx, &rpc.MCPConfigListRequest{})
	if err != nil {
		return nil, err
	}
	return res.Servers, nil
}

func (a sdkClientAdapter) MCPDiscover(ctx context.Context, workdir string) ([]rpc.DiscoveredMCPServer, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	res, err := server.MCP.Discover(ctx, &rpc.MCPDiscoverRequest{WorkingDirectory: &workdir})
	if err != nil {
		return nil, err
	}
	return res.Servers, nil
}

func (a sdkSessionAdapter) MCPList(ctx context.Context) ([]rpc.MCPServer, error) {
	res, err := a.s.RPC.MCP.List(ctx)
	if err != nil {
		return nil, err
	}
	return res.Servers, nil
}

func (a sdkSessionAdapter) MCPTools(ctx context.Context, name string) ([]rpc.MCPTools, error) {
	res, err := a.s.RPC.MCP.ListTools(ctx, &rpc.MCPListToolsRequest{ServerName: name})
	if err != nil {
		return nil, err
	}
	return res.Tools, nil
}

func (a sdkSessionAdapter) MCPEnable(ctx context.Context, name string, enabled bool) error {
	var err error
	if enabled {
		_, err = a.s.RPC.MCP.Enable(ctx, &rpc.MCPEnableRequest{ServerName: name})
	} else {
		_, err = a.s.RPC.MCP.Disable(ctx, &rpc.MCPDisableRequest{ServerName: name})
	}
	return err
}

// MCPRestart restarts a server with the configuration the session opened
// with: the CLI ignores a replacement configuration here.
func (a sdkSessionAdapter) MCPRestart(ctx context.Context, name string) error {
	_, err := a.s.RPC.MCP.RestartServer(ctx, &rpc.MCPRestartServerRequest{ServerName: name})
	return err
}

func (a sdkSessionAdapter) MCPLogin(ctx context.Context, req *rpc.MCPOauthLoginRequest) (*rpc.MCPOauthLoginResult, error) {
	return a.s.RPC.MCP.Oauth().Login(ctx, req)
}

func (a sdkSessionAdapter) ReloadCustomizations(ctx context.Context) (*rpc.CustomizationsReloadResult, error) {
	return a.s.RPC.Customizations.Reload(ctx)
}

func (a sdkSessionAdapter) MCPComplete(ctx context.Context, req *rpc.MCPOauthCompleteRequest) (*rpc.SessionMCPOauthCompleteResult, error) {
	return a.s.RPC.MCP.Oauth().Complete(ctx, req)
}

// mcpUsesSignIn records a server seen waiting for a sign-in and says
// whether any session saw it wait for one.
func (p *webProvider) mcpUsesSignIn(name string, needsAuth bool) bool {
	if needsAuth {
		p.mcpSignIns.Store(name, struct{}{})
		return true
	}
	_, ok := p.mcpSignIns.Load(name)
	return ok
}

// shareMCPSignIn connects name in the other open sessions that wait for its
// sign-in. The CLI stores a sign-in user-wide but a session that saw the
// server ask for one keeps waiting; a login there reuses the stored sign-in
// without a browser.
func (p *webProvider) shareMCPSignIn(from *conversation, name string) {
	defer log.Recover("copilot mcp sign-in share")
	p.mu.Lock()
	convs := slices.Collect(maps.Keys(p.convs))
	p.mu.Unlock()
	for _, c := range convs {
		if c == from || !c.waitsForMCPSignIn(name) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), mcpSwitchTimeout)
		url, err := c.MCPSignIn(ctx, name, false)
		cancel()
		if err != nil || url != "" {
			// No stored sign-in fits this session: its server keeps waiting.
			log.Warn("copilot mcp sign-in not reused", "conversation", c.id, "error", err, "browser", url != "")
		}
	}
}

func (c *conversation) waitsForMCPSignIn(name string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.ContainsFunc(c.mcpStatus.Servers, func(s agentapi.MCPServerStatus) bool {
		return s.Name == name && s.Status == agentapi.MCPNeedsAuth
	})
}

func (c *conversation) mcp() (mcpSession, error) {
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	ms, ok := c.sess.(mcpSession)
	if !ok {
		return nil, agentapi.ErrUnsupported
	}
	return ms, nil
}

func (c *conversation) ReloadCustomizations(ctx context.Context) error {
	c.control.Lock()
	defer c.control.Unlock()
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	r, ok := c.sess.(interface {
		ReloadCustomizations(context.Context) (*rpc.CustomizationsReloadResult, error)
	})
	if !ok {
		return agentapi.ErrUnsupported
	}
	res, err := r.ReloadCustomizations(ctx)
	// The reload read the agent definitions again, even if it failed: the
	// Task's custom agent is selected again or the reload fails.
	agentErr := c.reselectAgent(ctx)
	// Reload can refresh non-MCP tool sources too, even before a failure.
	// The next send reuses the existing catalog proof before tools can run.
	if c.tools != nil {
		c.tools.invalidate()
	}
	if agentErr != nil {
		return fmt.Errorf("reload thread configuration (some changes may already have applied): %w", agentErr)
	}
	if err != nil {
		return fmt.Errorf("reload thread configuration (some changes may already have applied): %s", rpcText(err))
	}
	if res == nil {
		return errors.New("reload thread configuration returned an empty result; some changes may already have applied")
	}
	failures := slices.Clone(res.Errors)
	for _, outcome := range res.Outcomes {
		if outcome.Status == rpc.CustomizationReloadStatusFailed {
			failures = append(failures, string(outcome.Subsystem)+": "+deref(outcome.Detail))
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("reload thread configuration (some changes may already have applied): %s", rpcText(errors.New(strings.Join(failures, "; "))))
	}
	return nil
}

// MCPStatus lists the session's servers, with the tools of each connected
// one. Remote marks the user's remote servers and any that wait for a
// sign-in, so the caller can offer one.
func (c *conversation) MCPStatus(ctx context.Context) ([]agentapi.MCPStatus, error) {
	ms, err := c.mcp()
	if err != nil {
		return nil, err
	}
	servers, err := ms.MCPList(ctx)
	if err != nil {
		return nil, fmt.Errorf("list the thread's MCP servers: %s", rpcText(err))
	}
	remote, oauth := map[string]bool{}, map[string]bool{}
	if mc, ok := c.client.(mcpConfigReader); ok {
		if configs, err := mc.MCPConfigList(ctx); err == nil {
			for name, cfg := range configs {
				http, ok := cfg.(*rpc.MCPServerConfigHTTP)
				remote[name], oauth[name] = ok, ok && http.OauthClientID != nil
			}
		}
	}
	out := make([]agentapi.MCPStatus, 0, len(servers))
	for _, s := range servers {
		auth := s.Status == rpc.MCPServerStatusNeedsAuth
		st := agentapi.MCPStatus{Name: s.Name, Status: mcpStatus(s.Status), Error: errDetail(s.Error), Remote: remote[s.Name] || auth, SignIn: c.p.mcpUsesSignIn(s.Name, auth) || oauth[s.Name]}
		if s.Source != nil {
			st.Source = string(*s.Source)
		}
		if s.Status == rpc.MCPServerStatusConnected {
			tools, err := ms.MCPTools(ctx, s.Name)
			if err != nil {
				st.Error = "could not list its tools: " + rpcText(err)
			}
			for _, t := range tools {
				st.Tools = append(st.Tools, mcpTool(t))
			}
		}
		out = append(out, st)
	}
	slices.SortFunc(out, func(a, b agentapi.MCPStatus) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}

func errDetail(s *string) string {
	if s == nil {
		return ""
	}
	return clip(displaytext.Sanitize(*s), maxErrorText)
}

func (c *conversation) SetMCPServerEnabled(ctx context.Context, name string, enabled bool) error {
	ms, err := c.mcp()
	if err != nil {
		return err
	}
	if err := ms.MCPEnable(ctx, name, enabled); err != nil {
		return fmt.Errorf("change the MCP server: %s", rpcText(err))
	}
	return nil
}

func (c *conversation) RestartMCPServer(ctx context.Context, name string) error {
	ms, err := c.mcp()
	if err != nil {
		return err
	}
	if err := ms.MCPRestart(ctx, name); err != nil {
		return fmt.Errorf("restart the MCP server: %s", rpcText(err))
	}
	return nil
}

func (c *conversation) MCPSignIn(ctx context.Context, name string, again bool) (string, error) {
	ms, err := c.mcp()
	if err != nil {
		return "", err
	}
	client, message := "uam", mcpSignInMessage
	req := &rpc.MCPOauthLoginRequest{ServerName: name, ClientName: &client, CallbackSuccessMessage: &message}
	if again {
		req.ForceReauth = &again
	}
	res, err := ms.MCPLogin(ctx, req)
	if err != nil {
		return "", fmt.Errorf("start the sign-in: %s", rpcText(err))
	}
	return deref(res.AuthorizationURL), nil
}

func (c *conversation) MCPSignInCallback(ctx context.Context, name string, again bool, redirectURI string) (agentapi.MCPCallbackSignIn, error) {
	ms, err := c.mcp()
	if err != nil {
		return agentapi.MCPCallbackSignIn{}, err
	}
	if _, ok := c.sess.(interface {
		MCPComplete(context.Context, *rpc.MCPOauthCompleteRequest) (*rpc.SessionMCPOauthCompleteResult, error)
	}); !ok {
		return agentapi.MCPCallbackSignIn{}, agentapi.ErrUnsupported
	}
	client, message := "uam", mcpSignInMessage
	req := &rpc.MCPOauthLoginRequest{ServerName: name, ClientName: &client, CallbackSuccessMessage: &message, RedirectURI: &redirectURI}
	if again {
		req.ForceReauth = &again
	}
	res, err := ms.MCPLogin(ctx, req)
	if err != nil {
		// RPC diagnostics may contain the authorization URL or callback query.
		return agentapi.MCPCallbackSignIn{}, errors.New("the provider could not start MCP sign-in through the public callback; authorization may already have started")
	}
	if res == nil || (deref(res.AuthorizationURL) != "" && deref(res.AuthorizationID) == "") {
		return agentapi.MCPCallbackSignIn{}, errors.New("the provider did not return a usable public MCP sign-in")
	}
	return agentapi.MCPCallbackSignIn{AuthorizationID: deref(res.AuthorizationID), URL: deref(res.AuthorizationURL)}, nil
}

func (c *conversation) CompleteMCPSignIn(ctx context.Context, authorizationID, callbackURL string) error {
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	ms, ok := c.sess.(interface {
		MCPComplete(context.Context, *rpc.MCPOauthCompleteRequest) (*rpc.SessionMCPOauthCompleteResult, error)
	})
	if !ok {
		return agentapi.ErrUnsupported
	}
	res, err := ms.MCPComplete(ctx, &rpc.MCPOauthCompleteRequest{AuthorizationID: authorizationID, CallbackURL: callbackURL})
	if err != nil || res == nil {
		return errors.New("the provider could not complete MCP sign-in; start the sign-in again")
	}
	return nil
}

// mcpTool is a server's tool with its display title and behavior hints.
func mcpTool(t rpc.MCPTools) agentapi.MCPTool {
	out := agentapi.MCPTool{Name: t.Name, Description: clip(displaytext.Sanitize(deref(t.Description)), maxErrorText), Title: deref(t.Title)}
	if a := t.Annotations; a != nil {
		out.Title = cmp.Or(out.Title, deref(a.Title))
		out.ReadOnly, out.Destructive, out.Idempotent, out.OpenWorld = a.ReadOnlyHint, a.DestructiveHint, a.IdempotentHint, a.OpenWorldHint
	}
	out.Title = clip(displaytext.Sanitize(out.Title), 256)
	return out
}
