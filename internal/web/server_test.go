package web

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"testing/iotest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const testToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

type testServer struct {
	srv  *Server
	m    *Manager
	prov *agenttest.Provider
}

func newTestServer(t *testing.T, cfg ServerConfig) *testServer {
	t.Helper()
	m, prov, _ := newTestManager(t)
	cfg.Manager, cfg.Token, cfg.Version = m, testToken, "test"
	srv, err := NewServer(cfg)
	noErr(t, err)
	t.Cleanup(srv.Close)
	return &testServer{srv: srv, m: m, prov: prov}
}

// legacyMAC signs msg with the test token the way earlier releases did.
func legacyMAC(msg string) string {
	mac := hmac.New(sha256.New, []byte(testToken))
	mac.Write([]byte(msg))
	return hex.EncodeToString(mac.Sum(nil))
}

// Sign-ins from before this release's cookie label must sign in again.
func TestSessionCookieFromBeforeTheCurrentLabelIsRefused(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	e := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	old := e + "." + legacyMAC("uam-web-session-v2|127.0.0.1:8260|"+e)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", func(r *http.Request) { r.AddCookie(&http.Cookie{Name: cookieName, Value: old}) })
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", withCookie(ts))
}

func validCookie(s *Server, host string) string {
	return sessionCookie(s.signKey, host, time.Now().Add(time.Hour).Unix())
}

type reqOpt func(*http.Request)

func withHeader(k, v string) reqOpt { return func(r *http.Request) { r.Header.Set(k, v) } }
func withHost(h string) reqOpt      { return func(r *http.Request) { r.Host = h } }

// behindHTTPSProxy is a request from an HTTPS reverse proxy on loopback.
func behindHTTPSProxy(r *http.Request) {
	r.RemoteAddr = "127.0.0.1:40000"
	r.Header.Set("X-Forwarded-Proto", "https")
}
func withCookie(ts *testServer) reqOpt {
	return func(r *http.Request) { r.AddCookie(&http.Cookie{Name: cookieName, Value: validCookie(ts.srv, r.Host)}) }
}

