package copilot

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// SaveForReopen makes an unnamed session resumable even before the first turn.
// Otherwise disconnecting to drop a directory grant can discard the session.
func (c *conversation) SaveForReopen(ctx context.Context) error {
	client, ok := c.client.(interface {
		server() (*rpc.ServerRPC, error)
	})
	if !ok {
		return agentapi.ErrUnsupported
	}
	server, err := client.server()
	if err != nil {
		return err
	}
	_, err = server.Sessions.Save(ctx, &rpc.SessionsSaveRequest{SessionID: c.id, Force: copilot.Bool(true)})
	return err
}

// GrantDirectory changes only path access. A pending permission still needs its own answer.
func (c *conversation) GrantDirectory(ctx context.Context, dir string) error {
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	g, ok := c.sess.(agentapi.DirectoryGranter)
	if !ok {
		return agentapi.ErrUnsupported
	}
	return g.GrantDirectory(ctx, dir)
}

func (a sdkSessionAdapter) GrantDirectory(ctx context.Context, dir string) error {
	result, err := a.s.RPC.Permissions.Paths().Add(ctx, &rpc.PermissionPathsAddParams{Path: dir})
	if err != nil {
		return err
	}
	if result == nil || !result.Success {
		return agentapi.ErrUnsupported
	}
	return nil
}

// ResetSessionApprovals clears the tool grants that sessionApproval offers.
// Location grants and the Thread's directory grants stay.
func (c *conversation) ResetSessionApprovals(ctx context.Context) error {
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	r, ok := c.sess.(agentapi.SessionApprovalsResetter)
	if !ok {
		return agentapi.ErrUnsupported
	}
	return r.ResetSessionApprovals(ctx)
}

func (a sdkSessionAdapter) ResetSessionApprovals(ctx context.Context) error {
	result, err := a.s.RPC.Permissions.ResetSessionApprovals(ctx, &rpc.PermissionsResetSessionApprovalsRequest{IncludeLocation: copilot.Bool(false)})
	if err != nil {
		return err
	}
	if result == nil || !result.Success {
		return agentapi.ErrUnsupported
	}
	return nil
}

func (c *conversation) permissionRequestedLocked(d *rpc.PermissionRequestedData, at time.Time, agentID string) {
	if d.ResolvedByHook != nil && *d.ResolvedByHook {
		return // answered already: nobody is asked
	}
	if sa := c.subs.byID[agentID]; agentID != "" && (c.stoppedSubagents[agentID] || sa != nil && sa.Status == agentapi.SubagentCancelled) {
		return
	}
	if old := c.pending[d.RequestID]; old != nil && old.answering {
		return
	}
	title, detail := describePermission(d)
	in := &interaction{
		Interaction: agentapi.Interaction{ID: d.RequestID, Kind: agentapi.InteractionPermission, Title: title, Detail: clip(detail, maxToolText), Intention: permissionIntention(d), State: agentapi.InteractionPending, Time: at, AgentID: agentID, ToolCallID: permissionToolCallID(d.PermissionRequest), Assisted: assistedReview(d, c.assistedModel), LeavesSandbox: leavesSandbox(d)},
		decisions:   map[string]rpc.PermissionDecision{},
		accepts:     d.ApprovalPolicy != nil && d.ApprovalPolicy.CanAcceptAssistedApproval,
	}
	// The request and its prompt can differ in kind (a shell command asking
	// for paths), so the host's checks get what either one names.
	switch r := d.PermissionRequest.(type) {
	case *rpc.PermissionRequestShell:
		in.Command = r.FullCommandText
		in.Cwd = deref(r.ResolvedWorkingDirectory)
		if in.Cwd == "" && agentID == "" {
			in.Cwd = c.shellDirs[in.ToolCallID]
		}
	case *rpc.PermissionRequestURL:
		in.URLs = []string{r.URL}
	case *rpc.PermissionRequestHook:
		in.Command = hookShellCommand(r.ToolName, r.ToolArgs)
	case *rpc.PermissionRequestMCP:
		in.ToolArgs = fmt.Sprint(r.Args) // not JSON, which escapes the texts
	case *rpc.PermissionRequestCustomTool:
		in.ToolArgs = fmt.Sprint(r.Args)
	}
	switch r := d.PromptRequest.(type) {
	case *rpc.PermissionPromptRequestPath:
		in.PathAccess = cmp.Or(string(r.AccessKind), "path")
		in.Command = cmp.Or(in.Command, deref(r.FullCommandText))
	case *rpc.PermissionPromptRequestCommands:
		in.Command = cmp.Or(in.Command, r.FullCommandText)
	case *rpc.PermissionPromptRequestURL:
		if !slices.Contains(in.URLs, r.URL) {
			in.URLs = append(in.URLs, r.URL)
		}
	}
	add := func(opt agentapi.Option, dec rpc.PermissionDecision) {
		in.Options = append(in.Options, opt)
		in.decisions[opt.ID] = dec
	}
	add(agentapi.Option{ID: approveOnce, Label: "Allow once", AllowOnce: hostMayAllow(d)}, &rpc.PermissionDecisionApproveOnce{ApprovedInteractively: copilot.Bool(true)})
	if dec, label, hint := sessionApproval(d.PromptRequest); dec != nil {
		add(agentapi.Option{ID: "approve_session", Label: label, Hint: hint}, dec)
	}
	add(agentapi.Option{ID: "reject", Label: "Deny", Reject: true}, &rpc.PermissionDecisionReject{})
	c.pending[d.RequestID] = in
	c.emitInteractionLocked(in)
}

