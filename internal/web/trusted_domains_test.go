package web

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestCleanTrustedDomainsValidation(t *testing.T) {
	t.Parallel()
	const schemeHint = "Enter the host name only, for example x.com. Leave out https:// and the path."

	label63 := strings.Repeat("a", 63)
	label64 := strings.Repeat("a", 64)
	// 63 + 1 + 63 + 1 + 63 + 1 + 61 = 253
	host253 := label63 + "." + label63 + "." + label63 + "." + strings.Repeat("b", 61)
	host254 := label63 + "." + label63 + "." + label63 + "." + strings.Repeat("b", 62)

	validCases := []struct {
		in   string
		want string
	}{
		{"grafana.corp.example.com", "grafana.corp.example.com"},
		{"  Grafana.Corp.Example.COM  ", "grafana.corp.example.com"},
		{"*.cdn.example.net", "*.cdn.example.net"},
		{" *.CDN.Example.Net:8443 ", "*.cdn.example.net:8443"},
		{"intranet", "intranet"},
		{"intranet:8443", "intranet:8443"},
		{"localhost", "localhost"},
		{"LOCALHOST:3000", "localhost:3000"},
		{"*.localhost", "*.localhost"},
		{"*.localhost:8080", "*.localhost:8080"},
		{"127.0.0.1", "127.0.0.1"},
		{"10.20.30.40:8080", "10.20.30.40:8080"},
		{"192.168.1.1:1", "192.168.1.1:1"},
		{"x.com:65535", "x.com:65535"},
		{"a-b.c-1.example", "a-b.c-1.example"},
		{"123.example.com", "123.example.com"},
		{"data:8080", "data:8080"},
		{label63 + ".com", label63 + ".com"},
		{host253, host253},
	}
	for _, tc := range validCases {
		got, err := store.CleanTrustedDomain(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("CleanTrustedDomain(%q) = %q, %v; want %q, nil", tc.in, got, err, tc.want)
		}
	}

	refusedCases := []struct {
		name    string
		in      string
		wantSub []string
	}{
		{"empty", "", []string{"Enter a host name"}},
		{"spaces only", "   ", []string{"Enter a host name"}},
		{"https scheme and path", "https://x.com/path", []string{"https://x.com/path", schemeHint}},
		{"http scheme", "http://x.com", []string{"http://x.com", schemeHint}},
		{"ws scheme", "ws://x.com:8080", []string{"ws://x.com:8080", schemeHint}},
		{"bare scheme colon", "https:x.com", []string{"https:x.com", schemeHint}},
		{"javascript scheme", "javascript:alert(1)", []string{"javascript:alert(1)", schemeHint}},
		{"path only", "x.com/path", []string{"x.com/path", schemeHint}},
		{"trailing slash", "x.com/", []string{"x.com/", schemeHint}},
		{"protocol relative", "//x.com", []string{"//x.com", schemeHint}},
		{"query string", "x.com?a=1", []string{"x.com?a=1", schemeHint}},
		{"fragment", "x.com#top", []string{"x.com#top", schemeHint}},
		{"bare wildcard", "*", []string{"*"}},
		{"wildcard dot only", "*.", []string{"*."}},
		{"double wildcard", "*.*.x.com", []string{"*.*.x.com"}},
		{"middle wildcard", "a.*.x.com", []string{"a.*.x.com"}},
		{"partial label wildcard", "foo*.x.com", []string{"foo*.x.com"}},
		{"trailing wildcard", "x.*", []string{"x.*"}},
		{"wildcard port", "x.com:*", []string{"x.com:*"}},
		{"space inside", "a.com b.com", []string{"a.com b.com", "whitespace"}},
		{"tab inside", "a.com\tb.com", []string{"a.com b.com", "whitespace"}},
		{"newline inside", "a.com\nb.com", []string{"a.com b.com", "whitespace"}},
		{"null byte", "a.com\x00b", []string{"a.comb"}},
		{"leading hyphen", "-bad.com", []string{"-bad.com"}},
		{"trailing hyphen", "bad-.com", []string{"bad-.com"}},
		{"empty label", "a..b.com", []string{"a..b.com"}},
		{"leading dot", ".x.com", []string{".x.com"}},
		{"trailing dot", "x.com.", []string{"x.com."}},
		{"label over 63", label64 + ".com", []string{label64}},
		{"host over 253", host254, []string{label63}},
		{"underscore", "a_b.example.com", []string{"a_b.example.com"}},
		{"userinfo", "user@x.com", []string{"user@x.com"}},
		{"csp keyword", "'self'", []string{"'self'"}},
		{"semicolon injection", "x.com;script-src", []string{"x.com;script-src"}},
		{"non-ascii", "münchen.de", []string{"münchen.de"}},
		{"bad ipv4 octet", "999.999.999.999", []string{"999.999.999.999"}},
		{"ipv4 256", "256.1.1.1", []string{"256.1.1.1"}},
		{"ipv4 short", "1.2.3", []string{"1.2.3"}},
		{"ipv4 leading zero", "01.2.3.4", []string{"01.2.3.4"}},
		{"numeric only label", "12345", []string{"12345"}},
		{"wildcard ipv4", "*.127.0.0.1", []string{"*.127.0.0.1"}},
		{"wildcard top-level domain", "*.com", []string{"*.com", "public suffix"}},
		{"wildcard two-label public suffix", "*.co.uk", []string{"*.co.uk", "public suffix"}},
		{"wildcard private public suffix", "*.github.io:443", []string{"*.github.io:443", "public suffix"}},
		{"ipv6 bracketed", "[::1]", []string{"[::1]"}},
		{"ipv6 bare", "::1", []string{"::1"}},
		{"empty port", "x.com:", []string{"x.com:"}},
		{"port zero", "x.com:0", []string{"x.com:0"}},
		{"port leading zero", "x.com:080", []string{"x.com:080"}},
		{"port overflow", "x.com:65536", []string{"x.com:65536"}},
		{"port non-numeric", "x.com:abc", []string{"x.com:abc"}},
		{"port missing host", ":8080", []string{":8080"}},
		{"two colons", "x.com:80:80", []string{"x.com:80:80"}},
	}
	for _, tc := range refusedCases {
		got, err := store.CleanTrustedDomain(tc.in)
		if err == nil {
			t.Errorf("%s: CleanTrustedDomain(%q) = %q, nil; want error", tc.name, tc.in, got)
			continue
		}
		for _, sub := range tc.wantSub {
			if !strings.Contains(err.Error(), sub) {
				t.Errorf("%s: error %q does not contain %q", tc.name, err.Error(), sub)
			}
		}
	}

	// Normalisation, deduplication keeping order, and the 50-entry limit.
	deduped, err := store.CleanTrustedDomains([]string{
		"  B.Example.COM ",
		"*.CDN.example.net",
		"b.example.com",
		"intranet:8443",
		"*.cdn.example.net",
	})
	wantDeduped := []string{"b.example.com", "*.cdn.example.net", "intranet:8443"}
	if err != nil || !slices.Equal(deduped, wantDeduped) {
		t.Fatalf("deduped = %v, %v; want %v", deduped, err, wantDeduped)
	}

	fifty := make([]string, store.MaxTrustedDomains)
	for i := range fifty {
		fifty[i] = fmt.Sprintf("host-%02d.example.com", i)
	}
	if got, err := store.CleanTrustedDomains(fifty); err != nil || len(got) != store.MaxTrustedDomains {
		t.Fatalf("50 domains = len %d, %v", len(got), err)
	}
	// A duplicate on top of 50 deduplicates back to 50.
	if got, err := store.CleanTrustedDomains(append(slices.Clone(fifty), "HOST-00.example.com")); err != nil || len(got) != store.MaxTrustedDomains {
		t.Fatalf("50 + duplicate = len %d, %v", len(got), err)
	}
	// 51 distinct entries are refused.
	if _, err := store.CleanTrustedDomains(append(slices.Clone(fifty), "host-50.example.com")); err == nil || !strings.Contains(err.Error(), "50") {
		t.Fatalf("51 domains err = %v, want limit error", err)
	}
}

