package copilot

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// npmFake is an npm global install of a fake copilot under a temporary
// prefix, with a fake npm beside it. Only its bin folder is on PATH, so no
// real npm or copilot runs.
type npmFake struct{ dir, bin, root string }

// npmScript logs each call, answers `root -g` and `view` (with the file
// latest), and lays a release out below the prefix of `install -g --prefix` as
// npm does. The file offered is what it says it would install, and the file
// refuse the error of the package it does not get: "main", "platform" or
// "offer", then the code. A release without its platform package still reports
// success, as npm does; "lost once" is one that npm gets the second time. The
// copilot it stages waits, once it is in place, while the file hold exists, and
// does not run there when the file broken exists.
const npmScript = `#!/bin/sh
d='%[1]s'
echo "$*" >> "$d/npm.log"
for a; do last=$a; done
v=${last##*@}
what= code=
[ -e "$d/refuse" ] && read -r what code < "$d/refuse"
refused() { echo "npm error code $code" >&2; echo "npm error a long log with http://host.example/" >&2; exit 1; }
case "$1" in
root) if command -v node > /dev/null; then node; else echo "$d/prefix/lib/node_modules"; fi ;;
view) [ "$what" = view ] && refused; read -r latest < "$d/latest"; echo "$latest" ;;
install)
	if [ "$2" = --dry-run ]; then
		[ "$what" = offer ] && refused
		[ "$what" = quiet ] && exit
		[ -e "$d/offered" ] || exit 1
		read -r offered < "$d/offered"
		if [ -e "$d/npm10" ]; then
			printf 'add detect-libc 2.1.2\nadd @github/copilot-linux-x64 0.0.1\nadd @github/copilot %%s\n\n{\n  "added": 3\n}\n' "$offered"
		else
			printf '{"add":[{"name":"@github/copilot-linux-x64","version":"0.0.1"},{\n"name": "@github/copilot",\n"version": "%%s"}]}' "$offered"
		fi
		exit
	fi
	[ "$2 $3" = "-g --prefix" ] || { echo "installed outside the staging folder" >&2; exit 1; }
	modules=$4/lib/node_modules pkg=$4/lib/node_modules/@github/copilot
	[ "$what" = main ] && refused
	case "$last" in @github/copilot-*)
		[ "$what" = platform ] && refused
		[ "$what" = lost ] && /bin/rm "$d/refuse"
		/bin/mkdir -p "$modules/${last%%@*}"
		exit ;;
	esac
	/bin/mkdir -p "$4/bin" "$pkg/node_modules/%[2]s"
	[ -n "$what" ] && /bin/rmdir "$pkg/node_modules/%[2]s"
	echo '{"optionalDependencies":{"%[2]s":"1","@github/copilot-other-x64":"1"}}' > "$pkg/package.json"
	/bin/cat > "$pkg/npm-loader.js" <<-END
		#!/bin/sh
		case "\$0" in '$d/prefix/bin/copilot')
			[ -e '$d/hold' ] && : > '$d/installing'
			while [ -e '$d/hold' ]; do /bin/sleep 0.01; done
			[ -e '$d/broken' ] && exit 1 ;;
		esac
		echo "GitHub Copilot CLI $v."
	END
	/bin/chmod +x "$pkg/npm-loader.js"
	/bin/ln -sf ../lib/node_modules/@github/copilot/npm-loader.js "$4/bin/copilot" ;;
*) echo "unexpected npm $*" >&2; exit 1 ;;
esac
`

// loaderScript reports the installed version only with --no-auto-update,
// like the npm loader, which may otherwise report a downloaded self-update.
const loaderScript = `#!/bin/sh
read -r v < '%[1]s/installed'
if [ "$1" = --no-auto-update ]; then echo "GitHub Copilot CLI $v."; else echo "GitHub Copilot CLI 9.9.9."; fi
`

func npmBody(dir string) string {
	return fmt.Sprintf(npmScript, dir, append(platformPackages(), "@github/copilot-unknown")[0])
}

func fakeNPMInstall(t *testing.T, installed, latest string) npmFake {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	mustOK(t, err)
	useLdd(t, "GNU C Library")
	f := npmFake{dir: dir, bin: filepath.Join(dir, "prefix", "bin"), root: filepath.Join(dir, "prefix", "lib", "node_modules")}
	pkg := filepath.Join(f.root, "@github", "copilot")
	for _, d := range []string{pkg, f.bin} {
		mustOK(t, os.MkdirAll(d, 0o755))
	}
	writeFile(t, filepath.Join(pkg, "npm-loader.js"), fmt.Sprintf(loaderScript, dir), 0o755)
	mustOK(t, os.Symlink("../lib/node_modules/@github/copilot/npm-loader.js", filepath.Join(f.bin, "copilot")))
	writeFile(t, filepath.Join(f.bin, "npm"), npmBody(dir), 0o755)
	writeFile(t, filepath.Join(dir, "installed"), installed+"\n", 0o644)
	writeFile(t, filepath.Join(dir, "latest"), latest+"\n", 0o644)
	t.Setenv("PATH", f.bin)
	return f
}

func writeFile(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	mustOK(t, os.WriteFile(path, []byte(body), mode))
}

