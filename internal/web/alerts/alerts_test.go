package alerts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore keeps the settings in memory.
type fakeCore struct {
	mu  sync.Mutex
	set store.WebAlerts
	err error
}

func (c *fakeCore) Alerts() (store.WebAlerts, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.set, c.err
}

func (c *fakeCore) ChangeAlerts(change func(*store.WebAlerts) error) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return c.err
	}
	next := c.set
	if err := change(&next); err != nil {
		return err
	}
	c.set = next
	return nil
}

func (c *fakeCore) Address() string { return "https://uam.example.com/" }

func (c *fakeCore) Warn(msg string, fields ...any) { uamlog.Warn(msg, fields...) }

// secret is in each test address; nothing but the request may have it.
const secret = "synthetic-topic-0001"

// quick is a feature whose tries follow each other at once, and have the time
// that a busy machine needs.
func quick(set store.WebAlerts) (*Feature, *fakeCore) {
	core := &fakeCore{set: set}
	f := New(context.Background(), core)
	f.limit, f.pauses = time.Hour, []time.Duration{time.Millisecond, 2 * time.Millisecond}
	return f, core
}

// deliver hands n over and sends what waits, here instead of in Run.
func deliver(f *Feature, n feature.Notice) {
	_ = f.Start()
	f.Notify(n)
	for {
		n, t, ok := f.next()
		if !ok {
			return
		}
		f.send(t, n)
	}
}

var finished = feature.Notice{Key: "t1:finished:7", Kind: "finished", Title: "Fix <the> tést & more", State: "Finished", URL: "https://uam.example.com/#task=t1"}

type got struct {
	header http.Header
	path   string
	body   string
}

