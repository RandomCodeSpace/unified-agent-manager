package web

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

const (
	signOutOthersPath  = "/api/logout/others"
	newAccessTokenPath = "/api/access-token"
	testHost           = "127.0.0.1:8260"
)

// restarted is ts after a service restart with token.
func (ts *testServer) restarted(t *testing.T, token string) *testServer {
	t.Helper()
	srv, err := NewServer(ServerConfig{Manager: ts.m, Token: token, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	return &testServer{srv: srv, m: ts.m, prov: ts.prov}
}

// fileLink opens notes.md of Task id under session and returns the link.
func (ts *testServer) fileLink(t *testing.T, id string, session reqOpt) string {
	t.Helper()
	return ts.want(t, http.StatusFound, http.MethodGet, viewURL(id, "notes.md"), "", session).Header().Get("Location")
}

// newToken makes a new access token as session.
func (ts *testServer) newToken(t *testing.T, session reqOpt) string {
	t.Helper()
	w := ts.want(t, http.StatusOK, http.MethodPost, newAccessTokenPath, "{}", session)
	var body struct {
		Token string `json:"token"`
	}
	noErr(t, json.Unmarshal(w.Body.Bytes(), &body))
	noErr(t, ValidateToken(body.Token))
	return body.Token
}

// Signing out all other browsers ends every other cookie and file link at
// once and across a restart. The browser that asked keeps its cookie and the
// file links it opened before and between two of them, and the token still
// signs in.
func TestSignOutOthersKeepsOnlyTheBrowserThatAsked(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	links := map[string]string{"mine before": ts.fileLink(t, sum.ID, mine), "other": ts.fileLink(t, sum.ID, other)}

	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
	links["mine between"] = ts.fileLink(t, sum.ID, mine)
	later := ts.login(t, testHost)
	links["later"] = ts.fileLink(t, sum.ID, later)
	ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", later)
	// The refused browser cannot sign the others out in turn.
	ts.want(t, http.StatusUnauthorized, http.MethodPost, signOutOthersPath, "{}", other)
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)

	for name, ts := range map[string]*testServer{"now": ts, "after a restart": ts.restarted(t, testToken)} {
		ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", mine)
		for _, out := range []reqOpt{other, later} {
			ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", out)
		}
		for link, code := range map[string]int{"mine before": 200, "mine between": 200, "other": 401, "later": 401} {
			if w := ts.do(http.MethodGet, links[link], ""); w.Code != code {
				t.Errorf("%s: file link %q = %d, want %d", name, link, w.Code, code)
			}
		}
	}

	// Only one browser is ever kept: a later one that asks ends this one.
	next := ts.login(t, testHost)
	links["next"] = ts.fileLink(t, sum.ID, next)
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", next)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", mine)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, links["mine between"], "")

	// Log out still ends the browser that was kept, with its links.
	mine, links["mine before"] = next, links["next"]
	ts.want(t, http.StatusOK, http.MethodGet, links["mine before"], "")
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", mine)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", mine)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, links["mine before"], "")
}