func TestTrustedDomainCSPCompositionAndEmptyPin(t *testing.T) {
	t.Parallel()
	// Pin today's policies byte-for-byte.
	const wantContent = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
	const wantView = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; connect-src 'none'; form-action 'none'; frame-ancestors 'self'"
	const wantMedia = "frame-ancestors 'self'"
	const wantArtifact = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'"

	sum := sha256.Sum256([]byte(frameScript))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	wantFrame := "default-src 'none'; script-src " + hash + "; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
	gotFrameBase, _ := framePolicy([]byte(`<!doctype html><script>` + frameScript + `</script>`))

	if contentSecurity != wantContent {
		t.Fatalf("contentSecurity changed:\n got %q\nwant %q", contentSecurity, wantContent)
	}
	if viewSecurity != wantView {
		t.Fatalf("viewSecurity changed:\n got %q\nwant %q", viewSecurity, wantView)
	}
	if mediaSecurity != wantMedia {
		t.Fatalf("mediaSecurity changed:\n got %q\nwant %q", mediaSecurity, wantMedia)
	}
	if artifactSecurity != wantArtifact {
		t.Fatalf("artifactSecurity changed:\n got %q\nwant %q", artifactSecurity, wantArtifact)
	}
	if gotFrameBase != wantFrame {
		t.Fatalf("framePolicy changed:\n got %q\nwant %q", gotFrameBase, wantFrame)
	}

	// Empty list (nil or empty slice) keeps every policy byte-identical.
	for _, empty := range [][]string{nil, {}} {
		if got := artifactPolicyWithDomains("text/html", empty); got != wantArtifact {
			t.Errorf("artifactPolicyWithDomains(empty) = %q, want %q", got, wantArtifact)
		}
		if got := viewPolicyWithDomains("text/html", empty); got != wantView {
			t.Errorf("viewPolicyWithDomains(empty) = %q, want %q", got, wantView)
		}
		if got := framePolicyWithDomains(gotFrameBase, empty); got != wantFrame {
			t.Errorf("framePolicyWithDomains(empty) = %q, want %q", got, wantFrame)
		}
	}

	domains := []string{"grafana.corp.example.com", "*.cdn.example.net", "intranet:8443"}
	joined := "grafana.corp.example.com *.cdn.example.net intranet:8443"

	wantArtifactWith := "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;" +
		" default-src 'self' data: blob: " + joined + ";" +
		" script-src 'self' 'unsafe-inline' " + joined + ";" +
		" style-src 'self' 'unsafe-inline' " + joined + ";" +
		" img-src 'self' data: blob: " + joined + ";" +
		" font-src 'self' data: " + joined + ";" +
		" connect-src " + joined + ";" +
		" form-action 'none';" +
		" frame-ancestors 'self'"
	if got := artifactPolicyWithDomains("text/html", domains); got != wantArtifactWith {
		t.Errorf("artifactPolicyWithDomains:\n got %q\nwant %q", got, wantArtifactWith)
	}

	wantViewWith := "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;" +
		" connect-src " + joined + ";" +
		" form-action 'none';" +
		" frame-ancestors 'self'"
	if got := viewPolicyWithDomains("text/html", domains); got != wantViewWith {
		t.Errorf("viewPolicyWithDomains:\n got %q\nwant %q", got, wantViewWith)
	}

	wantFrameWith := "default-src 'none';" +
		" script-src " + hash + ";" +
		" style-src 'self' 'unsafe-inline' " + joined + ";" +
		" img-src data: " + joined + ";" +
		" font-src 'self' " + joined + ";" +
		" connect-src 'none';" +
		" base-uri 'none';" +
		" form-action 'none';" +
		" frame-ancestors 'self'"
	if got := framePolicyWithDomains(gotFrameBase, domains); got != wantFrameWith {
		t.Errorf("framePolicyWithDomains:\n got %q\nwant %q", got, wantFrameWith)
	}

	// Media types keep mediaSecurity unchanged even with trusted domains.
	for _, mime := range []string{"application/pdf", "video/mp4", "audio/mpeg"} {
		if got := viewPolicyWithDomains(mime, domains); got != wantMedia {
			t.Errorf("viewPolicyWithDomains(%q) = %q, want %q", mime, got, wantMedia)
		}
		if got := artifactPolicyWithDomains(mime, domains); got != wantMedia {
			t.Errorf("artifactPolicyWithDomains(%q) = %q, want %q", mime, got, wantMedia)
		}
	}
}