// target records what arrives and answers with answer.
func target(t *testing.T, answer http.HandlerFunc) (address string, seen func() []got) {
	t.Helper()
	var mu sync.Mutex
	var all []got
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		all = append(all, got{r.Header.Clone(), r.URL.RequestURI(), string(body)})
		mu.Unlock()
		if answer != nil {
			answer(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL + "/" + secret + "?key=" + secret, func() []got {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(all)
	}
}

func TestSendInEachFormat(t *testing.T) {
	t.Parallel()
	address, seen := target(t, nil)
	for i, tc := range []struct{ format, contentType, body string }{
		{"", "application/json", `{"key":"t1:finished:7","kind":"finished","title":"Fix \u003cthe\u003e tést \u0026 more","state":"Finished","url":"https://uam.example.com/#task=t1"}`},
		{"text", "application/json", `{"text":"Fix \u0026lt;the\u0026gt; tést \u0026amp; more: Finished\nhttps://uam.example.com/#task=t1"}`},
		{"ntfy", "text/plain; charset=utf-8", "Finished"},
	} {
		f, _ := quick(store.WebAlerts{On: true, URL: address, Format: tc.format})
		deliver(f, finished)
		all := seen()
		if len(all) != i+1 {
			t.Fatalf("%q: %d requests, want one for each notice", tc.format, len(all))
		}
		one := all[i]
		if one.body != tc.body || one.header.Get("Content-Type") != tc.contentType || one.path != "/"+secret+"?key="+secret {
			t.Errorf("%q = %q %q to %s", tc.format, one.header.Get("Content-Type"), one.body, one.path)
		}
		if tc.format == "ntfy" {
			title, err := new(mime.WordDecoder).DecodeHeader(one.header.Get("Title"))
			if err != nil || title != finished.Title || one.header.Get("Click") != finished.URL {
				t.Errorf("ntfy headers = %q, %q, %v", title, one.header.Get("Click"), err)
			}
		}
		if last := f.Last(); last.Failure != "" || last.At.IsZero() {
			t.Errorf("%q: last = %+v", tc.format, last)
		}
	}
}

func TestSendOnlyWhatTheOwnerChose(t *testing.T) {
	t.Parallel()
	address, seen := target(t, nil)
	for _, set := range []store.WebAlerts{{}, {URL: address}, {On: true, URL: address, Skip: []string{"question", "finished"}}} {
		f, _ := quick(set)
		deliver(f, finished)
		if last := f.Last(); !last.At.IsZero() {
			t.Errorf("%+v: last = %+v", set, last)
		}
	}
	f, core := quick(store.WebAlerts{On: true, URL: address})
	core.err = errors.New("no settings")
	deliver(f, finished)
	if n := len(seen()); n != 0 {
		t.Fatalf("%d alerts were sent", n)
	}
}

// A broken address gets at most three tries, one that refuses the alert
// itself gets one, and each failure is one sentence without the address.
func TestSendToABadAddress(t *testing.T) {
	// Not parallel: it reads the log.
	var logged bytes.Buffer
	previous := uamlog.SetLogger(slog.New(slog.NewJSONHandler(&logged, nil)))
	defer uamlog.SetLogger(previous)
	other, otherSeen := target(t, nil)
	status := func(code int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(code) }
	}
	var flaky atomic.Int32
	for _, tc := range []struct {
		name   string
		answer http.HandlerFunc
		tries  int
		want   string
	}{
		{"server error", status(http.StatusBadGateway), 3, "The address answered with error 502."},
		{"too many", status(http.StatusTooManyRequests), 3, "The address answered with error 429."},
		{"refused", status(http.StatusForbidden), 1, "The address answered with error 403."},
		{"redirect to another host", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other, http.StatusTemporaryRedirect) }, 1, "The address leads to another one. Enter that one."},
		{"redirect to itself", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/", http.StatusFound) }, 1, "The address leads to another one. Enter that one."},
		{"cut", func(w http.ResponseWriter, _ *http.Request) {
			if conn, _, err := http.NewResponseController(w).Hijack(); err == nil {
				_ = conn.Close()
			}
		}, 3, "The connection to the address failed."},
		{"second try", func(w http.ResponseWriter, _ *http.Request) {
			if flaky.Add(1) == 1 {
				w.WriteHeader(http.StatusServiceUnavailable)
			}
		}, 2, ""},
	} {
		address, seen := target(t, tc.answer)
		f, _ := quick(store.WebAlerts{On: true, URL: address})
		deliver(f, finished)
		all := seen()
		if len(all) != tc.tries || f.Last().Failure != tc.want {
			t.Errorf("%s: %d tries and %q; want %d and %q", tc.name, len(all), f.Last().Failure, tc.tries, tc.want)
		}
		for _, one := range all {
			if one.body != all[0].body {
				t.Errorf("%s: the tries differ", tc.name)
			}
		}
	}
	if n := len(otherSeen()); n != 0 {
		t.Fatalf("a redirect took %d alerts to another host", n)
	}
	synctest.Test(t, func(t *testing.T) {
		silent := &addresses{silent: true}
		f := New(t.Context(), &fakeCore{set: store.WebAlerts{On: true, URL: "https://old/" + secret}})
		f.client.Transport = silent
		started := time.Now()
		deliver(f, finished)
		if n := len(silent.at("old")); n != 3 || f.Last().Failure != "The address did not answer in 15 seconds." {
			t.Errorf("slow: %d tries and %q", n, f.Last().Failure)
		}
		if took, want := time.Since(started), 3*sendTime+f.pauses[0]+f.pauses[1]; took != want {
			t.Errorf("slow: the tries took %v, want %v", took, want)
		}
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_ = ln.Close()
	tls := httptest.NewTLSServer(http.NotFoundHandler())
	defer tls.Close()
	tls.Config.ErrorLog = nil
	for address, want := range map[string]string{
		"http://" + ln.Addr().String() + "/" + secret: "The address refused the connection.",
		tls.URL + "/" + secret:                        "The certificate of the address is not trusted.",
		"https://alerts.example.invalid/" + secret:    "The host of the address was not found.",
		"": unusableText,
		"https://alerts.example.invalid/\x7f" + secret: unusableText,
	} {
		f, _ := quick(store.WebAlerts{On: true, URL: address})
		deliver(f, finished)
		if got := f.Last().Failure; got != want {
			t.Errorf("%s = %q, want %q", strings.ReplaceAll(address, secret, "…"), got, want)
		}
	}
	if text := logged.String(); strings.Contains(text, secret) || strings.Contains(text, "127.0.0.1") || strings.Contains(text, "example") || !strings.Contains(text, "alert not sent") {
		t.Fatalf("the log has the address, or lacks the failure: %s", text)
	}
}

// The end of the service ends the tries.
func TestStopEndsTheTries(t *testing.T) {
	t.Parallel()
	address, seen := target(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusBadGateway) })
	f, _ := quick(store.WebAlerts{On: true, URL: address})
	f.pauses = []time.Duration{time.Hour, time.Hour}
	notify := serve(t, f)
	notify(finished)
	eventually(t, "the first try", func() bool { return len(seen()) == 1 })
	notify(finished)
	f.Stop()
	f.Run() // ends at once
	if n := len(seen()); n != 1 || !f.Last().At.IsZero() {
		t.Fatalf("after the stop: %d tries, last %+v", n, f.Last())
	}
}

