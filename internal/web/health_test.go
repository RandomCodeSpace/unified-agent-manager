package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// healthProvider is a provider whose CLI setup and runtime the tests set.
type healthProvider struct {
	*accountProvider
	agentapi.CLIUpdater // not updated here: only RuntimeStalls is called
	setup               agentapi.CLISetup
	stopped             bool
	stalls              int
	accountErr          error
}

func (p *healthProvider) CLISetup(context.Context) agentapi.CLISetup { return p.setup }
func (p *healthProvider) RuntimeStalls() int                         { return p.stalls }
func (p *healthProvider) RuntimeAccount(ctx context.Context) (agentapi.Account, bool, error) {
	if p.stopped || p.accountErr != nil {
		return agentapi.Account{}, !p.stopped, p.accountErr
	}
	acct, err := p.CheckAccount(ctx)
	return acct, true, err
}

func newHealthProvider() *healthProvider {
	return &healthProvider{accountProvider: newAccountProvider(true), setup: agentapi.CLISetup{Found: true, Installed: "1.0.130", Minimum: "1.0.127"}}
}

func newHealthServer(t *testing.T) (*testServer, *healthProvider) {
	t.Helper()
	p := newHealthProvider()
	return healthServer(t, p), p
}

func healthServer(t *testing.T, p agentapi.Provider) *testServer {
	t.Helper()
	m := startManager(t, openTestStore(t), p)
	m.useGH(t, func(context.Context, string, ...string) (string, error) { return "gh version 2.63.1", nil })
	m.useGitLab(t, glabStatusClient(t, glabStatusFixture))
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "v1.2.3"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	return &testServer{srv: srv, m: m}
}

// is fails unless c has state, a text with every part of want, and a next
// step exactly when it is not OK.
func (c HealthCheck) is(t *testing.T, what, state string, want ...string) {
	t.Helper()
	all := c.Text + " | " + c.Detail + " | " + c.Fix + " | " + c.Page
	for _, part := range want {
		if !strings.Contains(all, part) {
			t.Errorf("%s: %+v lacks %q", what, c, part)
		}
	}
	if c.State != state {
		t.Errorf("%s: state %q, want %q (%+v)", what, c.State, state, c)
	}
	if step := c.Fix != "" || c.Page != ""; step != (state != healthOK) {
		t.Errorf("%s: %s with next step %q %q", what, c.State, c.Fix, c.Page)
	}
}

func TestHealthOfTheCLIAndNode(t *testing.T) {
	t.Parallel()
	p := newAccountProvider(true)
	check := func(setup agentapi.CLISetup) []HealthCheck {
		setup.Minimum, setup.Install = "1.0.127", "npm install -g it"
		return checkCLISetup(t.Context(), p, &healthProvider{setup: setup})
	}
	cli := func(setup agentapi.CLISetup) HealthCheck { return check(setup)[0] }
	cli(agentapi.CLISetup{}).is(t, "missing", healthBroken, "Not installed", "npm install -g it", "uam web stop")
	cli(agentapi.CLISetup{Found: true, Err: errors.New("exit 1")}).is(t, "failing", healthBroken, "does not start", "exit 1", "fake")
	cli(agentapi.CLISetup{Found: true, Err: fmt.Errorf("slow: %w", agentapi.ErrNoAnswer)}).is(t, "slow", healthLook, "slow", "fake")
	cli(agentapi.CLISetup{Found: true, Installed: "1.0.90", TooOld: true}).is(t, "old", healthBroken, "1.0.90 is installed", "needs 1.0.127", "fake")
	ok := agentapi.CLISetup{Found: true, Installed: "1.0.130"}
	cli(ok).is(t, "current", healthOK, "1.0.130 is installed")
	if got := check(ok); len(got) != 1 {
		t.Fatalf("a CLI that needs no Node.js = %+v", got)
	}
	ok.NodeMinimum = "22"
	check(ok)[1].is(t, "no node", healthBroken, "Not found", "install Node.js 22 or newer")
	ok.Node, ok.NodeTooOld = "18.20.0", true
	check(ok)[1].is(t, "old node", healthBroken, "18.20.0 is installed", "22 or newer")
	ok.Node, ok.NodeTooOld = "24.1.0", false
	check(ok)[1].is(t, "node", healthOK, "24.1.0 is installed")
}

