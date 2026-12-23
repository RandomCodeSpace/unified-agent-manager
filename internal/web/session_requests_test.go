package web

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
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

// postAs posts an empty JSON object to target over a real connection with the
// session cookie value.
func postAs(t *testing.T, httpSrv *httptest.Server, target, cookie string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, httpSrv.URL+target, strings.NewReader("{}"))
	noErr(t, err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Cookie", cookieName+"="+cookie)
	resp, err := httpSrv.Client().Do(req)
	noErr(t, err)
	_ = resp.Body.Close()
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

	// The request that asks for it gets its answer.
	if resp := postAs(t, httpSrv, "/api/logout", mine); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("Log out = %s", resp.Status)
	}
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
	if ctx.Err() != nil {
		t.Fatal("the event socket goes on after Log out")
	}

	if streamEnded(streams["other"].Body, 200*time.Millisecond) {
		t.Fatal("Log out ended another sign-in's stream")
	}
	cancelCommand(t, ts, project, runs["other"].start.RunID, "Log out ended another sign-in's command")
	waitGone(t, otherShell)
	if got, err := ts.m.Summary(sum.ID); err != nil || got.State != StateWorking {
		t.Fatalf("the agent's turn after Log out = %v, %v", got.State, err)
	}
}

// Signing out all other browsers, and a new access token, end the event
// stream, the terminal command and the upload of another browser. The stream
// and the command of the browser that asks go on, and it gets its answer.
func TestSignOutOthersKeepsOwnOpenRequests(t *testing.T) {
	t.Parallel()
	for _, path := range []string{signOutOthersPath, newAccessTokenPath} {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			ts, project, _ := newCommandServer(t)
			sum, _ := createSession(t, ts.m, ts.prov)
			httpSrv := httptest.NewServer(ts.srv)
			t.Cleanup(httpSrv.Close)
			host := httpSrv.Listener.Addr().String()
			mine, other := validCookie(ts.srv, host), validCookie(ts.srv, host)
			myStream, theirStream := openStream(t, httpSrv, "/api/events", mine), openStream(t, httpSrv, "/api/events", other)
			command := map[string]string{"command": jobCommand}
			myRun, theirRun := startLiveCommandAs(t, httpSrv, mine, project, command), startLiveCommandAs(t, httpSrv, other, project, command)
			myShell, _ := myRun.pids(t)
			theirShell, theirJob := theirRun.pids(t)
			uploaded := endlessUpload(t, httpSrv, "/api/sessions/"+sum.ID+"/attachments?name=a.txt", other)

			if resp := postAs(t, httpSrv, path, mine); resp.StatusCode/100 != 2 {
				t.Fatalf("POST %s = %s", path, resp.Status)
			}
			waitGone(t, theirShell)
			waitGone(t, theirJob)
			if !streamEnded(theirRun, 5*time.Second) || !streamEnded(theirStream.Body, 5*time.Second) {
				t.Error("another browser's request goes on")
			}
			select {
			case code := <-uploaded:
				if code/100 == 2 {
					t.Errorf("another browser's upload = %d", code)
				}
			case <-time.After(5 * time.Second):
				t.Error("another browser's upload goes on")
			}
			if streamEnded(myStream.Body, 200*time.Millisecond) {
				t.Error("this browser's stream ended")
			}
			cancelCommand(t, ts, project, myRun.start.RunID, "this browser's command ended")
			if done := myRun.done(t); !done.Canceled || done.Error != "" {
				t.Errorf("this browser's command = %+v", done)
			}
			waitGone(t, myShell)
		})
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

// A sign-in holds at most maxSessionStreams event streams open: one more ends
// the oldest, which a page gone silent may have left behind. Another
// sign-in's streams and the terminal commands do not count.
func TestOpenStreamsPerSignInAreCapped(t *testing.T) {
	t.Parallel()
	ts, project, _ := newCommandServer(t)
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	mine := validCookie(ts.srv, u.Host)
	stream := func(cookie string) *http.Response {
		t.Helper()
		resp := openStream(t, httpSrv, "/api/events", cookie)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("stream = %s", resp.Status)
		}
		return resp
	}
	other := stream(validCookie(ts.srv, u.Host))
	run := startLiveCommandAs(t, httpSrv, mine, project, map[string]string{"command": jobCommand})
	shell, _ := run.pids(t)
	open := make([]*http.Response, maxSessionStreams+2)
	for i := range open {
		open[i] = stream(mine)
	}
	for i := range 2 {
		if !streamEnded(open[i].Body, 10*time.Second) {
			t.Fatalf("stream %d goes on over the cap", i+1)
		}
	}
	for name, resp := range map[string]*http.Response{"the third": open[2], "the newest": open[len(open)-1], "another sign-in's": other} {
		if streamEnded(resp.Body, 100*time.Millisecond) {
			t.Errorf("%s stream ended", name)
		}
	}
	cancelCommand(t, ts, project, run.start.RunID, "the streams ended a command")
	waitGone(t, shell)
}

