package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// threadSubagents is what works beside a Thread's main agent.
type threadSubagents struct {
	all   []*agentapi.Subagent
	index map[string]*agentapi.Subagent // by agent ID
	// older is set once held subagent records were forgotten. Every subagent
	// recorded after all[head] is held; the ones before it that are not are
	// paged from the record.
	older bool
	head  int
	// archived marks a record read without its subagents' items, which pages
	// read when a subagent is opened; tails keeps what their list entries
	// show.
	archived bool
	tails    map[string]subagentTail
	stopped  map[string]bool // accepted stops awaiting the provider event
	// labels are the names an earlier uam saved, by agent ID
	// (subagent_labels.go).
	labels map[string]string
	// modes are the Thread's permissions while each subagent last worked, by
	// agent ID. A subagent has none of its own, and the Thread's can change
	// after it.
	modes map[string]store.Mode
	// backgroundTasks are the shell commands that the provider runs in the
	// background.
	backgroundTasks *agentapi.BackgroundTasks
}

// Subagent returns one subagent of a session with its retained transcript.
func (m *Manager) Subagent(id, agentID string) (SubagentDetail, error) {
	return m.subagent(m.ctx, id, agentID)
}

// subagent is Subagent for a caller that may leave: ctx ends its wait for an
// evicted transcript.
func (m *Manager) subagent(ctx context.Context, id, agentID string) (SubagentDetail, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SubagentDetail{}, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return SubagentDetail{}, err
	}
	var fresh *archiveWindow
	for {
		m.mu.Lock()
		if s.removed {
			m.mu.Unlock()
			return SubagentDetail{}, newError(http.StatusNotFound, msgSessionNotFound)
		}
		m.viewHistoryLocked(s)
		sa := s.subagents.index[agentID]
		if sa == nil {
			m.mu.Unlock()
			return SubagentDetail{}, newError(http.StatusNotFound, msgSubagentNotFound)
		}
		v := m.viewLocked(s, agentID, fresh)
		if v.missing && fresh == nil {
			read := m.windowReadLocked(s, agentID, "", archiveWindowItems, 0)
			m.mu.Unlock()
			if fresh, err = m.readArchive(read); err != nil {
				return SubagentDetail{}, err
			}
			continue
		}
		// Items are trimmed oldest first, so a subagent whose call is held
		// has lost none.
		_, spawn := s.items.index[itemKey(sa.ParentAgentID, sa.ParentToolCallID)]
		d := SubagentDetail{Seq: m.seq, Subagent: *sa, Items: append([]agentapi.Item(nil), v.items...),
			whole: v.head == "" && !v.truncated(s) || spawn && !v.archived && !s.subagents.archived}
		m.mu.Unlock()
		return d, nil
	}
}

