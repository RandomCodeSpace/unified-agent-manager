package cli

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/adapter/copilot"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

// fakeSystemd puts fake systemctl, loginctl and busctl in place for one test,
// with a temporary home and config directory and no network variables of the
// host. systemctl answers
// is-system-running with state; every call is appended to the returned log.
func fakeSystemd(t *testing.T, state string) (calls func() string, home string) {
	t.Helper()
	bin := t.TempDir()
	logPath := filepath.Join(t.TempDir(), "calls")
	script := `#!/bin/sh
echo "$(basename "$0") $*" >> "` + logPath + `"
[ -n "$FAKE_HANG" ] && sleep "$FAKE_HANG"
case "$*" in
  "--user is-system-running") echo "` + state + `" ;;
  "--user is-enabled uam-web.service") echo "${FAKE_ENABLED:-enabled}" ;;
  show-user*) echo "${FAKE_LINGER:-no}" ;;
  "--no-ask-password enable-linger") exit "${FAKE_LINGER_REFUSED:-0}" ;;
  get-property*) echo "b true" ;;
  "--user show-environment") printf '%s\n' "$FAKE_MANAGER_ENV" ;;
  "--user cat uam-web.service") printf '%s\n' "$FAKE_UNIT_TEXT" ;;
esac
`
	for _, name := range []string{"systemctl", "loginctl", "busctl"} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	prevTool, prevCgroup := bootTool, selfCgroup
	t.Cleanup(func() { bootTool, selfCgroup = prevTool, prevCgroup })
	bootTool = func(name string) (string, error) { return execpath.ResolveInDirs(name, []string{bin}) }
	selfCgroup = filepath.Join(t.TempDir(), "cgroup")
	if err := os.WriteFile(selfCgroup, []byte("0::/user.slice/user-1000.slice/session-1.scope\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	home = t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("UAM_CONFIG_DIR", t.TempDir())
	t.Setenv("PATH", "/usr/bin:/bin")
	for _, name := range daemonruntime.NetworkEnv {
		t.Setenv(name, "")
	}
	return func() string {
		data, _ := os.ReadFile(logPath)
		return string(data)
	}, home
}

func readUnit(t *testing.T, home string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(home, ".config", "systemd", "user", bootUnitName))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// uam web writes a unit that runs this binary with the same flags in a clean
// environment, enables it and asks for lingering; a second start with the
// same settings leaves the file and the manager alone.
func TestBootServiceInstallsAndRefreshes(t *testing.T) {
	calls, home := fakeSystemd(t, "degraded")
	token, err := web.LoadOrCreateToken(web.TokenPath())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("UAM_BYOM_SECRET", "not-for-the-unit")
	opts := webOptions{listen: "127.0.0.1:8261", origins: []string{"https://uam.example.com"}, logHeaders: true}
	captureCLIStdout(t, func() { installBootService("/opt/uam dir/uam", opts) })

	unit := readUnit(t, home)
	for _, want := range []string{
		bootUnitMarker,
		"Restart=on-failure\nRestartSec=10\n",
		"StartLimitBurst=5\n",
		`Environment="HOME=` + home + `"`,
		`Environment="PATH=/usr/bin:/bin"`,
		`ExecStart="/opt/uam dir/uam" "__web" "--listen" "127.0.0.1:8261" "--public-origin" "https://uam.example.com" "--log-headers"`,
		"WantedBy=default.target",
	} {
		if !strings.Contains(unit, want) {
			t.Fatalf("unit lacks %q:\n%s", want, unit)
		}
	}
	if strings.Contains(unit, token) || strings.Contains(unit, "not-for-the-unit") {
		t.Fatalf("unit carries a secret:\n%s", unit)
	}
	first := calls()
	for _, want := range []string{"systemctl --user daemon-reload", "systemctl --user enable uam-web.service", "loginctl --no-ask-password enable-linger"} {
		if !strings.Contains(first, want) {
			t.Fatalf("calls lack %q:\n%s", want, first)
		}
	}
	if strings.Contains(first, " start") {
		t.Fatalf("installing must not start a second service:\n%s", first)
	}

	out := captureCLIStdout(t, func() { installBootService("/opt/uam dir/uam", opts) })
	if readUnit(t, home) != unit || out != "" || strings.Count(calls(), "daemon-reload") != 1 {
		t.Fatalf("an unchanged start rewrote the unit (out %q):\n%s", out, calls())
	}
	opts.logHeaders = false
	captureCLIStdout(t, func() { installBootService("/opt/uam dir/uam", opts) })
	if strings.Contains(readUnit(t, home), "--log-headers") || strings.Count(calls(), "daemon-reload") != 2 {
		t.Fatalf("changed flags did not refresh the unit:\n%s", calls())
	}

	lines := strings.Join(bootServiceStatus(nil), "\n")
	if !strings.Contains(lines, "enabled; starts at login") || !strings.Contains(lines, "KillUserProcesses=yes") || strings.Contains(lines, "UAM_BYOM_") {
		t.Fatalf("status = %q", lines)
	}
}

// uam web says when the boot service starts. Where the system refuses
// lingering, that is at login, and an administrator has the command for boot.
func TestBootServiceSaysWhenItStarts(t *testing.T) {
	admin := "an administrator runs: sudo loginctl enable-linger " + strconv.Itoa(os.Getuid())
	for _, tc := range []struct{ name, refused, want string }{
		{"lingering", "0", "starts uam web at boot; "},
		{"refused", "1", "starts uam web at your next login, not at boot; "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fakeSystemd(t, "running")
			t.Setenv("FAKE_LINGER_REFUSED", tc.refused)
			out := captureCLIStdout(t, func() { installBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}) })
			if !strings.Contains(out, tc.want) || strings.Contains(out, admin) != (tc.refused == "1") {
				t.Fatalf("start output = %q", out)
			}
			if status := strings.Join(bootServiceStatus(nil), "\n"); !strings.Contains(status, admin) {
				t.Fatalf("status without lingering = %q", status)
			}
		})
	}
}

