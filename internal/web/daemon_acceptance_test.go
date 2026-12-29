package web

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
)

func TestAcceptanceSpawnReadinessProtocol(t *testing.T) {
	for _, tc := range []struct {
		name, script, want string
		cancel             bool
	}{
		{"ready", "printf 'ok\\n' >&3", "", false},
		{"refused", "printf 'error: address in use\\n' >&3", "address in use", false},
		{"early exit", "exit 0", "exited before it was ready", false},
		{"invalid reply", "printf 'almost ready\\n' >&3", "unexpected response", false},
		{"cancelled", "exec sleep 30", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			exe := filepath.Join(t.TempDir(), "ready-helper")
			writeProgram(t, exe, "#!/bin/sh\n"+tc.script+"\n")
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if tc.cancel {
				cancel()
			}
			err := Spawn(ctx, exe, nil, io.Discard)
			switch {
			case tc.cancel:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled startup = %v", err)
				}
			case tc.want == "":
				noErr(t, err)
			case err == nil || !strings.Contains(err.Error(), tc.want):
				t.Fatalf("startup = %v, want %q", err, tc.want)
			}
		})
	}
	if err := Spawn(context.Background(), filepath.Join(t.TempDir(), "missing"), nil, io.Discard); err == nil {
		t.Fatal("missing executable reported readiness")
	}
}

// An import of old files can take longer than the time a start has. The launcher
// ends only one that does nothing, and says one time why a long one takes long.
func TestSpawnWaitsWhileTheServiceWorks(t *testing.T) {
	timeout, notice := readyTimeout, importNotice
	readyTimeout, importNotice = 2*time.Second, 700*time.Millisecond
	t.Cleanup(func() { readyTimeout, importNotice = timeout, notice })
	start := func(script string) (string, error) {
		exe := filepath.Join(t.TempDir(), "ready-helper")
		writeProgram(t, exe, "#!/bin/sh\n"+script+"\n")
		var out strings.Builder
		err := Spawn(t.Context(), exe, nil, &out)
		return out.String(), err
	}
	out, err := start("for i in 1 2 3 4 5; do echo working >&3; sleep 0.5; done; echo ok >&3")
	noErr(t, err)
	if !strings.HasPrefix(out, "UAM imports the saved data") || strings.Count(out, "\n") != 1 {
		t.Errorf("a long import says %q", out)
	}
	if out, err = start("echo working >&3; echo ok >&3"); out != "" || err != nil {
		t.Errorf("a short import says %q, %v", out, err)
	}
	_, err = start("echo working >&3; exec sleep 30")
	if err == nil || !strings.Contains(err.Error(), "did nothing for 2s") {
		t.Fatalf("a start that hangs = %v", err)
	}
}

func TestAcceptanceSpawnLeavesTheLauncherServiceUnderTheUserManager(t *testing.T) {
	if userScope() == "" {
		t.Skip("not running under a systemd user manager")
	}
	dir := t.TempDir()
	out, exe := filepath.Join(dir, "cgroup"), filepath.Join(dir, "ready-helper")
	writeProgram(t, exe, "#!/bin/sh\ncat /proc/self/cgroup > '"+out+"'\nprintf 'ok\\n' >&3\n")
	for _, tc := range []struct {
		name    string
		runtime func(t *testing.T) string // XDG_RUNTIME_DIR, unless nil
		scope   bool
	}{
		{"own scope", nil, true},
		// A launcher that cleared its environment still finds the manager.
		{"cleared environment", func(*testing.T) string { return "" }, true},
		// Without a reachable user manager it starts in place, as before.
		{"no user bus", func(t *testing.T) string { return t.TempDir() }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.runtime != nil {
				t.Setenv("XDG_RUNTIME_DIR", tc.runtime(t))
				t.Setenv("DBUS_SESSION_BUS_ADDRESS", "")
			}
			_ = os.Remove(out)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			noErr(t, Spawn(ctx, exe, nil, io.Discard))
			cgroup, err := os.ReadFile(out)
			noErr(t, err)
			if strings.Contains(string(cgroup), "/uam-web-") != tc.scope {
				t.Fatalf("service cgroup = %q, want own scope %v", cgroup, tc.scope)
			}
		})
	}
}