// A request that comes in while its sign-in logs out is refused: its handler
// sends nothing of the workspace.
func TestRequestDuringLogoutIsRefused(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	r := httptest.NewRequest(http.MethodGet, "/api/events", nil).WithContext(ctx)
	r.Host = testHost
	withCookie(ts)(r)
	mac, exp, ok := ts.srv.sessionMAC(r)
	if !ok {
		t.Fatal("the fixture is not signed in")
	}
	// The request has shown its cookie and waits here to be recorded.
	ts.srv.open.mu.Lock()
	w, answered := httptest.NewRecorder(), make(chan struct{})
	go func() {
		ts.srv.ServeHTTP(w, r)
		close(answered)
	}()
	time.Sleep(100 * time.Millisecond)
	noErr(t, ts.srv.revoked.revoke(mac, exp, time.Now().Unix()))
	ts.srv.open.mu.Unlock()
	<-answered
	if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "event:") {
		t.Fatalf("answer %d %s", w.Code, w.Body)
	}
}

// A sign-out ends the connections of its requests, but a request whose
// handler still prepares its answer gets 401.
func TestEndedSignInIsToldSo(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r, done := ts.srv.holdOpen(w, r)
		defer done()
		ts.srv.open.end(errSignedOut, func(*openRequest) bool { return true })
		if !signInEnded(w, r) {
			t.Error("the request goes on")
		}
	}))
	t.Cleanup(httpSrv.Close)
	if resp := openStream(t, httpSrv, "/api/events", validCookie(ts.srv, httpSrv.Listener.Addr().String())); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("answer = %s", resp.Status)
	}
}

// A handler whose sign-in ends while it prepares its answer sends nothing of
// the workspace, starts no command and reads no more of an upload.
func TestEndedSignInGetsNoFirstAnswer(t *testing.T) {
	t.Parallel()
	ts, project, dir := newCommandServer(t)
	sum, _ := createSession(t, ts.m, ts.prov)
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(errSignedOut)
	for target, handler := range map[string]http.HandlerFunc{
		"/api/events": ts.srv.handleEvents,
		"/api/events/detail?session=" + sum.ID + `&item=["","x"]`: ts.srv.handleDetailEvents,
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, target, nil).WithContext(ctx)
		handler(w, r)
		if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "event:") {
			t.Errorf("%s = %d %q", target, w.Code, w.Body)
		}
	}
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader("text")).WithContext(ctx)
	r.SetPathValue("id", sum.ID)
	w := httptest.NewRecorder()
	if ts.srv.limitUploads(make(chan struct{}, 1), errTooManyUploads, ts.srv.handleUpload)(w, r); w.Code != http.StatusUnauthorized {
		t.Errorf("upload = %d %s", w.Code, w.Body)
	}
	r = httptest.NewRequest(http.MethodPost, "/api/projects/"+project+"/terminal/run", strings.NewReader(`{"command":"touch started"}`)).WithContext(ctx)
	w = httptest.NewRecorder()
	ts.srv.mux.ServeHTTP(w, r)
	if res := readCommandResult(t, bufio.NewReader(w.Body)); !res.done.Canceled || res.done.Error != errSignedOut.Error() {
		t.Errorf("command of an ended sign-in = %+v", res.done)
	}
	if _, err := os.Stat(filepath.Join(dir, "started")); err == nil {
		t.Error("the command ran")
	}
}

// Log out ends a write to an event socket whose page reads nothing.
func TestLogoutEndsABlockedSocketWrite(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	started, ended := make(chan struct{}), make(chan struct{})
	var written atomic.Int64
	stream := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		defer close(ended)
		w.Header().Set("Content-Type", "text/event-stream")
		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Now().Add(time.Minute))
		chunk := make([]byte, 64<<10)
		close(started)
		for written.Load() < 512<<20 { // far more than the connection's buffers hold
			n, err := w.Write(chunk)
			written.Add(int64(n))
			if err != nil {
				return
			}
		}
		t.Error("the page read the stream")
	})
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.CloseNow() }()
		r.Header.Del(headerAcceptEncoding) // as handleEventSocket does
		ctx := conn.CloseRead(r.Context())
		out := &socketStream{conn: conn, ctx: ctx, header: http.Header{}}
		r, done := ts.srv.holdOpen(out, r.WithContext(ctx)) // as ServeHTTP does
		defer done()
		serveCompressed(out, r, stream)
	}))
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	conn, _, err := websocket.Dial(context.Background(), "ws://"+u.Host, &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {cookieName + "=" + validCookie(ts.srv, u.Host)}}})
	noErr(t, err)
	defer func() { _ = conn.CloseNow() }()
	<-started
	// How much goes before a write blocks depends on the system: wait until no
	// more does.
	for before := int64(-1); before != written.Load(); time.Sleep(200 * time.Millisecond) {
		before = written.Load()
	}
	ts.srv.open.end(errSignedOut, func(*openRequest) bool { return true })
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the write goes on after Log out")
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
