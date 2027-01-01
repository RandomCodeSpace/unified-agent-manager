package copilot

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// taskTool is the CLI tool that starts a subagent; its model argument picks
// the subagent's model, and without it the CLI picks one from the agent's
// definition, the runtime policy or the session.
const taskTool = "task"

// preToolUse runs uam's checks on every call, a subagent-starting task call
// included, so a refusal (a reached budget) also stops new subagents. Signed
// out, a task call it lets through leaves with a custom model argument, because
// the model the CLI would otherwise pick is not known here; the call is refused
// when no custom model is usable.
func (c *conversation) preToolUse(in copilot.PreToolUseHookInput, _ copilot.HookInvocation) (*copilot.PreToolUseHookOutput, error) {
	var (
		out *copilot.PreToolUseHookOutput
		err error
	)
	if deny := c.tools.mainAgentRefusal(in.ToolName, in.ToolCallID, in.AgentID); deny != "" {
		out = &copilot.PreToolUseHookOutput{PermissionDecision: "deny", PermissionDecisionReason: deny}
	} else {
		out, err = c.checkToolUse(in)
		// A bare ask_user form goes back only when uam's own checks let the
		// call through: a refusal (a reached budget) says why first.
		if err == nil && (out == nil || out.PermissionDecision != "deny") {
			if note := c.sendBareFormBack(in); note != "" {
				back := &copilot.PreToolUseHookOutput{PermissionDecision: "deny", PermissionDecisionReason: note}
				if out != nil {
					back.AdditionalContext = out.AdditionalContext // given once, so it goes with the refusal
				}
				out = back
			}
		}
	}
	// The model gets the context of every call, a refused one too, but no
	// more after the close: the notes wait for the next conversation.
	if err == nil && in.AgentID == "" && !c.isClosed() && c.notesWait.CompareAndSwap(true, false) {
		if note := c.promptNotes(); note != "" {
			if out == nil {
				out = &copilot.PreToolUseHookOutput{}
			}
			out.AdditionalContext = strings.TrimSpace(note + "\n\n" + out.AdditionalContext)
		}
	}
	// The last decision for a call ID wins: a deny drops the record an
	// earlier allow kept.
	allowed := err == nil && (out == nil || out.PermissionDecision != "deny")
	c.tools.noteMainAgentCall(in.ToolName, in.ToolCallID, allowed)
	c.noteShellDir(in, allowed)
	return out, err
}

