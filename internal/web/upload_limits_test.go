package web

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// An upload that still sends goes on however long it takes; one that sends
// nothing for uploadWait fails and makes room for the next.
func TestStalledUploadsEnd(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.srv.uploadWait = time.Second
	_, err := ts.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"backups": true}})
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

// endlessUpload starts an upload with the session cookie value that never
// stops sending, and gives the status it ends with, 0 for a dropped
// connection.
func endlessUpload(t *testing.T, httpSrv *httptest.Server, target, cookie string) <-chan int {
	t.Helper()
	body, send := io.Pipe()
	t.Cleanup(func() { _ = send.Close() })
	req, err := http.NewRequest(http.MethodPost, httpSrv.URL+target, body)
	noErr(t, err)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Cookie", cookieName+"="+cookie)
	sending, ended := make(chan struct{}), make(chan int, 1)
	go func() {
		for i := 0; ; i++ {
			if _, err := io.WriteString(send, "text\n"); err != nil {
				return
			}
			if i == 5 {
				close(sending)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	go func() {
		resp, err := httpSrv.Client().Do(req)
		if err != nil {
			ended <- 0
			return
		}
		_ = resp.Body.Close()
		ended <- resp.StatusCode
	}()
	<-sending
	return ended
}

// An upload whose sign-in ended between two reads ends with its connection:
// the rest of it is not read.
func TestUploadOfAnEndedSignInEnds(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r, done := ts.srv.holdOpen(w, r)
		defer done()
		time.Sleep(200 * time.Millisecond)
		ts.srv.open.end(errSignedOut, func(*openRequest) bool { return true })
		ts.srv.limitUploads(make(chan struct{}, 1), errTooManyUploads, ts.srv.handleUpload)(w, r)
	}))
	t.Cleanup(httpSrv.Close)
	select {
	case code := <-endlessUpload(t, httpSrv, "/", validCookie(ts.srv, httpSrv.Listener.Addr().String())):
		if code/100 == 2 {
			t.Fatalf("upload = %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the upload goes on")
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
	_, err := ts.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"backups": true}})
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
