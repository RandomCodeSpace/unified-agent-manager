package web

import (
	"net/http"
	"testing"
	"testing/fstest"
)

// staticAssets stand for a build of the web app.
func staticAssets() fstest.MapFS {
	return fstest.MapFS{
		"index.html":               {Data: []byte(`<!doctype html><div id="root"></div>`)},
		"nested/page.html":         {Data: []byte("<!doctype html>a page")},
		"assets/app.js":            {Data: []byte("console.log(1)")},
		"assets/other.js":          {Data: []byte("(()=>{})();")},
		"assets/other.js.map":      {Data: []byte("{}")},
		"assets/style.css":         {Data: []byte("body{}")},
		"assets/inter-latin.woff2": {Data: []byte("wOF2")},
	}
}

// Every response of the app and its API keeps the service policy, byte for
// byte, and stays unframeable: a page, an asset, the SPA fallback, a missing
// file, the API or a refusal.
func TestAppResponsesKeepTheServicePolicy(t *testing.T) {
	t.Parallel()
	const want = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
	if contentSecurity != want {
		t.Fatalf("service policy changed:\n got %q\nwant %q", contentSecurity, want)
	}
	ts := newTestServer(t, ServerConfig{Assets: staticAssets()})
	createSession(t, ts.m, ts.prov)
	paths := []string{
		"/", "/index.html", "/sessions/abc", "/nested/page.html", "/diagram-frame.html",
		"/assets/other.js", "/assets/other.js.map", "/assets/app.js", "/assets/style.css", "/assets/inter-latin.woff2",
		"/missing.js", "/api/auth", "/api/sessions", "/api/nope", "/api/sessions/none",
	}
	for _, p := range paths {
		w := ts.do(http.MethodGet, p, "", withCookie(ts))
		if got := w.Header().Get("Content-Security-Policy"); got != contentSecurity {
			t.Fatalf("GET %s (%d): CSP = %q", p, w.Code, got)
		}
		if got := w.Header().Get("X-Frame-Options"); got != "DENY" {
			t.Fatalf("GET %s (%d): X-Frame-Options = %q", p, w.Code, got)
		}
	}
	// Refusals and state changes too.
	for _, w := range []interface{ Header() http.Header }{
		ts.do(http.MethodPost, "/index.html", "{}", withHeader("Origin", "https://evil.example")),
		ts.do(http.MethodGet, "/api/sessions", ""),
		ts.do(http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`),
		ts.do(http.MethodPost, "/api/logout", "", withCookie(ts)),
	} {
		if got := w.Header().Get("Content-Security-Policy"); got != contentSecurity {
			t.Fatalf("CSP = %q", got)
		}
	}
}
