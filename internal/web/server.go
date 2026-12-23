package web

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// The placeholder keeps source-only checkouts buildable; release tags include dist.
//
//go:embed all:dist*
var embedded embed.FS

const (
	maxBodyBytes      = 1 << 20
	maxLoginBytes     = 4 << 10
	loginReadWait     = 10 * time.Second
	heartbeatInterval = 15 * time.Second
	streamWriteWait   = 15 * time.Second
	maxLoggedValue    = 512
	contentSecurity   = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
	// frameDocument is the only response with another policy: the document
	// Mermaid renders in (docs/reference/web-design-notes.md, "Diagrams in a sandboxed frame"). The page
	// embeds it with sandbox="allow-scripts" and no allow-same-origin, so its
	// origin is opaque: it holds no cookie and, with connect-src 'none', can
	// reach no route. Its requests carry no cookie either, so a sign-in proxy in
	// front of the service would answer a separate script with a redirect to
	// its login page: the one script is inline, and framePolicy allows exactly
	// that script by its hash. Inline styles are allowed because Mermaid's SVG
	// needs them.
	frameDocument = "diagram-frame.html"
	// viewSecurity replaces the policy for a file of a Task's directory opened
	// in its own tab or the app's preview, such as an HTML report: its scripts run
	// and it loads what it likes, but without allow-same-origin its origin is
	// opaque, so it holds no cookie, cannot read this service's responses and
	// cannot reach the opener or navigate the top level.
	// connect-src and form-action 'none' stop fetch, WebSockets and form
	// posts, at the cost of calls to outside APIs. They do not keep the page's
	// data in: the address of an image, script or window it opens can carry
	// data to any host. In a tab of its own the page can also look like any
	// other, UAM's sign-in page included. A page is as trusted as its author.
	viewSecurity = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; connect-src 'none'; form-action 'none'; frame-ancestors 'self'"
	// mediaSecurity replaces viewSecurity for PDFs, audio and video: browsers
	// refuse to run their built-in PDF and media viewers in a sandboxed
	// document, and these types run no page script when served as their own
	// type under nosniff.
	mediaSecurity = "frame-ancestors 'self'"
	// fileKeyRoute is the view route under a file key (fileKey), the one
	// route that checks its own credential instead of the cookie.
	fileKeyRoute = "GET /api/sessions/{id}/files/key/{key}/{path...}"
	// indexDocument is the app's page, served for every client-side route.
	indexDocument = "index.html"
	// serviceWorker is the app's service worker; it must sit at the root to
	// control the whole app.
	serviceWorker = "sw.js"
	noCache       = "no-cache"
)

// Header names.
const (
	headerAcceptEncoding     = "Accept-Encoding"
	headerCacheControl       = "Cache-Control"
	headerContentDisposition = "Content-Disposition"
	headerContentEncoding    = "Content-Encoding"
	headerContentSecurity    = "Content-Security-Policy"
	headerContentType        = "Content-Type"
	headerContentTypeOptions = "X-Content-Type-Options"
	headerFrameOptions       = "X-Frame-Options"
)

// permissionsPolicy turns off device and sensor features UAM does not use,
// on its pages and on the files it shows. Clipboard writes stay allowed on
// the page's own origin, for the copy buttons.
const permissionsPolicy = "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), clipboard-write=(self)"

// ServerConfig configures the HTTP interface.
type ServerConfig struct {
	Manager *Manager
	// Token is the required access token browsers present at /api/login.
	Token string
	// PublicOrigins are validated origins (scheme://host[:port]) of same-host
	// reverse proxies. Authentication is bound to the request Host.
	PublicOrigins []string
	Version       string
	// Assets overrides the embedded frontend (tests).
	Assets fs.FS
	// LogHeaders logs one record per request with its headers (credentials
	// redacted) and the outcome of the checks in ServeHTTP.
	LogHeaders bool
	// grantTempDir and grantRuntimeDir override os.TempDir() and
	// daemonruntime.DefaultDir() for tempGrants in tests.
	grantTempDir    string
	grantRuntimeDir string
}

// Server is the HTTP handler for the web interface.
type Server struct {
	probeMu      sync.Mutex
	probeTargets [16]probeTarget

	m *Manager
	// keyMu guards what sign-ins are checked against, which signOutOthers
	// replaces: the access token, the signing secret, the key made of both
	// that signs cookies and file keys (signingKey), and the sign-in kept
	// with the key before it.
	keyMu      sync.RWMutex
	token      string
	signSecret string
	signKey    []byte
	kept       keptSignIn
	// signOutMu admits one signOutOthers at a time.
	signOutMu sync.Mutex
	// saveKey is SetToken; tests replace it.
	saveKey func(path, token string) error
	// open are the API requests being answered, by sign-in.
	open      openRequests
	headerLog bool
	csrf      *http.CrossOriginProtection
	assets    fs.FS
	version   string
	started   time.Time // when this server was built, for Meta.Started
	mux       *http.ServeMux
	heartbeat time.Duration
	grants    *tempGrants
	// revoked is the set of session cookies Log out ended before their expiry.
	revoked *revokedSessions
	// signIns limits access-token checks by sign-in.
	signIns *signInLimiter
	// terminalOrigins are the public origins as WebSocket origin patterns.
	terminalOrigins []string
	// mcpCallbackOrigins are configured HTTPS origins indexed by exact Host.
	mcpCallbackOrigins map[string]string
	// frameSecurity and frameETag are framePolicy's for the embedded frame document.
	frameSecurity, frameETag string
	// publicOrigins are the normalised public origins.
	publicOrigins []string
	// health is the last run of the Health page's checks.
	health healthState
	// backupUploadLimit caps a backup upload's body; tests lower it.
	backupUploadLimit int64
	// uploadWait is how long an upload may send nothing; tests lower it.
	uploadWait time.Duration
}

// NewServer validates cfg and builds the handler.
func NewServer(cfg ServerConfig) (*Server, error) {
	if cfg.Manager == nil || cfg.Token == "" {
		return nil, errors.New("web server needs a manager and an access token")
	}
	if err := ValidateToken(cfg.Token); err != nil {
		return nil, fmt.Errorf("web server access token: %w", err)
	}
	s := &Server{
		m: cfg.Manager, token: cfg.Token, headerLog: cfg.LogHeaders,
		csrf: http.NewCrossOriginProtection(), assets: cfg.Assets, version: cfg.Version, heartbeat: heartbeatInterval,
		signIns: newSignInLimiter(), saveKey: SetToken, started: time.Now().UTC(), backupUploadLimit: backup.MaxTotalBytes, uploadWait: uploadIdleWait,
	}
	for _, origin := range cfg.PublicOrigins {
		normalized, err := NormalizePublicOrigin(origin)
		if err != nil {
			return nil, err
		}
		s.terminalOrigins = append(s.terminalOrigins, originPattern(normalized))
		s.publicOrigins = append(s.publicOrigins, normalized)
		u, _ := url.Parse(normalized)
		if u.Scheme == "https" {
			if s.mcpCallbackOrigins == nil {
				s.mcpCallbackOrigins = map[string]string{}
			}
			s.mcpCallbackOrigins[u.Host] = normalized
		}
	}
	if s.assets == nil {
		sub, err := fs.Sub(embedded, "dist")
		if err != nil {
			return nil, fmt.Errorf("embedded web assets: %w", err)
		}
		if _, err := fs.Stat(sub, indexDocument); err != nil {
			return nil, errors.New("web assets are not built; run make build or make install, or install a release tag")
		}
		s.assets = sub
		s.frameSecurity, s.frameETag = embeddedFramePolicy(sub)
	} else {
		frame, _ := fs.ReadFile(s.assets, frameDocument)
		s.frameSecurity, s.frameETag = framePolicy(frame)
	}
	if s.m.store == nil || s.m.ctx == nil {
		return nil, errors.New("web server needs persistent manager state")
	}
	signingSecret, err := LoadOrCreateToken(filepath.Join(filepath.Dir(s.m.store.Path()), signingKeyFileName))
	if err != nil {
		return nil, fmt.Errorf("signing key: %w", err)
	}
	s.signSecret, s.signKey = signingSecret, signingKey(signingSecret, s.token)
	s.kept = readKeptSignIn(filepath.Join(filepath.Dir(s.m.store.Path()), keptSignInFileName), s.signKey)
	s.signIns.known = s.knownBrowser
	s.revoked, err = openRevokedSessions(filepath.Join(filepath.Dir(s.m.store.Path()), signedOutFileName))
	if err != nil {
		return nil, err
	}
	s.grants = newTempGrants(s.m, cfg.grantTempDir, cfg.grantRuntimeDir)
	s.routes()
	return s, nil
}

