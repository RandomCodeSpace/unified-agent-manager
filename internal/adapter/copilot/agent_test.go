package copilot

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

var reviewerAgent = rpc.AgentInfo{ID: "reviewer", Name: "reviewer", DisplayName: "Reviewer"}

func openAgent(t *testing.T, fc *fakeClient, convID, agent string) (agentapi.Conversation, error) {
	t.Helper()
	return openAgentWith(t, fc, agentapi.OpenRequest{ConversationID: convID, Agent: agent})
}

func openAgentWith(t *testing.T, fc *fakeClient, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	t.Helper()
	if fc.catalog == nil {
		fc.catalog = catalogOf(declarationToolName, "notes_get", "notes_list")
	}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	req.SessionID, req.Workdir, req.Events = "session", t.TempDir(), &recSink{}
	req.Tools, req.CallTool = notesTools(), (&hostCalls{}).call
	req.ValidateFile = func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }
	return p.Open(context.Background(), req)
}

// Create and every resume select the Task's agent before the first tool
// proof and before anything is sent, so the proof sees that agent's tools.
func TestOpenSelectsTheTaskAgentFirst(t *testing.T) {
	t.Parallel()
	for name, convID := range map[string]string{"create": "", "resume": "conv"} {
		t.Run(name, func(t *testing.T) {
			fc := &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}}
			conv, err := openAgent(t, fc, convID, "reviewer")
			mustOK(t, err)
			firstProof(conv)
			fs := fc.sessions[0]
			if want := slices.Concat([]string{"select reviewer"}, catalogProof); !slices.Equal(fs.toolCalls, want) || fs.agent == nil || fs.agent.ID != "reviewer" {
				t.Fatalf("tool and agent RPCs = %v, agent %v", fs.toolCalls, fs.agent)
			}
			if conv.(*conversation).agent != "reviewer" || len(fc.deleted) != 0 {
				t.Fatalf("agent %q, deleted %v", conv.(*conversation).agent, fc.deleted)
			}
		})
	}
	// No agent: the session stays on the default agent, as before.
	fc := &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}}
	conv, err := openAgent(t, fc, "conv", "")
	mustOK(t, err)
	firstProof(conv)
	if fs := fc.sessions[0]; !slices.Equal(fs.toolCalls, catalogProof) || fs.agent != nil {
		t.Fatalf("default open RPCs = %v, agent %v", fs.toolCalls, fs.agent)
	}
}

// An agent that no longer exists fails the open: the conversation is not
// used with the default agent instead, and a session the open created is
// deleted rather than left behind.
func TestOpenFailsClosedWhenTheTaskAgentIsGone(t *testing.T) {
	t.Parallel()
	for name, convID := range map[string]string{"create": "", "resume": "conv"} {
		t.Run(name, func(t *testing.T) {
			fc := &fakeClient{}
			conv, err := openAgent(t, fc, convID, "reviewer")
			if conv != nil || !errors.Is(err, agentapi.ErrAgentUnavailable) || !strings.Contains(err.Error(), `"reviewer"`) || !strings.Contains(err.Error(), "not found") {
				t.Fatalf("open = %t, %v", conv != nil, err)
			}
			fs := fc.sessions[0]
			if !fs.disconnected || len(fs.sent) != 0 || !slices.Equal(fs.toolCalls, []string{"select reviewer", "disconnect"}) {
				t.Fatalf("disconnected %t, sent %v, RPCs %v", fs.disconnected, fs.sent, fs.toolCalls)
			}
			if created := convID == ""; created != slices.Equal(fc.deleted, []string{"session"}) || (!created && len(fc.deleted) != 0) {
				t.Fatalf("deleted %v", fc.deleted)
			}
		})
	}
}

