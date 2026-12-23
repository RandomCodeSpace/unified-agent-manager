package copilot

import (
	"slices"
	"strings"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// streamedText names the items an agent's current model call has given text
// to: those of the attempt under way, and those of earlier attempts that broke
// off.
type streamedText struct {
	live, broken []agentapi.ItemRef
	answered     bool   // the call's message came: nothing after it can break off
	reasoning    string // the reasoning that only this message gave, already shown
}

// The CLI retries a model call whose stream broke in the same turn. It then
// streams the whole answer again under new IDs and records only that answer
// (probed on CLI 1.0.127 and 1.0.129), so the text of the broken attempt
// would show twice. The retry's first text replaces it: until then, and when
// every retry fails, what the owner has read stays.

// streamedLocked notes text the current model call of agentID gave to an item.
func (c *conversation) streamedLocked(agentID, itemID string) {
	c.replaceBrokenLocked(agentID)
	st := c.streamed[agentID]
	if st == nil {
		st = &streamedText{}
		c.setStreamedLocked(agentID, st)
	}
	if ref := (agentapi.ItemRef{ID: itemID, AgentID: agentID}); !slices.Contains(st.live, ref) {
		st.live = append(st.live, ref)
	}
}

func (c *conversation) setStreamedLocked(agentID string, st *streamedText) {
	if c.streamed == nil {
		c.streamed = map[string]*streamedText{}
	}
	c.streamed[agentID] = st
}

// reasonedLocked notes the runtime's record of agentID's whole reasoning and
// reports whether it is to be shown. It follows the message as a rule, and
// repeats reasoning the message gave when none was streamed (CLI 1.0.129).
func (c *conversation) reasonedLocked(agentID string, d *rpc.AssistantReasoningData) bool {
	if st := c.streamed[agentID]; st != nil && st.answered {
		return st.reasoning == "" || st.reasoning != strings.TrimSpace(d.Content)
	}
	c.streamedLocked(agentID, reasoningItemID(d.ReasoningID))
	return true
}

// answeredLocked notes the message of agentID's current model call: the call
// is over, so a later retry withdraws none of it.
func (c *conversation) answeredLocked(agentID string, d *rpc.AssistantMessageData) {
	c.replaceBrokenLocked(agentID)
	st := &streamedText{answered: true}
	if !c.tr.reasoned[agentID] {
		st.reasoning = reasoningText(d)
	}
	c.setStreamedLocked(agentID, st)
}

// streamBrokeLocked notes that the CLI retries agentID's model call. The
// reasoning of the broken attempt does not stand for the retry's.
func (c *conversation) streamBrokeLocked(agentID string) {
	delete(c.tr.reasoned, agentID)
	if st := c.streamed[agentID]; st != nil {
		st.broken, st.live = append(st.broken, st.live...), nil
	}
}

// replaceBrokenLocked withdraws the text and reasoning of agentID's broken
// attempts: a retry answers.
func (c *conversation) replaceBrokenLocked(agentID string) {
	if st := c.streamed[agentID]; st != nil && len(st.broken) > 0 {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventItemsReplaced, Replaced: st.broken})
		st.broken = nil
	}
}
