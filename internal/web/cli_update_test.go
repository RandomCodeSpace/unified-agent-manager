package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// cliFake is a fake provider whose CLI the tests update. Its update
// installs the release and leaves the running CLI outdated, unless a test
// replaces it; its restart runs quiesce, then restarts an outdated CLI.
type cliFake struct {
	*agenttest.Provider
	mu       sync.Mutex
	rel      agentapi.CLIRelease
	relErr   error
	update   func(ctx context.Context, version string) error
	tried    []string
	outdated bool
	restarts int
	// beforeQuiesce, when set, runs at the start of each restart.
	beforeQuiesce func()
	// running marks the conversations whose turn RestartRuntime ends as
	// cancelled; stalls is what RuntimeStalls reports until a restart.
	running         map[string]bool
	stalls          int
	runtimeRestarts int
	// reads counts CLIRelease calls: each asks for the newest release.
	reads int
}

func newCLIFake(rel agentapi.CLIRelease) *cliFake {
	caps := allCaps
	caps.CLIUpdate = true
	p := &cliFake{Provider: agenttest.NewProvider("fake", caps), rel: rel}
	p.update = func(_ context.Context, version string) error {
		p.setRelease(agentapi.CLIRelease{Installed: version, Latest: version}, nil)
		p.mu.Lock()
		p.outdated = true
		p.mu.Unlock()
		return nil
	}
	return p
}

func (p *cliFake) setRelease(rel agentapi.CLIRelease, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.rel, p.relErr = rel, err
}

func (p *cliFake) setUpdate(update func(ctx context.Context, version string) error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.update = update
}

func (p *cliFake) updates() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.tried...)
}

func (p *cliFake) CLIRelease(context.Context) (agentapi.CLIRelease, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.reads++
	return p.rel, p.relErr
}

func (p *cliFake) CLIInstalled(context.Context) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.rel.Installed, p.relErr
}

func (p *cliFake) releaseReads() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.reads
}

// The service never looks for a newer CLI by itself, at start, later or when
// another one was installed outside uam; it reads the releases only when the
// owner asks, in Settings.
func TestCLIReleasesAreReadOnlyOnRequest(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.96", Newer: true})
	m, ts, auth := cliServer(t, prov)
	m.followCLI("fake")
	prov.mu.Lock()
	prov.outdated = true
	prov.mu.Unlock()
	m.followCLI("fake")
	waitUntil(t, "the restart", func() bool { return prov.restarted() == 1 })
	time.Sleep(100 * time.Millisecond)
	if n := prov.releaseReads(); n != 0 {
		t.Fatalf("releases read %d times before anyone asked", n)
	}
	if code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1"); code != http.StatusOK || cli.Latest != "1.0.96" {
		t.Fatalf("GET = %d %s", code, body)
	}
	if n := prov.releaseReads(); n != 1 {
		t.Fatalf("releases read %d times after one Check again, want 1", n)
	}
}

func (p *cliFake) UpdateCLI(ctx context.Context, version string) error {
	p.mu.Lock()
	p.tried = append(p.tried, version)
	update := p.update
	p.mu.Unlock()
	return update(ctx, version)
}

func (p *cliFake) RestartCLI(_ context.Context, quiesce func() error) error {
	p.mu.Lock()
	outdated, before := p.outdated, p.beforeQuiesce
	p.mu.Unlock()
	if !outdated {
		return nil
	}
	if before != nil {
		before()
	}
	if err := quiesce(); err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.outdated = false
	p.restarts++
	return nil
}

func (p *cliFake) CLIOutdated() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.outdated
}

// RestartRuntime ends every conversation as the adapter does: a turn the
// test marked running (setRunning) ends as cancelled with the reason first.
func (p *cliFake) RestartRuntime(_ context.Context, reason string) error {
	p.mu.Lock()
	running := p.running
	p.stalls = 0
	p.runtimeRestarts++
	p.mu.Unlock()
	for _, c := range p.Conversations() {
		if running[c.ID()] {
			c.EmitTurn(agentapi.TurnCancelled, reason)
		}
		c.Exit(reason)
	}
	return nil
}

func (p *cliFake) RuntimeStalls() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.stalls
}

// setRunning marks id's turn as running for RestartRuntime.
func (p *cliFake) setRunning(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.running == nil {
		p.running = map[string]bool{}
	}
	p.running[id] = true
}

func (p *cliFake) restarted() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.restarts
}

