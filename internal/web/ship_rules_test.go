package web

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// Ship has a switch, off by default: off, no Thread can ship and the refusal
// names the switch; a Ship that runs goes on when it goes off, and can still
// be stopped. The switch is kept across a restart.
func TestShipSwitch(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	patch := func(body string, code int) {
		t.Helper()
		h.ts.want(t, code, http.MethodPatch, "/api/settings", body, withCookie(h.ts))
	}
	patch(`{"ship":false}`, http.StatusOK)
	path := "/api/sessions/" + h.id + "/ship"
	if sum := summaryOf(t, h.m, h.id); sum.ShipBase != "" {
		t.Fatalf("off: ship base = %q", sum.ShipBase)
	}
	if body := h.ts.want(t, http.StatusConflict, http.MethodPost, path, `{"merge":true}`, withCookie(h.ts)).Body.String(); !strings.Contains(body, "Turn on Ship under Settings › Threads › Pipelines & reviews") {
		t.Fatalf("off: %s", body)
	}
	patch(`{"ship":null}`, http.StatusBadRequest)
	sub, _, err := h.m.Subscribe("")
	noErr(t, err)
	defer h.m.Unsubscribe(sub)
	patch(`{"ship":true}`, http.StatusOK)
	// The open pages learn that the Thread can ship now.
	if sum := nextSession(t, sub); sum.ID != h.id || sum.ShipBase != "main" {
		t.Fatalf("on: %s ships into %q", sum.ID, sum.ShipBase)
	}
	h.set(func(h *shipHost) { h.checks = "running" })
	h.ship(true)
	patch(`{"ship":false}`, http.StatusOK)
	h.openRequest()
	h.want(shipChecks, "")
	if sum := summaryOf(t, h.m, h.id); sum.ShipBase != "" {
		t.Fatalf("off again: ship base = %q", sum.ShipBase)
	}
	h.ts.want(t, http.StatusOK, http.MethodPost, path+"/stop", "", withCookie(h.ts))
	if v := h.view(); v != (ShipView{}) {
		t.Fatalf("after Stop shipping = %+v", v)
	}
	patch(`{"ship":true}`, http.StatusOK)
	st := h.m.store
	noErr(t, h.m.Shutdown(context.Background()))
	if m := startManager(t, st, agenttest.NewProvider("fake", allCaps)); !m.Settings().Ship {
		t.Fatal("the switch was not kept")
	}
}

// A turn that ends has the loop read the running Ships at once.
func TestShipLoopWakesAtATurnsEnd(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
	h.push("work.txt", "work\n")
	h.ship(true)
	h.m.review.first, h.m.review.every = 1<<40, 1<<40
	h.m.wg.Add(1)
	go h.m.supervise("test loop", h.m.githubLoop)
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	h.conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the request to be read", func() bool { return h.ran("pr view 12") > 0 })
}
