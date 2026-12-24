package copilot

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func titleProvider(reply func(context.Context, copilot.MessageOptions) (string, error)) (*webProvider, *fakeClient) {
	fc := &fakeClient{reply: reply, models: []rpc.Model{
		{ID: "gpt-5-mini", SupportedReasoningEfforts: []string{"low", "medium", "high"}},
		{ID: "gpt-6-luna", SupportedReasoningEfforts: []string{"none", "low"}},
		{ID: "claude-haiku-4.5"},
	}}
	return newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour), fc
}

func TestTitleRunsInAToollessThrowawaySessionItDeletes(t *testing.T) {
	t.Parallel()
	var prompt string
	p, fc := titleProvider(func(_ context.Context, msg copilot.MessageOptions) (string, error) {
		prompt = msg.Prompt
		return "Add dark mode toggle", nil
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	var _ agentapi.Titler = p
	if !p.Capabilities().Titles {
		t.Fatal("copilot does not report the titles capability")
	}
	got, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-5-mini", Workdir: "/work", Text: "Add a dark mode toggle"})
	if err != nil || got != "Add dark mode toggle" {
		t.Fatalf("Title = %q, %v", got, err)
	}
	if prompt != "<user_message>\nAdd a dark mode toggle\n</user_message>" {
		t.Fatalf("prompt = %q", prompt)
	}
	cfg := fc.create[0]
	off := func(b *bool) bool { return b != nil && !*b }
	if cfg.ClientName != "uam-title" || cfg.Model != "gpt-5-mini" || cfg.Inference.ReasoningEffort != "low" || cfg.WorkingDirectory != "/work" || cfg.SessionID != "" {
		t.Fatalf("session = %+v", cfg)
	}
	if cfg.Tools.AvailableTools == nil || len(cfg.Tools.AvailableTools) != 0 {
		t.Fatalf("available tools = %#v, want an empty list", cfg.Tools.AvailableTools)
	}
	if !off(cfg.EnableConfigDiscovery) || cfg.Instructions.SkipCustomInstructions == nil || !*cfg.Instructions.SkipCustomInstructions || !off(cfg.Instructions.OnDemandDiscovery) ||
		!off(cfg.Hooks.EnableRepositoryHooks) || !off(cfg.Hooks.EnableHostHooks) || !off(cfg.Git.EnableHostGitOperations) || !off(cfg.State.EnableCrossSessionStore) || !off(cfg.Skills.Enabled) || !off(cfg.Events.Streaming) {
		t.Fatalf("discovery, store or streaming not off: %+v", cfg)
	}
	if cfg.Inference.ReasoningSummary != copilot.ReasoningSummaryNone || cfg.State.SkipEmbeddingRetrieval == nil || !*cfg.State.SkipEmbeddingRetrieval {
		t.Fatalf("reasoning summary %q, skip embedding retrieval %v", cfg.Inference.ReasoningSummary, cfg.State.SkipEmbeddingRetrieval)
	}
	if cfg.State.InfiniteSessions == nil || !off(cfg.State.InfiniteSessions.Enabled) || cfg.State.Memory == nil || cfg.State.Memory.Enabled {
		t.Fatalf("infinite sessions %+v, memory %+v", cfg.State.InfiniteSessions, cfg.State.Memory)
	}
	if cfg.SystemMessage == nil || cfg.SystemMessage.Mode != "replace" || cfg.SystemMessage.Content != titleSystem {
		t.Fatalf("system message = %+v", cfg.SystemMessage)
	}
	if d, err := cfg.Permissions.OnRequest(&rpc.PermissionRequestShell{FullCommandText: "ls"}, copilot.PermissionInvocation{}); err != nil {
		t.Fatal(err)
	} else if _, ok := d.(*rpc.PermissionDecisionReject); !ok {
		t.Fatalf("permission decision = %T, want reject", d)
	}
	if !fc.sessions[0].disconnected || !slices.Equal(fc.deleted, []string{"created-1"}) {
		t.Fatalf("disconnected %v, deleted %v", fc.sessions[0].disconnected, fc.deleted)
	}
}

// A first message's images go as blobs with a note in the prompt, and the
// agent's reply, when the title waited for it, follows the message, then a
// rejected title when the request is asked again.
func TestTitleSendsImagesAndTheReply(t *testing.T) {
	t.Parallel()
	var msgs []copilot.MessageOptions
	p, _ := titleProvider(func(_ context.Context, msg copilot.MessageOptions) (string, error) {
		msgs = append(msgs, msg)
		return "t", nil
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	img := agentapi.Blob{Name: "shot.png", MIME: "image/png", Data: []byte{1, 2, 3}}
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Images: []agentapi.Blob{img}}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "see", Images: []agentapi.Blob{img, img}, Reply: "Fixed the 500."}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Reply: "Fixed the 500."}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "fix it", Rejected: `"Fix it now please today ok" was not used`}); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{
		"<user_message>\n[1 attached image]\n</user_message>",
		"<user_message>\n[2 attached images]\nsee\n</user_message>\n<agent_reply>\nFixed the 500.\n</agent_reply>",
		"<user_message>\n\n</user_message>\n<agent_reply>\nFixed the 500.\n</agent_reply>",
		"<user_message>\nfix it\n</user_message>\n<rejected_title>\n\"Fix it now please today ok\" was not used\n</rejected_title>",
	} {
		if msgs[i].Prompt != want {
			t.Fatalf("prompt %d = %q, want %q", i, msgs[i].Prompt, want)
		}
	}
	if len(msgs[0].Attachments) != 1 || len(msgs[1].Attachments) != 2 || len(msgs[2].Attachments) != 0 {
		t.Fatalf("attachments = %d, %d, %d", len(msgs[0].Attachments), len(msgs[1].Attachments), len(msgs[2].Attachments))
	}
	b, ok := msgs[0].Attachments[0].(*rpc.AttachmentBlob)
	if !ok || b.MIMEType != "image/png" || b.Data == nil || *b.Data != "AQID" || b.DisplayName == nil || *b.DisplayName != "shot.png" {
		t.Fatalf("image attachment = %#v", msgs[0].Attachments[0])
	}
}