func TestAcceptanceDaemonStartupFailureLeavesNoRunningState(t *testing.T) {
	for _, failure := range []string{"listen syntax", "public origin", "token", "token read", "token creation", "store", "occupied port", "state publication"} {
		t.Run(failure, func(t *testing.T) {
			runtimeDir, configDir := t.TempDir(), t.TempDir()
			t.Setenv("UAM_SESSION_DIR", runtimeDir)
			t.Setenv("UAM_CONFIG_DIR", configDir)
			t.Setenv(readyEnv, "")
			prov := agenttest.NewProvider("fake", allCaps)
			cfg := DaemonConfig{Listen: "127.0.0.1:0", Providers: []agentapi.Provider{prov}}
			want := ""
			switch failure {
			case "listen syntax":
				cfg.Listen = "not-an-address"
				want = "invalid --listen"
			case "public origin":
				cfg.PublicOrigins = []string{"ftp://example.com"}
				want = "invalid public origin"
			case "token":
				want = "malformed"
				noErr(t, os.WriteFile(filepath.Join(configDir, tokenFileName), []byte("bad token"), 0o600))
			case "token read":
				want = "not a regular file"
				noErr(t, os.Mkdir(filepath.Join(configDir, tokenFileName), 0o700))
			case "token creation":
				want = "create the settings folder"
				blocked := filepath.Join(configDir, "not-a-directory")
				noErr(t, os.WriteFile(blocked, []byte("x"), 0o600))
				t.Setenv("UAM_CONFIG_DIR", blocked)
			case "store":
				want = "is missing"
				noErr(t, os.Mkdir(filepath.Join(configDir, "sessions.json"), 0o700))
			case "occupied port":
				want = "listen on"
				ln, err := net.Listen("tcp", "127.0.0.1:0")
				noErr(t, err)
				defer func() { _ = ln.Close() }()
				cfg.Listen = ln.Addr().String()
			case "state publication":
				want = "write web.json"
				noErr(t, os.Mkdir(statePath(runtimeDir), 0o700))
			}
			if err := RunDaemon(cfg); err == nil || !strings.Contains(err.Error(), want) {
				t.Fatalf("startup failure = %v, want %q", err, want)
			}
			if _, running := ReadRunning(runtimeDir); running {
				t.Fatal("failed startup published a running service")
			}
			if !lockFree(runtimeDir) {
				t.Fatal("failed startup retained the daemon lock")
			}
			if failure == "occupied port" && prov.ShutdownCalls() != 0 {
				t.Fatal("a start on a taken port used the providers")
			}
			if failure == "state publication" && prov.ShutdownCalls() != 1 {
				t.Fatalf("provider cleanup calls = %d", prov.ShutdownCalls())
			}
		})
	}
}

