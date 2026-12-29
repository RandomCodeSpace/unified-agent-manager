package web

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Log out ends the session on the server: the same cookie is refused
// afterwards, while another sign-in's cookie keeps working.
func TestLogoutRevokesOnlyItsOwnSession(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	first, second := ts.login(t, "127.0.0.1:8260"), ts.login(t, "127.0.0.1:8260")
	for _, cookie := range []reqOpt{first, second} {
		ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", cookie)
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", first)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", first)
	if w := ts.do(http.MethodGet, "/api/auth", "", first); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"authenticated":false`) {
		t.Fatalf("auth after logout = %d %s", w.Code, w.Body)
	}
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", second)
	// A restart reads the set back from disk.
	srv, err := NewServer(ServerConfig{Manager: ts.m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts2 := &testServer{srv: srv, m: ts.m, prov: ts.prov}
	if w := ts2.do(http.MethodGet, "/api/sessions", "", first); w.Code != http.StatusUnauthorized {
		t.Fatalf("signed-out cookie after restart = %d, want 401", w.Code)
	}
	if w := ts2.do(http.MethodGet, "/api/sessions", "", second); w.Code != http.StatusOK {
		t.Fatalf("other session after restart = %d, want 200", w.Code)
	}
}

// A cookie from before the nonce still signs in, and Log out ends it too.
func TestLogoutRevokesACookieWithoutNonce(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	e := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	old := func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: cookieName, Value: e + "." + cookieMAC(ts.srv.signKey, "127.0.0.1:8260", e, "")})
	}
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", old)
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", old)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", old)
}

func TestRevokedSessionsRejectNull(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), signedOutFileName)
	noErr(t, os.WriteFile(path, []byte("null"), 0600))
	if _, err := openRevokedSessions(path); err == nil || !strings.Contains(err.Error(), path) {
		t.Fatalf("opening null revocations = %v, want error naming the file", err)
	}
}

// Signed-out sessions are kept on disk only until their cookie expires.
func TestRevokedSessionsPruneExpiredEntries(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), signedOutFileName)
	r, err := openRevokedSessions(path)
	noErr(t, err)
	now := time.Now().Unix()
	noErr(t, r.revoke("a", now+100, now))
	// "a" has expired by the time "b" is recorded, so the save drops it.
	noErr(t, r.revoke("b", now+3600, now+200))
	if r.revoked("a") || !r.revoked("b") {
		t.Fatalf("after pruning: a=%v b=%v", r.revoked("a"), r.revoked("b"))
	}
	again, err := openRevokedSessions(path)
	noErr(t, err)
	if again.revoked("a") || !again.revoked("b") {
		t.Fatalf("reloaded: a=%v b=%v", again.revoked("a"), again.revoked("b"))
	}
	if _, err := openRevokedSessions(filepath.Join(t.TempDir(), signedOutFileName)); err != nil {
		t.Fatalf("missing file = %v, want an empty set", err)
	}
}

// Log out also ends the file views opened under that sign-in, over HTTPS (key
// and companion cookie) and plain HTTP (key alone), across a restart; another
// sign-in's file views keep working.
func TestLogoutRevokesItsFileViews(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	https := reqOpt(behindHTTPSProxy)
	type view struct {
		location string
		opts     []reqOpt
	}
	open := func(session reqOpt, secure bool) view {
		t.Helper()
		opts := []reqOpt{session}
		if secure {
			opts = append(opts, https)
		}
		w := ts.do(http.MethodGet, viewURL(sum.ID, "out/report.html"), "", opts...)
		if w.Code != http.StatusFound {
			t.Fatalf("view = %d", w.Code)
		}
		v := view{location: w.Header().Get("Location")}
		if secure {
			v.opts = append(v.opts, https)
			for _, c := range w.Result().Cookies() {
				if c.Name == fileCookieName {
					v.opts = append(v.opts, func(r *http.Request) { r.AddCookie(&http.Cookie{Name: fileCookieName, Value: c.Value}) })
				}
			}
		}
		return v
	}
	first, second := ts.login(t, "127.0.0.1:8260"), ts.login(t, "127.0.0.1:8260")
	views := map[string]view{
		"first https": open(first, true), "first http": open(first, false),
		"second https": open(second, true), "second http": open(second, false),
	}
	check := func(ts *testServer, when string, want map[string]int) {
		t.Helper()
		for name, v := range views {
			if w := ts.do(http.MethodGet, v.location, "", v.opts...); w.Code != want[name] {
				t.Errorf("%s: %s = %d, want %d", when, name, w.Code, want[name])
			}
		}
	}
	check(ts, "before logout", map[string]int{"first https": 200, "first http": 200, "second https": 200, "second http": 200})
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", first)
	after := map[string]int{"first https": 401, "first http": 401, "second https": 200, "second http": 200}
	check(ts, "after logout", after)
	srv, err := NewServer(ServerConfig{Manager: ts.m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	check(&testServer{srv: srv, m: ts.m, prov: ts.prov}, "after restart", after)
}

// A file view can outlive its sign-in's cookie by up to fileKeyTTL, so Log out
// keeps it revoked that long too.
func TestLogoutKeepsFileViewsRevokedPastTheCookieExpiry(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	short := sessionCookie(ts.srv.signKey, "127.0.0.1:8260", time.Now().Add(time.Minute).Unix())
	session := func(r *http.Request) { r.AddCookie(&http.Cookie{Name: cookieName, Value: short}) }
	w := ts.do(http.MethodGet, viewURL(sum.ID, "notes.md"), "", session)
	if w.Code != http.StatusFound {
		t.Fatalf("view = %d", w.Code)
	}
	location := w.Header().Get("Location")
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", session)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, location, "")
	mac, _, _ := ts.srv.verifySession("127.0.0.1:8260", short)
	ts.srv.revoked.mu.Lock()
	until := ts.srv.revoked.until[fileSession(mac)]
	ts.srv.revoked.mu.Unlock()
	if least := time.Now().Add(fileKeyTTL - time.Minute).Unix(); until < least {
		t.Fatalf("file views revoked until %d, want at least %d", until, least)
	}
}

// A signed-out set that cannot be saved still ends the session and its file
// views in this process.
func TestLogoutRevokesFileViewsWhenTheSetCannotBeSaved(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	session := ts.login(t, "127.0.0.1:8260")
	w := ts.do(http.MethodGet, viewURL(sum.ID, "notes.md"), "", session)
	if w.Code != http.StatusFound {
		t.Fatalf("view = %d", w.Code)
	}
	location := w.Header().Get("Location")
	ts.srv.revoked.path = filepath.Join(t.TempDir(), "missing", signedOutFileName)
	out := ts.want(t, http.StatusInternalServerError, http.MethodPost, "/api/logout", "", session)
	if cookies := out.Result().Cookies(); len(cookies) != 1 || cookies[0].Name != cookieName || cookies[0].MaxAge >= 0 {
		t.Fatal("the sign-in cookie was not cleared")
	}
	if !strings.Contains(out.Body.String(), "could not save") {
		t.Fatal("expected a message about saving the sign-out")
	}
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", session)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, location, "")
}