// setInfo changes what is known of the fake provider.
func setInfo(m *Manager, change func(*ProviderInfo)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	info := m.infos["fake"]
	change(&info)
	m.infos["fake"] = info
}

func TestHealthOfTheSignInAndRuntime(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		set        func(*testServer, *healthProvider)
		in, run    string
		inT, runT  string
		runDetails string
	}{
		"signed in":   {func(*testServer, *healthProvider) {}, healthOK, healthOK, "Signed in.", "Running.", ""},
		"signed out":  {func(_ *testServer, p *healthProvider) { p.set(false) }, healthBroken, healthOK, "Signed out.", "Running.", ""},
		"revoked":     {func(_ *testServer, p *healthProvider) { p.reject("Bad credentials") }, healthBroken, healthOK, "revoked", "Running.", ""},
		"no answer":   {func(_ *testServer, p *healthProvider) { p.accountErr = errors.New("start failed") }, healthLook, healthBroken, "Not known", "Does not answer.", "start failed"},
		"stalled":     {func(_ *testServer, p *healthProvider) { p.stalls = 3 }, healthOK, healthLook, "Signed in.", "stalled in 3 turns", ""},
		"not running": {func(_ *testServer, p *healthProvider) { p.stopped = true }, healthOK, healthOK, "Signed in. This is from when it last ran.", "Not running. It starts with the next thread.", ""},
		"not running, last signed out": {func(ts *testServer, p *healthProvider) {
			p.stopped = true
			setInfo(ts.m, func(i *ProviderInfo) { i.Available, i.SignedOut = false, true })
		}, healthBroken, healthOK, "Signed out. This is from", "Not running.", ""},
		"not running, last revoked": {func(ts *testServer, p *healthProvider) {
			p.stopped = true
			setInfo(ts.m, func(i *ProviderInfo) { i.Available, i.SignedOut, i.SignInRejected = false, true, true })
		}, healthBroken, healthOK, "revoked or has expired. This is from", "Not running.", ""},
		"never ran": {func(ts *testServer, p *healthProvider) {
			p.stopped = true
			setInfo(ts.m, func(i *ProviderInfo) { i.Available, i.Reason = false, "not installed" })
		}, healthLook, healthOK, "Not known until Copilot runs.", "Not running.", ""},
		"old runtime": {func(ts *testServer, _ *healthProvider) {
			ts.m.cli.mu.Lock()
			ts.m.cliStatusLocked("fake").Running = "1.0.120"
			ts.m.cli.mu.Unlock()
		}, healthOK, healthLook, "Signed in.", "Running 1.0.120", ""},
		"custom models only": {func(ts *testServer, p *healthProvider) {
			p.set(false)
			ts.m.mu.Lock()
			ts.m.settings.CustomModels = []CustomModel{{Name: "mock", ModelID: "m"}}
			ts.m.mu.Unlock()
		}, healthLook, healthOK, "Only custom models", "Running.", ""},
		"another account": {func(ts *testServer, p *healthProvider) {
			p.source = agentapi.AccountEnv
			ts.m.mu.Lock()
			ts.m.links["fake"] = store.AccountLink{Login: "someone-else"}
			ts.m.mu.Unlock()
		}, healthBroken, healthOK, "another account", "Running.", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts, p := newHealthServer(t)
			tc.set(ts, p)
			got := ts.m.checkSignIn(t.Context(), p, p)
			if len(got) != 2 {
				t.Fatalf("checks = %+v", got)
			}
			if got[0].State != tc.in || !strings.Contains(got[0].Text, tc.inT) || (got[0].Page != "") != (tc.in != healthOK) {
				t.Errorf("sign-in = %+v", got[0])
			}
			if got[1].State != tc.run || !strings.Contains(got[1].Text, tc.runT) || !strings.Contains(got[1].Detail, tc.runDetails) {
				t.Errorf("runtime = %+v", got[1])
			}
		})
	}
}