func TestAcceptanceStaleDaemonIdentityDoesNotStopAnotherProcess(t *testing.T) {
	t.Parallel()
	child := exec.Command("sleep", "30")
	noErr(t, child.Start())
	t.Cleanup(func() { _ = child.Process.Kill(); _ = child.Wait() })
	start := daemonruntime.ProcStartTime(child.Process.Pid)
	if start == 0 {
		t.Skip("process start identity is unavailable")
	}
	dir := t.TempDir()
	noErr(t, writeStateFile(dir, DaemonState{PID: child.Process.Pid, StartTime: start + 1, Listen: "127.0.0.1:8260"}))
	if _, running := ReadRunning(dir); running {
		t.Fatal("stale start identity was trusted")
	}
	if running, err := Stop(context.Background(), dir); running || err != nil {
		t.Fatalf("stale service stop = %v, %v", running, err)
	}
	if !daemonruntime.ProcAlive(child.Process.Pid) {
		t.Fatal("stale service state stopped an unrelated process")
	}
	if _, err := os.Stat(statePath(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale state was not removed: %v", err)
	}
}

// --listen takes any IP literal, binds exactly its family, and this host's
// clients reach a wildcard bind over loopback on the same port.
func TestListenAddressesAndLocalURL(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, listen, network, url string }{
		{"127.0.0.1:8260", "127.0.0.1:8260", "tcp4", "http://127.0.0.1:8260/"},
		{"localhost:8260", "127.0.0.1:8260", "tcp4", "http://127.0.0.1:8260/"},
		{"[::1]:8260", "[::1]:8260", "tcp6", "http://[::1]:8260/"},
		{"0.0.0.0:8275", "0.0.0.0:8275", "tcp4", "http://127.0.0.1:8275/"},
		{"[::]:8275", "[::]:8275", "tcp6", "http://[::1]:8275/"},
		{"192.0.2.10:8275", "192.0.2.10:8275", "tcp4", "http://192.0.2.10:8275/"},
		{"[2001:db8::1]:8275", "[2001:db8::1]:8275", "tcp6", "http://[2001:db8::1]:8275/"},
	} {
		got, err := ValidateListen(tc.in)
		if err != nil || got != tc.listen {
			t.Fatalf("ValidateListen(%q) = %q, %v; want %q", tc.in, got, err, tc.listen)
		}
		if n := listenNetwork(got); n != tc.network {
			t.Fatalf("listenNetwork(%q) = %q, want %q", got, n, tc.network)
		}
		if u := (DaemonState{Listen: got}).URL(); u != tc.url {
			t.Fatalf("URL for %q = %q, want %q", got, u, tc.url)
		}
		if loopback := strings.HasPrefix(tc.in, "127.") || strings.HasPrefix(tc.in, "localhost") || strings.HasPrefix(tc.in, "[::1]"); BeyondLoopback(got) == loopback {
			t.Fatalf("BeyondLoopback(%q) = %v", got, !loopback)
		}
	}
	st := DaemonState{Listen: "0.0.0.0:8275"}
	if u := st.ThreadURL("t1"); u != "http://127.0.0.1:8275/#task=t1" {
		t.Fatalf("Thread address = %q", u)
	}
	st.PublicOrigins = []string{"https://uam.example.com", "https://other.example.com"}
	if u := st.ThreadURL("t1"); u != "https://uam.example.com/#task=t1" {
		t.Fatalf("Thread address with a public origin = %q", u)
	}
	for _, in := range []string{"example.com:8260", "uam.local:8260", ":8260", "127.0.0.1", "0.0.0.0:99999", "[fe80::1%eth0]:8260"} {
		if got, err := ValidateListen(in); err == nil {
			t.Fatalf("ValidateListen(%q) = %q, want an error", in, got)
		}
	}
	if _, err := ValidateListen("example.com:8260"); err == nil || !strings.Contains(err.Error(), "not an IP address") {
		t.Fatalf("host name error = %v", err)
	}
}