// calls returns the npm commands run so far.
func (f npmFake) calls(t *testing.T) []string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(f.dir, "npm.log"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

// useLdd has the C library of this computer read from a file with body.
func useLdd(t *testing.T, body string) {
	t.Helper()
	old := lddPath
	lddPath = filepath.Join(t.TempDir(), "ldd")
	writeFile(t, lddPath, body, 0o644)
	t.Cleanup(func() { lddPath = old })
}

// installed is the version of the copilot on PATH, and what is beside its
// package.
func (f npmFake) installed(t *testing.T) (version string, beside []string) {
	t.Helper()
	version, err := cliVersion(context.Background(), filepath.Join(f.bin, "copilot"))
	mustOK(t, err)
	entries, err := os.ReadDir(filepath.Join(f.root, "@github"))
	mustOK(t, err)
	for _, e := range entries {
		beside = append(beside, e.Name())
	}
	return version, beside
}

// wantInstalled fails unless version is installed and nothing else is left.
func (f npmFake) wantInstalled(t *testing.T, version string) {
	t.Helper()
	if v, beside := f.installed(t); v != version || !slices.Equal(beside, []string{"copilot"}) {
		t.Errorf("installed copilot %s with %q in its folder; want %s alone", v, beside, version)
	}
}

// fakeProbe replaces the staged-release client with c and records the path
// it was built for.
func fakeProbe(t *testing.T, c *fakeClient) *atomic.Value {
	t.Helper()
	var path atomic.Value
	old := probeClient
	probeClient = func(p string) sdkClient { path.Store(p); return c }
	t.Cleanup(func() { probeClient = old })
	return &path
}

func cliProvider(t *testing.T) (*webProvider, *fakeClient) {
	t.Helper()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p, fc
}

func (f *fakeClient) lifecycle() (started, stopped, forced int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.started, f.stopped, f.forced
}

func TestCLIReleaseReadsInstalledLatestAndManual(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.1.93-1", "1.1.92")
	p, _ := cliProvider(t)
	rel, err := p.CLIRelease(ctx)
	if err != nil || rel != (agentapi.CLIRelease{Installed: "1.1.93-1", Latest: "1.1.92"}) {
		t.Fatalf("CLIRelease with a newer prerelease = %+v, %v", rel, err)
	}
	writeFile(t, filepath.Join(f.dir, "latest"), "1.1.94\n", 0o644)
	if rel, err = p.CLIRelease(ctx); err != nil || rel != (agentapi.CLIRelease{Installed: "1.1.93-1", Latest: "1.1.94", Newer: true}) {
		t.Fatalf("CLIRelease = %+v, %v", rel, err)
	}
	writeFile(t, filepath.Join(f.dir, "latest"), "1.1.95-beta.1\n", 0o644)
	if _, err = p.CLIRelease(ctx); err == nil || !strings.Contains(err.Error(), "no stable release") {
		t.Fatalf("CLIRelease with a prerelease latest = %v", err)
	}
	writeFile(t, filepath.Join(f.dir, "latest"), "1.1.94\n", 0o644)

	// A package in another node_modules, as another package manager places
	// it, is not npm's to update.
	t.Run("a Node.js package npm did not install", func(t *testing.T) {
		other := t.TempDir()
		pkg := filepath.Join(other, "node_modules", "@github", "copilot")
		mustOK(t, os.MkdirAll(pkg, 0o755))
		writeFile(t, filepath.Join(pkg, "npm-loader.js"), fmt.Sprintf(loaderScript, f.dir), 0o755)
		mustOK(t, os.Symlink(filepath.Join(pkg, "npm-loader.js"), filepath.Join(other, "copilot")))
		t.Setenv("PATH", other+string(os.PathListSeparator)+f.bin)
		before := len(f.calls(t))
		rel, err := p.CLIRelease(ctx)
		if err != nil || rel.Latest != "1.1.94" || !strings.Contains(rel.Manual, "Copilot CLI at "+filepath.Join(other, "copilot")+" is a Node.js package npm did not install") {
			t.Fatalf("CLIRelease = %+v, %v", rel, err)
		}
		if err := p.UpdateCLI(ctx, "1.1.94"); err == nil || !strings.Contains(err.Error(), "npm did not install") {
			t.Fatalf("UpdateCLI = %v", err)
		}
		for _, c := range f.calls(t)[before:] {
			if strings.HasPrefix(c, "install") {
				t.Fatalf("npm %s ran for a copilot npm does not manage", c)
			}
		}
	})

	// npm names the global folder of the node it runs with.
	t.Run("another Node.js first on PATH", func(t *testing.T) {
		other := t.TempDir()
		writeFile(t, filepath.Join(other, "node"), "#!/bin/sh\necho '"+other+"'\n", 0o755)
		writeFile(t, filepath.Join(f.bin, "node"), "#!/bin/sh\necho '"+f.root+"'\n", 0o755)
		t.Cleanup(func() { mustOK(t, os.Remove(filepath.Join(f.bin, "node"))) })
		t.Setenv("PATH", other+string(os.PathListSeparator)+f.bin)
		if rel, err := p.CLIRelease(ctx); err != nil || rel.Manual != "" || !rel.Newer {
			t.Fatalf("CLIRelease = %+v, %v; want an update that UAM can install", rel, err)
		}
	})

	t.Run("npm that fails", func(t *testing.T) {
		npm := filepath.Join(f.bin, "npm")
		writeFile(t, npm, "#!/bin/sh\necho 'npm is broken' >&2\nexit 1\n", 0o755)
		t.Cleanup(func() { writeFile(t, npm, npmBody(f.dir), 0o755) })
		rel, err := p.CLIRelease(ctx)
		if err == nil || !strings.Contains(err.Error(), "npm root -g: npm is broken") || rel.Installed != "1.1.93-1" {
			t.Fatalf("CLIRelease = %+v, %v; want the installed version, and why there is no newest one", rel, err)
		}
	})

	t.Run("global folder not writable", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root writes anywhere")
		}
		mustOK(t, os.Chmod(f.root, 0o555))
		t.Cleanup(func() { _ = os.Chmod(f.root, 0o755) })
		rel, err := p.CLIRelease(ctx)
		if err != nil || rel.Manual != "npm's global folder "+f.root+" is not writable by this user" {
			t.Fatalf("CLIRelease = %+v, %v", rel, err)
		}
	})
}

// What a command prints is kept up to a limit, also when it comes through io.Copy
// as from a pipe.
func TestBoundedBuffer(t *testing.T) {
	t.Parallel()
	var b boundedBuffer
	n, err := io.Copy(&b, strings.NewReader(strings.Repeat("x", 1<<20)))
	if err != nil || n != 1<<20 || len(b.String()) != maxLoginOutput {
		t.Fatalf("kept %d of %d, %v; want %d", len(b.String()), n, err, maxLoginOutput)
	}
}

func TestNewerRelease(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		release, version string
		want             bool
	}{
		{"1.1.92", "1.1.80", true},
		{"1.1.92", "1.1.92", false},
		{"1.1.92", "1.1.93-1", false},
		{"1.1.93", "1.1.93-1", true},
		{"1.1.100", "1.1.99", true},
		{"1.1.9", "1.1.10", false},
		{"2.0.0", "1.9.9", true},
		{"1.1.93", "1.1.94-01", false},
	} {
		if got := newerRelease(tc.release, tc.version); got != tc.want {
			t.Errorf("newerRelease(%s, %s) = %v", tc.release, tc.version, got)
		}
	}
}

