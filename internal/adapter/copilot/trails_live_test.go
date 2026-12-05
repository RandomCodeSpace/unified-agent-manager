package copilot

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

// TestTrailsLiveProbe is opt-in: two isolated CLI sessions edit only temp files.
func TestTrailsLiveProbe(t *testing.T) {
	t.Parallel()
	if os.Getenv("UAM_TRAILS_LIVE_PROBE") != "1" {
		t.Skip("set UAM_TRAILS_LIVE_PROBE=1 for CLI trail probes")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	client, err := newSDKClient()
	if err != nil {
		t.Fatal(err)
	}
	defer client.ForceStop()
	if err := client.Start(ctx); err != nil {
		t.Fatal(err)
	}
	c := client.(sdkClientAdapter).c
	for _, tool := range []string{"edit", "apply_patch"} {
		t.Run(tool, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "probe.txt"), []byte("before\n"), 0600); err != nil {
				t.Fatal(err)
			}
			var mu sync.Mutex
			seen := false
			marker := "trail-context-indigo-742"
			var session *copilot.Session
			note := "uam trail: live persistence probe " + marker
			created, err := c.CreateSession(ctx, &copilot.CreateSessionOptions{
				Model: "gpt-6-luna", WorkingDirectory: dir,
				EnableConfigDiscovery: copilot.Bool(false), Skills: copilot.SessionSkillOptions{Enabled: copilot.Bool(false)}, State: copilot.SessionStateOptions{EnableCrossSessionStore: copilot.Bool(false)},
				Tools: copilot.SessionToolOptions{AvailableTools: []string{tool}}, Permissions: copilot.SessionPermissionOptions{OnRequest: copilot.PermissionHandler.ApproveAll},
				Hooks: copilot.SessionHookOptions{EnableRepositoryHooks: copilot.Bool(false), Handlers: &copilot.SessionHooks{OnPreToolUse: func(in copilot.PreToolUseHookInput, _ copilot.HookInvocation) (*copilot.PreToolUseHookOutput, error) {
					if in.ToolName != tool {
						return nil, nil
					}
					mu.Lock()
					seen = true
					active := session
					mu.Unlock()
					t.Logf("tool=%s args_type=%T args=%#v", tool, in.ToolArgs, in.ToolArgs)
					logCtx, stop := context.WithTimeout(ctx, 5*time.Second)
					err := active.Log(logCtx, note, &copilot.LogOptions{Ephemeral: copilot.Bool(false)})
					stop()
					if err != nil {
						return nil, fmt.Errorf("nested durable Log: %w", err)
					}
					return &copilot.PreToolUseHookOutput{AdditionalContext: "After this edit, include this exact probe marker in your final reply: " + marker}, nil
				}}},
			})
			if err != nil {
				t.Fatal(err)
			}
			mu.Lock()
			session = created
			mu.Unlock()
			defer func() { _ = session.Disconnect(); _ = c.DeleteSession(context.Background(), session.SessionID) }()
			reply, err := session.SendAndWait(ctx, copilot.MessageOptions{Prompt: fmt.Sprintf("Use %s to change probe.txt from before to after. Make exactly one tool call, then report completion and any hook probe marker you received.", tool)})
			if err != nil {
				t.Fatal(err)
			}
			mu.Lock()
			got := seen
			mu.Unlock()
			if !got {
				if tool == "edit" && reply != nil {
					if msg, ok := reply.Data.(*rpc.AssistantMessageData); ok && strings.Contains(msg.Content, "no `edit` tool is available") {
						t.Skip("plain edit is unavailable in the gpt-6-luna tool set; probe unverified")
					}
				}
				t.Fatal("hook was not called")
			}
			if reply == nil {
				t.Fatal("no reply")
			}
			msg, ok := reply.Data.(*rpc.AssistantMessageData)
			if !ok || !strings.Contains(msg.Content, marker) {
				t.Fatalf("AdditionalContext marker missing: %#v", reply.Data)
			}
			data, err := os.ReadFile(filepath.Join(dir, "probe.txt"))
			if err != nil || string(data) != "after\n" {
				t.Fatalf("file=%q error=%v", data, err)
			}
			t.Log("AdditionalContext alone reached final reply; edit succeeded")
			if err := session.Disconnect(); err != nil {
				t.Fatal(err)
			}
			resumed, err := c.ResumeSession(ctx, session.SessionID, &copilot.ResumeSessionOptions{WorkingDirectory: dir, Permissions: copilot.SessionPermissionOptions{OnRequest: copilot.PermissionHandler.ApproveAll}})
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = resumed.Disconnect() }()
			events, err := resumed.GetEvents(ctx)
			if err != nil {
				t.Fatal(err)
			}
			persisted := false
			for _, event := range events {
				if info, ok := event.Data.(*rpc.SessionInfoData); ok && info.InfoType == "notification" && info.Message == note {
					persisted = true
				}
			}
			if !persisted {
				t.Fatal("durable notification missing after disconnect/resume/GetEvents")
			}
			t.Log("Nested Log completed and notification survived disconnect/resume/GetEvents")
		})
	}
}