func TestHealthOfGitAndGH(t *testing.T) {
	t.Parallel()
	checkGit(t.Context()).is(t, "git", healthOK, "is installed")
	ts, _ := newHealthServer(t)
	var calls []string
	answer := func(version string, tokenErr error) {
		calls = nil
		ts.m.useGH(t, func(_ context.Context, _ string, args ...string) (string, error) {
			calls = append(calls, strings.Join(args, " "))
			switch {
			case args[0] == "--version" && version == "":
				return "", errors.New("gh not found")
			case args[0] == "--version":
				return "gh version " + version + " (2025-11-27)", nil
			}
			return "gho_printed-token", tokenErr
		})
	}
	out := errors.New("gh auth: exit status 1: no oauth token found")
	check := func() HealthCheck { return ts.m.checkGH(t.Context()) }
	answer("", nil)
	check().is(t, "missing, not needed", healthOK, "Not installed. No feature")
	answer("2.63.1", out)
	check().is(t, "signed out, not needed", healthOK, "2.63.1 is installed but not signed in. No feature")
	on := true
	_, err := ts.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": on}})
	noErr(t, err)
	check().is(t, "signed out", healthLook, "not signed in", "gh auth login")
	answer("", nil)
	check().is(t, "missing", healthLook, "Not installed", "install the GitHub CLI")
	answer("2.4.0", errors.New(`gh auth: unknown command "token" for "gh auth"`))
	check().is(t, "old", healthOK, "too old to tell")
	answer("2.63.1", nil)
	c := check()
	c.is(t, "signed in", healthOK, "2.63.1 is installed and signed in")
	// Only gh itself is asked, never GitHub, and its token goes nowhere.
	if want := []string{"--version", "auth token"}; !slices.Equal(calls, want) || strings.Contains(c.Text+c.Detail, "gho_") {
		t.Fatalf("calls %q, check %+v", calls, c)
	}
}

// Each GitLab host the Projects use is one line, however many Projects it has.
func TestHealthOfEachGitLabHost(t *testing.T) {
	t.Parallel()
	ts, _ := newHealthServer(t)
	if got := ts.m.checkGitLab(t.Context()); len(got) != 0 {
		t.Fatalf("without a GitLab Project = %+v", got)
	}
	for _, remote := range []string{"git@gitlab.example.test:group/sub/repo.git", "https://gitlab.example.test/group/two.git", "https://github.com/a/b.git"} {
		addProject(t, ts.m, glabTestRepo(t, remote))
	}
	got := ts.m.checkGitLab(t.Context())
	if len(got) != 1 {
		t.Fatalf("checks = %+v", got)
	}
	if !strings.Contains(got[0].Text, "UAM asked it") {
		t.Fatalf("Health does not say how often GitLab is asked: %q", got[0].Text)
	}
	got[0].is(t, "signed in", healthOK, "Signed in. glab is not installed", "gitlab.example.test, alex")
	for name, tc := range map[string]struct{ token, state, text string }{
		"none":    {"", healthLook, "No sign-in was found."},
		"refused": {"glpat-wrong", healthBroken, "did not accept"},
	} {
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(env string) string {
			return map[string]string{"GITLAB_HOST": "gitlab.example.test", "GITLAB_TOKEN": tc.token}[env]
		}
		api.lookPath = func(string) (string, error) { return "/usr/bin/glab", nil }
		ts.m.useGitLab(t, api)
		ts.m.checkGitLab(t.Context())[0].is(t, name, tc.state, tc.text, "glab is installed", "gitlab")
	}
}

