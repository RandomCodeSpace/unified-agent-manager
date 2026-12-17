package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// stubSpecProbe answers login-shell lookups from found until the test ends
// and records the names asked for.
func stubSpecProbe(t *testing.T, found map[string]string) *[]string {
	t.Helper()
	var asked []string
	prev := specProbe
	specProbe = func(_ context.Context, name string) string {
		asked = append(asked, name)
		return found[name]
	}
	t.Cleanup(func() { specProbe = prev })
	return &asked
}

// stubSpecExec runs setups with run until the test ends.
func stubSpecExec(t *testing.T, run spectools.ExecFunc) {
	t.Helper()
	prev := specExec
	specExec = run
	t.Cleanup(func() { specExec = prev })
}

// Check again reloads the Thread's customizations, reads the folder again
// and tells a CLI the login shell finds from one that is missing.
func TestCheckThreadSpec(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "openspec"))
	var reloads atomic.Int32
	ts.m.mu.Lock()
	ts.m.sessions[sum.ID].conv = &reloadConversation{Conversation: conv, reload: func(context.Context) error { reloads.Add(1); return nil }}
	ts.m.mu.Unlock()
	path := "/api/sessions/" + sum.ID + "/spec/check"

	asked := stubSpecProbe(t, nil)
	st := specPost(t, ts, http.StatusOK, path, "")
	openspec := st.Tools[1]
	if !st.Enabled || st.Tool != spectools.OpenSpec || openspec.Problem != spectools.ProblemCLIMissing || openspec.CLI.Path != "" || reloads.Load() != 1 || !slices.Equal(*asked, []string{"openspec"}) {
		t.Fatalf("missing everywhere: %+v reloads %d asked %q", openspec, reloads.Load(), *asked)
	}

	stubSpecProbe(t, map[string]string{"openspec": "/home/u/.local/bin/openspec"})
	st = specPost(t, ts, http.StatusOK, path, "")
	if openspec := st.Tools[1]; openspec.Problem != spectools.ProblemCLIOutsidePath || openspec.CLI.Path != "/home/u/.local/bin/openspec" || openspec.CLI.Found || reloads.Load() != 2 {
		t.Fatalf("outside PATH: %+v reloads %d", openspec, reloads.Load())
	}
	if st.Thread == nil || st.Feature == nil {
		t.Fatalf("check dropped the Thread's workflow: %+v", st)
	}
	// A plain read reports the problem as before.
	if got, _ := specGet(t, ts, "/api/sessions/"+sum.ID+"/spec"); got.Tools[1].Problem != spectools.ProblemCLIMissing {
		t.Fatalf("GET problem = %q", got.Tools[1].Problem)
	}

	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/sessions/missing/spec/check", "", withCookie(ts))
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	if w := ts.want(t, http.StatusOK, http.MethodPost, path, "", withCookie(ts)); w.Body.String() != "{\"enabled\":false}\n" || reloads.Load() != 2 {
		t.Fatalf("off = %s reloads %d", w.Body, reloads.Load())
	}
}

// specCheck posts a check and returns its state and reload error.
func specCheck(t *testing.T, ts *testServer, id string) SpecCheckResult {
	t.Helper()
	w := ts.want(t, http.StatusOK, http.MethodPost, "/api/sessions/"+id+"/spec/check", "", withCookie(ts))
	var res SpecCheckResult
	noErr(t, json.Unmarshal(w.Body.Bytes(), &res))
	if !res.Enabled || len(res.Tools) == 0 {
		t.Fatalf("check = %s", w.Body)
	}
	return res
}