func (ts *testServer) login(t *testing.T, host string) reqOpt {
	t.Helper()
	w := ts.do(http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`, withHost(host))
	cookies := w.Result().Cookies()
	if w.Code != http.StatusNoContent || len(cookies) == 0 || cookies[0].Name != cookieName {
		t.Fatalf("fixture sign-in failed: status %d", w.Code)
	}
	return func(r *http.Request) { r.AddCookie(cookies[0]) }
}

// want is do, failing the test unless the answer has status code.
func (ts *testServer) want(t testing.TB, code int, method, target, body string, opts ...reqOpt) *httptest.ResponseRecorder {
	t.Helper()
	w := ts.do(method, target, body, opts...)
	if w.Code != code {
		t.Fatalf("%s %s = %d %s, want %d", method, target, w.Code, w.Body, code)
	}
	return w
}

func (ts *testServer) do(method, target, body string, opts ...reqOpt) *httptest.ResponseRecorder {
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	r := httptest.NewRequest(method, target, reader)
	r.Host = "127.0.0.1:8260"
	if method != http.MethodGet && method != http.MethodHead {
		r.Header.Set("Content-Type", "application/json")
	}
	for _, opt := range opts {
		opt(r)
	}
	w := httptest.NewRecorder()
	ts.srv.ServeHTTP(w, r)
	if strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		if err := noNull(method+" "+r.URL.Path, w.Body.Bytes()); err != nil {
			panic(err)
		}
	}
	return w
}

func TestAPIRequiresLoginAndCookieWorks(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	createSession(t, ts.m, ts.prov)
	for _, target := range []string{"/api/sessions", "/api/meta", "/api/events", "/api/events/detail", "/api/sessions/missing/history", "/api/sessions/missing/items/item", "/api/sessions/missing/subagents/helper", "/api/sessions/missing/files/raw?path=notes.md", "/api/sessions/missing/files/view/notes.md", "/api/sessions/missing/files/key/invalid/notes.md"} {
		w := ts.do(http.MethodGet, target, "")
		if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "task") || !strings.Contains(w.Body.String(), `"error"`) {
			t.Fatalf("GET %s unauthenticated = %d %s", target, w.Code, w.Body)
		}
	}
	if w := ts.do(http.MethodGet, "/api/auth", ""); w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"authenticated":false,"required":true}` {
		t.Fatalf("auth = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`); w.Code != http.StatusUnauthorized || len(w.Result().Cookies()) != 0 {
		t.Fatalf("bad login = %d cookies=%v", w.Code, w.Result().Cookies())
	}
	w := ts.do(http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`)
	if w.Code != http.StatusNoContent {
		t.Fatalf("login = %d %s", w.Code, w.Body)
	}
	c := w.Result().Cookies()
	if len(c) != 2 || c[0].Name != cookieName || !c[0].HttpOnly || c[0].SameSite != http.SameSiteStrictMode || c[0].Path != "/" ||
		c[0].MaxAge != 30*24*60*60 || c[0].Secure || c[0].Value == testToken {
		t.Fatalf("cookie = %+v", c)
	}
	if w := ts.do(http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`, behindHTTPSProxy); !w.Result().Cookies()[0].Secure {
		t.Fatal("cookie behind an HTTPS proxy must be Secure")
	}
	if w := ts.do(http.MethodGet, "/api/auth", "", func(r *http.Request) { r.AddCookie(c[0]) }); w.Body.String() != "{\"authenticated\":true,\"required\":true}\n" {
		t.Fatalf("signed-in auth = %s", w.Body)
	}
	w = ts.do(http.MethodGet, "/api/sessions", "", func(r *http.Request) { r.AddCookie(c[0]) })
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"name":"task"`) {
		t.Fatalf("authenticated list = %d %s", w.Code, w.Body)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("api Cache-Control = %q", got)
	}
	for header, want := range map[string]string{"Content-Security-Policy": contentSecurity, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"} {
		if got := w.Header().Get(header); got != want {
			t.Fatalf("%s = %q", header, got)
		}
	}
	if w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("the service must never send CORS headers")
	}
	if w := ts.do(http.MethodPost, "/api/logout", "", withCookie(ts)); w.Code != http.StatusNoContent || w.Result().Cookies()[0].MaxAge >= 0 {
		t.Fatalf("logout = %d %v", w.Code, w.Result().Cookies())
	}
}

func TestServerRejectsInvalidTokens(t *testing.T) {
	t.Parallel()
	for _, token := range []string{"", "too-short", strings.Repeat("x", 257), strings.Repeat("x", 24) + " ", strings.Repeat("x", 24) + "\x01"} {
		if srv, err := NewServer(ServerConfig{Manager: &Manager{}, Token: token, Assets: staticAssets()}); err == nil || srv != nil {
			t.Fatal("invalid token created a server")
		} else if token != "" && strings.Contains(err.Error(), token) {
			t.Fatal("validation error disclosed the token")
		}
	}
}

func TestHostOriginAndContentTypeChecks(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{PublicOrigins: []string{"https://uam.example.com"}})
	login := `{"token":"` + testToken + `"}`
	// Any Host reaches sign-in. Authentication remains bound to that Host.
	for _, host := range []string{"evil.example", "evil.example:8260", "127.0.0.1.evil.example"} {
		if w := ts.do(http.MethodGet, "/api/auth", "", withHost(host)); w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"authenticated":false,"required":true}` {
			t.Fatalf("Host %q = %d %s, want 200 signed out", host, w.Code, w.Body)
		}
	}
	for _, host := range []string{"localhost:9999", "[::1]:8260", "127.0.0.1", "uam.example.com"} {
		if w := ts.do(http.MethodGet, "/api/auth", "", withHost(host)); w.Code != http.StatusOK {
			t.Fatalf("Host %q = %d, want 200", host, w.Code)
		}
	}
	ts.want(t, http.StatusForbidden, http.MethodPost, "/api/login", login, withHeader("Sec-Fetch-Site", "cross-site"))
	ts.want(t, http.StatusForbidden, http.MethodPost, "/api/login", login, withHeader("Origin", "https://evil.example"))
	ts.want(t, http.StatusUnsupportedMediaType, http.MethodPost, "/api/login", login, withHeader("Content-Type", "text/plain"))
	ts.want(t, http.StatusUnsupportedMediaType, http.MethodPost, "/api/login", login, withHeader("Content-Type", "application/x-www-form-urlencoded"))
	// Behind a same-host reverse proxy that preserves Host, a same-origin
	// browser request passes with no extra trusted-origin configuration.
	proxied := []reqOpt{withHost("uam.example.com"), withHeader("Origin", "https://uam.example.com"), withHeader("X-Forwarded-Proto", "https")}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", login, append(proxied, withHeader("Sec-Fetch-Site", "same-origin"))...)
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", login, proxied...)
	ts.want(t, http.StatusRequestEntityTooLarge, http.MethodPost, "/api/login", strings.Repeat(" ", maxBodyBytes+10)+login)
	if _, err := NewServer(ServerConfig{Manager: ts.m, Token: testToken, PublicOrigins: []string{"https://host/path"}}); err == nil {
		t.Fatal("a public origin with a path must be rejected")
	}
}

// --log-headers writes one JSON record per request where the checks decide,
// refused requests included, with credentials redacted and bodies never read.
func TestLogHeaders(t *testing.T) {
	var buf bytes.Buffer
	previous := uamlog.SetLogger(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	records := func() []map[string]any {
		var out []map[string]any
		for _, line := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
			var rec map[string]any
			if line != "" && json.Unmarshal([]byte(line), &rec) == nil && rec["msg"] == "web request" {
				out = append(out, rec)
			}
		}
		buf.Reset()
		return out
	}
	login := `{"token":"` + testToken + `"}`

	off := newTestServer(t, ServerConfig{})
	off.do(http.MethodGet, "/api/auth", "")
	off.do(http.MethodGet, "/api/auth", "", withHost("evil.example"))
	if got := records(); len(got) != 0 {
		t.Fatalf("header logging is off by default, got %v", got)
	}

	ts := newTestServer(t, ServerConfig{LogHeaders: true})
	forged := "v\r\n{\"level\":\"ERROR\",\"msg\":\"web request\",\"outcome\":\"forged\"}\n"
	buf.Reset()
	ts.do(http.MethodGet, "/api/auth?probe=1", "", func(r *http.Request) {
		r.Header["cookie"] = []string{"uam_web=secret-1"}
		r.Header["AUTHORIZATION"] = []string{"Bearer secret-2"}
		r.Header.Set("Proxy-Authorization", "Basic secret-3")
		r.Header.Set("X-Api-Key", "secret-4")
		r.Header.Set("X-Auth-Token", "secret-5")
		r.Header.Set("Cf-Access-Jwt-Assertion", "secret-6")
		r.Header.Set("X-Long", strings.Repeat("a", 4000))
		r.Header.Set("X-Evil", forged)
	})
	raw := buf.String()
	got := records()
	if len(got) != 1 || strings.Count(strings.TrimSpace(raw), "\n") != 0 || strings.Contains(raw, "secret-") {
		t.Fatalf("one record without credentials expected, got %q", raw)
	}
	rec := got[0]
	if rec["method"] != "GET" || rec["path"] != "/api/auth?probe=1" || rec["remote"] != "192.0.2.1:1234" || rec["host"] != "127.0.0.1:8260" ||
		rec["outcome"] != "allowed" || rec["status"] != nil {
		t.Fatalf("allowed record = %v", rec)
	}
	headers, _ := rec["headers"].(map[string]any)
	for _, name := range []string{"cookie", "AUTHORIZATION", "Proxy-Authorization", "X-Api-Key", "X-Auth-Token", "Cf-Access-Jwt-Assertion"} {
		if v, _ := headers[name].([]any); len(v) != 1 || v[0] != "[redacted]" {
			t.Fatalf("header %s = %v, want [redacted]", name, headers[name])
		}
	}
	if v, _ := headers["X-Long"].([]any); len(v) != 1 || len(v[0].(string)) > maxLoggedValue+len("…") {
		t.Fatalf("long header not capped: %d bytes", len(v[0].(string)))
	}
	if v, _ := headers["X-Evil"].([]any); len(v) != 1 || v[0] != forged {
		t.Fatalf("CR/LF header = %v, want it kept inside the one record", headers["X-Evil"])
	}

	for _, tc := range []struct {
		name, method, target, body, outcome string
		status                              int
		opts                                []reqOpt
	}{
		{"foreign Origin", http.MethodPost, "/api/login", login, "cross-origin request rejected", http.StatusForbidden, []reqOpt{withHeader("Origin", "https://evil.example")}},
		{"text/plain", http.MethodPost, "/api/login", login, "requests must use Content-Type: application/json", http.StatusUnsupportedMediaType, []reqOpt{withHeader("Content-Type", "text/plain")}},
		{"no cookie", http.MethodGet, "/api/sessions", "", "authentication required", http.StatusUnauthorized, nil},
		{"login", http.MethodPost, "/api/login", login, "allowed", 0, nil},
	} {
		w := ts.do(tc.method, tc.target, tc.body, tc.opts...)
		raw := buf.String()
		got := records()
		if len(got) != 1 || got[0]["outcome"] != tc.outcome || got[0]["method"] != tc.method || got[0]["path"] != tc.target {
			t.Fatalf("%s: records = %v", tc.name, got)
		}
		if status, _ := got[0]["status"].(float64); int(status) != tc.status || (tc.status != 0 && w.Code != tc.status) {
			t.Fatalf("%s: logged status %v, response %d, want %d", tc.name, got[0]["status"], w.Code, tc.status)
		}
		if strings.Contains(raw, testToken) {
			t.Fatalf("%s: a request body reached the log: %q", tc.name, raw)
		}
	}
	// A foreign Host can reach sign-in but cannot use another Host's cookie.
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", withCookie(ts), withHost("evil.example"))
	if got := records(); len(got) != 1 || got[0]["outcome"] != "authentication required" || got[0]["host"] != "evil.example" || got[0]["status"] != float64(http.StatusUnauthorized) {
		t.Fatalf("foreign Host: records = %v", got)
	}
}

func TestEmbeddedIndexAndSPAFallback(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	for _, target := range []string{"/", "/sessions/abc", "/index.html"} {
		w := ts.do(http.MethodGet, target, "")
		if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") || !strings.Contains(w.Body.String(), `<div id="root">`) {
			t.Fatalf("GET %s = %d %q %q", target, w.Code, w.Header().Get("Content-Type"), w.Body)
		}
	}
	assets := fstest.MapFS{
		"index.html":             {Data: []byte("<!doctype html><title>app</title>")},
		"assets/app.js":          {Data: []byte("console.log(1)")},
		"assets/style.css":       {Data: []byte("body{}")},
		"manifest.webmanifest":   {Data: []byte(`{"name":"UAM"}`)},
		"icon-192.png":           {Data: []byte("\x89PNG")},
		"favicon.svg":            {Data: []byte("<svg/>")},
		"licenses/Geist-OFL.txt": {Data: []byte("OFL")},
	}
	ts2 := newTestServer(t, ServerConfig{Assets: assets})
	if w := ts2.do(http.MethodGet, "/assets/app.js", ""); w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
		t.Fatalf("js = %d %q", w.Code, w.Header().Get("Content-Type"))
	}
	if w := ts2.do(http.MethodGet, "/assets/style.css", ""); !strings.HasPrefix(w.Header().Get("Content-Type"), "text/css") {
		t.Fatalf("css content type %q", w.Header().Get("Content-Type"))
	}
	// The web app manifest has its own media type, which Go's table lacks, and the page's policy.
	if w := ts2.do(http.MethodGet, "/manifest.webmanifest", ""); w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/manifest+json" || w.Header().Get("Content-Security-Policy") != contentSecurity {
		t.Fatalf("manifest = %d %q %q", w.Code, w.Header().Get("Content-Type"), w.Header().Get("Content-Security-Policy"))
	}
	if w := ts2.do(http.MethodGet, "/icon-192.png", ""); w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "image/png") {
		t.Fatalf("icon = %d %q", w.Code, w.Header().Get("Content-Type"))
	}
	// Hashed build output is cached for good; documents that name it, and the manifest, are
	// revalidated; the icons keep their names, so they are cached for a day.
	for target, want := range map[string]string{
		"/assets/app.js":          "public, max-age=31536000, immutable",
		"/assets/style.css":       "public, max-age=31536000, immutable",
		"/":                       "no-cache",
		"/index.html":             "no-cache",
		"/sessions/abc":           "no-cache",
		"/assets/":                "no-cache",
		"/manifest.webmanifest":   "no-cache",
		"/icon-192.png":           "public, max-age=86400",
		"/favicon.svg":            "public, max-age=86400",
		"/licenses/Geist-OFL.txt": "",
	} {
		if got := ts2.do(http.MethodGet, target, "").Header().Get("Cache-Control"); got != want {
			t.Fatalf("GET %s Cache-Control = %q, want %q", target, got, want)
		}
	}
	if w := ts2.do(http.MethodGet, "/assets/", ""); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "<title>app</title>") {
		t.Fatalf("directory must not be listed: %d %s", w.Code, w.Body)
	}
	if w := ts2.do(http.MethodGet, "/assets/missing.js", ""); w.Code != http.StatusNotFound || w.Header().Get("Cache-Control") != "" {
		t.Fatalf("missing asset = %d %q, want uncached 404", w.Code, w.Header().Get("Cache-Control"))
	}
	if w := ts2.do(http.MethodGet, "/api/nope", "", withCookie(ts2)); w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), `"error"`) {
		t.Fatalf("unknown api = %d %s", w.Code, w.Body)
	}
	// Without the app's page a client route has nothing to fall back to.
	bare := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"favicon.svg": {Data: []byte("<svg/>")}}})
	if w := bare.do(http.MethodGet, "/sessions/abc", ""); w.Code != http.StatusNotFound {
		t.Fatalf("client route without the app's page = %d", w.Code)
	}
}

func TestSessionRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	dir := t.TempDir()
	w := ts.do(http.MethodPost, "/api/projects", `{"dir":"`+dir+`"}`, auth)
	var project Project
	if err := json.Unmarshal(w.Body.Bytes(), &project); err != nil || w.Code != http.StatusCreated {
		t.Fatalf("add project = %d %s", w.Code, w.Body)
	}
	w = ts.do(http.MethodPost, "/api/sessions", `{"provider":"fake","project_id":"`+project.ID+`","name":"api task"}`, auth)
	if w.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", w.Code, w.Body)
	}
	var sum SessionSummary
	if err := json.Unmarshal(w.Body.Bytes(), &sum); err != nil || sum.State != StateIdle || !sum.Open || sum.Capabilities != allCaps {
		t.Fatalf("created summary = %+v %v", sum, err)
	}
	conv := ts.prov.Last()
	rid := mustUUID(t)
	prompt := `{"text":"hello","request_id":"` + rid + `"}`
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", prompt, auth); w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"status":"accepted"`) {
		t.Fatalf("prompt = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", prompt, auth); w.Code != http.StatusAccepted || len(conv.Sends()) != 1 {
		t.Fatalf("repeat prompt = %d sends=%d", w.Code, len(conv.Sends()))
	}
	ts.want(t, http.StatusConflict, http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", `{"text":"again","request_id":"`+mustUUID(t)+`"}`, auth)
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", `{"text":"x"}`, auth)
	conv.EmitInteraction(permissionRequest("p1"))
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/sessions/"+sum.ID+"/interactions/p1", `{"decision":"maybe"}`, auth)
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/interactions/p1", `{"decision":"allow"}`, auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"state":"answered"`) {
		t.Fatalf("answer = %d %s", w.Code, w.Body)
	}
	ts.want(t, http.StatusConflict, http.MethodPost, "/api/sessions/"+sum.ID+"/interactions/p1", `{"decision":"deny"}`, auth)
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/cancel", "", auth); w.Code != http.StatusAccepted || conv.Cancels() != 1 {
		t.Fatalf("cancel = %d cancels=%d", w.Code, conv.Cancels())
	}
	if w := ts.do(http.MethodPatch, "/api/sessions/"+sum.ID, `{"name":"renamed"}`, auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"name":"renamed"`) {
		t.Fatalf("rename = %d %s", w.Code, w.Body)
	}
	w = ts.do(http.MethodGet, "/api/sessions/"+sum.ID, "", auth)
	var d SessionDetail
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil || d.LastSubmission == nil || d.LastSubmission.RequestID != rid || len(d.Interactions) != 1 {
		t.Fatalf("detail = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/close", "", auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"state":"closed"`) || conv.Closes() != 1 {
		t.Fatalf("close = %d %s", w.Code, w.Body)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/missing", "", auth)
	w = ts.do(http.MethodGet, "/api/meta", "", auth)
	var meta Meta
	if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil || meta.Version != "test" || len(meta.Providers) != 1 || !meta.Providers[0].Available {
		t.Fatalf("meta = %s", w.Body)
	}
	canonical, _ := canonicalWorkdir("dir", dir)
	if len(meta.RecentWorkdirs) != 1 || meta.RecentWorkdirs[0] != canonical {
		t.Fatalf("recent workdirs = %q", meta.RecentWorkdirs)
	}
}