// waitFile waits for the fake npm to create name in its folder.
func (f npmFake) waitFile(t *testing.T, name string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(f.dir, name)); err == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s did not appear", name)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// An update stages the release, starts an SDK client on it, then installs
// it globally under the running CLI, which keeps serving its conversation
// and new calls meanwhile. Once nothing is open on it, RestartCLI stops it
// and the next start runs the new CLI.
func TestUpdateCLIInstallsUnderTheRunningCLIAndRestartsItWhenIdle(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.1.80", "1.1.92")
	probe := &fakeClient{}
	probed := fakeProbe(t, probe)
	p, fc := cliProvider(t)
	conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}})
	mustOK(t, err)
	writeFile(t, filepath.Join(f.dir, "hold"), "", 0o644)
	done := make(chan error, 1)
	go func() { done <- p.UpdateCLI(ctx, "1.1.92") }()
	f.waitFile(t, "installing")
	short, cancel := context.WithTimeout(ctx, time.Second)
	c, err := p.ensureStarted(short)
	cancel()
	if err != nil || c != fc {
		t.Fatalf("a call during the install = %v, %v; want the running CLI", c, err)
	}
	mustOK(t, os.Remove(filepath.Join(f.dir, "hold")))
	if err := <-done; err != nil {
		t.Fatalf("UpdateCLI = %v", err)
	}
	if started, stopped, _ := fc.lifecycle(); started != 1 || stopped != 0 || p.openConversations() != 1 {
		t.Fatalf("after the install: started %d, stopped %d, open %d; want the running CLI untouched", started, stopped, p.openConversations())
	}
	quiesced := 0
	if err := p.RestartCLI(ctx, func() error { quiesced++; return nil }); !errors.Is(err, agentapi.ErrCLIBusy) || quiesced != 1 {
		t.Fatalf("RestartCLI under an open conversation = %v, quiesced %d", err, quiesced)
	}
	if _, stopped, _ := fc.lifecycle(); stopped != 0 {
		t.Fatal("the running CLI was stopped under an open conversation")
	}
	mustOK(t, conv.Close(ctx))
	if err := p.RestartCLI(ctx, func() error { quiesced++; return nil }); err != nil || quiesced != 2 {
		t.Fatalf("RestartCLI once idle = %v, quiesced %d", err, quiesced)
	}
	if _, err := p.ensureStarted(ctx); err != nil {
		t.Fatal(err)
	}
	if started, stopped, _ := fc.lifecycle(); started != 2 || stopped != 1 {
		t.Fatalf("CLI started %d, stopped %d times; want the next use to start the new one", started, stopped)
	}
	if err := p.RestartCLI(ctx, func() error { quiesced++; return nil }); err != nil || quiesced != 2 {
		t.Fatalf("RestartCLI on the new CLI = %v, quiesced %d", err, quiesced)
	}
	if started, stopped, _ := probe.lifecycle(); started != 1 || stopped != 1 {
		t.Fatalf("staged client started %d, stopped %d times", started, stopped)
	}
	path, _ := probed.Load().(string)
	staging, ok := strings.CutSuffix(path, "/bin/copilot")
	if !ok || filepath.Dir(staging) != filepath.Join(f.root, "@github") {
		t.Fatalf("staged client built for %q", path)
	}
	if _, err := os.Stat(staging); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staging folder %s left behind: %v", staging, err)
	}
	installs := slices.DeleteFunc(f.calls(t), func(c string) bool { return !strings.HasPrefix(c, "install") })
	if want := "install -g --prefix " + staging + " --no-audit --no-fund @github/copilot@1.1.92"; !slices.Equal(installs, []string{want}) {
		t.Fatalf("npm installs %q, want only %q", installs, want)
	}
	f.wantInstalled(t, "1.1.92")
	if rel, err := p.CLIRelease(ctx); err != nil || rel.Installed != "1.1.92" || rel.Newer {
		t.Fatalf("CLIRelease after the update = %+v, %v", rel, err)
	}
}

// A release that does not run in its place, or whose check the end of the
// service cuts, gives way to the one before it, which goes on running.
func TestUpdateCLIPutsTheEarlierCLIBack(t *testing.T) {
	for _, tc := range []string{"broken", "cancelled"} {
		t.Run(tc, func(t *testing.T) {
			f := fakeNPMInstall(t, "1.1.80", "1.1.92")
			fakeProbe(t, &fakeClient{})
			p, fc := cliProvider(t)
			if _, err := p.ensureStarted(t.Context()); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if tc == "broken" {
				writeFile(t, filepath.Join(f.dir, "broken"), "", 0o644)
			} else {
				writeFile(t, filepath.Join(f.dir, "hold"), "", 0o644)
			}
			done := make(chan error, 1)
			go func() { done <- p.UpdateCLI(ctx, "1.1.92") }()
			if tc == "cancelled" {
				f.waitFile(t, "installing")
				cancel()
			}
			if err := <-done; err == nil {
				t.Fatal("the update succeeded")
			}
			f.wantInstalled(t, "1.1.80")
			mustOK(t, p.RestartCLI(t.Context(), func() error { t.Error("quiesced"); return nil }))
			if started, stopped, _ := fc.lifecycle(); started != 1 || stopped != 0 {
				t.Errorf("CLI started %d, stopped %d times", started, stopped)
			}
		})
	}
}

// Another uam service updates the same CLI: it is told so, and disturbs nothing.
// What an update left that ended with its service goes with the next one.
func TestUpdateCLIOneAtATime(t *testing.T) {
	f := fakeNPMInstall(t, "1.1.80", "1.1.92")
	mustOK(t, os.MkdirAll(filepath.Join(f.root, "@github", stagingName+"1", "lib"), 0o755))
	fakeProbe(t, &fakeClient{})
	p, _ := cliProvider(t)
	other, _ := cliProvider(t)
	writeFile(t, filepath.Join(f.dir, "hold"), "", 0o644)
	done := make(chan error, 1)
	go func() { done <- p.UpdateCLI(t.Context(), "1.1.92") }()
	f.waitFile(t, "installing")
	if err := other.UpdateCLI(t.Context(), "1.1.92"); err == nil || !strings.Contains(err.Error(), "another UAM") {
		t.Errorf("a second update = %v", err)
	}
	mustOK(t, os.Remove(filepath.Join(f.dir, "hold")))
	mustOK(t, <-done)
	f.wantInstalled(t, "1.1.92")
	mustOK(t, other.UpdateCLI(t.Context(), "1.1.93"))
	f.wantInstalled(t, "1.1.93")
}