// NormalizePublicOrigin validates a --public-origin value and returns it as
// scheme://host[:port].
func NormalizePublicOrigin(origin string) (string, error) {
	u, err := url.Parse(strings.TrimSuffix(origin, "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil ||
		u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("invalid public origin %q: want http(s)://host[:port]", origin)
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

func (s *Server) routes() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/auth", s.handleAuth)
	mux.HandleFunc("POST /api/login", s.handleLogin)
	mux.HandleFunc("POST /api/logout", s.handleLogout)
	mux.HandleFunc("POST /api/logout/others", s.handleSignOutOthers)
	mux.HandleFunc("POST /api/access-token", s.handleNewAccessToken)
	mux.HandleFunc("GET /api/meta", s.handleMeta)
	mux.HandleFunc("GET /api/projects", s.handleProjects)
	mux.HandleFunc("POST /api/projects", s.handleAddProject)
	mux.HandleFunc("PATCH /api/projects/{id}", s.handleUpdateProject)
	mux.HandleFunc("DELETE /api/projects/{id}", s.handleRemoveProject)
	mux.HandleFunc("POST /api/projects/{id}/icon", s.handleProjectIcon)
	mux.HandleFunc("GET /api/projects/{id}/icon", s.handleProjectImage)
	mux.HandleFunc("POST /api/projects/{id}/branch-link/detect", s.handleDetectBranchLink)
	mux.HandleFunc("GET /api/check-commands", s.handleCheckCommands)
	mux.HandleFunc("GET /api/settings", s.handleSettings)
	mux.HandleFunc("GET /api/glab", s.handleGlabStatus)
	mux.HandleFunc("PATCH /api/settings", s.handleUpdateSettings)
	mux.HandleFunc("POST /api/settings/custom-models/discover", s.handleDiscoverModels)
	mux.HandleFunc("POST /api/settings/custom-models/test-decision", s.handleTestDecisionModel)
	mux.HandleFunc("POST /api/settle-check", s.handleSettleCheck)
	mux.HandleFunc("GET /api/usage", s.handleUsage)
	mux.HandleFunc("GET /api/usage/tokens", s.handleTokenUsage)
	mux.HandleFunc("GET /api/usage/prices", s.handleTokenPrices)
	mux.HandleFunc("GET /api/providers/{provider}/account", s.handleAccount)
	mux.HandleFunc("POST /api/providers/{provider}/account/sign-in", s.handleSignIn)
	mux.HandleFunc("POST /api/providers/{provider}/account/device", s.handleStartDeviceSignIn)
	mux.HandleFunc("GET /api/providers/{provider}/account/device", s.handleDeviceSignIn)
	mux.HandleFunc("DELETE /api/providers/{provider}/account/device", s.handleCancelDeviceSignIn)
	mux.HandleFunc("DELETE /api/providers/{provider}/account/link", s.handleUnlinkAccount)
	mux.HandleFunc("POST /api/providers/{provider}/account/sign-out", s.handleSignOut)
	mux.HandleFunc("GET /api/providers/{provider}/cli", s.handleProviderCLI)
	mux.HandleFunc("POST /api/providers/{provider}/cli/update", s.handleUpdateProviderCLI)
	mux.HandleFunc("POST /api/providers/{provider}/cli/restart", s.handleRestartProviderCLI)
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/health/report", s.handleHealthReport)
	mux.HandleFunc("GET /api/service", s.handleService)
	mux.HandleFunc("POST /api/service/restart", s.handleRestartService)
	mux.HandleFunc("DELETE /api/service/restart", s.handleCancelRestartService)
	mux.HandleFunc("GET /api/backups", s.handleBackups)
	mux.HandleFunc("POST /api/backups", s.handleStartBackup)
	mux.HandleFunc("DELETE /api/backups/running", s.handleCancelBackup)
	mux.HandleFunc("POST "+backupUploadPath, s.limitUploads(make(chan struct{}, 1), errBackupUpload, s.handleUploadBackup))
	mux.HandleFunc("GET /api/backups/{id}/download", s.handleDownloadBackup)
	mux.HandleFunc("DELETE /api/backups/{id}", s.handleDeleteBackup)
	mux.HandleFunc("POST /api/backups/{id}/preview", s.handlePreviewBackup)
	mux.HandleFunc("POST /api/backups/{id}/restore", s.handleRestoreBackup)
	mux.HandleFunc("GET /api/utility", s.handleUtility)
	mux.HandleFunc("GET /api/push", s.handlePushKey)
	mux.HandleFunc("POST /api/push/subscribe", s.handlePushSubscribe)
	mux.HandleFunc("POST /api/push/unsubscribe", s.handlePushUnsubscribe)
	mux.HandleFunc("POST /api/viewing", s.handleViewing)
	mux.HandleFunc("POST /api/read", s.handleRead)
	mux.HandleFunc("GET /api/fs/dirs", s.handleListDirs)
	mux.HandleFunc("POST /api/fs/dirs", s.handleMakeDir)
	mux.HandleFunc("GET /api/projects/{id}/files", s.handleProjectFiles)
	mux.HandleFunc("GET /api/projects/{id}/branches", s.handleProjectBranches)
	mux.HandleFunc("GET /api/worktrees", s.handleWorktrees)
	mux.HandleFunc("GET /api/session-stats", s.handleSessionStats)
	mux.HandleFunc("POST /api/worktrees/remove", s.handleRemoveWorktree)
	mux.HandleFunc("GET /api/projects/{id}/previous", s.handlePrevious)
	mux.HandleFunc("POST /api/projects/{id}/terminal/run", s.handleRunCommand)
	mux.HandleFunc("POST /api/projects/{id}/terminal/cancel", s.handleCancelCommand)
	mux.HandleFunc("GET /api/projects/{id}/agents", s.handleTaskAgents)
	mux.HandleFunc("GET /api/projects/{id}/step-agents", s.handleStepAgents)
	mux.HandleFunc("GET /api/step-agents", s.handleStepAgents)
	mux.HandleFunc("GET /api/projects/{id}/skills", s.handleSkillOptions)
	mux.HandleFunc("GET /api/previous/counts", s.handlePreviousCounts)
	mux.HandleFunc("POST /api/projects/{id}/previous/{conversation_id}/import", s.handleImport)
	mux.HandleFunc("GET /api/sessions", s.handleList)
	mux.HandleFunc("POST /api/sessions", s.handleCreate)
	mux.HandleFunc("GET /api/sessions/{id}", s.handleDetail)
	mux.HandleFunc("GET /api/sessions/{id}/history", s.handleHistoryPage)
	mux.HandleFunc("PATCH /api/sessions/{id}", s.handlePatch)
	mux.HandleFunc("DELETE /api/sessions/{id}", s.handleDelete)
	mux.HandleFunc("GET /api/sessions/{id}/subagents", s.handleSubagents)
	mux.HandleFunc("GET /api/sessions/{id}/fusion", s.handleFusion)
	mux.HandleFunc("GET /api/sessions/{id}/subagents/{agent_id}", s.handleSubagent)
	mux.HandleFunc("POST /api/sessions/{id}/subagents/{agent_id}/cancel", s.handleCancelSubagent)
	mux.HandleFunc("POST /api/sessions/{id}/background-tasks/{task_id}/cancel", s.handleCancelBackgroundTask)
	mux.HandleFunc("GET /api/sessions/{id}/background-tasks/{task_id}/output", s.handleBackgroundOutput)
	mux.HandleFunc("POST /api/sessions/{id}/subagents/{agent_id}/prompt", s.handlePromptSubagent)
	mux.HandleFunc("POST /api/sessions/{id}/prompt", s.handlePrompt)
	mux.HandleFunc("POST /api/sessions/{id}/command", s.handleCommand)
	mux.HandleFunc("GET /api/sessions/{id}/commands", s.handleCommands)
	mux.HandleFunc("GET /api/sessions/{id}/context", s.handleContextBreakdown)
	mux.HandleFunc("GET /api/sessions/{id}/context/heaviest", s.handleContextHeaviest)
	mux.HandleFunc("GET /api/sessions/{id}/budget/prediction", s.handleBudgetPrediction)
	mux.HandleFunc("GET /api/sessions/{id}/files", s.handleFileList((*Manager).Files))
	mux.HandleFunc("POST /api/sessions/{id}/files/resolve", s.handleResolveFiles)
	mux.HandleFunc("GET /api/sessions/{id}/files/tree", s.handleTree)
	mux.HandleFunc("GET /api/sessions/{id}/files/raw", s.handleRawImage)
	mux.HandleFunc("GET /api/sessions/{id}/files/view/{path...}", s.handleViewFile)
	mux.HandleFunc(fileKeyRoute, s.handleViewFile)
	mux.HandleFunc("POST /api/sessions/{id}/file-grants", s.handleCreateGrant)
	mux.HandleFunc("DELETE /api/sessions/{id}/file-grants/{grant_id}", s.handleDeleteGrant)
	mux.HandleFunc(grantKeyRoute, s.handleGrantFile)
	mux.HandleFunc("POST /api/sessions/{id}/attachments", s.limitUploads(make(chan struct{}, maxUploads), errTooManyUploads, s.handleUpload))
	mux.HandleFunc("GET /api/sessions/{id}/attachments/{attachment_id}", s.handleAttachment)
	mux.HandleFunc("POST /api/sessions/{id}/queue/resume", s.handleQueueResume)
	mux.HandleFunc("POST /api/sessions/{id}/queue/clear", s.handleQueueClear)
	mux.HandleFunc("DELETE /api/sessions/{id}/queue/{request_id}", s.handleQueueCancel)
	mux.HandleFunc("PUT /api/sessions/{id}/queue/{request_id}", s.handleQueueEdit)
	mux.HandleFunc("POST /api/sessions/{id}/queue/{request_id}/steer", s.handleQueueSteer)
	mux.HandleFunc("POST /api/sessions/{id}/cancel", s.handleCancel)
	mux.HandleFunc("POST /api/sessions/{id}/close", s.handleClose)
	mux.HandleFunc("POST /api/sessions/{id}/settle", s.handlePutAway((*Manager).Settle))
	mux.HandleFunc("POST /api/sessions/{id}/reopen", s.handleStage((*Manager).Reopen))
	mux.HandleFunc("POST /api/sessions/{id}/title", s.handleStage((*Manager).RegenerateTitle))
	mux.HandleFunc("POST /api/sessions/{id}/settle-check", s.handleStage((*Manager).CheckThreadSettle))
	mux.HandleFunc("POST /api/sessions/{id}/pin", s.handleStage((*Manager).Pin))
	mux.HandleFunc("POST /api/sessions/{id}/unpin", s.handleStage((*Manager).Unpin))
	mux.HandleFunc("POST /api/sessions/{id}/settle-suggestions/on", s.handleStage(func(m *Manager, id string) (SessionSummary, error) { return m.SuggestSettle(id, true) }))
	mux.HandleFunc("POST /api/sessions/{id}/settle-suggestions/off", s.handleStage(func(m *Manager, id string) (SessionSummary, error) { return m.SuggestSettle(id, false) }))
	mux.HandleFunc("POST /api/sessions/{id}/archive", s.handlePutAway((*Manager).Archive))
	mux.HandleFunc("GET /api/sessions/{id}/archive", s.handleArchiveCheck)
	mux.HandleFunc("POST /api/sessions/{id}/unarchive", s.handleStage((*Manager).Unarchive))
	mux.HandleFunc("POST /api/sessions/{id}/interactions/{iid}", s.handleAnswer)
	mux.HandleFunc("GET /api/sessions/{id}/plan-reviews/{rid}", s.handlePlanReview)
	mux.HandleFunc("GET /api/sessions/{id}/plan", s.handlePlanDraft)
	mux.HandleFunc("GET /api/sessions/{id}/changes", s.handleChanges)
	mux.HandleFunc("GET /api/sessions/{id}/spec", s.handleSpec)
	mux.HandleFunc("POST /api/sessions/{id}/spec", s.handleSpecAction)
	mux.HandleFunc("GET /api/projects/{id}/spec", s.handleProjectSpec)
	mux.HandleFunc("POST /api/projects/{id}/spec", s.handleProjectSpecAction)
	mux.HandleFunc("POST /api/sessions/{id}/spec/check", s.handleSpecCheck)
	mux.HandleFunc("POST /api/projects/{id}/spec/setup", s.handleProjectSpecSetup)
	mux.HandleFunc("GET /api/spec/extensions", s.handleSpecExtensions)
	mux.HandleFunc("POST /api/projects/{id}/spec/extensions", s.handleProjectSpecExtension)
	mux.HandleFunc("GET /api/projects/{id}/spec/suggestions", s.handleSpecSuggestions)
	mux.HandleFunc("POST /api/projects/{id}/spec/suggestions", s.handleSpecSuggestionAction)
	mux.HandleFunc("GET /api/projects/{id}/spec/issue", s.handleSpecIssueStatus)
	mux.HandleFunc("POST /api/projects/{id}/spec/issue", s.handleSpecIssueRead)
	mux.HandleFunc("GET /api/sessions/{id}/evidence", s.handleTurnEvidence)
	mux.HandleFunc("GET /api/sessions/{id}/references", s.handleReferences)
	mux.HandleFunc("GET /api/sessions/{id}/usage-metrics", s.handleTaskUsageMetrics)
	mux.HandleFunc("GET /api/sessions/{id}/time-split", s.handleTaskTimeSplit)
	mux.HandleFunc("POST /api/sessions/{id}/aside", s.handleAside)
	mux.HandleFunc("POST /api/sessions/{id}/diagram-graph", s.handleDiagramGraph)
	mux.HandleFunc("GET /api/sessions/{id}/asides", s.handleAsides)
	mux.HandleFunc("GET /api/sessions/{id}/turns/{timing_id}/todos", s.handleTurnTodos)
	mux.HandleFunc("GET /api/sessions/{id}/todos/history", s.handleTodoHistory)
	mux.HandleFunc("GET /api/sessions/{id}/turns/{timing_id}/changes", s.handleTurnChanges)
	mux.HandleFunc("GET /api/sessions/{id}/changes/file", s.handleFileChange)
	mux.HandleFunc("POST /api/sessions/{id}/changes/revert", s.handleRevertChange)
	s.registerGitLabRoutes(mux)
	mux.HandleFunc("GET /api/sessions/{id}/git", s.handleGitState)
	mux.HandleFunc("POST /api/sessions/{id}/git/init", s.handleGitInit)
	mux.HandleFunc("POST /api/sessions/{id}/git/branch", s.handleSwitchBranch)
	mux.HandleFunc("GET /api/events", s.handleEvents)
	mux.HandleFunc("GET /api/events/detail", s.handleDetailEvents)
	mux.HandleFunc("POST /api/events/watch", s.handleWatch)
	mux.HandleFunc("GET "+eventSocketPath, s.handleEventSocket)
	mux.HandleFunc("GET /api/sessions/{id}/items/{item_id}", s.handleItemBody)
	mux.HandleFunc("GET /api/sessions/{id}/items/{item_id}/diff", s.handleItemDiff)
	mux.HandleFunc("GET /api/sessions/{id}/subagents/{agent_id}/history", s.handleHistoryPage)
	s.m.features.routes(mux)
	s.chartRoutes(mux)
	s.artifactRoutes(mux)
	s.surfaceRoutes(mux)
	s.messageRoutes(mux)
	s.routineRoutes(mux)
	s.assistRoutes(mux)
	s.directoryRoutes(mux)
	s.specsRepoRoutes(mux)
	s.sessionGrantRoutes(mux)
	s.mcpRoutes(mux)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.HandleFunc("/", s.handleStatic)
	s.mux = mux
}

func isAPI(p string) bool { return p == "/api" || strings.HasPrefix(p, "/api/") }

func safeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

// otherOrigin reports a request a browser sent from a page of another
// origin, one of the same site included. Clients that are not browsers send
// no Sec-Fetch-Site.
func otherOrigin(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return site != "" && site != "same-origin" && site != "none"
}

// ServeHTTP applies the security checks every request passes before routing.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set(headerContentSecurity, contentSecurity)
	h.Set(headerContentTypeOptions, "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set(headerFrameOptions, "DENY")
	h.Set("Permissions-Policy", permissionsPolicy)
	// A browser that reached UAM over HTTPS keeps using HTTPS for this host
	// name for a year.
	if s.secureRequest(r) {
		h.Set("Strict-Transport-Security", "max-age=31536000")
	}
	api := isAPI(r.URL.Path)
	if api {
		h.Set(headerCacheControl, "no-store")
	}
	// The SDK-issued pending state authorizes this fixed callback. Never pass
	// its query or headers through request logging.
	if r.URL.Path == mcpCallbackPath {
		s.handleMCPCallback(w, r)
		return
	}
	// Any Host can reach sign-in and static assets. Cookies and file keys
	// are Host-bound, so another Host cannot reuse their authentication.
	if !safeMethod(r.Method) {
		if err := s.csrf.Check(r); err != nil {
			s.refuse(w, r, http.StatusForbidden, "cross-origin request rejected")
			return
		}
		// A DELETE without a body has no content to type; every other
		// state change must be JSON, except an attachment upload, whose body
		// is the file. Its type, like JSON, is not one a cross-site form can
		// send, and it gets its own size cap.
		bodyless := r.Method == http.MethodDelete && r.ContentLength == 0
		limit := int64(maxBodyBytes)
		switch {
		case r.Method == http.MethodPost && uploadPath(r.URL.Path):
			if !hasMediaType(r.Header.Get(headerContentType), "application/octet-stream") {
				s.refuse(w, r, http.StatusUnsupportedMediaType, "attachment uploads must use Content-Type: application/octet-stream")
				return
			}
			limit = maxUploadBytes
		case r.Method == http.MethodPost && r.URL.Path == backupUploadPath:
			if !hasMediaType(r.Header.Get(headerContentType), "application/octet-stream") {
				s.refuse(w, r, http.StatusUnsupportedMediaType, "backup uploads must use Content-Type: application/octet-stream")
				return
			}
			limit = s.backupUploadLimit
		case !bodyless && !jsonContentType(r.Header.Get(headerContentType)):
			s.refuse(w, r, http.StatusUnsupportedMediaType, "requests must use Content-Type: application/json")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
	}
	if api {
		var done func()
		r, done = s.holdOpen(w, r)
		defer done()
	}
	// The event socket serves its stream through ServeHTTP, which checks that
	// request; it carries a refusal as the stream's status, as EventSource
	// sees it.
	if api && r.URL.Path != "/api/auth" && r.URL.Path != "/api/login" && r.URL.Path != eventSocketPath && !s.authenticated(r) && !s.fileKeyRequest(r) {
		letRefusalOut(w, r)
		s.refuse(w, r, http.StatusUnauthorized, "authentication required")
		return
	}
	s.logRequest(r, "allowed", 0)
	serveCompressed(w, r, s.mux)
}

// fileKeyRequest reports whether r is for the file key route, whose handler
// checks the key.
func (s *Server) fileKeyRequest(r *http.Request) bool {
	_, pattern := s.mux.Handler(r)
	return pattern == fileKeyRoute || pattern == grantKeyRoute || pattern == artifactKeyRoute
}

// refuse answers a request the checks turn away. Its body is never read, but
// the server still reads some of it before replying, so bound how long a
// slow sender can hold the connection, as handleLogin does.
func (s *Server) refuse(w http.ResponseWriter, r *http.Request, status int, msg string) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
	s.logRequest(r, msg, status)
	writeError(w, status, msg)
}

// logRequest is --log-headers: one record per request, written where the
// checks decide. Credential headers are redacted, values are capped, and
// bodies are never read (/api/login carries the token in its body). The JSON
// logger escapes CR and LF, so a header value cannot forge a record.
func (s *Server) logRequest(r *http.Request, outcome string, status int) {
	if !s.headerLog {
		return
	}
	headers := make(map[string][]string, len(r.Header))
	for name, values := range r.Header {
		logged := make([]string, len(values))
		for i, v := range values {
			logged[i] = redactHeaderValue(name, v)
		}
		headers[name] = logged
	}
	args := []any{"method", r.Method, "path", capLogValue(redactKeyURL(r.URL.RequestURI())), "remote", r.RemoteAddr,
		"host", capLogValue(r.Host), "headers", headers, "outcome", outcome}
	if status != 0 {
		args = append(args, "status", status)
	}
	log.Info("web request", args...)
}

// credentialHints are name fragments of headers that can carry a credential:
// Cookie, Authorization and Proxy-Authorization, and custom ones such as
// X-Api-Key, X-Auth-Token or a proxy's JWT assertion.
var credentialHints = []string{"auth", "cookie", "token", "key", "secret", "session", "jwt", "signature", "password", "credential"}

// redactHeaderValue is the logged form of one header value: a placeholder
// when the header can carry a credential, otherwise the value, capped.
func redactHeaderValue(name, value string) string {
	lower := strings.ToLower(name)
	for _, hint := range credentialHints {
		if strings.Contains(lower, hint) {
			return redactedValue
		}
	}
	return capLogValue(redactKeyURL(value))
}

func capLogValue(v string) string {
	if len(v) > maxLoggedValue {
		return v[:maxLoggedValue] + "…"
	}
	return v
}

func jsonContentType(value string) bool { return hasMediaType(value, "application/json") }

func hasMediaType(value, want string) bool {
	mediaType, _, err := mime.ParseMediaType(value)
	return err == nil && mediaType == want
}

// uploadPath matches exactly POST /api/sessions/{id}/attachments.
func uploadPath(p string) bool {
	ok, _ := path.Match("/api/sessions/*/attachments", p)
	return ok
}

func writeJSON(w http.ResponseWriter, status int, v any) { feature.WriteJSON(w, status, v) }

// respond answers v with status, or err as a failure:
// respond(w, http.StatusOK)(s.m.Summary(id)).
func respond(w http.ResponseWriter, status int) func(any, error) { return feature.Respond(w, status) }

func writeError(w http.ResponseWriter, status int, msg string) { feature.WriteError(w, status, msg) }

func writeFailure(w http.ResponseWriter, err error) { feature.WriteFailure(w, err) }

func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

// decodeOptionalBody is decodeBody for a body that may be empty, which
// leaves v as it is.
func decodeOptionalBody(w http.ResponseWriter, r *http.Request, v any) bool {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
		} else {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
		}
		return false
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return true
	}
	r.Body = io.NopCloser(bytes.NewReader(data))
	return decodeBody(w, r, v)
}

