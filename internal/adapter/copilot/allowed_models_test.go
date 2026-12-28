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
	if model != "" {
		h.fs.current.ModelID = &model
	}
	h.fs.beforeReturn = func(string) {
		h.fs.mu.Lock()
		defer h.fs.mu.Unlock()
		h.fs.toolCalls = append(h.fs.toolCalls, "send")
	}
	return h
}

// lists are the model lists, the model switches, the permission modes and the
// messages the session got, in order.
func (h webHarness) lists() []string {
	h.fs.mu.Lock()
	defer h.fs.mu.Unlock()
	var out []string
	for _, call := range h.fs.toolCalls {
		if strings.HasPrefix(call, "allow ") || strings.HasPrefix(call, "model ") || strings.HasPrefix(call, "mode ") || call == "send" {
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

// refuseLists makes the CLI answer the lists with err.
func (h webHarness) refuseLists(err error) {
	h.fs.mu.Lock()
	defer h.fs.mu.Unlock()
	h.fs.allowErr = err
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
	h.wantLists(t, "nothing to hide", "send")
	h.p.SetHiddenModels([]string{"astra", testCustom[0].SelectionID()})
	h.say(t)
	want := []string{"luna", "sol"}
	for _, m := range testCustom[1:] {
		want = append(want, m.SelectionID())
	}
	slices.Sort(want)
	h.wantLists(t, "astra and a custom model hidden", fmt.Sprintf("allow %q", want), "send")
	h.say(t)
	h.wantLists(t, "nothing changed", "send")
	h.p.SetHiddenModels(nil)
	h.say(t)
	h.wantLists(t, "shown again", "allow all", "send")
}

// The CLI refuses a list with a custom model the session does not have.
func TestModelListLeavesOutACustomModelAddedLater(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels([]agentapi.CustomModel{{Name: "new", ModelID: "m", BaseURL: "https://llm.example/v1", APIKey: "k"}})
	h.say(t)
	h.wantLists(t, "a custom model added after the open", `allow ["luna" "sol"]`, "send")
}

// A Thread keeps its own hidden model, and a model it changes to is on the
// list before the change: the CLI would take another one instead. The model
// it leaves goes from the list at once, also after a refused change.
func TestModelListHasTheThreadsOwnModels(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "luna", "luna", "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "the Thread's hidden model", `allow ["luna" "sol"]`, "send")
	mustOK(t, h.conv.SetModel(context.Background(), "astra", "", "default"))
	h.wantLists(t, "a change to a hidden model", `allow ["astra" "luna" "sol"]`, "model astra", `allow ["astra" "sol"]`)
	h.say(t)
	h.wantLists(t, "after the change", "send")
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
	h.wantLists(t, "a Thread on Fusion", "send")
	mustOK(t, h.conv.SetModel(context.Background(), "sol", "", "default"))
	h.wantLists(t, "from Fusion", "model sol", `allow ["luna" "sol"]`)
	mustOK(t, h.conv.SetModel(context.Background(), fusionModel, "", "default"))
	h.wantLists(t, "back to Fusion", "allow all", "model auto")
}

// The CLI goes to Fusion itself when the owner accepts it after a rate limit.
// With a list it would replace Fusion's choices, so a list that stays keeps
// the Thread on its model.
func TestFusionAfterARateLimitHasNoModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "before the limit", `allow ["luna" "sol"]`, "send")
	previous := ""
	for _, tc := range []struct {
		answer   string
		allowErr error
		want     copilot.AutoModeSwitchResponse
		lists    []string
	}{
		{"No", nil, rpc.AutoModeSwitchResponseNo, nil},
		{"Yes", errors.New("lost"), rpc.AutoModeSwitchResponseNo, []string{"allow all"}},
		{"Yes", nil, rpc.AutoModeSwitchResponseYes, []string{"allow all"}},
	} {
		h.refuseLists(tc.allowErr)
		done := autoAsync(autoHandler(t, h), copilot.AutoModeSwitchRequest{}, "s-1")
		waitFor(t, "the offer", func() bool {
			q := h.sink.question()
			return q != nil && q.State == agentapi.InteractionPending && q.ID != previous
		})
		previous = h.sink.question().ID
		mustOK(t, h.conv.Respond(context.Background(), previous, agentapi.Answer{Answers: [][]string{{tc.answer}}}))
		if got := <-done; got.response != tc.want || got.err != nil {
			t.Fatalf("%s with error %v = %+v, want %s", tc.answer, tc.allowErr, got, tc.want)
		}
		h.wantLists(t, tc.answer, tc.lists...)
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
		h.wantLists(t, "Safe", without, "send")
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
		h.wantLists(t, "a message in Assisted", "send")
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
		h.wantLists(t, "the reviewer stays", with, "mode assisted", "send", "send")
		if got := h.conv.(*conversation).assistedModel; got != "luna" {
			t.Fatalf("the reviewer of a request is %q, want luna", got)
		}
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
	h.wantLists(t, "a steer", `allow ["luna" "sol"]`, "send")
}

// The list follows the models of the account: after a restart of the CLI or
// another sign-in they can be others.
func TestModelListFollowsTheAccount(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "new")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "the account does not have it", "send")
	h.fc.mu.Lock()
	h.fc.models = append(h.fc.models, rpc.Model{ID: "new", Name: "new"})
	h.fc.mu.Unlock()
	h.say(t)
	h.wantLists(t, "the account has it", `allow ["astra" "luna" "sol"]`, "send")
}

