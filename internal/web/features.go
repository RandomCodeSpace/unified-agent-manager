package web

import (
	"context"
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/cards"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/search"
)

// features are the parts of the service that live in packages of their own
// (docs/adr/0008-feature-packages.md). This file is the only one that builds
// them and passes them on, by plain calls: a feature that needs its start,
// its stop or a settings change gets a line here for it.
//
// The Manager calls no feature while it holds mu.
type features struct {
	search *search.Feature
	cards  *cards.Feature
}

func newFeatures(c core) features {
	return features{search: search.New(c), cards: cards.New(c)}
}

func (f features) routes(mux *http.ServeMux) {
	f.search.Routes(mux)
	f.cards.Routes(mux)
}

// surfaceCall runs a uam_surface call of the Task taskID.
func (m *Manager) surfaceCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	return m.features.cards.Call(ctx, taskID, call)
}

// core is the Manager as the features see it. Each feature declares the
// methods it needs as an interface of its own. A method takes mu itself,
// answers with copies and calls no feature, so a feature may hold its own
// lock across one.
type core struct{ m *Manager }

// CopilotHome is the Copilot CLI's home.
func (c core) CopilotHome() (string, error) { return c.m.copilotHomeDir() }

// Threads are the Threads uam has, in no order.
func (c core) Threads() []feature.Thread {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	out := make([]feature.Thread, 0, len(c.m.sessions))
	for _, s := range c.m.sessions {
		if !s.removed {
			out = append(out, threadCopy(s))
		}
	}
	return out
}

// threadCopy is s for a feature. The caller holds mu.
func threadCopy(s *webSession) feature.Thread {
	return feature.Thread{ID: s.id, ConversationID: s.convID, Workdir: s.workdir}
}

// Thread is the Thread id.
func (c core) Thread(id string) (feature.Thread, error) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	s := c.m.sessions[id]
	if s == nil {
		return feature.Thread{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	return threadCopy(s), nil
}

// Now is the service's time.
func (c core) Now() time.Time { return c.m.now() }

// ThreadDir is the Thread id's upload directory.
func (c core) ThreadDir(id string) string { return c.m.taskUploadDir(id) }

// StartCall ties a tool call to the active Thread id (startCall).
func (c core) StartCall(ctx context.Context, id string) (context.Context, func(), error) {
	return c.m.startCall(ctx, id)
}

// ThreadWritten ends a feature's write to the Thread id's directory: it sends
// frames to the Thread's subscribers. When the Thread was deleted meanwhile,
// it removes the directory written after the Thread's removal.
func (c core) ThreadWritten(id string, frames ...feature.Frame) error {
	c.m.mu.Lock()
	removed := c.m.sessions[id] == nil
	if !removed {
		for _, f := range frames {
			c.m.broadcastLocked(f.Event, id, func(seq uint64) any { *f.Seq = seq; return f.Data })
		}
	}
	c.m.mu.Unlock()
	if removed {
		removeUploads(c.m.taskUploadDir(id))
		return newError(http.StatusNotFound, msgSessionNotFound)
	}
	return nil
}

// Submission is the outcome of the Thread threadID's request requestID.
func (c core) Submission(threadID, requestID string) (feature.Submission, bool) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if s := c.m.sessions[threadID]; s != nil {
		return s.findRequest(requestID)
	}
	return feature.Submission{}, false
}

// QueuePrompt submits text to the Thread threadID in the queue mode.
func (c core) QueuePrompt(threadID, requestID, text string) (feature.Submission, error) {
	return c.m.Submit(threadID, PromptRequest{Text: text, RequestID: requestID, Mode: ModeQueue})
}