// A retitle sends the current title and the Thread's summary in place of
// the first message, then a rejected title when it is asked again.
func TestTitleSendsTheSummaryAndTheCurrentTitle(t *testing.T) {
	t.Parallel()
	var msgs []copilot.MessageOptions
	p, fc := titleProvider(func(_ context.Context, msg copilot.MessageOptions) (string, error) {
		msgs = append(msgs, msg)
		return "t", nil
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	req := agentapi.TitleRequest{Model: "gpt-6-luna", Current: "Fix login", Summary: "<first_message>\nfix login\n</first_message>"}
	if _, err := p.Title(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	req.Rejected = `"Too long" was not used`
	if _, err := p.Title(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{
		"<current_title>\nFix login\n</current_title>\n<thread_summary>\n<first_message>\nfix login\n</first_message>\n</thread_summary>",
		"<current_title>\nFix login\n</current_title>\n<thread_summary>\n<first_message>\nfix login\n</first_message>\n</thread_summary>\n<rejected_title>\n\"Too long\" was not used\n</rejected_title>",
	} {
		if msgs[i].Prompt != want {
			t.Fatalf("prompt %d = %q, want %q", i, msgs[i].Prompt, want)
		}
	}
	if fc.create[0].SystemMessage.Content != titleSystem || !strings.Contains(titleSystem, "<thread_summary>") {
		t.Fatalf("system message = %q", fc.create[0].SystemMessage.Content)
	}
}

func TestTitleEffortIsTheLowestTheModelOffers(t *testing.T) {
	t.Parallel()
	p, fc := titleProvider(func(context.Context, copilot.MessageOptions) (string, error) { return "t", nil })
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	for model, want := range map[string]string{"gpt-6-luna": "none", "claude-haiku-4.5": "", "unlisted": ""} {
		if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: model, Text: "x"}); err != nil {
			t.Fatal(err)
		}
		if got := fc.create[len(fc.create)-1].Inference.ReasoningEffort; got != want {
			t.Fatalf("%s effort = %q, want %q", model, got, want)
		}
	}
	fc.modelsErr = errors.New("catalog down")
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "x"}); err != nil {
		t.Fatalf("an unreadable catalog failed the title: %v", err)
	}
	if got := fc.create[len(fc.create)-1].Inference.ReasoningEffort; got != "" {
		t.Fatalf("effort without a catalog = %q", got)
	}
}

// Fusion takes a level, not a reasoning effort: a Utility call on it sends
// none, whatever efforts the catalog lists for it.
func TestUtilityOnFusionSendsNoEffort(t *testing.T) {
	t.Parallel()
	p, fc := titleProvider(func(context.Context, copilot.MessageOptions) (string, error) { return "draft", nil })
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	fc.models = []rpc.Model{{ID: fusionModel, SupportedReasoningEfforts: []string{"high"}}}
	if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: fusionModel, Purpose: "configuration-draft", Prompt: "Create a draft"}); err != nil {
		t.Fatal(err)
	}
	if got := fc.create[0].Inference.ReasoningEffort; got != "" {
		t.Fatalf("Utility effort on Fusion = %q, want none", got)
	}
}

