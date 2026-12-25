package computer

import (
	"context"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestRealScript runs the script itself, where there is a PowerShell. The script
// has its own test on Windows (testdata/uam-windows-test.ps1).
func TestRealScript(t *testing.T) {
	t.Parallel()
	program, err := exec.LookPath("pwsh")
	if err != nil {
		t.Skip("no pwsh here")
	}
	f, core, _ := newTest(t, "Get-Date", "1/0", "Start-Sleep *", "if (", `Set-Location -LiteralPath '/' -ErrorAction Stop; "$PWD"`, `Set-Location -LiteralPath '/no' -ErrorAction Stop; "$PWD"`)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
	_ = l.Close()
	core.set.Port = tunnel(t, "localhost:"+port)
	dir := t.TempDir()
	c := exec.Command(program, "-NoProfile", "-File", "uam-windows.ps1", "-Port", port) // #nosec G204 -- the PowerShell of this computer.
	c.Env = append(os.Environ(), "HOME="+dir, "LOCALAPPDATA="+dir, "POWERSHELL_TELEMETRY_OPTOUT=1", "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1")
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Process.Kill(); _ = c.Wait() })
	eventually(t, "script", func() bool {
		time.Sleep(20 * time.Millisecond)
		key, _ := os.ReadFile(filepath.Join(dir, "UAM", "key.txt"))
		core.set.Key = strings.TrimSpace(string(key))
		_, state := f.clientFor(core.set).check(context.Background())
		return state == stateReady
	})
	wants(t, call(f, cmd("Get-Date")), false, "Exit code 0.\n\n")
	wants(t, call(f, cmd("1/0")), true, "Finished with errors. Exit code 0.", "divide by zero")
	wants(t, call(f, cmd("if (")), true, "The command failed.")
	wants(t, call(f, map[string]any{"command": "Start-Sleep 30", "seconds": 1}), true, "did not end within 1 second,")
	wants(t, call(f, map[string]any{"command": `"$PWD"`, "folder": "/"}), false, "Exit code 0.\n\n/")
	wants(t, call(f, map[string]any{"command": `"$PWD"`, "folder": "/no"}), true, "The command failed.")
	time.AfterFunc(300*time.Millisecond, func() { f.SettingsChanged(false) })
	wants(t, call(f, cmd("Start-Sleep 20")), true, "The command was stopped (")
}

// tunnel stands for ssh -R: its port leads to address.
func tunnel(t *testing.T, address string) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			from, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = from.Close() }()
				to, err := net.Dial("tcp", address)
				if err != nil {
					return
				}
				defer func() { _ = to.Close() }()
				go func() { _, _ = io.Copy(to, from) }()
				_, _ = io.Copy(from, to)
			}()
		}
	}()
	return l.Addr().(*net.TCPAddr).Port
}