func cliServer(t *testing.T, prov agentapi.Provider) (*Manager, *testServer, reqOpt) {
	t.Helper()
	m := startManager(t, openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	return m, ts, withCookie(ts)
}

// cliCall sends method to the provider's CLI route and decodes a 200 answer.
func cliCall(t *testing.T, ts *testServer, auth reqOpt, method, path string) (int, ProviderCLI, string) {
	t.Helper()
	w := ts.do(method, path, map[string]string{http.MethodGet: "", http.MethodPost: "{}"}[method], auth)
	var cli ProviderCLI
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &cli); err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
	}
	return w.Code, cli, w.Body.String()
}

func metaCLIUpdate(t *testing.T, ts *testServer, auth reqOpt) string {
	t.Helper()
	var meta Meta
	if err := json.Unmarshal(ts.do(http.MethodGet, "/api/meta", "", auth).Body.Bytes(), &meta); err != nil {
		t.Fatal(err)
	}
	return meta.Providers[0].CLIUpdate
}

func waitCLI(t *testing.T, m *Manager, state string) ProviderCLI {
	t.Helper()
	var cli ProviderCLI
	waitUntil(t, "CLI update "+state, func() bool {
		cli, _ = m.ProviderCLI(context.Background(), "fake", false)
		return cli.State == state
	})
	return cli
}

// An update offered in meta runs in the background, restarts the CLI at once
// with no Task busy, closing the idle Task's conversation without changing
// its state, and leaves the new release installed and no update offered.
func TestCLIUpdateRunsAndClosesIdleConversations(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	m, ts, auth := cliServer(t, prov)
	code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1")
	if code != http.StatusOK || cli.Installed != "1.0.80" || cli.Latest != "1.0.92" || !cli.UpdateAvailable || cli.State != cliIdle || cli.CheckedAt.IsZero() {
		t.Fatalf("GET = %d %s", code, body)
	}
	if got := metaCLIUpdate(t, ts, auth); got != "1.0.92" {
		t.Fatalf("meta cli_update = %q", got)
	}
	sum, conv := createSession(t, m, prov.Provider)
	before := mustSummary(t, m, sum.ID)

	release := make(chan struct{})
	update := prov.update
	prov.setUpdate(func(ctx context.Context, version string) error {
		<-release
		return update(ctx, version)
	})
	code, cli, body = cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update")
	if code != http.StatusOK || cli.State != cliUpdating || cli.Target != "1.0.92" {
		t.Fatalf("POST = %d %s", code, body)
	}
	// Starting again joins the update in progress.
	if code, cli, body = cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK || cli.State != cliUpdating {
		t.Fatalf("second POST = %d %s", code, body)
	}
	close(release)
	waitCLI(t, m, cliUpdated)
	if got := prov.updates(); len(got) != 1 || got[0] != "1.0.92" {
		t.Fatalf("updates run = %q", got)
	}
	after := mustSummary(t, m, sum.ID)
	if prov.restarted() != 1 || conv.Closes() != 1 || after.Open || after.State != before.State {
		t.Fatalf("idle Task after the update: closes %d, %+v (was %s)", conv.Closes(), after, before.State)
	}
	code, cli, body = cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli")
	if code != http.StatusOK || cli.Installed != "1.0.92" || cli.Running != "" || cli.UpdateAvailable || cli.State != cliUpdated || cli.Target != "1.0.92" || cli.Error != "" {
		t.Fatalf("GET after the update = %d %s", code, body)
	}
	if got := metaCLIUpdate(t, ts, auth); got != "" {
		t.Fatalf("meta cli_update after the update = %q", got)
	}
	if code, _, body = cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusConflict {
		t.Fatalf("POST with nothing newer = %d %s", code, body)
	}
}

func TestCLIUpdateRefusals(t *testing.T) {
	t.Parallel()
	t.Run("no capability", func(t *testing.T) {
		_, ts, auth := cliServer(t, agenttest.NewProvider("fake", allCaps))
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			path := map[string]string{http.MethodGet: "/api/providers/fake/cli", http.MethodPost: "/api/providers/fake/cli/update"}[method]
			if code, _, body := cliCall(t, ts, auth, method, path); code != http.StatusNotFound {
				t.Fatalf("%s without the capability = %d %s", method, code, body)
			}
		}
	})
	t.Run("manual", func(t *testing.T) {
		manual := "npm's global folder /opt/node is not writable by this user"
		_, ts, auth := cliServer(t, newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true, Manual: manual}))
		if code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli"); code != http.StatusOK || cli.UpdateAvailable || cli.Manual != manual {
			t.Fatalf("GET = %d %s", code, body)
		}
		if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusConflict || !strings.Contains(body, manual) {
			t.Fatalf("POST = %d %s", code, body)
		}
	})
	t.Run("check failed", func(t *testing.T) {
		prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
		_, ts, auth := cliServer(t, prov)
		cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1")
		prov.setRelease(agentapi.CLIRelease{Installed: "1.0.80"}, errors.New("npm view @github/copilot: network unreachable"))
		code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1")
		if code != http.StatusOK || cli.CheckError != "npm view @github/copilot: network unreachable" || cli.Latest != "1.0.92" || !cli.UpdateAvailable {
			t.Fatalf("GET after a failed check = %d %s", code, body)
		}
	})
}

