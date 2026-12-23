package web

import (
	"net/http"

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
}

func newFeatures(c core) features {
	return features{search: search.New(c)}
}

func (f features) routes(mux *http.ServeMux) {
	f.search.Routes(mux)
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
			out = append(out, feature.Thread{ID: s.id, ConversationID: s.convID})
		}
	}
	return out
}