// A kind the owner does not want any more gets no further try.
func TestAnUnwantedKindGetsNoFurtherTry(t *testing.T) {
	t.Parallel()
	var f *Feature
	address, seen := target(t, func(w http.ResponseWriter, _ *http.Request) {
		call(t, f, http.MethodPatch, "/api/alerts", `{"notices":["failed"]}`)
		w.WriteHeader(http.StatusBadGateway)
	})
	f, _ = quick(store.WebAlerts{On: true, URL: address})
	deliver(f, finished)
	deliver(f, finished)
	if n := len(seen()); n != 1 || !f.Last().At.IsZero() {
		t.Fatalf("%d tries, last %+v", n, f.Last())
	}
}

func call(t *testing.T, f *Feature, method, path, body string) (int, string) {
	t.Helper()
	mux := http.NewServeMux()
	f.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
	if strings.Contains(w.Body.String(), secret) {
		t.Errorf("%s %s answers with the address: %s", method, path, w.Body)
	}
	return w.Code, strings.TrimSpace(w.Body.String())
}

func TestSettingsShowOnlyTheHost(t *testing.T) {
	t.Parallel()
	f, core := quick(store.WebAlerts{})
	const all = `["question","permission","failed","finished","ship","disk"]`
	for _, step := range []struct{ body, want string }{
		{"", `{"on":false,"host":"","format":"json","notices":` + all + `}`},
		{`{"url":" https://user:` + secret + `@hooks.example.com:8443/` + secret + `?a=` + secret + `#x ","format":"text"}`, `{"on":false,"host":"hooks.example.com:8443","format":"text","notices":` + all + `}`},
		{`{"on":true,"notices":["failed","question"]}`, `{"on":true,"host":"hooks.example.com:8443","format":"text","notices":["question","failed"]}`},
		{`{"format":"json","notices":[]}`, `{"on":true,"host":"hooks.example.com:8443","format":"json","notices":[]}`},
		{`{"url":"http://LOCALHOST:9000/` + secret + `"}`, `{"on":true,"host":"LOCALHOST:9000","format":"json","notices":[]}`},
		{`{"url":""}`, `{"on":false,"host":"","format":"json","notices":[]}`},
	} {
		method := http.MethodPatch
		if step.body == "" {
			method = http.MethodGet
		}
		code, got := call(t, f, method, "/api/alerts", step.body)
		if code != http.StatusOK || got != step.want {
			t.Fatalf("%s = %d %s, want %s", strings.ReplaceAll(step.body, secret, "…"), code, got, step.want)
		}
	}
	before, _ := core.Alerts()
	for body, want := range map[string]string{
		`{"on":true}`: "enter an address first",
		`{"url":"http://hooks.example.com/` + secret + `"}`:       "must start with https://; http://",
		`{"url":"ftp://hooks.example.com/` + secret + `"}`:        "must start with https://",
		`{"url":"` + secret + `"}`:                                "not a web address",
		`{"url":"https:///` + secret + `"}`:                       "not a web address",
		`{"url":"https://h/` + strings.Repeat(secret, 200) + `"}`: "longer than 2048",
		`{"format":"xml"}`:                                        "format must be one of json, text, ntfy",
		`{"notices":["idle"]}`:                                    "notices must be some of",
		`{`:                                                       "invalid JSON body",
	} {
		if code, got := call(t, f, http.MethodPatch, "/api/alerts", body); code != http.StatusBadRequest || !strings.Contains(got, want) {
			t.Errorf("%.60s = %d %s, want %q", strings.ReplaceAll(body, secret, "…"), code, got, want)
		}
	}
	if after, _ := core.Alerts(); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Fatalf("a refused change was saved: %+v", after)
	}
	core.set = store.WebAlerts{On: true, SealedURL: "enc1:x", URLError: "it cannot be used", Format: "newer"}
	if _, got := call(t, f, http.MethodGet, "/api/alerts", ""); got != `{"on":true,"host":"","format":"json","notices":`+all+`,"error":"it cannot be used"}` {
		t.Fatalf("an address without its key = %s", got)
	}
	core.err = errors.New("disk")
	if code, _ := call(t, f, http.MethodGet, "/api/alerts", ""); code != http.StatusInternalServerError {
		t.Fatalf("unreadable settings = %d", code)
	}
	if code, _ := call(t, f, http.MethodPost, "/api/alerts/test", "{}"); code != http.StatusInternalServerError {
		t.Fatalf("a test with unreadable settings = %d", code)
	}
	if st := f.Status(); st.On {
		t.Fatalf("alerts are on with unreadable settings: %+v", st)
	}
	if f.Start() == nil {
		t.Fatal("unreadable settings started")
	}
}