// Meta says when the service started, the same on every read, so a page
// tells a service restart from a reconnect to the same service.
func TestMetaSaysWhenTheServiceStarted(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	read := func() time.Time {
		t.Helper()
		w := ts.do(http.MethodGet, "/api/meta", "", auth)
		var meta Meta
		if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil || w.Code != http.StatusOK {
			t.Fatalf("meta = %d %s", w.Code, w.Body)
		}
		return meta.Started
	}
	first := read()
	if first.IsZero() || time.Since(first) > time.Minute {
		t.Fatalf("started = %v", first)
	}
	if again := read(); !again.Equal(first) {
		t.Fatalf("started changed between reads: %v, then %v", first, again)
	}
}

// Meta says how far the clock of the service is ahead of UTC, which the
// schedules of routines go by.
func TestUTCOffsetIsInMinutes(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]int{"UTC": 0, "Asia/Singapore": 480, "Asia/Kolkata": 330, "America/New_York": -300} {
		zone, err := time.LoadLocation(name)
		if err != nil {
			t.Fatal(err)
		}
		if got := utcOffset(time.Date(2026, 12, 31, 9, 0, 0, 0, zone)); got != want {
			t.Fatalf("offset of %s = %d, want %d", name, got, want)
		}
	}
	ts := newTestServer(t, ServerConfig{})
	if body := ts.do(http.MethodGet, "/api/meta", "", withCookie(ts)).Body.String(); !strings.Contains(body, `"utc_offset":`) {
		t.Fatalf("meta has no offset: %s", body)
	}
}