func (s *Server) handleAuth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"authenticated": s.authenticated(r), "required": true})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	// Login needs no cookie, so bound how long and how much a client may send
	// before it is judged; slow senders must not hold connections open.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
	r.Body = http.MaxBytesReader(w, r.Body, maxLoginBytes)
	var body struct {
		Token string `json:"token"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if wait := s.signIns.admit(r); wait > 0 {
		log.Warn("web login limited", "remote", r.RemoteAddr, "client", signInClient(r))
		setRetryAfter(w, wait)
		writeError(w, http.StatusTooManyRequests, "too many sign-in attempts; try again later")
		return
	}
	// Compare digests: ConstantTimeCompare returns early on a length
	// mismatch, and an owner-set token's length is part of the secret.
	token, key := s.accessToken()
	given, want := sha256.Sum256([]byte(strings.TrimSpace(body.Token))), sha256.Sum256([]byte(token))
	if subtle.ConstantTimeCompare(given[:], want[:]) != 1 {
		log.Warn("web login rejected", "remote", r.RemoteAddr, "client", signInClient(r))
		writeError(w, http.StatusUnauthorized, "invalid access token")
		return
	}
	s.signIns.succeeded(r)
	now := time.Now().Unix()
	s.setCookie(w, r, cookieName, "/", sessionCookie(key, r.Host, now+cookieMaxAge), cookieMaxAge)
	s.setCookie(w, r, knownCookieName, "/api/login", knownCookie(key, r.Host, now+knownMaxAge), knownMaxAge)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	// The route is behind authentication, so the cookie verified: end its
	// session on the server too, or a copy of it would work until it expires.
	// Other browsers' cookies have their own MAC and stay signed in. The file
	// views opened under the session end with it; they can outlive its cookie
	// by up to fileKeyTTL. Its open requests end now, but for this one.
	if mac, exp, ok := s.sessionMAC(r); ok {
		now := time.Now().Unix()
		// Both are recorded even when a save fails: the set still holds in
		// this process.
		err := s.revoked.revoke(fileSession(mac), max(exp, now+int64(fileKeyTTL/time.Second)), now)
		if sessionErr := s.revoked.revoke(mac, exp, now); sessionErr != nil {
			err = sessionErr
		}
		if err != nil {
			log.Warn("web logout: the signed-out session may come back after a restart", "err", err)
		}
		session, asking := fileSession(mac), openRequestOf(r)
		s.open.end(errSignedOut, func(r *openRequest) bool { return r.session == session && r != asking })
	}
	s.setCookie(w, r, cookieName, "/", "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMeta(w http.ResponseWriter, _ *http.Request) {
	s.m.RefreshModels()
	meta := Meta{Version: s.version, Providers: s.m.Providers(), RecentWorkdirs: s.m.RecentWorkdirs(), Service: s.m.serviceMeta(), Disk: s.m.Disk(), OutputStyles: builtinOutputStyles, Started: s.started}
	if roots, err := s.grants.rootsForUse(); err == nil {
		meta.TempRoot, meta.TempRootAliases = roots.canonical, roots.aliases
	}
	writeJSON(w, http.StatusOK, meta)
}

func (s *Server) handleProjects(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string][]Project{"projects": s.m.Projects()})
}

func (s *Server) handleAddProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Dir  string `json:"dir"`
		Name string `json:"name"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusCreated)(s.m.AddProject(body.Dir, body.Name))
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		projectPatch
		// Skills is a list of skill names, or null for every skill.
		Skills json.RawMessage `json:"skills"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Name == nil && body.BranchLink == nil && body.OutputStyle == nil && body.Skills == nil && body.BranchPrefix == nil && body.CheckCommand == nil && body.SetupCommand == nil && body.Badge == nil && body.StepAgents == nil {
		writeError(w, http.StatusBadRequest, "name, branch_link, output_style, skills, branch_prefix, check_command, setup_command, step_agents or badge is required")
		return
	}
	if body.Skills != nil {
		body.skills = &skillsPatch{}
		if json.Unmarshal(body.Skills, &body.skills.list) != nil {
			writeError(w, http.StatusBadRequest, "skills must be a list of skill names or null")
			return
		}
	}
	respond(w, http.StatusOK)(s.m.patchProject(r.PathValue("id"), body.projectPatch))
}

func (s *Server) handleRemoveProject(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.RemoveProject(r.PathValue("id")))
}

func (s *Server) handleSettings(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.lookSettingsSDD())
}

// handleUpdateSettings refuses a key it does not know, so a misspelt
// setting is an error rather than a silent no-op.
func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var body map[string]json.RawMessage
	if !decodeBody(w, r, &body) {
		return
	}
	var patch SettingsPatch
	for key, raw := range body {
		switch key {
		case "token_prices":
			var prices map[string]map[string]store.WebTokenPrice
			if json.Unmarshal(raw, &prices) != nil || prices == nil {
				writeError(w, http.StatusBadRequest, "token_prices must map providers and models to input/output prices and optional cache prices")
				return
			}
			patch.TokenPrices = &prices
		case "default_project_dir":
			patch.DefaultProjectDir = new(string)
			if string(raw) == "null" || json.Unmarshal(raw, patch.DefaultProjectDir) != nil {
				writeError(w, http.StatusBadRequest, "default_project_dir must be a string")
				return
			}
		case "worktrees_dir":
			patch.WorktreesDir = new(string)
			if string(raw) == "null" || json.Unmarshal(raw, patch.WorktreesDir) != nil {
				writeError(w, http.StatusBadRequest, "worktrees_dir must be a string")
				return
			}
		case "branch_prefix":
			patch.BranchPrefix = new(string)
			if string(raw) == "null" || json.Unmarshal(raw, patch.BranchPrefix) != nil {
				writeError(w, http.StatusBadRequest, "branch_prefix must be a string")
				return
			}
		case "spec_tools", "speckit_enabled", "openspec_enabled":
			var enabled bool
			if json.Unmarshal(raw, &enabled) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, key+" must be true or false")
				return
			}
			switch key {
			case "spec_tools":
				patch.SpecTools = &enabled
			case "speckit_enabled":
				patch.SpecKitEnabled = &enabled
			case "openspec_enabled":
				patch.OpenSpecEnabled = &enabled
			}
		case "sdd_suggest_extensions":
			patch.SDDSuggestExtensions = new(bool)
			if json.Unmarshal(raw, patch.SDDSuggestExtensions) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "sdd_suggest_extensions must be true or false")
				return
			}
		case "sdd_step_agents":
			patch.SDDStepAgents = new(bool)
			if json.Unmarshal(raw, patch.SDDStepAgents) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "sdd_step_agents must be true or false")
				return
			}
		case "sdd_step_agent_map":
			var agents map[string]string
			if json.Unmarshal(raw, &agents) != nil {
				writeError(w, http.StatusBadRequest, "sdd_step_agent_map must map step keys to agent IDs")
				return
			}
			patch.SDDStepAgentMap = &agents
		case "sdd_gitlab_issues":
			patch.SDDGitLabIssues = new(bool)
			if json.Unmarshal(raw, patch.SDDGitLabIssues) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "sdd_gitlab_issues must be true or false")
				return
			}
		case "sdd_extension_steps":
			patch.SDDExtensionSteps = new(bool)
			if json.Unmarshal(raw, patch.SDDExtensionSteps) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "sdd_extension_steps must be true or false")
				return
			}
		case "spec_auto_run":
			patch.SpecAutoRun = new(bool)
			if json.Unmarshal(raw, patch.SpecAutoRun) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "spec_auto_run must be true or false")
				return
			}
		case "sdd_specs_repo":
			patch.SDDSpecsRepo = new(bool)
			if json.Unmarshal(raw, patch.SDDSpecsRepo) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "sdd_specs_repo must be true or false")
				return
			}
		case "sdd_speckit_constitution", "sdd_speckit_catalogs", "sdd_openspec_config":
			value := new(string)
			if string(raw) == "null" || json.Unmarshal(raw, value) != nil {
				writeError(w, http.StatusBadRequest, key+" must be a string")
				return
			}
			patch.setSDD(key, value)
		case "sdd_speckit_first_existing", "sdd_speckit_first_new", "sdd_openspec_first_existing", "sdd_openspec_first_new":
			// Decoding would turn invalid UTF-8 into U+FFFD and save it.
			if !utf8.Valid(raw) {
				writeError(w, http.StatusBadRequest, key+" must be valid UTF-8")
				return
			}
			value := new(string)
			if string(raw) == "null" || json.Unmarshal(raw, value) != nil {
				writeError(w, http.StatusBadRequest, key+" must be a string")
				return
			}
			patch.SDDFirst[sddFirstIndex(key)] = value
		case "sdd_first_reset":
			var names []string
			if json.Unmarshal(raw, &names) != nil || names == nil {
				writeError(w, http.StatusBadRequest, "sdd_first_reset must be a list of first-step text names")
				return
			}
			for _, name := range names {
				i := sddResetIndex(name)
				if i < 0 {
					writeError(w, http.StatusBadRequest, "sdd_first_reset names unknown text "+name)
					return
				}
				patch.SDDFirstReset[i] = true
			}
		case "trusted_domains":
			var list []string
			if json.Unmarshal(raw, &list) != nil || list == nil {
				writeError(w, http.StatusBadRequest, "trusted_domains must be a list of domains")
				return
			}
			patch.TrustedDomains = &list
		case "send_default":
			patch.SendDefault = new(string)
			if json.Unmarshal(raw, patch.SendDefault) != nil {
				writeError(w, http.StatusBadRequest, "send_default must be a string")
				return
			}
		case "terminal":
			patch.Terminal = new(bool)
			if json.Unmarshal(raw, patch.Terminal) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "terminal must be true or false")
				return
			}
		case "hidden_models":
			if patch.HiddenModels = hiddenModelsBody(raw); patch.HiddenModels == nil {
				writeError(w, http.StatusBadRequest, "hidden_models must map providers to lists of model IDs")
				return
			}
		case "decision_model":
			if json.Unmarshal(raw, &patch.DecisionModel) != nil || patch.DecisionModel == nil {
				writeError(w, http.StatusBadRequest, "decision_model must be a string")
				return
			}
		case "title_model":
			if json.Unmarshal(raw, &patch.TitleModel) != nil || patch.TitleModel == nil {
				writeError(w, http.StatusBadRequest, "title_model must map providers to model IDs")
				return
			}
		case "custom_models":
			// key_present is output only; any other unknown entry key is ignored.
			var list []store.WebCustomModel
			if json.Unmarshal(raw, &list) != nil || list == nil {
				writeError(w, http.StatusBadRequest, "custom_models must be a list of custom models")
				return
			}
			patch.CustomModels = &list
		case "gitlab_auto_investigate":
			patch.GitLabAutoInvestigate = new(bool)
			if json.Unmarshal(raw, patch.GitLabAutoInvestigate) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "gitlab_auto_investigate must be true or false")
				return
			}
		case "gitlab_hosts":
			// token_present and token_error are output only; a token is write-only.
			var list []GitLabHostPatch
			if json.Unmarshal(raw, &list) != nil || list == nil {
				writeError(w, http.StatusBadRequest, "gitlab_hosts must be a list of GitLab hosts")
				return
			}
			patch.GitLabHosts = &list
		case "gitlab_mr_prompt":
			patch.GitLabMRPrompt = new(string)
			if json.Unmarshal(raw, patch.GitLabMRPrompt) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "gitlab_mr_prompt must be a string")
				return
			}
		case "github_mcp":
			patch.GitHubMCP = new(bool)
			if json.Unmarshal(raw, patch.GitHubMCP) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "github_mcp must be true or false")
				return
			}
		case "thread_messages":
			patch.ThreadMessages = new(bool)
			if json.Unmarshal(raw, patch.ThreadMessages) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "thread_messages must be true or false")
				return
			}
		case "autopilot":
			patch.Autopilot = new(bool)
			if json.Unmarshal(raw, patch.Autopilot) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "autopilot must be true or false")
				return
			}
		case "allow_all_launch":
			patch.AllowAllLaunch = new(bool)
			if json.Unmarshal(raw, patch.AllowAllLaunch) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "allow_all_launch must be true or false")
				return
			}
		case "commit_prompt":
			patch.CommitPrompt = new(string)
			if json.Unmarshal(raw, patch.CommitPrompt) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "commit_prompt must be a string")
				return
			}
		case "output_styles":
			patch.OutputStyles = new([]store.WebOutputStyle)
			if json.Unmarshal(raw, patch.OutputStyles) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "output_styles must be a list of {name, text}")
				return
			}
		case "output_style":
			patch.OutputStyle = new(string)
			if json.Unmarshal(raw, patch.OutputStyle) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "output_style must be a string")
				return
			}
		case "coauthor":
			patch.CoAuthor = new(store.WebCoAuthor)
			if json.Unmarshal(raw, patch.CoAuthor) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "coauthor must be an object with enabled and name")
				return
			}
		case "suggest_replies":
			patch.SuggestReplies = new(bool)
			if json.Unmarshal(raw, patch.SuggestReplies) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "suggest_replies must be true or false")
				return
			}
		case "suggest_settle":
			patch.SuggestSettle = new(bool)
			if json.Unmarshal(raw, patch.SuggestSettle) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "suggest_settle must be true or false")
				return
			}
		case "check_gate":
			patch.CheckGate = new(bool)
			if json.Unmarshal(raw, patch.CheckGate) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "check_gate must be true or false")
				return
			}
		case "failure_retry":
			patch.FailureRetry = new(bool)
			if json.Unmarshal(raw, patch.FailureRetry) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "failure_retry must be true or false")
				return
			}
		case "retitle_threads":
			patch.RetitleThreads = new(bool)
			if json.Unmarshal(raw, patch.RetitleThreads) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "retitle_threads must be true or false")
				return
			}
		case "auto_mode_recovery":
			patch.AutoModeRecovery = new(bool)
			if json.Unmarshal(raw, patch.AutoModeRecovery) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "auto_mode_recovery must be true or false")
				return
			}
		case "resume_interrupted":
			patch.ResumeInterrupted = new(bool)
			if json.Unmarshal(raw, patch.ResumeInterrupted) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "resume_interrupted must be true or false")
				return
			}
		case "review_feedback":
			patch.ReviewFeedback = new(bool)
			if json.Unmarshal(raw, patch.ReviewFeedback) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "review_feedback must be true or false")
				return
			}
		case "merge_when_green":
			patch.MergeWhenGreen = new(bool)
			if json.Unmarshal(raw, patch.MergeWhenGreen) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "merge_when_green must be true or false")
				return
			}
		case "ci_fix_loop":
			patch.CIFixLoop = new(bool)
			if json.Unmarshal(raw, patch.CIFixLoop) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "ci_fix_loop must be true or false")
				return
			}
		case "routine_events":
			patch.RoutineEvents = new(bool)
			if json.Unmarshal(raw, patch.RoutineEvents) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "routine_events must be true or false")
				return
			}
		case "backups":
			patch.Backups = new(bool)
			if json.Unmarshal(raw, patch.Backups) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "backups must be true or false")
				return
			}
		case "tool_programs":
			patch.ToolPrograms = new(bool)
			if json.Unmarshal(raw, patch.ToolPrograms) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "tool_programs must be true or false")
				return
			}
		case "repo_tool":
			patch.RepoTool = new(bool)
			if json.Unmarshal(raw, patch.RepoTool) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "repo_tool must be true or false")
				return
			}
		case "secret_input":
			patch.SecretInput = new(bool)
			if json.Unmarshal(raw, patch.SecretInput) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "secret_input must be true or false")
				return
			}
		case "check_digest":
			patch.CheckDigest = new(bool)
			if json.Unmarshal(raw, patch.CheckDigest) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "check_digest must be true or false")
				return
			}
		case "uam_tools_on_demand":
			patch.UAMToolsOnDemand = new(bool)
			if json.Unmarshal(raw, patch.UAMToolsOnDemand) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "uam_tools_on_demand must be true or false")
				return
			}
		case "provider_icons":
			patch.ProviderIcons = new(bool)
			if json.Unmarshal(raw, patch.ProviderIcons) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "provider_icons must be true or false")
				return
			}
		case "handoff_evidence":
			patch.HandoffEvidence = new(bool)
			if json.Unmarshal(raw, patch.HandoffEvidence) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "handoff_evidence must be true or false")
				return
			}
		case "tools_on_demand":
			patch.ToolsOnDemand = new(bool)
			if json.Unmarshal(raw, patch.ToolsOnDemand) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "tools_on_demand must be true or false")
				return
			}
		case "task_defaults":
			patch.TaskDefaults = new(TaskDefaults)
			if json.Unmarshal(raw, patch.TaskDefaults) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "task_defaults must be an object with provider, model, effort, context_size and mode")
				return
			}
		case "utility_unlimited":
			patch.UtilityUnlimited = new(bool)
			if json.Unmarshal(raw, patch.UtilityUnlimited) != nil || string(raw) == "null" {
				writeError(w, http.StatusBadRequest, "utility_unlimited must be true or false")
				return
			}
		case "utility_daily_limit":
			// null puts the default back.
			patch.UtilityLimit = new(*int)
			if json.Unmarshal(raw, patch.UtilityLimit) != nil {
				writeError(w, http.StatusBadRequest, "utility_daily_limit must be a whole number or null")
				return
			}
		case "settle_check_minutes":
			// null puts the default back.
			patch.SettleCheckMinutes = new(*int)
			if json.Unmarshal(raw, patch.SettleCheckMinutes) != nil {
				writeError(w, http.StatusBadRequest, "settle_check_minutes must be a whole number or null")
				return
			}
		case "compact_threshold":
			// null puts the default back.
			patch.CompactionThreshold = new(*int)
			if json.Unmarshal(raw, patch.CompactionThreshold) != nil {
				writeError(w, http.StatusBadRequest, "compact_threshold must be a whole number or null")
				return
			}
		default:
			writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown setting %q", key))
			return
		}
	}
	respond(w, http.StatusOK)(s.m.UpdateSettings(patch))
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

// hiddenModelsBody decodes a hidden_models object, or
// returns nil when raw is not an object of string lists (null included).
func hiddenModelsBody(raw json.RawMessage) map[string][]string {
	var byProvider map[string]json.RawMessage
	if json.Unmarshal(raw, &byProvider) != nil || byProvider == nil {
		return nil
	}
	out := make(map[string][]string, len(byProvider))
	for provider, list := range byProvider {
		var ids []string
		if json.Unmarshal(list, &ids) != nil || ids == nil {
			return nil
		}
		out[provider] = ids
	}
	return out
}

func (s *Server) handleUsage(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.AccountUsage())
}

func (s *Server) handleListDirs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	path := q.Get("path")
	if path == "" {
		path = s.m.Settings().DefaultProjectDir
	}
	filter := q.Get("filter")
	if len(filter) > maxDirNameBytes {
		writeError(w, http.StatusBadRequest, "filter is longer than a folder name")
		return
	}
	respond(w, http.StatusOK)(listDirs(path, q.Get("hidden") == "1", filter, maxDirEntries))
}

func (s *Server) handleMakeDir(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Parent string `json:"parent"`
		Name   string `json:"name"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	p, err := makeDir(body.Parent, body.Name)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"path": p})
}

