package web

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// The notices of a Thread also go to the owner's web address, once each,
// with its title, state and address and nothing of the conversation, also
// while a page shows the Thread. A failure is a line on the Health page, and
// neither it nor the report nor the state file has the address.
func TestAlertsRoute(t *testing.T) {
	t.Parallel()
	const secret = "synthetic-topic-0002"
	var status atomic.Int32
	status.Store(http.StatusOK)
	arrived := make(chan string, 10)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.WriteHeader(int(status.Load()))
		arrived <- string(body)
	}))
	defer target.Close()

	ts := newTestServer(t, ServerConfig{})
	ts.m.setOwnAPI("127.0.0.1:8260", []string{"https://uam.example.com"})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	turn := func(prompt string, end agentapi.TurnState) {
		t.Helper()
		mustSubmit(t, ts.m, sum.ID, prompt, mustUUID(t), ModeSend, SubmissionAccepted)
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitTurn(end, "the model is gone")
	}
	health := func() (HealthCheck, bool) {
		t.Helper()
		var h Health
		noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/health", "", auth).Body.Bytes(), &h))
		for _, c := range h.Checks {
			if c.Name == "Alerts" {
				return c, true
			}
		}
		return HealthCheck{}, false
	}

	turn("private words before", agentapi.TurnCompleted)
	if _, listed := health(); listed {
		t.Fatal("the Health page names alerts that are off")
	}
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/alerts", "")
	w := ts.want(t, http.StatusOK, http.MethodPatch, "/api/alerts", `{"on":true,"url":"`+target.URL+"/"+secret+`","notices":["finished","failed"]}`, auth)
	if strings.Contains(w.Body.String(), secret) {
		t.Fatalf("the answer has the address: %s", w.Body)
	}
	sub, _, err := ts.m.Subscribe(sum.ID)
	noErr(t, err)
	defer ts.m.Unsubscribe(sub)
	ts.m.notePage(sub, "page")
	ts.m.SetViewing("page", sum.ID)

	turn("private words", agentapi.TurnCompleted)
	var got map[string]string
	noErr(t, json.Unmarshal([]byte(<-arrived), &got))
	if !strings.HasPrefix(got["key"], sum.ID+":finished:") || got["title"] != "task" || got["state"] != "Finished" || got["url"] != "https://uam.example.com/#task="+sum.ID || len(got) != 5 {
		t.Fatalf("alert = %v", got)
	}
	waitUntil(t, "the alert on the Health page", func() bool { c, _ := health(); return strings.HasPrefix(c.Text, "Last alert: ") })

	status.Store(http.StatusForbidden)
	turn("private words", agentapi.TurnFailed)
	if body := <-arrived; !strings.Contains(body, `"state":"Error"`) || strings.Contains(body, "private") || strings.Contains(body, "model is gone") {
		t.Fatalf("alert = %s", body)
	}
	waitUntil(t, "the failure on the Health page", func() bool { c, _ := health(); return c.State == healthLook })
	c, _ := health()
	if !strings.HasSuffix(c.Text, " was not sent. The address answered with error 403.") || c.Page != "alerts" || c.Detail != strings.TrimPrefix(target.URL, "http://") {
		t.Fatalf("health = %+v", c)
	}
	if n := len(arrived); n != 0 {
		t.Fatalf("%d more alerts", n)
	}
	report := ts.want(t, http.StatusOK, http.MethodGet, "/api/health/report", "", auth).Body.String()
	if !strings.Contains(report, "The address answered with error 403.") || strings.Contains(report, secret) || strings.Contains(report, c.Detail) {
		t.Fatalf("report = %s", report)
	}
	for _, body := range []string{report, ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", auth).Body.String()} {
		if strings.Contains(body, secret) {
			t.Fatal("an answer has the address")
		}
	}
	if data, err := os.ReadFile(ts.m.store.Path()); err != nil || strings.Contains(string(data), secret) || !strings.Contains(string(data), `"skip": [`) {
		t.Fatalf("state file with the address, or without the settings: %v", err)
	}
	if d, err := ts.m.Summary(sum.ID); err != nil || d.State != StateFailed || d.StateDetail != "the model is gone" {
		t.Fatalf("the Thread after a failed alert = %s %q, %v", d.State, d.StateDetail, err)
	}
}

// A stop of the service ends a test that waits for its address.
func TestAlertTestEndsWithTheService(t *testing.T) {
	arrived := make(chan struct{})
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(arrived)
		<-r.Context().Done()
	}))
	defer target.Close()
	dir, done, _ := serveDaemon(t, DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}, Version: "test"})
	st, _ := ReadRunning(dir)
	token, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	var cookies []*http.Cookie
	send := func(method, path, body string) (int, error) {
		req, err := http.NewRequest(method, st.URL()+path, strings.NewReader(body))
		noErr(t, err)
		req.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		if err != nil {
			return 0, err
		}
		defer func() { _ = resp.Body.Close() }()
		if len(cookies) == 0 {
			cookies = resp.Cookies()
		}
		return resp.StatusCode, nil
	}
	if code, err := send(http.MethodPost, "api/login", `{"token":"`+token+`"}`); err != nil || code != http.StatusNoContent {
		t.Fatalf("sign-in = %d, %v", code, err)
	}
	if code, err := send(http.MethodPatch, "api/alerts", `{"url":"`+target.URL+`/x"}`); err != nil || code != http.StatusOK {
		t.Fatalf("address = %d, %v", code, err)
	}
	answered := make(chan int, 1)
	go func() {
		code, _ := send(http.MethodPost, "api/alerts/test", "{}")
		answered <- code
	}()
	<-arrived
	at := time.Now()
	noErr(t, stopDaemon(t, dir, done))
	// On its own the alert would wait for its limit.
	if took := time.Since(at); took > 15*time.Second {
		t.Errorf("the stop took %v", took)
	}
	if code := <-answered; code != http.StatusServiceUnavailable {
		t.Errorf("the ended test answered %d", code)
	}
}

// Without its key the saved address cannot be used: Health asks for a look
// before any alert fails, and has nothing to say once alerts are off.
func TestHealthNamesAnUnusableAlertAddress(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/alerts", `{"on":true,"url":"https://alerts.example.invalid/x"}`, auth)
	if got := ts.m.checkAlerts(); len(got) != 1 || got[0].State != healthOK || got[0].Detail != "alerts.example.invalid" {
		t.Fatalf("a usable address = %+v", got)
	}
	noErr(t, os.Remove(filepath.Join(filepath.Dir(ts.m.store.Path()), "byom.key")))
	got := ts.m.checkAlerts()
	if len(got) != 1 || got[0].State != healthLook || got[0].Text != "The saved address cannot be used. Enter it again." || got[0].Page != "alerts" {
		t.Fatalf("an address without its key = %+v", got)
	}
	if w := ts.want(t, http.StatusOK, http.MethodPatch, "/api/alerts", `{"on":false}`, auth); !strings.Contains(w.Body.String(), `"error"`) {
		t.Fatalf("off = %s", w.Body)
	}
	if got := ts.m.checkAlerts(); len(got) != 0 {
		t.Fatalf("alerts that are off = %+v", got)
	}
}