// JSON routes refuse a malformed body, or data after the JSON value, before
// they act.
func TestJSONRoutesRefuseMalformedBodies(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	projects := ts.m.Projects()
	task := "/api/sessions/" + sum.ID
	for _, route := range []struct{ method, target string }{
		{http.MethodPost, "/api/projects"},
		{http.MethodPatch, "/api/projects/" + sum.ProjectID},
		{http.MethodPost, "/api/settings/custom-models/discover"},
		{http.MethodPost, "/api/sessions"},
		{http.MethodPatch, task},
		{http.MethodPost, task + "/prompt"},
		{http.MethodPost, task + "/command"},
		{http.MethodPost, task + "/interactions/p1"},
	} {
		for _, body := range []string{`{"name":`, `{"name":"x"} {}`} {
			if w := ts.do(route.method, route.target, body, auth); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid JSON body") {
				t.Errorf("%s %s with %q = %d %s", route.method, route.target, body, w.Code, w.Body)
			}
		}
	}
	after := ts.m.Projects()
	if len(after) != len(projects) || after[0].Name != projects[0].Name || len(ts.m.List()) != 1 || ts.m.List()[0].Name != sum.Name || len(conv.Sends()) != 0 {
		t.Fatalf("a refused body changed state: projects %+v, tasks %+v, sends %d", after, ts.m.List(), len(conv.Sends()))
	}
}