func (s *Server) handlePrevious(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Previous(r.PathValue("id")))
}

func (s *Server) handlePreviousCounts(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.PreviousCounts(r.Context()))
}

// handleImport imports a previous conversation as a Task. The body, if any,
// is ignored.
func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusCreated)(s.m.Import(r.Context(), r.PathValue("id"), r.PathValue("conversation_id")))
}

func (s *Server) handleList(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.List())
}

func (s *Server) handleCreate(w http.ResponseWriter, r *http.Request) {
	var req CreateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	respond(w, http.StatusCreated)(s.m.Create(req))
}

func (s *Server) handleDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.m.View(r.Context(), id); err != nil {
		writeFailure(w, err)
		return
	}
	s.m.checkBranchLink(r.Context(), id)
	if r.URL.Query().Get("view") == compactRepresentation {
		respond(w, http.StatusOK)(s.m.CompactDetail(id))
		return
	}
	detail, err := s.m.Detail(id)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if r.URL.Query().Get("history") == "recent" {
		detail = recentDetail(detail)
	}
	writeJSON(w, http.StatusOK, detail)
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

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.Delete(r.PathValue("id")))
}

func (s *Server) handleSubagent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.m.View(r.Context(), id); err != nil {
		writeFailure(w, err)
		return
	}
	if r.URL.Query().Get("view") == compactRepresentation {
		respond(w, http.StatusOK)(s.m.CompactSubagent(id, r.PathValue("agent_id")))
		return
	}
	respond(w, http.StatusOK)(s.m.subagent(r.Context(), id, r.PathValue("agent_id")))
}

