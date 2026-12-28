package copilot

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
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

// lists are the model lists, the model switches and the permission modes the
// session got, in order.
func (h webHarness) lists() []string {
	h.fs.mu.Lock()
	defer h.fs.mu.Unlock()
	var out []string
	for _, call := range h.fs.toolCalls {
		if strings.HasPrefix(call, "allow ") || strings.HasPrefix(call, "model ") || strings.HasPrefix(call, "mode ") {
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
// list before the change: the CLI would take another one instead. The model
// it leaves goes from the list at once, also after a refused change.
func TestModelListHasTheThreadsOwnModels(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "luna", "luna", "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "the Thread's hidden model", `allow ["luna" "sol"]`)
	mustOK(t, h.conv.SetModel(context.Background(), "astra", "", "default"))
	h.wantLists(t, "a change to a hidden model", `allow ["astra" "luna" "sol"]`, "model astra", `allow ["astra" "sol"]`)
	h.say(t)
	h.wantLists(t, "after the change")
	h.fs.modelErr = &copilot.RPCError{Code: -32603, Message: "no"}
	if err := h.conv.SetModel(context.Background(), "luna", "", "default"); err == nil {
		t.Fatal("the refused change succeeded")
	}
	h.wantLists(t, "a refused change", `allow ["astra" "luna" "sol"]`, `allow ["astra" "sol"]`)
}

// The CLI would replace Fusion's choices with the first model of a list.
func TestFusionHasNoModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, fusionModel, "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "a Thread on Fusion")
	mustOK(t, h.conv.SetModel(context.Background(), "sol", "", "default"))
	h.wantLists(t, "from Fusion", "model sol", `allow ["luna" "sol"]`)
	mustOK(t, h.conv.SetModel(context.Background(), fusionModel, "", "default"))
	h.wantLists(t, "back to Fusion", `allow []`, "model auto")
}

// The CLI goes to Fusion itself when the owner accepts it after a rate limit.
func TestFusionAfterARateLimitHasNoModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "before the limit", `allow ["luna" "sol"]`)
	previous := ""
	for _, tc := range []struct {
		answer string
		want   []string
	}{{"No", nil}, {"Yes", []string{`allow []`}}} {
		done := autoAsync(autoHandler(t, h), copilot.AutoModeSwitchRequest{}, "s-1")
		waitFor(t, "the offer", func() bool {
			q := h.sink.question()
			return q != nil && q.State == agentapi.InteractionPending && q.ID != previous
		})
		previous = h.sink.question().ID
		mustOK(t, h.conv.Respond(context.Background(), previous, agentapi.Answer{Answers: [][]string{{tc.answer}}}))
		<-done
		h.wantLists(t, tc.answer, tc.want...)
	}
}

