package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// dialEventSocket opens the event socket for stream, signed in when signedIn.
func dialEventSocket(t *testing.T, httpSrv *httptest.Server, stream string, signedIn bool, header http.Header) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	u, err := url.Parse(httpSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	if header == nil {
		header = http.Header{}
	}
	if signedIn {
		header.Set("Cookie", cookieName+"="+validCookie(httpSrv.Config.Handler.(*Server), u.Host))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	return websocket.Dial(ctx, "ws://"+u.Host+"/api/events/socket?path="+url.QueryEscape(stream), &websocket.DialOptions{HTTPHeader: header})
}

func readSocket(t *testing.T, conn *websocket.Conn) (websocket.MessageType, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	kind, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	return kind, string(data)
}

func TestEventSocketCarriesTheEventStream(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	conn, _, err := dialEventSocket(t, httpSrv, "/api/events?page=p1", true, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	if kind, status := readSocket(t, conn); kind != websocket.MessageText || status != "200" {
		t.Fatalf("status message = %v %q, want text 200", kind, status)
	}
	var stream strings.Builder
	for !strings.Contains(stream.String(), "event: snapshot\ndata: ") {
		kind, data := readSocket(t, conn)
		if kind != websocket.MessageBinary {
			t.Fatalf("stream message type = %v, want binary", kind)
		}
		stream.WriteString(data)
	}
	if !strings.HasPrefix(stream.String(), "retry: 2000\n\n") {
		t.Fatalf("stream starts %q, want the handler's own frames", stream.String()[:min(40, stream.Len())])
	}
}

func TestEventSocketPassesTheStreamStatusOn(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	for name, tc := range map[string]struct {
		stream   string
		signedIn bool
		want     string
	}{
		"signed out":      {"/api/events", false, "401"},
		"unknown session": {"/api/events?session=missing", true, "404"},
	} {
		t.Run(name, func(t *testing.T) {
			conn, _, err := dialEventSocket(t, httpSrv, tc.stream, tc.signedIn, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = conn.CloseNow() }()
			if _, status := readSocket(t, conn); status != tc.want {
				t.Fatalf("status = %q, want %q", status, tc.want)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if _, data, err := conn.Read(ctx); websocket.CloseStatus(err) != websocket.StatusNormalClosure {
				t.Fatalf("after the status: %q, %v; want a normal close", data, err)
			}
		})
	}
}

func TestEventSocketRefusesOtherRoutesAndOrigins(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	httpSrv := httptest.NewServer(ts.srv)
	t.Cleanup(httpSrv.Close)
	for name, tc := range map[string]struct {
		stream string
		header http.Header
		want   int
	}{
		"not a stream": {"/api/settings", nil, http.StatusBadRequest},
		"absolute URL": {"http://example.test/api/events", nil, http.StatusBadRequest},
		"dot segments": {"/api/events/../settings", nil, http.StatusBadRequest},
		"cross-site":   {"/api/events", http.Header{"Sec-Fetch-Site": {"cross-site"}}, http.StatusForbidden},
		"other origin": {"/api/events", http.Header{"Origin": {"http://evil.test"}}, http.StatusForbidden},
	} {
		t.Run(name, func(t *testing.T) {
			conn, resp, err := dialEventSocket(t, httpSrv, tc.stream, true, tc.header)
			if err == nil {
				_ = conn.CloseNow()
				t.Fatal("the socket opened")
			}
			if resp == nil || resp.StatusCode != tc.want {
				t.Fatalf("response = %v, want %d", resp, tc.want)
			}
		})
	}
}

// A browser page of another origin cannot open an event stream directly,
// as it cannot open the event socket. The page's own requests, and clients
// that are not browsers, reach the handler (here its answer to a missing
// Thread or an empty interest).
func TestEventStreamsCheckRequestOrigin(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	for _, target := range []string{"/api/events?session=missing", "/api/events/detail?session=missing"} {
		for site, refused := range map[string]bool{
			"cross-site":  true,
			"same-site":   true,
			"same-origin": false,
			"none":        false,
			"":            false,
		} {
			opts := []reqOpt{withCookie(ts)}
			if site != "" {
				opts = append(opts, withHeader("Sec-Fetch-Site", site))
			}
			if w := ts.do(http.MethodGet, target, "", opts...); (w.Code == http.StatusForbidden) != refused {
				t.Errorf("GET %s with Sec-Fetch-Site %q = %d %s, refused want %v", target, site, w.Code, w.Body, refused)
			}
		}
	}
	// The socket replays the page's handshake, Origin included, into the
	// stream: the page's own socket still carries it, on this Host and on a
	// public origin that differs from Host.
	const public = "https://uam.example.test"
	for _, srv := range []*Server{ts.srv, newTestServer(t, ServerConfig{PublicOrigins: []string{public}}).srv} {
		httpSrv := httptest.NewServer(srv)
		t.Cleanup(httpSrv.Close)
		origin := httpSrv.URL
		if srv != ts.srv {
			origin = public
		}
		conn, _, err := dialEventSocket(t, httpSrv, "/api/events?session=missing", true, http.Header{"Sec-Fetch-Site": {"same-origin"}, "Origin": {origin}})
		if err != nil {
			t.Fatalf("socket from %s: %v", origin, err)
		}
		_, status := readSocket(t, conn)
		_ = conn.CloseNow()
		if status != "404" {
			t.Errorf("same-origin socket from %s: status = %q, want the stream's 404", origin, status)
		}
	}
}

// A browser that sends no Sec-Fetch-Site still names its page in Origin: a
// page over plain HTTP is another origin than UAM over HTTPS, unless it is a
// registered public origin.
func TestEventSocketComparesTheOriginScheme(t *testing.T) {
	t.Parallel()
	plain := newTestServer(t, ServerConfig{}).srv
	registered := newTestServer(t, ServerConfig{PublicOrigins: []string{"http://uam.example.test"}}).srv
	for name, tc := range map[string]struct {
		srv    *Server
		origin string // "" for this Host
		https  bool
		refuse bool
	}{
		"http page, UAM over HTTPS":              {plain, "http://", true, true},
		"https page, UAM over HTTPS":             {plain, "https://", true, false},
		"http page, UAM over HTTP":               {plain, "http://", false, false},
		"https page, proxy names no scheme":      {plain, "https://", false, false},
		"registered http page, UAM over HTTPS":   {registered, "http://uam.example.test", true, false},
		"unregistered http page beside that one": {registered, "http://", true, true},
	} {
		httpSrv := httptest.NewServer(tc.srv)
		t.Cleanup(httpSrv.Close)
		origin := tc.origin
		if strings.HasSuffix(origin, "://") {
			origin += strings.TrimPrefix(httpSrv.URL, "http://")
		}
		header := http.Header{"Origin": {origin}}
		if tc.https {
			header.Set("X-Forwarded-Proto", "https")
		}
		conn, resp, err := dialEventSocket(t, httpSrv, "/api/events?session=missing", true, header)
		if err == nil {
			_ = conn.CloseNow()
		}
		if refused := resp != nil && resp.StatusCode == http.StatusForbidden; refused != tc.refuse || !refused && err != nil {
			t.Errorf("%s: %v, %v; refused want %v", name, resp, err, tc.refuse)
		}
	}
}

func TestEventSocketTargets(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]bool{
		"/api/events":                   true,
		"/api/events?session=s1&page=p": true,
		"/api/events/detail?session=s1": true,
		"/api/events/socket":            false,
		"api/events":                    false,
		"//host/api/events":             false,
		"/api/events#x":                 false,
		"/api/%65vents":                 false,
	} {
		if _, ok := eventSocketTarget(raw); ok != want {
			t.Errorf("eventSocketTarget(%q) = %v, want %v", raw, ok, want)
		}
	}
}

func FuzzEventSocketTarget(f *testing.F) {
	for _, seed := range []string{
		"/api/events?session=s1",
		"/api/events/detail",
		"/api/events/../events",
		"//host/api/events",
		"/api/%65vents",
		"http://x/api/events#f",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		u, ok := eventSocketTarget(raw)
		if !ok {
			return
		}
		if u.Scheme != "" || u.Host != "" || u.User != nil || u.Fragment != "" || path.Clean(u.Path) != u.Path {
			t.Fatalf("eventSocketTarget(%q) accepted %#v", raw, u)
		}
		if u.Path != "/api/events" && u.Path != "/api/events/detail" {
			t.Fatalf("eventSocketTarget(%q) accepted path %q", raw, u.Path)
		}
		// The stream is served from RequestURI, so it must name the same target.
		again, ok := eventSocketTarget(u.RequestURI())
		if !ok || again.Path != u.Path || again.RawQuery != u.RawQuery {
			t.Fatalf("eventSocketTarget(%q): RequestURI %q does not round-trip", raw, u.RequestURI())
		}
	})
}