// checkToolUse is preToolUse's checks after the main-agent-only one.
func (c *conversation) checkToolUse(in copilot.PreToolUseHookInput) (*copilot.PreToolUseHookOutput, error) {
	var note string
	// The skill's reference files are uam's own guide, read in every mode without asking.
	skillRead := in.ToolName == "view" && skillFile(c.skillDirs, in.ToolArgs)
	// A call uam sends to the background leaves with these arguments (subagents.go).
	background, backgroundNote := c.backgroundArgs(in)
	if c.hooks.Pre != nil {
		args, _ := in.ToolArgs.(map[string]any)
		if patch, ok := in.ToolArgs.(string); ok && in.ToolName == "apply_patch" {
			args = map[string]any{"patch": patch}
		}
		verdict := c.hooks.Pre(context.Background(), agentapi.ToolUse{Tool: in.ToolName, Args: args, Workdir: in.WorkingDirectory, AgentID: in.AgentID, ToolCallID: in.ToolCallID})
		if verdict.Context != "" || verdict.QuietContext != "" || verdict.Deny != "" || verdict.Args != nil || verdict.Ask {
			if strings.HasPrefix(verdict.Context, "uam trail:") || strings.HasPrefix(verdict.Context, "uam thread:") || strings.HasPrefix(verdict.Context, "uam subagent:") || strings.HasPrefix(verdict.Context, "uam memory:") {
				c.logNotice(verdict.Context)
			}
			additional := strings.TrimSpace(verdict.Context + "\n\n" + verdict.QuietContext)
			out := &copilot.PreToolUseHookOutput{AdditionalContext: additional}
			if verdict.Args != nil {
				out.ModifiedArgs = verdict.Args
			}
			if verdict.Deny != "" {
				out.PermissionDecision, out.PermissionDecisionReason = "deny", verdict.Deny
			} else if verdict.Ask {
				out.PermissionDecision, out.PermissionDecisionReason = "ask", verdict.AskReason
			} else if skillRead {
				out.PermissionDecision = "allow"
			}
			// A task call uam lets through goes on to the model check, and a
			// call uam sends to the background to its arguments, with uam's
			// context.
			if verdict.Deny != "" || in.ToolName != taskTool && background == nil {
				return out, nil
			}
			note = additional
		}
	}
	if skillRead {
		return &copilot.PreToolUseHookOutput{PermissionDecision: "allow"}, nil
	}
	note = strings.TrimSpace(note + "\n" + backgroundNote)
	if in.ToolName != taskTool {
		return hookAnswer(background, note), nil
	}
	args, _ := in.ToolArgs.(map[string]any)
	requested, _ := args["model"].(string)
	c.mu.Lock()
	task := cmp.Or(c.selected, c.turnModel)
	c.mu.Unlock()
	// Signed out, only custom models run: the subagents of a Thread on one
	// keep to the custom models. Otherwise the CLI picks the model.
	if _, custom := c.p.customModel(task); !custom || !c.p.signedOut(context.Background()) {
		return hookAnswer(background, note), nil
	}
	var allowed []string
	for _, m := range c.p.customModels() {
		allowed = append(allowed, m.SelectionID())
	}
	why := "Copilot is signed out, so subagents can use only the custom models"
	model := c.p.subagentModel(allowed, requested, task)
	if model == "" {
		return &copilot.PreToolUseHookOutput{PermissionDecision: "deny", PermissionDecisionReason: "No custom model is usable for subagents while Copilot is signed out: a custom model's API key is missing. Do the work without a subagent.", AdditionalContext: note}, nil
	}
	if c.hooks.SubagentModel != nil {
		usable := slices.DeleteFunc(slices.Clone(allowed), func(id string) bool { return c.p.customKeyErr(id) != nil })
		// The host only picks among the usable models; any other answer is ignored.
		if alt := c.hooks.SubagentModel(model, usable); alt != model && slices.Contains(usable, alt) {
			model, why = alt, model+"'s recent model calls failed and "+why
		}
	}
	if model == requested {
		return hookAnswer(background, note), nil
	}
	out := maps.Clone(background)
	if out == nil {
		out = maps.Clone(args)
	}
	if out == nil {
		out = map[string]any{}
	}
	out["model"] = model
	// Without the reason an agent sees its arguments changed, takes it for its
	// own mistake and starts the subagent again.
	reason := fmt.Sprintf("UAM started this subagent on %s, because %s %s. This is expected and final: do not start it again to change the model.", model, why, strings.Join(allowed, ", "))
	return &copilot.PreToolUseHookOutput{ModifiedArgs: out, AdditionalContext: strings.TrimSpace(note + "\n" + reason)}, nil
}

// skillFile reports whether a view call's absolute path, with symlinks
// resolved, names something inside one of the skill folders.
func skillFile(dirs []string, args any) bool {
	m, _ := args.(map[string]any)
	path, _ := m["path"].(string)
	if len(dirs) == 0 || !filepath.IsAbs(path) {
		return false
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return false
	}
	for _, dir := range dirs {
		root, err := filepath.EvalSymlinks(dir)
		if err != nil {
			continue
		}
		if rel, err := filepath.Rel(root, real); err == nil && filepath.IsLocal(rel) {
			return true
		}
	}
	return false
}

// logNotice records host context in the transcript: SDK hook context
// reaches the model but is not in hook.end. A durable SDK notification uses
// the existing notice mapper.
// It ends with the conversation, which waits for it (begin).
func (c *conversation) logNotice(text string) {
	if !c.begin() {
		return
	}
	defer c.acting.Done()
	ctx, cancel := context.WithTimeout(c.ctx, 5*time.Second)
	defer cancel()
	if err := c.sess.Log(ctx, text); err != nil {
		log.Warn("persist notice failed", "conversation", c.id, "error", err)
	}
}