// The proof only reads the catalog: with a custom agent selected it never
// clears the tools or changes the agent, so the uam host tools stay
// available and the agent stays selected.
func TestSelectedAgentKeepsHostToolsAcrossAProof(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}}
	conv, err := openAgent(t, fc, "", "reviewer")
	mustOK(t, err)
	firstProof(conv)
	fs := fc.sessions[0]
	tools := fc.create[0].Tools.Definitions
	ctx := context.Background()
	mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: "first"}))
	toolsChanged(fs, "mid-turn")
	fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
	mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: "next"}))
	want := slices.Concat([]string{"select reviewer"}, catalogProof, catalogProof)
	if !slices.Equal(fs.toolCalls, want) || !toolsAnswer(t, tools, "next") || fs.agent == nil || fs.agent.ID != "reviewer" {
		t.Fatalf("tool and agent RPCs %v, agent %v", fs.toolCalls, fs.agent)
	}
}

// The agent changes only between turns. A change proves the uam tools
// again before the next message; an agent that is gone changes nothing.
func TestSelectAgentBetweenTurns(t *testing.T) {
	t.Parallel()
	conv, fs, tools := openProved(t, &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}})
	sel := conv.(agentapi.AgentSelector)
	ctx := context.Background()
	mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: "first"}))
	if err := sel.SelectAgent(ctx, "reviewer"); !errors.Is(err, agentapi.ErrBusy) || fs.agent != nil {
		t.Fatalf("select during a turn = %v, agent %v", err, fs.agent)
	}
	fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
	if err := sel.SelectAgent(ctx, "reviewer"); err != nil || fs.agent == nil || conv.(*conversation).agent != "reviewer" {
		t.Fatalf("select = %v, agent %v", err, fs.agent)
	}
	calls := len(fs.toolCalls)
	mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: "under the agent"}))
	if !slices.Equal(fs.toolCalls[calls:], catalogProof) || !toolsAnswer(t, tools, "agent") {
		t.Fatalf("after the change: RPCs %v", fs.toolCalls[calls:])
	}
	fs.onEvent(ev("idle-2", &rpc.SessionIdleData{}))
	if err := sel.SelectAgent(ctx, "gone"); !errors.Is(err, agentapi.ErrAgentUnavailable) || fs.agent.ID != "reviewer" || conv.(*conversation).agent != "reviewer" {
		t.Fatalf("missing agent = %v, agent %v", err, fs.agent)
	}
	if err := sel.SelectAgent(ctx, ""); err != nil || fs.agent != nil || conv.(*conversation).agent != "" || fs.toolCalls[len(fs.toolCalls)-1] != "deselect" {
		t.Fatalf("default = %v, agent %v, RPCs %v", err, fs.agent, fs.toolCalls)
	}
	_ = conv.Close(ctx)
	if err := sel.SelectAgent(ctx, "reviewer"); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed = %v", err)
	}
}

// A configuration reload reads the agent definitions again; the Task's
// agent is selected again, and one that is gone fails the reload.
func TestReloadSelectsTheTaskAgentAgain(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		agents []rpc.AgentInfo
		err    error
	}{
		{name: "kept", agents: []rpc.AgentInfo{reviewerAgent}},
		{name: "kept after a partial reload", agents: []rpc.AgentInfo{reviewerAgent}, err: errors.New("MCP failed")},
		{name: "gone"},
		{name: "gone after a partial reload", err: errors.New("MCP failed")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fc := &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}}
			conv, err := openAgent(t, fc, "conv", "reviewer")
			mustOK(t, err)
			firstProof(conv)
			c := conv.(*conversation)
			fs := &reloadSession{fakeSession: fc.sessions[0], result: &rpc.CustomizationsReloadResult{}, err: tc.err}
			fs.agents = tc.agents
			c.sess = fs
			err = c.ReloadCustomizations(context.Background())
			gone := len(tc.agents) == 0
			if errors.Is(err, agentapi.ErrAgentUnavailable) != gone || (err == nil) != (tc.err == nil && !gone) || fs.toolCalls[len(fs.toolCalls)-1] != "select reviewer" {
				t.Fatalf("reload = %v; RPCs %v", err, fs.toolCalls)
			}
		})
	}
}

