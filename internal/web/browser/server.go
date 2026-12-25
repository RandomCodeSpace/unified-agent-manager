package browser

// The Chrome that UAM runs on its own server: one program for all Threads, with
// a browser context, so sign-ins and storage, for each. The steps, the text of a
// page and the life of a connection are those of the owner's browser.

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	cdpbrowser "github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/remote"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	startTimeout   = 20 * time.Second
	versionTimeout = 3 * time.Second
	// tabRest is how long a Thread's tabs stay without a call, and chromeRest how
	// long Chrome runs without one; cliRest while playwright-cli has a tab.
	tabRest    = 30 * time.Minute
	chromeRest = 10 * time.Minute
	cliRest    = time.Hour
	// maxOutput is how much of what Chrome says at its start is kept.
	maxOutput = 16 << 10
)

var (
	errServerOff = feature.Errorf(http.StatusConflict, "The browser on the server is turned off in Settings")
	errClosed    = errors.New("the owner closed the browser on the server. The next call starts it again, without your tabs and sign-ins")
	errRested    = errors.New("the browser on the server was not used, so it was closed. The next call starts it again")
	errNewStart  = errors.New("the owner changed how the browser on the server starts, so it was closed. The next call starts it again, without your tabs and sign-ins")
	errNoChrome  = errors.New("there is no Chrome or Chromium on this server. Tell the owner that Settings, My browser, says what to do, and continue without it")
	errNoSandbox = errors.New("chrome cannot make its sandbox on this server, so it did not start. Tell the owner that Settings, My browser, says what to do, and continue without it")
)

// server is the program behind a Feature that does not use the owner's browser.
type server struct {
	// dir is the profile. It is empty at each start.
	dir string
	// find gives the program.
	find func() string
	// noSandbox is the owner's setting for a server on which Chrome cannot make its
	// sandbox.
	noSandbox func() bool
	// running is held while a Chrome uses dir.
	running sync.Mutex

	// tabRest, chromeRest and cliRest are what the tests shorten.
	tabRest, chromeRest, cliRest time.Duration

	// Feature.mu guards the rest. problem is why the last start failed, and used
	// the end of the last call.
	problem error
	used    time.Time
	calls   int

	versionMu sync.Mutex
	version   version
}

// version is what the program at path said of itself.
type version struct {
	path, text string
	mod        time.Time
}

// NewServer builds the feature that runs a Chrome on this server, with its
// profile in dir.
func NewServer(core Core, dir string) *Feature {
	f := New(core)
	f.on, f.show, f.off = core.ServerBrowserOn, core.SetServerBrowser, errServerOff
	f.server = &server{dir: dir, find: findChrome, tabRest: tabRest, chromeRest: chromeRest, cliRest: cliRest, noSandbox: core.ServerBrowserNoSandbox}
	return f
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

// output keeps the start of what Chrome says, which has its error.
type output struct {
	mu   sync.Mutex
	text bytes.Buffer
}

func (o *output) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.text.Write(p[:min(len(p), maxOutput-o.text.Len())])
	return len(p), nil
}

func (o *output) String() string { o.mu.Lock(); defer o.mu.Unlock(); return o.text.String() }

// open starts Chrome. chromedp ends the program with the connection, and Linux
// ends it when UAM is killed.
func (s *server) open(ctx context.Context) (*link, error) {
	program := s.find()
	if program == "" {
		return nil, errNoChrome
	}
	s.running.Lock()
	clean := func() {
		// The last processes of Chrome can still write for a moment, and make the
		// folder again. So it must stay away for some looks.
		for gone, looks := 0, 0; gone < 5 && looks < 100; looks++ {
			if _, err := os.Lstat(s.dir); errors.Is(err, os.ErrNotExist) {
				gone++
			} else {
				gone = 0
				_ = os.RemoveAll(s.dir)
			}
			time.Sleep(20 * time.Millisecond)
		}
		s.running.Unlock()
	}
	if err := errors.Join(os.RemoveAll(s.dir), os.MkdirAll(s.dir, 0o700)); err != nil { // one that a crash left
		clean()
		return nil, fmt.Errorf("the folder of the browser cannot be made: %w", err)
	}
	said := &output{}
	l, err := open(ctx, startTimeout, func(ctx context.Context) (context.Context, context.CancelFunc) {
		return chromedp.NewExecAllocator(ctx, slices.Concat(chromedp.DefaultExecAllocatorOptions[:], []chromedp.ExecAllocatorOption{
			chromedp.ExecPath(program), chromedp.UserDataDir(s.dir), chromedp.WindowSize(1280, 900), remote.WebSocket, chromedp.CombinedOutput(said),
			chromedp.Flag("remote-debugging-port", "0"), chromedp.Flag("disable-component-update", true),
			// Always given: without it, chromedp turns the sandbox off for root.
			chromedp.Flag("no-sandbox", s.noSandbox()),
			chromedp.NoInheritEnv, chromedp.Env(feature.Environ()...),
		})...)
	})
	if err != nil {
		clean()
		switch text := said.String(); {
		case context.Cause(ctx) != nil:
			return nil, context.Cause(ctx)
		case strings.Contains(text, "sandbox"):
			return nil, errNoSandbox
		default:
			first, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
			return nil, fmt.Errorf("chrome did not start on this server: %s", cmp.Or(clip(first, 300), "it gave no answer"))
		}
	}
	end := l.cancel
	l.cancel = sync.OnceFunc(func() { end(); clean() })
	return l, nil
}