func (s *Server) handlePrompt(w http.ResponseWriter, r *http.Request) {
	var body PromptRequest
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusAccepted)(s.m.Submit(r.PathValue("id"), body))
}

func (s *Server) handleCommand(w http.ResponseWriter, r *http.Request) {
	var body CommandRequest
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusAccepted)(s.m.Command(r.PathValue("id"), body))
}

// handleTaskAgents lists the custom agents a Task of the Project can select
// with the provider named by the provider query parameter.
func (s *Server) handleTaskAgents(w http.ResponseWriter, r *http.Request) {
	agents, err := s.m.TaskAgents(r.PathValue("id"), r.URL.Query().Get("provider"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]agentapi.ConfigurationDefinition{"agents": agents})
}

func (s *Server) handleCommands(w http.ResponseWriter, r *http.Request) {
	commands, err := s.m.Commands(r.Context(), r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]agentapi.Command{"commands": commands})
}

// handleFileList serves the @ picker's listing of a Task's or a Project's
// directory; list is Files or ProjectFiles.
func (s *Server) handleFileList(list func(*Manager, context.Context, string, string, int) (FileList, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		limit := defaultFileLimit
		if v := q.Get("limit"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > maxFileLimit {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("limit must be between 1 and %d", maxFileLimit))
				return
			}
			limit = n
		}
		respond(w, http.StatusOK)(list(s.m, r.Context(), r.PathValue("id"), q.Get("q"), limit))
	}
}