// The Copilot adapter offers agent selection on its conversations.
func TestCustomAgentsCapability(t *testing.T) {
	t.Parallel()
	p := newWebProvider(func() (sdkClient, error) { return &fakeClient{}, nil }, time.Hour)
	if !p.Capabilities().CustomAgents {
		t.Fatal("custom agents capability is off")
	}
	var _ agentapi.AgentSelector = (*conversation)(nil)
}

// pinnedAgent authors its own model and effort, which selecting it applies.
var pinnedAgent = rpc.AgentInfo{ID: "pinned", Name: "pinned", Model: copilot.String("gpt-6-luna"), ReasoningEffort: copilot.String("high")}

const taskModel, taskEffort = "ollama/deepseek-v4.1-flash", "low"

func keptTaskModel(t *testing.T, fs *fakeSession, when string) {
	t.Helper()
	fs.mu.Lock()
	defer fs.mu.Unlock()
	if deref(fs.current.ModelID) != taskModel || deref(fs.current.ReasoningEffort) != taskEffort {
		t.Fatalf("%s: model %q effort %q; RPCs %v", when, deref(fs.current.ModelID), deref(fs.current.ReasoningEffort), fs.toolCalls)
	}
}

func openPinned(t *testing.T, convID string) (agentapi.Conversation, *fakeClient, *fakeSession) {
	t.Helper()
	fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent, reviewerAgent}}
	conv, err := openAgentWith(t, fc, agentapi.OpenRequest{ConversationID: convID, Agent: "pinned", Model: taskModel, Effort: taskEffort, ContextSize: "default"})
	mustOK(t, err)
	firstProof(conv)
	return conv, fc, fc.sessions[0]
}

// An agent's authored model and effort never replace the Task's: create and
// resume restore the Task's selection right after selecting the agent and
// before the first tool proof.
func TestAgentModelDoesNotReplaceTheTaskModelOnOpen(t *testing.T) {
	t.Parallel()
	for name, convID := range map[string]string{"create": "", "resume": "conv"} {
		t.Run(name, func(t *testing.T) {
			_, _, fs := openPinned(t, convID)
			if want := slices.Concat([]string{"select pinned", "model " + taskModel}, catalogProof); !slices.Equal(fs.toolCalls, want) {
				t.Fatalf("RPCs %v, want %v", fs.toolCalls, want)
			}
			keptTaskModel(t, fs, name)
		})
	}
	// Without a known Task selection, the runtime's model from before the
	// selection is restored.
	fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	fc.catalog = catalogOf(declarationToolName, "notes_get", "notes_list")
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", ConversationID: "conv", Workdir: t.TempDir(), Events: &recSink{}})
	mustOK(t, err)
	fs := fc.sessions[0]
	fs.current = rpc.CurrentModel{ModelID: copilot.String(taskModel), ReasoningEffort: copilot.String(taskEffort)}
	mustOK(t, conv.(agentapi.AgentSelector).SelectAgent(context.Background(), "pinned"))
	keptTaskModel(t, fs, "untracked")
}