// Send a test says clearly what happened, also while alerts are off, and
// sends once.
func TestSendATest(t *testing.T) {
	t.Parallel()
	code := http.StatusOK
	address, seen := target(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(code) })
	f, _ := quick(store.WebAlerts{URL: address})
	if status, got := call(t, f, http.MethodPost, "/api/alerts/test", "{}"); status != http.StatusOK || got != `{"ok":true,"text":"The address took the test alert."}` {
		t.Fatalf("test = %d %s", status, got)
	}
	var sent message
	if err := json.Unmarshal([]byte(seen()[0].body), &sent); err != nil || sent.Kind != "test" || sent.URL != "https://uam.example.com/" {
		t.Fatalf("test alert = %+v, %v", sent, err)
	}
	code = http.StatusBadGateway
	if status, got := call(t, f, http.MethodPost, "/api/alerts/test", "{}"); status != http.StatusOK || got != `{"ok":false,"text":"The address answered with error 502."}` {
		t.Fatalf("failed test = %d %s", status, got)
	}
	if n := len(seen()); n != 2 || f.Last().Failure == "" {
		t.Fatalf("%d requests, last %+v", n, f.Last())
	}
	// A new address starts without the failure of the one before.
	call(t, f, http.MethodPatch, "/api/alerts", `{"url":"https://hooks.example.com/x"}`)
	if last := f.Last(); last != (Result{}) {
		t.Fatalf("after a new address: %+v", last)
	}
	// A browser that left during the test leaves no failure behind.
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	f.handleTest(httptest.NewRecorder(), httptest.NewRequestWithContext(gone, http.MethodPost, "/api/alerts/test", nil))
	if last := f.Last(); last != (Result{}) {
		t.Fatalf("after a test nobody waits for: %+v", last)
	}
	// One at a time: a second one waits for the result of the first.
	f.testing.Lock()
	if status, got := call(t, f, http.MethodPost, "/api/alerts/test", "{}"); status != http.StatusConflict || !strings.Contains(got, "on its way") || len(seen()) != 2 {
		t.Fatalf("a second test = %d %s", status, got)
	}
	f.testing.Unlock()
	f, _ = quick(store.WebAlerts{})
	if status, got := call(t, f, http.MethodPost, "/api/alerts/test", "{}"); status != http.StatusConflict || !strings.Contains(got, "enter an address first") {
		t.Fatalf("test without an address = %d %s", status, got)
	}
}
