package copilot

import (
	"strings"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The news that a background subagent ended is a notice where the main agent
// took it, with the subagent's last message, live and from the record. News of
// another kind shows nothing.
func TestSubagentEndIsANoticeWhereTheMainAgentTookIt(t *testing.T) {
	t.Parallel()
	said := func(id, agent, text string) copilot.SessionEvent {
		e := ev(id, &rpc.AssistantMessageData{MessageID: id, Content: text})
		if agent != "" {
			e.AgentID = &agent
		}
		return e
	}
	name := "Link check"
	news := func(id string, kind rpc.SystemNotification) copilot.SessionEvent {
		return ev(id, &rpc.SystemNotificationData{Content: "<system_notification>done</system_notification>", Kind: kind})
	}
	events := []copilot.SessionEvent{
		said("m1", "", "I started two."),
		said("s1", "links", "I look."),
		said("s2", "links", "63 links, one is broken.\n\nIt is in a.md."),
		said("s3", "types", strings.Repeat("x", maxNewsText+1)),
		news("n0", &rpc.SystemNotificationShellCompleted{ShellID: "sh"}),
		news("n1", &rpc.SystemNotificationAgentCompleted{AgentID: "links", AgentType: "explore", DisplayName: &name, Status: rpc.SystemNotificationAgentCompletedStatusCompleted}),
		news("n2", &rpc.SystemNotificationAgentCompleted{AgentID: "types", AgentType: "task", Status: rpc.SystemNotificationAgentCompletedStatusFailed}),
		news("n3", &rpc.SystemNotificationAgentIdle{AgentID: "links", AgentType: "explore", Description: &name}),
		said("m2", "", "One link is broken."),
	}
	tr := newTranscript()
	var got []agentapi.Item
	for _, e := range events {
		got = append(got, tr.items(e)...)
	}
	var ids []string
	for _, it := range got {
		ids = append(ids, it.ID)
	}
	if strings.Join(ids, " ") != "m1 s1 s2 s3 n1 n2 n3 m2" {
		t.Fatalf("items = %q", ids)
	}
	want := []agentapi.SubagentEnd{{ID: "links", Name: "Link check"}, {ID: "types", Name: "task", Failed: true}, {ID: "links", Name: "Link check"}}
	for i, it := range got[4:7] {
		if it.Kind != agentapi.ItemNotice || it.AgentID != "" || it.SubagentEnd == nil || *it.SubagentEnd != want[i] {
			t.Errorf("notice %d = %+v, end %+v", i, it, it.SubagentEnd)
		}
	}
	if got[4].Text != "63 links, one is broken.\n\nIt is in a.md." || len(got[5].Text) > maxNewsText || got[5].Clipped || got[6].Text != "" {
		t.Errorf("texts = %q, %d bytes, %q", got[4].Text, len(got[5].Text), got[6].Text)
	}
}
