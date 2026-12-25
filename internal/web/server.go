package web

import (
	"bytes"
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
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	maxBodyBytes      = 1 << 20
	maxLoginBytes     = 4 << 10
	loginReadWait     = 10 * time.Second
	heartbeatInterval = feature.Heartbeat
	streamWriteWait   = feature.StreamWriteWait
	maxLoggedValue    = 512
	contentSecurity   = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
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
	if status := serveCompressed(w, r, s.mux); status < http.StatusBadRequest {
		s.m.countAction(r.Pattern) // the mux has set it
	}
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
			return feature.Redacted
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
	return feature.Decode(w, dec, v)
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

func (s *Server) handleMeta(w http.ResponseWriter, _ *http.Request) {
	s.m.RefreshModels()
	meta := Meta{Version: s.version, Providers: s.m.Providers(), RecentWorkdirs: s.m.RecentWorkdirs(), Service: s.m.serviceMeta(), Disk: s.m.Disk(), OutputStyles: builtinOutputStyles, Started: s.started}
	if roots, err := s.grants.rootsForUse(); err == nil {
		meta.TempRoot, meta.TempRootAliases = roots.canonical, roots.aliases
	}
	writeJSON(w, http.StatusOK, meta)
}

// writeNoContent answers 204, or err as a failure.
func writeNoContent(w http.ResponseWriter, err error) {
	if err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