// A change between turns and a reload select the
// agent again; each restores the Task's model before anything is sent.
func TestAgentModelDoesNotReplaceTheTaskModelLater(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	t.Run("change", func(t *testing.T) {
		fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent}}
		conv, err := openAgentWith(t, fc, agentapi.OpenRequest{Model: taskModel, Effort: taskEffort, ContextSize: "default"})
		mustOK(t, err)
		firstProof(conv)
		fs := fc.sessions[0]
		calls := len(fs.toolCalls)
		mustOK(t, conv.(agentapi.AgentSelector).SelectAgent(ctx, "pinned"))
		if !slices.Equal(fs.toolCalls[calls:], []string{"select pinned", "model " + taskModel}) {
			t.Fatalf("RPCs %v", fs.toolCalls[calls:])
		}
		keptTaskModel(t, fs, "change")
		// A later SetModel is the selection the next agent change keeps.
		mustOK(t, conv.SetModel(ctx, "gpt-6-luna", "", "default"))
		if err := conv.(agentapi.AgentSelector).SelectAgent(ctx, ""); err != nil || deref(fs.current.ModelID) != "gpt-6-luna" {
			t.Fatalf("default agent = %v, model %q", err, deref(fs.current.ModelID))
		}
	})
	t.Run("reload", func(t *testing.T) {
		conv, _, fs := openPinned(t, "conv")
		c := conv.(*conversation)
		rs := &reloadSession{fakeSession: fs, result: &rpc.CustomizationsReloadResult{}}
		c.sess = rs
		calls := len(fs.toolCalls)
		mustOK(t, c.ReloadCustomizations(ctx))
		if !slices.Equal(fs.toolCalls[calls:], []string{"select pinned", "model " + taskModel}) {
			t.Fatalf("RPCs %v", fs.toolCalls[calls:])
		}
		keptTaskModel(t, fs, "reload")
	})
}

// A Task model that cannot be restored after an agent change fails closed:
// the open fails, and an open conversation ends, so no turn runs on the
// agent's model.
func TestAgentChangeFailsClosedWhenTheTaskModelCannotBeRestored(t *testing.T) {
	t.Parallel()
	for name, convID := range map[string]string{"create": "", "resume": "conv"} {
		t.Run(name, func(t *testing.T) {
			fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent}, switchErr: errors.New("switch broke")}
			conv, err := openAgentWith(t, fc, agentapi.OpenRequest{ConversationID: convID, Agent: "pinned", Model: taskModel, Effort: taskEffort, ContextSize: "default"})
			if conv != nil || !errors.Is(err, agentapi.ErrAgentUnavailable) || !errors.Is(err, errModelNotKept) {
				t.Fatalf("open = %t, %v", conv != nil, err)
			}
			fs := fc.sessions[0]
			if !fs.disconnected || len(fs.sent) != 0 || slices.Contains(fs.toolCalls, "clear") {
				t.Fatalf("disconnected %t, sent %v, RPCs %v", fs.disconnected, fs.sent, fs.toolCalls)
			}
			if created := convID == ""; created != slices.Equal(fc.deleted, []string{"session"}) {
				t.Fatalf("deleted %v", fc.deleted)
			}
		})
	}
	t.Run("change", func(t *testing.T) {
		fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent}}
		conv, err := openAgentWith(t, fc, agentapi.OpenRequest{Model: taskModel, Effort: taskEffort, ContextSize: "default"})
		mustOK(t, err)
		firstProof(conv)
		fs := fc.sessions[0]
		fs.modelErr = errors.New("switch broke")
		ctx := context.Background()
		if err := conv.(agentapi.AgentSelector).SelectAgent(ctx, "pinned"); !errors.Is(err, agentapi.ErrAgentUnavailable) || !errors.Is(err, errModelNotKept) {
			t.Fatalf("select = %v", err)
		}
		if err := conv.Send(ctx, agentapi.Prompt{Text: "on the agent's model"}); !errors.Is(err, agentapi.ErrClosed) || len(fs.sent) != 0 {
			t.Fatalf("send after a failed restore = %v, sent %v", err, fs.sent)
		}
	})
}

// An open whose deadline ended during the agent selection still deletes
// the session it created: the cleanup does not run on the expired context.
func TestCreateFailedByItsDeadlineDeletesTheSession(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{agents: []rpc.AgentInfo{reviewerAgent}, catalog: catalogOf(declarationToolName, "notes_get", "notes_list")}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "warm", Workdir: t.TempDir(), Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "session", Agent: "reviewer", Workdir: t.TempDir(), Events: &recSink{}})
	if conv != nil || !errors.Is(err, agentapi.ErrAgentUnavailable) || !slices.Equal(fc.deleted, []string{"session"}) {
		t.Fatalf("open = %t, %v; deleted %v", conv != nil, err, fc.deleted)
	}
}