// A check always reads the folder again and probes the login shell. It
// reloads only an open, quiet conversation, keeps the Thread's MCP
// switches, and reports a reload that failed or was skipped.
func TestCheckThreadSpecReloadOnlyWhenOpenAndQuiet(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "openspec"))
	var reloads atomic.Int32
	reloadErr := errors.New("MCP server other failed to start")
	wrapped := &reloadConversation{Conversation: conv, reload: func(context.Context) error { reloads.Add(1); return reloadErr }}
	ts.m.mu.Lock()
	s := ts.m.sessions[sum.ID]
	s.conv = wrapped
	ts.m.mu.Unlock()
	asked := stubSpecProbe(t, nil)
	state := func() (bool, bool) {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return s.conv != nil, s.applyMCP
	}

	// An unrelated server failing the reload does not fail the check.
	res := specCheck(t, ts, sum.ID)
	if open, apply := state(); res.ReloadError != reloadErr.Error() || reloads.Load() != 1 || len(*asked) != 1 || !open || apply {
		t.Fatalf("failed reload: %+v reloads %d asked %q open %t applyMCP %t", res, reloads.Load(), *asked, open, apply)
	}

	// A busy Thread is not reloaded.
	ts.m.mu.Lock()
	s.queue = []QueuedPrompt{{RequestID: "queued", Text: "keep me"}}
	ts.m.mu.Unlock()
	res = specCheck(t, ts, sum.ID)
	if !strings.Contains(res.ReloadError, "queued") || reloads.Load() != 1 || len(*asked) != 2 {
		t.Fatalf("busy: %+v reloads %d asked %q", res, reloads.Load(), *asked)
	}
	ts.m.mu.Lock()
	s.queue = nil
	ts.m.mu.Unlock()

	// A reload that lost the Thread's custom agent closes the conversation.
	wrapped.reload = func(context.Context) error { reloads.Add(1); return agentapi.ErrAgentUnavailable }
	res = specCheck(t, ts, sum.ID)
	if open, apply := state(); res.ReloadError == "" || reloads.Load() != 2 || open || apply {
		t.Fatalf("agent lost: %+v reloads %d open %t applyMCP %t", res, reloads.Load(), open, apply)
	}

	// A closed or archived Thread is not reloaded and keeps its switches.
	ts.m.mu.Lock()
	s.stage = StageArchived
	ts.m.mu.Unlock()
	res = specCheck(t, ts, sum.ID)
	if open, apply := state(); res.ReloadError != "" || reloads.Load() != 2 || len(*asked) != 4 || open || apply {
		t.Fatalf("closed: %+v reloads %d asked %q open %t applyMCP %t", res, reloads.Load(), *asked, open, apply)
	}
	if w := ts.want(t, http.StatusOK, http.MethodPost, "/api/sessions/"+sum.ID+"/spec/check", "", withCookie(ts)); strings.Contains(w.Body.String(), "reload_error") {
		t.Fatalf("no reload error = %s", w.Body)
	}
}

func setupPost(t *testing.T, ts *testServer, code int, id, body string) (SpecSetupResult, string) {
	t.Helper()
	w := ts.want(t, code, http.MethodPost, "/api/projects/"+id+"/spec/setup", body, withCookie(ts))
	var res SpecSetupResult
	if code == http.StatusOK {
		noErr(t, json.Unmarshal(w.Body.Bytes(), &res))
	}
	return res, w.Body.String()
}

