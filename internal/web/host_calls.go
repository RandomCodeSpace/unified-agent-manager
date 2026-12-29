package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/computer"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// taskToolsLocked is the Manager's hostTools: owner approvals, launch, add project and, while
// the owner's setting is on, uam_run_with_secret (secret_run.go) unless
// spawned (that tool or a routine's run created the Task), uam_chart
// (charts), uam_browser while one of its settings is on (browser), uam_powershell while its setting is on (computer), uam_publish (artifacts.go) and the uam read tool.
// The owner's own browser and computer are there only when own allows them too;
// their calls look again, as that can change. CallTool dispatches by tool name.
// The caller holds mu.
func (m *Manager) taskToolsLocked(taskID string, starts, automated bool, own ownerDevices) ([]agentapi.HostTool, func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult) {
	var tools []agentapi.HostTool
	if starts {
		tools = append(tools, createTaskTool)
	}
	if !automated {
		tools = append(tools, addProjectTool, approvalTool)
		if m.settings.SecretInput {
			tools = append(tools, secretTool)
		}
	}
	if m.settings.ThreadMessages {
		tools = append(tools, sendTool)
	}
	browsers := browser.Offer{Owner: m.settings.MyBrowser && own.browser, Server: m.settings.ServerBrowser}
	if browsers.Owner || browsers.Server {
		tools = append(tools, browsers.Tool())
	}
	if m.settings.MyComputer && own.computer {
		tools = append(tools, computer.Tool)
	}
	tools = append(tools, charts.Tool, publishTool, uamTool)
	return tools, func(ctx context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
		switch {
		case call.Name == uamToolName:
			return m.uamCall(ctx, taskID, call)
		case call.Name == charts.ToolName:
			return m.chartCall(ctx, taskID, call)
		case call.Name == publishToolName:
			return m.publishCall(ctx, taskID, call)
		case call.Name == approvalTool.Name && !automated:
			return m.approvalCall(ctx, taskID, call)
		case call.Name == secretTool.Name && !automated:
			return m.runWithSecret(ctx, taskID, call)
		case call.Name == addProjectToolName && !automated:
			return m.addProjectCall(ctx, taskID, call)
		case call.Name == createTaskToolName && starts:
			return m.createTask(ctx, taskID, call)
		case call.Name == browser.ToolName:
			return m.browserCall(ctx, browsers, taskID, call)
		case call.Name == computer.ToolName:
			return m.features.computer.Call(ctx, taskID, call)
		case call.Name == sendToolName:
			return m.sendCall(ctx, taskID, call)
		}
		return agentapi.HostToolResult{Text: fmt.Sprintf("there is no uam tool %q", call.Name), Failed: true}
	}
}

// errTaskEnded ends a host tool call whose Task was settled or archived
// while it ran.
var errTaskEnded = errors.New("the thread was settled or archived, so this call was discarded")

// errTurnStopped ends a host tool call whose turn the owner stopped.
var errTurnStopped = errors.New("the turn was stopped")

func decodeToolArgs(raw json.RawMessage, v any) error { return feature.DecodeToolArgs(raw, v) }

func toolSchema(required []string, props map[string]any) map[string]any {
	return feature.ToolSchema(required, props)
}

func stringProp(desc string) map[string]any { return feature.StringProp(desc) }

func enumProp(desc string, values ...string) map[string]any {
	return feature.EnumProp(desc, values...)
}

// taskCall is one host tool call of a Task in progress: cancel ends it, and
// done is closed once it has returned. One with turn set also ends with a Stop
// of the turn (endTurnCallsLocked).
type taskCall struct {
	cancel context.CancelCauseFunc
	done   chan struct{}
	turn   bool
}

// startCall ties a host tool call of the Task id to the Task. It refuses
// unless the Task is active, checked under mu, where Settle and Archive
// change the stage; the returned context ends with errTaskEnded once the
// Task leaves the active stage. end must run when the call returns.
func (m *Manager) startCall(ctx context.Context, id string) (context.Context, func(), error) {
	return m.tieCall(ctx, id, false)
}

func (m *Manager) tieCall(ctx context.Context, id string, turn bool) (context.Context, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	switch {
	case s == nil:
		return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
	case s.stage != StageActive:
		return nil, nil, newError(http.StatusConflict, "the thread is %s, so it can no longer use uam tools", stageName(s.stage))
	case turn && m.closed:
		return nil, nil, errShuttingDown
	case turn && s.stop.ownerSeq != 0: // it is a call of the turn the owner stopped
		return nil, nil, errTurnStopped
	}
	ctx, cancel := context.WithCancelCause(ctx)
	call := &taskCall{cancel: cancel, done: make(chan struct{}), turn: turn}
	if m.calls == nil {
		m.calls = map[string]map[*taskCall]struct{}{}
	}
	if m.calls[id] == nil {
		m.calls[id] = map[*taskCall]struct{}{}
	}
	m.calls[id][call] = struct{}{}
	return ctx, func() {
		m.mu.Lock()
		delete(m.calls[id], call)
		if len(m.calls[id]) == 0 {
			delete(m.calls, id)
		}
		m.mu.Unlock()
		cancel(nil)
		close(call.done)
	}, nil
}

// endCalls cancels the host tool calls of the Task id in progress and
// returns once they have all returned and its sessions in the browsers have
// ended. The caller has moved the Task out of the active stage, so no new call
// starts.
func (m *Manager) endCalls(id string) {
	m.mu.Lock()
	calls := m.calls[id]
	delete(m.calls, id)
	m.mu.Unlock()
	for call := range calls {
		call.cancel(errTaskEnded)
	}
	for call := range calls {
		<-call.done
	}
	m.features.browser.ThreadEnded(id)
}

// endTurnCallsLocked ends the calls of the Thread id that belong to the turn
// the owner stopped. The caller holds mu.
func (m *Manager) endTurnCallsLocked(id string) {
	for call := range m.calls[id] {
		if call.turn {
			call.cancel(errTurnStopped)
		}
	}
}