// A new access token replaces the old one at once: it is in the token file
// uam web prints, only it signs in, and only the browser that made it stays.
func TestNewAccessTokenReplacesTheOldOneWithoutARestart(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	link, otherLink := ts.fileLink(t, sum.ID, mine), ts.fileLink(t, sum.ID, other)
	token := ts.newToken(t, mine)
	if token == testToken {
		t.Fatal("the new token is the old one")
	}
	stored, err := LoadOrCreateToken(filepath.Join(ts.m.configDir(), tokenFileName))
	noErr(t, err)
	if stored != token {
		t.Fatal("the token file does not hold the new token")
	}
	for name, ts := range map[string]*testServer{"now": ts, "after a restart": ts.restarted(t, token)} {
		ts.want(t, http.StatusUnauthorized, http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`)
		ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", `{"token":"`+token+`"}`)
		ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", mine)
		ts.want(t, http.StatusOK, http.MethodGet, link, "")
		ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", other)
		if w := ts.do(http.MethodGet, otherLink, ""); w.Code != http.StatusUnauthorized {
			t.Errorf("%s: another browser's file link = %d, want 401", name, w.Code)
		}
	}
	// uam web token set while the service is stopped signs out every browser,
	// the kept one too.
	ts.restarted(t, "another-token-of-24-chars-plus").want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", mine)
}

// Every open stream of another browser ends at once: the event stream over
// HTTP and over the socket, and a terminal command. This browser's stream and
// a Thread's running turn go on.
func TestSignOutOthersEndsOnlyTheirOpenStreams(t *testing.T) {
	t.Parallel()
	for _, path := range []string{signOutOthersPath, newAccessTokenPath} {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			sum, conv := createSession(t, ts.m, ts.prov)
			on := true
			_, err := ts.m.UpdateSettings(SettingsPatch{Terminal: &on})
			noErr(t, err)
			_, err = ts.m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t)})
			noErr(t, err)
			waitUntil(t, "a running turn", func() bool { s, _ := ts.m.Summary(sum.ID); return s.State == StateWorking })
			httpSrv := httptest.NewServer(ts.srv)
			t.Cleanup(httpSrv.Close)
			host := httpSrv.Listener.Addr().String()
			mine, other := validCookie(ts.srv, host), validCookie(ts.srv, host)
			call := func(cookie, method, target, body string) *http.Response {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				t.Cleanup(cancel)
				r, err := http.NewRequestWithContext(ctx, method, httpSrv.URL+target, strings.NewReader(body))
				noErr(t, err)
				r.Header.Set("Content-Type", "application/json")
				r.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
				resp, err := http.DefaultClient.Do(r)
				noErr(t, err)
				t.Cleanup(func() { _ = resp.Body.Close() })
				return resp
			}
			theirs := map[string]io.Reader{
				"event stream": call(other, http.MethodGet, "/api/events", "").Body,
				"command":      call(other, http.MethodPost, "/api/projects/"+sum.ProjectID+"/terminal/run", `{"command":"echo started; sleep 60"}`).Body,
			}
			conn, _, err := dialEventSocket(t, httpSrv, "/api/events", false, http.Header{"Cookie": {cookieName + "=" + other}})
			noErr(t, err)
			defer func() { _ = conn.CloseNow() }()
			if _, status := readSocket(t, conn); status != "200" {
				t.Fatalf("socket status = %q", status)
			}
			kept := bufio.NewReader(call(mine, http.MethodGet, "/api/events", "").Body)
			for name, body := range theirs {
				if _, err := io.ReadFull(body, make([]byte, 8)); err != nil {
					t.Fatalf("%s did not start: %v", name, err)
				}
			}

			if resp := call(mine, http.MethodPost, path, "{}"); resp.StatusCode/100 != 2 {
				t.Fatalf("POST %s = %d", path, resp.StatusCode)
			}
			ended := make(chan string, 3)
			for name, body := range theirs {
				go func() { _, _ = io.Copy(io.Discard, body); ended <- name }()
			}
			go func() {
				for {
					if _, _, err := conn.Read(context.Background()); err != nil {
						ended <- "event socket"
						return
					}
				}
			}()
			limit := time.After(5 * time.Second)
			for range 3 {
				select {
				case <-ended:
				case <-limit:
					t.Fatal("another browser's stream is still open")
				}
			}
			// The kept stream carries what happens afterwards.
			_, err = ts.m.Rename(sum.ID, "after the sign-out")
			noErr(t, err)
			for {
				line, err := kept.ReadString('\n')
				if err != nil {
					t.Fatalf("this browser's stream ended: %v", err)
				}
				if strings.Contains(line, "after the sign-out") {
					break
				}
			}
			if s, _ := ts.m.Summary(sum.ID); s.State != StateWorking || conv.Cancels() != 0 {
				t.Fatalf("the running turn is %q after the sign-out", s.State)
			}
		})
	}
}

// A request that is open when its sign-in ends sends nothing more, also one
// that came in with a file link and carries no cookie.
func TestEndedSignInStopsItsOpenRequests(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := viewTask(t, ts)
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	for name, target := range map[string]string{"file link": ts.fileLink(t, sum.ID, other), "own file link": ts.fileLink(t, sum.ID, mine)} {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		r.Host = testHost
		held, done := ts.srv.holdOpen(httptest.NewRecorder(), r)
		ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
		if ended := held.Context().Err() != nil; ended != (name == "file link") {
			t.Errorf("%s ended = %v", name, ended)
		}
		done()
	}
	if n := len(ts.srv.open.by); n != 0 {
		t.Fatalf("%d requests are still held", n)
	}
}

// When the new key or token cannot be saved nothing changes: the others stay
// signed in and the token stays, now and after a restart.
func TestSignOutOthersThatCannotBeSavedChangesNothing(t *testing.T) {
	t.Parallel()
	for path, file := range map[string]string{signOutOthersPath: signingKeyFileName, newAccessTokenPath: tokenFileName} {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			mine, other := ts.login(t, testHost), ts.login(t, testHost)
			// The first one keeps mine, so its record must survive the failure.
			ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
			ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", other)
			other = ts.login(t, testHost)
			target := filepath.Join(ts.m.configDir(), file)
			saved, _ := os.ReadFile(target)
			_ = os.Remove(target)
			noErr(t, os.MkdirAll(filepath.Join(target, "in the way"), 0o700))
			w := ts.want(t, http.StatusInternalServerError, http.MethodPost, path, "{}", other)
			if strings.Contains(w.Body.String(), "token\":\"") {
				t.Fatalf("a failed change answered a token: %s", w.Body)
			}
			noErr(t, os.RemoveAll(target))
			if saved != nil {
				noErr(t, os.WriteFile(target, saved, 0o600))
			}
			for _, ts := range []*testServer{ts, ts.restarted(t, testToken)} {
				for _, session := range []reqOpt{mine, other} {
					ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", session)
				}
				ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", `{"token":"`+testToken+`"}`)
			}
		})
	}
	// A kept record that cannot be read signs that browser out, no more.
	ts := newTestServer(t, ServerConfig{})
	mine := ts.login(t, testHost)
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
	noErr(t, os.WriteFile(filepath.Join(ts.m.configDir(), keptSignInFileName), []byte("not JSON"), 0o600))
	ts.restarted(t, testToken).want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", mine)
}

// The signed-out browsers get no more notifications: only the subscription
// this browser names stays.
func TestSignOutOthersEndsTheirNotifications(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	mine := ts.login(t, testHost)
	_, err := ts.m.push.publicKey()
	noErr(t, err)
	browser := newPushReceiver(t)
	for _, name := range []string{"mine", "phone"} {
		noErr(t, ts.m.push.subscribe(t.Context(), pushSubscription{Subscription: browser.subscription("https://push.example/" + name)}))
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, `{"push_endpoint":"https://push.example/mine"}`, mine)
	ts.m.push.mu.Lock()
	subs := ts.m.push.file.Subscriptions
	ts.m.push.mu.Unlock()
	if len(subs) != 1 || subs[0].Endpoint != "https://push.example/mine" {
		t.Fatalf("subscriptions after the sign-out = %d, want only this browser's", len(subs))
	}
	ts.want(t, http.StatusBadRequest, http.MethodPost, signOutOthersPath, `[]`, mine)
	ts.want(t, http.StatusBadRequest, http.MethodPost, newAccessTokenPath, `[]`, mine)
}

func TestSignOutReportsUnsavedNotificationSettings(t *testing.T) {
	t.Parallel()
	for _, path := range []string{signOutOthersPath, newAccessTokenPath} {
		t.Run(path, func(t *testing.T) {
			ts := newTestServer(t, ServerConfig{})
			mine, other := ts.login(t, testHost), ts.login(t, testHost)
			p := &ts.m.push
			_, err := p.publicKey()
			noErr(t, err)
			noErr(t, p.subscribe(t.Context(), pushSubscription{Subscription: newPushReceiver(t).subscription("https://push.example/phone")}))
			repair := atomicfile.FailWrites(p.path, os.ErrPermission)
			t.Cleanup(repair)

			w := ts.do(http.MethodPost, path, "{}", mine)
			var body struct{ Code, Error, Token, Warning string }
			noErr(t, json.Unmarshal(w.Body.Bytes(), &body))
			if path == signOutOthersPath {
				if w.Code != http.StatusInternalServerError || body.Code != "notifications_not_saved" || !strings.Contains(body.Error, "notifications") || body.Token != "" {
					t.Fatal("expected the notification settings error only")
				}
			} else {
				if w.Code != http.StatusOK || !strings.Contains(body.Warning, "notifications") || body.Token == testToken {
					t.Fatal("expected a new access token and a notification settings warning")
				}
				noErr(t, ValidateToken(body.Token))
				ts.want(t, http.StatusNoContent, http.MethodPost, "/api/login", `{"token":"`+body.Token+`"}`)
			}
			ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", other)
			ts.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", mine)
			if err := p.keepOnly(""); err == nil {
				t.Fatal("a second save still has to wait")
			}
			repair()
			ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
			saved := &pushStore{path: p.path, records: p.records}
			noErr(t, saved.loadLocked())
			if len(saved.file.Subscriptions) != 0 {
				t.Fatal("the next sign-out did not save the change")
			}
		})
	}
}

// deadlineWriter counts the deadlines set on its connection, each of which
// waits for free first.
type deadlineWriter struct {
	*httptest.ResponseRecorder
	free chan struct{}
	set  atomic.Int32
}

func (w *deadlineWriter) SetReadDeadline(time.Time) error  { return w.SetWriteDeadline(time.Time{}) }
func (w *deadlineWriter) SetWriteDeadline(time.Time) error { w.set.Add(1); <-w.free; return nil }

// openAs is an open request for target under session; done ends it.
func (ts *testServer) openAs(target string, session reqOpt) (w *deadlineWriter, held *http.Request, done func()) {
	r := httptest.NewRequest(http.MethodGet, target, nil)
	r.Host = testHost
	session(r)
	w = &deadlineWriter{ResponseRecorder: httptest.NewRecorder(), free: make(chan struct{})}
	held, done = ts.srv.holdOpen(w, r)
	return w, held, done
}

// A connection that is slow to end holds up no other request and no other
// ending.
func TestAConnectionThatIsSlowToEndHoldsUpNoOther(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	var writers []*deadlineWriter
	var held []*http.Request
	for range 3 {
		w, r, _ := ts.openAs("/api/events", other)
		writers, held = append(writers, w), append(held, r)
	}
	signedOut := make(chan int, 1)
	go func() { signedOut <- ts.do(http.MethodPost, signOutOthersPath, "{}", mine).Code }()
	waitUntil(t, "every request of the other browser to end", func() bool {
		return !slices.ContainsFunc(held, func(r *http.Request) bool { return r.Context().Err() == nil })
	})
	answered := make(chan int, 1)
	go func() { answered <- ts.do(http.MethodGet, "/api/sessions", "", mine).Code }()
	select {
	case code := <-answered:
		if code != http.StatusOK {
			t.Errorf("another request = %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Error("a slow connection stops every API request")
	}
	for _, w := range writers {
		close(w.free)
	}
	if code := <-signedOut; code != http.StatusNoContent {
		t.Fatalf("sign-out = %d", code)
	}
}

// Only the connection of a request that is still open is ended: a socket's is
// not the server's any more, and a finished request's can serve another one.
func TestOnlyAnOpenRequestsConnectionIsEnded(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	finished, _, done := ts.openAs("/api/events", other)
	var late *openRequest // as a sign-out that is under way holds it
	for late = range ts.srv.open.by {
	}
	socket, held, _ := ts.openAs(eventSocketPath+"?path=/api/events", other)
	stream, _, _ := ts.openAs("/api/events", other)
	for _, w := range []*deadlineWriter{socket, stream, finished} {
		close(w.free)
	}
	done()
	late.close()
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
	if held.Context().Err() == nil || socket.set.Load() != 0 {
		t.Errorf("the socket ended = %v with %d deadlines, want ended with none", held.Context().Err() != nil, socket.set.Load())
	}
	if stream.set.Load() != 2 || finished.set.Load() != 0 {
		t.Errorf("deadlines: open request %d, want 2; finished request %d, want 0", stream.set.Load(), finished.set.Load())
	}
}

// A subscription that another browser asked for before the sign-out, and
// sends the rest of after it, is not added.
func TestASubscriptionUnderWayIsNotAddedAfterTheSignOut(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	mine, other := ts.login(t, testHost), ts.login(t, testHost)
	_, err := ts.m.push.publicKey()
	noErr(t, err)
	sub, err := json.Marshal(newPushReceiver(t).subscription("https://push.example/phone"))
	noErr(t, err)
	body, send := io.Pipe()
	r := httptest.NewRequest(http.MethodPost, "/api/push/subscribe", body)
	r.Host = testHost
	r.Header.Set("Content-Type", "application/json")
	other(r)
	answered := make(chan struct{})
	w := httptest.NewRecorder()
	go func() { ts.srv.ServeHTTP(w, r); close(answered) }()
	_, err = send.Write(sub[:1]) // read by the handler, past the sign-in check
	noErr(t, err)
	ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
	_, _ = send.Write(sub[1:])
	_ = send.Close()
	<-answered
	ts.m.push.mu.Lock()
	n := len(ts.m.push.file.Subscriptions)
	ts.m.push.mu.Unlock()
	if n != 0 || w.Code != http.StatusUnauthorized {
		t.Fatalf("subscriptions = %d, answer %d, want none and 401", n, w.Code)
	}
}

// uam that ends between the two writes of a change, or cannot put the first
// one back, starts with every browser as it was: the one that was kept too.
func TestAChangeThatEndsHalfwayKeepsEveryBrowser(t *testing.T) {
	t.Parallel()
	for _, path := range []string{signOutOthersPath, newAccessTokenPath} {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			mine := ts.login(t, testHost)
			ts.want(t, http.StatusNoContent, http.MethodPost, signOutOthersPath, "{}", mine)
			other := ts.login(t, testHost)
			kept := filepath.Join(ts.m.configDir(), keptSignInFileName)
			var halfway []byte
			ts.srv.saveKey = func(string, string) error {
				var err error
				halfway, err = os.ReadFile(kept)
				return errors.Join(err, errors.New("no space left on device"))
			}
			ts.want(t, http.StatusInternalServerError, http.MethodPost, path, "{}", other)
			noErr(t, os.WriteFile(kept, halfway, 0o600))
			again := ts.restarted(t, testToken)
			for name, session := range map[string]reqOpt{"kept": mine, "asked": other} {
				if w := again.do(http.MethodGet, "/api/sessions", "", session); w.Code != http.StatusOK {
					t.Errorf("the browser that %s = %d after a restart, want 200", name, w.Code)
				}
			}
			// The change made for real then keeps the browser that asks for it.
			token := testToken
			if path == newAccessTokenPath {
				token = again.newToken(t, other)
			} else {
				again.want(t, http.StatusNoContent, http.MethodPost, path, "{}", other)
			}
			again = again.restarted(t, token)
			again.want(t, http.StatusOK, http.MethodGet, "/api/sessions", "", other)
			again.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions", "", mine)
		})
	}
}