// handleProjectFiles is handleFileList for a new Thread of a Project; the
// base query parameter lists a branch or commit for a new worktree from it.
func (s *Server) handleProjectFiles(w http.ResponseWriter, r *http.Request) {
	base := r.URL.Query().Get("base")
	s.handleFileList(func(m *Manager, ctx context.Context, id, q string, limit int) (FileList, error) {
		return m.ProjectFiles(ctx, id, base, q, limit)
	})(w, r)
}

// handleTree lists one folder of the Task's directory, named by the dir
// query parameter relative to it, for the Files panel.
func (s *Server) handleTree(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Tree(r.Context(), r.PathValue("id"), r.URL.Query().Get("dir")))
}

// handleRawImage serves an image file of the Task's directory, named by the
// path query parameter, for the images a reply's markdown refers to by path,
// and the audio and video of a uam_surface card (Range requests included).
// An image's type is what the bytes sniffed as, media's its extension's;
// never HTML. Unlike the other API
// routes it may be revalidated: the browser sends If-Modified-Since or
// If-None-Match and gets a 304 while the file is unchanged.
func (s *Server) handleRawImage(w http.ResponseWriter, r *http.Request) {
	img, err := s.m.RawImage(r.PathValue("id"), r.URL.Query().Get("path"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer func() { _ = img.File.Close() }()
	h := w.Header()
	h.Set(headerContentType, img.MIME)
	h.Set(headerContentTypeOptions, "nosniff")
	h.Set(headerCacheControl, "private, no-cache")
	h.Set("ETag", fmt.Sprintf(`"%x-%x"`, img.Info.Size(), img.Info.ModTime().UnixNano()))
	if value := mime.FormatMediaType("inline", map[string]string{"filename": img.Info.Name()}); value != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, "inline")
	}
	http.ServeContent(w, r, "", img.Info.ModTime(), img.File)
}