// A read that fails after a successful update still shows the release now in
// place and offers no update.
func TestCLIUpdateFailedReadAfterInstall(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	prov.setUpdate(func(context.Context, string) error {
		prov.setRelease(agentapi.CLIRelease{}, errors.New("npm view @github/copilot: network unreachable"))
		return nil
	})
	m, ts, auth := cliServer(t, prov)
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
		t.Fatalf("POST = %d %s", code, body)
	}
	if cli := waitCLI(t, m, cliUpdated); cli.Installed != "1.0.92" || cli.UpdateAvailable || cli.CheckError == "" {
		t.Fatalf("after the update = %+v", cli)
	}
	if got := metaCLIUpdate(t, ts, auth); got != "" {
		t.Fatalf("meta cli_update after the update = %q", got)
	}
}

// An update is accepted while a Task works: the release is installed, the
// working Task keeps its conversation, and the CLI still runs the release
// before it until the Task finishes; then it restarts.
func TestCLIUpdateWhileATaskWorksRestartsOnceItFinishes(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	m, ts, auth := cliServer(t, prov)
	_, conv := createSession(t, m, prov.Provider)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if code, cli, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK || cli.State != cliUpdating {
		t.Fatalf("POST while working = %d %s", code, body)
	}
	cli := waitCLI(t, m, cliUpdated)
	if cli.Installed != "1.0.92" || cli.Running != "1.0.80" || cli.UpdateAvailable || cli.Error != "" {
		t.Fatalf("after the install = %+v", cli)
	}
	if prov.restarted() != 0 || conv.Closes() != 0 {
		t.Fatalf("working Task disturbed: restarts %d, closes %d", prov.restarted(), conv.Closes())
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the restart", func() bool { return prov.restarted() == 1 })
	waitUntil(t, "the running release cleared", func() bool {
		cli, _ := m.ProviderCLI(context.Background(), "fake", false)
		return cli.Running == ""
	})
	if conv.Closes() != 1 {
		t.Fatalf("closes after the restart = %d", conv.Closes())
	}
}

// A provider whose CLI was too old is checked again once the CLI restarts
// onto the update, so it is available again without a sign-in read; not at
// the install, which still runs the old CLI.
func TestCLIUpdateOfATooOldCLIMakesTheProviderAvailable(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	prov.SetCheckError(fmt.Errorf("the installed CLI 1.0.80 is too old: %w", agentapi.ErrCLITooOld))
	m, ts, auth := cliServer(t, prov)
	if info := m.Providers()[0]; info.Available || !info.CLITooOld {
		t.Fatalf("provider at start = %+v", info)
	}
	update := prov.update
	prov.setUpdate(func(ctx context.Context, version string) error {
		prov.SetCheckError(nil)
		return update(ctx, version)
	})
	var beforeRestart ProviderInfo
	prov.beforeQuiesce = func() { beforeRestart = m.Providers()[0] }
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
		t.Fatalf("POST = %d %s", code, body)
	}
	waitCLI(t, m, cliUpdated)
	if prov.restarted() != 1 || beforeRestart.Available || !beforeRestart.CLITooOld {
		t.Fatalf("before the restart: restarts %d, provider %+v", prov.restarted(), beforeRestart)
	}
	if info := m.Providers()[0]; !info.Available || info.CLITooOld || info.Reason != "" || info.SignedOut {
		t.Fatalf("provider after the update = %+v", info)
	}
}