// The kernel killing one child for memory does not end the service, and a unit
// an earlier uam wrote gets that at the next start. A drop-in of the owner
// stays as it is.
func TestBootUnitKeepsRunningWhenAChildRunsOutOfMemory(t *testing.T) {
	calls, home := fakeSystemd(t, "running")
	opts := webOptions{listen: "127.0.0.1:8260"}
	install := func() { captureCLIStdout(t, func() { installBootService("/usr/bin/uam", opts) }) }
	install()
	unit := readUnit(t, home)
	_, service, _ := strings.Cut(unit, "[Service]\n")
	service, _, _ = strings.Cut(service, "\n[")
	if !strings.Contains(service, "OOMPolicy=continue\n") {
		t.Fatalf("the service section has no OOMPolicy=continue:\n%s", unit)
	}

	path := filepath.Join(home, ".config", "systemd", "user", bootUnitName)
	must(t, os.WriteFile(path, []byte(strings.Replace(unit, "OOMPolicy=continue\n", "", 1)), 0o644))
	dropIn := filepath.Join(path+".d", "own.conf")
	must(t, os.MkdirAll(filepath.Dir(dropIn), 0o755))
	must(t, os.WriteFile(dropIn, []byte("[Service]\nOOMPolicy=stop\n"), 0o644))
	install()
	if readUnit(t, home) != unit || strings.Count(calls(), "daemon-reload") != 2 {
		t.Fatalf("an earlier unit was not brought up to date:\n%s\n%s", readUnit(t, home), calls())
	}
	if data, err := os.ReadFile(dropIn); err != nil || string(data) != "[Service]\nOOMPolicy=stop\n" {
		t.Fatalf("the owner's drop-in changed: %q, %v", data, err)
	}
}

func TestBootUnitMissingWorkingDirectory(t *testing.T) {
	// Without a home, the config path falls back to a relative .uam directory.
	for _, name := range []string{"HOME", "UAM_CONFIG_DIR", "XDG_CONFIG_HOME", "UAM_SESSION_DIR", "UAM_CACHE_DIR", "XDG_CACHE_HOME"} {
		t.Setenv(name, "")
	}
	dir := t.TempDir()
	t.Chdir(dir)
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Getwd(); err == nil {
		t.Skip("this kernel still names a removed working folder, as macOS does")
	}
	if unit, err := bootUnit("/usr/bin/uam", webOptions{}); err == nil || !strings.Contains(err.Error(), "resolve boot environment file") || unit != "" {
		t.Fatalf("unresolved relative environment file, got unit length %d, err %v", len(unit), err)
	}
}