// cliNotePrefix starts a prompt of the CLI's own: a subagent or a background
// shell ended. The CLI runs the prompt hook for the one that starts a turn,
// but the model does not get the hook's context (probed on CLI 1.0.129).
const cliNotePrefix = "<system_notification>"

// userPromptSubmitted adds uam's notes for the main agent to its prompt. They
// are given once, so a prompt that cannot bring them to it takes none: a
// subagent's, and the CLI's own note. In the turn that such a note starts,
// the main agent's first tool call takes them (preToolUse).
func (c *conversation) userPromptSubmitted(in copilot.UserPromptSubmittedHookInput, _ copilot.HookInvocation) (*copilot.UserPromptSubmittedHookOutput, error) {
	if in.AgentID != "" {
		return nil, nil
	}
	// In a silent turn nothing reads them: they wait like those of a note,
	// and go with the first tool call when it becomes a real turn.
	waits := strings.HasPrefix(in.Prompt, cliNotePrefix) || in.Prompt == keepPrompt
	c.notesWait.Store(waits)
	if waits {
		return nil, nil
	}
	note := c.promptNotes()
	if note == "" {
		return nil, nil
	}
	return &copilot.UserPromptSubmittedHookOutput{AdditionalContext: note}, nil
}

// promptNotes takes the host's notes for the main agent, and records those
// that are not quiet in the conversation.
func (c *conversation) promptNotes() string {
	note, quiet := "", ""
	if c.hooks.Prompt != nil {
		note = c.hooks.Prompt(context.Background())
	}
	if c.hooks.PromptQuiet != nil {
		quiet = c.hooks.PromptQuiet(context.Background())
	}
	if note != "" {
		c.logNotice(note)
	}
	return strings.TrimSpace(note + "\n\n" + quiet)
}

// hookAnswer is a hook answer that replaces the call's arguments with args,
// when it has any, and adds note; nil with neither.
func hookAnswer(args map[string]any, note string) *copilot.PreToolUseHookOutput {
	if args == nil && note == "" {
		return nil
	}
	out := &copilot.PreToolUseHookOutput{AdditionalContext: note}
	if args != nil {
		out.ModifiedArgs = args
	}
	return out
}

// subagentModel is the model a subagent runs on: the requested one, else the
// Task's, else the first in allowed, whichever is allowed and usable first;
// "" when none is. A custom model without its API key is not usable.
func (p *webProvider) subagentModel(allowed []string, requested, task string) string {
	usable := func(id string) bool { return id != "" && slices.Contains(allowed, id) && p.customKeyErr(id) == nil }
	for _, id := range append([]string{requested, task}, allowed...) {
		if usable(id) {
			return id
		}
	}
	return ""
}

// succeededToolUse observes completed calls, including subagent calls. The
// provider result is deliberately not used as proof of filesystem changes.
func (c *conversation) succeededToolUse(in copilot.PostToolUseHookInput, _ copilot.HookInvocation) (*copilot.PostToolUseHookOutput, error) {
	if c.hooks.Succeeded != nil {
		args, _ := in.ToolArgs.(map[string]any)
		c.hooks.Succeeded(context.Background(), agentapi.ToolUse{Tool: in.ToolName, Args: args, Workdir: in.WorkingDirectory})
	}
	return c.digestOutput(in), nil
}

// failedToolUse receives native execution failures, including subagent calls.
func (c *conversation) failedToolUse(in copilot.PostToolUseFailureHookInput, _ copilot.HookInvocation) (*copilot.PostToolUseFailureHookOutput, error) {
	if c.hooks.Failed == nil {
		return nil, nil
	}
	args, _ := in.ToolArgs.(map[string]any)
	if patch, ok := in.ToolArgs.(string); ok && in.ToolName == "apply_patch" {
		args = map[string]any{"patch": patch}
	}
	note := c.hooks.Failed(context.Background(), agentapi.ToolUse{Tool: in.ToolName, Args: args, Workdir: in.WorkingDirectory}, in.Error)
	if note == "" {
		return nil, nil
	}
	return &copilot.PostToolUseFailureHookOutput{AdditionalContext: note}, nil
}