// Health counts the questions to the GitLab that has the Project, also when
// origin names another host for ssh.
func TestHealthCountsTheQuestionsBehindAnSSHHost(t *testing.T) {
	t.Parallel()
	ts, _ := newHealthServer(t)
	c := newGitLabClient()
	c.hosts = func() []store.WebGitLabHost {
		return []store.WebGitLabHost{{Host: "web.example", AuthSource: "pat", Token: "glpat-web"}}
	}
	c.transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
		body := `{"id":7,"username":"alex","web_url":"https://web.example/a/project","ssh_url_to_repo":"git@ssh.example:a/project.git"}`
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	ts.m.useGitLab(t, c)
	addProject(t, ts.m, glabTestRepo(t, "git@ssh.example:a/project.git"))
	got := ts.m.checkGitLab(t.Context())
	if len(got) != 1 || !strings.Contains(got[0].Text, "UAM asked it") || strings.Contains(got[0].Text, "asked it 0 times") {
		t.Fatalf("checks = %+v", got)
	}
}

// The variables are told by name only, and one that a start at boot would
// not get asks for a look.
func TestHealthOfTheProxyVariablesAndTheBootService(t *testing.T) {
	t.Parallel()
	set := []string{"HTTPS_PROXY", "NODE_EXTRA_CA_CERTS"}
	on := BootService{Available: true, Installed: true, Enabled: true, Lingering: true, Env: []string{"HTTPS_PROXY"}}
	lost := checkNetworkEnv(set, on)
	lost.is(t, "lost at boot", healthLook, "Set: HTTPS_PROXY, NODE_EXTRA_CA_CERTS.", "does not get: NODE_EXTRA_CA_CERTS.", "Run uam web stop, then uam web in a shell that has them set.")
	on.Env = append(on.Env, "NODE_EXTRA_CA_CERTS")
	checkNetworkEnv(set, on).is(t, "kept at boot", healthOK, "Set: HTTPS_PROXY, NODE_EXTRA_CA_CERTS.")
	checkNetworkEnv(set, BootService{}).is(t, "no boot service", healthOK, "Set: HTTPS_PROXY")
	checkNetworkEnv(nil, on).is(t, "none", healthOK, "No variable is set.")

	checkBoot(on).is(t, "on", healthOK, "starts at boot")
	for name, tc := range map[string]struct {
		boot  BootService
		state string
		text  string
	}{
		"no systemd": {BootService{}, healthLook, "does not start at boot"},
		"foreign":    {BootService{Available: true, Installed: true, Foreign: true}, healthOK, "not one that UAM wrote"},
		"removed":    {BootService{Available: true, Removed: true}, healthOK, "uam web service remove"},
		"missing":    {BootService{Available: true}, healthLook, "Not installed."},
		"another":    {BootService{Available: true, Installed: true, Other: "/other"}, healthLook, "another settings folder"},
		"disabled":   {BootService{Available: true, Installed: true}, healthLook, "not enabled"},
		"login only": {BootService{Available: true, Installed: true, Enabled: true}, healthLook, "at login"},
	} {
		checkBoot(tc.boot).is(t, name, tc.state, tc.text)
	}
}