// A disk that cannot exchange two folders in one step gets renames.
func TestExchangeFolders(t *testing.T) {
	t.Parallel()
	for name, swap := range map[string]func(a, b string) error{"one step": exchangeFolders, "renames": exchangeByRenames} {
		dir := t.TempDir()
		a, b := filepath.Join(dir, "a"), filepath.Join(dir, "b")
		for _, at := range []string{a, b} {
			mustOK(t, os.Mkdir(at, 0o755))
			writeFile(t, filepath.Join(at, "of"), filepath.Base(at), 0o644)
		}
		mustOK(t, swap(a, b))
		if got, err := os.ReadFile(filepath.Join(b, "of")); err != nil || string(got) != "a" {
			t.Errorf("%s: b has %q, %v", name, got, err)
		}
		// Without a successor the installed one stays.
		if err := swap(filepath.Join(dir, "none"), b); err == nil {
			t.Errorf("%s: nothing took the place of b", name)
		}
		if got, err := os.ReadFile(filepath.Join(b, "of")); err != nil || string(got) != "a" {
			t.Errorf("%s: b has %q, %v after a failed exchange", name, got, err)
		}
		// Without an installed one the successor stays where it is.
		if err := swap(a, filepath.Join(dir, "none")); err == nil {
			t.Errorf("%s: a took the place of nothing", name)
		}
		if got, err := os.ReadFile(filepath.Join(a, "of")); err != nil || string(got) != "b" {
			t.Errorf("%s: a has %q, %v after a failed exchange", name, got, err)
		}
	}
}

