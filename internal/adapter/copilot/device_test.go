package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// fakeLogin replaces the login command with script, run by sh, and counts runs.
func fakeLogin(t *testing.T, script string) *int {
	t.Helper()
	runs := 0
	old := loginCommand
	loginCommand = func(ctx context.Context) (*exec.Cmd, error) {
		runs++
		return exec.CommandContext(ctx, "sh", "-c", script), nil
	}
	t.Cleanup(func() { loginCommand = old })
	return &runs
}

const devicePromptScript = `echo "To authenticate, visit https://github.com/login/device and enter code AB12-CD34"; echo "Waiting for authorization..."; `

func TestDeviceSignInShowsTheCodeAndRestartsTheCLI(t *testing.T) {
	p, fc := accountProvider(t, nil)
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	fakeLogin(t, devicePromptScript+`echo "Signed in successfully as octo."`)
	var shown []agentapi.DeviceCode
	// The CLI stores the sign-in; the restarted runtime reads it.
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	acct, err := p.DeviceSignIn(context.Background(), func(c agentapi.DeviceCode) { shown = append(shown, c) })
	if err != nil || !acct.SignedIn || acct.Login != "octo" || acct.Source != agentapi.AccountStored {
		t.Fatalf("DeviceSignIn = %+v, %v", acct, err)
	}
	if len(shown) != 1 || shown[0] != (agentapi.DeviceCode{URL: "https://github.com/login/device", Code: "AB12-CD34"}) {
		t.Fatalf("shown = %+v", shown)
	}
	fc.mu.Lock()
	started, stopped := fc.started, fc.stopped
	fc.mu.Unlock()
	// The signed-out read restarted the CLI once already.
	if started != 3 || stopped != 2 {
		t.Fatalf("CLI started %d, stopped %d times; want a restart", started, stopped)
	}
}