func TestSameModelComparesFusionTier(t *testing.T) {
	t.Parallel()
	auto := fusionModel
	standard, high := "standard", "high"
	a := &rpc.CurrentModel{ModelID: &auto, FusionTier: &standard}
	b := &rpc.CurrentModel{ModelID: &auto, FusionTier: &high}
	c := &rpc.CurrentModel{ModelID: &auto, FusionTier: &standard}
	if sameModel(a, b) {
		t.Fatal("sameModel ignored differing FusionTier")
	}
	if !sameModel(a, c) {
		t.Fatal("sameModel rejected identical FusionTier")
	}
}

// agentChangeSession selects an agent the way the CLI does for one that
// authors its own model: an agent-sourced model change and its "Model
// changed" notice, recorded in the journal too, then a model change of its
// own for UAM's restore. With late set the events reach the conversation
// only on release, as the SDK's event queue may deliver them after the
// calls return.
type agentChangeSession struct {
	*fakeSession
	late    bool
	pending []copilot.SessionEvent
}

func (s *agentChangeSession) deliver(evs ...copilot.SessionEvent) {
	s.mu.Lock()
	s.events = append(s.events, evs...)
	onEvent, late := s.onEvent, s.late
	if late {
		s.pending = append(s.pending, evs...)
	}
	s.mu.Unlock()
	if !late {
		for _, e := range evs {
			onEvent(e)
		}
	}
}

func (s *agentChangeSession) release() {
	s.mu.Lock()
	evs, onEvent := s.pending, s.onEvent
	s.pending, s.late = nil, false
	s.mu.Unlock()
	for _, e := range evs {
		onEvent(e)
	}
}

func modelChange(id string, source rpc.ModelChangeSource, from, to string) copilot.SessionEvent {
	return ev(id, &rpc.SessionModelChangeData{Source: &source, PreviousModel: &from, NewModel: to})
}

func (s *agentChangeSession) SelectAgent(ctx context.Context, id string) (*rpc.AgentInfo, error) {
	s.mu.Lock()
	from := deref(s.current.ModelID)
	s.mu.Unlock()
	info, err := s.fakeSession.SelectAgent(ctx, id)
	if err == nil && info.Model != nil {
		s.deliver(modelChange("agent-change", rpc.ModelChangeSourceAgent, from, *info.Model),
			ev("agent-notice", &rpc.SessionInfoData{InfoType: "model", Message: "Model changed from " + from + " to " + *info.Model}))
	}
	return info, err
}

func (s *agentChangeSession) SwitchModel(ctx context.Context, req *rpc.ModelSwitchToRequest) (*rpc.ModelSwitchToResult, error) {
	s.mu.Lock()
	from := deref(s.current.ModelID)
	s.mu.Unlock()
	res, err := s.fakeSession.SwitchModel(ctx, req)
	if err == nil {
		s.deliver(modelChange("restore", rpc.ModelChangeSourceSDK, from, req.ModelID))
	}
	return res, err
}

func shownNotices(sink *recSink) []string {
	var out []string
	for _, e := range sink.all() {
		if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemNotice {
			out = append(out, e.Item.Text)
		}
	}
	return out
}

func noticesIn(items []agentapi.Item) []string {
	var out []string
	for _, it := range items {
		if it.Kind == agentapi.ItemNotice {
			out = append(out, it.Text)
		}
	}
	return out
}

// rereadNotices reads journal as a Thread opened again, or one whose
// conversation is closed, reads it: whole and as its newest window.
func rereadNotices(t *testing.T, journal []copilot.SessionEvent) (whole, window []string) {
	t.Helper()
	p := readerProvider(&fakeClient{journal: recorded(t, slices.Clone(journal))})
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	read := agentapi.ReadRequest{ConversationID: "journal"}
	h, err := p.ReadHistory(context.Background(), read)
	mustOK(t, err)
	w, err := p.ReadHistoryWindow(context.Background(), agentapi.WindowRequest{ReadRequest: read, Before: 10})
	mustOK(t, err)
	return noticesIn(h.Items), noticesIn(w.Items)
}

