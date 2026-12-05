package web

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

type connectedFileFixture struct {
	proxy  *connectedProxyFixture
	remote *testServer
	task   SessionSummary
	temp   string
}

func newConnectedFileFixture(t *testing.T) connectedFileFixture {
	t.Helper()
	tempRoot := t.TempDir()
	runtime := filepath.Join(tempRoot, "runtime")
	if err := os.Mkdir(runtime, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TMPDIR", tempRoot)
	t.Setenv("UAM_SESSION_DIR", runtime)
	remote := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"index.html": {Data: []byte("test")}}})
	task, _ := createSession(t, remote.m, remote.prov)
	if err := os.Mkdir(filepath.Join(task.Workdir, "out"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"out/index.html": `<link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="../image.svg">`,
		"out/style.css":  "body { color: red; }", "out/app.js": "document.body.dataset.ready = 'yes';",
		"image.svg": `<svg xmlns="http://www.w3.org/2000/svg"></svg>`, "bytes.txt": "0123456789abcdefghijklmnopqrstuvwxyz",
	} {
		if err := os.WriteFile(filepath.Join(task.Workdir, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	temp := filepath.Join(tempRoot, "temporary.html")
	if err := os.WriteFile(temp, []byte("<p>temporary report</p>"), 0o600); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/sessions/{id}/files/view/{path...}", remote.srv.handleRemoteViewFile)
	mux.HandleFunc("POST /api/sessions/{id}/file-grants", remote.srv.handleCreateGrant)
	mux.HandleFunc("DELETE /api/sessions/{id}/file-grants/{grant_id}", remote.srv.handleDeleteGrant)
	mux.HandleFunc(grantKeyRoute, remote.srv.handleRemoteGrantFile)
	mux.HandleFunc(artifactViewRoute, remote.srv.handleRemoteArtifactFile)
	mux.HandleFunc("GET /api/sessions/{id}/artifacts", remote.srv.handleArtifacts)
	mux.HandleFunc("POST /api/sessions/{id}/attachments", remote.srv.handleUpload)
	mux.HandleFunc("GET /api/sessions/{id}/attachments/{attachment_id}", remote.srv.handleAttachment)
	proxy := newConnectedProxyFixture(t, func(w http.ResponseWriter, r *http.Request) {
		local := r.Clone(r.Context())
		local.URL.Path = strings.TrimPrefix(r.URL.Path, "/api/federation/workload")
		local.URL.RawPath = strings.TrimPrefix(r.URL.RawPath, "/api/federation/workload")
		mux.ServeHTTP(w, local)
	})
	return connectedFileFixture{proxy: proxy, remote: remote, task: task, temp: temp}
}

func (f connectedFileFixture) readGrant(t *testing.T, method, target string, cookies []*http.Cookie, headers http.Header) *http.Response {
	t.Helper()
	r, err := http.NewRequest(method, f.proxy.server.URL+target, nil)
	if err != nil {
		t.Fatal(err)
	}
	r.Header = headers.Clone()
	if r.Header == nil {
		r.Header = make(http.Header)
	}
	for _, cookie := range cookies {
		r.AddCookie(cookie)
	}
	response, err := f.proxy.client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = response.Body.Close() })
	return response
}

func TestConnectedFilesPreviewUsesHomeGrantAndCompanionCookie(t *testing.T) {
	f := newConnectedFileFixture(t)
	initial := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/files/view/out/index.html", "", nil)
	if initial.StatusCode != http.StatusFound {
		t.Fatalf("preview bootstrap=%d %s", initial.StatusCode, connectedBody(t, initial))
	}
	location, cookies := initial.Header.Get("Location"), initial.Cookies()
	if !strings.HasPrefix(location, "/api/connected/"+f.proxy.target.ID+"/files/"+f.task.ID+"/") || len(cookies) != 1 ||
		!cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteNoneMode {
		t.Fatalf("grant bootstrap location=%q cookies=%+v", location, cookies)
	}
	if response := f.readGrant(t, "GET", location, nil, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("HTTPS preview without companion=%d", response.StatusCode)
	}
	response := f.readGrant(t, "GET", location, cookies, nil)
	body := connectedBody(t, response)
	if response.StatusCode != http.StatusOK || !strings.Contains(body, `href="style.css"`) || response.Header.Get("Content-Security-Policy") != viewSecurity {
		t.Fatalf("sandboxed preview status=%d policy=%q body=%q", response.StatusCode, response.Header.Get("Content-Security-Policy"), body)
	}
	base, _ := url.Parse(location)
	for _, relative := range []string{"style.css", "app.js", "../image.svg"} {
		u, _ := url.Parse(relative)
		target := base.ResolveReference(u).String()
		nested := f.readGrant(t, "GET", target, cookies, nil)
		if nested.StatusCode != http.StatusOK || nested.Header.Get("Content-Security-Policy") != viewSecurity {
			t.Errorf("nested %s status=%d policy=%q", relative, nested.StatusCode, nested.Header.Get("Content-Security-Policy"))
		}
	}
	// The same signed URL cannot select a different task, instance or host.
	wrongTask := strings.Replace(location, f.task.ID, "another-task", 1)
	if response := f.readGrant(t, "GET", wrongTask, cookies, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("grant crossed task boundary: %d", response.StatusCode)
	}
	next := f.proxy.target
	next.Label = "changed connection generation"
	if _, err := f.proxy.home.srv.connections.put(next, f.proxy.target.Generation); err != nil {
		t.Fatal(err)
	}
	if response := f.readGrant(t, "GET", location, cookies, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("old generation grant remained valid: %d", response.StatusCode)
	}
}

// Log out on the home instance ends the connected file views opened under that
// sign-in, and only those.
func TestConnectedFilesPreviewEndsWithItsSignIn(t *testing.T) {
	f := newConnectedFileFixture(t)
	home, err := url.Parse(f.proxy.server.URL)
	if err != nil {
		t.Fatal(err)
	}
	open := func(session string) (string, []*http.Cookie) {
		t.Helper()
		target := "/api/connected/" + f.proxy.target.ID + "/api/sessions/" + f.task.ID + "/files/view/out/index.html?uam_generation=" + strconv.FormatUint(f.proxy.target.Generation, 10)
		response := f.readGrant(t, "GET", target, []*http.Cookie{{Name: cookieName, Value: session}}, nil)
		if response.StatusCode != http.StatusFound {
			t.Fatalf("preview bootstrap=%d", response.StatusCode)
		}
		return response.Header.Get("Location"), response.Cookies()
	}
	first, second := validCookie(f.proxy.home.srv, home.Host), validCookie(f.proxy.home.srv, home.Host)
	firstLocation, firstCookies := open(first)
	secondLocation, secondCookies := open(second)
	for _, v := range []struct {
		location string
		cookies  []*http.Cookie
	}{{firstLocation, firstCookies}, {secondLocation, secondCookies}} {
		if response := f.readGrant(t, "GET", v.location, v.cookies, nil); response.StatusCode != http.StatusOK {
			t.Fatalf("preview before logout=%d", response.StatusCode)
		}
	}
	logout := f.proxy.home.do(http.MethodPost, "/api/logout", "", withHost(home.Host), func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: cookieName, Value: first})
	})
	if logout.Code != http.StatusNoContent {
		t.Fatalf("logout=%d", logout.Code)
	}
	if response := f.readGrant(t, "GET", firstLocation, firstCookies, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("signed-out preview=%d, want 403", response.StatusCode)
	}
	if response := f.readGrant(t, "GET", secondLocation, secondCookies, nil); response.StatusCode != http.StatusOK {
		t.Fatalf("other sign-in's preview=%d, want 200", response.StatusCode)
	}
}