// shellStartArgs are the arguments of a bash call that change nothing in where
// its command starts.
var shellStartArgs = []string{"command", "description", "mode", "initial_wait"}

// noteShellDir keeps the folder that the main agent's shell call in starts in,
// because the CLI does not put it into the permission request (1.0.129). The CLI
// starts each command afresh in the session's folder, which the hook names. A
// call that names a shell (shellId) can run where that one was made, and what an
// argument not known here does is not known: then the request has no folder, nor
// has it one after a call that did not run (allowed).
func (c *conversation) noteShellDir(in copilot.PreToolUseHookInput, allowed bool) {
	if in.AgentID != "" || in.ToolCallID == "" {
		return
	}
	args, _ := in.ToolArgs.(map[string]any)
	known := allowed && in.ToolName == "bash" && args != nil
	for arg := range args {
		known = known && slices.Contains(shellStartArgs, arg)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.shellDirs, in.ToolCallID)
	if !known {
		return
	}
	if c.shellDirs == nil || len(c.shellDirs) >= maxToolCalls {
		c.shellDirs = map[string]string{}
	}
	c.shellDirs[in.ToolCallID] = in.WorkingDirectory
}

// approveOnce is the option that allows one request and nothing more.
const approveOnce = "approve_once"

// needsPerson reports whether d waits for a person in every mode: a managed
// policy marks it, on the request or on its prompt, or this SDK cannot read
// it. No approval policy of the runtime takes that away.
func needsPerson(d *rpc.PermissionRequestedData) bool {
	_, raw := d.PermissionRequest.(*rpc.RawPermissionRequest)
	return raw || d.PermissionRequest == nil || readPermissionFields(d.PermissionRequest).ManagedApprovalRequired || readPermissionFields(d.PromptRequest).ManagedApprovalRequired
}

// hostMayAllow reports whether uam may allow d by itself, as Allow all does.
// The runtime's approval policy decides, except that it also refuses a
// request to leave the sandbox, which Allow all answers like any other.
func hostMayAllow(d *rpc.PermissionRequestedData) bool {
	return !needsPerson(d) && (d.ApprovalPolicy == nil || d.ApprovalPolicy.HostAutoApprovalAllowed || leavesSandbox(d))
}

// mayAcceptReview reports whether uam may act on the runtime's own approving
// review of d. The policy says so apart from what the host may allow by
// itself. A runtime without a policy leaves a request to leave the sandbox to
// a person.
func mayAcceptReview(d *rpc.PermissionRequestedData) bool {
	if needsPerson(d) {
		return false
	}
	if d.ApprovalPolicy != nil {
		return d.ApprovalPolicy.CanAcceptAssistedApproval
	}
	return !leavesSandbox(d)
}

// leavesSandbox reports whether d asks to run outside the CLI's sandbox.
func leavesSandbox(d *rpc.PermissionRequestedData) bool {
	return readPermissionFields(d.PermissionRequest).RequestSandboxBypass || readPermissionFields(d.PromptRequest).RequestSandboxBypass
}

