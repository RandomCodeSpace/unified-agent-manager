package cli

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// The unit has one name for all settings folders. A second UAM, with a folder
// of its own, leaves the unit of the first one alone, and says so; the first
// one still brings it up to date.
func TestBootServiceOfAnotherSettingsFolderStays(t *testing.T) {
	calls, home := fakeSystemd(t, "running")
	var logged bytes.Buffer
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	install := func(opts webOptions) string {
		return captureCLIStdout(t, func() { installBootService("/usr/bin/uam", opts) })
	}
	status := func() string { return strings.Join(bootServiceStatus([]string{"HTTPS_PROXY"}), "\n") }
	opts := webOptions{listen: "127.0.0.1:8260"}

	// As most owners have it: no variable names the folder.
	t.Setenv("UAM_CONFIG_DIR", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	install(opts)
	first, before := readUnit(t, home), calls()
	own := filepath.Join(home, ".config", "uam")

	for name, folder := range map[string]string{"UAM_CONFIG_DIR": t.TempDir(), "XDG_CONFIG_HOME": t.TempDir()} {
		t.Setenv(name, folder)
		logged.Reset()
		if out := install(webOptions{listen: "127.0.0.1:9999"}); out != "" || readUnit(t, home) != first {
			t.Fatalf("%s: the second UAM took the unit (out %q):\n%s", name, out, readUnit(t, home))
		}
		if got := strings.TrimPrefix(calls(), before); strings.Contains(got, "enable") || strings.Contains(got, "daemon-reload") {
			t.Fatalf("%s: calls:\n%s", name, got)
		}
		if !strings.Contains(logged.String(), "another settings folder") || !strings.Contains(logged.String(), own) {
			t.Fatalf("%s: log = %q", name, logged.String())
		}
		if _, err := os.Stat(bootEnvPath()); !os.IsNotExist(err) {
			t.Fatalf("%s: an environment file for no boot service: %v", name, err)
		}
		if got := status(); !strings.Contains(got, "another settings folder, "+own+";") || strings.Contains(got, "HTTPS_PROXY") || strings.Contains(got, "starts at login") {
			t.Fatalf("%s: status = %q", name, got)
		}
		if b := bootServiceWithEnv(t.Context()); b.Other != own || b.Enabled || b.Env != nil {
			t.Fatalf("%s: for the Health page = %+v", name, b)
		}
		err := Run(context.Background(), []string{"web", "service", "remove"})
		if err == nil || !strings.Contains(err.Error(), own) || readUnit(t, home) != first || strings.Contains(calls(), "disable") {
			t.Fatalf("%s: remove = %v", name, err)
		}
		if _, err := os.Stat(bootRemovedPath()); !os.IsNotExist(err) {
			t.Fatalf("%s: a refused remove left its mark: %v", name, err)
		}
		t.Setenv(name, "")
	}

	opts.logHeaders = true
	install(opts)
	if got := readUnit(t, home); got == first || !strings.Contains(got, "--log-headers") {
		t.Fatalf("a changed flag of the first UAM did not change its unit:\n%s", got)
	}
	captureCLIStdout(t, func() { must(t, Run(context.Background(), []string{"web", "service", "remove"})) })
	t.Setenv("UAM_CONFIG_DIR", t.TempDir())
	install(opts)
	if got := readUnit(t, home); !strings.Contains(got, bootEnvPath()) {
		t.Fatalf("with the first unit removed, the second UAM has none:\n%s", got)
	}
}

// The same folder by another name, or with new variables beside it, is the same
// UAM: its unit follows. So does a unit that does not tell its folder, as an
// earlier uam wrote it when started with a relative one: it never worked.
func TestBootServiceOfTheSameSettingsFolderIsRefreshed(t *testing.T) {
	_, home := fakeSystemd(t, "running")
	folder := filepath.Join(t.TempDir(), "100% mine")
	must(t, os.MkdirAll(folder, 0o700))
	link := filepath.Join(t.TempDir(), "link")
	must(t, os.Symlink(folder, link))
	install := func(exe string) {
		captureCLIStdout(t, func() { installBootService(exe, webOptions{listen: "127.0.0.1:8260"}) })
	}
	t.Setenv("UAM_CONFIG_DIR", folder)
	install("/usr/bin/uam")
	t.Setenv("UAM_CONFIG_DIR", link)
	t.Setenv("UAM_CACHE_DIR", "/var/cache/mine")
	install("/opt/uam")
	unit := readUnit(t, home)
	if !strings.Contains(unit, `ExecStart="/opt/uam"`) || !strings.Contains(unit, `"UAM_CACHE_DIR=/var/cache/mine"`) {
		t.Fatalf("the unit was not brought up to date:\n%s", unit)
	}

	path := filepath.Join(home, ".config", "systemd", "user", bootUnitName)
	must(t, os.WriteFile(path, []byte(bootUnitMarker+"[Service]\nEnvironmentFile=-config/"+bootEnvName+"\nExecStart=\"/old/uam\"\n"), 0o644))
	install("/usr/bin/uam")
	if unit := readUnit(t, home); !strings.Contains(unit, `ExecStart="/usr/bin/uam"`) {
		t.Fatalf("a unit without a folder stayed:\n%s", unit)
	}
}