// A release without the file that the installed command starts does not take
// the place of one that has it.
func TestReplacePackageWantsTheCommand(t *testing.T) {
	t.Parallel()
	pkg, dir := filepath.Join(t.TempDir(), "copilot"), t.TempDir()
	for _, at := range []string{pkg, stagedPackage(dir)} {
		mustOK(t, os.MkdirAll(at, 0o755))
	}
	target := filepath.Join(pkg, "npm-loader.js")
	writeFile(t, target, "", 0o755)
	err := replacePackage(cliInstall{pkg: pkg, target: target}, dir, func() error {
		t.Error("the release without the command was installed")
		return nil
	})
	if err == nil || !strings.Contains(err.Error(), "the release has no npm-loader.js") {
		t.Errorf("replacePackage = %v", err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Errorf("the installed command is gone: %v", err)
	}
}

// Without a copilot on PATH there is no version, and a package whose manifest
// does not say its programs does not miss one.
func TestCLIInstalledAndMissingPlatform(t *testing.T) {
	f := fakeNPMInstall(t, "1.1.80", "1.1.92")
	p, _ := cliProvider(t)
	if got, err := p.CLIInstalled(t.Context()); err != nil || got != "1.1.80" {
		t.Errorf("CLIInstalled = %q, %v", got, err)
	}
	mustOK(t, os.Remove(filepath.Join(f.bin, "copilot")))
	if got, err := p.CLIInstalled(t.Context()); err == nil {
		t.Errorf("CLIInstalled without a copilot = %q", got)
	}
	pkg := t.TempDir()
	for _, manifest := range []string{"", "{", `{"optionalDependencies":{"other":"1"}}`} {
		if manifest != "" {
			writeFile(t, filepath.Join(pkg, "package.json"), manifest, 0o644)
		}
		if name, missing := missingPlatform(pkg); name != "" || missing {
			t.Errorf("missingPlatform with the manifest %q = %q, %t", manifest, name, missing)
		}
	}
}

// The program is in a package of its own. Lost on the way, it comes with the
// second try; without a name for this computer's, the update ends.
func TestUpdateCLIWantsTheProgram(t *testing.T) {
	f := fakeNPMInstall(t, "1.1.80", "1.1.92")
	fakeProbe(t, &fakeClient{})
	p, _ := cliProvider(t)
	if runtime.GOOS == "linux" {
		useLdd(t, "no C library")
		writeFile(t, filepath.Join(f.dir, "refuse"), "platform E403\n", 0o644)
		if err := p.UpdateCLI(t.Context(), "1.1.92"); err == nil || !strings.Contains(err.Error(), "without its program for this computer") {
			t.Errorf("UpdateCLI on an unknown platform = %v", err)
		}
		f.wantInstalled(t, "1.1.80")
		useLdd(t, "GNU C Library")
	}
	writeFile(t, filepath.Join(f.dir, "refuse"), "lost once\n", 0o644)
	mustOK(t, p.UpdateCLI(t.Context(), "1.1.92"))
	f.wantInstalled(t, "1.1.92")
}

// With no CLI running, a start waits while the files are replaced and then
// runs the new CLI; nothing is left to restart.
func TestUpdateCLIHoldsStartsDuringTheInstall(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.1.80", "1.1.92")
	fakeProbe(t, &fakeClient{})
	p, fc := cliProvider(t)
	writeFile(t, filepath.Join(f.dir, "hold"), "", 0o644)
	done := make(chan error, 1)
	go func() { done <- p.UpdateCLI(ctx, "1.1.92") }()
	f.waitFile(t, "installing")
	short, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	_, err := p.ensureStarted(short)
	cancel()
	if err == nil || !strings.Contains(err.Error(), "wait for the Copilot CLI update") {
		t.Fatalf("start bounded by its context during the install = %v", err)
	}
	started := make(chan error, 1)
	go func() { _, err := p.ensureStarted(ctx); started <- err }()
	select {
	case err := <-started:
		t.Fatalf("a start did not wait for the install: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	mustOK(t, os.Remove(filepath.Join(f.dir, "hold")))
	if err := <-done; err != nil {
		t.Fatalf("UpdateCLI = %v", err)
	}
	if err := <-started; err != nil {
		t.Fatalf("start after the update = %v", err)
	}
	if err := p.RestartCLI(ctx, func() error { t.Fatal("quiesced"); return nil }); err != nil {
		t.Fatalf("RestartCLI = %v", err)
	}
	if started, stopped, _ := fc.lifecycle(); started != 1 || stopped != 0 {
		t.Fatalf("CLI started %d, stopped %d times", started, stopped)
	}
}

// A release the SDK refuses at the protocol handshake is never installed
// globally, and the running CLI is left alone.
func TestUpdateCLIRefusesAReleaseTheSDKCannotDrive(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.1.80", "1.1.95")
	probe := &fakeClient{startErr: errors.New("SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4. Please update your SDK or server to ensure compatibility")}
	fakeProbe(t, probe)
	p, fc := cliProvider(t)
	if _, err := p.ensureStarted(ctx); err != nil {
		t.Fatal(err)
	}
	err := p.UpdateCLI(ctx, "1.1.95")
	if !errors.Is(err, agentapi.ErrCLIIncompatible) || !strings.Contains(err.Error(), "server reports version 4") {
		t.Fatalf("UpdateCLI = %v", err)
	}
	f.wantInstalled(t, "1.1.80")
	if err := p.RestartCLI(ctx, func() error { t.Fatal("quiesced"); return nil }); err != nil {
		t.Fatalf("RestartCLI after a refused release = %v", err)
	}
	if _, stopped, _ := fc.lifecycle(); stopped != 0 {
		t.Fatal("the running CLI was stopped for a refused release")
	}
	if _, _, forced := probe.lifecycle(); forced != 1 {
		t.Fatalf("staged client force-stopped %d times", forced)
	}
}

func TestCLIReleaseFlagsAnInstallOlderThanTheMinimum(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.0.120", "1.1.95")
	p, _ := cliProvider(t)
	rel, err := p.CLIRelease(ctx)
	if err != nil || rel != (agentapi.CLIRelease{Installed: "1.0.120", Latest: "1.1.95", Newer: true, Minimum: minCLIVersion}) {
		t.Fatalf("CLIRelease = %+v, %v", rel, err)
	}
	// A newer release still older than the minimum is not offered.
	writeFile(t, filepath.Join(f.dir, "installed"), "1.0.100\n", 0o644)
	writeFile(t, filepath.Join(f.dir, "latest"), "1.0.120\n", 0o644)
	if rel, err = p.CLIRelease(ctx); err != nil || rel.Newer || rel.Minimum != minCLIVersion {
		t.Fatalf("CLIRelease with a latest below the minimum = %+v, %v", rel, err)
	}
	// A suffixed build of the minimum is not too old.
	writeFile(t, filepath.Join(f.dir, "installed"), minCLIVersion+"-1\n", 0o644)
	if rel, err = p.CLIRelease(ctx); err != nil || rel.Minimum != "" {
		t.Fatalf("CLIRelease for %s-1 = %+v, %v", minCLIVersion, rel, err)
	}
}

func TestUpdateCLIRefusesAReleaseOlderThanTheMinimum(t *testing.T) {
	f := fakeNPMInstall(t, "1.0.100", "1.0.120")
	fakeProbe(t, &fakeClient{})
	p, _ := cliProvider(t)
	if err := p.UpdateCLI(context.Background(), "1.0.120"); err == nil || !strings.Contains(err.Error(), "older than "+minCLIVersion) {
		t.Fatalf("UpdateCLI = %v", err)
	}
	if calls := f.calls(t); len(calls) != 1 || calls[0] != "" {
		t.Fatalf("npm ran for a release below the minimum: %q", calls)
	}
}

// A start the SDK refuses on protocol reads as too old when the installed CLI
// is older than the minimum, and keeps the SDK's words otherwise.
func TestStartReportsACLIOlderThanTheMinimum(t *testing.T) {
	ctx := context.Background()
	f := fakeNPMInstall(t, "1.0.112", "1.1.95")
	mismatch := errors.New("SDK protocol version mismatch: SDK supports versions 4-4, but server reports version 3. Please update your SDK or server to ensure compatibility")
	p := newWebProvider(func() (sdkClient, error) { return &fakeClient{startErr: mismatch}, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	_, err := p.ensureStarted(ctx)
	if err == nil || err.Error() != "the installed Copilot CLI 1.0.112 is too old for this uam. Update to "+minCLIVersion+" or newer in Settings" {
		t.Fatalf("ensureStarted on 1.0.112 = %v", err)
	}
	// Check reports it too, not a healthy or signed-out CLI.
	if err := p.Check(ctx); err == nil || errors.Is(err, agentapi.ErrSignedOut) || !strings.Contains(err.Error(), "is too old for this uam. Update to "+minCLIVersion+" or newer") {
		t.Fatalf("Check on 1.0.112 = %v", err)
	}
	writeFile(t, filepath.Join(f.dir, "installed"), "1.1.95\n", 0o644)
	if _, err = p.ensureStarted(ctx); err == nil || !strings.Contains(err.Error(), "start copilot CLI: SDK protocol version mismatch") {
		t.Fatalf("ensureStarted on 1.1.95 = %v", err)
	}
}

// outdatedProvider is a provider whose running CLI an update replaced.
func outdatedProvider(t *testing.T) (*webProvider, *fakeClient) {
	t.Helper()
	fakeNPMInstall(t, "1.1.80", "1.1.92")
	fakeProbe(t, &fakeClient{})
	p, fc := cliProvider(t)
	if _, err := p.ensureStarted(context.Background()); err != nil {
		t.Fatal(err)
	}
	mustOK(t, p.UpdateCLI(context.Background(), "1.1.92"))
	return p, fc
}

// A restart leaves the outdated CLI running while quiesce refuses, a
// conversation is open or a utility prompt runs on it, and is done by a
// later try; starts are not held after a refusal.
func TestRestartCLIWaitsWhileTheCLIIsBusy(t *testing.T) {
	ctx := context.Background()
	t.Run("quiesce refuses", func(t *testing.T) {
		p, fc := outdatedProvider(t)
		busy := errors.New("1 task is working")
		if err := p.RestartCLI(ctx, func() error { return busy }); !errors.Is(err, busy) {
			t.Fatalf("RestartCLI = %v", err)
		}
		short, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if c, err := p.ensureStarted(short); err != nil || c != fc {
			t.Fatalf("call after a refused restart = %v, %v", c, err)
		}
		if _, stopped, _ := fc.lifecycle(); stopped != 0 {
			t.Fatal("the running CLI was stopped while busy")
		}
		if err := p.RestartCLI(ctx, func() error { return nil }); err != nil {
			t.Fatalf("RestartCLI once idle = %v", err)
		}
		if _, stopped, _ := fc.lifecycle(); stopped != 1 {
			t.Fatal("the outdated CLI was not stopped once idle")
		}
	})
	t.Run("utility prompt running", func(t *testing.T) {
		p, fc := outdatedProvider(t)
		_, done, err := p.startUtility(ctx)
		mustOK(t, err)
		if err := p.RestartCLI(ctx, func() error { return nil }); !errors.Is(err, agentapi.ErrCLIBusy) {
			t.Fatalf("RestartCLI = %v", err)
		}
		done()
		if _, stopped, _ := fc.lifecycle(); stopped != 0 {
			t.Fatal("the CLI was stopped under a utility prompt")
		}
		if err := p.RestartCLI(ctx, func() error { return nil }); err != nil {
			t.Fatalf("RestartCLI after the prompt = %v", err)
		}
	})
	// A conversation opening while idle ones close waits for the restart and
	// lands on the new CLI rather than on the one being stopped.
	t.Run("open during the restart", func(t *testing.T) {
		p, fc := outdatedProvider(t)
		opened := make(chan error, 1)
		err := p.RestartCLI(ctx, func() error {
			go func() {
				_, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}})
				opened <- err
			}()
			select {
			case err := <-opened:
				t.Errorf("an open did not wait for the restart: %v", err)
			case <-time.After(50 * time.Millisecond):
			}
			return nil
		})
		if err != nil {
			t.Fatalf("RestartCLI = %v", err)
		}
		if err := <-opened; err != nil {
			t.Fatalf("open after the restart = %v", err)
		}
		if started, stopped, _ := fc.lifecycle(); started != 2 || stopped != 1 || p.openConversations() != 1 {
			t.Fatalf("started %d, stopped %d, open %d", started, stopped, p.openConversations())
		}
	})
}

// binaryScript is a standalone copilot: it reports its version however it
// is asked, unlike the npm loader.
const binaryScript = "#!/bin/sh\necho \"GitHub Copilot CLI %s.\"\n"

// fakeBinaryInstall places a standalone copilot, as the install script or a
// Homebrew cask does, in a temporary bin folder that alone is on PATH, so
// neither npm nor a real copilot runs. It returns the binary's path.
func fakeBinaryInstall(t *testing.T, installed string) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "bin")
	mustOK(t, os.MkdirAll(bin, 0o755))
	path := filepath.Join(bin, "copilot")
	writeFile(t, path, fmt.Sprintf(binaryScript, installed), 0o755)
	t.Setenv("PATH", bin)
	return path
}