func TestTrustedDomainsSettingsRoundTripAndPersistence(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)

	// Empty by default and omitted from JSON.
	w := ts.do(http.MethodGet, "/api/settings", "", auth)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "trusted_domains") {
		t.Fatalf("initial GET /api/settings = %d %s", w.Code, w.Body.String())
	}

	// Bad shapes and invalid entries are refused with 400 and change nothing.
	for _, body := range []string{
		`{"trusted_domains":null}`,
		`{"trusted_domains":"x.com"}`,
		`{"trusted_domains":[123]}`,
	} {
		w := ts.do(http.MethodPatch, "/api/settings", body, auth)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("PATCH %s = %d %s, want 400", body, w.Code, w.Body.String())
		}
	}
	w = ts.do(http.MethodPatch, "/api/settings", `{"trusted_domains":["https://x.com/path"]}`, auth)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "Enter the host name only, for example x.com. Leave out https:// and the path.") {
		t.Fatalf("invalid domain PATCH = %d %s", w.Code, w.Body.String())
	}

	// Valid entries are trimmed, lower-cased, deduped keeping order, and persisted.
	w = ts.do(http.MethodPatch, "/api/settings", `{"trusted_domains":[" Grafana.Corp.Example.COM ","*.CDN.example.net","grafana.corp.example.com","intranet:8443"]}`, auth)
	if w.Code != http.StatusOK {
		t.Fatalf("PATCH valid = %d %s", w.Code, w.Body.String())
	}
	var got Settings
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := []string{"grafana.corp.example.com", "*.cdn.example.net", "intranet:8443"}
	if !slices.Equal(got.TrustedDomains, want) {
		t.Fatalf("PATCH response trusted_domains = %v, want %v", got.TrustedDomains, want)
	}

	// A rejected update leaves saved entries untouched.
	w = ts.do(http.MethodPatch, "/api/settings", `{"trusted_domains":["grafana.corp.example.com","*"]}`, auth)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("PATCH bare star = %d %s, want 400", w.Code, w.Body.String())
	}
	if !slices.Equal(ts.m.Settings().TrustedDomains, want) {
		t.Fatalf("settings changed after refused PATCH: %v", ts.m.Settings().TrustedDomains)
	}

	// Reload from the persisted store on disk and verify they survive restart.
	st2, err := store.Open(ts.m.store.Path())
	if err != nil {
		t.Fatal(err)
	}
	reloaded := NewManager(st2, []agentapi.Provider{ts.prov})
	if err := reloaded.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reloaded.Shutdown(context.Background()) })
	if !slices.Equal(reloaded.Settings().TrustedDomains, want) {
		t.Fatalf("reloaded trusted_domains = %v, want %v", reloaded.Settings().TrustedDomains, want)
	}

	// Clearing omits trusted_domains from JSON again.
	w = ts.do(http.MethodPatch, "/api/settings", `{"trusted_domains":[]}`, auth)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "trusted_domains") {
		t.Fatalf("clear PATCH = %d %s", w.Code, w.Body.String())
	}
	if len(ts.m.Settings().TrustedDomains) != 0 {
		t.Fatalf("cleared settings = %v", ts.m.Settings().TrustedDomains)
	}
}

