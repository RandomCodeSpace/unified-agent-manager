package copilot

import (
	"encoding/json"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

// The durable tool events give both live updates and history the same item.
// Only the host tool can deliver a report. A same-named MCP tool, a message
// copied from the conversation or a failed call must never create one.
func (t *transcript) startReport(d *rpc.ToolExecutionStartData, sender, input string) {
	if d.ToolCallID == "" || d.MCPServerName != nil || d.MCPConfigServerName != nil || d.MCPToolName != nil {
		return
	}
	var args struct {
		Message string `json:"message"`
	}
	if json.Unmarshal([]byte(input), &args) != nil || len(args.Message) > agentapi.MaxSubagentReportBytes || strings.TrimSpace(args.Message) == "" {
		return
	}
	if t.reports == nil {
		t.reports = map[string]agentapi.Item{}
	}
	t.reports[d.ToolCallID] = agentapi.Item{Kind: agentapi.ItemNotice, SubagentMessage: &agentapi.SubagentMessage{ID: sender}, Text: args.Message}
}

func (t *transcript) finishReport(ev copilot.SessionEvent, d *rpc.ToolExecutionCompleteData) (agentapi.Item, bool) {
	msg, pending := t.reports[d.ToolCallID]
	delete(t.reports, d.ToolCallID)
	if !pending || !d.Success || msg.SubagentMessage.ID != agentOf(ev) {
		return agentapi.Item{}, false
	}
	msg.ID, msg.Time = ev.ID, ev.Timestamp
	return msg, true
}