// Selecting an agent that authors its own model adds no "Model changed"
// notice when UAM keeps the Thread's model: not live, whether the CLI's
// events arrive before or after the calls return, and not when the record is
// read again, by the open conversation or after it closed. A real model
// change later, and a restore that fails, still show theirs.
func TestAgentModelNoticeShowsOnlyAModelTheThreadUses(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	agentNotice := "Model changed from " + taskModel + " to gpt-6-luna"
	open := func(t *testing.T, late bool) (*conversation, *agentChangeSession, *recSink) {
		t.Helper()
		fc := &fakeClient{agents: []rpc.AgentInfo{pinnedAgent}}
		conv, err := openAgentWith(t, fc, agentapi.OpenRequest{Model: taskModel, Effort: taskEffort, ContextSize: "default"})
		mustOK(t, err)
		firstProof(conv)
		c := conv.(*conversation)
		s := &agentChangeSession{fakeSession: fc.sessions[0], late: late}
		s.mu.Lock()
		s.current = rpc.CurrentModel{ModelID: copilot.String(taskModel), ReasoningEffort: copilot.String(taskEffort)}
		s.mu.Unlock()
		c.sess = s
		return c, s, c.sink.(*recSink)
	}
	journal := func(s *agentChangeSession) []copilot.SessionEvent {
		s.mu.Lock()
		defer s.mu.Unlock()
		return slices.Clone(s.events)
	}
	for name, late := range map[string]bool{"in order": false, "late": true} {
		t.Run(name, func(t *testing.T) {
			c, s, sink := open(t, late)
			mustOK(t, c.SelectAgent(ctx, "pinned"))
			s.release()
			keptTaskModel(t, s.fakeSession, name)
			if got := shownNotices(sink); len(got) != 0 {
				t.Fatalf("notices after the agent change = %q", got)
			}
			h, err := c.History(ctx)
			mustOK(t, err)
			if got := noticesIn(h.Items); len(got) != 0 {
				t.Fatalf("history read by the open conversation shows %q", got)
			}
			if whole, window := rereadNotices(t, journal(s)); len(whole) != 0 || len(window) != 0 {
				t.Fatalf("history read again shows %q, window %q", whole, window)
			}
			switched := "Model changed from " + taskModel + " to gpt-6-luna (auto)"
			s.deliver(modelChange("auto-change", rpc.ModelChangeSourceAutomatic, taskModel, "gpt-6-luna"),
				ev("auto-notice", &rpc.SessionInfoData{InfoType: "model", Message: switched}))
			if got := shownNotices(sink); !slices.Equal(got, []string{switched}) {
				t.Fatalf("notices after a real model change = %q", got)
			}
			if whole, window := rereadNotices(t, journal(s)); !slices.Equal(whole, []string{switched}) || !slices.Equal(window, []string{switched}) {
				t.Fatalf("history after a real model change shows %q, window %q", whole, window)
			}
		})
	}
	t.Run("restore fails", func(t *testing.T) {
		c, s, sink := open(t, false)
		s.mu.Lock()
		s.modelErr = errors.New("switch broke")
		s.mu.Unlock()
		if err := c.SelectAgent(ctx, "pinned"); !errors.Is(err, errModelNotKept) {
			t.Fatalf("select = %v", err)
		}
		if got := shownNotices(sink); !slices.Equal(got, []string{agentNotice}) {
			t.Fatalf("notices after a failed restore = %q", got)
		}
		// The Thread opens again with its own model.
		reopened := append(journal(s), ev("resume", &rpc.SessionResumeData{}), modelChange("reopen", rpc.ModelChangeSourceSDK, "gpt-6-luna", taskModel))
		if whole, window := rereadNotices(t, reopened); !slices.Equal(whole, []string{agentNotice}) || !slices.Equal(window, []string{agentNotice}) {
			t.Fatalf("history after a failed restore shows %q, window %q", whole, window)
		}
	})
}
