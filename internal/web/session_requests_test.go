package web

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// openStream opens an event stream over a real connection with the session
// cookie value and returns its response.
func openStream(t *testing.T, httpSrv *httptest.Server, target, cookie string) *http.Response {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, httpSrv.URL+target, nil)
	noErr(t, err)
	req.Header.Set("Cookie", cookieName+"="+cookie)
	resp, err := httpSrv.Client().Do(req)
	noErr(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

// streamEnded reports whether body ends within wait.
func streamEnded(body io.Reader, wait time.Duration) bool {
	ended := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, body)
		close(ended)
	}()
	select {
	case <-ended:
		return true
	case <-time.After(wait):
		return false
	}
}

// Log out ends the event streams, the event sockets and the terminal
// commands of its own sign-in. Another sign-in's go on, and so does the
// agent's turn.
func TestLogoutEndsItsOwnOpenRequests(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	sum, _ := createSession(t, ts.m, ts.prov)
	ts.want(t, http.StatusAccepted, http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", `{"text":"work","request_id":"`+mustUUID(t)+`"}`, withCookie(ts))

	mine, other := validCookie(ts.srv, u.Host), validCookie(ts.srv, u.Host)
	streams := map[string]*http.Response{}
	for name, cookie := range map[string]string{"mine": mine, "other": other} {
		streams[name] = openStream(t, httpSrv, "/api/events", cookie)
		if streams[name].StatusCode != http.StatusOK {
			t.Fatalf("%s stream = %s", name, streams[name].Status)
		}
	}
	socket, _, err := websocket.Dial(context.Background(), "ws://"+u.Host+"/api/events/socket?path=%2Fapi%2Fevents", &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookieName + "=" + mine}},
	})
	noErr(t, err)
	defer func() { _ = socket.CloseNow() }()
	if _, status := readSocket(t, socket); status != "200" {
		t.Fatalf("socket status = %s", status)
	}
	runs := map[string]*liveCommand{}
	for name, cookie := range map[string]string{"mine": mine, "other": other} {
		runs[name] = startLiveCommandAs(t, httpSrv, cookie, project, map[string]string{"command": jobCommand})
	}
	shell, job := runs["mine"].pids(t)
	otherShell, _ := runs["other"].pids(t)

	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", withHost(u.Host), func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: cookieName, Value: mine})
	})
	if done := runs["mine"].done(t); !done.Canceled || done.Error != "signed out" {
		t.Fatalf("command after Log out = %+v", done)
	}
	waitGone(t, shell)
	waitGone(t, job)
	if !streamEnded(streams["mine"].Body, 10*time.Second) {
		t.Fatal("the event stream goes on after Log out")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for err == nil {
		_, _, err = socket.Read(ctx)
	}
	if websocket.CloseStatus(err) != websocket.StatusNormalClosure {
		t.Fatalf("event socket after Log out: %v, want a normal close", err)
	}

	if streamEnded(streams["other"].Body, 200*time.Millisecond) {
		t.Fatal("Log out ended another sign-in's stream")
	}
	if err := ts.m.cancelCommandRun(project, runs["other"].start.RunID); err != nil {
		t.Fatalf("Log out ended another sign-in's command: %v", err)
	}
	waitGone(t, otherShell)
	if got, err := ts.m.Summary(sum.ID); err != nil || got.State != StateWorking {
		t.Fatalf("the agent's turn after Log out = %v, %v", got.State, err)
	}
}

// An event stream and a terminal command end when their sign-in expires.
func TestExpiryEndsOpenRequests(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	cookie := sessionCookie(ts.srv.signKey, u.Host, time.Now().Add(3*time.Second).Unix())
	stream := openStream(t, httpSrv, "/api/events", cookie)
	run := startLiveCommandAs(t, httpSrv, cookie, project, map[string]string{"command": jobCommand})
	shell, _ := run.pids(t)
	if done := run.done(t); !done.Canceled || done.Error != "the sign-in expired" {
		t.Fatalf("command of an expired sign-in = %+v", done)
	}
	waitGone(t, shell)
	if !streamEnded(stream.Body, 10*time.Second) {
		t.Fatal("the event stream goes on after its sign-in expired")
	}
}

