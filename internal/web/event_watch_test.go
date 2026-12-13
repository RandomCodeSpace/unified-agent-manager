package web

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func sessionOf(t *testing.T, f frame) string {
	t.Helper()
	var session struct {
		ID string `json:"id"`
	}
	if raw := f.data["session"]; string(raw) != "null" {
		if err := json.Unmarshal(raw, &session); err != nil {
			t.Fatalf("%s session: %v", f.event, err)
		}
	}
	return session.ID
}

// A named stream follows another Thread on a watch: one thread frame with
// that Thread's detail and none of the workspace, then that Thread's events
// and no longer the old one's.
func TestWatchMovesAStreamToAnotherThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	a, convA := createSession(t, m, prov)
	b, convB := createSession(t, m, prov)
	sub, raw, err := m.subscribeStream(a.ID, "stream-1", true, true, true)
	noErr(t, err)
	defer m.Unsubscribe(sub)
	snapshot := parseFrame(t, raw)
	if string(snapshot.data["stream"]) != `"stream-1"` || sessionOf(t, snapshot) != a.ID {
		t.Fatalf("snapshot stream %s session %s", snapshot.data["stream"], sessionOf(t, snapshot))
	}

	noErr(t, m.Watch("stream-1", b.ID, 1))
	thread := nextFrame(t, sub)
	if thread.event != "thread" || sessionOf(t, thread) != b.ID || thread.seq < snapshot.seq {
		t.Fatalf("watch frame = %s session %s seq %d", thread.event, sessionOf(t, thread), thread.seq)
	}
	if string(thread.data["representation"]) != `"compact-v1"` || string(thread.data["epoch"]) != strconv.Quote(m.epoch) || string(thread.data["detail_stream"]) != "true" {
		t.Fatalf("thread frame representation = %s %s %s", thread.data["representation"], thread.data["epoch"], thread.data["detail_stream"])
	}
	for _, workspace := range []string{"sessions", "projects", "settings", "usage", "model_calls", "message_pairs", "message_outcomes"} {
		if _, ok := thread.data[workspace]; ok {
			t.Fatalf("thread frame carries workspace %s", workspace)
		}
	}

	convA.EmitItem(agentapi.Item{ID: "old", Kind: agentapi.ItemAssistant, Text: "old thread"})
	convB.EmitItem(agentapi.Item{ID: "new", Kind: agentapi.ItemAssistant, Text: "new thread"})
	// Session rows change for both Threads' items; the item itself comes only from the watched one.
	if f := frameOf(t, sub, "item"); strings.Trim(string(f.data["session_id"]), `"`) != b.ID || f.seq <= thread.seq {
		t.Fatalf("item %s seq %d after watching %s at %d", f.data["session_id"], f.seq, b.ID, thread.seq)
	}
	m.mu.Lock()
	_, onA := m.sessionSubs[a.ID][sub]
	_, onB := m.sessionSubs[b.ID][sub]
	m.mu.Unlock()
	if onA || !onB {
		t.Fatalf("stream viewers: on A %v, on B %v", onA, onB)
	}

	// A watch overtaken by a newer one changes nothing.
	noErr(t, m.Watch("stream-1", a.ID, 1))
	m.mu.Lock()
	following := sub.session
	m.mu.Unlock()
	for len(sub.ch) > 0 {
		if f := nextFrame(t, sub); f.event == "thread" {
			t.Fatal("a late watch sent a thread frame")
		}
	}
	if following != b.ID {
		t.Fatalf("late watch moved the stream to %s", following)
	}

	// No Thread: the detail goes, the stream stays.
	noErr(t, m.Watch("stream-1", "", 2))
	if none := nextFrame(t, sub); none.event != "thread" || string(none.data["session"]) != "null" {
		t.Fatalf("watching none = %s %s", none.event, none.data["session"])
	}
}

func TestWatchRefusals(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	a, _ := createSession(t, m, prov)
	sub, _, err := m.subscribeStream("", "stream-1", true, false, false)
	noErr(t, err)
	unnamed, _, err := m.subscribeView(a.ID, true, false, false)
	noErr(t, err)
	defer m.Unsubscribe(unnamed)
	status := func(err error) int {
		t.Helper()
		var e *Error
		if !errors.As(err, &e) {
			t.Fatalf("error = %v", err)
		}
		return e.Status
	}
	if got := status(m.Watch("other", a.ID, 1)); got != http.StatusGone {
		t.Fatalf("unknown stream = %d", got)
	}
	if got := status(m.Watch("", a.ID, 1)); got != http.StatusGone {
		t.Fatalf("an unnamed stream was watched: %d", got)
	}
	if got := status(m.Watch("stream-1", "missing", 1)); got != http.StatusNotFound {
		t.Fatalf("missing Thread = %d", got)
	}
	// The plain stream's own frames, not a watch: the unnamed one is untouched.
	noErr(t, m.Watch("stream-1", a.ID, 1))
	if f := nextFrame(t, sub); f.event != "thread" || string(f.data["representation"]) != "" || sessionOf(t, f) != a.ID {
		t.Fatalf("legacy watch frame = %s %s", f.event, f.data["representation"])
	}
	m.Unsubscribe(sub)
	if got := status(m.Watch("stream-1", a.ID, 2)); got != http.StatusGone {
		t.Fatalf("ended stream = %d", got)
	}
	noErr(t, m.Shutdown(context.Background()))
	if err := m.Watch("stream-1", a.ID, 3); err != errShuttingDown {
		t.Fatalf("watch after close = %v", err)
	}
}