func TestTrustedDomainsAppliedToHTTPResponses(t *testing.T) {
	t.Parallel()
	grantDir := t.TempDir()
	ts := newTestServer(t, ServerConfig{Assets: frameAssets(), grantTempDir: grantDir, grantRuntimeDir: t.TempDir()})
	auth := withCookie(ts)
	sum, conv, dir := chartTask(t, ts.m, ts.prov, "")

	writeTree(t, dir, map[string]string{
		"site/index.html": "<h1>Hello</h1>",
		"site/doc.pdf":    "%PDF-1.4\n",
		"report.html":     "<h1>Report</h1>",
		"guide.pdf":       "%PDF-1.4\n",
	})
	pub := publishCall(t, conv, "call-1", `{"path":"site","title":"Site"}`)
	match := artifactIDText.FindStringSubmatch(pub.Text)
	if pub.Failed || match == nil {
		t.Fatalf("publish = %+v", pub)
	}
	artifactID := match[1]

	grantFile := filepath.Join(grantDir, "note.html")
	if err := os.WriteFile(grantFile, []byte("<h1>Temp</h1>"), 0o600); err != nil {
		t.Fatal(err)
	}
	grantRes := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/file-grants", fmt.Sprintf(`{"path":%q}`, grantFile), auth)
	if grantRes.Code != http.StatusCreated {
		t.Fatalf("create grant = %d %s", grantRes.Code, grantRes.Body.String())
	}
	var grant struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(grantRes.Body.Bytes(), &grant); err != nil {
		t.Fatal(err)
	}

	domains := []string{"grafana.corp.example.com", "*.cdn.example.net", "intranet:8443"}
	w := ts.do(http.MethodPatch, "/api/settings", `{"trusted_domains":["grafana.corp.example.com","*.cdn.example.net","intranet:8443"]}`, auth)
	if w.Code != http.StatusOK {
		t.Fatalf("PATCH settings = %d %s", w.Code, w.Body.String())
	}

	view := authenticatedFileView(t, ts)

	// Published page HTML includes trusted domains; published PDF stays mediaSecurity.
	artHTML := view(http.MethodGet, "/api/sessions/"+sum.ID+"/artifacts/"+artifactID+"/")
	if artHTML.Code != http.StatusOK {
		t.Fatalf("artifact HTML = %d", artHTML.Code)
	}
	if got, want := artHTML.Header().Get("Content-Security-Policy"), artifactPolicyWithDomains("text/html", domains); got != want {
		t.Errorf("artifact HTML CSP:\n got %q\nwant %q", got, want)
	}
	artPDF := view(http.MethodGet, "/api/sessions/"+sum.ID+"/artifacts/"+artifactID+"/v/1/doc.pdf")
	if artPDF.Code != http.StatusOK || artPDF.Header().Get("Content-Security-Policy") != mediaSecurity {
		t.Errorf("artifact PDF = %d CSP %q", artPDF.Code, artPDF.Header().Get("Content-Security-Policy"))
	}

	// Opened Task HTML includes trusted domains on connect-src and keeps form-action 'none'; PDF stays mediaSecurity.
	fileHTML := view(http.MethodGet, viewURL(sum.ID, "report.html"))
	if fileHTML.Code != http.StatusOK {
		t.Fatalf("file HTML = %d", fileHTML.Code)
	}
	if got, want := fileHTML.Header().Get("Content-Security-Policy"), viewPolicyWithDomains("text/html", domains); got != want {
		t.Errorf("file HTML CSP:\n got %q\nwant %q", got, want)
	}
	filePDF := view(http.MethodGet, viewURL(sum.ID, "guide.pdf"))
	if filePDF.Code != http.StatusOK || filePDF.Header().Get("Content-Security-Policy") != mediaSecurity {
		t.Errorf("file PDF = %d CSP %q", filePDF.Code, filePDF.Header().Get("Content-Security-Policy"))
	}

	// Temp grant HTML uses viewPolicy with trusted domains too.
	tempHTML := ts.do(http.MethodGet, grant.URL, "")
	if tempHTML.Code != http.StatusOK {
		t.Fatalf("temp grant HTML = %d", tempHTML.Code)
	}
	if got, want := tempHTML.Header().Get("Content-Security-Policy"), viewPolicyWithDomains("text/html", domains); got != want {
		t.Errorf("temp grant HTML CSP:\n got %q\nwant %q", got, want)
	}

	// Mermaid frame route includes trusted domains on img-src, style-src, font-src, keeping hash-only script-src.
	frameResp := ts.do(http.MethodGet, "/diagram-frame.html", "")
	if frameResp.Code != http.StatusOK {
		t.Fatalf("diagram frame = %d", frameResp.Code)
	}
	if got, want := frameResp.Header().Get("Content-Security-Policy"), framePolicyWithDomains(ts.srv.frameSecurity, domains); got != want {
		t.Errorf("diagram frame CSP:\n got %q\nwant %q", got, want)
	}

	// UAM's own pages and API stay on contentSecurity unchanged.
	for _, p := range []string{"/", "/api/settings"} {
		r := ts.do(http.MethodGet, p, "", auth)
		if got := r.Header().Get("Content-Security-Policy"); got != contentSecurity {
			t.Errorf("GET %s CSP = %q, want %q", p, got, contentSecurity)
		}
	}

	// Clearing trusted domains restores byte-identical original policies immediately on the next request.
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"trusted_domains":[]}`, auth)
	if got := view(http.MethodGet, "/api/sessions/"+sum.ID+"/artifacts/"+artifactID+"/").Header().Get("Content-Security-Policy"); got != artifactSecurity {
		t.Errorf("cleared artifact CSP = %q, want %q", got, artifactSecurity)
	}
	if got := view(http.MethodGet, viewURL(sum.ID, "report.html")).Header().Get("Content-Security-Policy"); got != viewSecurity {
		t.Errorf("cleared view CSP = %q, want %q", got, viewSecurity)
	}
	if got := ts.do(http.MethodGet, "/diagram-frame.html", "").Header().Get("Content-Security-Policy"); got != ts.srv.frameSecurity {
		t.Errorf("cleared frame CSP = %q, want %q", got, ts.srv.frameSecurity)
	}
}