// fakeReleases stands in for the published releases: /latest redirects to
// version's tag, whose archive for this platform holds a copilot script
// reporting version, listed in a checksum list that corrupt makes wrong.
func fakeReleases(t *testing.T, version string, corrupt bool) {
	t.Helper()
	fakeReleasesServing(t, version, corrupt, func(archive []byte) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(archive) }
	})
}

// fakeReleasesServing is fakeReleases with serve's answer for the archive.
func fakeReleasesServing(t *testing.T, version string, corrupt bool, serve func(archive []byte) http.HandlerFunc) {
	t.Helper()
	asset := releaseAsset()
	if asset == "" {
		t.Skip("no release archive for this platform")
	}
	archive := tarGz(t, "copilot", fmt.Sprintf(binaryScript, version))
	sum := sha256.Sum256(archive)
	sums := hex.EncodeToString(sum[:])
	if corrupt {
		sums = strings.Repeat("0", 64)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /releases/latest", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/releases/tag/v"+version, http.StatusFound)
	})
	mux.HandleFunc("GET /releases/download/v"+version+"/SHA256SUMS.txt", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprintf(w, "%s  copilot-other.tar.gz\n%s  %s\n", strings.Repeat("1", 64), sums, asset)
	})
	mux.HandleFunc("GET /releases/download/v"+version+"/"+asset, serve(archive))
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	old := releaseBase
	releaseBase = srv.URL + "/releases"
	t.Cleanup(func() { releaseBase = old })
}

// tarGz is a gzipped tar holding one executable file.
func tarGz(t *testing.T, name, body string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	mustOK(t, tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg}))
	if _, err := tw.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}
	mustOK(t, errors.Join(tw.Close(), gz.Close()))
	return buf.Bytes()
}

// A standalone binary reads the newest release from the published releases,
// since npm need not exist, and can be updated while its folder is writable.
func TestCLIReleaseForAStandaloneBinary(t *testing.T) {
	path := fakeBinaryInstall(t, "1.1.89")
	fakeReleases(t, "1.1.92", false)
	p, _ := cliProvider(t)
	rel, err := p.CLIRelease(context.Background())
	if err != nil || rel != (agentapi.CLIRelease{Installed: "1.1.89", Latest: "1.1.92", Newer: true}) {
		t.Fatalf("CLIRelease = %+v, %v", rel, err)
	}
	if os.Geteuid() == 0 {
		t.Skip("root writes anywhere")
	}
	mustOK(t, os.Chmod(filepath.Dir(path), 0o555))
	t.Cleanup(func() { _ = os.Chmod(filepath.Dir(path), 0o755) })
	rel, err = p.CLIRelease(context.Background())
	if err != nil || !strings.Contains(rel.Manual, "cannot write") {
		t.Fatalf("CLIRelease in a read-only folder = %+v, %v", rel, err)
	}
	if err := p.UpdateCLI(context.Background(), "1.1.92"); err == nil || !strings.Contains(err.Error(), "cannot write") {
		t.Fatalf("UpdateCLI in a read-only folder = %v", err)
	}
}

