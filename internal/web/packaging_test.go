package web

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The packaging smoke invokes both modes in fresh source and release trees.
func TestEmbeddedFrontendPackaging(t *testing.T) {
	t.Parallel()
	expect := os.Getenv("UAM_EXPECT_WEB_ASSETS")
	if expect == "" {
		if _, err := fs.Stat(embedded, "dist/index.html"); err == nil {
			expect = "built"
		} else {
			expect = "absent"
		}
	}
	m, _, _ := newTestManager(t)
	s, err := NewServer(ServerConfig{Manager: m, Token: testToken})
	if expect == "absent" {
		if err == nil || !strings.Contains(err.Error(), "web assets are not built; run make build or make install") {
			t.Fatalf("unbuilt source should explain how to build the UI, got %v", err)
		}
		return
	}
	if expect != "built" {
		t.Fatalf("unknown UAM_EXPECT_WEB_ASSETS: %q", expect)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	get := func(path string, accept ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil)
		r.Header["Accept-Encoding"] = accept
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	index := get("/")
	if index.Code != http.StatusOK || !strings.Contains(index.Body.String(), `<div id="root">`) {
		t.Fatalf("embedded index: %d %s", index.Code, index.Body)
	}
	assets := regexp.MustCompile(`(?:src|href)="(/assets/[^" ]+)"`).FindAllStringSubmatch(index.Body.String(), -1)
	if len(assets) < 2 {
		t.Fatal("embedded index must reference compiled JS and CSS")
	}
	beforeStyles, _, hasStyles := strings.Cut(index.Body.String(), `rel="stylesheet"`)
	if !hasStyles || !regexp.MustCompile(`<script src="/assets/theme-[^"]+\.js"></script>`).MatchString(beforeStyles) {
		t.Fatal("the classic theme script must load before the first stylesheet")
	}
	startup := []string{"/", "/" + frameDocument, "/" + serviceWorker}
	for _, asset := range assets {
		if w := get(asset[1]); w.Code != http.StatusOK || w.Body.Len() == 0 {
			t.Fatalf("embedded asset %s: %d, %d bytes", asset[1], w.Code, w.Body.Len())
		}
		startup = append(startup, asset[1])
	}
	// The page, its scripts and styles and the diagram frame go as the build
	// compressed them (web/scripts/precompress.ts), and a file so small that
	// a copy is no shorter as it is.
	for _, path := range startup {
		name := cmp.Or(strings.TrimPrefix(path, "/"), indexDocument)
		for coding, suffix := range map[string]string{"br": ".br", "gzip": ".gz"} {
			want, err := fs.ReadFile(embedded, "dist/"+name+suffix)
			if errors.Is(err, fs.ErrNotExist) && get(path).Body.Len() < 256 {
				continue
			}
			if err != nil {
				t.Fatalf("embedded %s has no %s copy: %v", name, coding, err)
			}
			w := get(path, coding)
			if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != coding || !bytes.Equal(w.Body.Bytes(), want) {
				t.Fatalf("%s for %s: %d %q, %d bytes", path, coding, w.Code, w.Header().Get("Content-Encoding"), w.Body.Len())
			}
			if coding == "gzip" && !bytes.Equal(gunzipResponse(t, w.Body), get(path).Body.Bytes()) {
				t.Fatalf("the gzip copy of %s differs from it", name)
			}
		}
	}
	// The diagram frame: one classic inline script, since the frame's own
	// requests carry no cookie a sign-in proxy would accept, and a policy that
	// allows exactly that script by its hash.
	frame := get("/diagram-frame.html")
	body := frame.Body.String()
	scripts := regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script>`).FindAllStringSubmatch(body, -1)
	if frame.Code != http.StatusOK || len(scripts) != 1 || strings.TrimSpace(scripts[0][1]) != "" || len(scripts[0][2]) == 0 {
		t.Fatalf("embedded frame must hold exactly one inline classic script: %d, %d scripts", frame.Code, len(scripts))
	}
	sum := sha256.Sum256([]byte(scripts[0][2]))
	if policy := frame.Header().Get("Content-Security-Policy"); !strings.Contains(policy, "script-src 'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"';") {
		t.Fatalf("embedded frame policy does not pin its script: %q", policy)
	}
}

// Corepack takes the pinned pnpm from the package.json of the folder that pnpm
// runs in, so make runs it in web/; with pnpm --dir web it takes the newest
// pnpm, which refuses the pin.
func TestMakefileRunsPnpmInWeb(t *testing.T) {
	makefile, err := os.ReadFile("../../Makefile")
	if err != nil {
		t.Fatal(err)
	}
	runs := 0
	for line := range strings.Lines(string(makefile)) {
		if !strings.HasPrefix(line, "\t") || !strings.Contains(line, "pnpm ") {
			continue
		}
		runs++
		if !strings.HasPrefix(line, "\tcd web && ") {
			t.Errorf("pnpm outside web/: %s", line)
		}
	}
	if runs == 0 {
		t.Fatal("no pnpm recipe found")
	}
}
