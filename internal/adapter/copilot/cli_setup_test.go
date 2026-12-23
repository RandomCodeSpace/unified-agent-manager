package copilot

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
)

// CLISetup reads the CLI on PATH and the Node.js it needs, starts no runtime
// and asks no network.
func TestCLISetupReadsTheCLIAndItsNode(t *testing.T) {
	p := newWebProvider(func() (sdkClient, error) { t.Fatal("CLISetup started a runtime"); return nil, nil }, time.Hour)
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	install := func(name, script string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	got := p.CLISetup(t.Context())
	if got.Found || got.Minimum != minCLIVersion || got.Install != "npm install -g @github/copilot" || got.NodeMinimum != "22" || got.Err != nil {
		t.Fatalf("without a CLI = %+v", got)
	}

	install("copilot", "#!/bin/sh\necho GitHub Copilot CLI 1.0.90.\n")
	if got = p.CLISetup(t.Context()); !got.Found || got.Installed != "1.0.90" || !got.TooOld || got.Err != nil || got.NodeMinimum != "" {
		t.Fatalf("an old standalone CLI = %+v", got)
	}
	install("copilot", "#!/bin/sh\necho no version\nexit 1\n")
	if got = p.CLISetup(t.Context()); !got.Found || got.Err == nil || got.TooOld {
		t.Fatalf("a CLI that fails = %+v", got)
	}

	// The npm package's loader is a Node.js script.
	install("copilot", "#!"+filepath.Join(bin, "node")+"\n")
	if got = p.CLISetup(t.Context()); got.NodeMinimum != "22" || got.Node != "" || got.NodeTooOld || got.Err == nil {
		t.Fatalf("a loader without node = %+v", got)
	}
	for version, old := range map[string]bool{"v18.20.4": true, "v24.1.0": false} {
		install("node", "#!/bin/sh\n[ \"$1\" = --version ] && { echo "+version+"; exit; }\necho GitHub Copilot CLI "+minCLIVersion+".\n")
		if got = p.CLISetup(t.Context()); got.Node != version[1:] || got.NodeTooOld != old || got.TooOld {
			t.Fatalf("a loader on node %s = %+v", version, got)
		}
	}
}

// RuntimeAccount reads the running CLI only: none is started for it, and a
// signed-out one with no conversation is not restarted, as Account does.
func TestRuntimeAccountStartsAndRestartsNothing(t *testing.T) {
	p, fc := accountProvider(t, nil)
	starts := func() int { fc.mu.Lock(); defer fc.mu.Unlock(); return fc.started + fc.stopped + fc.forced }
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	if acct, running, err := p.RuntimeAccount(t.Context()); running || err != nil || acct.SignedIn || starts() != 0 {
		t.Fatalf("without a CLI running = %+v, %v, %v after %d starts and stops", acct, running, err, starts())
	}
	if _, err := p.ensureStarted(t.Context()); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if acct, running, err := p.RuntimeAccount(t.Context()); !running || err != nil || acct.SignedIn {
			t.Fatalf("signed out = %+v, %v, %v", acct, running, err)
		}
	}
	reason := "revoked"
	p.rejected.Store(&reason)
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo")}
	if acct, running, err := p.RuntimeAccount(t.Context()); !running || err != nil || acct.Login != "octo" || acct.Rejected != reason {
		t.Fatalf("signed in = %+v, %v, %v", acct, running, err)
	}
	if n := starts(); n != 1 {
		t.Fatalf("the CLI was started and stopped %d times, want the one start", n)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.signInChecked.IsZero() {
		t.Fatal("the read counts as a check of the sign-in")
	}
}