func TestUtilityUsesLowestSupportedEffort(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		efforts []string
		want    string
	}{
		{"none", []string{"high", "low", "none"}, "none"},
		{"minimal", []string{"low", "minimal"}, "minimal"},
		{"low", []string{"high", "low", "medium"}, "low"},
		{"medium", []string{"high", "medium"}, "medium"},
		{"high", []string{"max", "xhigh", "high"}, "high"},
		{"xhigh", []string{"max", "xhigh"}, "xhigh"},
		{"max", []string{"max"}, "max"},
		{"no effort control", nil, ""},
		{"unknown effort", []string{"future"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, fc := titleProvider(func(context.Context, copilot.MessageOptions) (string, error) { return "draft", nil })
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			fc.models = []rpc.Model{{ID: "utility-model", SupportedReasoningEfforts: tc.efforts}}
			if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "utility-model", Purpose: "configuration-draft", Prompt: "Create a draft"}); err != nil {
				t.Fatal(err)
			}
			if got := fc.create[0].Inference.ReasoningEffort; got != tc.want {
				t.Fatalf("Utility effort = %q, want %q", got, tc.want)
			}
			// A call that asks for one gets it only of a model that has it.
			if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "utility-model", Purpose: "review", Prompt: "Review", Effort: "medium"}); err != nil {
				t.Fatal(err)
			}
			want := tc.want
			if slices.Contains(tc.efforts, "medium") {
				want = "medium"
			}
			if got := fc.create[1].Inference.ReasoningEffort; got != want {
				t.Fatalf("Utility effort with medium asked for = %q, want %q", got, want)
			}
		})
	}
}

// Every path after a created session deletes it, with a context of its own;
// a failed create has nothing to delete.
func TestTitleAlwaysDeletesItsSession(t *testing.T) {
	t.Parallel()
	// The context ends inside the send: a deadline could pass before the session exists.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p, fc := titleProvider(func(ctx context.Context, _ copilot.MessageOptions) (string, error) {
		cancel()
		<-ctx.Done()
		return "", ctx.Err()
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	if _, err := p.Title(ctx, agentapi.TitleRequest{Model: "gpt-5-mini", Text: "x"}); err == nil {
		t.Fatal("a timed-out title succeeded")
	}
	if !slices.Equal(fc.deleted, []string{"created-1"}) || fc.deleteCtx[0] != nil || !fc.sessions[0].disconnected {
		t.Fatalf("after a timeout: deleted %v with context errors %v", fc.deleted, fc.deleteCtx)
	}

	fc.reply = func(context.Context, copilot.MessageOptions) (string, error) {
		return "", errors.New("session error: boom")
	}
	fc.deleteErr = errors.New("delete failed")
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-5-mini", Text: "x"}); err == nil {
		t.Fatal("a session error succeeded")
	}
	if !slices.Equal(fc.deleted, []string{"created-1", "created-2"}) {
		t.Fatalf("after a session error: deleted %v", fc.deleted)
	}

	fc.createErr = errors.New(`Model "no-such-model" is not available.`)
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "no-such-model", Text: "x"}); err == nil {
		t.Fatal("a failed create succeeded")
	}
	if len(fc.deleted) != 2 {
		t.Fatalf("a failed create deleted %v", fc.deleted)
	}
}

// A call that runs out of time says, for the Utility log, that the model
// did not answer, how long it waited and when its session was open, and
// aborts the model request before its session goes.
func TestUtilityTimeoutSaysWhichStageWaited(t *testing.T) {
	t.Parallel()
	// The clock of the bubble only moves while everything waits, so the
	// deadline lands while the model is answering, however slow the machine is.
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
		defer cancel()
		p, fc := titleProvider(func(ctx context.Context, _ copilot.MessageOptions) (string, error) {
			<-ctx.Done()
			return "", errors.New("waiting for session.idle: " + ctx.Err().Error())
		})
		defer func() { _ = p.Shutdown(context.Background()) }()
		_, err := p.Title(ctx, agentapi.TitleRequest{Model: "gpt-5-mini", Text: "x"})
		if !errors.Is(err, context.DeadlineExceeded) || !strings.HasPrefix(err.Error(), "the Utility model did not answer within 45 s (its session was open after 0.0 s)") {
			t.Fatalf("timeout error = %v", err)
		}
		fs := fc.sessions[0]
		fs.mu.Lock()
		aborts := fs.aborts
		fs.mu.Unlock()
		if aborts != 1 || len(fc.deleted) != 1 {
			t.Fatalf("timed-out call: %d aborts, deleted %v", aborts, fc.deleted)
		}
	})
}

