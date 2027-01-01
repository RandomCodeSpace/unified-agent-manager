package web

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// notices drains sub until it has been quiet for a moment and returns the
// notify frames it saw.
func notices(t *testing.T, sub *Subscriber) []noticeEvent {
	t.Helper()
	var out []noticeEvent
	for {
		select {
		case raw := <-sub.Frames():
			if f := parseFrame(t, raw); f.event == "notify" {
				var n noticeEvent
				decodeField(t, f, "session_id", &n.SessionID)
				decodeField(t, f, "kind", &n.Kind)
				decodeField(t, f, "title", &n.Title)
				if _, ok := f.data["body"]; ok {
					decodeField(t, f, "body", &n.Body)
				}
				if _, ok := f.data["ask"]; ok {
					decodeField(t, f, "ask", &n.Ask)
				}
				out = append(out, n)
			}
		case <-time.After(200 * time.Millisecond):
			return out
		}
	}
}

func TestNoticeKind(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		s    SessionSummary
		want string
	}{
		{SessionSummary{State: StateAwaitingAnswer}, noticeQuestion},
		{SessionSummary{State: StateAwaitingPermission}, noticePermission},
		{SessionSummary{State: StateFailed}, noticeFailed},
		{SessionSummary{State: StateCompleted}, noticeFinished},
		{SessionSummary{State: StateCompleted, SubagentsRunning: 1}, ""},
		{SessionSummary{State: StateCompleted, BackgroundTasksRunning: 1}, ""},
		{SessionSummary{State: StateCompleted, Queued: 1}, ""},
		{SessionSummary{State: StateWorking}, ""},
		{SessionSummary{State: StateIdle}, ""},
		{SessionSummary{State: StateCancelled}, ""},
		{SessionSummary{State: StateAwaitingAnswer, Stage: StageSettled}, ""},
	} {
		if got := noticeKind(tc.s); got != tc.want {
			t.Errorf("noticeKind(%s, stage %q) = %q, want %q", tc.s.State, tc.s.Stage, got, tc.want)
		}
	}
}

// A Task that comes to need the owner, or finishes, is announced once per
// transition; staying in that state, or other changes, announce nothing.
func TestNoticesFireOncePerTransition(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitInteraction(agentapi.Interaction{
		ID: "q1", Kind: agentapi.InteractionQuestion, Title: "Question from Copilot", State: agentapi.InteractionPending,
		Questions: []agentapi.Question{{Text: "Which   colour should it be?\nPick one.", Choices: []string{"red", "blue"}}},
	})
	conv.EmitTitle("a new title") // no transition
	got := notices(t, sub)
	if len(got) != 1 || got[0] != (noticeEvent{SessionID: sum.ID, Kind: noticeQuestion, Title: "task: Needs answer", Body: "Which colour should it be?", Ask: "q1"}) {
		t.Fatalf("after a question: %+v", got)
	}
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"red"}}}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	conv.EmitTitle("another title")
	got = notices(t, sub)
	if len(got) != 1 || got[0] != (noticeEvent{SessionID: sum.ID, Kind: noticeFinished, Title: "task: Finished"}) {
		t.Fatalf("after finishing: %+v", got)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnFailed, "boom")
	if got = notices(t, sub); len(got) != 1 || got[0].Kind != noticeFailed || got[0].Title != "task: Error" {
		t.Fatalf("after failing: %+v", got)
	}
}

// A turn that ends with a prompt queued is not announced as finished: the
// queue's next turn starts. The Task finishes once the queue drained.
func TestNoFinishedNoticeWhileTheQueueDrains(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	mustSubmit(t, m, sum.ID, "next", mustUUID(t), ModeQueue, SubmissionQueued)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	// Sends records entry into the provider, before it acknowledges the send.
	// Finish the simulated turn only after the queue's dispatch has returned.
	waitUntil(t, "the queued prompt dispatch to finish", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(conv.Sends()) == 1 && m.sessions[sum.ID].queue.sending == nil
	})
	if got := notices(t, sub); len(got) != 0 {
		t.Fatalf("notices while the queue drains = %+v", got)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if got := notices(t, sub); len(got) != 1 || got[0].Kind != noticeFinished {
		t.Fatalf("notices once the queue drained = %+v", got)
	}
}