func TestHealthOfDisks(t *testing.T) {
	t.Parallel()
	const gb = 1 << 30
	disk := func(free, total uint64) diskState {
		return diskState{dir: "/cfg", space: &DiskInfo{FreeBytes: free, TotalBytes: total, Low: free*10 < total}}
	}
	diskCheck("settings", disk(200*gb, 500*gb)).is(t, "room", healthOK, "200 GB of 500 GB free.", "/cfg")
	diskCheck("settings", disk(3*gb, 500*gb)).is(t, "low", healthLook, "3.0 GB of 500 GB free.", "worktrees")
	diskCheck("settings", disk(40<<20, 500*gb)).is(t, "full", healthBroken, "40 MB of")
	diskCheck("settings", diskState{dir: "/cfg"}).is(t, "unreadable", healthLook, "cannot be read")
	readOnly := disk(200*gb, 500*gb)
	readOnly.readOnly, readOnly.denied = true, true
	diskCheck("settings", readOnly).is(t, "read-only", healthBroken, "The disk is read-only", "mount it for writing", "/cfg")
	if d := readDisk(filepath.Join(t.TempDir(), "not", "there")); d.readOnly || d.denied || d.space == nil {
		t.Errorf("a folder to come under one that can be written = %+v", d)
	}
	ts, _ := newHealthServer(t)
	addProject(t, ts.m, t.TempDir())
	if got := ts.m.checkDisks(); len(got) != 1 || got[0].Name != "Disk (settings and worktrees)" {
		t.Errorf("one disk = %+v", got)
	}
	if dirs := ts.m.worktreeFolders(); len(dirs) != 1 || filepath.Base(dirs[0]) != feature.WorktreesFolder {
		t.Errorf("worktree folders = %q", dirs)
	}
	if sameDisk(t.TempDir(), "/dev/null/none") || !sameDisk(filepath.Join(t.TempDir(), "not", "there"), t.TempDir()) {
		t.Error("sameDisk does not follow the nearest existing folder")
	}
}

func TestHealthOfBackups(t *testing.T) {
	t.Parallel()
	ts, _ := newHealthServer(t)
	ts.m.checkBackups().is(t, "none, feature off", healthLook, "There is no backup.", "features")
	on := true
	_, err := ts.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"backups": on}})
	noErr(t, err)
	ts.m.checkBackups().is(t, "none", healthLook, "There is no backup.", "backups")
	id, err := ts.m.StartBackup(BackupRequest{}, "test")
	noErr(t, err)
	dir := filepath.Join(ts.m.configDir(), backup.DirName)
	waitUntil(t, "the backup", func() bool {
		items, _ := backup.List(dir)
		return len(items) == 1 && items[0].ID == id
	})
	ts.m.checkBackups().is(t, "made", healthOK, "Last backup: "+time.Now().Format("2006-01-02"))
	now := ts.m.now
	ts.m.mu.Lock()
	ts.m.now = func() time.Time { return now().Add(oldBackup + time.Hour) }
	ts.m.mu.Unlock()
	ts.m.checkBackups().is(t, "old", healthLook, "Last backup:", "backups")
}

func TestHealthCountsTheDailyCopyAsABackup(t *testing.T) {
	t.Parallel()
	now := time.Now()
	old, day := now.Add(-oldBackup-time.Hour), now.Add(-20*time.Hour)
	backupCheck(now, old, day, "backups").is(t, "fresh daily copy", healthOK, "Last backup: "+old.Format(healthTime), "Last daily copy: "+day.Format(healthTime))
	backupCheck(now, time.Time{}, old, "backups").is(t, "old daily copy", healthLook, "Last daily copy: ", "backups")
	ts, _ := newHealthServer(t)
	dir := filepath.Join(ts.m.configDir(), backup.DirName, backup.DailyDirName)
	noErr(t, os.RemoveAll(dir))
	ts.m.checkBackups().is(t, "no copy", healthLook, "There is no backup.")
	ts.m.copyStateDaily()
	ts.m.checkBackups().is(t, "copied today", healthOK, "Last daily copy: "+time.Now().Format("2006-01-02"))
}

// A size that stopped early or could not read all says so.
func TestHealthSaysWhenASizeIsNotWhole(t *testing.T) {
	t.Setenv("UAM_CACHE_DIR", t.TempDir())
	ts, _ := newHealthServer(t)
	noErr(t, os.WriteFile(filepath.Join(ts.m.configDir(), "big"), make([]byte, 3<<20), 0o600))
	ts.m.checkSizes(t.Context()).is(t, "whole", healthOK, "Data: 3 MB. Log: 0 MB.")
	stopped, cancel := context.WithCancel(t.Context())
	cancel()
	ts.m.checkSizes(stopped).is(t, "stopped", healthOK, "Data: at least 0 MB.")
	if os.Getuid() == 0 {
		return // root reads everything
	}
	closed := filepath.Join(ts.m.configDir(), "closed")
	noErr(t, os.Mkdir(closed, 0))
	t.Cleanup(func() { _ = os.Chmod(closed, 0o700) })
	ts.m.checkSizes(t.Context()).is(t, "not all readable", healthOK, "Data: at least 3 MB.")
}