// A browser that cannot keep up loses the stream on a watch as on any frame.
func TestWatchDropsAFullStream(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	a, _ := createSession(t, m, prov)
	sub, _, err := m.subscribeStream("", "stream-1", true, false, false)
	noErr(t, err)
	for range subscriberQueue {
		sub.ch <- []byte("x")
	}
	noErr(t, m.Watch("stream-1", a.ID, 1))
	select {
	case <-sub.Gone():
	default:
		t.Fatal("a full stream was kept")
	}
}

// The route: signed in, same origin, a stream the service named; the URL
// without watch=1 gets the snapshot it always did.
func TestWatchOverHTTP(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	a, _ := createSession(t, ts.m, ts.prov)
	b, _ := createSession(t, ts.m, ts.prov)
	httpSrv := httptest.NewServer(ts.srv)
	defer httpSrv.Close()
	open := func(query string) (*bufio.Reader, func()) {
		t.Helper()
		ctx, cancel := context.WithCancel(context.Background())
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, httpSrv.URL+"/api/events?"+query, nil)
		req.AddCookie(&http.Cookie{Name: cookieName, Value: validCookie(ts.srv, req.Host)})
		resp, err := http.DefaultClient.Do(req)
		noErr(t, err)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("events?%s = %d", query, resp.StatusCode)
		}
		return bufio.NewReader(resp.Body), func() { cancel(); _ = resp.Body.Close() }
	}
	next := func(reader *bufio.Reader) frame {
		t.Helper()
		var b strings.Builder
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("read stream: %v", err)
			}
			if line != "\n" {
				b.WriteString(line)
				continue
			}
			if text := b.String(); text != "" && !strings.HasPrefix(text, "retry:") && !strings.HasPrefix(text, "event: keep-alive") {
				return parseFrame(t, []byte(text))
			}
			b.Reset()
		}
	}

	legacy, closeLegacy := open("session=" + a.ID + "&tool_output=delta&history=recent&view=compact-v1&page=p1")
	defer closeLegacy()
	if f := next(legacy); f.event != "snapshot" || f.data["stream"] != nil || sessionOf(t, f) != a.ID {
		t.Fatalf("legacy snapshot = %s stream %s", f.event, f.data["stream"])
	}

	reader, closeStream := open("session=" + a.ID + "&tool_output=delta&history=recent&view=compact-v1&page=p1&watch=1")
	defer closeStream()
	snapshot := next(reader)
	var stream string
	if err := json.Unmarshal(snapshot.data["stream"], &stream); err != nil || !validPageID(stream) {
		t.Fatalf("snapshot stream = %s", snapshot.data["stream"])
	}
	auth := withCookie(ts)
	body := func(session string, order int) string {
		return `{"stream":"` + stream + `","session":"` + session + `","order":` + strconv.Itoa(order) + `}`
	}
	ts.want(t, http.StatusUnauthorized, http.MethodPost, "/api/events/watch", body(b.ID, 1))
	ts.want(t, http.StatusForbidden, http.MethodPost, "/api/events/watch", body(b.ID, 1), auth, withHeader("Sec-Fetch-Site", "cross-site"))
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/events/watch", `{"stream":"a b","session":"`+b.ID+`","order":1}`, auth)
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/events/watch", body(b.ID, 0), auth)
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/events/watch", `{`, auth)
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/events/watch", body("missing", 1), auth)
	ts.want(t, http.StatusGone, http.MethodPost, "/api/events/watch", `{"stream":"gone","session":"`+b.ID+`","order":1}`, auth)
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/events/watch", body(b.ID, 1), auth)
	if f := next(reader); f.event != "thread" || sessionOf(t, f) != b.ID {
		t.Fatalf("after watch = %s session %s", f.event, sessionOf(t, f))
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/events/watch", body("", 2), auth)
	if f := next(reader); f.event != "thread" || string(f.data["session"]) != "null" {
		t.Fatalf("after watching none = %s %s", f.event, f.data["session"])
	}
}

// TestThreadSwitchBytes measures what a Thread switch sends on a workspace
// of 325 Threads: a reopened stream's snapshot, as before watch, against a
// watched stream's thread frame (go test -run ThreadSwitchBytes -v).
func TestThreadSwitchBytes(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	var ids []string
	for i := range 325 {
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project, Name: "thread " + strconv.Itoa(i)})
		noErr(t, err)
		ids = append(ids, sum.ID)
		prov.Last().EmitItem(agentapi.Item{ID: "answer", Kind: agentapi.ItemAssistant, Text: strings.Repeat("An answer of some length. ", 40)})
	}
	sub, snapshot, err := m.subscribeView(ids[1], true, true, true)
	noErr(t, err)
	m.Unsubscribe(sub)
	sub, _, err = m.subscribeStream(ids[0], "measure", true, true, true)
	noErr(t, err)
	defer m.Unsubscribe(sub)
	noErr(t, m.Watch("measure", ids[1], 1))
	thread := <-sub.Frames()
	t.Logf("bytes per Thread switch: reopen %d, watch %d", len(snapshot), len(thread))
	if len(thread)*10 > len(snapshot) {
		t.Fatalf("a watch sent %d bytes, a reopen %d", len(thread), len(snapshot))
	}
}