// A Utility session whose detach the CLI never answers is still deleted,
// and the call ends without holding the CLI busy.
func TestUtilityCleanupDoesNotWaitOnAHungDetach(t *testing.T) {
	// On a fake clock the call takes only what it waits.
	synctest.Test(t, func(t *testing.T) {
		block := make(chan struct{})
		t.Cleanup(func() { close(block) })
		var fc *fakeClient
		var p *webProvider
		p, fc = titleProvider(func(context.Context, copilot.MessageOptions) (string, error) {
			fc.mu.Lock()
			s := fc.sessions[len(fc.sessions)-1]
			fc.mu.Unlock()
			s.mu.Lock()
			s.disconnectHook = func() error { <-block; return nil }
			s.mu.Unlock()
			return "Fix the build", nil
		})
		t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
		start := time.Now()
		title, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-5-mini", Text: "x"})
		if err != nil || title != "Fix the build" {
			t.Fatalf("Title = %q, %v", title, err)
		}
		if d := time.Since(start); d != titleDeleteTimeout {
			t.Fatalf("Title took %s, want %s for the detach", d, titleDeleteTimeout)
		}
		fc.mu.Lock()
		deleted := len(fc.deleted)
		fc.mu.Unlock()
		p.mu.Lock()
		running := p.utilities
		p.mu.Unlock()
		if deleted != 1 || running != 0 {
			t.Fatalf("deleted %d, utilities running %d", deleted, running)
		}
	})
}

func TestSecondsReadsAsTimeTaken(t *testing.T) {
	t.Parallel()
	for d, want := range map[time.Duration]string{1500 * time.Millisecond: "1.5 s", 45*time.Second + 200*time.Millisecond: "45 s", 90 * time.Second: "90 s", 15 * time.Minute: "15 min"} {
		if got := seconds(d); got != want {
			t.Errorf("seconds(%v) = %q, want %q", d, got, want)
		}
	}
}

func TestSetTitleNamesTheSession(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if err := h.conv.SetTitle(context.Background(), "Fix the build"); err != nil {
		t.Fatal(err)
	}
	h.fs.nameErr = errors.New("rpc failed")
	if err := h.conv.SetTitle(context.Background(), "Again"); err == nil {
		t.Fatal("a failed rename succeeded")
	}
	if !slices.Equal(h.fs.names, []string{"Fix the build", "Again"}) {
		t.Fatalf("names = %v", h.fs.names)
	}
	if err := h.conv.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := h.conv.SetTitle(context.Background(), "Late"); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("SetTitle after Close = %v", err)
	}
}