func TestHealthOfTheLastError(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	write := func(lines ...string) string {
		file := filepath.Join(t.TempDir(), "uam.log")
		noErr(t, os.WriteFile(file, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
		return file
	}
	rec := func(at time.Time, level, msg string) string {
		b, _ := json.Marshal(map[string]any{"time": at, "level": level, "msg": msg, "error": "at /home/someone"})
		return string(b)
	}
	quiet := write(rec(now, "WARN", "web push failed"), "not json", `{"level":"ERROR"`)
	hourAgo := write(rec(now.Add(-2*time.Hour), "ERROR", "first"), rec(now.Add(-time.Hour), "ERROR", "web request failed"), rec(now, "INFO", "later"))
	lastWeek := write(rec(now.AddDate(0, 0, -7), "ERROR", "web request failed"))
	checkLastError([]string{quiet}, now).is(t, "none", healthOK, "no error")
	checkLastError([]string{quiet, hourAgo}, now).is(t, "recent, rotated", healthLook, now.Add(-time.Hour).Local().Format(healthTime)+": web request failed.", "report")
	c := checkLastError([]string{filepath.Join(t.TempDir(), "gone"), lastWeek, hourAgo}, now)
	c.is(t, "old", healthOK, "web request failed")
	if strings.Contains(c.Text+c.Detail, "someone") {
		t.Fatalf("the error's own words are shown: %+v", c)
	}
	if c := checkLastError([]string{t.TempDir()}, now); c.State != healthLook || !strings.Contains(c.Text, "cannot be read") {
		t.Fatalf("unreadable log = %+v", c)
	}
}

func TestHealthOfTheInstalledUAM(t *testing.T) {
	t.Parallel()
	ts, _ := newHealthServer(t)
	check := func() HealthCheck { return ts.srv.checkUAM(t.Context()) }
	check().is(t, "no binary", healthOK, "v1.2.3 is running.")
	path := filepath.Join(t.TempDir(), "uam")
	noErr(t, os.WriteFile(path, []byte("one"), 0o700))
	ts.m.binary = newBinaryWatch(path, "v1.2.3", nil)
	ts.m.binary.readVersion = func(context.Context, string) (string, error) { return "v1.3.0", nil }
	check().is(t, "same", healthOK, "v1.2.3 is running.")
	noErr(t, os.WriteFile(path, []byte("another"), 0o700))
	ts.m.binary.look(t.Context(), time.Now(), 0)
	check().is(t, "newer", healthLook, "v1.3.0 is installed and waits for a restart.", "uam")
	ts.m.binary.wanted.Store(true)
	check().is(t, "pending", healthLook, "restarts when no thread", "uam")
	noErr(t, os.Remove(path))
	ts.m.binary.look(t.Context(), time.Now(), 0)
	check().is(t, "gone", healthLook, "cannot be read", path)
}

// Probes run at the same time, answer in their order, and one that hangs or
// panics is a line of its own that holds up no other.
func TestHealthProbesAreBounded(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		hang := make(chan struct{})
		defer close(hang)
		line := func(name string) healthProbe {
			return healthProbe{name, func(context.Context) []HealthCheck { return []HealthCheck{{Name: name, State: healthOK}} }}
		}
		started := time.Now()
		got := runProbes(t.Context(), time.Second, []healthProbe{
			line("a"), {"hangs", func(context.Context) []HealthCheck { <-hang; return nil }},
			{"panics", func(context.Context) []HealthCheck { panic("x") }}, line("b"),
		})
		var names []string
		for _, c := range got {
			names = append(names, c.Name+" "+c.State)
		}
		if want := []string{"a ok", "hangs look", "panics look", "b ok"}; !slices.Equal(names, want) || time.Since(started) != time.Second {
			t.Fatalf("checks = %q after %s, want %q after one second", names, time.Since(started), want)
		}
		if !strings.Contains(got[1].Text, "No answer in 1 seconds.") {
			t.Fatalf("hung probe = %+v", got[1])
		}
	})
}