func TestConnectedFilesRangesHeadDownloadAndConfinement(t *testing.T) {
	f := newConnectedFileFixture(t)
	initial := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/files/view/bytes.txt?download=1", "", nil)
	location, cookies := initial.Header.Get("Location"), initial.Cookies()
	if !strings.HasSuffix(location, "?download=1") {
		t.Fatalf("download request lost: %q", location)
	}
	response := f.readGrant(t, "GET", location, cookies, http.Header{"Range": {"bytes=2-5"}})
	if response.StatusCode != http.StatusPartialContent || connectedBody(t, response) != "2345" ||
		response.Header.Get("Content-Range") != "bytes 2-5/36" || !strings.HasPrefix(response.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("range contract status=%d headers=%v", response.StatusCode, response.Header)
	}
	head := f.readGrant(t, "HEAD", location, cookies, nil)
	if head.StatusCode != http.StatusOK || head.ContentLength != 36 || connectedBody(t, head) != "" {
		t.Fatalf("HEAD status=%d length=%d", head.StatusCode, head.ContentLength)
	}
	conditional := f.readGrant(t, "GET", location, cookies, http.Header{"If-None-Match": {head.Header.Get("ETag")}})
	if conditional.StatusCode != http.StatusNotModified {
		t.Fatalf("conditional read=%d etag=%q", conditional.StatusCode, head.Header.Get("ETag"))
	}
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("must stay outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(f.task.Workdir, "outside.txt")); err != nil {
		t.Fatal(err)
	}
	for _, filePath := range []string{"outside.txt", "%2e%2e/secret.txt"} {
		bootstrap := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/files/view/"+filePath, "", nil)
		if bootstrap.StatusCode == http.StatusFound {
			bootstrap = f.readGrant(t, "GET", bootstrap.Header.Get("Location"), bootstrap.Cookies(), nil)
		}
		if bootstrap.StatusCode == http.StatusOK || strings.Contains(connectedBody(t, bootstrap), "must stay outside") {
			t.Errorf("confined file escaped through %q", filePath)
		}
	}
}