// A route answers a failure with its status and message, never a success.
func TestRoutesReportFailures(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, _ := createSession(t, ts.m, ts.prov)
	for _, c := range []struct {
		name, method, target, body string
		status                     int
		msg                        string
	}{
		{"previous of a missing project", http.MethodGet, "/api/projects/missing/previous", "", http.StatusNotFound, "project not found"},
		{"command on a missing task", http.MethodPost, "/api/sessions/missing/command", `{"name":"compact","request_id":"` + mustUUID(t) + `"}`, http.StatusNotFound, "session not found"},
		{"commands of a missing task", http.MethodGet, "/api/sessions/missing/commands", "", http.StatusNotFound, "session not found"},
		{"files of a missing task", http.MethodGet, "/api/sessions/missing/files/tree", "", http.StatusNotFound, "session not found"},
		{"close a missing task", http.MethodPost, "/api/sessions/missing/close", "", http.StatusNotFound, "session not found"},
		{"events of a missing task", http.MethodGet, "/api/events?session=missing", "", http.StatusNotFound, "session not found"},
		{"compact missing subagent", http.MethodGet, "/api/sessions/" + sum.ID + "/subagents/missing?view=" + compactRepresentation, "", http.StatusNotFound, "subagent not found"},
		{"discover without a usable base URL", http.MethodPost, "/api/settings/custom-models/discover", `{"base_url":"not a url","api_key_env":"UAM_TEST_KEY"}`, http.StatusBadRequest, ""},
	} {
		w := ts.do(c.method, c.target, c.body, auth)
		var got struct{ Error string }
		if w.Code != c.status || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Error == "" || c.msg != "" && got.Error != c.msg {
			t.Errorf("%s = %d %s, want %d %q", c.name, w.Code, w.Body, c.status, c.msg)
		}
	}

	// An upload whose body cannot be read stores nothing.
	r := httptest.NewRequest(http.MethodPost, "/api/sessions/"+sum.ID+"/attachments?name=a.txt", iotest.ErrReader(errors.New("connection reset")))
	r.Host = "127.0.0.1:8260"
	r.Header.Set("Content-Type", "application/octet-stream")
	auth(r)
	w := httptest.NewRecorder()
	ts.srv.ServeHTTP(w, r)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "could not read the upload") {
		t.Fatalf("unreadable upload = %d %s", w.Code, w.Body)
	}

	// A provider that cannot list its previous sessions fails the list.
	m, prov, _, p := importManager(t)
	imp, err := NewServer(ServerConfig{Manager: m, Token: testToken, Assets: fstest.MapFS{"index.html": {Data: []byte("app")}}})
	noErr(t, err)
	t.Cleanup(imp.Close)
	prov.SetPrevious(nil, errors.New("listing failed"))
	its := &testServer{srv: imp, m: m, prov: prov}
	w = its.do(http.MethodGet, "/api/projects/"+p.ID+"/previous", "", withCookie(its))
	if w.Code != http.StatusBadGateway || !strings.Contains(w.Body.String(), "could not list previous") {
		t.Fatalf("previous = %d %s", w.Code, w.Body)
	}

	// Once the service shuts down, no event stream starts.
	noErr(t, ts.m.Shutdown(context.Background()))
	ts.want(t, http.StatusServiceUnavailable, http.MethodGet, "/api/events", "", auth)
}

func TestPromptModeAndQueueRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	base := "/api/sessions/" + sum.ID
	prompt := func(text, rid, mode string) *httptest.ResponseRecorder {
		body := `{"text":"` + text + `","request_id":"` + rid + `"`
		if mode != "" {
			body += `,"mode":"` + mode + `"`
		}
		return ts.do(http.MethodPost, base+"/prompt", body+"}", auth)
	}
	if w := prompt("first", mustUUID(t), ""); w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"status":"accepted"`) {
		t.Fatalf("prompt without mode = %d %s", w.Code, w.Body)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if w := prompt("x", mustUUID(t), "later"); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown mode = %d, want 400", w.Code)
	}
	if w := prompt("x", mustUUID(t), "send"); w.Code != http.StatusConflict {
		t.Fatalf("send while busy = %d, want 409", w.Code)
	}
	rid := mustUUID(t)
	w := prompt("queued one", rid, "queue")
	var sub Submission
	if err := json.Unmarshal(w.Body.Bytes(), &sub); err != nil || w.Code != http.StatusAccepted || sub.Status != SubmissionQueued || sub.RequestID != rid {
		t.Fatalf("queue while busy = %d %s", w.Code, w.Body)
	}
	if w := prompt("steer it", mustUUID(t), "steer"); w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"status":"accepted"`) || len(conv.Steers()) != 1 {
		t.Fatalf("steer while busy = %d %s", w.Code, w.Body)
	}
	w = ts.do(http.MethodGet, base, "", auth)
	var d SessionDetail
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil || d.Queued != 1 || len(d.Queue) != 1 || d.Queue[0].RequestID != rid || d.Queue[0].Text != "queued one" || d.QueuePaused {
		t.Fatalf("detail = %d %s", w.Code, w.Body)
	}
	for range 2 {
		ts.want(t, http.StatusNoContent, http.MethodDelete, base+"/queue/"+rid, "", auth)
	}
	ts.want(t, http.StatusNotFound, http.MethodDelete, base+"/queue/"+mustUUID(t), "", auth)
	prompt("again", mustUUID(t), "queue")
	conv.EmitTurn(agentapi.TurnCancelled, "")
	ts.want(t, http.StatusNoContent, http.MethodPost, base+"/queue/resume", "", auth)
	waitUntil(t, "resumed queue sent", func() bool { return len(conv.Sends()) == 2 })
	if w := prompt("more", mustUUID(t), "queue"); !strings.Contains(w.Body.String(), `"status":"queued"`) {
		t.Fatalf("queue behind the resumed prompt = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, base+"/queue/clear", "", auth); w.Code != http.StatusNoContent || ts.m.List()[0].Queued != 0 {
		t.Fatalf("clear = %d %s", w.Code, w.Body)
	}
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/sessions/missing/queue/clear", "", auth)
}

