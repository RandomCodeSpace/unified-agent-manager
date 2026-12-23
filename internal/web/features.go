package web

import (
	"context"
	"net/http"
	"path/filepath"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/alerts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/cards"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/search"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/terminal"
)

// features are the parts of the service that live in packages of their own
// (docs/adr/0008-feature-packages.md). This file is the only one that builds
// them and passes them on, by plain calls: a feature that needs its start,
// its stop or a settings change gets a line here for it.
//
// The Manager calls no feature while it holds mu, but for alert.
type features struct {
	search   *search.Feature
	cards    *cards.Feature
	charts   *charts.Feature
	alerts   *alerts.Feature
	terminal *terminal.Feature
}

func newFeatures(c core) features {
	return features{search: search.New(c), cards: cards.New(c), charts: charts.New(c), alerts: alerts.New(c.m.ctx, c), terminal: terminal.New(c)}
}

// start readies the features, before the Manager drives a Thread.
func (f features) start() error { return f.alerts.Start() }

// stop ends what requests to the features wait for, so the HTTP server can
// stop.
func (f features) stop() {
	f.alerts.Stop()
	f.terminal.Stop()
}

func (f features) routes(mux *http.ServeMux) {
	f.search.Routes(mux)
	f.cards.Routes(mux)
	f.charts.Routes(mux)
	f.alerts.Routes(mux)
	f.terminal.Routes(mux)
}

// surfaceCall runs a uam_surface call of the Task taskID.
func (m *Manager) surfaceCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	return m.features.cards.Call(ctx, taskID, call)
}

// chartCall runs a uam_chart call of the Task taskID.
func (m *Manager) chartCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	return m.features.charts.Call(ctx, taskID, call)
}

// sweepPins removes the rows of charts no Project pins any more. A Project
// this version cannot read may pin any of them, so nothing goes while there
// is one.
func (m *Manager) sweepPins(cfg store.Config) {
	if cfg.Unreadable("web_projects") > 0 {
		return
	}
	var pins []store.WebChart
	for _, p := range cfg.WebProjects {
		pins = append(pins, p.Charts...)
	}
	m.features.charts.Sweep(pins)
}

// alert hands n to the alerts. The caller holds mu, which keeps the notices in
// their order: Notify only puts n in a queue, under a lock of its own that no
// feature code holds across a call of core.
func (m *Manager) alert(n feature.Notice) { m.features.alerts.Notify(n) }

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
	return feature.Thread{ID: s.id, ConversationID: s.convID, Workdir: s.workdir, ProjectID: s.projectID}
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

// TerminalOn is the Terminal's setting.
func (c core) TerminalOn() bool { return c.m.Settings().Terminal }

// Count adds one to the number name of the session stats.
func (c core) Count(name string) { c.m.count(name) }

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

// DataDir is the folder of sessions.json.
func (c core) DataDir() string { return filepath.Dir(c.m.store.Path()) }

// ProjectDir is the Project id's folder.
func (c core) ProjectDir(id string) (string, error) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if p := c.m.projects[id]; p != nil && p.Dir != "" {
		return p.Dir, nil
	}
	return "", errProjectNotFound
}

// Pins are the charts stored with the Project id. Concurrent calls (every
// charts view opened at once) share one store read.
func (c core) Pins(id string) ([]store.WebChart, error) {
	all, err := c.m.pins.read(func() (map[string][]store.WebChart, error) {
		cfg, err := c.m.store.Load()
		if err != nil {
			return nil, err
		}
		out := make(map[string][]store.WebChart, len(cfg.WebProjects))
		for id, p := range cfg.WebProjects {
			out[id] = p.Charts
		}
		return out, nil
	})
	if err != nil {
		return nil, err
	}
	pins, ok := all[id]
	if !ok {
		return nil, errProjectNotFound
	}
	return slices.Clone(pins), nil
}

// ChangePins saves what change makes of the charts stored with the Project
// id, then publishes how many of them are shown.
func (c core) ChangePins(id string, change func(*[]store.WebChart) error) error {
	c.m.projectMu.Lock()
	defer c.m.projectMu.Unlock()
	count := 0
	if err := c.m.store.Update(func(cfg *store.Config) error {
		p, ok := cfg.WebProjects[id]
		if !ok {
			return errProjectNotFound
		}
		if err := change(&p.Charts); err != nil {
			return err
		}
		cfg.WebProjects[id] = p
		count = charts.Shown(p.Charts)
		return nil
	}); err != nil {
		return err
	}
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if p := c.m.projects[id]; p != nil && p.Charts != count {
		p.Charts = count
		c.m.publishProjectLocked(*p)
	}
	return nil
}

// Alerts are the saved settings of the alerts.
func (c core) Alerts() (store.WebAlerts, error) {
	cfg, err := c.m.store.Load()
	return cfg.WebSettings.Alerts, err
}

// ChangeAlerts saves what change makes of the settings of the alerts.
func (c core) ChangeAlerts(change func(*store.WebAlerts) error) error {
	return c.m.store.Update(func(cfg *store.Config) error { return change(&cfg.WebSettings.Alerts) })
}

// Address is where a browser opens uam.
func (c core) Address() string {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	return c.m.address.Address()
}