// An offer from before a CLI was replaced outside uam ends with it, also when the
// new one's version cannot be read, or a check that began before ends after it.
func TestCLIReplacedOutsideUamEndsTheOffer(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.90", Newer: true})
	m, ts, auth := cliServer(t, prov)
	if code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1"); code != http.StatusOK || !cli.UpdateAvailable {
		t.Fatalf("GET = %d %s", code, body)
	}
	_, conv := createSession(t, m, prov.Provider)
	conv.EmitTurn(agentapi.TurnWorking, "")
	prov.setRelease(agentapi.CLIRelease{Installed: "1.0.96"}, errors.New("timeout"))
	prov.mu.Lock()
	prov.outdated = true
	prov.mu.Unlock()
	m.followCLI("fake")
	if got := m.cliUpdatesAvailable(); len(got) != 0 {
		t.Errorf("still offered: %v", got)
	}
}

// A CLI replaced outside uam restarts onto the new release as after an
// update made here: once no Task works or waits, showing the release it
// still runs meanwhile.
func TestCLIReplacedOutsideUamRestartsOnceIdle(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.80"})
	m, ts, auth := cliServer(t, prov)
	if code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1"); code != http.StatusOK || cli.Installed != "1.0.80" {
		t.Fatalf("GET = %d %s", code, body)
	}
	_, conv := createSession(t, m, prov.Provider)
	conv.EmitTurn(agentapi.TurnWorking, "")
	// npm install -g run outside uam.
	prov.setRelease(agentapi.CLIRelease{Installed: "1.0.96", Latest: "1.0.96"}, nil)
	prov.mu.Lock()
	prov.outdated = true
	prov.mu.Unlock()
	m.followCLI("fake")
	waitUntil(t, "the replaced release shown", func() bool {
		cli, _ := m.ProviderCLI(context.Background(), "fake", false)
		return cli.Installed == "1.0.96" && cli.Running == "1.0.80"
	})
	if prov.restarted() != 0 || conv.Closes() != 0 {
		t.Fatalf("working Task disturbed: restarts %d, closes %d", prov.restarted(), conv.Closes())
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the restart", func() bool { return prov.restarted() == 1 })
	waitUntil(t, "the running release cleared", func() bool {
		cli, _ := m.ProviderCLI(context.Background(), "fake", false)
		return cli.Running == "" && cli.Installed == "1.0.96"
	})
	if conv.Closes() != 1 {
		t.Fatalf("closes after the restart = %d", conv.Closes())
	}
}

// A Task that starts working between the busy check and the restart keeps
// its conversation and holds the restart back; an idle one is closed all the
// same. The restart happens once the Task finishes.
func TestCLIRestartWaitsForATaskThatStartsWorking(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	m, ts, auth := cliServer(t, prov)
	_, idle := createSession(t, m, prov.Provider)
	working, busy := createSession(t, m, prov.Provider)
	var once sync.Once
	prov.beforeQuiesce = func() { once.Do(func() { busy.EmitTurn(agentapi.TurnWorking, "") }) }
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
		t.Fatalf("POST = %d %s", code, body)
	}
	cli := waitCLI(t, m, cliUpdated)
	if cli.Installed != "1.0.92" || cli.Running != "1.0.80" || cli.Error != "" {
		t.Fatalf("held-back restart = %+v", cli)
	}
	if prov.restarted() != 0 || idle.Closes() != 1 || busy.Closes() != 0 || !mustSummary(t, m, working.ID).Open {
		t.Fatalf("restarts %d, closes: idle %d, working %d", prov.restarted(), idle.Closes(), busy.Closes())
	}
	busy.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the restart", func() bool { return prov.restarted() == 1 })
	if busy.Closes() != 1 {
		t.Fatalf("working Task closes after the restart = %d", busy.Closes())
	}
}

// A Task still opening holds the CLI restart back, since its conversation
// may be resuming on the running CLI; the restart runs once it has opened.
func TestCLIRestartWaitsForAnOpeningTask(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	m, ts, auth := cliServer(t, prov)
	sum, _ := createSession(t, m, prov.Provider)
	// Closed as an idle close does, it opens again as the restart runs.
	m.mu.Lock()
	s := m.sessions[sum.ID]
	conv := m.suspendLocked(s, false, "test")
	m.mu.Unlock()
	m.closeConversation(conv)
	var once sync.Once
	prov.beforeQuiesce = func() {
		once.Do(func() {
			m.mu.Lock()
			s.opening = make(chan struct{})
			m.mu.Unlock()
		})
	}
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
		t.Fatalf("POST = %d %s", code, body)
	}
	if cli := waitCLI(t, m, cliUpdated); cli.Running != "1.0.80" || prov.restarted() != 0 {
		t.Fatalf("restart while a Task opens: %+v, %d restarts", cli, prov.restarted())
	}
	m.mu.Lock()
	before := m.summaryLocked(s)
	m.finishOpeningLocked(s)
	m.changedLocked(s, before)
	m.mu.Unlock()
	waitUntil(t, "the restart", func() bool { return prov.restarted() == 1 })
}