// CancelSubagent stops only the selected agent. Successful repeats never
// resend, and final status is supplied by the provider's subagent event.
func (m *Manager) CancelSubagent(id, agentID string) (agentapi.Subagent, error) {
	s, err := m.lookup(id)
	if err != nil {
		return agentapi.Subagent{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	return m.cancelSubagent(s, agentID, nil)
}

func (m *Manager) cancelSubagent(s *webSession, agentID string, expected agentapi.Conversation) (agentapi.Subagent, error) {
	m.mu.Lock()
	if expected != nil && s.conv != expected {
		m.mu.Unlock()
		return agentapi.Subagent{}, nil
	}
	sa := s.subagents.index[agentID]
	switch {
	case s.removed:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusNotFound, msgSessionNotFound)
	case expected != nil && sa == nil:
		m.mu.Unlock()
		return agentapi.Subagent{}, nil
	case sa == nil:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusNotFound, msgSubagentNotFound)
	case sa.Status.Terminal(), s.subagents.stopped[agentID]:
		result := *sa
		m.mu.Unlock()
		return result, nil
	case m.closed || s.stage != StageActive || s.conv == nil || s.state() == StateStarting || sa.Status != agentapi.SubagentRunning:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusConflict, "the subagent has no active conversation")
	}
	conv := s.conv
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := conv.CancelSubagent(ctx, agentID)
	cancel()
	m.mu.Lock()
	defer m.mu.Unlock()
	// Completion can race a provider rejection because the agent already
	// finished. An accepted stop still expires its abandoned interactions.
	if expected != nil && (s.conv != conv || s.subagents.index[agentID] == nil) {
		return agentapi.Subagent{}, nil
	}
	if current := s.subagents.index[agentID]; err != nil && current != nil && current.Status.Terminal() {
		return *current, nil
	}
	switch {
	case err == nil:
		before := m.summaryLocked(s)
		if s.subagents.stopped == nil {
			s.subagents.stopped = map[string]bool{}
		}
		s.subagents.stopped[agentID] = true
		m.expireSubagentLocked(s, agentID)
		if expected == nil { // a stop of this one, not of the Thread
			m.tellSubagentStoppedLocked(s, agentID, true)
		}
		m.changedLocked(s, before)
		return *sa, nil
	case errors.Is(err, agentapi.ErrUnsupported):
		return agentapi.Subagent{}, newError(http.StatusConflict, "this provider cannot stop a subagent")
	case errors.Is(err, agentapi.ErrClosed):
		return agentapi.Subagent{}, newError(http.StatusConflict, msgConversationClosed)
	default:
		return agentapi.Subagent{}, newError(http.StatusBadGateway, "could not stop subagent: %s", shortError(err))
	}
}

// subagentNoteKey marks subagent reports and stops for removal on rewind.
const subagentNoteKey = "subagent:"

// tellSubagentStoppedLocked tells the main agent, with its next prompt or tool
// call and once, that a subagent it waits for was stopped, by the owner or by
// uam (a stall): the CLI says nothing of it. A stall wakes a main agent that
// does not work, or whose turn ends without the note, as the CLI does at an
// end; the owner's stop wakes nobody.
// Only a background subagent of the main agent is one: any other's parent
// hears it from its own call. One that finished before the stop has its
// result. The caller holds mu.
func (m *Manager) tellSubagentStoppedLocked(s *webSession, agentID string, byOwner bool) {
	sa := s.subagents.index[agentID]
	if sa == nil || s.removed || !sa.Background || sa.ParentAgentID != "" || sa.Status != agentapi.SubagentRunning && sa.Status != agentapi.SubagentCancelled {
		return
	}
	// The owner's stop of the subagent counts before a stall, and a Thread that
	// was closed meanwhile stays closed.
	if !byOwner && (s.subagents.stopped[agentID] || m.closed || s.stage != StageActive || s.base == StateClosed) {
		return
	}
	name := firstNonEmpty(sa.Name, sa.Type, "subagent")
	who := fmt.Sprintf("your subagent %q (agent_id %s", name, agentID)
	if sa.Description != "" {
		who += fmt.Sprintf(", task %q", sa.Description)
	}
	// Without a "/" the key is no note of a started Thread (endChildNote).
	n := store.WebChildNote{Key: subagentNoteKey + agentID,
		Text: "uam subagent: the owner stopped " + who + "). No result of this work comes. Go on without it, and do not start it again unless the owner asks."}
	if !byOwner {
		n.Text = "uam subagent: uam stopped " + who + "), because the model did not answer it. No result of this work comes. Go on without it, or start it again at most once if you still need the work."
		n.Name, n.End, n.Wake = name, endNoAnswer, true
	}
	m.addChildNoteLocked(s, n)
	if !byOwner {
		m.wakeCreatorLocked(s)
	}
}