// The page's route runs the checks on each request, signed in only; the
// report shows the last run and runs none of its own.
func TestHealthRoutes(t *testing.T) {
	t.Setenv("UAM_CACHE_DIR", t.TempDir())
	ts, p := newHealthServer(t)
	ts.m.bootService = func(context.Context) BootService { return BootService{} }
	for _, path := range []string{"/api/health", "/api/health/report"} {
		ts.want(t, http.StatusUnauthorized, http.MethodGet, path, "")
	}
	get := func() Health {
		var h Health
		noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/health", "", withCookie(ts)).Body.Bytes(), &h))
		return h
	}
	report := func() string {
		w := ts.want(t, http.StatusOK, http.MethodGet, "/api/health/report", "", withCookie(ts))
		if kind := w.Header().Get("Content-Type"); kind != "text/plain; charset=utf-8" {
			t.Fatalf("report type = %q", kind)
		}
		if name := w.Header().Get("Content-Disposition"); !strings.HasPrefix(name, `attachment; filename="uam-report-2`) {
			t.Fatalf("report file = %q", name)
		}
		return w.Body.String()
	}
	if text := report(); !strings.Contains(text, "[OK] Fake fake sign-in: Signed in.") {
		t.Fatalf("a report before any run has no checks:\n%s", text)
	}
	var names []string
	for _, c := range get().Checks {
		names = append(names, c.Name)
	}
	want := []string{"UAM", "Fake fake CLI", "Fake fake sign-in", "Fake fake runtime", "Git", "GitHub CLI", "Proxy and certificates", "Boot service", "Disk (settings and worktrees)", "Backup", "Data and log", "Last error"}
	if !slices.Equal(names, want) {
		t.Fatalf("checks = %q, want %q", names, want)
	}
	p.set(false)
	if text := report(); !strings.Contains(text, "[OK] Fake fake sign-in: Signed in.") {
		t.Fatalf("the report ran the checks again:\n%s", text)
	}
	if h := get(); h.CheckedAt.IsZero() || h.Checks[2].State != healthBroken {
		t.Fatalf("the page did not run the checks again: %+v", h.Checks[2])
	}
	if text := report(); !strings.Contains(text, "[broken] Fake fake sign-in: Signed out.") {
		t.Fatalf("the report lacks the last run:\n%s", text)
	}
}

// watchedProvider notices everything that can start its runtime, restart it
// or change its sign-in.
type watchedProvider struct {
	*healthProvider
	touched atomic.Int32
}

func (p *watchedProvider) touch() { p.touched.Add(1) }
func (p *watchedProvider) Check(ctx context.Context) error {
	p.touch()
	return p.healthProvider.Check(ctx)
}
func (p *watchedProvider) Account(ctx context.Context) (agentapi.Account, error) {
	p.touch()
	return p.healthProvider.Account(ctx)
}
func (p *watchedProvider) CheckAccount(ctx context.Context) (agentapi.Account, error) {
	p.touch()
	return p.healthProvider.CheckAccount(ctx)
}
func (p *watchedProvider) SignOut(ctx context.Context) (agentapi.Account, error) {
	p.touch()
	return p.healthProvider.SignOut(ctx)
}
func (p *watchedProvider) Models(ctx context.Context) ([]agentapi.Model, error) {
	p.touch()
	return p.healthProvider.Models(ctx)
}