// handleViewFile serves any file of the Task's directory, named by the path
// after view/ so that a page's relative links resolve to its siblings. Every
// response is sandboxed (viewSecurity); browser support for embedding a type
// varies, and a type the route does not display is a download. Files change,
// so each load revalidates. The cookie-checked view
// route redirects to the same path under a file key, which the sandboxed
// page's own requests then carry.
func (s *Server) handleViewFile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if key := r.PathValue("key"); key != "" {
		if !s.validFileKey(key, r.Host, id) || (s.secureRequest(r) && !s.validFileCookie(r, id)) {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
	} else {
		exp := time.Now().Add(fileKeyTTL).Unix()
		session := s.requestFileSession(r)
		key := fileKey(s.keyFor(session), r.Host, session, id, exp)
		prefix := "/api/sessions/" + url.PathEscape(id) + "/files/key/"
		target := prefix + key + "/" + viewPath(r.PathValue("path"))
		if s.secureRequest(r) {
			setFileCookie(w, fileCookie(s.keyFor(session), r.Host, session, id, exp), prefix, int(fileKeyTTL/time.Second))
		}
		query := url.Values{}
		for _, name := range []string{"download", "specs"} {
			if r.URL.Query().Get(name) == "1" {
				query.Set(name, "1")
			}
		}
		if len(query) > 0 {
			target += "?" + query.Encode()
		}
		http.Redirect(w, r, target, http.StatusFound) // #nosec G710 -- a path under /api/sessions/ built from the route's escaped values; never another host.
		return
	}
	var f *ServedFile
	var err error
	if r.URL.Query().Get("specs") == "1" {
		f, err = s.m.ViewSpecsFile(id, r.PathValue("path"))
	} else {
		f, err = s.m.ViewFile(id, r.PathValue("path"))
	}
	s.serveView(w, r, f, err, s.viewPolicy, "/api/sessions/"+url.PathEscape(id)+"/files/key/"+url.PathEscape(r.PathValue("key"))+"/")
}

// serveView answers a view or artifact route with f, opened with err, under
// policy's Content-Security-Policy for its type: a folder named without its
// slash moves to the slashed path under base, the route's escaped prefix.
func (s *Server) serveView(w http.ResponseWriter, r *http.Request, f *ServedFile, err error, policy func(string) string, base string) {
	if errors.Is(err, errViewFolder) {
		target := base + viewPath(r.PathValue("path")) + "/"
		http.Redirect(w, r, target, http.StatusFound) // #nosec G710 -- a path under /api/sessions/ built from the route's escaped values; never another host.
		return
	}
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer func() { _ = f.File.Close() }()
	if refuseAppCode(w, r) {
		return
	}
	h := w.Header()
	h.Set(headerContentType, f.MIME)
	h.Set(headerCacheControl, "private, no-cache")
	h.Set("ETag", fmt.Sprintf(`"%x-%x"`, f.Info.Size(), f.Info.ModTime().UnixNano()))
	h.Set(headerContentSecurity, policy(f.MIME))
	h.Set(headerFrameOptions, "SAMEORIGIN")
	disposition := "inline"
	if f.MIME == "application/octet-stream" || r.URL.Query().Get("download") == "1" {
		disposition = "attachment"
	}
	if value := mime.FormatMediaType(disposition, map[string]string{"filename": f.Info.Name()}); value != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, disposition)
	}
	if r.Pattern == artifactKeyRoute && disposition == "inline" && strings.HasPrefix(f.MIME, "text/html") {
		if r.Header.Get("Sec-Fetch-Dest") == "iframe" {
			serveArtifactFrame(w, r, f)
			return
		}
	}
	http.ServeContent(w, r, "", f.Info.ModTime(), f.File)
}

// refuseAppCode refuses a file of a Thread, a grant or a published page to
// UAM's own page as code: a script, a style sheet, a worker. Such a file
// belongs to its own sandboxed page, whose opaque origin makes the page's
// requests cross-site. The kinds that are no code are listed, so a new kind
// is refused. A browser that sends neither header, as over plain HTTP from
// another machine, cannot be told apart.
func refuseAppCode(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Add("Vary", "Sec-Fetch-Site")
	w.Header().Add("Vary", "Sec-Fetch-Dest")
	if site := r.Header.Get("Sec-Fetch-Site"); site != "same-origin" && site != "same-site" {
		return false
	}
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "", "empty", "document", "iframe", "frame", "embed", "object", "image", "font", "audio", "video", "track":
		return false
	}
	writeError(w, http.StatusForbidden, "this file runs only in its own page")
	return true
}

// viewPath escapes a view route's file path segment by segment, keeping the
// separators so a page's relative links resolve to its siblings. A dot
// segment is escaped as well, so it stays part of the path the route passes on.
func viewPath(p string) string {
	segments := strings.Split(p, "/")
	for i, segment := range segments {
		if segment == "." || segment == ".." {
			segments[i] = strings.ReplaceAll(segment, ".", "%2E")
		} else {
			segments[i] = url.PathEscape(segment)
		}
	}
	return strings.Join(segments, "/")
}

// handleUpload stores the request body as one attachment named by the name
// query parameter.
func (s *Server) handleUpload(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "attachments can be at most 10 MiB")
			return
		}
		if errors.Is(err, errUploadStopped) || errors.Is(err, errUploadSignIn) {
			writeFailure(w, err)
			return
		}
		writeError(w, http.StatusBadRequest, "could not read the upload")
		return
	}
	var model *string
	if r.URL.Query().Has("model") {
		value := r.URL.Query().Get("model")
		model = &value
	}
	respond(w, http.StatusCreated)(s.m.upload(r.PathValue("id"), r.URL.Query().Get("name"), data, model))
}

// handleAttachment serves a stored upload with the type UAM sniffed, never
// as HTML. Images are shown inline; other files download.
func (s *Server) handleAttachment(w http.ResponseWriter, r *http.Request) {
	att, data, modified, err := s.m.Attachment(r.PathValue("id"), r.PathValue("attachment_id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	h := w.Header()
	contentType, disposition := att.MIME, "attachment"
	if att.MIME == mimeText {
		contentType = "text/plain; charset=utf-8"
	}
	if isImage(att.MIME) && r.URL.Query().Get("download") != "1" {
		disposition = "inline"
	}
	h.Set(headerContentType, contentType)
	h.Set(headerContentTypeOptions, "nosniff")
	// A tool image may have no name.
	if value := mime.FormatMediaType(disposition, map[string]string{"filename": att.Name}); value != "" && att.Name != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, disposition)
	}
	http.ServeContent(w, r, "", modified, bytes.NewReader(data))
}

func (s *Server) handleQueueResume(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.ResumeQueue(r.PathValue("id")))
}

func (s *Server) handleQueueClear(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.ClearQueue(r.PathValue("id")))
}

func (s *Server) handleQueueCancel(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.CancelQueued(r.PathValue("id"), r.PathValue("request_id")))
}

func (s *Server) handleQueueEdit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	writeNoContent(w, s.m.EditQueued(r.PathValue("id"), r.PathValue("request_id"), req.Text))
}

func (s *Server) handleQueueSteer(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.SteerQueued(r.PathValue("id"), r.PathValue("request_id")))
}

// writeNoContent answers 204, or err as a failure.
func writeNoContent(w http.ResponseWriter, err error) {
	if err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleCancelSubagent(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.CancelSubagent(r.PathValue("id"), r.PathValue("agent_id")))
}

