package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// installBinary writes a fake uam at path that runs script, replacing any
// file there the way an install does: a new file renamed into place.
func installBinary(t *testing.T, path, script string) {
	t.Helper()
	tmp := path + ".new"
	noErr(t, os.WriteFile(tmp, []byte("#!/bin/sh\n"+script+"\n"), 0o700))
	noErr(t, os.Rename(tmp, path))
}

// fakeBinary is a fake uam printing version, and a count of the version
// reads its watch makes.
func fakeBinary(t *testing.T, version string) (string, *binaryWatch, *atomic.Int32) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "uam")
	installBinary(t, path, "echo "+version)
	w := newBinaryWatch(path, version, nil)
	reads := &atomic.Int32{}
	w.readVersion = func(ctx context.Context, path string) (string, error) {
		reads.Add(1)
		return runVersion(ctx, path)
	}
	return path, w, reads
}

// restartManager starts a manager following w.
func restartManager(t *testing.T, w *binaryWatch) (*Manager, *agenttest.Provider, *testServer, reqOpt) {
	t.Helper()
	prov := agenttest.NewProvider("fake", allCaps)
	m := NewManager(openTestStore(t), []agentapi.Provider{prov})
	m.binary = w
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: w.running})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	return m, prov, ts, withCookie(ts)
}

func serviceCall(t *testing.T, ts *testServer, auth reqOpt, method, path string) (int, ServiceStatus, string) {
	t.Helper()
	return serviceCallBody(t, ts, auth, method, path, map[string]string{http.MethodGet: "", http.MethodPost: "{}", http.MethodDelete: ""}[method])
}

func serviceCallBody(t *testing.T, ts *testServer, auth reqOpt, method, path, body string) (int, ServiceStatus, string) {
	t.Helper()
	w := ts.do(method, path, body, auth)
	var st ServiceStatus
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
	}
	return w.Code, st, w.Body.String()
}

func restartBegun(w *binaryWatch) bool {
	select {
	case <-w.requests:
		return true
	default:
		return false
	}
}

// An unchanged binary is never run; a replaced one is read once, and a
// version other than the running one offers a restart.
func TestBinaryWatchReadsAReplacedBinaryOnce(t *testing.T) {
	path, w, reads := fakeBinary(t, "v1.0.0")
	now := time.Now()
	w.look(context.Background(), now, 0)
	if st := w.status(); reads.Load() != 0 || st.Running != "v1.0.0" || st.Installed != "v1.0.0" || st.Restart != restartNone || st.Error != "" || st.StartedAt.IsZero() {
		t.Fatalf("unchanged binary: %d reads, %+v", reads.Load(), st)
	}

	installBinary(t, path, "echo v1.1.0")
	// A status read inside the gap does not look.
	w.look(context.Background(), now.Add(binaryReadGap/2), binaryReadGap)
	if reads.Load() != 0 {
		t.Fatalf("a look inside the gap read the binary")
	}
	w.look(context.Background(), now.Add(binaryReadGap), binaryReadGap)
	if st := w.status(); reads.Load() != 1 || st.Running != "v1.0.0" || st.Installed != "v1.1.0" || st.Restart != restartAvailable || st.Error != "" {
		t.Fatalf("replaced binary: %d reads, %+v", reads.Load(), st)
	}
	w.look(context.Background(), now, 0)
	if reads.Load() != 1 {
		t.Fatalf("an unchanged replacement was read again: %d reads", reads.Load())
	}

	// The running version installed again offers nothing.
	installBinary(t, path, "echo v1.0.0")
	w.look(context.Background(), now, 0)
	if st := w.status(); st.Restart != restartNone || st.Installed != "v1.0.0" {
		t.Fatalf("the running version reinstalled: %+v", st)
	}
}

func TestBinaryWatchRetriesFailedRead(t *testing.T) {
	t.Parallel()
	path, w, _ := fakeBinary(t, "v1")
	installBinary(t, path, "echo v2")
	reads := 0
	w.readVersion = func(context.Context, string) (string, error) {
		reads++
		if reads == 1 {
			return "", context.Canceled
		}
		return "v2", nil
	}
	now := time.Now()
	w.look(t.Context(), now, 0)
	if st := w.status(); st.Error == "" || st.Restart != restartNone {
		t.Fatalf("cancelled version read: %+v", st)
	}
	w.look(t.Context(), now.Add(binaryReadGap), binaryReadGap)
	w.look(t.Context(), now.Add(2*binaryReadGap), binaryReadGap)
	if st := w.status(); reads != 2 || st.Error != "" || st.Installed != "v2" || st.Restart != restartAvailable {
		t.Fatalf("unchanged binary after cancellation: %d reads, %+v", reads, st)
	}
}