func TestEventStreamOverHTTP(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.srv.heartbeat = 50 * time.Millisecond
	sum, conv := createSession(t, ts.m, ts.prov)
	httpSrv := httptest.NewServer(ts.srv)
	defer httpSrv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, httpSrv.URL+"/api/events?session="+sum.ID, nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: validCookie(ts.srv, req.Host)})
	resp, err := http.DefaultClient.Do(req)
	noErr(t, err)
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("events = %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	reader := bufio.NewReader(resp.Body)
	next := func() string {
		var b strings.Builder
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("read stream: %v", err)
			}
			if line == "\n" {
				if b.Len() > 0 && !strings.HasPrefix(b.String(), "retry:") {
					return b.String()
				}
				b.Reset()
				continue
			}
			b.WriteString(line)
		}
	}
	if first := next(); !strings.Contains(first, "event: snapshot") {
		t.Fatalf("first event = %q", first)
	}
	const text = "<script>alert(1)</script>\n\nevent: forged\ndata: {}"
	conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: text})
	sawItem, sawHeartbeat := false, false
	for !sawItem || !sawHeartbeat {
		ev := next()
		if strings.HasPrefix(ev, "event: item\n") {
			if strings.Contains(ev, "<script>") || strings.Contains(ev, "\nevent: forged") {
				t.Fatalf("unescaped stream content = %q", ev)
			}
			var payload struct {
				Item agentapi.Item `json:"item"`
			}
			data := strings.TrimSuffix(strings.TrimPrefix(ev, "event: item\ndata: "), "\n")
			if err := json.Unmarshal([]byte(data), &payload); err != nil || payload.Item.Text != text {
				t.Fatalf("stream JSON = %q, %v", data, err)
			}
		}
		sawItem = sawItem || strings.Contains(ev, "event: item")
		sawHeartbeat = sawHeartbeat || strings.HasPrefix(ev, "event: keep-alive\n")
	}
	cancel() // the browser goes away
	waitUntil(t, "subscriber removed", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return len(ts.m.subs) == 0
	})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if conv.Cancels() != 0 || conv.Closes() != 0 {
		t.Fatal("stream disconnect reached the provider")
	}
	if d := detail(t, ts.m, sum.ID); d.State != StateCompleted {
		t.Fatalf("state after disconnect = %s", d.State)
	}
}

func TestSessionCookieIsHostBoundAndExpires(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{PublicOrigins: []string{"https://uam.example.com"}})
	sessions := func(host, cookie string) int {
		return ts.do(http.MethodGet, "/api/sessions", "", withHost(host), func(r *http.Request) {
			r.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
		}).Code
	}
	loopback := validCookie(ts.srv, "127.0.0.1:8260")
	if code := sessions("127.0.0.1:8260", loopback); code != http.StatusOK {
		t.Fatalf("cookie on its own host = %d, want 200", code)
	}
	if code := sessions("uam.example.com", loopback); code != http.StatusUnauthorized {
		t.Fatalf("loopback cookie replayed at the public host = %d, want 401", code)
	}
	expired := sessionCookie(ts.srv.signKey, "127.0.0.1:8260", time.Now().Add(-time.Second).Unix())
	if code := sessions("127.0.0.1:8260", expired); code != http.StatusUnauthorized {
		t.Fatalf("expired cookie = %d, want 401", code)
	}
	for _, bad := range []string{"", "nodot", "x." + strings.Repeat("0", 64)} {
		if code := sessions("127.0.0.1:8260", bad); code != http.StatusUnauthorized {
			t.Fatalf("malformed cookie %q = %d, want 401", bad, code)
		}
	}
	login := `{"token":"` + testToken + `"}`
	w := ts.do(http.MethodPost, "/api/login", login, withHost("uam.example.com"), withHeader("Origin", "https://uam.example.com"))
	if w.Code != http.StatusNoContent {
		t.Fatalf("login = %d %s", w.Code, w.Body)
	}
	minted := w.Result().Cookies()[0].Value
	if code := sessions("uam.example.com", minted); code != http.StatusOK {
		t.Fatalf("minted cookie on its host = %d, want 200", code)
	}
	if code := sessions("127.0.0.1:8260", minted); code != http.StatusUnauthorized {
		t.Fatalf("public cookie replayed at loopback = %d, want 401", code)
	}
	// Any Host reaches the service with sign-in on, but a rebound name holds
	// no cookie for itself: one minted for loopback does not open it.
	if code := sessions("evil.example", loopback); code != http.StatusUnauthorized {
		t.Fatalf("loopback cookie replayed at a foreign host = %d, want 401", code)
	}
	if code := sessions("evil.example", validCookie(ts.srv, "evil.example")); code != http.StatusOK {
		t.Fatalf("cookie minted for a foreign host on that host = %d, want 200", code)
	}
}

func TestLoginBodyIsSmall(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	body := `{"token":"` + strings.Repeat("a", maxLoginBytes) + `"}`
	ts.want(t, http.StatusRequestEntityTooLarge, http.MethodPost, "/api/login", body)
}