// permissionCompletedLocked reports a permission the CLI resolved without
// this client (a hook, policy, or the turn ending).
func (c *conversation) permissionCompletedLocked(d *rpc.PermissionCompletedData) {
	in := c.pending[d.RequestID]
	if in == nil || in.reply != nil {
		return
	}
	end := ending{state: agentapi.InteractionExpired}
	if d.Result != nil {
		end.resolution = kindText(string(d.Result.Kind()))
		switch d.Result.Kind() {
		case rpc.PermissionResultKindApproved, rpc.PermissionResultKindApprovedForSession, rpc.PermissionResultKindApprovedForLocation:
			end.state = agentapi.InteractionAnswered
		case rpc.PermissionResultKindCancelled, rpc.PermissionResultKindDeniedNoApprovalRuleAndCouldNotRequestFromUser:
		default:
			end.state = agentapi.InteractionRejected
		}
	}
	if in.answering {
		in.ended = &end // the answer says more when it was the one taken (Respond)
		return
	}
	delete(c.pending, d.RequestID)
	in.State, in.Resolution = end.state, end.resolution
	c.emitInteractionLocked(in)
}

// maxSessionLabel bounds the button that allows for the session, in bytes. It is
// far below what the service keeps of an answer's text, which must equal it.
const maxSessionLabel = 200

// sessionApproval builds the "allow for this session" decision the same way
// the CLI's own prompt does, for the prompt kinds where that is unambiguous.
// URL (origin pattern computed natively), path, hook, workflow and extension
// prompts get no session option. The label and the hint name what the approval
// covers, from the approval itself; names that do not fit in the label stay in
// the hint, which the request shows above it.
func sessionApproval(pr rpc.PermissionPromptRequest) (dec rpc.PermissionDecision, label, hint string) {
	var approval rpc.PermissionDecisionApproveForSessionApproval
	var all, what, short string
	switch r := pr.(type) {
	case *rpc.PermissionPromptRequestCommands:
		if r.CanOfferSessionApproval && len(r.CommandIdentifiers) > 0 {
			approval = &rpc.PermissionDecisionApproveForSessionApprovalCommands{CommandIdentifiers: r.CommandIdentifiers}
			all, what = "all "+strings.Join(r.CommandIdentifiers, ", ")+" commands", "every "+strings.Join(r.CommandIdentifiers, " or ")+" command"
			short = "all commands of these kinds"
		}
	case *rpc.PermissionPromptRequestWrite:
		if r.CanOfferSessionApproval {
			approval = &rpc.PermissionDecisionApproveForSessionApprovalWrite{}
			all, what = "all writing of files", "every file write"
		}
	case *rpc.PermissionPromptRequestRead:
		approval = &rpc.PermissionDecisionApproveForSessionApprovalRead{}
		all, what = "all reading of files", "every file read"
	case *rpc.PermissionPromptRequestMCP:
		approval = &rpc.PermissionDecisionApproveForSessionApprovalMCP{ServerName: r.ServerName, ToolName: &r.ToolName}
		what, short = "the MCP tool "+r.ServerName+"/"+r.ToolName, "this MCP tool"
	case *rpc.PermissionPromptRequestMemory:
		approval = &rpc.PermissionDecisionApproveForSessionApprovalMemory{}
		what = "storing memories"
	case *rpc.PermissionPromptRequestCustomTool:
		approval = &rpc.PermissionDecisionApproveForSessionApprovalCustomTool{ToolName: r.ToolName}
		what, short = "the tool "+r.ToolName, "this tool"
	}
	if approval == nil {
		return nil, "", ""
	}
	// The names in it are the agent's own words.
	label = displaytext.Sanitize("Allow " + cmp.Or(all, what) + " in this session")
	if len(label) > maxSessionLabel {
		label = "Allow " + short + " in this session"
	}
	hint = displaytext.Sanitize("Allows " + what + " without asking until this Copilot session ends.")
	return &rpc.PermissionDecisionApproveForSession{Approval: approval}, label, hint
}