// Setup runs the tool's command in the Project's folder and answers how it
// ended with the folder's state after it.
func TestSetupProjectSpec(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	var gotDir string
	var gotArgv []string
	stubSpecExec(t, func(_ context.Context, dir string, _, argv []string) (int, string, error) {
		gotDir, gotArgv = dir, argv
		noErr(t, os.MkdirAll(filepath.Join(dir, ".specify"), 0o750))
		return 0, "", nil
	})

	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`)
	if !res.OK || res.ExitCode != 0 || gotDir != dir || strings.Join(gotArgv, " ") != spectools.SpecKitInit {
		t.Fatalf("setup = %s in %q running %q", body, gotDir, gotArgv)
	}
	if !res.State.Enabled || res.State.Tool != spectools.SpecKit || !res.State.Tools[0].Configured || res.State.Thread != nil {
		t.Fatalf("state after setup = %s", body)
	}
	for _, key := range []string{`"ok":true`, `"exit_code":0`, `"stderr_tail":""`, `"state":{"enabled":true`} {
		if !strings.Contains(body, key) {
			t.Errorf("body lacks %s: %s", key, body)
		}
	}

	gotArgv = nil
	_, body = setupPost(t, ts, http.StatusConflict, id, `{"tool":"speckit","mode":"init"}`)
	if gotArgv != nil || !strings.Contains(body, "already set up") {
		t.Fatalf("second init ran %q: %s", gotArgv, body)
	}

	// Adding Copilot needs Spec Kit set up; a failure carries its exit code
	// and error output.
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) {
		return 2, "no integration", nil
	})
	res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"add_copilot"}`)
	if res.OK || res.ExitCode != 2 || res.StderrTail != "no integration" {
		t.Fatalf("add_copilot = %s", body)
	}
	other := addProject(t, ts.m, specFolder(t, ""))
	if _, body = setupPost(t, ts, http.StatusConflict, other, `{"tool":"speckit","mode":"add_copilot"}`); !strings.Contains(body, "not set up") {
		t.Fatalf("add_copilot without Spec Kit = %s", body)
	}
	if _, body = setupPost(t, ts, http.StatusConflict, other, `{"tool":"openspec","mode":"init"}`); !strings.Contains(body, "openspec is not on UAM's PATH") {
		t.Fatalf("openspec without its CLI = %s", body)
	}

	setupPost(t, ts, http.StatusBadRequest, id, `{"tool":"openspec","mode":"add_copilot"}`)
	setupPost(t, ts, http.StatusBadRequest, id, `{"tool":"git","mode":"init"}`)
	setupPost(t, ts, http.StatusBadRequest, id, `not json`)
	setupPost(t, ts, http.StatusNotFound, "missing", `{"tool":"speckit","mode":"init"}`)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	if _, body = setupPost(t, ts, http.StatusConflict, other, `{"tool":"speckit","mode":"init"}`); !strings.Contains(body, "off in Settings") {
		t.Fatalf("switch off = %s", body)
	}
}

// Two setups of one Project run one after the other: the second reads the
// folder after the first and is refused.
func TestSetupProjectSpecSerialized(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	var running, overlapped, runs atomic.Int32
	stubSpecExec(t, func(_ context.Context, dir string, _, _ []string) (int, string, error) {
		if running.Add(1) > 1 {
			overlapped.Store(1)
		}
		defer running.Add(-1)
		runs.Add(1)
		time.Sleep(50 * time.Millisecond)
		noErr(t, os.MkdirAll(filepath.Join(dir, "openspec"), 0o750))
		noErr(t, os.WriteFile(filepath.Join(dir, "openspec", "config.yaml"), []byte("schema: spec-driven\n"), 0o600))
		return 0, "", nil
	})
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := range codes {
		wg.Go(func() {
			codes[i] = ts.do(http.MethodPost, "/api/projects/"+id+"/spec/setup", `{"tool":"openspec","mode":"init"}`, withCookie(ts)).Code
		})
	}
	wg.Wait()
	slices.Sort(codes)
	if overlapped.Load() != 0 || runs.Load() != 1 || !slices.Equal(codes, []int{http.StatusOK, http.StatusConflict}) {
		t.Fatalf("overlapped %d runs %d codes %v", overlapped.Load(), runs.Load(), codes)
	}
}