// A sign-in holds at most maxSessionStreams event streams open; the one over
// it says what to do, a closed one makes room, and another sign-in has its
// own.
func TestOpenStreamsPerSignInAreCapped(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	mine := validCookie(ts.srv, u.Host)
	open := make([]*http.Response, maxSessionStreams)
	for i := range open {
		if open[i] = openStream(t, httpSrv, "/api/events", mine); open[i].StatusCode != http.StatusOK {
			t.Fatalf("stream %d = %s", i+1, open[i].Status)
		}
	}
	over := openStream(t, httpSrv, "/api/events", mine)
	body, err := io.ReadAll(io.LimitReader(over.Body, 4096))
	noErr(t, err)
	if over.StatusCode != http.StatusTooManyRequests || !strings.Contains(string(body), "too many open UAM pages") {
		t.Fatalf("stream over the cap = %s %s", over.Status, body)
	}
	if resp := openStream(t, httpSrv, "/api/events", validCookie(ts.srv, u.Host)); resp.StatusCode != http.StatusOK {
		t.Fatalf("another sign-in's stream = %s", resp.Status)
	}
	_ = open[0].Body.Close()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		resp := openStream(t, httpSrv, "/api/events", mine)
		if resp.StatusCode == http.StatusOK {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("a closed stream made no room: %s", resp.Status)
		}
	}
}

// heldBody is an upload whose sender has sent nothing yet.
type heldBody struct {
	reading chan<- struct{}
	release <-chan struct{}
}

func (b heldBody) Read([]byte) (int, error) {
	b.reading <- struct{}{}
	<-b.release
	return 0, io.EOF
}

// The uploads read at once are capped, as are backup uploads, one at a time.
func TestUploadsAtOnceAreCapped(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	on := true
	_, err := ts.m.UpdateSettings(SettingsPatch{Backups: &on})
	noErr(t, err)
	sum, _ := createSession(t, ts.m, ts.prov)
	for _, tc := range []struct {
		target, message string
		most, status    int
	}{
		{"/api/sessions/" + sum.ID + "/attachments?name=a.txt", "too many uploads at once", maxUploads, http.StatusTooManyRequests},
		{backupUploadPath, "another backup upload is running", 1, http.StatusConflict},
	} {
		post := func(body io.Reader) *httptest.ResponseRecorder {
			r := httptest.NewRequest(http.MethodPost, tc.target, body)
			r.Host = "127.0.0.1:8260"
			r.Header.Set("Content-Type", "application/octet-stream")
			withCookie(ts)(r)
			w := httptest.NewRecorder()
			ts.srv.ServeHTTP(w, r)
			return w
		}
		reading, release := make(chan struct{}, tc.most), make(chan struct{})
		ended := make(chan struct{}, tc.most)
		for range tc.most {
			go func() {
				post(heldBody{reading, release})
				ended <- struct{}{}
			}()
			select {
			case <-reading:
			case <-time.After(10 * time.Second):
				t.Fatalf("%s: an upload under the cap was not read", tc.target)
			}
		}
		if w := post(strings.NewReader("x")); w.Code != tc.status || !strings.Contains(w.Body.String(), tc.message) {
			t.Errorf("%s over the cap = %d %s", tc.target, w.Code, w.Body)
		}
		close(release)
		for range tc.most {
			<-ended
		}
		if w := post(strings.NewReader("x")); w.Code == tc.status {
			t.Errorf("%s after the others ended = %d %s", tc.target, w.Code, w.Body)
		}
	}
}

// A terminal command does not get the service's own settings and keys.
func TestCommandRunHasNoServiceVariables(t *testing.T) {
	t.Setenv("UAM_BYOM_TEST_KEY", "value")
	t.Setenv("COMMAND_RUN_TEST", "kept")
	ts, project, _ := newCommandServer(t)
	res := runCommand(t, ts, project, map[string]string{"command": `env | grep -c '^UAM_'; echo "$COMMAND_RUN_TEST"`})
	if res.stdout != "0\nkept\n" {
		t.Fatalf("UAM_ variables and the owner's own = %q", res.stdout)
	}
}
