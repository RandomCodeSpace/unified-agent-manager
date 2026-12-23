package web

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

func signInRequest(remote string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, "/api/login", nil)
	r.RemoteAddr = remote
	return r
}

func TestSignInLimiterPerClient(t *testing.T) {
	t.Parallel()
	at := time.Unix(1_700_000_000, 0)
	l := newSignInLimiter()
	l.now = func() time.Time { return at }
	a, b := signInRequest("192.0.2.1:1000"), signInRequest("192.0.2.1:2000")
	for i := range signInPerClient {
		if wait := l.admit(a); wait != 0 {
			t.Fatalf("attempt %d limited: %v", i+1, wait)
		}
	}
	at = at.Add(time.Minute)
	if wait := l.admit(b); wait != signInWindow-time.Minute {
		t.Fatalf("same host on another port wait = %v", wait)
	}
	if wait := l.admit(signInRequest("198.51.100.7:1000")); wait != 0 {
		t.Fatalf("another client limited: %v", wait)
	}
	l.succeeded(a)
	if wait := l.admit(a); wait != 0 {
		t.Fatalf("success did not clear the client: %v", wait)
	}
	for range signInPerClient - 1 {
		l.admit(a)
	}
	if l.admit(a) == 0 {
		t.Fatal("cleared client got more than the limit")
	}
	at = at.Add(signInWindow)
	if wait := l.admit(a); wait != 0 {
		t.Fatalf("new window still limited: %v", wait)
	}
}

func TestSignInLimiterGlobalAndBounded(t *testing.T) {
	t.Parallel()
	at := time.Unix(1_700_000_000, 0)
	l := newSignInLimiter()
	l.now = func() time.Time { return at }
	for i := range signInGlobal - 1 {
		if wait := l.admit(signInRequest(fmt.Sprintf("10.0.%d.%d:1", i/256, i%256))); wait != 0 {
			t.Fatalf("client %d limited: %v", i, wait)
		}
	}
	at = at.Add(5 * time.Minute)
	if l.admit(signInRequest("10.1.0.0:1")) != 0 {
		t.Fatal("last attempt under the ceiling limited")
	}
	if wait := l.admit(signInRequest("10.2.0.0:1")); wait != 5*time.Minute {
		t.Fatalf("over the global ceiling wait = %v", wait)
	}
	if len(l.clients) != signInGlobal {
		t.Fatalf("a refused client was stored: %d", len(l.clients))
	}
	at = at.Add(6 * time.Minute)
	if l.admit(signInRequest("10.2.0.0:1")) != 0 {
		t.Fatal("new global window still limited")
	}
	// The sweep drops the expired entries and keeps the one still counting.
	if len(l.clients) != 2 || l.clients["10.1.0.0"] == nil {
		t.Fatalf("expired clients kept: %d", len(l.clients))
	}
}

func TestSignInClientAndRetryAfter(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, remote string
		forwarded    []string
		want         string
	}{
		{"ipv6 peer", "[2001:db8::1]:443", nil, "2001:db8::/64"},
		{"ipv6 peers share their /64", "[2001:db8::ffff:1:2:3]:443", nil, "2001:db8::/64"},
		{"other ipv6 /64", "[2001:db8:0:1::1]:443", nil, "2001:db8:0:1::/64"},
		{"ipv4-mapped peer", "[::ffff:192.0.2.1]:443", nil, "192.0.2.1"},
		{"portless peer", "pipe", []string{"203.0.113.9"}, "pipe"},
		{"spoofed header from a remote peer", "192.0.2.1:1000", []string{"203.0.113.9"}, "192.0.2.1"},
		{"loopback proxy", "127.0.0.1:5000", []string{"203.0.113.9"}, "203.0.113.9"},
		{"loopback proxy keeps the hop it appended", "[::1]:5000", []string{"10.9.9.9, 198.51.100.4", "203.0.113.9, 2001:db8::7 "}, "2001:db8::/64"},
		{"loopback without header", "127.0.0.1:5000", nil, "127.0.0.1"},
		{"loopback with unparseable header", "127.0.0.1:5000", []string{"203.0.113.9, unknown"}, "127.0.0.1"},
	} {
		r := signInRequest(tc.remote)
		for _, v := range tc.forwarded {
			r.Header.Add("X-Forwarded-For", v)
		}
		if got := signInClient(r); got != tc.want {
			t.Errorf("%s: client = %q, want %q", tc.name, got, tc.want)
		}
	}
	w := httptest.NewRecorder()
	setRetryAfter(w, 1500*time.Millisecond)
	if got := w.Header().Get("Retry-After"); got != "2" {
		t.Fatalf("Retry-After = %q", got)
	}
}