// uam web token set: an owner-chosen token replaces the file atomically, is
// what the service loads, and signs out every browser once the service runs
// with it (cookies are derived from the token, not held server-side).
func TestSetTokenValidatesAndReplacesTheFile(t *testing.T) {
	t.Parallel()
	for _, bad := range []string{"", strings.Repeat("a", 23), strings.Repeat("a", 257), strings.Repeat("a", 12) + " " + strings.Repeat("a", 12),
		strings.Repeat("a", 24) + "\t", strings.Repeat("a", 24) + "\x01", strings.Repeat("a", 24) + "\x7f", strings.Repeat("a", 24) + "é"} {
		if err := ValidateToken(bad); err == nil {
			t.Fatalf("ValidateToken(%q) accepted", bad)
		} else if len(bad) >= 12 && strings.Contains(err.Error(), bad) {
			t.Fatalf("the error must not repeat the token: %v", err)
		}
	}
	for _, good := range []string{strings.Repeat("a", 24), strings.Repeat("~", 256), "Correct-Horse_Battery!Staple#42", testToken} {
		if err := ValidateToken(good); err != nil {
			t.Fatalf("ValidateToken(%q) = %v", good, err)
		}
	}
	dir := filepath.Join(t.TempDir(), "config")
	path := filepath.Join(dir, tokenFileName)
	old, err := LoadOrCreateToken(path)
	noErr(t, err)
	noErr(t, os.Chmod(path, 0o644))
	if err := SetToken(path, "too-short"); err == nil {
		t.Fatal("a short token was set")
	}
	if got, err := LoadOrCreateToken(path); err != nil || got != old {
		t.Fatalf("a refused token changed the file: %q, %v", got, err)
	}
	const chosen = "Correct-Horse_Battery!Staple#42"
	noErr(t, SetToken(path, chosen))
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0o600 {
		t.Fatalf("token file = %v, %v; want a regular 0600 file", info, err)
	}
	if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("token directory = %v, %v; want 0700", info, err)
	}
	if got, err := LoadOrCreateToken(path); err != nil || got != chosen {
		t.Fatalf("LoadOrCreateToken after set = %q, %v", got, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("temp files left behind: %v", entries)
	}

	m, _, _ := newTestManager(t)
	before, err := NewServer(ServerConfig{Manager: m, Token: old, Assets: fstest.MapFS{"index.html": {Data: []byte("x")}}})
	noErr(t, err)
	t.Cleanup(before.Close)
	after, err := NewServer(ServerConfig{Manager: m, Token: chosen, Assets: fstest.MapFS{"index.html": {Data: []byte("x")}}})
	noErr(t, err)
	t.Cleanup(after.Close)
	cookie := &http.Cookie{Name: cookieName, Value: sessionCookie(before.signKey, "127.0.0.1:8260", time.Now().Add(time.Hour).Unix())}
	for _, tc := range []struct {
		srv  *Server
		want int
	}{{before, http.StatusOK}, {after, http.StatusUnauthorized}} {
		r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8260/api/sessions", nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		tc.srv.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("old browser login = %d, want %d", w.Code, tc.want)
		}
	}
}

func TestAcceptanceTokenFileRefusesReplacementAndRepairsPermissions(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, data string }{{"short", "bad"}, {"inner whitespace", strings.Repeat("z", 32) + " " + strings.Repeat("z", 32)}, {"control character", strings.Repeat("z", 32) + "\x01"}} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), tokenFileName)
			noErr(t, os.WriteFile(path, []byte(tc.data), 0o600))
			if _, err := LoadOrCreateToken(path); err == nil {
				t.Fatal("malformed token accepted")
			}
			data, err := os.ReadFile(path)
			if err != nil || string(data) != tc.data {
				t.Fatalf("malformed token silently replaced: %q, %v", data, err)
			}
		})
	}
	dir := t.TempDir()
	path := filepath.Join(dir, tokenFileName)
	noErr(t, os.WriteFile(path, []byte(testToken+"\n"), 0o600))
	noErr(t, os.Chmod(path, 0o644))
	if got, err := LoadOrCreateToken(path); err != nil || got != testToken {
		t.Fatalf("existing token = %q, %v", got, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("token permissions = %v, %v", info, err)
	}
	link := filepath.Join(dir, "token-link")
	noErr(t, os.Symlink(path, link))
	if _, err := LoadOrCreateToken(link); err == nil {
		t.Fatal("token symlink accepted")
	}
	if _, err := LoadOrCreateToken(filepath.Join(path, "token")); err == nil {
		t.Fatal("token with a non-directory parent accepted")
	}
}
