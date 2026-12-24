package web

import (
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// toolOutputOnly reports whether next is previous, still running, with only
// its live output changed: its output and tail.
func toolOutputOnly(previous, next agentapi.Item) bool {
	if previous.Tool == nil || next.Tool == nil || next.Kind != agentapi.ItemTool || next.Tool.Status != agentapi.ToolRunning {
		return false
	}
	tool := *previous.Tool
	tool.Output, tool.Tail = next.Tool.Output, next.Tool.Tail
	previous.Tool = &tool
	return sameItem(previous, next)
}

// toolOutputState paces the publications of one running tool: at is the
// last whole one, rowAt the last of its row. A pending timer publishes the
// latest item, whole when the browser's copy can no longer follow it by
// deltas, its row when that changed.
type toolOutputState struct {
	at, rowAt  time.Time
	timer      *time.Timer
	whole, row bool
	// base is the tool when its pending whole publication was held back
	// with the row unchanged; that publication compares the row with it.
	base *agentapi.ToolCall
	// shellOut is the output shellLoc last located shellIDText in.
	shellOut string
	shellLoc []int
	// A running command's evidence is independent of its output and tail.
	name, input string
	running     activity
}

// paceToolOutputLocked publishes a change to a running tool's live output
// and reports whether it took the change; any other change it leaves to the
// caller to publish at once, ending the pacing. Growing output goes out at
// once as deltas. Output that replaces rather than extends the previous one,
// as a CLI's sliding tail window does, is published whole, and the row,
// which shows the tail, as it changes; each at most once per
// previewInterval, the latest on a trailing timer.
func (m *Manager) paceToolOutputLocked(s *webSession, previous, it agentapi.Item) bool {
	key := itemKey(it.AgentID, it.ID)
	state := s.items.outputs[key]
	if !toolOutputOnly(previous, it) {
		if state != nil {
			if state.timer != nil {
				state.timer.Stop()
			}
			delete(s.items.outputs, key)
		}
		return false
	}
	if state == nil {
		if s.items.outputs == nil {
			s.items.outputs = map[string]*toolOutputState{}
		}
		state = &toolOutputState{}
		s.items.outputs[key] = state
	}
	// While a whole publication is pending the browser's copy is older than
	// previous, so no delta applies to it.
	if state.whole {
		return true
	}
	now := m.now()
	grown := hasPrefixText(it.Tool.Output, previous.Tool.Output)
	state.row = state.row || !state.sameRow(previous.Tool, it.Tool, grown)
	if !grown {
		if state.timer != nil {
			state.timer.Stop()
		}
		if wait := previewInterval - now.Sub(state.at); !state.at.IsZero() && wait > 0 {
			state.whole = true
			if !state.row {
				base := *it.Tool
				state.base = &base
			}
			m.toolOutputTimerLocked(s, key, state, wait)
			return true
		}
		m.publishToolOutputLocked(s, state, it)
		return true
	}
	suffix := it.Tool.Output[len(previous.Tool.Output):]
	if suffix != "" {
		m.broadcastFilteredLocked("tool_output", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && sub.toolDeltas }, func(seq uint64) any {
			return toolOutputEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, ItemID: it.ID, Text: suffix}
		})
		m.broadcastFilteredLocked("item", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && !sub.toolDeltas }, func(seq uint64) any {
			return itemEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, Item: it}
		})
	}
	// The row goes first: the browser holds a body current once a frame
	// reaches the row's sequence.
	if state.row && state.timer == nil {
		if wait := previewInterval - now.Sub(state.rowAt); !state.rowAt.IsZero() && wait > 0 {
			m.toolOutputTimerLocked(s, key, state, wait)
		} else {
			state.rowAt, state.row = now, false
			m.publishCompactItemLocked(s, it, false)
			if suffix == "" {
				// No delta follows to keep the browser's body current, as
				// when the output reached its cap and only the tail moves.
				m.publishBodyCurrentLocked(s, it)
			}
		}
	}
	if suffix != "" {
		m.publishBodyDeltaLocked(s, it, suffix, true)
		m.itemPreviewLocked(s, it)
	}
	return true
}

// sameRow is sameCompactRow for a running tool whose output and tail alone
// changed from a to b (toolOutputOnly): the only fields of the row they
// reach. grown is set when b's output extends a's.
func (st *toolOutputState) sameRow(a, b *agentapi.ToolCall, grown bool) bool {
	if !sameSlice(a.Tail, b.Tail) || (a.Output == "") != (b.Output == "") || a.Name == "ask_user" && a.Output != b.Output {
		return false
	}
	// A shell ID from the input is the same in both.
	if !commandTools[strings.ToLower(a.Name)] || inputShellID(a) != "" {
		return true
	}
	return st.outputShellID(a.Output, "", false) == st.outputShellID(b.Output, a.Output, grown)
}

// outputShellID is the shell ID shellIDText first finds in out. It reuses
// the last search, of prev when out extends it (grown): only a match at
// prev's end can grow, and a new one begin there.
func (st *toolOutputState) outputShellID(out, prev string, grown bool) string {
	if !sameText(st.shellOut, out) {
		from := 0
		if grown && sameText(st.shellOut, prev) {
			switch loc := st.shellLoc; {
			case loc == nil:
				from = max(0, len(prev)-len(shellIDLead))
			case loc[1] < len(prev):
				from = -1
			default:
				from = loc[0]
			}
		}
		if from >= 0 {
			st.shellLoc = shellIDText.FindStringSubmatchIndex(out[from:])
			for i := range st.shellLoc {
				st.shellLoc[i] += from
			}
		}
		st.shellOut = out
	}
	if st.shellLoc == nil {
		return ""
	}
	return out[st.shellLoc[2]:st.shellLoc[3]]
}

// toolOutputTimerLocked publishes what state holds back after wait.
func (m *Manager) toolOutputTimerLocked(s *webSession, key string, state *toolOutputState, wait time.Duration) {
	var timer *time.Timer
	timer = time.AfterFunc(wait, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.closed || m.sessions[s.id] != s || s.items.outputs[key] != state || state.timer != timer {
			return
		}
		state.timer = nil
		i, ok := s.items.index[key]
		if !ok {
			delete(s.items.outputs, key)
			return
		}
		if state.whole {
			m.publishToolOutputLocked(s, state, s.items.all[i])
			return
		}
		// The deltas kept the browser's body current; the row alone would
		// raise the sequence it waits for.
		state.rowAt, state.row = m.now(), false
		m.publishCompactItemLocked(s, s.items.all[i], false)
		m.publishBodyCurrentLocked(s, s.items.all[i])
	})
	state.timer = timer
}

// publishToolOutputLocked publishes a running tool whole, with its row when
// that changed.
func (m *Manager) publishToolOutputLocked(s *webSession, state *toolOutputState, it agentapi.Item) {
	row := state.row || state.base != nil && !state.sameRow(state.base, it.Tool, false)
	state.at, state.timer, state.whole, state.row, state.base = m.now(), nil, false, false, nil
	if row {
		state.rowAt = state.at
	}
	m.publishItemLocked(s, it, false, row)
}