func TestUtilitySharesToollessSessionAndCleanup(t *testing.T) {
	t.Parallel()
	for _, outcome := range []string{"success", "failure", "cancelled"} {
		t.Run(outcome, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var prompt string
			p, fc := titleProvider(func(_ context.Context, msg copilot.MessageOptions) (string, error) {
				prompt = msg.Prompt
				switch outcome {
				case "failure":
					return "", errors.New("model failed")
				case "cancelled":
					cancel()
					return "", ctx.Err()
				default:
					return "Verified the implementation.", nil
				}
			})
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			const system = "Answer in one line."
			reply, err := p.RunUtility(ctx, agentapi.UtilityRequest{Model: "gpt-6-luna", Workdir: "/work", Purpose: "outcome", System: system, Prompt: "All checks passed"})
			if (err == nil) != (outcome == "success") || outcome == "success" && reply != "Verified the implementation." {
				t.Fatalf("reply %q, error %v", reply, err)
			}
			if prompt != "All checks passed" {
				t.Fatalf("prompt = %q", prompt)
			}
			cfg := fc.create[0]
			off := func(b *bool) bool { return b != nil && !*b }
			if cfg.ClientName != "uam-outcome" || cfg.Model != "gpt-6-luna" || cfg.Inference.ReasoningEffort != "none" || cfg.WorkingDirectory != "/work" || cfg.SessionID != "" {
				t.Fatalf("utility session = %+v", cfg)
			}
			if cfg.Tools.AvailableTools == nil || len(cfg.Tools.AvailableTools) != 0 || len(cfg.Tools.Definitions) != 0 {
				t.Fatal("utility session enabled tools")
			}
			if !off(cfg.EnableConfigDiscovery) || cfg.Instructions.SkipCustomInstructions == nil || !*cfg.Instructions.SkipCustomInstructions || !off(cfg.Instructions.OnDemandDiscovery) || !off(cfg.Hooks.EnableRepositoryHooks) || !off(cfg.Hooks.EnableHostHooks) || !off(cfg.Git.EnableHostGitOperations) || !off(cfg.State.EnableCrossSessionStore) || !off(cfg.Skills.Enabled) || !off(cfg.Events.Streaming) {
				t.Fatal("utility session enabled discovered configuration or persistence")
			}
			if cfg.State.InfiniteSessions == nil || !off(cfg.State.InfiniteSessions.Enabled) || cfg.State.Memory == nil || cfg.State.Memory.Enabled {
				t.Fatal("utility session retained memory")
			}
			if cfg.SystemMessage == nil || cfg.SystemMessage.Mode != "replace" || cfg.SystemMessage.Content != system {
				t.Fatal("utility session did not replace the system prompt")
			}
			decision, err := cfg.Permissions.OnRequest(&rpc.PermissionRequestShell{FullCommandText: "ls"}, copilot.PermissionInvocation{})
			if err != nil {
				t.Fatal(err)
			}
			if _, ok := decision.(*rpc.PermissionDecisionReject); !ok {
				t.Fatal("utility permission was not rejected")
			}
			if !fc.sessions[0].disconnected || !slices.Equal(fc.deleted, []string{"created-1"}) || fc.deleteCtx[0] != nil {
				t.Fatalf("cleanup = %v, %v", fc.deleted, fc.deleteCtx)
			}
			// A subsequent utility call reuses the same started SDK client.
			fc.reply = func(context.Context, copilot.MessageOptions) (string, error) { return "Title", nil }
			if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "Task"}); err != nil {
				t.Fatal(err)
			}
			if len(fc.create) != 2 || len(fc.deleted) != 2 {
				t.Fatal("utilities did not use the shared client")
			}
		})
	}
}

// A Utility call reports what its model requests' usage events said,
// summed, and nothing when none came.
func TestUtilityReportsItsUsage(t *testing.T) {
	t.Parallel()
	var fc *fakeClient
	events := 2
	p, fc := titleProvider(func(context.Context, copilot.MessageOptions) (string, error) {
		emit := fc.create[len(fc.create)-1].Events.OnEvent
		for range events {
			emit(copilot.SessionEvent{Data: &rpc.AssistantUsageData{Model: "gpt-6-luna", InputTokens: new(int64(120)), OutputTokens: new(int64(8)),
				CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e6}}})
		}
		emit(copilot.SessionEvent{Data: &rpc.SessionIdleData{}})
		return "Add dark mode", nil
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	var got []agentapi.UtilityUsage
	onUsage := func(u agentapi.UtilityUsage) { got = append(got, u) }
	if _, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "x", OnUsage: onUsage}); err != nil {
		t.Fatal(err)
	}
	if want := (agentapi.UtilityUsage{InputTokens: 240, OutputTokens: 16, Credits: 0.002, Tokens: []agentapi.TokenUsage{{Model: "gpt-6-luna", Input: 120, Output: 8, NanoAIU: 1e6}, {Model: "gpt-6-luna", Input: 120, Output: 8, NanoAIU: 1e6}}}); len(got) != 1 || !reflect.DeepEqual(got[0], want) {
		t.Fatalf("usage = %+v, want %+v", got, want)
	}
	events = 0
	if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "outcome", Prompt: "r", OnUsage: onUsage}); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("usage reported without events: %+v", got)
	}
}

// A Utility call passes its response schema to the session, except on a
// custom model, whose endpoints the schema probe did not cover.
func TestUtilityPassesResponseSchema(t *testing.T) {
	t.Parallel()
	var sent []map[string]any
	p, _ := titleProvider(func(_ context.Context, msg copilot.MessageOptions) (string, error) {
		sent = append(sent, msg.ResponseSchema)
		return `{"choice":null}`, nil
	})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	p.SetCustomModels([]agentapi.CustomModel{{Name: "ollama", BaseURL: "http://127.0.0.1:1/v1", ModelID: "deepseek", APIKey: "k"}})
	schema := map[string]any{"type": "object"}
	for _, model := range []string{"gpt-6-luna", "ollama/deepseek"} {
		if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: model, Purpose: "decision-x", Prompt: "p", ResponseSchema: schema}); err != nil {
			t.Fatal(err)
		}
	}
	if len(sent) != 2 || !reflect.DeepEqual(sent[0], schema) || sent[1] != nil {
		t.Fatalf("schemas sent = %v", sent)
	}
}