func TestLoginIsLimited(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	good := `{"token":"` + testToken + `"}`
	for range signInPerClient - 1 {
		if w := ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`); w.Code != http.StatusUnauthorized {
			t.Fatalf("wrong token = %d", w.Code)
		}
	}
	if w := ts.do(http.MethodPost, "/api/login", good); w.Code != http.StatusNoContent {
		t.Fatalf("owner locked out after mistakes: %d", w.Code)
	}
	for range signInPerClient {
		ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`)
	}
	w := ts.do(http.MethodPost, "/api/login", good)
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" || len(w.Result().Cookies()) != 0 {
		t.Fatalf("limited login = %d Retry-After=%q", w.Code, w.Header().Get("Retry-After"))
	}
}

func TestLoginBehindLoopbackProxyKeysForwardedClient(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	via := func(client string) reqOpt {
		return func(r *http.Request) {
			r.RemoteAddr = "127.0.0.1:40000"
			r.Header.Set("X-Forwarded-For", client)
		}
	}
	for range signInPerClient {
		ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`, via("203.0.113.9"))
	}
	if w := ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`, via("203.0.113.9")); w.Code != http.StatusTooManyRequests {
		t.Fatalf("forwarded client over the limit = %d", w.Code)
	}
	if w := ts.do(http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`, via("198.51.100.4")); w.Code != http.StatusNoContent {
		t.Fatalf("another forwarded client shared the bucket: %d", w.Code)
	}
}

// A browser that signed in before keeps signing in while other clients are
// over their limit, behind a proxy that shares one address among them and at
// the limit for all clients together. Log out leaves it known. Its own wrong
// tries count, for it alone.
func TestKnownBrowserSignsInWhileOthersAreLimited(t *testing.T) {
	t.Parallel()
	const good, bad = `{"token":"` + testToken + `"}`, `{"token":"wrong"}`
	for name, others := range map[string]func(i int) reqOpt{
		"one shared address": func(int) reqOpt { return withHeader("X-Forwarded-For", "203.0.113.9") },
		"many addresses": func(i int) reqOpt {
			return func(r *http.Request) {
				r.RemoteAddr = "127.0.0.1:40000"
				r.Header.Set("X-Forwarded-For", fmt.Sprintf("10.0.%d.%d", i/256, i%256))
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			w := ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", good)
			var known *http.Cookie
			for _, c := range w.Result().Cookies() {
				if c.Name != cookieName {
					known = c
				}
			}
			if known == nil || !known.HttpOnly || known.SameSite != http.SameSiteStrictMode || known.Path != "/api/login" || known.MaxAge < cookieMaxAge {
				t.Fatalf("known browser cookie = %+v", known)
			}
			session := func(r *http.Request) { r.AddCookie(w.Result().Cookies()[0]) }
			ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", session)

			tries := 0
			for ; tries <= signInGlobal; tries++ {
				if w := ts.do(http.MethodPost, "/api/login", bad, others(tries)); w.Code == http.StatusTooManyRequests {
					break
				}
			}
			ts.want(t, http.StatusTooManyRequests, http.MethodPost, "/api/login", good, others(tries+1))
			browser := func(r *http.Request) { r.AddCookie(known) }
			ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", good, others(tries+1), browser)

			// A value UAM did not sign for this Host is no known browser.
			for _, value := range []string{"", "x", known.Value + "0", strings.Replace(known.Value, ".", "0.", 1)} {
				ts.want(t, http.StatusTooManyRequests, http.MethodPost, "/api/login", good, others(tries+1), func(r *http.Request) {
					r.AddCookie(&http.Cookie{Name: known.Name, Value: value})
				})
			}
			// Nor is one UAM signed for another Host.
			ts.want(t, http.StatusTooManyRequests, http.MethodPost, "/api/login", good, others(tries+1), browser, withHost("127.0.0.1:9000"))
			for range signInPerClient {
				ts.want(t, http.StatusUnauthorized, http.MethodPost, "/api/login", bad, others(tries+1), browser)
			}
			ts.want(t, http.StatusTooManyRequests, http.MethodPost, "/api/login", good, others(tries+1), browser)
		})
	}
}

// A new signing key ends every known mark: that of a signed-out browser and
// that of the browser that asked, which gets a new one at its next sign-in. A
// sign-in can come in while the key changes.
func TestNewSigningKeyEndsTheKnownMarks(t *testing.T) {
	t.Parallel()
	for _, path := range []string{signOutOthersPath, newAccessTokenPath} {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			signIn := func(token string) (session, known reqOpt) {
				cookies := ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", `{"token":"`+token+`"}`).Result().Cookies()
				return func(r *http.Request) { r.AddCookie(cookies[0]) }, func(r *http.Request) { r.AddCookie(cookies[1]) }
			}
			isKnown := func(mark reqOpt) bool {
				r := signInRequest("192.0.2.1:1000")
				r.Host = testHost
				mark(r)
				return ts.srv.knownBrowser(r) != ""
			}
			mine, myMark := signIn(testToken)
			_, otherMark := signIn(testToken)
			if !isKnown(myMark) || !isKnown(otherMark) {
				t.Fatal("a browser that signed in is not known")
			}
			trying, changed, tried := make(chan struct{}), make(chan struct{}), make(chan struct{})
			go func() {
				defer close(tried)
				for i := 0; ; i++ {
					ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`, myMark, func(r *http.Request) { r.RemoteAddr = "192.0.2.9:1000" })
					if i == 0 {
						close(trying)
					}
					select {
					case <-changed:
						return
					default:
					}
				}
			}()
			<-trying
			token := testToken
			if path == newAccessTokenPath {
				token = ts.newToken(t, mine)
			} else {
				ts.want(t, http.StatusNoContent, http.MethodPost, path, "{}", mine)
			}
			close(changed)
			<-tried
			if isKnown(myMark) || isKnown(otherMark) {
				t.Error("a mark of the old key is still known")
			}
			if _, mark := signIn(token); !isKnown(mark) {
				t.Error("a browser that signed in with the new key is not known")
			}
		})
	}
}