// A binary that cannot be run, or is gone, is a short error and no restart.
func TestBinaryWatchReportsUnreadableBinaries(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	installBinary(t, path, "echo v2.0.0")
	w.look(context.Background(), time.Now(), 0)
	if !w.newerLocked() {
		t.Fatal("v2.0.0 was not read")
	}

	installBinary(t, path, "echo broken >&2; exit 3")
	w.look(context.Background(), time.Now(), 0)
	if st := w.status(); st.Installed != "" || st.Restart != restartNone || !strings.Contains(st.Error, "exit status 3") {
		t.Fatalf("failing version run: %+v", st)
	}
	if err := w.request(false); err == nil || !strings.Contains(err.Error(), "cannot restart") {
		t.Fatalf("restart onto a failing binary = %v", err)
	}
	if err := w.request(true); err == nil || !strings.Contains(err.Error(), "cannot restart") {
		t.Fatalf("forced restart onto a failing binary = %v", err)
	}

	installBinary(t, path, "echo")
	w.look(context.Background(), time.Now(), 0)
	if st := w.status(); !strings.Contains(st.Error, "unexpected version output") {
		t.Fatalf("empty version output: %+v", st)
	}

	noErr(t, os.Remove(path))
	w.look(context.Background(), time.Now(), 0)
	if st := w.status(); st.Installed != "" || st.Restart != restartNone || !strings.Contains(st.Error, "no such file") {
		t.Fatalf("missing binary: %+v", st)
	}
	// Installed again, it is read again.
	installBinary(t, path, "echo v2.0.1")
	w.look(context.Background(), time.Now(), 0)
	if st := w.status(); st.Installed != "v2.0.1" || st.Error != "" || st.Restart != restartAvailable {
		t.Fatalf("reinstalled binary: %+v", st)
	}

	unresolved := newBinaryWatch("", "v1.0.0", errors.New("readlink /proc/self/exe: no such file"))
	unresolved.look(context.Background(), time.Now(), 0)
	if st := unresolved.status(); st.Restart != restartNone || !strings.Contains(st.Error, "locate the uam binary") {
		t.Fatalf("unresolved binary: %+v", st)
	}
}

func TestParseVersion(t *testing.T) {
	t.Parallel()
	for out, want := range map[string]string{"v0.15.4\n": "v0.15.4", " v0.7.1-179-g81303b25 \nmore\n": "v0.7.1-179-g81303b25", "dev": "dev"} {
		if got, err := parseVersion(out); err != nil || got != want {
			t.Errorf("parseVersion(%q) = %q, %v", out, got, err)
		}
	}
	for _, out := range []string{"", "\n", "uam v1", "v1\x1b[31m", strings.Repeat("v", 129)} {
		if got, err := parseVersion(out); err == nil {
			t.Errorf("parseVersion(%q) = %q, want an error", out, got)
		}
	}
}

// With no Task busy a restart begins at once; meta reports it for the dot.
func TestRestartBeginsWhenIdle(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	createSession(t, m, prov)
	installBinary(t, path, "echo v1.1.0")
	code, st, body := serviceCall(t, ts, auth, http.MethodGet, "/api/service")
	if code != http.StatusOK || st.Installed != "v1.1.0" || st.Restart != restartAvailable {
		t.Fatalf("GET = %d %s", code, body)
	}
	var meta Meta
	if err := json.Unmarshal(ts.do(http.MethodGet, "/api/meta", "", auth).Body.Bytes(), &meta); err != nil || meta.Service == nil || meta.Service.Restart != restartAvailable || meta.Service.Installed != "v1.1.0" {
		t.Fatalf("meta service = %+v, %v", meta.Service, err)
	}
	code, st, body = serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartRestarting {
		t.Fatalf("POST = %d %s", code, body)
	}
	if !restartBegun(w) {
		t.Fatal("the daemon was not asked to restart")
	}
	if stopped, err := m.shutdownIfIdle(context.Background()); !stopped || err != nil {
		t.Fatalf("shutdownIfIdle = %v, %v", stopped, err)
	}
}

