package copilot

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// openLimited opens a Thread on model, whose account has Fusion, astra, luna
// and sol and which has two custom models.
func openLimited(t *testing.T, model string, hidden ...string) webHarness {
	t.Helper()
	fc := &fakeClient{}
	for _, id := range []string{fusionModel, "sol", "luna", "astra"} {
		fc.models = append(fc.models, rpc.Model{ID: id, Name: id})
	}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	p.Configure(agentapi.ProviderSettings{CustomModels: testCustom, HiddenModels: map[string][]string{agentapi.ProviderCopilot: hidden, "other": {"sol"}}})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	sink := &recSink{}
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Model: model, Events: sink})
	mustOK(t, err)
	h := webHarness{p: p, fc: fc, fs: fc.sessions[0], conv: conv, sink: sink}
	h.fs.current.ModelID = &model
	return h
}

// lists are the model lists and the model switches the session got, in order.
func (h webHarness) lists() []string {
	h.fs.mu.Lock()
	defer h.fs.mu.Unlock()
	var out []string
	for _, call := range h.fs.toolCalls {
		if strings.HasPrefix(call, "allow ") || strings.HasPrefix(call, "model ") {
			out = append(out, call)
		}
	}
	return out
}

func (h webHarness) wantLists(t *testing.T, what string, want ...string) {
	t.Helper()
	if got := h.lists(); !slices.Equal(got, want) {
		t.Fatalf("%s: lists = %q, want %q", what, got, want)
	}
	h.fs.mu.Lock()
	h.fs.toolCalls = nil
	h.fs.mu.Unlock()
}

// say sends a message and ends its turn.
func (h webHarness) say(t *testing.T) {
	t.Helper()
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "go"}))
	h.fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
}

// Before a message the session gets the visible models, and only when they
// changed. No hidden model, or a hidden one the account does not have, needs
// no list, and Fusion is on none.
func TestHiddenModelsAreLeftOutOfTheSession(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "gone")
	h.say(t)
	h.wantLists(t, "nothing to hide")
	h.p.SetHiddenModels([]string{"astra", testCustom[0].SelectionID()})
	h.say(t)
	want := []string{"luna", "sol"}
	for _, m := range testCustom[1:] {
		want = append(want, m.SelectionID())
	}
	slices.Sort(want)
	h.wantLists(t, "astra and a custom model hidden", fmt.Sprintf("allow %q", want))
	h.say(t)
	h.wantLists(t, "nothing changed")
	h.p.SetHiddenModels(nil)
	h.say(t)
	h.wantLists(t, "shown again", `allow []`)
}

// The CLI refuses a list with a custom model the session does not have.
func TestModelListLeavesOutACustomModelAddedLater(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels([]agentapi.CustomModel{{Name: "new", ModelID: "m", BaseURL: "https://llm.example/v1", APIKey: "k"}})
	h.say(t)
	h.wantLists(t, "a custom model added after the open", `allow ["luna" "sol"]`)
}

// A Thread keeps its own hidden model, and a model it changes to is on the
// list before the change: the CLI would take another one instead.
func TestModelListHasTheThreadsOwnModels(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "luna", "luna", "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "the Thread's hidden model", `allow ["luna" "sol"]`)
	mustOK(t, h.conv.SetModel(context.Background(), "astra", "", "default"))
	h.wantLists(t, "a change to a hidden model", `allow ["astra" "luna" "sol"]`, "model astra")
	h.say(t)
	h.wantLists(t, "after the change", `allow ["astra" "sol"]`)
}

// The CLI would replace Fusion's choices with the first model of a list.
func TestFusionHasNoModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, fusionModel, "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "a Thread on Fusion")
	mustOK(t, h.conv.SetModel(context.Background(), "sol", "", "default"))
	h.wantLists(t, "from Fusion", "model sol")
	h.say(t)
	h.wantLists(t, "on another model", `allow ["luna" "sol"]`)
	mustOK(t, h.conv.SetModel(context.Background(), fusionModel, "", "default"))
	h.wantLists(t, "back to Fusion", `allow []`, "model auto")
}

// The reviewer of Assisted is on the list before it reviews.
func TestModelListHasTheReviewerOfAssisted(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "luna")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "Safe", `allow ["astra" "sol"]`)
	assisted := h.conv.(agentapi.AssistedPermissionSetter)
	mustOK(t, assisted.SetAssistedPermissions(context.Background(), "luna"))
	h.wantLists(t, "Assisted", `allow ["astra" "luna" "sol"]`)
	h.say(t)
	h.wantLists(t, "a message in Assisted")
	mustOK(t, assisted.SetAssistedPermissions(context.Background(), ""))
	h.say(t)
	h.wantLists(t, "Safe again", `allow ["astra" "sol"]`)
}

// A list the CLI does not take does not stop the message. The conversation
// says it once, and the next message tries again.
func TestRefusedModelListIsToldOnce(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	h.fs.allowErr = errors.New("no such method")
	h.say(t)
	h.say(t)
	h.wantLists(t, "refused", `allow ["luna" "sol"]`, `allow ["luna" "sol"]`)
	told := 0
	for _, n := range notices(h.sink.all()) {
		if strings.Contains(n, "can use a hidden model: no such method") {
			told++
		}
	}
	if told != 1 || len(h.fs.sent) != 2 {
		t.Fatalf("told %d times, sent %q; notices %q", told, h.fs.sent, notices(h.sink.all()))
	}
	h.fs.mu.Lock()
	h.fs.allowErr = nil
	h.fs.mu.Unlock()
	h.say(t)
	h.say(t)
	h.wantLists(t, "accepted", `allow ["luna" "sol"]`)
}