func TestBootUnitRelativeConfig(t *testing.T) {
	t.Chdir(t.TempDir())
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_CONFIG_HOME", "xdg")
	for _, tc := range []struct{ config, want string }{
		{"config", "config"},
		{"", "xdg/uam"},
	} {
		t.Setenv("UAM_CONFIG_DIR", tc.config)
		unit, err := bootUnit("/usr/bin/uam", webOptions{})
		if err != nil {
			t.Fatal(err)
		}
		want := "EnvironmentFile=-" + filepath.Join(dir, tc.want, bootEnvName) + "\n"
		if !strings.Contains(unit, want) {
			t.Errorf("missing %q in unit", want)
		}
	}
}

// The boot service gets the keys custom models read from the environment
// through an owner-only file holding exactly those variables, never through
// the unit; status names (never shows) a key that was unset.
func TestBootServiceKeyFile(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	t.Setenv("UAM_BYOM_LAB", "lab-key-value")
	t.Setenv("UAM_BYOM_GONE", "")
	t.Setenv("UAM_UNRELATED", "unrelated-value")
	cfg := `{"web_settings":{"custom_models":[` +
		`{"name":"lab","base_url":"https://lab.example","model_id":"m","api_key_env":"UAM_BYOM_LAB"},` +
		`{"name":"gone","base_url":"https://gone.example","model_id":"m","api_key_env":"UAM_BYOM_GONE"},` +
		`{"name":"saved","base_url":"https://saved.example","model_id":"m","api_key_env":"","api_key":"sealed"}]}}`
	if err := os.WriteFile(filepath.Join(filepath.Dir(store.DefaultPath()), store.LegacyName), []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}
	opts := webOptions{listen: "127.0.0.1:8260"}
	captureCLIStdout(t, func() { installBootService("/usr/bin/uam", opts) })

	info, err := os.Stat(bootEnvPath())
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file %v, mode %v; want 0600", err, info)
	}
	data, _ := os.ReadFile(bootEnvPath())
	if string(data) != "UAM_BYOM_LAB='lab-key-value'\n" {
		t.Fatalf("key file = %q", data)
	}
	unit := readUnit(t, home)
	if !strings.Contains(unit, "EnvironmentFile=-"+bootEnvPath()+"\n") || strings.Contains(unit, "lab-key-value") || strings.Contains(unit, "UAM_BYOM_") {
		t.Fatalf("unit:\n%s", unit)
	}
	lines := strings.Join(bootServiceStatus(nil), "\n")
	if !strings.Contains(lines, "has no UAM_BYOM_GONE:") || strings.Contains(lines, "UAM_BYOM_LAB") || strings.Contains(lines, "lab-key-value") || strings.Contains(lines, "sealed") {
		t.Fatalf("status = %q", lines)
	}

	// Started inside the unit, with fewer variables, the file stays as it is.
	if err := os.WriteFile(selfCgroup, []byte("0::/user.slice/user-1000.slice/user@1000.service/app.slice/uam-web.service\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("UAM_BYOM_LAB", "")
	installBootService("/usr/bin/uam", opts)
	if after, _ := os.ReadFile(bootEnvPath()); string(after) != string(data) {
		t.Fatalf("key file rewritten inside the unit: %q", after)
	}

	// Settings that cannot be read say nothing about the keys: the file stays.
	if err := os.WriteFile(selfCgroup, []byte("0::/user.slice/user-1000.slice/session-1.scope\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(store.DefaultPath(), []byte("not a database, and long enough to be read as one"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeBootEnv(); err == nil {
		t.Fatal("a damaged database gave settings")
	}
	if after, _ := os.ReadFile(bootEnvPath()); string(after) != string(data) {
		t.Fatalf("key file rewritten without the settings: %q", after)
	}
	if err := os.Remove(store.DefaultPath()); err != nil {
		t.Fatal(err)
	}

	// No model reads a key from the environment: the file goes.
	if err := os.WriteFile(filepath.Join(filepath.Dir(store.DefaultPath()), store.LegacyName), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	installBootService("/usr/bin/uam", opts)
	if _, err := os.Stat(bootEnvPath()); !os.IsNotExist(err) {
		t.Fatalf("unused key file kept: %v", err)
	}
}

// The boot service keeps the proxy and certificate variables uam web started
// with, in the same owner-only file. A proxy address can hold a password, so
// neither the unit nor status shows a value.
func TestBootServiceKeepsNetworkSettings(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	t.Setenv("HTTPS_PROXY", "http://user:p%40ss@proxy.example:3128")
	t.Setenv("https_proxy", `http://user:it's"$HOME`+"`\\"+`@proxy.example:3128`)
	t.Setenv("no_proxy", "localhost,.example")
	t.Setenv("NODE_EXTRA_CA_CERTS", "/etc/ssl/corp ca.pem")
	t.Setenv("SSL_CERT_DIR", "/etc/ssl/certs\n/other")
	t.Setenv("SSL_CERT_FILE", "/etc/ssl/\xff.pem")
	var logged bytes.Buffer
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	out := captureCLIStdout(t, func() { installBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}) })
	if strings.Contains(logged.String()+out, "proxy.example") {
		t.Fatalf("a start shows the proxy: %q %q", logged.String(), out)
	}
	info, err := os.Stat(bootEnvPath())
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("environment file %v, mode %v; want 0600", err, info)
	}
	data, err := os.ReadFile(bootEnvPath())
	must(t, err)
	want := `HTTPS_PROXY='http://user:p%40ss@proxy.example:3128'
https_proxy="http://user:it's\"\$HOME` + "\\`" + `\\@proxy.example:3128"
no_proxy='localhost,.example'
NODE_EXTRA_CA_CERTS='/etc/ssl/corp ca.pem'
`
	if string(data) != want {
		t.Fatalf("environment file:\n%s\nwant:\n%s", data, want)
	}
	unit := readUnit(t, home)
	for _, secret := range []string{"proxy.example", "PROXY", "_proxy", "NODE_EXTRA"} {
		if strings.Contains(unit, secret) {
			t.Fatalf("the unit carries %q:\n%s", secret, unit)
		}
	}

	// The running service has two the file lacks: status names them only.
	status := strings.Join(bootServiceStatus([]string{"HTTPS_PROXY", "ALL_PROXY", "SSL_CERT_DIR"}), "\n")
	if !strings.Contains(status, "no ALL_PROXY, SSL_CERT_DIR, which the running service has") || strings.Contains(status, "HTTPS_PROXY") || strings.Contains(status, "example") {
		t.Fatalf("status = %q", status)
	}
	if status := strings.Join(bootServiceStatus([]string{"HTTPS_PROXY", "no_proxy"}), "\n"); strings.Contains(status, "running service has") {
		t.Fatalf("status with nothing missing = %q", status)
	}
}