func TestConnectedFilesTemporaryGrantRevocationAndURLRewrite(t *testing.T) {
	f := newConnectedFileFixture(t)
	body, _ := json.Marshal(map[string]string{"path": f.temp})
	response := f.proxy.request(t, "POST", "/api/sessions/"+f.task.ID+"/file-grants", string(body), nil)
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("grant creation=%d %s", response.StatusCode, connectedBody(t, response))
	}
	var grant fileGrant
	if err := json.Unmarshal([]byte(connectedBody(t, response)), &grant); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(grant.URL, "/api/connected/"+f.proxy.target.ID+"/grants/"+f.task.ID+"/") || strings.Contains(grant.URL, f.proxy.upstream.URL) {
		t.Fatalf("remote URL escaped into browser: %q", grant.URL)
	}
	cookies := response.Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteNoneMode || cookies[0].MaxAge <= 0 || cookies[0].Path != grant.URL[:strings.LastIndex(grant.URL, "/")+1] {
		t.Fatalf("temporary grant companion policy changed: %+v", cookies)
	}
	if result := f.readGrant(t, "GET", grant.URL, nil, nil); result.StatusCode != http.StatusForbidden {
		t.Fatalf("temporary file without companion=%d", result.StatusCode)
	}
	result := f.readGrant(t, "GET", grant.URL, response.Cookies(), nil)
	if result.StatusCode != http.StatusOK || connectedBody(t, result) != "<p>temporary report</p>" || result.Header.Get("Content-Security-Policy") != viewSecurity {
		t.Fatalf("temporary file status=%d policy=%q", result.StatusCode, result.Header.Get("Content-Security-Policy"))
	}
	revoke := f.proxy.request(t, "DELETE", "/api/sessions/"+f.task.ID+"/file-grants/"+grant.ID, "", nil)
	if revoke.StatusCode != http.StatusNoContent {
		t.Fatalf("temporary revoke=%d", revoke.StatusCode)
	}
	if after := f.readGrant(t, "GET", grant.URL, response.Cookies(), nil); after.StatusCode == http.StatusOK {
		t.Fatal("target-revoked temporary grant still reads")
	}
}