// The real runner starts the CLI found on PATH in the Project's folder.
func TestSetupProjectSpecRunsFakeCLI(t *testing.T) {
	bin := noSpecCLIs(t)
	noErr(t, os.WriteFile(filepath.Join(bin, "openspec"), []byte("#!/bin/sh\necho \"$OPENSPEC_TELEMETRY $*\" > ran.txt\necho done >&2\nexit 1\n"), 0o700)) // #nosec G306 -- a test CLI stand-in.
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"openspec","mode":"init"}`)
	if res.OK || res.ExitCode != 1 || res.StderrTail != "done\n" {
		t.Fatalf("setup = %s", body)
	}
	ran, err := os.ReadFile(filepath.Join(dir, "ran.txt"))
	noErr(t, err)
	if got := strings.TrimSpace(string(ran)); got != "0 "+strings.TrimPrefix(spectools.OpenSpecInit, "openspec ") {
		t.Fatalf("ran %q", got)
	}
}

// Adding Copilot to a Spec Kit that already has Copilot skills is refused.
func TestSetupProjectSpecAddCopilotRefusedWithSkills(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, specFolder(t, "speckit-clarify"))
	ran := false
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) { ran = true; return 0, "", nil })
	if _, body := setupPost(t, ts, http.StatusConflict, id, `{"tool":"speckit","mode":"add_copilot"}`); ran || !strings.Contains(body, "Copilot skills") {
		t.Fatalf("ran %t: %s", ran, body)
	}
}

// Setup runs only in a Project's own folder: never in No Project's scratch
// root, a folder that is gone or empty, or a folder replaced by a link.
func TestSetupProjectSpecRefusesUnsafeFolders(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	var ran []string
	stubSpecExec(t, func(_ context.Context, dir string, _, _ []string) (int, string, error) {
		ran = append(ran, dir)
		return 0, "", nil
	})
	const body = `{"tool":"openspec","mode":"init"}`
	if _, got := setupPost(t, ts, http.StatusConflict, scratchOf(t, ts.m).ID, body); !strings.Contains(got, "No Project") {
		t.Errorf("No Project = %s", got)
	}

	missing := specFolder(t, "")
	missingID := addProject(t, ts.m, missing)
	noErr(t, os.Remove(missing))
	setupPost(t, ts, http.StatusConflict, missingID, body)

	linked := specFolder(t, "")
	linkedID := addProject(t, ts.m, linked)
	noErr(t, os.Remove(linked))
	noErr(t, os.Symlink(t.TempDir(), linked))
	setupPost(t, ts, http.StatusConflict, linkedID, body)

	empty := addProject(t, ts.m, specFolder(t, ""))
	ts.m.mu.Lock()
	ts.m.projects[empty].Dir = ""
	ts.m.mu.Unlock()
	setupPost(t, ts, http.StatusConflict, empty, body)

	if len(ran) != 0 {
		t.Fatalf("setup ran in %q", ran)
	}
}

// A setup waiting for another one reads the Project, the switch and the
// service again before it runs; a removed Project drops its setup lock.
func TestSetupProjectSpecWaiterRechecks(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	var runs atomic.Int32
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) { runs.Add(1); return 0, "", nil })
	for name, c := range map[string]struct {
		code   int
		change func(id string)
		undo   func()
	}{
		"removed": {http.StatusNotFound, func(id string) { noErr(t, ts.m.RemoveProject(id)) }, func() {}},
		"off": {http.StatusConflict, func(string) {
			ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
		}, func() {
			ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":true}`, withCookie(ts))
		}},
		"closed": {http.StatusServiceUnavailable, func(string) {
			ts.m.mu.Lock()
			ts.m.closed = true
			ts.m.mu.Unlock()
		}, func() {
			ts.m.mu.Lock()
			ts.m.closed = false
			ts.m.mu.Unlock()
		}},
	} {
		id := addProject(t, ts.m, specFolder(t, ""))
		held := new(sync.Mutex)
		held.Lock()
		ts.m.specSetups.Store(id, held)
		done := make(chan int)
		go func() {
			done <- ts.do(http.MethodPost, "/api/projects/"+id+"/spec/setup", `{"tool":"openspec","mode":"init"}`, withCookie(ts)).Code
		}()
		time.Sleep(100 * time.Millisecond)
		c.change(id)
		held.Unlock()
		code := <-done
		c.undo()
		if code != c.code || runs.Load() != 0 {
			t.Errorf("%s: code %d runs %d; want %d and none", name, code, runs.Load(), c.code)
		}
		if _, kept := ts.m.specSetups.Load(id); name == "removed" && kept {
			t.Errorf("removed Project kept its setup lock")
		}
	}
}