// The service records the names, never the values, of the network variables
// it runs with, and uam web status compares them with the boot service's file.
func TestWebStatusNamesNetworkSettingsBootLacks(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	sessionDir := secureSessionDir(t)
	t.Setenv("UAM_SESSION_DIR", sessionDir)
	t.Setenv("UAM_TEST_WEB_SERVICE", "")
	t.Cleanup(func() { killWebService(sessionDir) })
	t.Setenv("ALL_PROXY", "http://user:secret@proxy.example:3128")
	ctx := context.Background()
	captureCLIStdout(t, func() { must(t, Run(ctx, []string{"web", "--listen", "127.0.0.1:0"})) })
	readUnit(t, home)
	status := func(args ...string) string {
		return captureCLIStdout(t, func() { must(t, Run(ctx, append([]string{"web", "status"}, args...))) })
	}
	if got := status(); strings.Contains(got, "ALL_PROXY") {
		t.Fatalf("status right after the start = %q", got)
	}
	// As a unit written before uam kept these variables.
	must(t, os.Remove(bootEnvPath()))
	state, err := os.ReadFile(filepath.Join(sessionDir, "web.json"))
	must(t, err)
	got := status()
	if !strings.Contains(got, "no ALL_PROXY, which the running service has") {
		t.Fatalf("status = %q", got)
	}
	if all := got + status("--json") + string(state); strings.Contains(all, "secret") || strings.Contains(all, "proxy.example") {
		t.Fatal("status or web.json shows a value")
	}
	captureCLIStdout(t, func() { must(t, Run(ctx, []string{"web", "stop"})) })
	if got := status(); strings.Contains(got, "ALL_PROXY") {
		t.Fatalf("status of a stopped service = %q", got)
	}
}