// When a completed turn's last background task ends, Finished waits a
// moment: the turn Copilot starts at once to report the task announces the
// Thread once, at its end. With no such turn, Finished still comes once the
// wait passes.
func TestOneFinishedNoticeAfterABackgroundTask(t *testing.T) {
	wait := finishedHoldWait
	finishedHoldWait = time.Second
	t.Cleanup(func() { finishedHoldWait = wait })
	m, prov, _ := newTestManager(t)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	_, conv := createSession(t, m, prov)
	task := func(status string) {
		conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "sleep", Status: status}}}})
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	task("running")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	task("completed")
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	time.Sleep(finishedHoldWait)
	if got := notices(t, sub); len(got) != 1 || got[0].Kind != noticeFinished {
		t.Fatalf("notices when Copilot reports the task = %+v", got)
	}

	conv.EmitTurn(agentapi.TurnWorking, "")
	task("running")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	task("completed")
	if got := notices(t, sub); len(got) != 0 {
		t.Fatalf("notices before the wait passed = %+v", got)
	}
	time.Sleep(finishedHoldWait)
	if got := notices(t, sub); len(got) != 1 || got[0].Kind != noticeFinished {
		t.Fatalf("notices once the wait passed = %+v", got)
	}
}

// The pushed badge is the Task list's Needs you count: Tasks waiting on a
// request, and failed ones. Opening a failed one repairs nothing, so it counts
// until a new turn starts.
func TestNeedsYouCountMatchesTheNeedsYouGroup(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	count := func() int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.needsYouLocked()
	}
	asking, askConv := createSession(t, m, prov)
	askConv.EmitInteraction(agentapi.Interaction{ID: "p1", Kind: agentapi.InteractionPermission, Title: "Run", State: agentapi.InteractionPending})
	failed, failConv := createSession(t, m, prov)
	failConv.EmitTurn(agentapi.TurnWorking, "")
	failConv.EmitTurn(agentapi.TurnFailed, "boom")
	if n := count(); n != 2 {
		t.Fatalf("needs you = %d, want 2 (%s asking, %s failed unread)", n, asking.ID, failed.ID)
	}
	openPage(t, m, "page", failed.ID)
	m.SetViewing("page", failed.ID)
	if n := count(); n != 2 {
		t.Fatalf("needs you after opening the failed Task = %d, want 2", n)
	}
	failConv.EmitTurn(agentapi.TurnWorking, "")
	if n := count(); n != 1 {
		t.Fatalf("needs you while the failed Task works again = %d, want 1", n)
	}
	// So does one that fails while a page shows it.
	failConv.EmitTurn(agentapi.TurnFailed, "again")
	if n := count(); n != 2 {
		t.Fatalf("needs you after failing on screen = %d, want 2", n)
	}
}

