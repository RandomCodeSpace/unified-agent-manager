package web

import (
	"context"
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/alerts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/computer"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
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
	charts   *charts.Feature
	alerts   *alerts.Feature
	terminal *terminal.Feature
	routines *routines.Feature
	browser  *browser.Feature
	// serverBrowser is the same for the Chrome on this server.
	serverBrowser *browser.Feature
	computer      *computer.Feature
}

func newFeatures(c core) features {
	return features{search: search.New(c), charts: charts.New(c), alerts: alerts.New(c.m.ctx, c), terminal: terminal.New(c),
		routines: routines.New(c.m.ctx, c.m.routineWake, c), browser: browser.New(c),
		serverBrowser: browser.NewServer(c, filepath.Join(c.m.configDir(), "server-browser")), computer: computer.New(c, c.m.configDir())}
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
	f.charts.Routes(mux)
	f.alerts.Routes(mux)
	f.terminal.Routes(mux)
	f.routines.Routes(mux)
	f.browser.Routes(mux)
	f.serverBrowser.Routes(mux)
	f.computer.Routes(mux)
}

// chartCall runs a uam_chart call of the Task taskID.
func (m *Manager) chartCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	return m.features.charts.Call(ctx, taskID, call)
}

// browserCall runs a uam_browser call of the Thread id, which was offered offer.
func (m *Manager) browserCall(ctx context.Context, offer browser.Offer, id string, call agentapi.HostToolCall) agentapi.HostToolResult {
	return offer.Call(ctx, m.features.browser, m.features.serverBrowser, id, call)
}

// browserEnded closes the tabs of the Thread id, which was put away.
func (f features) browserEnded(id string) {
	f.browser.ThreadEnded(id)
	f.serverBrowser.ThreadEnded(id)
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

// StartTurnCall is StartCall for a call that a Stop of the turn ends too.
func (c core) StartTurnCall(ctx context.Context, id string) (context.Context, func(), error) {
	return c.m.tieCall(ctx, id, true)
}

// AskOwner shows a question with one choice on the Thread id and returns once
// the owner chose it or closed the question. That counts, also when ctx ends at
// the same moment.
func (c core) AskOwner(ctx context.Context, id, callID, title, text, choice string) error {
	answer, err := c.Ask(ctx, id, "uam-browser-", agentapi.Interaction{
		ToolCallID: callID, Title: title, Questions: []agentapi.Question{{Text: text, Choices: []string{choice}}},
	})
	if answer.Reject || len(answer.Answers) > 0 {
		return nil
	}
	return err
}

// Ask shows the question ix on the Thread id, with an ID that starts with prefix,
// and gives the owner's answer, also with an error when ctx ends at the same moment.
func (c core) Ask(ctx context.Context, id, prefix string, ix agentapi.Interaction) (agentapi.Answer, error) {
	return c.m.askIf(ctx, id, prefix, ix, func(s *webSession) error {
		if s.stage != StageActive {
			return errTaskEnded
		}
		return context.Cause(ctx) // a Stop since the call started
	})
}

// ComputerOn is the setting of the owner's computer.
func (c core) ComputerOn() bool { return c.m.Settings().MyComputer }

// Computer are its saved port, key and list.
func (c core) Computer() (store.WebComputer, error) {
	cfg, err := c.m.store.Load()
	return cfg.WebSettings.Computer, err
}

// ChangeComputer saves what change makes of them.
func (c core) ChangeComputer(change func(*store.WebComputer) error) error {
	return c.m.store.Update(func(cfg *store.Config) error { return change(&cfg.WebSettings.Computer) })
}

// ThreadName is the name of the Thread id as other Threads see it.
func (c core) ThreadName(id string) string {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if s := c.m.sessions[id]; s != nil {
		return peerName(s)
	}
	return ""
}

// SetComputer shows on the Thread id the owner's computer and how many commands
// ran there; an empty name, or the setting being off, shows none.
func (c core) SetComputer(id, name string, commands int) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if s := c.m.sessions[id]; s != nil {
		before := c.m.summaryLocked(s)
		s.computer = ThreadComputer{}
		if name != "" && c.m.settings.MyComputer {
			s.computer = ThreadComputer{Name: name, Commands: commands}
		}
		c.m.changedLocked(s, before)
	}
}

// BrowserOn and BrowserPort are the settings of the owner's browser.
func (c core) BrowserOn() bool { return c.m.Settings().MyBrowser }

func (c core) BrowserPort() int { return c.m.Settings().browserPort() }

// ServerBrowserOn is the setting of the browser on the server.
func (c core) ServerBrowserOn() bool { return c.m.Settings().ServerBrowser }

// ServerBrowserNoSandbox is the setting that starts it without its sandbox.
func (c core) ServerBrowserNoSandbox() bool { return c.m.Settings().ServerBrowserNoSandbox }

// SetBrowser shows the tab that the Thread id uses; an empty name shows none.
func (c core) SetBrowser(id, name, title string) {
	c.setBrowser(id, func(s *webSession) { s.browser = ThreadBrowser{Name: name, Title: title} })
}

// SetServerBrowser is SetBrowser for the browser on the server.
func (c core) SetServerBrowser(id, name, title string) {
	c.setBrowser(id, func(s *webSession) { s.serverBrowser = ThreadBrowser{Name: name, Title: title} })
}

func (c core) setBrowser(id string, set func(*webSession)) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if s := c.m.sessions[id]; s != nil {
		before := c.m.summaryLocked(s)
		set(s)
		c.m.changedLocked(s, before)
	}
}

// SeesImages reports whether the model of the Thread id takes images; one that
// does not say counts as yes.
func (c core) SeesImages(id string) bool {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	s := c.m.sessions[id]
	if s == nil {
		return false
	}
	media := c.m.modelLocked(s.provider, s.model).Media
	return media == nil || media.Images
}

// ThreadWritten ends a feature's write to the Thread id's directory. When the
// Thread was deleted meanwhile, it removes the directory written after the
// Thread's removal.
func (c core) ThreadWritten(id string) error {
	c.m.mu.Lock()
	removed := c.m.sessions[id] == nil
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

// ProjectDir is the Project id's folder.
func (c core) ProjectDir(id string) (string, error) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if p := c.m.projects[id]; p != nil && p.Dir != "" {
		return p.Dir, nil
	}
	return "", errProjectNotFound
}

// Alerts are the saved settings of the alerts.
func (c core) Alerts() (store.WebAlerts, error) {
	cfg, err := c.m.store.Load()
	return cfg.WebSettings.Alerts, err
}

// Warn writes a line to the log without a wait for the disk. It takes no mu, as
// alert calls the alerts with it held.
func (c core) Warn(msg string, fields ...any) { c.m.logLater(slog.LevelWarn, msg, fields...) }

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