// start gives the running Chrome, or starts it.
func (f *Feature) start(ctx, gen context.Context) (*link, error) {
	l, d, err := f.connect(gen, "", 0)
	if err != nil || l != nil {
		return l, err
	}
	select {
	case <-d.done:
		return d.l, d.err
	case <-ctx.Done():
		return nil, context.Cause(ctx)
	}
}

// ownContext is the browser context of the Thread, made with its first tab.
func (r *run) ownContext(ctx context.Context) (cdp.BrowserContextID, error) {
	if r.f.server == nil {
		return "", nil
	}
	r.f.mu.Lock()
	id := r.t.context
	r.f.mu.Unlock()
	if id != "" {
		return id, nil
	}
	made, err := chromedp.CallBrowser(ctx, target.CreateBrowserContext, target.CreateBrowserContextParams{DisposeOnDetach: new(true)})
	if err != nil {
		return "", err
	}
	// A page must not put files on the server.
	_, err = chromedp.CallBrowser(ctx, cdpbrowser.SetDownloadBehavior, cdpbrowser.SetDownloadBehaviorParams{Behavior: cdpbrowser.SetDownloadBehaviorBehaviorDeny, BrowserContextID: made.BrowserContextID})
	r.f.mu.Lock()
	// A call that ended meanwhile leaves the place to the next one.
	if err == nil && r.f.link == r.l && r.f.threads[r.t.id] == r.t && r.ctx.Err() == nil {
		r.t.context = made.BrowserContextID
		r.f.mu.Unlock()
		return made.BrowserContextID, nil
	}
	r.f.mu.Unlock()
	dispose(r.l, made.BrowserContextID)
	return "", cmp.Or(err, errLost)
}

func dispose(l *link, id cdp.BrowserContextID) {
	ctx, cancel := context.WithTimeout(l.root, endWait)
	defer cancel()
	_, _ = chromedp.CallBrowser(ctx, target.DisposeBrowserContext, target.DisposeBrowserContextParams{BrowserContextID: id})
}

// drop closes the tabs of t with all that they stored. The caller holds t.turn,
// so no call of the Thread runs; the next one says that the tab was closed.
func (f *Feature) drop(l *link, t *thread) {
	f.mu.Lock()
	id := t.context
	t.context, t.own = "", nil
	t.end(errNoTab)
	if f.threads[t.id] == t {
		f.show(t.id, "", "")
	}
	f.mu.Unlock()
	if id != "" {
		dispose(l, id)
	}
}

// unused gives a Thread whose tabs were not used for a long time, with its turn,
// or nil.
func (f *Feature) unused() *thread {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, t := range f.threads {
		if t.context == "" {
			continue
		}
		select {
		case t.turn <- struct{}{}:
			if time.Since(t.used) > f.server.tabRest {
				return t
			}
			<-t.turn
		default: // a call has it
		}
	}
	return nil
}

// rest closes what nobody used for a long time: the tabs of a Thread, and Chrome
// itself. It reports whether Chrome ended.
func (f *Feature) rest(l *link) bool {
	for t := f.unused(); t != nil; t = f.unused() {
		f.drop(l, t)
		<-t.turn
	}
	pages := tabsOf(l)
	f.mu.Lock()
	limit := f.server.chromeRest
	for _, p := range pages {
		if !f.ofThreadLocked(p.BrowserContextID) {
			limit = f.server.cliRest
		}
	}
	if f.link != l || f.server.calls > 0 || time.Since(f.server.used) < limit {
		f.mu.Unlock()
		return false
	}
	closeAll := f.endLocked(errRested)
	f.mu.Unlock()
	closeAll()
	return true
}

// ofThreadLocked reports whether the browser context id is that of a Thread. The
// caller holds mu.
func (f *Feature) ofThreadLocked(id cdp.BrowserContextID) bool {
	for _, t := range f.threads {
		if t.context == id {
			return true
		}
	}
	return false
}

