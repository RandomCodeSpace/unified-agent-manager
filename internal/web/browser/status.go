package browser

// What Settings, Server, My browser shows, and its buttons.

import (
	"context"
	"errors"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

type status struct {
	// CLI is playwright-cli, which both browsers need.
	CLI cliStatus `json:"cli"`
	// Owner is omitted while My browser is off.
	Owner  *ownerStatus `json:"owner,omitempty"`
	Server serverStatus `json:"server"`
}

// ownerStatus is the owner's browser. To look at it never makes it ask.
type ownerStatus struct {
	Port int `json:"port"`
	// PortState is ready, closed, no_answer or other.
	PortState string `json:"port_state"`
	// Asks is whether the browser asks for Allow, and Cut whether one that does
	// not ask waits for a check, after Disconnect.
	Asks bool `json:"asks"`
	Cut  bool `json:"cut"`
	// Threads are those that are connected.
	Threads int `json:"threads"`
}

// serverStatus is the browser on the server.
type serverStatus struct {
	// Program is the path of the Chrome that UAM uses, omitted for none, and
	// Version its name and version.
	Program string `json:"program,omitempty"`
	Version string `json:"version,omitempty"`
	Runs    bool   `json:"runs"`
	Threads int    `json:"threads"`
	// Problem is sandbox or start when the last start failed, and Detail what
	// Chrome said.
	Problem string `json:"problem,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// What the last start of Chrome failed on.
const (
	problemSandbox = "sandbox"
	problemStart   = "start"
)

// Routes registers the routes of the settings page.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/browser", func(w http.ResponseWriter, r *http.Request) {
		feature.WriteJSON(w, http.StatusOK, f.status(r.Context()))
	})
	// The owner says that the browser can connect again, and that something was
	// installed.
	mux.HandleFunc("POST /api/browser/check", func(w http.ResponseWriter, r *http.Request) {
		f.versions.forget()
		f.setCut(false)
		feature.WriteJSON(w, http.StatusOK, f.status(r.Context()))
	})
	mux.HandleFunc("POST /api/browser/disconnect", func(w http.ResponseWriter, _ *http.Request) {
		f.setCut(true)
		f.endAll(true, errCut)()
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/server-browser/close", func(w http.ResponseWriter, _ *http.Request) {
		f.endAll(false, errClosed)()
		w.WriteHeader(http.StatusNoContent)
	})
}

func (f *Feature) setCut(cut bool) { f.mu.Lock(); defer f.mu.Unlock(); f.cut = cut }

func (f *Feature) status(ctx context.Context) status {
	s := status{CLI: f.cli(), Server: serverStatus{Program: f.findChrome()}}
	if s.Server.Program != "" {
		s.Server.Version = f.chromeVersionOf(s.Server.Program)
	}
	if f.core.BrowserOn() {
		port := f.core.BrowserPort()
		state, path := probe(ctx, port)
		s.Owner = &ownerStatus{Port: port, PortState: state, Asks: path == askPath}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	connected := map[bool]int{}
	for k, session := range f.sessions {
		if session.open {
			connected[k.owner]++
		}
	}
	if o := s.Owner; o != nil {
		o.Cut, o.Threads = f.cut && !o.Asks, connected[true]
	}
	s.Server.Runs, s.Server.Threads = f.chrome != nil, connected[false]
	switch {
	case s.Server.Runs || s.Server.Program == "":
	case errors.Is(f.problem, errNoSandbox):
		s.Server.Problem = problemSandbox
	case f.problem != nil:
		s.Server.Problem, s.Server.Detail = problemStart, clip(f.problem.Error(), 300)
	}
	return s
}