// An agent's shell has none of the keys. When it starts the service, the
// service and the key file get them from the key file; a start by hand goes
// by its own environment.
func TestAgentShellStartKeepsBootKeys(t *testing.T) {
	fakeSystemd(t, "running")
	cfg := `{"web_settings":{"custom_models":[` +
		`{"name":"lab","base_url":"https://lab.example","model_id":"m","api_key_env":"UAM_BYOM_LAB"},` +
		`{"name":"new","base_url":"https://new.example","model_id":"m","api_key_env":"UAM_BYOM_NEW"}]}}`
	if err := os.WriteFile(filepath.Join(filepath.Dir(store.DefaultPath()), store.LegacyName), []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}
	unset := func(names ...string) {
		for _, name := range names {
			t.Setenv(name, "") // restores it after the test
			_ = os.Unsetenv(name)
		}
	}
	const lab = `UAM_BYOM_LAB="it's = \$kept"` + "\n"
	for _, tc := range []struct{ name, owner, lab, newKey, file string }{
		{"agent", "1:2", "it's = $kept", "from-shell", lab + "UAM_BYOM_NEW='from-shell'\n"},
		{"by hand", "", "", "from-shell", "UAM_BYOM_NEW='from-shell'\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			unset("UAM_BYOM_LAB")
			t.Setenv(copilot.CLIOwnerEnv, tc.owner)
			t.Setenv("UAM_BYOM_NEW", "from-shell")
			if err := os.WriteFile(bootEnvPath(), []byte(lab+"UAM_BYOM_NEW='old'\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			restoreBootKeys()
			if lab, now := os.Getenv("UAM_BYOM_LAB"), os.Getenv("UAM_BYOM_NEW"); lab != tc.lab || now != tc.newKey {
				t.Fatalf("keys = %q, %q; want %q, %q", lab, now, tc.lab, tc.newKey)
			}
			must(t, writeBootEnv())
			if data, _ := os.ReadFile(bootEnvPath()); string(data) != tc.file {
				t.Fatalf("key file = %q, want %q", data, tc.file)
			}
		})
	}
}

// The key file can hold other variables, and a value with a single quote in
// double quotes, where systemd reads \\, \", \$ and \` as the character alone.
// Only keys are restored, each as it was.
func TestAgentShellStartReadsQuotedBootKeys(t *testing.T) {
	fakeSystemd(t, "running")
	want := map[string]string{
		"UAM_BYOM_PLAIN":  `a "b" \$c \\ d`,
		"UAM_BYOM_QUOTED": `it's $5 \$ "x" \` + "`y`'",
		"HTTPS_PROXY":     "",
	}
	for name := range want {
		t.Setenv(name, "") // restores it after the test
		must(t, os.Unsetenv(name))
	}
	file := "UAM_BYOM_PLAIN='" + want["UAM_BYOM_PLAIN"] + "'\n" +
		`UAM_BYOM_QUOTED="it's \$5 \\\$ \"x\" \\\` + "`y\\`'\"\n" +
		"HTTPS_PROXY='http://proxy.example:3128'\n"
	must(t, os.WriteFile(bootEnvPath(), []byte(file), 0o600))
	t.Setenv(copilot.CLIOwnerEnv, "1:2")
	restoreBootKeys()
	for name, v := range want {
		if got := os.Getenv(name); got != v {
			t.Errorf("%s = %q, want %q", name, got, v)
		}
	}
}

// Nothing is written or run where no systemd user manager answers, inside the
// unit's own service, or over a uam-web.service uam did not write.
func TestBootServiceSkips(t *testing.T) {
	opts := webOptions{listen: "127.0.0.1:8260"}
	unitPath := func(home string) string { return filepath.Join(home, ".config", "systemd", "user", bootUnitName) }

	t.Run("no systemd", func(t *testing.T) {
		calls, home := fakeSystemd(t, "offline")
		installBootService("/usr/bin/uam", opts)
		if _, err := os.Stat(unitPath(home)); !os.IsNotExist(err) {
			t.Fatalf("unit written without systemd: %v", err)
		}
		if strings.TrimSpace(calls()) != "systemctl --user is-system-running" {
			t.Fatalf("calls = %q", calls())
		}
		if got := bootServiceStatus(nil); len(got) != 1 || got[0] != "Boot service: "+bootUnavailable {
			t.Fatalf("status = %q", got)
		}
	})
	t.Run("no systemctl", func(t *testing.T) {
		_, home := fakeSystemd(t, "running")
		bootTool = func(string) (string, error) { return "", os.ErrNotExist }
		installBootService("/usr/bin/uam", opts)
		if _, err := os.Stat(unitPath(home)); !os.IsNotExist(err) {
			t.Fatalf("unit written without systemctl: %v", err)
		}
	})
	t.Run("inside the unit", func(t *testing.T) {
		calls, home := fakeSystemd(t, "running")
		if err := os.WriteFile(selfCgroup, []byte("0::/user.slice/user-1000.slice/user@1000.service/app.slice/uam-web.service\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		installBootService("/usr/bin/uam", opts)
		if _, err := os.Stat(unitPath(home)); !os.IsNotExist(err) || calls() != "" {
			t.Fatalf("installed from inside its own unit: %v, calls %q", err, calls())
		}
	})
	t.Run("unit uam did not write", func(t *testing.T) {
		calls, home := fakeSystemd(t, "running")
		own := "[Service]\nExecStart=/bin/true\n"
		if err := os.MkdirAll(filepath.Dir(unitPath(home)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(unitPath(home), []byte(own), 0o644); err != nil {
			t.Fatal(err)
		}
		installBootService("/usr/bin/uam", opts)
		if readUnit(t, home) != own || strings.Contains(calls(), "enable") {
			t.Fatalf("replaced or enabled a unit uam did not write:\n%s", calls())
		}
		if err := Run(context.Background(), []string{"web", "service", "remove"}); err == nil || readUnit(t, home) != own {
			t.Fatalf("remove = %v; it must leave a foreign unit alone", err)
		}
	})
}

// uam web service remove disables and deletes the unit, and uam web does not
// install it again afterwards.
func TestWebServiceRemove(t *testing.T) {
	calls, home := fakeSystemd(t, "running")
	opts := webOptions{listen: "127.0.0.1:8260"}
	captureCLIStdout(t, func() { installBootService("/usr/bin/uam", opts) })
	readUnit(t, home)

	if err := os.WriteFile(bootEnvPath(), []byte("UAM_BYOM_X='v'\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	out := captureCLIStdout(t, func() { must(t, Run(context.Background(), []string{"web", "service", "remove"})) })
	if _, err := os.Stat(bootEnvPath()); !os.IsNotExist(err) {
		t.Fatalf("remove kept the key file: %v", err)
	}
	if !strings.Contains(out, "Boot service removed") || !strings.Contains(calls(), "systemctl --user disable uam-web.service") {
		t.Fatalf("remove out %q, calls:\n%s", out, calls())
	}
	unitPath := filepath.Join(home, ".config", "systemd", "user", bootUnitName)
	if _, err := os.Stat(unitPath); !os.IsNotExist(err) {
		t.Fatalf("unit still present: %v", err)
	}
	installBootService("/usr/bin/uam", opts)
	if _, err := os.Stat(unitPath); !os.IsNotExist(err) {
		t.Fatal("uam web installed the unit again after remove")
	}
	if got := strings.Join(bootServiceStatus(nil), "\n"); !strings.Contains(got, "removed with uam web service remove") {
		t.Fatalf("status = %q", got)
	}
	if err := Run(context.Background(), []string{"web", "service"}); err == nil {
		t.Fatal("uam web service without remove must fail")
	}
}

// The Health page gets the unit's state and the names, never the values, of
// the variables a start at boot has: from the user manager, from the unit and
// its drop-ins, and from the environment files both name. A name counts only
// at the start of a line, so a value that looks like one does not.
func TestBootServiceTellsTheVariablesOfAStartAtBoot(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	if got := bootServiceWithEnv(t.Context()); !got.Available || got.Installed || got.Env != nil {
		t.Fatalf("without a unit = %+v", got)
	}
	t.Setenv("HTTPS_PROXY", "http://user:pass@proxy.example:3128")
	captureCLIStdout(t, func() { installBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}) })
	t.Setenv("FAKE_LINGER", "yes")
	files := t.TempDir()
	must(t, os.WriteFile(filepath.Join(home, "own.env"), []byte("# a comment\nNODE_EXTRA_CA_CERTS=/etc/ca.pem\n"), 0o600))
	must(t, os.WriteFile(filepath.Join(files, "more env"), []byte("export no_proxy=x\nhttps_proxy='http://p/?ALL_PROXY=1'\n"), 0o600))
	t.Setenv("FAKE_MANAGER_ENV", "LANG=C\nHTTP_PROXY=http://p SSL_CERT_DIR=/not-a-name\nX=$'a\\nall_proxy=1'")
	t.Setenv("FAKE_UNIT_TEXT", "# /unit\n[Service]\nEnvironment=\"HOME=/home/x\"\nEnvironmentFile=-"+filepath.Join(files, "gone")+
		"\n\n# /drop-in\n[Service]\nEnvironment=NO_PROXY=a http_proxy=/second\nEnvironmentFile=-%h/own.env\nEnvironmentFile=\""+files+"/more env\"\n#Environment=SSL_CERT_FILE=/off\n")
	got := bootServiceWithEnv(t.Context())
	if !got.Installed || !got.Enabled || !got.Lingering || got.Foreign || got.Removed {
		t.Fatalf("state = %+v", got)
	}
	slices.Sort(got.Env)
	want := []string{"HOME", "HTTPS_PROXY", "HTTP_PROXY", "LANG", "NODE_EXTRA_CA_CERTS", "NO_PROXY", "X", "https_proxy"}
	if !slices.Equal(got.Env, want) {
		t.Fatalf("names = %q, want %q", got.Env, want)
	}
	must(t, os.WriteFile(filepath.Join(home, ".config", "systemd", "user", bootUnitName), []byte("[Service]\n"), 0o644))
	if got := bootServiceWithEnv(t.Context()); !got.Foreign || got.Env != nil {
		t.Fatalf("a unit uam did not write = %+v", got)
	}
}

// A systemd that hangs costs the page its time limit once, not once a call,
// and nothing of it runs on afterwards.
func TestBootServiceEndsWithItsContext(t *testing.T) {
	fakeSystemd(t, "running")
	captureCLIStdout(t, func() { installBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}) })
	t.Setenv("FAKE_HANG", "30")
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()
	started := time.Now()
	bootServiceWithEnv(ctx)
	if took := time.Since(started); took > 20*time.Second { // the hang takes 30 s a call
		t.Fatalf("the read took %s after its context ended", took)
	}
}

// Status names each state of the unit, and unit quoting escapes systemd's
// specifiers and expansion and refuses line breaks.
func TestBootServiceStatusAndQuoting(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	status := func() string { return strings.Join(bootServiceStatus(nil), "\n") }
	if got := status(); !strings.Contains(got, "not installed") {
		t.Fatalf("status = %q", got)
	}
	captureCLIStdout(t, func() { installBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}) })
	t.Setenv("FAKE_LINGER", "yes")
	if got := status(); !strings.Contains(got, "enabled; starts at boot") {
		t.Fatalf("status = %q", got)
	}
	t.Setenv("FAKE_ENABLED", "disabled")
	if got := status(); !strings.Contains(got, "installed but not enabled") {
		t.Fatalf("status = %q", got)
	}
	if err := os.WriteFile(filepath.Join(home, ".config", "systemd", "user", bootUnitName), []byte("[Service]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := status(); !strings.Contains(got, "was not written by uam") {
		t.Fatalf("status = %q", got)
	}

	if got, err := unitQuote(`a "b" \ 50% $HOME`, true); err != nil || got != `"a \"b\" \\ 50%% $$HOME"` {
		t.Fatalf("unitQuote = %q, %v", got, err)
	}
	if got, _ := unitQuote("$HOME", false); got != `"$HOME"` {
		t.Fatalf("unitQuote env = %q", got)
	}
	if _, err := unitQuote("a\nExecStartPre=/bin/false", true); err == nil {
		t.Fatal("a line break must be refused")
	}

	// A unit that cannot be read or written is reported, and nothing else runs.
	if err := os.RemoveAll(filepath.Join(home, ".config")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".config"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := refreshBootService("/usr/bin/uam", webOptions{listen: "127.0.0.1:8260"}); err == nil {
		t.Fatal("an unreadable unit path must be an error")
	}
}

// unsyncedDir is a folder that takes new files but cannot be opened, so not
// synced either: a write that syncs its folder fails there.
func unsyncedDir(t *testing.T) string {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root opens every folder")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o300); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	return dir
}

func TestBootEnvSyncsItsFolder(t *testing.T) {
	fakeSystemd(t, "running")
	t.Setenv("UAM_CONFIG_DIR", unsyncedDir(t))
	t.Setenv("HTTPS_PROXY", "http://proxy.example:8080")
	if err := writeBootEnv(); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("writeBootEnv = %v, want the folder's sync to fail", err)
	}
}