// upsertSubagentLocked records a subagent update and, with publish, sends it
// to viewers. A failed or cancelled subagent never changes again, and a
// completed one becomes idle when it takes follow-ups or running when the
// provider reports a new start after its previous end. Duplicate end events
// and stale starts only raise its totals (Copilot sends a cancelled end on
// disconnect).
func (m *Manager) upsertSubagentLocked(s *webSession, in agentapi.Subagent, publish bool) {
	if in.Status == "" {
		in.Status = agentapi.SubagentRunning
	}
	if in.Status != agentapi.SubagentRunning && in.Status != agentapi.SubagentIdle && !in.Status.Terminal() {
		return
	}
	in = clampSubagent(in)
	cur := s.subagents.index[in.ID]
	if cur == nil {
		cur = &agentapi.Subagent{}
		s.subagents.all = append(s.subagents.all, cur)
		s.subagents.index[in.ID] = cur
	} else if cur.Status.Terminal() && (cur.Status != agentapi.SubagentCompleted ||
		in.Status != agentapi.SubagentIdle && (in.Status != agentapi.SubagentRunning || !in.StartedAt.After(cur.EndedAt))) {
		// Its end stands. The provider can tell what it used only after that.
		tokens, calls := max(cur.Tokens, in.Tokens), max(cur.ToolCalls, in.ToolCalls)
		if tokens == cur.Tokens && calls == cur.ToolCalls {
			return
		}
		cur.Tokens, cur.ToolCalls = tokens, calls
		if publish {
			m.publishSubagentLocked(s, cur)
		}
		return
	} else {
		// An end event may omit what the start event said.
		in.ParentToolCallID = cmp.Or(in.ParentToolCallID, cur.ParentToolCallID)
		in.ParentAgentID = cmp.Or(in.ParentAgentID, cur.ParentAgentID)
		in.Name = cmp.Or(in.Name, cur.Name)
		in.Description = cmp.Or(in.Description, cur.Description)
		in.Model = cmp.Or(in.Model, cur.Model)
		in.Result = cmp.Or(in.Result, cur.Result)
		in.Background = in.Background || cur.Background
		// The provider's totals replace the live counts; a record rebuilt
		// from recorded events may not know them.
		in.Tokens, in.ToolCalls = cmp.Or(in.Tokens, cur.Tokens), cmp.Or(in.ToolCalls, cur.ToolCalls)
		if in.StartedAt.IsZero() {
			in.StartedAt = cur.StartedAt
		}
		if len(in.Runs) == 0 {
			in.Runs = cur.Runs
			in = in.Snapshot()
		} else {
			in.Runs = mergeRuns(cur.Runs, in.Runs)
		}
	}
	*cur = in
	if cur.Status == agentapi.SubagentCancelled {
		m.expireSubagentLocked(s, cur.ID)
	}
	if publish && cur.Status == agentapi.SubagentRunning && !s.modeChange.unknown {
		if s.subagents.modes == nil {
			s.subagents.modes = map[string]store.Mode{}
		}
		s.subagents.modes[cur.ID] = s.mode
	}
	s.trimSubagents()
	if publish {
		m.publishSubagentLocked(s, cur)
	}
}

// mergeRuns joins the known runs and an update's by start time. The update
// may know fewer, as a record rebuilt from recorded events does; its version
// of a run both know is the newer one.
func mergeRuns(known, in []agentapi.SubagentRun) []agentapi.SubagentRun {
	if len(known) == 0 {
		return in
	}
	out := make([]agentapi.SubagentRun, 0, len(known)+len(in))
	for i, j := 0, 0; i < len(known) || j < len(in); {
		switch {
		case j == len(in) || i < len(known) && known[i].StartedAt.Before(in[j].StartedAt):
			out = append(out, known[i])
			i++
		case i == len(known) || in[j].StartedAt.Before(known[i].StartedAt):
			out = append(out, in[j])
			j++
		default:
			out = append(out, in[j])
			i, j = i+1, j+1
		}
	}
	return agentapi.CapSubagentRuns(out)
}