func TestConnectedFilesUploadAndImageDownload(t *testing.T) {
	f := newConnectedFileFixture(t)
	// A GIF signature is sufficient for the existing attachment sniff contract.
	data := "GIF89a" + strings.Repeat("\x00", 20)
	upload := f.proxy.request(t, "POST", "/api/sessions/"+f.task.ID+"/attachments?name=image.gif", data, http.Header{"Content-Type": {"application/octet-stream"}})
	if upload.StatusCode != http.StatusCreated {
		t.Fatalf("upload=%d %s", upload.StatusCode, connectedBody(t, upload))
	}
	var attachment struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(connectedBody(t, upload)), &attachment); err != nil || attachment.ID == "" {
		t.Fatalf("invalid attachment: %v %+v", err, attachment)
	}
	image := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/attachments/"+attachment.ID, "", nil)
	if image.StatusCode != 200 || image.Header.Get("Content-Type") != "image/gif" || connectedBody(t, image) != data {
		t.Fatalf("image contract=%d %v", image.StatusCode, image.Header)
	}
}

func TestConnectedFileKeysRedactedInURLs(t *testing.T) {
	t.Parallel()
	secret := "123456.very-secret-capability"
	for _, value := range []string{
		"/api/connected/connection/files/task/" + secret + "/index.html",
		"https://home.example/api/connected/connection/grants/task/grant/" + secret,
		"/api/connected/connection/artifact-files/task/0123456789abcdef/2/" + secret + "/style.css",
		"/api/connected/connection/artifact-files/task/0123456789abcdef/" + secret,
		"https://home.example/%61pi/%63onnected/connection/files/task/" + secret + "/index.html",
		"http://[invalid/api/connected/connection/files/task/" + secret,
		"https://home.example/%61pi/%63onnected/connection/files/task/" + secret + "/%",
		"https://home.example/%61pi%2F%63onnected%2Fconnection%2Ffiles%2Ftask%2F" + secret + "%",
	} {
		redacted, recognized := redactConnectedKeyURL(value)
		if !recognized || strings.Contains(redacted, secret) || !strings.Contains(redacted, "redacted") {
			t.Errorf("capability leak: recognized=%v value=%q", recognized, redacted)
		}
	}
	if _, recognized := redactConnectedKeyURL("/api/connected/connection/api/sessions?uam_generation=" + strconv.Itoa(1)); recognized {
		t.Fatal("ordinary connected URL mistaken for a file capability")
	}
	for _, value := range []string{"ordinary%header", "v\r\n{\"msg\":\"web request\"}\n", "connected but not a URL%"} {
		if redacted, recognized := redactConnectedKeyURL(value); recognized {
			t.Errorf("ordinary malformed header changed: %q => %q", value, redacted)
		}
	}
}

func TestConnectedFileKeysNeverEnterRequestOrHeaderLogs(t *testing.T) {
	ts := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"index.html": {Data: []byte("test")}}})
	var output bytes.Buffer
	previous := uamlog.L()
	uamlog.SetLogger(slog.New(slog.NewJSONHandler(&output, nil)))
	defer uamlog.SetLogger(previous)
	ts.srv.headerLog = true
	secret := "123456.connected-capability-secret"
	for _, target := range []string{
		"/api/connected/connection/files/task/" + secret + "/index.html",
		"/api/connected/connection/grants/task/grant/" + secret,
	} {
		for _, suffix := range []string{"", "%"} {
			ts.do("GET", target, "", withHeader("Referer", "https://home.example"+target+suffix), withHeader("X-Preview", "https://home.example"+target+suffix))
			encoded := strings.ReplaceAll(target, "/connected/", "/%63onnected/")
			ts.do("GET", target, "", withHeader("X-Preview", "https://home.example"+encoded+suffix))
		}
	}
	if raw := output.String(); strings.Contains(raw, secret) || !strings.Contains(raw, "web request") {
		t.Fatal("connected file authorization leaked into request or URL-valued header logs")
	}
}