// Cookies and file keys are signed with a separate secret kept in its own
// owner-only file, not with the access token; a cookie signed with the token
// by an earlier release no longer signs in.
func TestSigningUsesASeparateSecret(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	path := filepath.Join(filepath.Dir(ts.m.store.Path()), signingKeyFileName)
	info, err := os.Stat(path)
	noErr(t, err)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("signing key mode = %v", info.Mode().Perm())
	}
	if bytes.Equal(ts.srv.signKey, []byte(testToken)) {
		t.Fatal("signing key is the token")
	}
	sum, _ := viewTask(t, ts)
	e := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	byToken := e + "." + legacyMAC("uam-web-file-v2|127.0.0.1:8260|"+sum.ID+"|"+e)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions/"+sum.ID+"/files/key/"+byToken+"/notes.md", "")
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions/"+sum.ID+"/files/key/"+fileKey(ts.srv.signKey, "127.0.0.1:8260", "test-session", sum.ID, time.Now().Add(time.Hour).Unix())+"/notes.md", "")
	old := sessionCookie([]byte(testToken), "127.0.0.1:8260", time.Now().Add(time.Hour).Unix())
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", func(r *http.Request) { r.AddCookie(&http.Cookie{Name: cookieName, Value: old}) })
	again, err := NewServer(ServerConfig{Manager: ts.m, Token: testToken, Assets: fstest.MapFS{"index.html": {Data: []byte("x")}}})
	noErr(t, err)
	t.Cleanup(again.Close)
	if !bytes.Equal(again.signKey, ts.srv.signKey) {
		t.Fatal("signing key changed across restarts")
	}
}

// A refused request whose body never arrives does not hold its connection
// past the read deadline.
func TestRefusedRequestWithAWithheldBodyIsBounded(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	srv := httptest.NewServer(uamlog.Requests(ts.srv))
	t.Cleanup(srv.Close)
	for _, tc := range []struct {
		name, contentType string
		want              int
	}{{"unauthenticated", "application/json", http.StatusUnauthorized}, {"wrong type", "text/plain", http.StatusUnsupportedMediaType}} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			conn, err := net.Dial("tcp", srv.Listener.Addr().String())
			noErr(t, err)
			defer func() { _ = conn.Close() }()
			_ = conn.SetDeadline(time.Now().Add(loginReadWait + 10*time.Second))
			if _, err := io.WriteString(conn, "POST /api/sessions HTTP/1.1\r\nHost: "+srv.Listener.Addr().String()+"\r\nContent-Type: "+tc.contentType+"\r\nContent-Length: 1000\r\n\r\n"); err != nil {
				t.Fatal(err)
			}
			br := bufio.NewReader(conn)
			resp, err := http.ReadResponse(br, nil)
			if err != nil {
				t.Fatalf("no response: %v", err)
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			if resp.StatusCode != tc.want {
				t.Fatalf("status = %d, want %d", resp.StatusCode, tc.want)
			}
			if rest, err := io.ReadAll(br); err != nil || len(rest) > 0 {
				t.Fatalf("connection still open: %v %q", err, rest)
			}
		})
	}
}

// A request may carry several session cookies; the first that verifies and is
// not signed out counts, whatever comes before it.
func TestSessionCookieIsFoundAmongSeveral(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	host := "127.0.0.1:8260"
	signedOut, live := validCookie(ts.srv, host), validCookie(ts.srv, host)
	with := func(values ...string) reqOpt {
		return func(r *http.Request) {
			for _, v := range values {
				r.AddCookie(&http.Cookie{Name: cookieName, Value: v})
			}
		}
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", with(signedOut))
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", with("junk", signedOut, live))
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", with("junk", signedOut))
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", with("junk", live))
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", with(live))
}

// Every response limits the browser features a page may use, keeping
// clipboard writes for the copy buttons, and one the browser received over
// HTTPS tells it to keep using HTTPS.
func TestResponsesCarryPermissionsPolicyAndHTTPSOnly(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"index.html": {Data: []byte("app")}}})
	for _, target := range []string{"/", "/api/sessions", "/api/meta"} {
		for name, opts := range map[string][]reqOpt{
			"http":  {withCookie(ts)},
			"https": {behindHTTPSProxy, withCookie(ts)},
		} {
			h := ts.do(http.MethodGet, target, "", opts...).Header()
			policy := h.Get("Permissions-Policy")
			for _, part := range []string{"camera=()", "microphone=()", "geolocation=()", "clipboard-write=(self)"} {
				if !slices.Contains(strings.Split(policy, ", "), part) {
					t.Errorf("%s %s Permissions-Policy = %q, want %s", name, target, policy, part)
				}
			}
			// Copy buttons write the clipboard; tests read it back.
			if strings.Contains(policy, "clipboard-read") || strings.Contains(policy, "clipboard-write=()") {
				t.Errorf("%s %s Permissions-Policy = %q limits the clipboard", name, target, policy)
			}
			want := ""
			if name == "https" {
				want = "max-age=31536000"
			}
			if got := h.Get("Strict-Transport-Security"); got != want {
				t.Errorf("%s %s Strict-Transport-Security = %q, want %q", name, target, got, want)
			}
			for _, header := range []string{"Cross-Origin-Resource-Policy", "Cross-Origin-Opener-Policy"} {
				if got := h.Get(header); got != "" {
					t.Errorf("%s %s %s = %q, want none", name, target, header, got)
				}
			}
		}
	}
}