func describePermission(d *rpc.PermissionRequestedData) (title, detail string) {
	switch r := d.PromptRequest.(type) {
	case *rpc.PermissionPromptRequestCommands:
		detail = r.FullCommandText
		if r.Warning != nil {
			detail += "\n\nWarning: " + *r.Warning
		}
		return "Run shell command", detail + sandboxBypass(r.RequestSandboxBypass, r.RequestSandboxBypassReason)
	case *rpc.PermissionPromptRequestWrite:
		return "Write file", r.FileName + "\n\n" + r.Diff
	case *rpc.PermissionPromptRequestRead:
		return "Read file", r.Path
	case *rpc.PermissionPromptRequestPath:
		// The command is set only by a runtime that reports it (CLI 1.0.123).
		detail = strings.Join(r.Paths, "\n")
		if cmd := deref(r.FullCommandText); cmd != "" {
			detail += "\n\n" + cmd
		}
		return "Access paths outside the workspace", detail
	case *rpc.PermissionPromptRequestURL:
		return "Fetch URL", r.URL + sandboxBypass(r.RequestSandboxBypass, r.RequestSandboxBypassReason)
	case *rpc.PermissionPromptRequestMCP:
		// The display name only labels; approvals keep the server name.
		return "Run MCP tool " + cmp.Or(strings.TrimSpace(deref(r.ServerDisplayName)), r.ServerName) + "/" + r.ToolName, compactJSON(r.Args)
	case *rpc.PermissionPromptRequestCustomTool:
		return "Run tool " + r.ToolName, compactJSON(r.Args)
	case *rpc.PermissionPromptRequestMemory:
		return "Store memory", r.Fact
	case *rpc.PermissionPromptRequestHook:
		title, detail = "Confirm "+r.ToolName, compactJSON(r.ToolArgs)
		if command := hookShellCommand(r.ToolName, r.ToolArgs); command != "" {
			title, detail = "Run shell command", command
		}
		if r.HookMessage != nil {
			detail = *r.HookMessage + "\n\n" + detail
		}
		return title, detail
	}
	kind := "unknown"
	if d.PermissionRequest != nil {
		kind = string(d.PermissionRequest.Kind())
	}
	return "Permission request: " + kind, compactJSON(d.PermissionRequest)
}

// hookShellCommand is the command of a shell call a preToolUse hook asked
// about (uam asks for one that uses UAM itself); "" for any other call.
func hookShellCommand(tool string, args any) string {
	m, _ := args.(map[string]any)
	command, _ := m["command"].(string)
	if tool != "bash" && tool != "shell" && tool != "powershell" {
		return ""
	}
	return command
}

// permissionFields are the fields permission kinds share. They are read
// from a request's JSON, so a kind the SDK renames or cannot read still
// yields them.
type permissionFields struct {
	ToolCallID              string `json:"toolCallId"`
	Intention               string `json:"intention"`
	RequestSandboxBypass    bool   `json:"requestSandboxBypass"`
	ManagedApprovalRequired bool   `json:"managedApprovalRequired"`
	AssistedApproval        struct {
		Model string `json:"model"`
	} `json:"assistedApproval"`
}

func readPermissionFields(request any) (f permissionFields) {
	raw, _ := json.Marshal(request)
	_ = json.Unmarshal(raw, &f)
	return f
}

// noIntention is the CLI's intention for a shell command the model gave no
// reason for (CLI 1.0.129).
const noIntention = "Running command"

// permissionIntention is the model's stated reason for a shell, write, read
// or URL request, bounded for one line in the permission card. Without one
// it is the CLI's own summary of what a shell command does, which the CLI has
// a model write for a command its Assisted reviewer did not approve.
func permissionIntention(d *rpc.PermissionRequestedData) string {
	intention := strings.TrimSpace(displaytext.Sanitize(readPermissionFields(d.PromptRequest).Intention))
	if intention == "" || intention == noIntention {
		intention = cmp.Or(commandSummary(deref(d.CommandSummary)), intention)
	}
	return clip(intention, maxIntention)
}

// commandSummary puts the CLI's command summary, a sentence or a few bullet
// lines, on one line.
func commandSummary(summary string) string {
	var parts []string
	for line := range strings.Lines(displaytext.SanitizeText(summary)) {
		if line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "- ")); line == "" {
			continue
		}
		if n := len(parts); n > 0 && !strings.ContainsAny(parts[n-1][len(parts[n-1])-1:], ".:;!?") {
			parts[n-1] += "."
		}
		parts = append(parts, line)
	}
	return strings.Join(parts, " ")
}

// permissionToolCallID returns the tool call a permission request is for,
// or "" when the request does not say. It is the ToolCallID of the tool
// execution events, which the transcript uses as the tool item's ID.
func permissionToolCallID(pr rpc.PermissionRequest) string {
	return strings.TrimSpace(readPermissionFields(pr).ToolCallID)
}

func sandboxBypass(requested *bool, reason *string) string {
	if requested == nil || !*requested {
		return ""
	}
	s := "\n\nRequests to run outside the sandbox."
	if reason != nil {
		s += " " + *reason
	}
	return s
}

// kindText turns a CLI result kind such as "denied-interactively-by-user"
// into display text.
func kindText(kind string) string {
	text := strings.ReplaceAll(kind, "-", " ")
	if text == "" {
		return text
	}
	return strings.ToUpper(text[:1]) + text[1:]
}