func TestConnectedFilesRedirectStaysOnHome(t *testing.T) {
	t.Parallel()
	server := &Server{token: testToken}
	target := targetFixture()
	for _, path := range []string{"https:/evil.example/report.html", "@evil.example/report.html", "report.html?next=https:evil.example#fragment", "<script>.html"} {
		request := httptest.NewRequest(http.MethodGet, "https://home.example/", nil)
		local := request.Clone(request.Context())
		local.URL.Path = "/api/sessions/task/files/view/" + path
		response := httptest.NewRecorder()
		server.redirectConnectedView(response, request, local, target)
		location, err := url.Parse(response.Header().Get("Location"))
		if response.Code != http.StatusFound || err != nil || location.IsAbs() || location.Host != "" || !strings.HasPrefix(location.Path, "/api/connected/"+target.ID+"/files/task/") || location.RawQuery != "" || location.Fragment != "" {
			t.Fatalf("path %q escaped home redirect: status=%d location=%q", path, response.Code, response.Header().Get("Location"))
		}
	}
	for _, path := range []string{"//evil.example/report", "report.html?next=https://evil.example/#fragment", "../report", "\\evil.example", "report\r\nLocation: https://evil.example"} {
		request := httptest.NewRequest(http.MethodGet, "https://home.example/", nil)
		local := request.Clone(request.Context())
		local.URL.Path = "/api/sessions/task/files/view/" + path
		response := httptest.NewRecorder()
		server.redirectConnectedView(response, request, local, target)
		if response.Code != http.StatusBadRequest || response.Header().Get("Location") != "" {
			t.Fatalf("unsafe redirect path accepted: %q", path)
		}
	}
}

func TestConnectedGrantExpiryToleratesClockSkew(t *testing.T) {
	t.Parallel()
	s := &Server{token: strings.Repeat("t", 32)}
	target := targetFixture()
	r := httptest.NewRequest("POST", "/api/connected/"+target.ID+"/api/sessions/task-1/file-grants", nil)
	local := httptest.NewRequest("POST", "/api/sessions/task-1/file-grants", nil)
	for name, expires := range map[string]time.Time{
		"ahead":  time.Now().Add(grantTTL + time.Minute),
		"behind": time.Now().Add(-time.Minute),
		"normal": time.Now().Add(grantTTL - time.Minute),
	} {
		data, _ := json.Marshal(fileGrant{ID: "grant-1", Name: "a.html", MIME: "text/html", ExpiresAt: expires})
		response := &http.Response{Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(data)))}
		if err := s.rewriteConnectedGrant(response, r, local, target); err != nil {
			t.Fatalf("%s: grant refused: %v", name, err)
		}
		var grant fileGrant
		body, _ := io.ReadAll(response.Body)
		if err := json.Unmarshal(body, &grant); err != nil {
			t.Fatal(err)
		}
		if !grant.ExpiresAt.After(time.Now()) || grant.ExpiresAt.After(time.Now().Add(grantTTL)) {
			t.Fatalf("%s: expiry %v outside this clock's grant lifetime", name, grant.ExpiresAt)
		}
		if name == "normal" && !grant.ExpiresAt.Equal(expires.Truncate(time.Second)) && grant.ExpiresAt.Sub(expires).Abs() > time.Second {
			t.Fatalf("normal expiry changed: %v != %v", grant.ExpiresAt, expires)
		}
	}
}