// A standalone binary is replaced in place by the release's binary once it
// passed the checksum and the SDK handshake on a staged copy; the running
// CLI keeps running until a restart stops it, and the next start runs the
// new one. Nothing is left beside it.
func TestUpdateCLIReplacesAStandaloneBinary(t *testing.T) {
	path := fakeBinaryInstall(t, "1.1.89")
	fakeReleases(t, "1.1.92", false)
	p, fc := cliProvider(t)
	probed := fakeProbe(t, &fakeClient{})
	if _, err := p.ensureStarted(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := p.UpdateCLI(context.Background(), "1.1.92"); err != nil {
		t.Fatalf("UpdateCLI: %v", err)
	}
	staged, _ := probed.Load().(string)
	if staged == "" || strings.HasPrefix(staged, filepath.Dir(path)) {
		t.Fatalf("probed %q", staged)
	}
	if _, err := os.Stat(staged); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staging folder kept: %v", err)
	}
	if v, err := cliVersion(context.Background(), path); err != nil || v != "1.1.92" {
		t.Fatalf("installed copilot reports %q, %v", v, err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm()&0o111 == 0 {
		t.Fatalf("replaced binary not executable: %v, %v", info, err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(path)); len(entries) != 1 {
		t.Fatalf("files beside copilot: %v", entries)
	}
	if started, stopped, _ := fc.lifecycle(); started != 1 || stopped != 0 {
		t.Fatalf("running client started %d, stopped %d", started, stopped)
	}
	if err := p.RestartCLI(context.Background(), func() error { return nil }); err != nil {
		t.Fatalf("RestartCLI: %v", err)
	}
	if _, err := p.ensureStarted(context.Background()); err != nil {
		t.Fatal(err)
	}
	if started, _, _ := fc.lifecycle(); started != 2 {
		t.Fatalf("starts after the update = %d", started)
	}
}

// An archive that does not match the release's checksum list is never
// unpacked, probed or installed.
func TestUpdateCLIRefusesAnArchiveWithAWrongChecksum(t *testing.T) {
	path := fakeBinaryInstall(t, "1.1.89")
	fakeReleases(t, "1.1.92", true)
	p, _ := cliProvider(t)
	probed := fakeProbe(t, &fakeClient{})
	err := p.UpdateCLI(context.Background(), "1.1.92")
	if err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("UpdateCLI = %v", err)
	}
	if probed.Load() != nil {
		t.Fatal("probed a rejected archive")
	}
	if v, _ := cliVersion(context.Background(), path); v != "1.1.89" {
		t.Fatalf("installed copilot changed to %q", v)
	}
}

// A binary replaced since the running CLI started, as npm or the install
// script do outside uam, marks the CLI outdated, so RestartCLI restarts it;
// an unchanged or unreadable binary does not.
func TestCLIOutdatedFollowsTheBinaryOnDisk(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	bin := filepath.Join(t.TempDir(), "copilot")
	writeFile(t, bin, "1.1.95", 0o755)
	var readErr error
	p := newWebProvider(func() (sdkClient, error) { return &fakeClient{}, nil }, time.Hour)
	p.installedCLI = func() (string, os.FileInfo, error) {
		if readErr != nil {
			return "", nil, readErr
		}
		info, err := os.Stat(bin)
		return bin, info, err
	}
	if p.CLIOutdated() {
		t.Fatal("outdated with no CLI running")
	}
	if _, err := p.ensureStarted(ctx); err != nil {
		t.Fatal(err)
	}
	if p.CLIOutdated() {
		t.Fatal("outdated with the binary unchanged")
	}
	writeFile(t, bin+".new", "1.1.96", 0o755)
	mustOK(t, os.Rename(bin+".new", bin))
	readErr = errors.New("mid-install")
	if p.CLIOutdated() {
		t.Fatal("an unreadable binary taken for a new release")
	}
	readErr = nil
	if !p.CLIOutdated() {
		t.Fatal("replaced binary not noticed")
	}
	mustOK(t, p.RestartCLI(ctx, func() error { return nil }))
	if _, err := p.ensureStarted(ctx); err != nil {
		t.Fatal(err)
	}
	if p.CLIOutdated() {
		t.Fatal("outdated after restarting onto the new binary")
	}
}

func TestReplaceBinaryIgnoresStaleStagingFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	staged, target := filepath.Join(dir, "staged"), filepath.Join(dir, "copilot")
	stale := filepath.Join(dir, ".copilot-uam-update")
	mustOK(t, os.WriteFile(staged, []byte("new"), 0o600))
	mustOK(t, os.WriteFile(stale, []byte("old"), 0o600))
	mustOK(t, replaceBinary(staged, target))
	st, err := os.Stat(target)
	mustOK(t, err)
	if st.Mode().Perm()&0o100 == 0 {
		t.Fatalf("installed CLI is not executable: %v", st.Mode())
	}
	data, err := os.ReadFile(stale)
	if err != nil || string(data) != "old" {
		t.Fatalf("stale staging file changed: %q, %v", data, err)
	}
}

// A replaced CLI is on disk before the update counts as done.
func TestReplaceBinarySyncsItsFolder(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root opens every folder")
	}
	staged, dir := filepath.Join(t.TempDir(), "staged"), t.TempDir()
	mustOK(t, os.WriteFile(staged, []byte("new"), 0o600))
	mustOK(t, os.Chmod(dir, 0o300)) // files can be made, the folder not opened
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	if err := replaceBinary(staged, filepath.Join(dir, "copilot")); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("replaceBinary = %v, want the folder's sync to fail", err)
	}
}

// A release the package source refuses, or that does not arrive, fails with
// its cause and a sentence for the owner, not npm's log. That goes for the
// platform package too: npm leaves it out and reports success. The installed
// CLI stays.
func TestUpdateCLISaysWhyNPMCouldNotDownload(t *testing.T) {
	for refuse, want := range map[string][2]string{
		"main E403":               {agentapi.CLIRefused, "does not give out this version yet"},
		"main E404":               {agentapi.CLIRefused, "does not give out this version yet"},
		"main ETARGET":            {agentapi.CLIRefused, "does not give out this version yet"},
		"main ECONNRESET":         {agentapi.CLINetwork, "connection to the package source failed"},
		"main E502":               {agentapi.CLINetwork, "connection to the package source failed"},
		"main ERR_SOCKET_TIMEOUT": {agentapi.CLITime, "did not answer in time"},
		"platform EIDLETIMEOUT":   {agentapi.CLITime, "did not answer in time"},
		"main ENOSPC":             {agentapi.CLIRoomOrRights, ""},
		"main EINTEGRITY":         {agentapi.CLIOther, ""},
		"platform E403":           {agentapi.CLIRefused, "does not give out this version yet"},
		"platform ETARGET":        {agentapi.CLIRefused, "does not give out this version yet"},
		"platform ECONNRESET":     {agentapi.CLINetwork, "connection to the package source failed"},
	} {
		t.Run(refuse, func(t *testing.T) {
			f := fakeNPMInstall(t, "1.1.89", "1.1.92")
			writeFile(t, filepath.Join(f.dir, "refuse"), refuse+"\n", 0o644)
			p, _ := cliProvider(t)
			probed := fakeProbe(t, &fakeClient{})
			failed := updateError(t, p.UpdateCLI(context.Background(), "1.1.92"))
			if failed.Cause != want[0] || (want[1] == "") != (failed.Text == "") || !strings.Contains(failed.Text, want[1]) || strings.Contains(failed.Text, "host.example") {
				t.Errorf("failure = %+v", failed)
			}
			if probed.Load() != nil {
				t.Error("went on with a release that did not arrive")
			}
			f.wantInstalled(t, "1.1.89")
		})
	}
}