// A release the SDK refuses fails the update with the SDK's reason and is
// not offered again; a newer one is.
func TestCLIUpdateRemembersAnIncompatibleRelease(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.95", Newer: true})
	prov.setUpdate(func(context.Context, string) error {
		return fmt.Errorf("%w: SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4", agentapi.ErrCLIIncompatible)
	})
	m, ts, auth := cliServer(t, prov)
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
		t.Fatalf("POST = %d %s", code, body)
	}
	cli := waitCLI(t, m, cliFailed)
	if cli.Error != "Fake fake CLI 1.0.95 needs a newer uam: SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4" ||
		cli.Incompatible != "1.0.95" || cli.UpdateAvailable || cli.Target != "1.0.95" {
		t.Fatalf("incompatible update = %+v", cli)
	}
	if got := metaCLIUpdate(t, ts, auth); got != "" {
		t.Fatalf("meta offers the refused release: %q", got)
	}
	if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusConflict {
		t.Fatalf("POST for the refused release = %d %s", code, body)
	}
	prov.setRelease(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.96", Newer: true}, nil)
	if code, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1"); code != http.StatusOK || !cli.UpdateAvailable || cli.Incompatible != "1.0.95" {
		t.Fatalf("GET with a newer release = %d %s", code, body)
	}
}

// A runtime restart counts the Threads working or waiting, ends their turns
// as stopped with the note, leaves the idle ones' state alone, clears the
// stall count the CLI status reported, and lets both reopen on their next
// prompt.
func TestCLIRuntimeRestartStopsBusyThreadsAndResumesAll(t *testing.T) {
	t.Parallel()
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.80"})
	m, ts, auth := cliServer(t, prov)
	busy, busyConv := createSession(t, m, prov.Provider)
	busyConv.EmitTurn(agentapi.TurnWorking, "")
	prov.setRunning(busyConv.ID())
	idle, _ := createSession(t, m, prov.Provider)
	idleState := detail(t, m, idle.ID).State
	prov.mu.Lock()
	prov.stalls = 2
	prov.mu.Unlock()
	if _, cli, body := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli"); cli.Stalled != 2 {
		t.Fatalf("stalled before the restart = %+v (%s)", cli, body)
	}
	w := ts.do(http.MethodPost, "/api/providers/fake/cli/restart", "{}", auth)
	var res CLIRestart
	if err := json.Unmarshal(w.Body.Bytes(), &res); w.Code != http.StatusOK || err != nil || res.Interrupted != 1 {
		t.Fatalf("POST restart = %d %s", w.Code, w.Body.String())
	}
	if d := detail(t, m, busy.ID); d.State != StateCancelled || d.StateDetail != cliRestartedNote {
		t.Fatalf("busy Thread after the restart = %s %q", d.State, d.StateDetail)
	}
	if d := detail(t, m, idle.ID); d.State != idleState {
		t.Fatalf("idle Thread after the restart = %s, was %s", d.State, idleState)
	}
	if _, cli, _ := cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli"); cli.Stalled != 0 || prov.runtimeRestarts != 1 {
		t.Fatalf("after the restart: stalled %d, restarts %d", cli.Stalled, prov.runtimeRestarts)
	}
	for _, id := range []string{busy.ID, idle.ID} {
		if _, err := m.Submit(id, PromptRequest{Text: "again", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
			t.Fatalf("prompt after the restart: %v", err)
		}
	}
	waitUntil(t, "both Threads reopened", func() bool { return len(prov.Opens()) == 4 })
}

// A release check canceled because its request went away is not a failure
// worth a warning; any other failed check still warns.
func TestCanceledCLICheckIsNotLogged(t *testing.T) {
	logs := &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
	_, ts, auth := cliServer(t, prov)
	const msg = "read web provider CLI releases failed"
	prov.setRelease(agentapi.CLIRelease{Installed: "1.0.80"}, fmt.Errorf("npm view @github/copilot: %w", context.Canceled))
	cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1")
	if strings.Contains(logs.String(), msg) {
		t.Fatalf("a canceled check was logged: %s", logs)
	}
	prov.setRelease(agentapi.CLIRelease{Installed: "1.0.80"}, errors.New("npm view @github/copilot: network unreachable"))
	cliCall(t, ts, auth, http.MethodGet, "/api/providers/fake/cli?refresh=1")
	if !strings.Contains(logs.String(), msg) {
		t.Fatalf("a failed check was not logged: %s", logs)
	}
}

