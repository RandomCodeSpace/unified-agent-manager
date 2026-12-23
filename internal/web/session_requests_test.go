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
	if err := ts.m.cancelCommandRun(project, run.start.RunID); err != nil {
		t.Fatalf("the streams ended a command: %v", err)
	}
	waitGone(t, shell)
}

// A request that comes in while its sign-in logs out is refused: its handler
// does not run.
func TestRequestDuringLogoutIsRefused(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	r := httptest.NewRequest(http.MethodGet, "/api/events", nil)
	withCookie(ts)(r)
	mac, exp, ok := ts.srv.sessionMAC(r)
	if !ok {
		t.Fatal("the fixture is not signed in")
	}
	ran := false
	handler := ts.srv.forSession(true, func(http.ResponseWriter, *http.Request) { ran = true })
	// The request has shown its cookie and waits here to be recorded.
	ts.srv.requests.mu.Lock()
	w, answered := httptest.NewRecorder(), make(chan struct{})
	go func() {
		handler(w, r)
		close(answered)
	}()
	time.Sleep(100 * time.Millisecond)
	noErr(t, ts.srv.revoked.revoke(mac, exp, time.Now().Unix()))
	ts.srv.requests.mu.Unlock()
	<-answered
	if ran || w.Code != http.StatusUnauthorized {
		t.Fatalf("handler ran %v, answer %d %s", ran, w.Code, w.Body)
	}
}

// A handler whose sign-in ends while it prepares its answer sends nothing of
// the workspace and starts no command.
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
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"command":"touch started"}`)).WithContext(ctx)
	r.SetPathValue("id", project)
	w := httptest.NewRecorder()
	ts.srv.handleRunCommand(w, r)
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
	var mac string
	blocked, ended := make(chan struct{}), make(chan struct{})
	stream := ts.srv.forSession(true, func(w http.ResponseWriter, _ *http.Request) {
		defer close(ended)
		w.Header().Set("Content-Type", "text/event-stream")
		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Now().Add(time.Minute))
		chunk := make([]byte, 1<<20)
		for i := 0; ; i++ {
			if i == 512 { // far more than the connection's buffers hold
				t.Error("the page read the stream")
				return
			}
			if i == 1 {
				close(blocked)
			}
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
	})
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.CloseNow() }()
		r.Header.Del(headerAcceptEncoding) // as handleEventSocket does
		mac, _, _ = ts.srv.sessionMAC(r)
		ctx := conn.CloseRead(r.Context())
		serveCompressed(&socketStream{conn: conn, ctx: ctx, header: http.Header{}}, r.WithContext(ctx), stream)
	}))
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	conn, _, err := websocket.Dial(context.Background(), "ws://"+u.Host, &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {cookieName + "=" + validCookie(ts.srv, u.Host)}}})
	noErr(t, err)
	defer func() { _ = conn.CloseNow() }()
	<-blocked
	time.Sleep(200 * time.Millisecond)
	ts.srv.requests.end(mac, errSignedOut)
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the write goes on after Log out")
	}
}

// An upload that still sends goes on however long it takes; one that sends
// nothing for uploadWait fails and makes room for the next.
func TestStalledUploadsEnd(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.srv.uploadWait = time.Second
	on := true
	_, err := ts.m.UpdateSettings(SettingsPatch{Backups: &on})
	noErr(t, err)
	sum, _ := createSession(t, ts.m, ts.prov)
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	u, err := url.Parse(httpSrv.URL)
	noErr(t, err)
	start := func(target string) (*io.PipeWriter, <-chan string) {
		body, send := io.Pipe()
		t.Cleanup(func() { _ = send.Close() })
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+target, body)
		noErr(t, err)
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("Cookie", cookieName+"="+validCookie(ts.srv, u.Host))
		answer := make(chan string, 1)
		go func() {
			resp, err := httpSrv.Client().Do(req)
			if err != nil {
				answer <- err.Error()
				return
			}
			defer func() { _ = resp.Body.Close() }()
			text, _ := io.ReadAll(resp.Body)
			answer <- resp.Status + " " + string(text)
		}()
		return send, answer
	}
	attachment := "/api/sessions/" + sum.ID + "/attachments?name=a.txt"
	slow, slowAnswer := start(attachment)
	go func() {
		for range 8 {
			_, _ = io.WriteString(slow, "text\n")
			time.Sleep(250 * time.Millisecond)
		}
		_ = slow.Close()
	}()
	for _, target := range []string{attachment, backupUploadPath} {
		stalled, answer := start(target)
		_, _ = io.WriteString(stalled, "text")
		select {
		case got := <-answer:
			if !strings.HasPrefix(got, "408 ") || !strings.Contains(got, "the upload stopped") {
				t.Errorf("%s stalled = %s", target, got)
			}
		case <-time.After(15 * time.Second):
			t.Errorf("%s: a stalled upload goes on", target)
		}
	}
	if got := <-slowAnswer; !strings.HasPrefix(got, "201 ") {
		t.Errorf("a slow upload = %s", got)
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
