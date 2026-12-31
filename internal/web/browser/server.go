package browser

// The Chrome that UAM runs on its own server: one program for all Threads. Each
// session has a tab, sign-ins and storage of its own in it. It runs while there is
// a session.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const startTimeout = 20 * time.Second

var (
	errNoChrome  = errors.New("there is no Chrome or Chromium on this server. Tell the owner that Settings → Browser and computer says what to do, and continue without it")
	errNoSandbox = errors.New("chrome cannot make its sandbox on this server, so it did not start. Tell the owner that Settings → Browser and computer says what to do, and continue without it")
	errExited    = errors.New("it ended at once")
)

// chrome is one run of Chrome. ready is closed once it has its port, or err, and
// gone once its processes and its profile are.
type chrome struct {
	stop        context.CancelFunc
	ready, gone chan struct{}
	port        int
	path        string // of the address where it takes a connection
	err         error
}

// openTab gives the session that open makes its part of the Chrome on this server.
func (f *Feature) openTab(ctx context.Context, open func(context.Context, []string, ...string) error) error {
	f.mu.Lock()
	c := f.chrome
	if c == nil {
		run, stop := context.WithCancel(context.Background())
		c = &chrome{stop: stop, ready: make(chan struct{}), gone: make(chan struct{})}
		f.chrome = c
		f.work.Go(func() { f.runChrome(run, c) })
	}
	f.mu.Unlock()
	select {
	case <-c.ready:
	case <-ctx.Done():
		return context.Cause(ctx)
	}
	if c.err != nil {
		return c.err
	}
	bound, end := context.WithTimeout(ctx, connectTimeout)
	defer end()
	// The full address: playwright-cli would ask an http one for it, through the
	// proxy of the server.
	err := open(bound, []string{"PLAYWRIGHT_MCP_CDP_ENDPOINT=ws://" + address(c.port) + c.path, "PLAYWRIGHT_MCP_ISOLATED=true"},
		"open", fmt.Sprintf("--idle-timeout=%d", f.serverRest.Milliseconds()))
	if err != nil && ctx.Err() == nil {
		return fmt.Errorf("the browser on the server made no tab: %s", clip(err.Error(), 300))
	}
	return err
}

// runChrome starts Chrome for c and waits for its end.
func (f *Feature) runChrome(ctx context.Context, c *chrome) {
	defer close(c.gone)
	defer c.stop()
	defer log.Recover("browser on the server", &f.mu)
	runtime.LockOSThread() // Linux ends Chrome with the thread that starts it (endWithUs)
	defer runtime.UnlockOSThread()
	end, err := func() (func(), error) {
		program := f.findChrome()
		if program == "" {
			return nil, errNoChrome
		}
		profile, err := os.MkdirTemp(f.dir, "chrome-")
		if err != nil {
			return nil, fmt.Errorf("the folder of the browser cannot be made: %w", err)
		}
		return c.start(ctx, program, profile, f.core.ServerBrowserNoSandbox())
	}()
	f.mu.Lock()
	if ctx.Err() == nil {
		f.problem = err
	}
	if err != nil && f.chrome == c {
		f.chrome = nil
	}
	c.err = err
	f.mu.Unlock()
	close(c.ready)
	if err != nil {
		log.Warn("browser on the server not started", "error", err)
		return
	}
	end()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.chrome == c { // it ended by itself
		f.chrome = nil
	}
}

// start gives a Chrome that has its port. end waits until its processes and its
// profile are gone, which the end of ctx starts.
func (c *chrome) start(ctx context.Context, program, profile string, noSandbox bool) (end func(), err error) {
	run, kill := context.WithCancel(ctx)
	cmd := exec.CommandContext(run, program, slices.Concat([]string{
		"--headless", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-startup-window", "--window-size=1280,900",
		"--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-component-update", "--disable-background-networking",
		"--disable-sync", "--disable-breakpad", "--disable-dev-shm-usage", "--password-store=basic",
		// Each Thread has a tab, and only one of them is in front.
		"--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
	}, map[bool][]string{true: {"--no-sandbox"}}[noSandbox])...) // #nosec G204 -- the Chrome that findChrome found.
	said := &feature.Tail{Limit: maxSaid}
	cmd.Env, cmd.Stdout, cmd.Stderr = feature.Environ(), said, said
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	endWithUs(cmd.SysProcAttr)
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Start(); err != nil {
		kill()
		return nil, errors.Join(fmt.Errorf("chrome did not start on this server: %w", err), os.RemoveAll(profile))
	}
	ended := make(chan struct{})
	go func() { defer close(ended); _ = cmd.Wait() }()
	end = func() {
		<-ended
		kill()
		// Its helpers can write in the profile for a moment longer.
		for range 100 {
			if errors.Is(syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL), syscall.ESRCH) {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := os.RemoveAll(profile); err != nil {
			log.Warn("profile of the browser on the server not removed", "error", err)
		}
	}
	if c.port, c.path, err = portIn(ctx, profile, ended); err == nil {
		return end, nil
	}
	kill()
	end()
	switch text := said.String(); {
	case strings.Contains(text, "sandbox"):
		return nil, errNoSandbox
	default:
		return nil, fmt.Errorf("chrome did not start on this server: %s", cmp.Or(clip(text, 300), err.Error()))
	}
}

// portIn reads the port and the path that Chrome writes in its profile.
func portIn(ctx context.Context, profile string, ended <-chan struct{}) (port int, path string, err error) {
	ctx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	for {
		text, err := os.ReadFile(filepath.Join(profile, "DevToolsActivePort")) // #nosec G304 -- the profile that UAM made.
		line, path, _ := strings.Cut(string(text), "\n")
		if port, bad := strconv.Atoi(line); err == nil && bad == nil && ownPath.MatchString(path) {
			return port, path, nil
		}
		select {
		case <-time.After(20 * time.Millisecond):
		case <-ended:
			return 0, "", errExited
		case <-ctx.Done():
			return 0, "", errors.New("it gave no answer")
		}
	}
}

// findChrome is Chrome or Chromium on PATH, else the newest one that Playwright
// has downloaded; "" for none.
func findChrome() string {
	for _, name := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	var found []string
	for _, program := range []string{"chromium-*/chrome-*/chrome", "chromium_headless_shell-*/chrome-*/headless_shell", "chromium_headless_shell-*/chrome-*/chrome-headless-shell"} {
		some, _ := filepath.Glob(filepath.Join(cache, "ms-playwright", program))
		found = append(found, some...)
	}
	if len(found) == 0 {
		return ""
	}
	number := func(path string) int {
		_, n, _ := strings.Cut(filepath.Base(filepath.Dir(filepath.Dir(path))), "-")
		i, _ := strconv.Atoi(n)
		return i
	}
	return slices.MaxFunc(found, func(a, b string) int { return cmp.Compare(number(a), number(b)) })
}

var chromeVersion = regexp.MustCompile(`(Chrome|Chromium)\D*(\d+)`)

// chromeVersionOf is "Chrome 149" for the program at path.
func (f *Feature) chromeVersionOf(path string) string {
	text, _ := f.versions.of(path)
	if m := chromeVersion.FindStringSubmatch(text); m != nil {
		return m[1] + " " + m[2]
	}
	return ""
}
