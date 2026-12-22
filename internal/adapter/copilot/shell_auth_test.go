package copilot

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The handler is registered on create and on resume, only when the caller
// asks: without it the CLI fails a command that wants a password at once.
func TestShellAuthOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	for _, on := range []bool{false, true} {
		for _, conversation := range []string{"", "s-1"} {
			if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: conversation, Workdir: "/work", Events: &recSink{}, SecretPrompts: on}); err != nil {
				t.Fatal(err)
			}
		}
		if got := h.fc.create[len(h.fc.create)-1].Interaction.OnShellAuthenticationRequest != nil; got != on {
			t.Errorf("create: handler %v, want %v", got, on)
		}
		if got := h.fc.resume[len(h.fc.resume)-1].Interaction.OnShellAuthenticationRequest != nil; got != on {
			t.Errorf("resume: handler %v, want %v", got, on)
		}
	}
}

func TestShellAuthAnswers(t *testing.T) {
	t.Parallel()
	const value = "Fake-Value-31x"
	h := openWeb(t)
	c := h.conv.(*conversation)
	command := "# note\ngit push"
	ask := func(ctx context.Context, kind copilot.ShellAuthenticationInputKind) (agentapi.Interaction, <-chan copilot.ShellAuthenticationResponse) {
		t.Helper()
		from := len(h.sink.all())
		got := make(chan copilot.ShellAuthenticationResponse, 1)
		go func() {
			r, err := c.shellAuth(copilot.ShellAuthenticationRequest{RequestID: "r", Program: "git", Prompt: "Password for 'x':\u202e ", InputKind: kind, Command: command, Cwd: "/work"},
				copilot.ShellAuthenticationInvocation{Context: ctx})
			if err != nil {
				t.Errorf("shellAuth: %v", err)
			}
			got <- r
		}()
		e := awaitEvent(t, t.Context(), h.sink, from, "the password prompt", func(e agentapi.Event) bool { return e.Kind == agentapi.EventInteraction })
		return *e.Interaction, got
	}

	ix, got := ask(t.Context(), copilot.ShellAuthenticationInputKindSecret)
	want := agentapi.SecretRequest{Program: "git", Command: "# note\ngit push", Cwd: "/work", Input: agentapi.SecretInputSecret}
	if ix.Secret == nil || *ix.Secret != want || ix.Questions[0].Text != "Password for 'x':<U+202E>" || ix.Title != "Password for git" {
		t.Fatalf("card = %+v, secret %+v", ix, ix.Secret)
	}
	if err := c.Respond(t.Context(), ix.ID, agentapi.Answer{Auto: true, Answers: [][]string{{value}}}); err == nil {
		t.Fatal("an automatic answer was taken")
	}
	mustOK(t, c.Respond(t.Context(), ix.ID, agentapi.Answer{Answers: [][]string{{value}}}))
	if r := <-got; r.Action != copilot.ShellAuthenticationActionAccept || r.Value != value {
		t.Fatalf("accepted = %+v", r)
	}

	command = strings.Repeat("x", maxToolText+1)
	ix, got = ask(t.Context(), copilot.ShellAuthenticationInputKindText)
	if ix.Secret.Input != agentapi.SecretInputText || !strings.HasSuffix(ix.Secret.Command, "(the rest is not shown)") {
		t.Fatalf("user name card = %+v", ix.Secret)
	}
	mustOK(t, c.Respond(t.Context(), ix.ID, agentapi.Answer{Reject: true}))
	if r := <-got; r.Action != copilot.ShellAuthenticationActionCancel || r.Value != "" {
		t.Fatalf("declined = %+v", r)
	}

	ctx, cancel := context.WithCancel(t.Context())
	ix, got = ask(ctx, copilot.ShellAuthenticationInputKindConfirm)
	cancel()
	if r := <-got; r.Action != copilot.ShellAuthenticationActionCancel {
		t.Fatalf("withdrawn = %+v", r)
	}
	if now := h.sink.interaction(ix.ID); now.State != agentapi.InteractionExpired {
		t.Fatalf("the card of an ended command is %s", now.State)
	}

	ix, got = ask(t.Context(), copilot.ShellAuthenticationInputKindSecret)
	if err := c.Respond(t.Context(), ix.ID, agentapi.Answer{Answers: [][]string{{value}, {value}}}); err == nil || strings.Contains(err.Error(), value) {
		t.Fatalf("two answers: %v", err)
	}
	mustOK(t, c.Close(t.Context()))
	select {
	case r := <-got:
		if r.Action != copilot.ShellAuthenticationActionCancel {
			t.Fatalf("closed = %+v", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("closing the conversation left the prompt waiting")
	}
	late, err := c.shellAuth(copilot.ShellAuthenticationRequest{Program: "git"}, copilot.ShellAuthenticationInvocation{Context: t.Context()})
	if err != nil || late.Action != copilot.ShellAuthenticationActionCancel {
		t.Fatalf("after the close: %+v, %v", late, err)
	}
	events, err := json.Marshal(h.sink.all())
	mustOK(t, err)
	if strings.Contains(string(events), value) {
		t.Fatal("an event holds the password")
	}
}