// A Thread that chose no model has none before its first message. The CLI
// takes one for it then, and the subagents of that message need the list too.
func TestModelListIsThereForTheFirstMessage(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "", "luna")
	h.p.SetCustomModels(nil)
	h.say(t)
	h.wantLists(t, "no model chosen", `allow ["astra" "sol"]`, "send")
}

// A list the CLI does not take does not stop a message. The conversation
// says it once, and the next message tries again. A CLI that answered with an
// error has no list, so the model can change as before.
func TestRefusedModelList(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	h.refuseLists(&copilot.RPCError{Code: -32601, Message: "no such method"})
	h.say(t)
	h.say(t)
	h.wantLists(t, "refused", `allow ["luna" "sol"]`, "send", `allow ["luna" "sol"]`, "send")
	told := func() (n int) {
		for _, text := range notices(h.sink.all()) {
			if strings.Contains(text, "did not update the list") && strings.Contains(text, "no such method") {
				n++
			}
		}
		return n
	}
	waitFor(t, "the notice", func() bool { return told() > 0 })
	mustOK(t, h.conv.SetModel(context.Background(), "luna", "", "default"))
	h.refuseLists(nil)
	h.wantLists(t, "a change of the model", `allow ["luna" "sol"]`, "model luna", `allow ["luna" "sol"]`)
	h.say(t)
	h.say(t)
	h.wantLists(t, "accepted", `allow ["luna" "sol"]`, "send", "send")
	if n := told(); n != 1 {
		t.Fatalf("told %d times; notices %q", n, notices(h.sink.all()))
	}
}

// A list whose answer was lost can apply. A change that needs another one
// fails before it: the CLI would take another model. The next list is sent
// also when it is the last one again.
func TestLostModelListStopsAChange(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for name, first := range map[string]bool{"the first list": true, "a later list": false} {
		t.Run(name, func(t *testing.T) {
			h := openLimited(t, "sol", "astra")
			h.p.SetCustomModels(nil)
			if !first {
				h.say(t)
			}
			h.refuseLists(errors.New("lost"))
			h.p.SetHiddenModels([]string{"luna"})
			h.say(t)
			h.refuseLists(&copilot.RPCError{Code: -32603, Message: "not now"})
			h.wantLists(t, "lost", append(map[bool][]string{false: {`allow ["luna" "sol"]`, "send"}}[first], `allow ["astra" "sol"]`, "send")...)
			if err := h.conv.SetModel(ctx, "luna", "", "default"); err == nil {
				t.Fatal("changed the model without the list for it")
			}
			assisted := h.conv.(agentapi.AssistedPermissionSetter)
			if err := assisted.SetAssistedPermissions(ctx, "luna"); err == nil {
				t.Fatal("turned Assisted on without the list for its reviewer")
			}
			h.refuseLists(nil)
			with := `allow ["astra" "luna" "sol"]`
			h.wantLists(t, "changes", with, with)
			h.say(t)
			h.wantLists(t, "without the reviewer that never was", `allow ["astra" "sol"]`, "send")
		})
	}
}

// A CLI that does not answer the list holds a message for a limited time, and
// the message still goes.
func TestSlowModelListHasATimeLimit(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	limit := time.Duration(0)
	h.fs.allowHook = func(ctx context.Context) error {
		if at, ok := ctx.Deadline(); ok {
			limit = time.Until(at)
		}
		return context.DeadlineExceeded
	}
	h.say(t)
	if limit <= 0 || limit > webCheckTimeout || len(h.fs.sent) != 1 {
		t.Fatalf("time limit %v, sent %q", limit, h.fs.sent)
	}
}

// Two updates at one time go one after the other: the later one reads the
// state that the first one left.
func TestModelListsAreSetOneAtATime(t *testing.T) {
	t.Parallel()
	h := openLimited(t, "sol", "astra")
	h.p.SetCustomModels(nil)
	c := h.conv.(*conversation)
	started, release := make(chan struct{}), make(chan struct{})
	h.fs.allowHook = func(context.Context) error {
		started <- struct{}{}
		<-release
		return nil
	}
	first, second := make(chan error, 1), make(chan error, 1)
	go func() { first <- c.limitModels(context.Background(), "") }()
	<-started
	go func() { second <- c.limitModels(context.Background(), fusionModel) }()
	select {
	case <-started:
		t.Fatal("the second update did not wait")
	case err := <-second:
		t.Fatalf("the second update did not see the first one: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	mustOK(t, <-first)
	<-started
	mustOK(t, <-second)
	h.wantLists(t, "in order", `allow ["luna" "sol"]`, "allow all")
}