// The count survives a restart: a Task a crash or a stop interrupted, and
// one that failed, still counts, also one that a visible page showed.
func TestNeedsYouCountSurvivesARestart(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	crashed, crashConv := createSession(t, m, prov)
	crashConv.EmitTurn(agentapi.TurnWorking, "")
	_, stopConv := createSession(t, m, prov)
	stopConv.EmitTurn(agentapi.TurnWorking, "")
	_, failConv := createSession(t, m, prov)
	failConv.EmitTurn(agentapi.TurnWorking, "")
	failConv.EmitTurn(agentapi.TurnFailed, "boom")
	read, readConv := createSession(t, m, prov)
	readConv.EmitTurn(agentapi.TurnWorking, "")
	readConv.EmitTurn(agentapi.TurnFailed, "boom")
	openPage(t, m, "page", "")
	m.SetViewing("page", read.ID)
	noErr(t, m.Shutdown(context.Background()))
	// One record is as a crash mid-turn leaves it: still working.
	if err := st.Update(func(cfg *store.Config) error {
		for key, rec := range cfg.Sessions {
			if rec.ID == crashed.ID {
				rec.Web.Turn, rec.Web.UnseenEnd = StateWorking, false
				cfg.Sessions[key] = rec
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m2 := startManager(t, st, prov)
	m2.mu.Lock()
	defer m2.mu.Unlock()
	if n := m2.needsYouLocked(); n != 4 {
		t.Fatalf("needs you after a restart = %d, want 4 (crashed, stopped, failed, failed and read)", n)
	}
}

// Opening a finished Thread's conversation again after a restart (a page
// viewing it) is no new end: no "finished" notice.
func TestNoFinishedNoticeWhenARestartedThreadReopens(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	m2 := startManager(t, st, prov)
	sub, _, err := m2.Subscribe("")
	noErr(t, err)
	defer m2.Unsubscribe(sub)
	noErr(t, m2.View(context.Background(), sum.ID))
	if got := notices(t, sub); len(got) != 0 {
		t.Fatalf("notices after reopening a finished Thread: %+v", got)
	}
}

func TestClipNotice(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("é", 150)
	got := clipNotice(long)
	if r := []rune(got); len(r) != maxNoticeText || !strings.HasSuffix(got, "…") {
		t.Fatalf("clipNotice = %q (%d runes)", got, len(r))
	}
	if got := clipNotice("  a\n\tb  "); got != "a b" {
		t.Fatalf("clipNotice = %q", got)
	}
}

// A permission notice names the request's kind and the command's first words.
// Arguments, paths and addresses stay in UAM: a notice also passes the
// browser's push service and shows on a locked screen.
func TestPermissionNoticeBody(t *testing.T) {
	t.Parallel()
	const shell = "Run shell command"
	for _, tc := range []struct{ title, command, detail, want string }{
		{shell, "ls; sleep 40", "ls; sleep 40\n\nWarning: slow", shell + ": ls"},
		{shell, "go test \\\n  ./internal/web", "", shell + ": go test"},
		{shell, "git push https://user:pw@example.com/r main", "", shell + ": git push"},
		{shell, "git -c user.name=x commit", "", shell + ": git"},
		{shell, "curl -H 'Authorization: Bearer abc' https://example.com", "", shell + ": curl"},
		{shell, "API_KEY=abc CI=1 npm publish", "", shell + ": npm publish"},
		{shell, "API_KEY='abc def' npm publish", "", shell},
		{shell, "cd /srv/app && make deploy", "", shell + ": make"},
		{shell, "cd '/srv/my app' && make deploy", "", shell + ": cd"},
		{shell, "/opt/tools/bin/deploy --key abc", "", shell + ": deploy"},
		{shell, "\"$TOOL\" --key abc", "", shell},
		{shell, "echo abc | base64 -d", "", shell + ": echo"},
		{shell, "psql postgres://user:pw@host/db", "UAM asks: psql postgres://user:pw@host/db", shell + ": psql"},
		{shell, strings.Repeat("x", 300), "", shell},
		{"Access paths outside the workspace", "cat /srv/data/key.pem", "/srv/data/key.pem", "Access paths outside the workspace: cat"},
		{"Write file", "", "/repo/main.go\n\n@@ -1 +1 @@", "Write file"},
		{"Fetch URL", "", "https://example.com/a?token=abc", "Fetch URL"},
		{"Run MCP tool github/search", "", `{"query":"x"}`, "Run MCP tool github/search"},
		{"Permission request: unknown", "", "", "Permission request: unknown"},
	} {
		s := &webSession{name: "Thread", asks: threadAsks{all: []*interaction{{Interaction: agentapi.Interaction{
			Kind: agentapi.InteractionPermission, State: agentapi.InteractionPending, Title: tc.title, Detail: tc.detail, Command: tc.command,
		}}}}}
		title, body := noticeText(s, noticePermission, s.asks.summary())
		if title != "Thread: Needs permission" || body != tc.want {
			t.Errorf("%q: notice = %q / %q, want body %q", tc.command, title, body, tc.want)
		}
	}
}

// pushReceiver is a browser's side of a subscription: its keys, and the
// requests its push service received.
type pushReceiver struct {
	key  *ecdh.PrivateKey
	auth []byte
}

func newPushReceiver(t *testing.T) *pushReceiver {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	noErr(t, err)
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	return &pushReceiver{key: key, auth: auth}
}

func (r *pushReceiver) subscription(endpoint string) webpush.Subscription {
	return webpush.Subscription{Endpoint: endpoint, Keys: webpush.Keys{
		P256dh: base64.RawURLEncoding.EncodeToString(r.key.PublicKey().Bytes()),
		Auth:   base64.RawURLEncoding.EncodeToString(r.auth),
	}}
}

// decrypt opens an aes128gcm Web Push body (RFC 8291, RFC 8188).
func (r *pushReceiver) decrypt(t *testing.T, body []byte) []byte {
	t.Helper()
	if len(body) < 21 {
		t.Fatalf("push body of %d bytes", len(body))
	}
	salt, idLen := body[:16], int(body[20])
	_ = binary.BigEndian.Uint32(body[16:20])
	serverKey, ciphertext := body[21:21+idLen], body[21+idLen:]
	pub, err := ecdh.P256().NewPublicKey(serverKey)
	noErr(t, err)
	secret, err := r.key.ECDH(pub)
	noErr(t, err)
	info := append(append([]byte("WebPush: info\x00"), r.key.PublicKey().Bytes()...), serverKey...)
	ikm, err := hkdf.Key(sha256.New, secret, r.auth, string(info), 32)
	noErr(t, err)
	cek, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	nonce, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		t.Fatalf("decrypt push: %v", err)
	}
	end := bytes.LastIndexByte(plain, 2)
	if end < 0 || len(bytes.Trim(plain[end+1:], "\x00")) != 0 {
		t.Fatal("push record padding is malformed")
	}
	return plain[:end]
}

type pushRequest struct {
	path   string
	header http.Header
	body   []byte
}

// A transition is pushed, encrypted, to every subscribed browser with a short
// TTL and a per-Task topic; a subscription its push service reports gone is
// forgotten. The key file is owner-only.
func TestPushSendsEncryptedNoticeAndForgetsExpired(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	var mu sync.Mutex
	var got []pushRequest
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, pushRequest{path: r.URL.Path, header: r.Header.Clone(), body: body})
		mu.Unlock()
		if r.URL.Path == "/gone" {
			w.WriteHeader(http.StatusGone)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()
	m.push.client = srv.Client()
	public, err := m.push.publicKey()
	noErr(t, err)
	if again, _ := m.push.publicKey(); again != public {
		t.Fatal("the VAPID key changed on the second call")
	}
	if kept := savedRecord(t, m, m.push.path); !strings.Contains(kept, public) || strings.Contains(onDisk(t, m.store), public) {
		t.Fatal("the push keys are not saved, or are in clear on the disk")
	}
	live, gone := newPushReceiver(t), newPushReceiver(t)
	for _, sub := range []pushSubscription{
		{Subscription: live.subscription(srv.URL + "/live"), Subscriber: "https://uam.example"},
		{Subscription: gone.subscription(srv.URL + "/gone")},
	} {
		noErr(t, m.push.subscribe(t.Context(), sub))
	}
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitInteraction(agentapi.Interaction{ID: "p1", Kind: agentapi.InteractionPermission, Title: "Run shell command", Detail: "rm -rf build", Command: "rm -rf build", State: agentapi.InteractionPending})
	waitUntil(t, "the expired subscription to be forgotten", func() bool {
		m.push.mu.Lock()
		defer m.push.mu.Unlock()
		return len(m.push.file.Subscriptions) == 1
	})
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("push requests = %d, want 2", len(got))
	}
	req := got[0]
	if req.path != "/live" {
		req = got[1]
	}
	h := req.header
	if h.Get("TTL") != "1800" || h.Get("Urgency") != "high" || h.Get("Content-Encoding") != "aes128gcm" || len(h.Get("Topic")) != 32 ||
		!strings.HasPrefix(h.Get("Authorization"), "vapid t=") || !strings.HasSuffix(h.Get("Authorization"), "k="+public) {
		t.Fatalf("push headers: %v", h)
	}
	var payload map[string]any
	noErr(t, json.Unmarshal(live.decrypt(t, req.body), &payload))
	key, _ := payload["key"].(string)
	if !strings.HasPrefix(key, sum.ID+":permission:") {
		t.Fatalf("payload key = %q", key)
	}
	want := map[string]any{"title": "task: Needs permission", "body": "Run shell command: rm", "task": sum.ID, "kind": noticePermission, "key": key, "badge": float64(1)}
	if len(payload) != len(want) {
		t.Fatalf("payload = %v, want %v", payload, want)
	}
	for k, v := range want {
		if payload[k] != v {
			t.Fatalf("payload = %v, want %v", payload, want)
		}
	}
	data := savedRecord(t, m, m.push.path)
	if strings.Contains(data, "/gone") || !strings.Contains(data, "/live") {
		t.Fatalf("stored subscriptions: %s", data)
	}
	waitUntil(t, "the push to be counted", func() bool { return countOf(m, "notices_pushed") == 1 })
}

// notices_pushed counts notices a push service accepted, not attempts.
func TestPushSendReportsWhetherAnyServiceAccepted(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	var status atomic.Int32
	status.Store(http.StatusInternalServerError)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(int(status.Load()))
	}))
	defer srv.Close()
	m.push.client = srv.Client()
	if _, err := m.push.publicKey(); err != nil {
		t.Fatal(err)
	}
	payload := pushPayload{Title: "t: Finished", Task: "task", Kind: noticeFinished, Key: "k"}
	if m.push.send(t.Context(), payload) {
		t.Fatal("sent with no subscriptions")
	}
	noErr(t, m.push.subscribe(t.Context(), pushSubscription{Subscription: newPushReceiver(t).subscription(srv.URL + "/live")}))
	if m.push.send(t.Context(), payload) {
		t.Fatal("sent when the push service refused")
	}
	status.Store(http.StatusCreated)
	if !m.push.send(t.Context(), payload) {
		t.Fatal("not sent when the push service accepted")
	}
}

func TestPushRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/push", "")
	w := ts.do(http.MethodGet, "/api/push", "", auth)
	var key struct {
		PublicKey string `json:"public_key"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &key) != nil || len(decodePushKey(key.PublicKey)) != 65 {
		t.Fatalf("GET /api/push = %d %s", w.Code, w.Body)
	}
	r := newPushReceiver(t)
	good, _ := json.Marshal(r.subscription("https://push.example/send/abc"))
	for _, bad := range []webpush.Subscription{
		r.subscription("http://push.example/send/abc"),
		r.subscription("https://user@push.example/x"),
		{Endpoint: "https://push.example/x", Keys: webpush.Keys{P256dh: "AAAA", Auth: "AAAA"}},
	} {
		body, _ := json.Marshal(bad)
		if w := ts.do(http.MethodPost, "/api/push/subscribe", string(body), auth); w.Code != http.StatusBadRequest {
			t.Fatalf("subscribe %s = %d", body, w.Code)
		}
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/push/subscribe", string(good), auth, withHeader("Origin", "http://127.0.0.1:8260"))
	ts.m.push.mu.Lock()
	n := len(ts.m.push.file.Subscriptions)
	ts.m.push.mu.Unlock()
	if n != 1 {
		t.Fatalf("subscriptions = %d", n)
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/push/unsubscribe", `{"endpoint":"https://push.example/send/abc"}`, auth)
	ts.m.push.mu.Lock()
	n = len(ts.m.push.file.Subscriptions)
	ts.m.push.mu.Unlock()
	if n != 0 {
		t.Fatalf("subscriptions after unsubscribe = %d", n)
	}
}

func TestServiceWorkerIsRevalidated(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><title>app</title>")},
		"sw.js":      {Data: []byte("self.addEventListener('push', () => {})")},
	}})
	w := ts.do(http.MethodGet, "/sw.js", "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != noCache || !strings.Contains(w.Header().Get("Content-Type"), "javascript") ||
		w.Header().Get("Content-Security-Policy") != contentSecurity {
		t.Fatalf("GET /sw.js = %d %v", w.Code, w.Header())
	}
}

// A Task a visible page shows is not pushed (the service worker shows every
// push, so the decision is the service's); the notify event still reaches
// the pages, with the same key a push for it carries.
func TestNoPushForTheTaskOnScreen(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	var mu sync.Mutex
	var bodies [][]byte
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, body)
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()
	m.push.client = srv.Client()
	if _, err := m.push.publicKey(); err != nil {
		t.Fatal(err)
	}
	browser := newPushReceiver(t)
	noErr(t, m.push.subscribe(t.Context(), pushSubscription{Subscription: browser.subscription(srv.URL + "/live")}))
	pushes := func() [][]byte {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(bodies)
	}
	sum, conv := createSession(t, m, prov)
	sub, _, err := m.Subscribe(sum.ID)
	noErr(t, err)
	defer m.Unsubscribe(sub)
	m.notePage(sub, "page-1")
	m.SetViewing("page-1", sum.ID)
	frameKey := func() string {
		t.Helper()
		for {
			select {
			case raw := <-sub.Frames():
				if f := parseFrame(t, raw); f.event == "notify" {
					var key string
					decodeField(t, f, "key", &key)
					return key
				}
			case <-time.After(2 * time.Second):
				t.Fatal("no notify event")
			}
		}
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitInteraction(agentapi.Interaction{ID: "q1", Kind: agentapi.InteractionQuestion, Title: "Which?", State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: "Which?", Choices: []string{"x", "y"}}}})
	if key := frameKey(); !strings.HasPrefix(key, sum.ID+":question:") {
		t.Fatalf("notify key = %q", key)
	}
	time.Sleep(200 * time.Millisecond)
	if n := len(pushes()); n != 0 {
		t.Fatalf("pushes while the Task is on screen = %d, want 0", n)
	}
	// The page went to the background: the next notice is pushed.
	m.SetViewing("page-1", "")
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"x"}}}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	key := frameKey()
	waitUntil(t, "a push", func() bool { return len(pushes()) == 1 })
	var payload pushPayload
	noErr(t, json.Unmarshal(browser.decrypt(t, pushes()[0]), &payload))
	if payload.Key != key || payload.Kind != noticeFinished {
		t.Fatalf("push key %q kind %q, notify key %q", payload.Key, payload.Kind, key)
	}
}

func TestViewingRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sub, _, err := ts.m.Subscribe("")
	noErr(t, err)
	defer ts.m.Unsubscribe(sub)
	ts.m.notePage(sub, "page-1")
	for _, bad := range []string{`{"page":"","task":"x"}`, `{"page":"` + strings.Repeat("a", 65) + `","task":"x"}`, `{"page":"a b","task":"x"}`} {
		if w := ts.do(http.MethodPost, "/api/viewing", bad, auth); w.Code != http.StatusBadRequest {
			t.Fatalf("POST /api/viewing %s = %d", bad, w.Code)
		}
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/viewing", `{"page":"page-1","task":"t1"}`, auth)
	ts.m.mu.Lock()
	on := ts.m.onScreenLocked("t1")
	ts.m.mu.Unlock()
	if !on {
		t.Fatal("t1 is not on screen after the page said so")
	}
	ts.m.Unsubscribe(sub)
	ts.m.mu.Lock()
	on = ts.m.onScreenLocked("t1")
	ts.m.mu.Unlock()
	if on {
		t.Fatal("t1 still on screen after its page's stream closed")
	}
}

// Copilot's own ask_user form (no source) with one field reads as its
// question in Needs you; a server's form reads as its message.
func TestAskOfAskUserFormNamesItsQuestion(t *testing.T) {
	form := func(source string, fields int) agentapi.Interaction {
		ix := agentapi.Interaction{Kind: agentapi.InteractionQuestion, Title: "Question from Copilot", Detail: "The theme needs a colour.",
			Elicitation: &agentapi.Elicitation{Mode: agentapi.ElicitationForm, Source: source}}
		for range fields {
			ix.Questions = append(ix.Questions, agentapi.Question{Text: "Which colour?"})
		}
		return ix
	}
	if got := askOf(form("", 1)).Title; got != "Which colour?" {
		t.Fatalf("ask_user form = %q", got)
	}
	if got := askOf(form("", 2)).Title; got != "The theme needs a colour." {
		t.Fatalf("ask_user form with two fields = %q", got)
	}
	if got := askOf(form("github", 1)).Title; got != "The theme needs a colour." {
		t.Fatalf("server form = %q", got)
	}
}