// A connected Thread's published page opens under a key the home issued,
// scoped to that one version, and loads its relative assets through it.
func TestConnectedArtifactUsesHomeKeyScopedToItsVersion(t *testing.T) {
	f := newConnectedFileFixture(t)
	if err := os.MkdirAll(filepath.Join(f.task.Workdir, "out", "about"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.task.Workdir, "out", "about", "index.html"), []byte("about"), 0o600); err != nil {
		t.Fatal(err)
	}
	res := publishCall(t, f.remote.prov.Last(), "publish-1", `{"path":"out","title":"Out"}`)
	match := artifactIDText.FindStringSubmatch(res.Text)
	if res.Failed || match == nil {
		t.Fatalf("publish = %+v", res)
	}
	// No key is signed for a version the other instance has not published.
	if early := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/artifacts/"+match[1]+"/v/2/", "", nil); early.StatusCode != http.StatusNotFound || len(early.Cookies()) != 0 || early.Header.Get("Location") != "" {
		t.Fatalf("unpublished version = %d %q", early.StatusCode, early.Header.Get("Location"))
	}
	initial := f.proxy.request(t, "GET", "/api/sessions/"+f.task.ID+"/artifacts/"+match[1]+"/v/1/", "", nil)
	location, cookies := initial.Header.Get("Location"), initial.Cookies()
	prefix := "/api/connected/" + f.proxy.target.ID + "/artifact-files/" + f.task.ID + "/" + match[1] + "/1/"
	if initial.StatusCode != http.StatusFound || !strings.HasPrefix(location, prefix) || !strings.HasSuffix(location, "/") || len(cookies) != 1 || cookies[0].Path != prefix {
		t.Fatalf("artifact bootstrap=%d location=%q cookies=%+v", initial.StatusCode, location, cookies)
	}
	if response := f.readGrant(t, "GET", location, nil, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("artifact without companion=%d", response.StatusCode)
	}
	page := f.readGrant(t, "GET", location, cookies, nil)
	if body := connectedBody(t, page); page.StatusCode != http.StatusOK || !strings.Contains(body, `href="style.css"`) || page.Header.Get("Content-Security-Policy") != artifactSecurity {
		t.Fatalf("artifact page=%d policy=%q body=%q", page.StatusCode, page.Header.Get("Content-Security-Policy"), body)
	}
	if style := f.readGrant(t, "GET", location+"style.css", cookies, nil); style.StatusCode != http.StatusOK || connectedBody(t, style) != "body { color: red; }" {
		t.Fatalf("artifact style=%d", style.StatusCode)
	}
	// A folder named without its slash moves under the same key, as locally.
	if folder := f.readGrant(t, "GET", location+"about", cookies, nil); folder.StatusCode != http.StatusFound || folder.Header.Get("Location") != location+"about/" {
		t.Fatalf("folder = %d %q", folder.StatusCode, folder.Header.Get("Location"))
	}
	if about := f.readGrant(t, "GET", location+"about/", cookies, nil); about.StatusCode != http.StatusOK || connectedBody(t, about) != "about" {
		t.Fatalf("folder page = %d", about.StatusCode)
	}
	other := strings.Replace(location, "/1/", "/2/", 1)
	if response := f.readGrant(t, "GET", other, cookies, nil); response.StatusCode != http.StatusForbidden {
		t.Fatalf("another version under this key=%d", response.StatusCode)
	}
}

// The connected key check answers 404 only when the other instance says the
// version is absent; a failed, stalled or malformed answer is a gateway
// error, and a stalled body cannot hold the request past the deadline.
func TestConnectedArtifactCheckSeparatesAbsenceFromFailure(t *testing.T) {
	orig := fleetCheckTimeout
	fleetCheckTimeout = 100 * time.Millisecond
	t.Cleanup(func() { fleetCheckTimeout = orig })
	for name, tc := range map[string]struct {
		upstream func(http.ResponseWriter, *http.Request)
		want     int
	}{
		"absent": {func(w http.ResponseWriter, _ *http.Request) { writeError(w, http.StatusNotFound, "session not found") }, http.StatusNotFound},
		"5xx":    {func(w http.ResponseWriter, _ *http.Request) { writeError(w, http.StatusServiceUnavailable, "down") }, http.StatusBadGateway},
		"stalled": {func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"artifacts":[`))
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}, http.StatusBadGateway},
	} {
		t.Run(name, func(t *testing.T) {
			f := newConnectedProxyFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasSuffix(r.URL.Path, "/artifacts") {
					http.NotFound(w, r)
					return
				}
				tc.upstream(w, r)
			})
			f.client.Timeout = fleetCheckTimeout + 5*time.Second
			start := time.Now()
			got := f.request(t, "GET", "/api/sessions/"+mustUUID(t)+"/artifacts/0123456789abcdef/v/1/", "", nil)
			if got.StatusCode != tc.want || got.Header.Get("Location") != "" || len(got.Cookies()) != 0 {
				t.Fatalf("status = %d, location %q", got.StatusCode, got.Header.Get("Location"))
			}
			if elapsed := time.Since(start); elapsed > fleetCheckTimeout+5*time.Second {
				t.Fatalf("took %v", elapsed)
			}
		})
	}
}