// A restart waits while a Task works, and begins once none does; the
// daemon's final check refuses a Task that started meanwhile.
func TestRestartWaitsForBusyTasks(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	installBinary(t, path, "echo v1.1.0")

	code, st, body := serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartPending || st.Installed != "v1.1.0" {
		t.Fatalf("POST while working = %d %s", code, body)
	}
	m.tryRestart()
	if restartBegun(w) {
		t.Fatal("a restart began while a Task works")
	}
	if stopped, _ := m.shutdownIfIdle(context.Background()); stopped {
		t.Fatal("shutdownIfIdle shut down while a Task works")
	}

	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the restart to begin", func() bool { return w.status().Restart == restartRestarting })
	if !restartBegun(w) {
		t.Fatal("the daemon was not asked to restart")
	}

	// A Task that starts before the daemon shuts down puts it back to pending.
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the Task to work", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	if stopped, _ := m.shutdownIfIdle(context.Background()); stopped {
		t.Fatal("shutdownIfIdle shut down while a Task works")
	}
	w.postpone()
	if st := w.status(); st.Restart != restartPending {
		t.Fatalf("postponed restart = %+v", st)
	}
}

// A Task whose conversation closed while idle holds no restart back: the
// background-task snapshot its conversation reported is stale once closed.
func TestRestartIgnoresAnIdleClosedTask(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	_, conv := createSession(t, m, prov)
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true}})
	start := time.Now()
	setNow(m, start)
	setNow(m, start.Add(idleClose))
	m.closeIdleConversations()
	if conv.Closes() != 1 {
		t.Fatalf("closes = %d", conv.Closes())
	}
	installBinary(t, path, "echo v1.1.0")
	code, st, body := serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartRestarting {
		t.Fatalf("POST after an idle close = %d %s", code, body)
	}
	if stopped, err := m.shutdownIfIdle(context.Background()); !stopped || err != nil {
		t.Fatalf("shutdownIfIdle = %v, %v", stopped, err)
	}
}

// A restart waits while a provider CLI update installs, which it would
// end halfway.
func TestRestartWaitsForACLIUpdate(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	m, _, ts, auth := restartManager(t, w)
	m.cli.mu.Lock()
	m.cliStatusLocked("fake").State = cliUpdating
	m.cli.mu.Unlock()
	installBinary(t, path, "echo v1.1.0")
	code, st, body := serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartPending {
		t.Fatalf("POST during a CLI update = %d %s", code, body)
	}
	if stopped, _ := m.shutdownIfIdle(context.Background()); stopped {
		t.Fatal("shutdownIfIdle shut down during a CLI update")
	}
	m.cli.mu.Lock()
	m.cliStatusLocked("fake").State = cliUpdated
	m.cli.mu.Unlock()
	m.tryRestart()
	if !restartBegun(w) {
		t.Fatal("the restart did not begin once the update ended")
	}
}

// A same-version restart is accepted and begins immediately when idle;
// returning to the running version does not drop a pending restart.
func TestRestartSameVersionBeginsWhenIdle(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	createSession(t, m, prov)

	code, st, body := serviceCall(t, ts, auth, http.MethodGet, "/api/service")
	if code != http.StatusOK || st.Running != "v1.0.0" || st.Installed != "v1.0.0" || st.Restart != restartNone || st.StartedAt.IsZero() {
		t.Fatalf("GET = %d %s", code, body)
	}
	code, st, body = serviceCallBody(t, ts, auth, http.MethodPost, "/api/service/restart", "")
	if code != http.StatusOK || st.Restart != restartRestarting || st.Installed != "v1.0.0" {
		t.Fatalf("POST same version = %d %s", code, body)
	}
	if !restartBegun(w) {
		t.Fatal("the daemon was not asked to restart")
	}
}