// cli answers how playwright-cli works in this Chrome. The name of the session is
// that of the Thread: two Threads in one folder would share one without a name.
func (r *run) cli() error {
	if r.f.server == nil {
		return errors.New("cli works only with the browser on the server")
	}
	port, err := r.f.server.port()
	if err != nil {
		return err
	}
	r.f.count("browser_cli")
	r.quietly = true
	r.extra += fmt.Sprintf("Put this before each `playwright-cli` in the shell:\n"+
		"PLAYWRIGHT_CLI_SESSION=uam-%s PLAYWRIGHT_MCP_CDP_ENDPOINT=http://%s PLAYWRIGHT_MCP_ISOLATED=true\n"+
		"It works in the same Chrome, with a tab and sign-ins of its own. Start with `open`, and use `close` at the end. If the port does not answer, use this step again.\n",
		r.t.id[:min(8, len(r.t.id))], address(port))
	return nil
}

// port is the debugging port, which Chrome writes in its profile.
func (s *server) port() (int, error) {
	for until := time.Now().Add(probeTimeout); ; time.Sleep(quietStep / 4) {
		text, err := os.ReadFile(filepath.Join(s.dir, "DevToolsActivePort")) // #nosec G304 -- the profile that UAM made.
		line, _, _ := strings.Cut(string(text), "\n")
		if port, bad := strconv.Atoi(line); err == nil && bad == nil {
			return port, nil
		}
		if time.Now().After(until) {
			return 0, errors.New("chrome does not say its port")
		}
	}
}

// serverStatus is what Settings shows of the browser on the server.
type serverStatus struct {
	// Program is the path of the Chrome that UAM uses, omitted for none, and
	// Version its name and version.
	Program string `json:"program,omitempty"`
	Version string `json:"version,omitempty"`
	Runs    bool   `json:"runs"`
	// Tabs are those of the Threads and of playwright-cli.
	Tabs int `json:"tabs"`
	// Problem is sandbox or start when the last start failed, and Detail what
	// Chrome said.
	Problem string `json:"problem,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// What the last start of Chrome failed on.
const (
	problemSandbox = "sandbox"
	problemStart   = "start"
)

var chromeVersion = regexp.MustCompile(`(Chrome|Chromium)\D*(\d+)`)

// versionOf is "Chrome 149" for the program at path. No lock is held while the
// program runs.
func (s *server) versionOf(ctx context.Context, path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	s.versionMu.Lock()
	known := s.version
	s.versionMu.Unlock()
	if known.path == path && known.mod.Equal(info.ModTime()) {
		return known.text
	}
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version") // #nosec G204 -- the Chrome that find found.
	cmd.Env, cmd.WaitDelay = feature.Environ(), 100*time.Millisecond
	text, _ := cmd.Output() // it can answer, and leave a process behind
	m := chromeVersion.FindSubmatch(text)
	if m == nil {
		return ""
	}
	now := version{path: path, mod: info.ModTime(), text: string(m[1]) + " " + string(m[2])}
	s.versionMu.Lock()
	defer s.versionMu.Unlock()
	s.version = now
	return now.text
}

func (f *Feature) handleServerStatus(w http.ResponseWriter, r *http.Request) {
	s := serverStatus{Program: f.server.find()}
	if s.Program != "" {
		s.Version = f.server.versionOf(r.Context(), s.Program)
	}
	f.mu.Lock()
	l, problem := f.link, f.server.problem
	f.mu.Unlock()
	switch {
	case l != nil:
		s.Runs, s.Tabs = true, len(tabsOf(l))
	case errors.Is(problem, errNoSandbox):
		s.Problem = problemSandbox
	case problem != nil && s.Program != "":
		s.Problem, s.Detail = problemStart, short(problem)
	}
	feature.WriteJSON(w, http.StatusOK, s)
}

// tabsOf are the pages in all browser contexts but the first, which has the empty
// page that Chrome starts with: those of the Threads and of playwright-cli.
func tabsOf(l *link) []*target.Info {
	ctx, cancel := context.WithTimeout(l.root, probeTimeout)
	defer cancel()
	made, err := chromedp.CallBrowser(ctx, target.GetBrowserContexts, cdp.Empty{})
	if err != nil {
		return nil
	}
	all, _ := chromedp.Targets(ctx)
	return slices.DeleteFunc(all, func(i *target.Info) bool {
		return i == nil || i.Type != "page" || !slices.Contains(made.BrowserContextIDs, i.BrowserContextID)
	})
}

func (f *Feature) handleClose(w http.ResponseWriter, _ *http.Request) {
	f.disconnect(errClosed)
	w.WriteHeader(http.StatusNoContent)
}