// The time of the checks can end while GitLab is asked. Then the check says so, and uam
// goes on.
func TestHealthOfAGitLabThatIsTooSlow(t *testing.T) {
	t.Parallel()
	ts := healthServer(t, newHealthProvider())
	addProject(t, ts.m, glabTestRepo(t, "git@gitlab.example.test:group/repo.git"))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ts.m.testClient(t).transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
		cancel()
		return nil, r.Context().Err()
	})
	got := ts.m.checkGitLab(ctx)
	if len(got) != 1 {
		t.Fatalf("checks = %+v", got)
	}
	got[0].is(t, "GitLab", healthBroken, "did not answer", "UAM asked it")
}

// A health check changes nothing: it starts no runtime, restarts none, leaves
// the known sign-in and the GitLab backoff as they are, and saves nothing.
func TestHealthChangesNothing(t *testing.T) {
	t.Parallel()
	for name, set := range map[string]func(*healthProvider){
		"running": func(*healthProvider) {}, "signed out": func(p *healthProvider) { p.set(false) },
		"another account": func(p *healthProvider) { p.source, p.login = agentapi.AccountStored, "someone-else" },
		"not running":     func(p *healthProvider) { p.stopped = true },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			p := &watchedProvider{healthProvider: newHealthProvider()}
			ts := healthServer(t, p)
			addProject(t, ts.m, glabTestRepo(t, "git@gitlab.example.test:group/repo.git"))
			ts.m.host.NoteNoSignIn("gitlab.example.test", time.Now())
			set(p.healthProvider)
			known := func() ProviderInfo { ts.m.mu.Lock(); defer ts.m.mu.Unlock(); return ts.m.infos["fake"] }
			before := known()
			saved := stateJSON(t, ts.m.store)
			p.touched.Store(0)
			for range 2 {
				ts.want(t, http.StatusOK, http.MethodGet, "/api/health", "", withCookie(ts))
			}
			if n := p.touched.Load(); n != 0 {
				t.Errorf("two looks at the page touched the runtime %d times", n)
			}
			if after := known(); !reflect.DeepEqual(after, before) {
				t.Errorf("the known sign-in changed from %+v to %+v", before, after)
			}
			if !ts.m.host.LacksSignIn("gitlab.example.test") {
				t.Error("the GitLab backoff was lifted")
			}
			if after := stateJSON(t, ts.m.store); !bytes.Equal(after, saved) {
				t.Error("the saved state changed")
			}
		})
	}
}

// A folder uam cannot write to is broken, however much space its disk has,
// also when it is on the disk of the settings.
func TestHealthOfAFolderThatCannotBeWritten(t *testing.T) {
	t.Parallel()
	if os.Getuid() == 0 {
		t.Skip("root writes everywhere")
	}
	ts, _ := newHealthServer(t)
	dir := t.TempDir()
	addProject(t, ts.m, dir)
	lock := func(dir string) {
		t.Helper()
		noErr(t, os.Chmod(dir, 0o500))
		t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	}
	lock(dir)
	got := ts.m.checkDisks()
	if len(got) != 2 || got[0].Name != "Disk (settings)" || got[1].Name != "Disk (worktrees)" {
		t.Fatalf("checks = %+v", got)
	}
	got[0].is(t, "settings", healthOK, "free.")
	got[1].is(t, "worktrees", healthBroken, "cannot write", dir, "writable")
	lock(ts.m.configDir())
	ts.m.checkDisks()[0].is(t, "settings", healthBroken, "cannot write", "writable")
}

// These routes do work on a GET, so another site's page cannot ask for them.
func TestHealthRefusesAnotherOrigin(t *testing.T) {
	t.Parallel()
	ts, _ := newHealthServer(t)
	for _, path := range []string{"/api/health", "/api/health/report"} {
		for site, code := range map[string]int{"cross-site": http.StatusForbidden, "same-site": http.StatusForbidden, "same-origin": http.StatusOK} {
			ts.want(t, code, http.MethodGet, path, "", withCookie(ts), withHeader("Sec-Fetch-Site", site))
		}
	}
}