func (s *Server) handlePromptSubagent(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text      string `json:"text"`
		RequestID string `json:"request_id"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusAccepted)(s.m.PromptSubagent(r.PathValue("id"), r.PathValue("agent_id"), body.Text, body.RequestID))
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusAccepted)(s.m.Cancel(r.PathValue("id")))
}

func (s *Server) handleClose(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Close(r.PathValue("id")))
}

// handleStage serves a Task stage change, answering with the summary.
func (s *Server) handleStage(move func(*Manager, string) (SessionSummary, error)) http.HandlerFunc {
	return s.stageHandler(move, false)
}

// handlePutAway serves Settle and Archive: unless the body says
// {"force": true}, a Task with unsaved git work of its own (putAwayWork) is
// refused with 409 unsaved_work, its counts and first changed files.
func (s *Server) handlePutAway(move func(*Manager, string) (SessionSummary, error)) http.HandlerFunc {
	return s.stageHandler(move, true)
}

// handleArchiveCheck is Archive's dry run: the 409 unsaved_work refusal an
// unforced Archive would meet now, or 204. Nothing moves. It is a GET so an
// older instance answers 405 instead of archiving.
func (s *Server) handleArchiveCheck(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.checkUnsaved(r.Context(), r.PathValue("id")))
}

func (s *Server) stageHandler(move func(*Manager, string) (SessionSummary, error), guarded bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if guarded {
			var body struct {
				Force bool `json:"force"`
			}
			if !decodeOptionalBody(w, r, &body) {
				return
			}
			if !body.Force {
				if err := s.m.checkUnsaved(r.Context(), r.PathValue("id")); err != nil {
					writeFailure(w, err)
					return
				}
			}
		}
		respond(w, http.StatusOK)(move(s.m, r.PathValue("id")))
	}
}

func (s *Server) handleAnswer(w http.ResponseWriter, r *http.Request) {
	var answer agentapi.Answer
	if !decodeBody(w, r, &answer) {
		return
	}
	respond(w, http.StatusOK)(s.m.Answer(r.PathValue("id"), r.PathValue("iid"), answer))
}

func (s *Server) handleChanges(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Changes(r.Context(), r.PathValue("id"), r.URL.Query().Get("scope")))
}

func (s *Server) handleFileChange(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	respond(w, http.StatusOK)(s.m.FileChange(r.Context(), r.PathValue("id"), q.Get("scope"), q.Get("path")))
}

// handleEvents streams events. The stream only observes: it ending, for any
// reason, has no effect on providers.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	// The cross-origin check in ServeHTTP skips GET, so the event streams
	// check the request origin here, as the event socket does.
	if otherOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	id := r.URL.Query().Get("session")
	if id != "" {
		if err := s.m.View(r.Context(), id); err != nil {
			writeFailure(w, err)
			return
		}
		s.m.checkBranchLinkSoon(id)
	}
	// watch=1 names the stream, so POST /api/events/watch can point it at
	// another Thread without the workspace state being sent again.
	var stream string
	if r.URL.Query().Get("watch") == "1" {
		stream = rand.Text()
	}
	sub, snapshot, err := s.m.subscribeStream(id, stream, r.URL.Query().Get("tool_output") == "delta", r.URL.Query().Get("history") == "recent", r.URL.Query().Get("view") == compactRepresentation)
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer s.m.Unsubscribe(sub)
	if page := r.URL.Query().Get("page"); validPageID(page) {
		s.m.notePage(sub, page)
	}
	if signInEnded(w, r) {
		return
	}
	rc := http.NewResponseController(w)
	h := w.Header()
	h.Set(headerContentType, "text/event-stream")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	write := func(frame []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(streamWriteWait))
		if _, err := w.Write(frame); err != nil { // #nosec G705 -- text/event-stream contains JSON-escaped data and fixed event names, never HTML.
			return false
		}
		return rc.Flush() == nil
	}
	if !write(append([]byte("retry: 2000\n\n"), snapshot...)) {
		return
	}
	s.streamEvents(r.Context(), sub, write)
}

// handleWatch is POST /api/events/watch with {"stream","session","order"}:
// the event stream named stream (its snapshot's "stream") follows Thread
// session from now on, none for "", and sends its detail as a thread frame.
// order rises with each watch a page sends, so a late one changes nothing.
func (s *Server) handleWatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stream  string `json:"stream"`
		Session string `json:"session"`
		Order   uint64 `json:"order"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if !validPageID(body.Stream) || body.Order == 0 {
		writeError(w, http.StatusBadRequest, "invalid stream or order")
		return
	}
	if body.Session != "" {
		if err := s.m.ViewWatch(r.Context(), body.Session); err != nil {
			writeFailure(w, err)
			return
		}
		s.m.checkBranchLinkSoon(body.Session)
	}
	if err := s.m.Watch(body.Stream, body.Session, body.Order); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// keepAliveFrame is the heartbeat of the main and detail streams: an event,
// not a comment, so an EventSource in the browser sees it too and can tell a
// silent stream (a half-open connection) from an idle one.
var keepAliveFrame = []byte("event: keep-alive\ndata: {}\n\n")

// streamEvents sends queued updates and heartbeats after the handler has sent
// its initial frames. The handler remains responsible for unsubscribing.
func (s *Server) streamEvents(ctx context.Context, sub *Subscriber, write func([]byte) bool) {
	ticker := time.NewTicker(s.heartbeat)
	defer ticker.Stop()
	var pending []byte
	for {
		// A continuously refilled queue must still honor cancellation and
		// heartbeats, including when a byte-boundary frame is held for later.
		select {
		case <-ctx.Done():
			return
		case <-sub.Gone():
			return
		case <-ticker.C:
			if !write(keepAliveFrame) {
				return
			}
		default:
		}
		frame := pending
		if frame == nil {
			select {
			case <-ctx.Done():
				return
			case <-sub.Gone():
				return
			case frame = <-sub.Frames():
			case <-ticker.C:
				if !write(keepAliveFrame) {
					return
				}
				continue
			}
		}
		frame, pending = drainStreamFrames(sub, frame)
		if !write(frame) {
			return
		}
	}
}

// Drain only frames already queued, without a timer or changes to their SSE
// encoding. Oversized individual frames remain valid and are written alone.
func drainStreamFrames(sub *Subscriber, first []byte) (batch, pending []byte) {
	const maxFrames, maxBytes = 32, 64 << 10
	batch = first
	sub.Sent(first)
	for count := 1; count < maxFrames && len(batch) < maxBytes; count++ {
		select {
		case next := <-sub.Frames():
			if len(next) > maxBytes-len(batch) {
				return batch, next // still counted as queued until the next write
			}
			if count == 1 {
				// Encoded frames are shared by subscribers. Own the batch's
				// backing array before appending, even if first has spare capacity.
				capacity := max(len(first)+len(next), min(maxBytes, maxFrames*len(first)))
				batch = append(make([]byte, 0, capacity), first...)
			}
			batch = append(batch, next...)
			sub.Sent(next)
		default:
			return batch, nil
		}
	}
	return batch, nil
}

// framePolicy returns the frame document's policy, which allows the document's
// one inline script by its SHA-256 (no script without one), and a weak
// validator for the document; weak, since it may be sent gzipped.
var (
	embeddedFrameOnce     sync.Once
	embeddedFrameSecurity string
	embeddedFrameETag     string
)

// embeddedFramePolicy caches framePolicy for the compile-time embedded dist
// assets so NewServer does not re-hash the multi-megabyte frame document.
func embeddedFramePolicy(assets fs.FS) (policy, etag string) {
	embeddedFrameOnce.Do(func() {
		frame, _ := fs.ReadFile(assets, frameDocument)
		embeddedFrameSecurity, embeddedFrameETag = framePolicy(frame)
	})
	return embeddedFrameSecurity, embeddedFrameETag
}

func framePolicy(doc []byte) (policy, etag string) {
	script := "'none'"
	if _, rest, ok := bytes.Cut(doc, []byte("<script>")); ok {
		if code, _, ok := bytes.Cut(rest, []byte("</script>")); ok {
			sum := sha256.Sum256(code)
			script = "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		}
	}
	sum := sha256.Sum256(doc)
	return "default-src 'none'; script-src " + script + "; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
		fmt.Sprintf(`W/"%x"`, sum[:12])
}

// handleStatic serves the embedded single-page application: real files as
// themselves, anything else that looks like an app route as index.html, and
// never a directory listing.
func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" {
		name = indexDocument
	}
	if s.serveAsset(w, r, name) {
		return
	}
	if path.Ext(name) != "" {
		http.NotFound(w, r)
		return
	}
	if !s.serveAsset(w, r, indexDocument) {
		http.NotFound(w, r)
	}
}

func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, name string) bool {
	f, err := s.assets.Open(name)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}
	content, ok := f.(io.ReadSeeker)
	if !ok {
		return false
	}
	switch name {
	case indexDocument:
		w.Header().Set(headerCacheControl, noCache)
	case serviceWorker:
		// The service worker (push and notification clicks only, no caching):
		// revalidated, so a new version reaches every browser.
		w.Header().Set(headerCacheControl, noCache)
	case "manifest.webmanifest":
		// The web app manifest: its type is not in Go's built-in table, and it is
		// revalidated so a changed name or icon reaches installed apps.
		w.Header().Set(headerContentType, "application/manifest+json")
		w.Header().Set(headerCacheControl, noCache)
	case frameDocument:
		// The document carries the whole renderer: revalidated, it costs a 304.
		h := w.Header()
		h.Set(headerContentSecurity, s.diagramFramePolicy())
		h.Set(headerFrameOptions, "SAMEORIGIN")
		h.Set(headerCacheControl, noCache)
		h.Set("ETag", s.frameETag)
	default:
		switch ext := path.Ext(name); {
		case strings.HasPrefix(name, "assets/"):
			// Vite names every file under assets/ by its content hash.
			w.Header().Set(headerCacheControl, "public, max-age=31536000, immutable")
		case path.Dir(name) == "." && (ext == ".png" || ext == ".svg"):
			// App icons keep their names: cached for a day, not for good.
			w.Header().Set(headerCacheControl, "public, max-age=86400")
		}
	}
	if sibling := s.precompressed(w, r, name); sibling != nil {
		defer func() { _ = sibling.Close() }()
		content = sibling.(io.ReadSeeker)
	}
	http.ServeContent(w, r, name, info.ModTime(), content)
	return true
}

// precompressed opens the build's compressed copy of name (web/scripts/precompress.ts)
// that the request accepts, brotli before gzip, and sets its encoding and type.
// Ranges keep the identity bytes, as response compression does, and so does a
// name whose type its extension does not tell, so that no type is sniffed from
// compressed bytes. Caching and validators stay as set for name.
func (s *Server) precompressed(w http.ResponseWriter, r *http.Request, name string) fs.File {
	h := w.Header()
	kind := h.Get(headerContentType)
	if kind == "" {
		kind = mime.TypeByExtension(path.Ext(name))
	}
	if kind == "" || r.Header.Get("Range") != "" {
		return nil
	}
	accepted := r.Header.Values(headerAcceptEncoding)
	for _, c := range [...]struct{ coding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}} {
		if !acceptsCoding(accepted, c.coding) {
			continue
		}
		f, err := s.assets.Open(name + c.suffix)
		if err != nil {
			continue
		}
		if _, ok := f.(io.ReadSeeker); !ok {
			_ = f.Close()
			continue
		}
		h.Set(headerContentType, kind)
		h.Set(headerContentEncoding, c.coding)
		return f
	}
	return nil
}

// viewPolicy is the content security policy for a Task file served as mime.
func viewPolicy(mime string) string {
	if mime == "application/pdf" || strings.HasPrefix(mime, "video/") || strings.HasPrefix(mime, "audio/") {
		return mediaSecurity
	}
	return viewSecurity
}