// POST /api/service/restart with {"now": true} begins immediately while a
// Thread is busy. The forced shutdown marks it Interrupted, to go on after the
// start or not as the setting for interrupted turns says.
func TestRestartNowBeginsWhileBusyAndResumesBySetting(t *testing.T) {
	t.Parallel()
	for setting, want := range map[string]string{store.ResumeAlways: StateWorking, store.ResumeNever: ""} {
		t.Run(setting, func(t *testing.T) {
			restartNowWhileBusy(t, setting, want)
		})
	}
}

func restartNowWhileBusy(t *testing.T, setting, want string) {
	t.Helper()
	_, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	if _, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(setting)}); err != nil {
		t.Fatal(err)
	}
	sum, conv := createSession(t, m, prov)
	if _, err := m.Rename(sum.ID, "Fix session timeout"); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "working", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })

	code, st, body := serviceCallBody(t, ts, auth, http.MethodPost, "/api/service/restart", `{"now":true}`)
	if code != http.StatusOK || st.Restart != restartRestarting {
		t.Fatalf("POST now = %d %s", code, body)
	}
	if !restartBegun(w) {
		t.Fatal("the daemon was not asked to restart")
	}
	if stopped, err := m.shutdownForRestart(context.Background(), w.forced()); !stopped || err != nil {
		t.Fatalf("shutdownForRestart(true) = %v, %v", stopped, err)
	}
	if got := mustSummary(t, m, sum.ID); got.State != StateInterrupted {
		t.Fatalf("state after forced restart = %q, want %q", got.State, StateInterrupted)
	}
	m.mu.Lock()
	resumeTurn := m.sessions[sum.ID].resume.state
	m.mu.Unlock()
	if resumeTurn != want {
		t.Fatalf("resumeTurn = %q, want %q", resumeTurn, want)
	}
}

// A CLI update in progress still blocks a forced restart until the update ends.
func TestRestartNowWaitsForACLIUpdate(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)
	_, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	m.cli.mu.Lock()
	m.cliStatusLocked("fake").State = cliUpdating
	m.cli.mu.Unlock()

	code, st, body := serviceCallBody(t, ts, auth, http.MethodPost, "/api/service/restart", `{"now":true}`)
	if code != http.StatusOK || st.Restart != restartPending {
		t.Fatalf("POST now during CLI update = %d %s", code, body)
	}
	if restartBegun(w) {
		t.Fatal("forced restart began during a CLI update")
	}
	if stopped, _ := m.shutdownForRestart(context.Background(), true); stopped {
		t.Fatal("shutdownForRestart(true) shut down during a CLI update")
	}

	m.cli.mu.Lock()
	m.cliStatusLocked("fake").State = cliUpdated
	m.cli.mu.Unlock()
	m.tryRestart()
	if !restartBegun(w) || w.status().Restart != restartRestarting {
		t.Fatalf("forced restart did not begin after CLI update ended: %+v", w.status())
	}
}

