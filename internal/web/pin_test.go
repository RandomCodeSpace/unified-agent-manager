package web

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// Pin and Unpin set the flag through their routes without counting as
// activity; a settled Thread cannot be pinned.
func TestPinAndUnpinThroughTheRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := createSession(t, ts.m, ts.prov)
	post := func(path string) (int, string) {
		w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+path, "", withCookie(ts))
		return w.Code, w.Body.String()
	}
	if code, body := post("/pin"); code != http.StatusOK || !strings.Contains(body, `"pinned":true`) {
		t.Fatalf("pin = %d %s", code, body)
	}
	if got := mustSummary(t, ts.m, sum.ID); !got.Pinned || !got.UpdatedAt.Equal(sum.UpdatedAt) {
		t.Fatalf("pinned = %+v, updated_at was %s", got, sum.UpdatedAt)
	}
	if code, body := post("/unpin"); code != http.StatusOK || strings.Contains(body, `"pinned"`) {
		t.Fatalf("unpin = %d %s", code, body)
	}
	if w := ts.do(http.MethodPost, "/api/sessions/missing/pin", "", withCookie(ts)); w.Code != http.StatusNotFound {
		t.Fatalf("pin an unknown thread = %d", w.Code)
	}
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	if code, body := post("/pin"); code != http.StatusConflict || !strings.Contains(body, "reopen it first") {
		t.Fatalf("pin a settled thread = %d %s", code, body)
	}
}

// Settling a pinned Thread by hand unpins it, Reopen does not pin it again,
// and the flag survives a restart.
func TestSettleUnpinsAndPinSurvivesRestart(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	kept, _ := createSession(t, m, prov)
	settled, _ := createSession(t, m, prov)
	for _, id := range []string{kept.ID, settled.ID} {
		if _, err := m.Pin(id); err != nil {
			t.Fatal(err)
		}
	}
	if s, err := m.Settle(settled.ID); err != nil || s.Pinned {
		t.Fatalf("settle a pinned thread = %+v, %v", s, err)
	}
	if s, err := m.Reopen(settled.ID); err != nil || s.Pinned {
		t.Fatalf("reopen = %+v, %v", s, err)
	}
	if rec, _ := loadRecord(t, st, "fake", kept.ID); !rec.Web.Pinned {
		t.Fatalf("stored = %+v", rec.Web)
	}
	noErr(t, m.Shutdown(context.Background()))

	prov2 := agenttest.NewProvider("fake", allCaps)
	for _, s := range []SessionSummary{kept, settled} {
		prov2.AddConversation(s.ConversationID, nil)
	}
	m2 := startManager(t, st, prov2)
	if s := detail(t, m2, kept.ID); !s.Pinned {
		t.Fatalf("pinned after restart = %+v", s.SessionSummary)
	}
	if s := detail(t, m2, settled.ID); s.Pinned {
		t.Fatalf("settled then reopened after restart = %+v", s.SessionSummary)
	}
}

// Neither sweep, the quiet week nor merged work, settles a pinned Thread.
func TestAutoSettleSparesAPinnedThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Pin(sum.ID); err != nil {
		t.Fatal(err)
	}
	setNow(m, mustSummary(t, m, sum.ID).UpdatedAt.Add(autoSettleAfter))
	m.mu.Lock()
	due := m.autoSettleableLocked(m.sessions[sum.ID])
	unattended := m.unattendedLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	if due || unattended {
		t.Fatalf("a pinned thread is due to a sweep: quiet week %v, merged work %v", due, unattended)
	}
	m.autoSettle()
	if got := mustSummary(t, m, sum.ID); got.Stage != StageActive || !got.Pinned {
		t.Fatalf("pinned after a quiet week = %+v", got)
	}
	if _, err := m.Unpin(sum.ID); err != nil {
		t.Fatal(err)
	}
	m.autoSettle()
	if got := mustSummary(t, m, sum.ID); got.Stage != StageSettled {
		t.Fatalf("unpinned after a quiet week = %+v", got)
	}
}