func TestDeviceSignInWithoutAKeychainStoresInPlaintextAfterASecondCode(t *testing.T) {
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, "settings.json"), []byte(`{"model": "gpt-6-luna"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	p, fc := accountProvider(t, map[string]string{"COPILOT_HOME": home})
	// The first run is approved but cannot store the token; the second stores it.
	fakeLogin(t, devicePromptScript+`if grep -q storeTokenPlaintext "$COPILOT_SETTINGS"; then echo "Signed in successfully as octo."; else echo "Login succeeded, but the token was not saved. Install a system keychain or rerun login and accept plaintext storage." >&2; exit 1; fi`)
	t.Setenv("COPILOT_SETTINGS", filepath.Join(home, "settings.json"))
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	var shown []agentapi.DeviceCode
	acct, err := p.DeviceSignIn(context.Background(), func(c agentapi.DeviceCode) { shown = append(shown, c) })
	if err != nil || !acct.SignedIn {
		t.Fatalf("DeviceSignIn = %+v, %v", acct, err)
	}
	if len(shown) != 2 || shown[0].Notice != "" || shown[1].Notice != noKeychainNotice {
		t.Fatalf("shown = %+v", shown)
	}
	data, err := os.ReadFile(filepath.Join(home, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var settings map[string]any
	if json.Unmarshal(data, &settings) != nil || settings["storeTokenPlaintext"] != true || settings["model"] != "gpt-6-luna" {
		t.Fatalf("settings.json = %s", data)
	}
	if info, err := os.Stat(filepath.Join(home, "settings.json")); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("settings.json mode = %v, %v", info.Mode(), err)
	}
}

func TestDeviceSignInWithoutAKeychainAndUnreadableSettingsSaysWhatToSet(t *testing.T) {
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, "settings.json"), []byte("// a comment\n{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	p, _ := accountProvider(t, map[string]string{"COPILOT_HOME": home})
	runs := fakeLogin(t, devicePromptScript+`echo "Login succeeded, but the token was not saved." >&2; exit 1`)
	_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {})
	if !errors.Is(err, agentapi.ErrSignInRejected) || !strings.Contains(err.Error(), "is not plain JSON") || !strings.Contains(err.Error(), `"storeTokenPlaintext": true`) || *runs != 1 {
		t.Fatalf("DeviceSignIn error = %v after %d runs", err, *runs)
	}
}

// A settings file that cannot be read or written keeps its cause in the
// error.
func TestAllowPlaintextTokenKeepsTheCause(t *testing.T) {
	home := t.TempDir()
	accountProvider(t, map[string]string{"COPILOT_HOME": home})
	if err := os.Mkdir(filepath.Join(home, "settings.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := allowPlaintextToken(); !errors.Is(err, syscall.EISDIR) || !strings.Contains(err.Error(), "could not be read") {
		t.Fatalf("directory settings: %v", err)
	}
	locked := t.TempDir()
	if err := os.Chmod(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o700) })
	accountProvider(t, map[string]string{"COPILOT_HOME": locked})
	if err := allowPlaintextToken(); !errors.Is(err, fs.ErrPermission) || !strings.Contains(err.Error(), "could not be written") {
		t.Fatalf("unwritable settings: %v", err)
	}
}

func TestDeviceSignInFailuresSayWhy(t *testing.T) {
	for _, tc := range []struct{ name, script, want string }{
		{"not stored", devicePromptScript + `echo "Login succeeded, but the token was not saved. Install a system keychain or rerun login and accept plaintext storage." >&2; exit 1`, "no system keychain"},
		{"refused", devicePromptScript + `echo "Login failed: access_denied" >&2; exit 1`, "access_denied"},
		{"expired", devicePromptScript + `echo "Login failed: Error: This 'device_code' has expired." >&2; exit 1`, "the sign-in was refused: the code expired; start again"},
		{"no code", `echo "something else"; exit 0`, "showed no device code"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, _ := accountProvider(t, nil)
			fakeLogin(t, tc.script)
			_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("DeviceSignIn error = %v, want %q", err, tc.want)
			}
		})
	}
}

func TestDeviceSignInIsRefusedBeforeTheCLIRuns(t *testing.T) {
	p, _ := accountProvider(t, map[string]string{"GH_TOKEN": "secret-value"})
	runs := fakeLogin(t, devicePromptScript)
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {}); !errors.Is(err, agentapi.ErrEnvAccount) {
		t.Fatalf("with an environment token: %v", err)
	}
	lookupEnv = func(string) (string, bool) { return "", false }
	p.mu.Lock()
	p.convs[&conversation{}] = struct{}{}
	p.mu.Unlock()
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {}); !errors.Is(err, agentapi.ErrSignInRejected) || !strings.Contains(err.Error(), "close the open Copilot threads") {
		t.Fatalf("with an open conversation: %v", err)
	}
	p.mu.Lock()
	clear(p.convs)
	p.mu.Unlock()
	if *runs != 0 {
		t.Fatalf("login ran %d times", *runs)
	}
}

func TestDeviceSignInCanceledStopsTheCLI(t *testing.T) {
	p, _ := accountProvider(t, nil)
	fakeLogin(t, devicePromptScript+`exec sleep 60`)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := p.DeviceSignIn(ctx, func(agentapi.DeviceCode) { cancel() })
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled DeviceSignIn = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("DeviceSignIn kept waiting after cancel")
	}
}

// A conversation that opens while the code waits for approval keeps its CLI:
// the restart is refused and the sign-in says why.
func TestDeviceSignInDoesNotRestartUnderAConversationOpenedMeanwhile(t *testing.T) {
	p, fc := accountProvider(t, nil)
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	fakeLogin(t, devicePromptScript+`echo "Signed in successfully as octo."`)
	fc.mu.Lock()
	before := fc.stopped
	fc.mu.Unlock()
	conv := &conversation{}
	t.Cleanup(func() { p.mu.Lock(); clear(p.convs); p.mu.Unlock() })
	_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {
		p.mu.Lock()
		p.convs[conv] = struct{}{}
		p.mu.Unlock()
	})
	if !errors.Is(err, agentapi.ErrSignInRejected) || !strings.Contains(err.Error(), "close the open Copilot threads") {
		t.Fatalf("DeviceSignIn error = %v", err)
	}
	fc.mu.Lock()
	stopped := fc.stopped
	fc.mu.Unlock()
	p.mu.Lock()
	_, open := p.convs[conv]
	running := p.client != nil
	p.mu.Unlock()
	if stopped != before || !open || !running || conv.closed {
		t.Fatalf("CLI stopped %d more times, conversation open %v, client running %v, closed %v", stopped-before, open, running, conv.closed)
	}
}

// The code and URL are read by their shapes, so a reworded prompt still
// shows them.
func TestDeviceSignInReadsARewordedPrompt(t *testing.T) {
	p, fc := accountProvider(t, nil)
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	fakeLogin(t, `echo "Copilot CLI 1.0.99-BETA1"; echo "Open https://github.com/login/device in a browser."; echo "Your one-time code: WX9Z-12K4"; echo "Signed in successfully as octo."`)
	var shown []agentapi.DeviceCode
	if _, err := p.DeviceSignIn(context.Background(), func(c agentapi.DeviceCode) { shown = append(shown, c) }); err != nil {
		t.Fatal(err)
	}
	if len(shown) != 1 || shown[0] != (agentapi.DeviceCode{URL: "https://github.com/login/device", Code: "WX9Z-12K4"}) {
		t.Fatalf("shown = %+v", shown)
	}
}

// A login command that prints no code fails within deviceCodeWait, with what
// it printed, instead of running until the code would expire. Code-shaped
// text inside a URL is not a code.
func TestDeviceSignInWithoutACodeFailsPromptly(t *testing.T) {
	old := deviceCodeWait
	deviceCodeWait = 200 * time.Millisecond
	t.Cleanup(func() { deviceCodeWait = old })
	p, _ := accountProvider(t, nil)
	fakeLogin(t, `echo; echo "Sign in at the page below"; echo "https://github.com/login/AB12-CD34"; exec sleep 60`)
	shown := 0
	start := time.Now()
	_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) { shown++ })
	if err == nil || !strings.Contains(err.Error(), "showed no device code; it said: Sign in at the page below") || shown != 0 {
		t.Fatalf("DeviceSignIn error = %v, shown %d", err, shown)
	}
	if d := time.Since(start); d > 10*time.Second {
		t.Fatalf("DeviceSignIn took %v", d)
	}
}

// A cancelled sign-in also stops the CLI the npm loader started as its child.
func TestDeviceSignInCanceledStopsTheLoadersChild(t *testing.T) {
	p, _ := accountProvider(t, nil)
	pidFile := filepath.Join(t.TempDir(), "child.pid")
	fakeLogin(t, `sleep 60 >/dev/null 2>&1 & echo $! >`+pidFile+`; `+devicePromptScript+`wait`)
	ctx, cancel := context.WithCancel(context.Background())
	if _, err := p.DeviceSignIn(ctx, func(agentapi.DeviceCode) { cancel() }); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled DeviceSignIn = %v", err)
	}
	waitProcessGone(t, pidFile)
}

// waitProcessGone fails unless the process whose pid is in pidFile ends
// within a few seconds; a zombie counts as ended.
func waitProcessGone(t *testing.T, pidFile string) {
	t.Helper()
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	pid := strings.TrimSpace(string(raw))
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		stat, err := os.ReadFile("/proc/" + pid + "/stat")
		if _, rest, ok := strings.Cut(string(stat), ") "); err != nil || ok && strings.HasPrefix(rest, "Z") {
			return
		}
	}
	_ = exec.Command("kill", "-9", pid).Run()
	t.Fatalf("child %s kept running", pid)
}