// A check whose request went away, as when the owner leaves Settings, says
// nothing of the releases: all stays as it was, and the next visit checks. The
// npm it ended says only that it was killed. A check that took too long failed.
func TestACLICheckThatWentAwayIsMadeAgain(t *testing.T) {
	t.Parallel()
	release := agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true}
	prov := newCLIFake(release)
	m := startManager(t, openTestStore(t), prov)
	left, leave := context.WithCancel(t.Context())
	leave()
	look := func(ctx context.Context, refresh bool) ProviderCLI {
		t.Helper()
		cli, err := m.ProviderCLI(ctx, "fake", refresh)
		noErr(t, err)
		return cli
	}
	for _, err := range []error{fmt.Errorf("npm view @github/copilot: %w", context.Canceled), errors.New("npm view @github/copilot: signal: killed")} {
		prov.setRelease(agentapi.CLIRelease{}, err)
		if cli := look(left, false); cli.CheckError != "" {
			t.Fatalf("after the owner left = %+v", cli)
		}
	}
	prov.setRelease(release, nil)
	first := look(t.Context(), false)
	if first.Installed != "1.0.80" || !first.UpdateAvailable || first.CheckError != "" || prov.releaseReads() != 3 {
		t.Fatalf("the next visit = %+v after %d reads", first, prov.releaseReads())
	}
	prov.setRelease(agentapi.CLIRelease{}, errors.New("npm view @github/copilot: signal: killed"))
	if cli := look(left, true); cli != first {
		t.Fatalf("Check again that the owner left = %+v, want %+v", cli, first)
	}

	prov.setRelease(agentapi.CLIRelease{}, fmt.Errorf("npm view @github/copilot: %w", context.DeadlineExceeded))
	if cli := look(t.Context(), true); cli.CheckError == "" || cli.Installed != "1.0.80" {
		t.Fatalf("after the time limit = %+v", cli)
	}
	reads := prov.releaseReads()
	if cli := look(t.Context(), false); cli.CheckError == "" || prov.releaseReads() != reads {
		t.Fatalf("the visit after the time limit = %+v, %d more reads", cli, prov.releaseReads()-reads)
	}
}

// A failed update is counted by its cause, and the page says what the provider
// has for the owner in place of its log. A refused release can be tried again.
func TestCLIUpdateFailureIsCountedByCause(t *testing.T) {
	t.Parallel()
	const text = "The package source does not give out this version yet. The installed version stays in use."
	for _, tc := range []struct {
		err         error
		cause, want string
	}{
		{&agentapi.CLIUpdateError{Cause: agentapi.CLIRefused, Text: text, Err: errors.New("npm error code E403 host.example")}, "refused", text},
		{&agentapi.CLIUpdateError{Cause: agentapi.CLIRoomOrRights, Err: errors.New("no space left on device")}, "room_or_rights", "no space left on device"},
		{fmt.Errorf("%w: too new", agentapi.ErrCLIIncompatible), "incompatible", "Fake fake CLI 1.0.92 needs a newer uam: too new"},
		{errors.New("copilot reports 1.0.80"), "other", "copilot reports 1.0.80"},
	} {
		prov := newCLIFake(agentapi.CLIRelease{Installed: "1.0.80", Latest: "1.0.92", Newer: true})
		prov.setUpdate(func(context.Context, string) error { return tc.err })
		m, ts, auth := cliServer(t, prov)
		if code, _, body := cliCall(t, ts, auth, http.MethodPost, "/api/providers/fake/cli/update"); code != http.StatusOK {
			t.Fatalf("POST = %d %s", code, body)
		}
		cli := waitCLI(t, m, cliFailed)
		if cli.Error != tc.want || cli.Installed != "1.0.80" || cli.UpdateAvailable == (tc.cause == "incompatible") {
			t.Errorf("%s: %+v", tc.cause, cli)
		}
		stats := m.uamStats()
		for _, key := range []string{"uam.cli_update_failures", "uam.cli_update_failures_" + tc.cause} {
			if !slices.Contains(stats, SessionStat{key, "1"}) {
				t.Errorf("%s: no count %s in %v", tc.cause, key, stats)
			}
		}
	}
}
