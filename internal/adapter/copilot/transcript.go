package copilot

import (
	"cmp"
	"encoding/base64"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/dustin/go-humanize"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// transcript maps session events to transcript items. It keeps running tool
// calls by id so start, live output and final results upsert one item.
type transcript struct {
	// The CLI attributes messages from the main agent to its session ID.
	sessionID string
	// Reports wait for successful execution before reaching the main timeline.
	reports     map[string]agentapi.Item
	completions completionTrace
	// planReviews is bounded review metadata, never the full plan bodies.
	planReviews map[string]agentapi.PlanReview
	tools       map[string]*agentapi.ToolCall
	// toolAgents records starts so progress cannot invent a call or attach
	// one agent's status to another agent's call.
	toolAgents map[string]string
	// ended holds the IDs of recently completed tool calls. A shell command
	// a steer moved to the background completes its call at once, then keeps
	// streaming output under the same ID; that must not reopen it.
	ended map[string]struct{}
	// shells holds the live output of running shell calls by ID.
	shells map[string]*shellOutput
	// assets holds recent session.binary_asset events by asset ID. The CLI
	// records one just before the tool completion that names it.
	assets map[string]*rpc.SessionBinaryAssetData
	// reasoned marks each agent that streamed reasoning since its last
	// assistant message, so that message's recorded reasoningText is not
	// shown a second time.
	reasoned map[string]bool
	// stepStart is when each agent's current model call began
	// (assistant.turn_start), the start of the thinking it records.
	stepStart map[string]time.Time
	// whole keeps texts whole; otherwise they are clipped, the item marked
	// Clipped, and clippedInput holds the running tool calls whose input was.
	whole        bool
	clippedInput map[string]bool
	// hidden holds the running skill tool calls, which are not transcript
	// items, each with its agent.
	hidden map[string]string
	// longest is the length of the main agent's longest reply since the
	// owner's last prompt; promoted records, by receipt ID, whether a
	// receipt's summary became a reply.
	longest  int
	promoted map[string]bool
	// live holds when each message and tool event of a Copilot Fusion turn
	// arrived, until Fusion records that event again at its commit.
	live map[string]time.Time
	// ownSkillCut is whether the CLI last cut skills to fit a budget of 1
	// character: skillListBudget as uam sets it, to list skills by name.
	ownSkillCut bool
	// agentModel is the model the main agent used before its last model
	// change by an agent selection, while uam's change back may follow;
	// agentNotices are the main "Model changed" notices recorded since
	// (agentModelNotices).
	agentModel   *string
	agentNotices []agentapi.Item
	// lastText is each subagent's last message, until the news of its end.
	lastText map[string]string
	// kept is the message that keeps the cache active while it has no answer
	// (keptItems). news is set from the news of a subagent or shell
	// to the main agent's model call that answers it: that call's start, or
	// its end when it took the news.
	kept *keptMessage
	news bool
}

// subagentEnd is the end a system notification tells, nil for any other
// news. An agent that can be written to again goes idle at its end.
func subagentEnd(kind rpc.SystemNotification) *agentapi.SubagentEnd {
	switch k := kind.(type) {
	case *rpc.SystemNotificationAgentCompleted:
		return &agentapi.SubagentEnd{ID: k.AgentID, Name: agentName(k.DisplayName, k.Description, k.AgentType), Failed: k.Status == rpc.SystemNotificationAgentCompletedStatusFailed}
	case *rpc.SystemNotificationAgentIdle:
		return &agentapi.SubagentEnd{ID: k.AgentID, Name: agentName(k.DisplayName, k.Description, k.AgentType)}
	}
	return nil
}

func agentName(display, description *string, kind string) string {
	return clip(displaytext.Sanitize(cmp.Or(deref(display), deref(description), kind)), maxErrorText)
}

func (t *transcript) isHidden(id string) bool {
	_, ok := t.hidden[id]
	return ok
}

// clip bounds s unless t keeps texts whole, and reports whether it cut.
func (t *transcript) clip(s string, n int) (string, bool) {
	if t.whole {
		return s, false
	}
	out := clip(s, n)
	return out, len(out) < len(s)
}

// maxNewsText bounds the subagent's last message in the news of its end: its
// own transcript has the rest.
const maxNewsText = 8 << 10

// maxEndedTools bounds transcript.ended. Forgetting older IDs only lets
// shell output that arrives very late reopen its tool call.
const maxEndedTools = 1024

// maxAssets bounds transcript.assets. A tool result that names a forgotten
// asset reports the image by its digest alone.
const maxAssets = 64

func newTranscript() *transcript {
	return &transcript{tools: map[string]*agentapi.ToolCall{}, toolAgents: map[string]string{}, ended: map[string]struct{}{}, shells: map[string]*shellOutput{}, assets: map[string]*rpc.SessionBinaryAssetData{}, reasoned: map[string]bool{}, stepStart: map[string]time.Time{}, clippedInput: map[string]bool{}, hidden: map[string]string{}, live: map[string]time.Time{}, lastText: map[string]string{}}
}

// items maps one event to its transcript items. An assistant message whose
// agent streamed no reasoning since its previous message yields the
// message's recorded reasoningText as a reasoning item first: the CLI records
// reasoning only there, so this is how thinking comes back from history. A
// live turn streams assistant.reasoning before the message, and that item
// already holds the text.
func (t *transcript) items(ev copilot.SessionEvent) []agentapi.Item {
	t.completions.observe(ev)
	_, start := ev.Data.(*rpc.ToolExecutionStartData)
	if t.relive(&ev) && start {
		// The call's state is rebuilt for its completion, which follows.
		t.item(ev)
		return nil
	}
	var out []agentapi.Item
	if agentOf(ev) == "" {
		var done bool
		if out, done = t.keptItems(ev); done {
			return out
		}
	}
	if _, ok := ev.Data.(*rpc.AssistantTurnStartData); ok {
		t.stepStart[agentOf(ev)] = ev.Timestamp
	}
	if d, ok := ev.Data.(*rpc.AssistantMessageData); ok {
		agentID := agentOf(ev)
		if text := reasoningText(d); text != "" && !t.reasoned[agentID] {
			out = append(out, agentapi.Item{ID: reasoningItemID(d.MessageID), Kind: agentapi.ItemReasoning, Text: text, Time: t.thoughtStart(agentID, ev.Timestamp), EndedAt: ev.Timestamp, AgentID: agentID})
		}
		delete(t.reasoned, agentID)
		if agentID == "" {
			t.longest = max(t.longest, len(d.Content))
		}
	}
	if d, ok := ev.Data.(*rpc.UserMessageData); ok && agentOf(ev) == "" && (d.Delivery == nil || *d.Delivery != rpc.UserMessageDeliverySteering) && (d.IsAutopilotContinuation == nil || !*d.IsAutopilotContinuation) && !fromUAM(d) && !autopilotNudge(d) {
		t.longest = 0
	}
	if _, ok := ev.Data.(*rpc.AbortData); ok && agentOf(ev) == "" {
		// Recorded history: the live turn's end closes them (finishTurnLocked).
		out = append(out, t.stopOpen(ev.Timestamp)...)
	}
	if it, ok := t.item(ev); ok {
		if reply, ok := t.completionReply(ev, &it); ok {
			out = append(out, reply)
		}
		out = append(out, it)
		if done, ok := ev.Data.(*rpc.ToolExecutionCompleteData); ok && len(t.reports) > 0 {
			if msg, sent := t.finishReport(ev, done); sent {
				out = append(out, msg)
			}
		}
	}
	return t.agentModelNotices(ev, out)
}

// agentModelNotices leaves out the "Model changed" notices of a custom
// agent's own model that uam replaced at once with the Thread's model
// (selectAgentKeepingModel). The CLI records the agent selection's model
// change (ModelChangeSource "agent") and its notice, then uam's change back
// to the model used before. The notices wait for that change back. Another
// model change, a prompt, a resume or any other item shows them, so a
// restore that failed still shows its notice. out is ev's items.
func (t *transcript) agentModelNotices(ev copilot.SessionEvent, out []agentapi.Item) []agentapi.Item {
	main := agentOf(ev) == ""
	if d, ok := ev.Data.(*rpc.SessionModelChangeData); ok && main {
		before := t.agentModel
		held := t.modelNotices()
		if d.Source != nil && *d.Source == rpc.ModelChangeSourceAgent {
			if d.PreviousModel != nil {
				model := *d.PreviousModel
				t.agentModel = &model
			}
		} else if before != nil && d.NewModel == *before {
			held = nil
		}
		return append(held, out...)
	}
	if t.agentModel == nil {
		return out
	}
	switch d := ev.Data.(type) {
	case *rpc.SessionInfoData:
		if main && d.InfoType == "model" {
			t.agentNotices = append(t.agentNotices, out...)
			return nil
		}
	case *rpc.UserMessageData, *rpc.SessionResumeData, *rpc.SessionStartData:
		if main {
			return append(t.modelNotices(), out...)
		}
	}
	if len(out) > 0 {
		return append(t.modelNotices(), out...)
	}
	return out
}

// modelNotices returns the notices agentModelNotices holds, which then
// show, and ends the wait for a change back.
func (t *transcript) modelNotices() []agentapi.Item {
	held := t.agentNotices
	t.agentModel, t.agentNotices = nil, nil
	return held
}

// completionReply is an accepted main-agent receipt's summary as the turn's
// reply when it is longer than every reply since the owner's prompt it
// answers: autopilot agents often put their whole answer there, after short
// progress notes at most. It is whole and Markdown like any reply, and the
// receipt then leaves the summary out. A summary of a reply above stays in
// the receipt's facts. The same receipt delivered again yields the same
// items.
func (t *transcript) completionReply(ev copilot.SessionEvent, it *agentapi.Item) (agentapi.Item, bool) {
	d, ok := ev.Data.(*rpc.SessionTaskCompleteData)
	if !ok || it.AgentID != "" || it.Completion == nil || it.Completion.Decision != agentapi.CompletionAccepted || d.Summary == nil {
		return agentapi.Item{}, false
	}
	// A late receipt of an earlier turn is not this turn's reply.
	if u := it.Completion.UserItemID; u == "" || u != t.completions.users[""] {
		return agentapi.Item{}, false
	}
	text := it.Completion.Summary // bounded once, in completion
	// Which reply is longer is judged on the whole summary: the cut and its
	// marker must not change the turn's reply.
	whole := len(displaytext.TrimBlock(displaytext.SanitizeText(*d.Summary)))
	reply, seen := t.promoted[ev.ID]
	if !seen {
		reply = text != "" && whole > t.longest
		if ev.ID != "" {
			if t.promoted == nil || len(t.promoted) >= maxCompletionEvents {
				t.promoted = map[string]bool{}
			}
			t.promoted[ev.ID] = reply
		}
	}
	if !reply {
		return agentapi.Item{}, false
	}
	t.longest = max(t.longest, whole)
	it.Completion.Summary = "" // shown once, as the reply
	return agentapi.Item{ID: "completion-reply:" + it.ID, Kind: agentapi.ItemAssistant, Text: text, Time: it.Time}, true
}

// relive gives an event that Copilot Fusion records again the time of the
// copy it delivered live, and reports such a record. Fusion delivers a turn's
// messages and tool events as they happen, unrecorded, then records them all
// at its commit under the same IDs, stamped with the commit's time.
func (t *transcript) relive(ev *copilot.SessionEvent) bool {
	var id string
	var fusion *rpc.FusionAttribution
	switch d := ev.Data.(type) {
	case *rpc.AssistantMessageData:
		id, fusion = "message:"+d.MessageID, d.Fusion
	case *rpc.ToolExecutionStartData:
		id, fusion = "start:"+d.ToolCallID, d.Fusion
	case *rpc.ToolExecutionCompleteData:
		id, fusion = "complete:"+d.ToolCallID, d.Fusion
	case *rpc.SessionFusionCompletedData:
		clear(t.live) // what a discarded draft left
	}
	if fusion == nil {
		return false
	}
	if ev.Ephemeral != nil && *ev.Ephemeral {
		t.live[id] = ev.Timestamp
		return false
	}
	at, ok := t.live[id]
	if ok {
		ev.Timestamp = at
		delete(t.live, id)
	}
	return ok
}

// thoughtStart is when the agent's current model call began: the CLI
// records thinking only with its end, and that call is where it ran.
func (t *transcript) thoughtStart(agentID string, end time.Time) time.Time {
	if at := t.stepStart[agentID]; !at.IsZero() && !at.After(end) {
		return at
	}
	return end
}

// streamedReasoning notes that an agent's reasoning arrived live, ahead of
// the message it belongs to.
func (t *transcript) streamedReasoning(agentID string) {
	t.reasoned[agentID] = true
}

func reasoningText(d *rpc.AssistantMessageData) string {
	if d.ReasoningText == nil {
		return ""
	}
	return strings.TrimSpace(*d.ReasoningText)
}

// autopilotNudge reports whether d is a nudge of the CLI's autopilot loop
// recorded without the continuation flag: no text and no attachment. Like a
// flagged continuation, it is no prompt of the owner's.
func autopilotNudge(d *rpc.UserMessageData) bool {
	return d.Source != nil && *d.Source == autopilotSource && strings.TrimSpace(d.Content) == "" && len(d.Attachments) == 0
}

// item is the transcript item of one event, and false for an event that gives
// none. The kinds that take more than a few lines have a function below.
func (t *transcript) item(ev copilot.SessionEvent) (agentapi.Item, bool) {
	it := agentapi.Item{Time: ev.Timestamp, AgentID: agentOf(ev)}
	ok := true
	switch d := ev.Data.(type) {
	case *rpc.ExitPlanModeRequestedData, *rpc.ExitPlanModeCompletedData, *rpc.HumanResponseRecordedData:
		return t.planItem(ev)
	case *rpc.SessionStartData:
		t.sessionID = d.SessionID
		return it, false
	case *rpc.UserMessageData:
		userItem(ev.ID, d, &it)
		if it.AgentID != "" && it.Kind == agentapi.ItemUser && d.Source != nil {
			if id, ok := strings.CutPrefix(*d.Source, "agent-"); ok && id != "" {
				it.SubagentMessage = &agentapi.SubagentMessage{ID: id, Thread: id == t.sessionID}
			}
		}
	case *rpc.AssistantMessageData:
		if d.Content == "" { // tool-call-only message
			return it, false
		}
		it.ID, it.Kind, it.Text = d.MessageID, agentapi.ItemAssistant, d.Content
		if it.AgentID != "" {
			t.lastText[it.AgentID] = clip(d.Content, maxNewsText)
		}
	case *rpc.AssistantReasoningData:
		t.streamedReasoning(it.AgentID)
		it.ID, it.Kind, it.Text = reasoningItemID(d.ReasoningID), agentapi.ItemReasoning, d.Content
		it.Time, it.EndedAt = t.thoughtStart(it.AgentID, ev.Timestamp), ev.Timestamp

	// Tool calls.
	case *rpc.ToolExecutionStartData:
		ok = t.toolStarted(d, &it)
	case *rpc.PermissionRequestedData:
		// Recorded history only (live permissions are handled before this):
		// a call still waiting on permission never ran, so it reads pending.
		ok = t.permissionWait(permissionToolCallID(d.PermissionRequest), agentapi.ToolRunning, agentapi.ToolPending, &it)
	case *rpc.PermissionCompletedData:
		ok = t.permissionEnded(d, &it)
	case *rpc.ToolExecutionProgressData:
		ok = !t.isHidden(d.ToolCallID) && t.toolProgress(d, &it)
	case *rpc.ToolShellOutputData:
		ok = !t.isHidden(d.ToolCallID) && t.shellOutput(d, &it)
	case *rpc.ToolExecutionCompleteData:
		ok = t.toolCompleted(ev, d, &it)

	// Notices.
	case *rpc.SessionCompactionCompleteData:
		t.compactionNotice(ev.ID, d, &it)
	case *rpc.SessionTruncationData:
		it.ID, it.Kind, it.Text = ev.ID, agentapi.ItemNotice, fmt.Sprintf("Conversation truncated: %d messages and %d tokens removed.", d.MessagesRemovedDuringTruncation, d.TokensRemovedDuringTruncation)
	case *rpc.SessionTaskCompleteData:
		it.Completion = t.completion(ev, d)
		if it.Completion == nil {
			return it, false
		}
		it.ID, it.Kind, it.Text = ev.ID, agentapi.ItemNotice, completionNotice(it.Completion)
	case *rpc.SystemNotificationData:
		// Recorded where the agent takes the news, and only for what came by
		// itself: a result it waited for is its call's.
		if it.SubagentEnd = subagentEnd(d.Kind); it.SubagentEnd == nil {
			return it, false
		}
		it.ID, it.Kind, it.Text = ev.ID, agentapi.ItemNotice, t.lastText[it.SubagentEnd.ID]
		delete(t.lastText, it.SubagentEnd.ID)
	case *rpc.SessionErrorData:
		it.ID, it.Kind, it.Text = ev.ID, agentapi.ItemNotice, "Error: "+displaytext.Sanitize(d.Message)
	case *rpc.SessionInfoData, *rpc.SessionWarningData:
		// The CLI warns of a cut right after the skill load that reports it
		// (1.0.123, 1.0.124). A cut to uam's own budget is no news; any other
		// budget is the owner's or the CLI's own, and its warning shows.
		if w, warning := d.(*rpc.SessionWarningData); warning && w.WarningType == "skill_budget" && t.ownSkillCut {
			return it, false
		}
		it.ID, it.Kind = ev.ID, agentapi.ItemNotice
		it.Text, ok = noticeText(d)

	// No item, but a later event's item needs what they say.
	case *rpc.SessionSkillsLoadedData:
		t.ownSkillCut = d.Truncation != nil && d.Truncation.CharBudget == 1
		return it, false
	case *rpc.SessionBinaryAssetData:
		if len(t.assets) >= maxAssets {
			clear(t.assets)
		}
		t.assets[d.AssetID] = d
		return it, false
	default:
		return it, false
	}
	return it, ok
}

// userItem fills in the item of a user message, id its event's ID: the
// owner's prompt or steer, or a note for a continuation that has no text of
// the owner's.
func userItem(id string, d *rpc.UserMessageData, it *agentapi.Item) {
	it.ID, it.Kind, it.Text = id, agentapi.ItemUser, d.Content
	if strings.TrimSpace(it.Text) == "" {
		it.Text = "" // the space an attachment-only Send carries
	}
	if d.MessageID != nil && *d.MessageID != "" {
		it.ID = *d.MessageID
	}
	if stallContinuation(d) {
		// uam's continuation of a stalled request reads as its note.
		it.Kind = agentapi.ItemNotice
		return
	}
	if keepsCache(d) {
		it.Kind, it.Text, it.KeptCache = agentapi.ItemNotice, keptNote, true
		return
	}
	it.Attachments = blobAttachments(d.Attachments, d.SupportedNativeDocumentMIMETypes, d.NativeDocumentPathFallbackPaths)
	if d.Delivery != nil && *d.Delivery == rpc.UserMessageDeliverySteering {
		it.Delivery = agentapi.DeliverySteer
	} else if d.IsAutopilotContinuation != nil && *d.IsAutopilotContinuation {
		if it.Text == "" && len(it.Attachments) == 0 {
			// The CLI's nudge shows no text of its own: a note, not an
			// empty message from the owner.
			it.Kind, it.Text = agentapi.ItemNotice, "Autopilot continued."
			return
		}
		it.Delivery = agentapi.DeliveryAutopilot
	} else if autopilotNudge(d) {
		// The same nudge recorded without the flag, as a /goal or
		// /autopilot run with an objective records it.
		it.Kind, it.Text = agentapi.ItemNotice, "Autopilot continued."
	}
}

// compactionNotice fills in the note of a compaction's end, id its event's ID.
func (t *transcript) compactionNotice(id string, d *rpc.SessionCompactionCompleteData, it *agentapi.Item) {
	it.ID, it.Kind, it.Text = id, agentapi.ItemNotice, "Compacted the conversation."
	if d.TokensRemoved != nil && *d.TokensRemoved > 0 {
		it.Text = "Compacted the conversation · freed " + humanize.Comma(*d.TokensRemoved) + " tokens."
	}
	if !d.Success {
		it.Text = "Compacting the conversation failed."
		if d.Error != nil {
			text, cut := t.clip(displaytext.Sanitize(*d.Error), maxErrorText)
			it.Text, it.Clipped = "Compacting the conversation failed: "+text, cut
		}
	}
}

// toolStarted fills in the item of a tool call that starts and keeps the call
// until its end; false for a skill's.
func (t *transcript) toolStarted(d *rpc.ToolExecutionStartData, it *agentapi.Item) bool {
	delete(t.reports, d.ToolCallID)
	if d.ToolName == skillTool {
		// Loading a skill is bookkeeping, not work: skillLoad reports it.
		t.hidden[d.ToolCallID] = it.AgentID
		return false
	}
	input, cut := t.clip(compactJSON(d.Arguments), maxToolText)
	if d.ToolName == agentapi.SubagentReportTool && it.AgentID != "" && !cut {
		t.startReport(d, it.AgentID, input)
	}
	tc := &agentapi.ToolCall{Name: d.ToolName, Status: agentapi.ToolRunning, Input: input}
	t.tools[d.ToolCallID] = tc
	t.toolAgents[d.ToolCallID] = it.AgentID
	delete(t.ended, d.ToolCallID) // a new call reusing an ended ID
	delete(t.shells, d.ToolCallID)
	if cut {
		t.clippedInput[d.ToolCallID] = true
	} else {
		delete(t.clippedInput, d.ToolCallID)
	}
	it.ID, it.Kind, it.Tool, it.Clipped = d.ToolCallID, agentapi.ItemTool, cloneTool(tc), cut
	return true
}

// permissionEnded fills in the item of a call whose permission request ended:
// it runs, or its completion says why not. False when no call waited.
func (t *transcript) permissionEnded(d *rpc.PermissionCompletedData, it *agentapi.Item) bool {
	if d.ToolCallID == nil || !t.permissionWait(*d.ToolCallID, agentapi.ToolPending, agentapi.ToolRunning, it) {
		return false
	}
	if d.Result != nil && d.Result.Kind() == rpc.PermissionResultKindDeniedNoApprovalRuleAndCouldNotRequestFromUser {
		// What a client closing mid-prompt (uam stopping) records; the completion keeps it.
		t.tools[*d.ToolCallID].Unasked, it.Tool.Unasked = true, true
	}
	return true
}

// toolCompleted fills in the item of a tool call that ended, with its result,
// and forgets the call; false for a skill's.
func (t *transcript) toolCompleted(ev copilot.SessionEvent, d *rpc.ToolExecutionCompleteData, it *agentapi.Item) bool {
	if t.isHidden(d.ToolCallID) {
		delete(t.hidden, d.ToolCallID)
		return false
	}
	if _, started := t.tools[d.ToolCallID]; started {
		it.EndedAt = ev.Timestamp
	}
	tc := t.tool(d.ToolCallID)
	delete(t.tools, d.ToolCallID)
	delete(t.toolAgents, d.ToolCallID)
	if len(t.ended) >= maxEndedTools {
		clear(t.ended)
	}
	t.ended[d.ToolCallID] = struct{}{}
	delete(t.shells, d.ToolCallID)
	tc.Status, tc.Tail, tc.Progress = agentapi.ToolCompleted, nil, ""
	tc.EditEventID, tc.FileEdits, tc.FileEditsTruncated = nativeFileEdits(ev.ID, d)
	cut := false
	if d.Result != nil {
		tc.Output, cut = t.clip(nativeConciseResult(d, tc.FileEdits), maxToolText)
		it.Images, tc.SavedOutput = t.images(d.Result), savedOutput(d.Result)
		if d.Success && tc.Name == declarationToolName {
			tc.Declaration = parseDeclarationResult(d.Result.Content)
		}
	}
	if d.ShellExecution != nil {
		code := int(d.ShellExecution.ExitCode)
		tc.ExitCode = &code
	}
	if !d.Success {
		tc.Status = agentapi.ToolFailed
		if d.Error != nil {
			tc.Output, cut = t.clip(d.Error.Message, maxToolText)
		}
	}
	it.ID, it.Kind, it.Tool, it.Clipped = d.ToolCallID, agentapi.ItemTool, tc, cut || t.clippedInput[d.ToolCallID]
	delete(t.clippedInput, d.ToolCallID)
	return true
}

const (
	// autopilotSource is the source the CLI gives the messages its autopilot
	// loop sends.
	autopilotSource = "autopilot"
	// skillTool is the CLI tool the agent loads a skill with.
	skillTool = "skill"
	// maxSkillName and maxSkillDescription bound a load's display text in
	// bytes; 1024 is the most a SKILL.md description may hold.
	maxSkillName        = 256
	maxSkillDescription = 1024
)

// skillLoad reports a skill.invoked event as a load: the name and the
// description, as display metadata, even in a whole-history window. Never
// retain the skill body or resolve a recorded body's reference for it.
func skillLoad(ev copilot.SessionEvent) (agentapi.SkillLoad, bool) {
	var name string
	var description *string
	switch d := ev.Data.(type) {
	case *rpc.SkillInvokedData:
		name, description = d.Name, d.Description
	case *rpc.SkillInvokedRefData:
		name, description = d.Name, d.Description
	default:
		return agentapi.SkillLoad{}, false
	}
	name = clip(strings.TrimSpace(displaytext.Sanitize(name)), maxSkillName)
	if name == "" {
		return agentapi.SkillLoad{}, false
	}
	load := agentapi.SkillLoad{ID: ev.ID, AgentID: agentOf(ev), Name: name, At: ev.Timestamp}
	if description != nil {
		load.Description = clip(strings.TrimSpace(displaytext.Sanitize(*description)), maxSkillDescription)
	}
	return load, true
}

// permissionWait moves the started call id from status from to status to
// and reports the updated item; false when the call is not in from.
func (t *transcript) permissionWait(id string, from, to agentapi.ToolStatus, it *agentapi.Item) bool {
	tc := t.tools[id]
	if tc == nil || tc.Status != from || t.toolAgents[id] != it.AgentID {
		return false
	}
	tc.Status = to
	it.ID, it.Kind, it.Tool, it.Clipped = id, agentapi.ItemTool, cloneTool(tc), t.clippedInput[id]
	return true
}

func (t *transcript) toolProgress(d *rpc.ToolExecutionProgressData, it *agentapi.Item) bool {
	agent, started := t.toolAgents[d.ToolCallID]
	tc := t.tools[d.ToolCallID]
	if !started || agent != it.AgentID || tc == nil || tc.Status != agentapi.ToolRunning {
		return false
	}
	text := clip(strings.TrimSpace(displaytext.Sanitize(d.ProgressMessage)), 512)
	if text == "" || text == tc.Progress {
		return false
	}
	tc.Progress = text
	cut := t.clippedInput[d.ToolCallID]
	if sh := t.shells[d.ToolCallID]; sh != nil {
		cut = cut || sh.clipped
	}
	it.ID, it.Kind, it.Tool, it.Clipped = d.ToolCallID, agentapi.ItemTool, cloneTool(tc), cut
	return true
}

// images returns the images a tool result carried: its image content blocks
// and its model-facing binary results. A live result holds the bytes. A
// recorded one names a session.binary_asset event by its asset ID,
// "sha256:<hex>" of the bytes; without that event only the digest is known.
func (t *transcript) images(r *rpc.ToolExecutionCompleteResult) []agentapi.Image {
	var out []agentapi.Image
	add := func(data, mime string) {
		b, err := base64.StdEncoding.DecodeString(data)
		if err != nil || len(b) == 0 {
			return
		}
		out = append(out, agentapi.Image{MIME: mime, Data: b})
	}
	for _, c := range r.Contents {
		if img, ok := c.(*rpc.ToolExecutionCompleteContentImage); ok {
			add(img.Data, img.MIMEType)
		}
	}
	for _, b := range r.BinaryResultsForLlm {
		if b == nil || b.Type() != rpc.PersistedBinaryResultTypeImage {
			continue
		}
		switch b := b.(type) {
		case *rpc.PersistedBinaryImage:
			add(b.Data, b.MIMEType)
		case *rpc.BinaryAssetReference:
			if a := t.assets[b.AssetID]; a != nil {
				add(a.Data, a.MIMEType)
			} else if digest, ok := strings.CutPrefix(b.AssetID, "sha256:"); ok {
				out = append(out, agentapi.Image{MIME: b.MIMEType, SHA256: strings.ToLower(digest)})
			}
		}
	}
	return out
}

// stopOpen marks the main agent's calls still open as stopped, when its turn
// was aborted, and returns their items in ID order. The CLI reports no end
// for a call an abort interrupted. They stay known, so an end reported late
// still finds its call.
// shortcut: a subagent's open calls are left as they are; close them with
// the subagent if a stopped one ever leaves a call running.
func (t *transcript) stopOpen(at time.Time) []agentapi.Item {
	var out []agentapi.Item
	for _, id := range slices.Sorted(maps.Keys(t.tools)) {
		tc := t.tools[id]
		if agent, started := t.toolAgents[id]; !started || agent != "" || tc.Status != agentapi.ToolRunning && tc.Status != agentapi.ToolPending {
			continue
		}
		tc.Status, tc.Tail, tc.Progress = agentapi.ToolStopped, nil, ""
		out = append(out, agentapi.Item{ID: id, Kind: agentapi.ItemTool, Tool: cloneTool(tc), Clipped: t.clippedInput[id], Time: at, EndedAt: at})
	}
	return out
}

func (t *transcript) tool(id string) *agentapi.ToolCall {
	tc := t.tools[id]
	if tc == nil { // started before this client attached
		tc = &agentapi.ToolCall{Status: agentapi.ToolRunning}
		t.tools[id] = tc
	}
	return tc
}

func cloneTool(tc *agentapi.ToolCall) *agentapi.ToolCall {
	v := *tc
	v.FileEdits = slices.Clone(tc.FileEdits)
	return &v
}

// reasoningItemID keeps reasoning items apart from the message they precede.
func reasoningItemID(id string) string { return "reasoning:" + id }