// Correct tokens leave the room for all clients together as it was.
func TestSignInSuccessesDoNotUseTheSharedLimit(t *testing.T) {
	t.Parallel()
	l := newSignInLimiter()
	for i := range signInGlobal + 1 {
		r := signInRequest("192.0.2.1:1000")
		if wait := l.admit(r); wait != 0 {
			t.Fatalf("sign-in %d limited: %v", i+1, wait)
		}
		l.succeeded(r)
	}
}

// The sign-in warnings name the client the limit counts, beside the peer.
func TestLoginLogsTheClientTheLimitCounts(t *testing.T) {
	logs := &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewJSONHandler(logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	ts := newTestServer(t, ServerConfig{})
	via := func(r *http.Request) {
		r.RemoteAddr = "127.0.0.1:40000"
		r.Header.Set("X-Forwarded-For", "203.0.113.9")
	}
	for range signInPerClient + 1 {
		ts.do(http.MethodPost, "/api/login", `{"token":"wrong"}`, via)
	}
	seen := map[string]int{}
	for line := range strings.Lines(logs.String()) {
		var rec map[string]any
		if json.Unmarshal([]byte(line), &rec) != nil {
			continue
		}
		msg, _ := rec["msg"].(string)
		if msg != "web login rejected" && msg != "web login limited" {
			continue
		}
		seen[msg]++
		if rec["client"] != "203.0.113.9" || rec["remote"] != "127.0.0.1:40000" {
			t.Fatalf("%s: client = %v, remote = %v", msg, rec["client"], rec["remote"])
		}
	}
	if seen["web login rejected"] != signInPerClient || seen["web login limited"] != 1 {
		t.Fatalf("sign-in warnings = %v", seen)
	}
}

// A script signs in for each command it runs. A correct token is no guess,
// so many of them leave room for the sign-ins of others.
func TestSignInLimiterDoesNotCountCorrectTokens(t *testing.T) {
	t.Parallel()
	l := newSignInLimiter()
	l.succeeded(signInRequest("127.0.0.1:1"))
	for i := range signInGlobal + 1 {
		r := signInRequest("127.0.0.1:1")
		if wait := l.admit(r); wait != 0 {
			t.Fatalf("sign-in %d limited: %v", i+1, wait)
		}
		l.succeeded(r)
	}
	for i := range signInGlobal {
		if wait := l.admit(signInRequest(fmt.Sprintf("10.0.%d.%d:1", i/256, i%256))); wait != 0 {
			t.Fatalf("guess %d limited: %v", i+1, wait)
		}
	}
	if l.admit(signInRequest("10.2.0.0:1")) == 0 {
		t.Fatal("guesses are not limited any more")
	}
}