func updateError(t *testing.T, err error) *agentapi.CLIUpdateError {
	t.Helper()
	var failed *agentapi.CLIUpdateError
	if !errors.As(err, &failed) {
		t.Fatalf("UpdateCLI = %v, want a CLIUpdateError", err)
	}
	return failed
}

// npm is offered the version its source gives out: not a latest one that it
// names and refuses. An npm that does not say leaves the latest one.
func TestCLIReleaseOffersWhatTheSourceGivesOut(t *testing.T) {
	for _, tc := range []struct{ name, offered, refuse, want string }{
		{"held back", "1.1.90", "", "1.1.90"},
		{"held back, says npm 10", "1.1.90", "", "1.1.90"},
		{"latest is not listed", "1.1.90", "view E404", "1.1.90"},
		{"npm does not say", "", "", "1.1.92"},
		{"nothing newer", "1.1.89", "", "1.1.89"},
		{"no answer to the question", "", "offer ECONNRESET", "1.1.92"},
		{"npm is silent", "", "quiet npmrc", "1.1.92"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := fakeNPMInstall(t, "1.1.89", "1.1.92")
			if tc.offered != "" {
				writeFile(t, filepath.Join(f.dir, "offered"), tc.offered+"\n", 0o644)
			}
			if tc.refuse != "" {
				writeFile(t, filepath.Join(f.dir, "refuse"), tc.refuse+"\n", 0o644)
			}
			if strings.HasSuffix(tc.name, "npm 10") {
				writeFile(t, filepath.Join(f.dir, "npm10"), "", 0o644)
			}
			p, _ := cliProvider(t)
			rel, err := p.CLIRelease(context.Background())
			if err != nil || rel.Latest != tc.want || rel.Newer != (tc.want != "1.1.89") {
				t.Fatalf("CLIRelease = %+v, %v; want %s", rel, err, tc.want)
			}
		})
	}
	for _, refuse := range []string{"view ECONNRESET", "offer ETARGET"} {
		f := fakeNPMInstall(t, "1.1.89", "1.1.92")
		writeFile(t, filepath.Join(f.dir, "refuse"), refuse+"\n", 0o644)
		p, _ := cliProvider(t)
		if _, err := p.CLIRelease(context.Background()); err == nil || !strings.Contains(err.Error(), strings.Fields(refuse)[1]) {
			t.Errorf("CLIRelease with %s = %v", refuse, err)
		}
	}
}

// The archive of a standalone CLI: refused, broken off and standing still each
// have their cause; one that is slow and moves arrives.
func TestUpdateCLISaysWhyTheArchiveDidNotArrive(t *testing.T) {
	old := cliStallTimeout
	cliStallTimeout = 400 * time.Millisecond
	t.Cleanup(func() { cliStallTimeout = old })
	status := func(code int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(code) }
	}
	for _, tc := range []struct {
		name, cause string
		serve       func(archive []byte) http.HandlerFunc
	}{
		{"403", agentapi.CLIRefused, func([]byte) http.HandlerFunc { return status(http.StatusForbidden) }},
		{"404", agentapi.CLIRefused, func([]byte) http.HandlerFunc { return status(http.StatusNotFound) }},
		{"502", agentapi.CLINetwork, func([]byte) http.HandlerFunc { return status(http.StatusBadGateway) }},
		{"broken off", agentapi.CLINetwork, func(archive []byte) http.HandlerFunc {
			return func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Length", fmt.Sprint(len(archive)))
				_, _ = w.Write(archive[:len(archive)/2])
				panic(http.ErrAbortHandler)
			}
		}},
		{"stands still", agentapi.CLITime, func(archive []byte) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Length", fmt.Sprint(len(archive)))
				_, _ = w.Write(archive[:len(archive)/2])
				_ = http.NewResponseController(w).Flush()
				<-r.Context().Done()
			}
		}},
		{"never starts", agentapi.CLITime, func([]byte) http.HandlerFunc {
			return func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }
		}},
		{"slow and moving", "", func(archive []byte) http.HandlerFunc {
			return func(w http.ResponseWriter, _ *http.Request) {
				for part := range slices.Chunk(archive, len(archive)/9+1) {
					time.Sleep(100 * time.Millisecond)
					_, _ = w.Write(part)
					_ = http.NewResponseController(w).Flush()
				}
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := fakeBinaryInstall(t, "1.1.89")
			fakeReleasesServing(t, "1.1.92", false, tc.serve)
			p, _ := cliProvider(t)
			fakeProbe(t, &fakeClient{})
			err := p.UpdateCLI(context.Background(), "1.1.92")
			want := "1.1.89"
			if tc.cause == "" {
				want = "1.1.92"
				mustOK(t, err)
			} else if failed := updateError(t, err); failed.Cause != tc.cause || !strings.Contains(failed.Text, "The installed version stays in use.") {
				t.Errorf("failure = %+v", failed)
			}
			if v, err := cliVersion(context.Background(), path); err != nil || v != want {
				t.Errorf("installed copilot reports %q, %v; want %s", v, err, want)
			}
		})
	}
}

// What fails after the download names its cause and keeps its own words.
func TestUpdateFailureCause(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]string{
		"npm error code FETCH_ERROR npm error network timeout at: http://127.0.0.1/": agentapi.CLITime,
		"npm error code FETCH_ERROR npm error request failed":                        agentapi.CLINetwork,
		"npm ERR! code E404 npm ERR! 404 Not Found":                                  agentapi.CLIRefused,
	} {
		if got := updateCause(errors.New(text)); got != want {
			t.Errorf("updateCause(%q) = %s, want %s", text, got, want)
		}
	}
	for want, err := range map[string]error{
		agentapi.CLIRoomOrRights: &fs.PathError{Op: "write", Path: "/x", Err: syscall.ENOSPC},
		agentapi.CLIIncompatible: fmt.Errorf("%w: protocol", agentapi.ErrCLIIncompatible),
		agentapi.CLITime:         fmt.Errorf("start: %w", context.DeadlineExceeded),
		agentapi.CLIOther:        context.Canceled,
	} {
		var failed *agentapi.CLIUpdateError
		if got := updateFailure(err, false); !errors.As(got, &failed) || failed.Cause != want || failed.Text != "" || !errors.Is(got, err) {
			t.Errorf("updateFailure(%v) = %+v, want %s", err, failed, want)
		}
	}
	if updateFailure(nil, true) != nil {
		t.Error("no error is a failure")
	}
}