// The reviewer of Assisted is on the list from before it reviews until it
// does no more.
func TestModelListHasTheReviewerOfAssisted(t *testing.T) {
	t.Parallel()
	const without, with = `allow ["astra" "sol"]`, `allow ["astra" "luna" "sol"]`
	ctx := context.Background()
	open := func(t *testing.T) (webHarness, agentapi.AssistedPermissionSetter) {
		h := openLimited(t, "sol", "luna")
		h.p.SetCustomModels(nil)
		h.say(t)
		h.wantLists(t, "Safe", without)
		return h, h.conv.(agentapi.AssistedPermissionSetter)
	}
	lost := func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
		return nil, errors.New("connection lost")
	}
	t.Run("on and off", func(t *testing.T) {
		h, assisted := open(t)
		mustOK(t, assisted.SetAssistedPermissions(ctx, "luna"))
		h.wantLists(t, "Assisted", with, "mode assisted")
		h.say(t)
		h.wantLists(t, "a message in Assisted")
		mustOK(t, assisted.SetAssistedPermissions(ctx, ""))
		h.wantLists(t, "Safe again", "mode manual", without)
	})
	t.Run("refused", func(t *testing.T) {
		h, assisted := open(t)
		h.fs.permMode = func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
			return &rpc.PermissionsSetModeResult{Mode: rpc.PermissionModeManual, Success: true}, nil
		}
		if err := assisted.SetAssistedPermissions(ctx, "luna"); !errors.Is(err, agentapi.ErrUnsupported) {
			t.Fatalf("error = %v", err)
		}
		h.wantLists(t, "refused", with, "mode assisted", without)
	})
	t.Run("a lost answer to on", func(t *testing.T) {
		h, assisted := open(t)
		h.fs.permMode = lost
		if err := assisted.SetAssistedPermissions(ctx, "luna"); err == nil {
			t.Fatal("no error")
		}
		h.say(t)
		if on, err := assisted.AssistedPermissionsOn(ctx); err != nil || !on {
			t.Fatalf("on = %t, %v", on, err)
		}
		h.say(t)
		h.wantLists(t, "the reviewer stays", with, "mode assisted")
	})
	t.Run("a lost change to on", func(t *testing.T) {
		h, assisted := open(t)
		h.fs.permMode = lost
		h.fs.getMode = func() (*rpc.PermissionsGetModeResult, error) {
			return &rpc.PermissionsGetModeResult{Mode: rpc.PermissionModeManual}, nil
		}
		if err := assisted.SetAssistedPermissions(ctx, "luna"); err == nil {
			t.Fatal("no error")
		}
		if on, err := assisted.AssistedPermissionsOn(ctx); err != nil || on {
			t.Fatalf("on = %t, %v", on, err)
		}
		h.wantLists(t, "the reviewer goes", with, "mode assisted", without)
	})
}

// A steer can start a turn, so it brings the list too.
func TestSteerBringsTheModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol")
	h.p.SetCustomModels(nil)
	h.p.SetHiddenModels([]string{"astra"})
	mustOK(t, h.conv.(*conversation).Steer(context.Background(), agentapi.Prompt{Text: "go"}))
	h.wantLists(t, "a steer", `allow ["luna" "sol"]`)
}

// The list follows the models of the account: after a restart of the CLI or
// another sign-in they can be others.
func TestModelListFollowsTheAccount(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "new")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "the account does not have it")
	h.fc.mu.Lock()
	h.fc.models = append(h.fc.models, rpc.Model{ID: "new", Name: "new"})
	h.fc.mu.Unlock()
	h.say(t)
	h.wantLists(t, "the account has it", `allow ["astra" "luna" "sol"]`)
}

// A list the CLI does not take does not stop a message. The conversation
// says it once, and the next message tries again, also with the old list:
// the CLI can have taken the new one. A change that needs another list fails
// before it: with the old one the CLI would take another model.
func TestRefusedModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	refuse := func(err error) {
		h.fs.mu.Lock()
		defer h.fs.mu.Unlock()
		h.fs.allowErr = err
	}
	refuse(errors.New("no such method"))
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
	mustOK(t, h.conv.SetModel(context.Background(), "luna", "", "default"))
	mustOK(t, h.conv.SetModel(context.Background(), "sol", "", "default"))
	refuse(nil)
	h.fs.mu.Lock()
	h.fs.toolCalls = nil
	h.fs.mu.Unlock()
	h.say(t)
	h.say(t)
	h.wantLists(t, "accepted", `allow ["luna" "sol"]`)

	refuse(errors.New("lost"))
	h.p.SetHiddenModels(nil)
	h.say(t)
	if err := h.conv.SetModel(context.Background(), "astra", "", "default"); err == nil {
		t.Fatal("changed the model without the list for it")
	}
	if err := h.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(context.Background(), "astra"); err == nil {
		t.Fatal("turned Assisted on without the list for its reviewer")
	}
	refuse(nil)
	h.p.SetHiddenModels([]string{"astra"})
	h.wantLists(t, "lost", `allow []`, `allow []`, `allow []`)
	if on, err := h.conv.(agentapi.AssistedPermissionSetter).AssistedPermissionsOn(context.Background()); on || err != nil {
		t.Fatalf("on = %t, %v", on, err)
	}
	h.wantLists(t, "the old list again", `allow ["luna" "sol"]`)
}