// clampSubagent bounds and sanitizes a provider's subagent record.
func clampSubagent(in agentapi.Subagent) agentapi.Subagent {
	in.Name = clampText(displaytext.Sanitize(in.Name), maxLabelText)
	in.Description = clampText(displaytext.Sanitize(in.Description), maxLabelText)
	in.Model = clampText(displaytext.Sanitize(in.Model), maxLabelText)
	in.Effort = clampText(displaytext.Sanitize(in.Effort), maxLabelText)
	in.Error = clipRunes(displaytext.Sanitize(in.Error), maxDetailRunes)
	in.ParentToolCallID = clampText(in.ParentToolCallID, maxLabelText)
	in.ParentAgentID = clampText(in.ParentAgentID, maxLabelText)
	in.Result = boundedResultSummary(in.Result)
	in.Runs = agentapi.CapSubagentRuns(in.Runs)
	// A retry is news only while it runs.
	if in.Retry != nil && in.Status == agentapi.SubagentRunning {
		r := cleanRetry(*in.Retry)
		in.Retry = &r
	} else {
		in.Retry = nil
	}
	return in
}

// list returns a copy of the subagent records.
func (subagents *threadSubagents) list() []agentapi.Subagent {
	out := make([]agentapi.Subagent, 0, len(subagents.all))
	for _, sa := range subagents.all {
		out = append(out, *sa)
	}
	return out
}

func (m *Manager) publishSubagentLocked(s *webSession, sa *agentapi.Subagent) {
	snapshot := *sa
	m.broadcastFilteredLocked("subagent", s.id, legacySubscriber, func(seq uint64) any {
		return subagentEvent{Seq: seq, SessionID: s.id, Subagent: snapshot}
	})
	m.queueSubagentPreviewLocked(s, sa.ID, true)
}

// sessionEnded is the error of a subagent still running when its
// conversation closed.
const sessionEnded = "The session ended."

// endSubagentsLocked marks every running subagent cancelled and every idle
// one completed when its conversation ends: nothing of it runs once the
// conversation is closed, and only a live provider says one takes follow-ups.
func (m *Manager) endSubagentsLocked(s *webSession) {
	for _, sa := range s.subagents.all {
		switch sa.Status {
		case agentapi.SubagentRunning:
			sa.Status, sa.EndedAt, sa.Error = agentapi.SubagentCancelled, m.now(), sessionEnded
		case agentapi.SubagentIdle:
			sa.Status = agentapi.SubagentCompleted
		default:
			continue
		}
		*sa = sa.Snapshot()
		m.publishSubagentLocked(s, sa)
	}
}

// running counts the subagents that run.
func (subagents *threadSubagents) running() int {
	n := 0
	for _, sa := range subagents.all {
		if sa.Status == agentapi.SubagentRunning {
			n++
		}
	}
	return n
}

// trimSubagents forgets the oldest finished subagents beyond the cap. The
// newest record stays, so every forgotten one is followed by a held one:
// the list head, before which the record is paged.
func (s *webSession) trimSubagents() {
	excess := len(s.subagents.all) - maxSubagents
	if excess <= 0 {
		return
	}
	head, dropped := s.subagents.head, 0
	kept := s.subagents.all[:0]
	for i, sa := range s.subagents.all {
		if excess > 0 && sa.Status.Terminal() && i < len(s.subagents.all)-1 {
			head, dropped = max(head, i+1), dropped+1
			delete(s.subagents.index, sa.ID)
			delete(s.subagents.modes, sa.ID)
			if state := s.items.previews[sa.ID]; state != nil {
				if state.timer != nil {
					state.timer.Stop()
				}
				delete(s.items.previews, sa.ID)
			}
			excess--
			continue
		}
		kept = append(kept, sa)
	}
	s.subagents.all = kept
	if dropped > 0 {
		// Every forgotten record came before head.
		s.subagents.head, s.subagents.older = head-dropped, true
	}
}

func (s *Server) handleSubagent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.m.View(r.Context(), id); err != nil {
		writeFailure(w, err)
		return
	}
	if r.URL.Query().Get("view") == compactRepresentation {
		respond(w, http.StatusOK)(s.m.CompactSubagent(id, r.PathValue("agent_id")))
		return
	}
	respond(w, http.StatusOK)(s.m.subagent(r.Context(), id, r.PathValue("agent_id")))
}

func (s *Server) handleCancelSubagent(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.CancelSubagent(r.PathValue("id"), r.PathValue("agent_id")))
}