// DELETE /api/service/restart clears a pending restart and is harmless when none
// is pending.
func TestCancelRestartClearsPending(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	// Stage the replacement before the manager starts child processes. A fork
	// during the write can hold the script open and cause ETXTBSY on exec.
	next := path + ".next"
	installBinary(t, next, "echo v1.1.0")
	m, prov, ts, auth := restartManager(t, w)
	_, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")

	// Harmless when no restart is pending.
	code, st, body := serviceCall(t, ts, auth, http.MethodDelete, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartNone {
		t.Fatalf("DELETE when idle = %d %s", code, body)
	}

	// Same-version pending restart cancelled back to none.
	code, st, body = serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartPending {
		t.Fatalf("POST while working = %d %s", code, body)
	}
	code, st, body = serviceCall(t, ts, auth, http.MethodDelete, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartNone {
		t.Fatalf("DELETE pending same-version = %d %s", code, body)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.tryRestart()
	if restartBegun(w) {
		t.Fatal("cancelled restart still began once idle")
	}

	// Newer-version pending restart cancelled back to available.
	conv.EmitTurn(agentapi.TurnWorking, "")
	noErr(t, os.Rename(next, path))
	code, st, body = serviceCall(t, ts, auth, http.MethodPost, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartPending {
		t.Fatalf("POST newer while working = %d %s", code, body)
	}
	code, st, body = serviceCall(t, ts, auth, http.MethodDelete, "/api/service/restart")
	if code != http.StatusOK || st.Restart != restartAvailable {
		t.Fatalf("DELETE pending newer = %d %s", code, body)
	}
}

// ServiceStatus lists busy Threads (bounded to maxBusyThreads with busy_total)
// and includes started_at.
func TestServiceStatusListsBusyThreadsAndStartedAt(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, ts, auth := restartManager(t, w)

	// Idle thread should not appear.
	createSession(t, m, prov)

	// Working thread and awaiting-answer thread.
	s1, c1 := createSession(t, m, prov)
	noErr(t, func() error { _, err := m.Rename(s1.ID, "Fix session timeout"); return err }())
	c1.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "s1 working", func() bool { return mustSummary(t, m, s1.ID).State == StateWorking })

	s2, c2 := createSession(t, m, prov)
	noErr(t, func() error { _, err := m.Rename(s2.ID, "Bump katex override"); return err }())
	c2.Emit(agentapi.Event{
		Kind: agentapi.EventInteraction,
		Interaction: &agentapi.Interaction{
			ID: "q1", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Title: "Proceed?",
		},
	})
	waitUntil(t, "s2 awaiting answer", func() bool { return mustSummary(t, m, s2.ID).State == StateAwaitingAnswer })

	code, st, body := serviceCall(t, ts, auth, http.MethodGet, "/api/service")
	if code != http.StatusOK || st.StartedAt.IsZero() || st.BusyTotal != 2 || len(st.Busy) != 2 {
		t.Fatalf("GET busy = %d %s", code, body)
	}
	byID := map[string]BusyThread{}
	for _, b := range st.Busy {
		byID[b.ID] = b
	}
	if byID[s1.ID] != (BusyThread{ID: s1.ID, Title: "Fix session timeout", State: StateWorking}) {
		t.Fatalf("busy s1 = %+v", byID[s1.ID])
	}
	if byID[s2.ID] != (BusyThread{ID: s2.ID, Title: "Bump katex override", State: StateAwaitingAnswer}) {
		t.Fatalf("busy s2 = %+v", byID[s2.ID])
	}

	// Bound list to maxBusyThreads while reporting full busy_total.
	for range maxBusyThreads {
		_, c := createSession(t, m, prov)
		c.EmitTurn(agentapi.TurnWorking, "")
	}
	waitUntil(t, "all busy", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.busyTasksLocked() == maxBusyThreads+2
	})
	code, st, body = serviceCall(t, ts, auth, http.MethodGet, "/api/service")
	if code != http.StatusOK || len(st.Busy) != maxBusyThreads || st.BusyTotal != maxBusyThreads+2 {
		t.Fatalf("bounded GET = %d len=%d total=%d %s", code, len(st.Busy), st.BusyTotal, body)
	}
}

// An unreadable binary still refuses both normal and forced restarts via HTTP.
func TestRestartRefusesUnreadableBinary(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	_, _, ts, auth := restartManager(t, w)
	installBinary(t, path, "exit 3")

	for _, body := range []string{`{}`, `{"now":true}`} {
		code, _, resp := serviceCallBody(t, ts, auth, http.MethodPost, "/api/service/restart", body)
		if code != http.StatusConflict || !strings.Contains(resp, "cannot restart") {
			t.Fatalf("POST %s onto broken binary = %d %s", body, code, resp)
		}
	}
}

func TestServiceRoutesWithoutABinaryWatch(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		path := map[string]string{
			http.MethodGet:    "/api/service",
			http.MethodPost:   "/api/service/restart",
			http.MethodDelete: "/api/service/restart",
		}[method]
		if code, _, body := serviceCall(t, ts, auth, method, path); code != http.StatusNotFound {
			t.Fatalf("%s %s = %d %s", method, path, code, body)
		}
	}
	var meta Meta
	if err := json.Unmarshal(ts.do(http.MethodGet, "/api/meta", "", auth).Body.Bytes(), &meta); err != nil || meta.Service != nil {
		t.Fatalf("meta service = %+v, %v", meta.Service, err)
	}
}

// What ends the service: not a SIGHUP, nor a restart that has to wait, but a
// signal to stop, a restart that can go, and a server that failed.
func TestServeUntilStopped(t *testing.T) {
	path, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, _, _ := restartManager(t, w)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	installBinary(t, path, "echo v1.1.0")
	signals, served, ended := make(chan os.Signal), make(chan error, 1), make(chan error, 1)
	serve := func() { go func() { ended <- serveUntilStopped(m, signals, served) }() }

	serve()
	w.requests <- struct{}{}
	waitUntil(t, "the restart to wait for the thread", w.wanted.Load)
	signals <- syscall.SIGHUP
	signals <- syscall.SIGTERM
	if err := <-ended; err != nil || m.isClosed() {
		t.Fatalf("stopped by a signal = %v, closed %t", err, m.isClosed())
	}

	for _, tc := range []struct{ failed, want error }{{http.ErrServerClosed, nil}, {net.ErrClosed, net.ErrClosed}} {
		served <- tc.failed
		serve()
		if err := <-ended; !errors.Is(err, tc.want) {
			t.Fatalf("server ended with %v = %v, want %v", tc.failed, err, tc.want)
		}
	}

	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the thread to end its turn", func() bool { return !busy(mustSummary(t, m, sum.ID).State) })
	serve()
	select {
	case w.requests <- struct{}{}:
	default: // the end of the turn asked for it already
	}
	if err := <-ended; !errors.Is(err, errRestart) || !m.isClosed() {
		t.Fatalf("restart = %v, closed %t", err, m.isClosed())
	}
}

// A restart stops the service like uam web stop (state removed, lock
// released, providers shut down) and ends runDaemon with errRestart.
func TestDaemonStopsForARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uam")
	installBinary(t, path, "echo v1.0.0")
	prov := agenttest.NewProvider("fake", allCaps)
	dir, done, logs := serveDaemon(t, DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{prov}, Version: "v1.0.0", Executable: path})
	st, running := ReadRunning(dir)
	if !running {
		t.Fatal("service not running")
	}
	installBinary(t, path, "echo v1.1.0")
	token, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	login, err := http.NewRequest(http.MethodPost, st.URL()+"api/login", strings.NewReader(`{"token":"`+token+`"}`))
	noErr(t, err)
	login.Header.Set("Content-Type", "application/json")
	resp, err := daemonClient.Do(login)
	noErr(t, err)
	_ = resp.Body.Close()
	restart, err := http.NewRequest(http.MethodPost, st.URL()+"api/service/restart", strings.NewReader(`{}`))
	noErr(t, err)
	restart.Header.Set("Content-Type", "application/json")
	restart.AddCookie(resp.Cookies()[0])
	resp, err = daemonClient.Do(restart)
	noErr(t, err)
	var status ServiceStatus
	_ = json.NewDecoder(resp.Body).Decode(&status)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || status.Restart != restartRestarting {
		t.Fatalf("POST restart = %d %+v", resp.StatusCode, status)
	}
	select {
	case err := <-done:
		if !errors.Is(err, errRestart) {
			t.Fatalf("runDaemon = %v, want errRestart", err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("service did not stop for the restart")
	}
	if _, running := ReadRunning(dir); running || !lockFree(dir) {
		t.Fatal("a service stopped for a restart still looks running or holds the lock")
	}
	setFolderLockWait(t, 0)
	folder, err := lockFolder(filepath.Dir(TokenPath()))
	if err != nil {
		t.Fatalf("the restarted service could not take the settings folder: %v", err)
	}
	noErr(t, folder.Close())
	if _, err := os.Stat(statePath(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("web.json after the stop: %v", err)
	}
	if prov.ShutdownCalls() != 1 || !strings.Contains(logs.String(), "uam web stopping to restart") {
		t.Fatalf("provider shutdowns %d; logs %q", prov.ShutdownCalls(), logs.String())
	}
}

// The service takes the custom model keys out of its environment at start: a
// repository's hook, run by the service's git, sees no such name, while the
// service still has the key and a restart gets it back.
func TestServiceKeepsModelKeysFromRepositoryHooks(t *testing.T) {
	const key = store.CustomModelKeyPrefix + "HOOK"
	t.Setenv(key, "hook-key")
	repo, path := gitRepoFixture(t), filepath.Join(t.TempDir(), "uam")
	names := filepath.Join(t.TempDir(), "names")
	noErr(t, os.WriteFile(filepath.Join(repo, ".git", "hooks", "post-checkout"), []byte("#!/bin/sh\nenv | sed 's/=.*//' > '"+names+"'\n"), 0o700))
	installBinary(t, path, "echo v1.0.0")
	restarted := make(chan []string, 1)
	execve = func(_ string, _, env []string) error { restarted <- env; return syscall.ENOEXEC }
	t.Cleanup(func() { execve = syscall.Exec })

	dir := ownerOnlyDir(t)
	t.Setenv("UAM_SESSION_DIR", dir)
	t.Setenv("UAM_CONFIG_DIR", t.TempDir())
	t.Setenv(readyEnv, "")
	done := make(chan error, 1)
	go func() {
		done <- RunDaemon(DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{agenttest.NewProvider("fake", allCaps)}, Version: "v1.0.0", Executable: path})
	}()
	var st DaemonState
	waitUntil(t, "the service", func() (running bool) { st, running = ReadRunning(dir); return running })
	token, err := LoadOrCreateToken(TokenPath())
	noErr(t, err)
	var cookies []*http.Cookie
	call := func(method, path, body string, out any) {
		t.Helper()
		req, err := http.NewRequest(method, st.URL()+"api/"+path, strings.NewReader(body))
		noErr(t, err)
		req.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := daemonClient.Do(req)
		noErr(t, err)
		defer func() { _ = resp.Body.Close() }()
		data, _ := io.ReadAll(resp.Body)
		if resp.StatusCode/100 != 2 {
			t.Fatalf("%s %s = %d %s", method, path, resp.StatusCode, data)
		}
		cookies = append(cookies, resp.Cookies()...)
		if out != nil {
			noErr(t, json.Unmarshal(data, out))
		}
	}
	call(http.MethodPost, "login", `{"token":"`+token+`"}`, nil)
	var project struct{ ID string }
	call(http.MethodPost, "projects", `{"dir":"`+repo+`"}`, &project)
	call(http.MethodPost, "sessions", `{"provider":"fake","project_id":"`+project.ID+`","place":{"mode":"branch"}}`, nil)
	seen, err := os.ReadFile(names)
	noErr(t, err)
	if !strings.Contains(string(seen), "GIT_") || strings.Contains(string(seen), store.CustomModelKeyPrefix) {
		t.Errorf("the hook ran with %d variables, a %s* one among them: %v", len(strings.Fields(string(seen))), store.CustomModelKeyPrefix, strings.Contains(string(seen), store.CustomModelKeyPrefix))
	}
	var settings Settings
	call(http.MethodPatch, "settings", `{"custom_models":[{"name":"lab","base_url":"https://lab.example/v1","model_id":"m","api_key_env":"`+key+`"}]}`, &settings)
	if len(settings.CustomModels) != 1 || !settings.CustomModels[0].KeyPresent {
		t.Errorf("custom models = %+v, want the key present", settings.CustomModels)
	}

	installBinary(t, path, "echo v1.1.0")
	call(http.MethodPost, "service/restart", `{"now":true}`, nil)
	select {
	case env := <-restarted:
		if !slices.Contains(env, key+"=hook-key") {
			t.Error("the restarted service gets no key")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("service did not restart")
	}
	if err := <-done; !errors.Is(err, syscall.ENOEXEC) {
		t.Fatalf("RunDaemon = %v", err)
	}
}

// The restart runs the binary at the resolved path with the service's
// arguments and environment; a failed exec is an error, not a return to
// serving.
func TestRestartServiceExecsTheBinary(t *testing.T) {
	var gotPath string
	var gotArgv, gotEnv []string
	execve = func(path string, argv, env []string) error {
		gotPath, gotArgv, gotEnv = path, argv, env
		return syscall.ENOEXEC
	}
	t.Cleanup(func() { execve = syscall.Exec })
	err := restartService("/opt/uam/bin/uam", []string{"__web", "--listen", "127.0.0.1:8260", "--log-headers"}, []string{"HOME=/home/u", "PATH=/usr/bin"})
	if !errors.Is(err, syscall.ENOEXEC) || !strings.Contains(err.Error(), "restart uam web onto /opt/uam/bin/uam") {
		t.Fatalf("restartService = %v", err)
	}
	if gotPath != "/opt/uam/bin/uam" || !slices.Equal(gotArgv, []string{"/opt/uam/bin/uam", "__web", "--listen", "127.0.0.1:8260", "--log-headers"}) || !slices.Equal(gotEnv, []string{"HOME=/home/u", "PATH=/usr/bin"}) {
		t.Fatalf("exec %q %q %q", gotPath, gotArgv, gotEnv)
	}
}

// Restart now while a restart is already under way forces it, and a forced
// restart the daemon postpones (a CLI update began) asks the loop to try again.
func TestRestartNowForcesARestartUnderWay(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	noErr(t, w.request(false))
	if !w.begin() {
		t.Fatal("begin refused a wanted restart")
	}
	noErr(t, w.request(true))
	if !w.forced() {
		t.Fatal("Restart now while restarting did not force the restart")
	}
	<-w.requests
	w.postpone()
	select {
	case <-w.kick:
	default:
		t.Fatal("a postponed forced restart did not ask the loop to try again")
	}
	if !w.wanted.Load() || w.status().Restart != restartPending {
		t.Fatalf("postponed restart = %+v, want pending", w.status())
	}
}

// A service that does not know its own version cannot restart, and a restart
// that was wanted is dropped once the installed binary cannot be read.
func TestRestartRefusedWithoutAKnownVersion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uam")
	installBinary(t, path, "echo v1.0.0")
	w := newBinaryWatch(path, "", nil)
	if err := w.request(false); err == nil || !strings.Contains(err.Error(), "installed uam version is unknown") {
		t.Fatalf("request with no version = %v", err)
	}

	_, w, _ = fakeBinary(t, "v1.0.0")
	noErr(t, w.request(true))
	w.mu.Lock()
	w.installed = ""
	w.mu.Unlock()
	if w.begin() || w.wanted.Load() || w.forced() {
		t.Fatal("begin started, or kept, a restart onto an unknown binary")
	}
}

func TestRestartServiceRefusesAMalformedBody(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	_, _, ts, auth := restartManager(t, w)
	code, _, body := serviceCallBody(t, ts, auth, http.MethodPost, "/api/service/restart", `{"now":`)
	if code != http.StatusBadRequest {
		t.Fatalf("POST malformed body = %d %s", code, body)
	}
	if restartBegun(w) {
		t.Fatal("a malformed request began a restart")
	}
}

// A Thread that holds a restart back but whose reported state is not busy is
// listed by what it does: work in the background, a claimed permission, or a
// queued message.
func TestBusyThreadStateOfAQuietThread(t *testing.T) {
	pending := &interaction{Interaction: agentapi.Interaction{ID: "p1", Kind: agentapi.InteractionPermission, State: agentapi.InteractionPending}, yolo: true}
	for _, tc := range []struct {
		name string
		s    *webSession
		want string
	}{
		{"busy state", &webSession{base: StateWorking}, StateWorking},
		{"asking", &webSession{base: StateIdle, asking: true}, StateWorking},
		{"claimed permission", &webSession{base: StateIdle, asks: threadAsks{all: []*interaction{pending}}}, StateAwaitingPermission},
		{"nothing running", &webSession{base: StateIdle}, "queued"},
	} {
		if got := busyThreadStateLocked(tc.s); got != tc.want {
			t.Errorf("%s: busyThreadStateLocked = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// Busy Threads with the same activity time are listed in id order.
func TestBusyThreadsTieBreakByID(t *testing.T) {
	_, w, _ := fakeBinary(t, "v1.0.0")
	m, prov, _, _ := restartManager(t, w)
	s1, c1 := createSession(t, m, prov)
	s2, c2 := createSession(t, m, prov)
	c1.EmitTurn(agentapi.TurnWorking, "")
	c2.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "both working", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.busyTasksLocked() == 2
	})
	m.mu.Lock()
	at := time.Now()
	for _, s := range m.sessions {
		s.updatedAt = at
	}
	busy, total := m.busyThreadsLocked()
	m.mu.Unlock()
	first, second := s1.ID, s2.ID
	if second < first {
		first, second = second, first
	}
	if total != 2 || len(busy) != 2 || busy[0].ID != first || busy[1].ID != second {
		t.Fatalf("busy = %+v (total %d), want %s then %s", busy, total, first, second)
	}
}
