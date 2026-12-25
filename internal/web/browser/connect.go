package browser

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	cdpbrowser "github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/remote"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// UAM has one connection to the owner's browser, and each Thread a tab in it:
// the browser asks "Allow remote debugging?" for each connection. A dial that
// UAM gives up leaves its question on the owner's screen, and the next question
// waits behind it. So there is one dial at a time, all callers wait for it, and
// it waits as long as a person needs.
const (
	probeTimeout  = 2 * time.Second
	allowTimeout  = 3 * time.Minute
	heartbeat     = 30 * time.Second
	heartbeatWait = 10 * time.Second
)

// askPath is where a browser takes a connection that asks its owner for each.
const askPath = "/devtools/browser"

// The states of the forwarded port.
const (
	portReady    = "ready"
	portClosed   = "closed"    // nothing listens on this server
	portNoAnswer = "no_answer" // the forwarding is there, the browser is not
	portOther    = "other"     // no browser
)

// The states of the permission in the browser.
const (
	permissionUnknown = "unknown"
	permissionWaiting = "waiting" // the browser asks the owner now
	permissionAllowed = "allowed"
	permissionRefused = "refused"
	permissionTimeout = "timeout"
	permissionFailed  = "failed"
)

var (
	errOff         = feature.Errorf(http.StatusConflict, "My browser is turned off in Settings")
	errRefused     = errors.New("the owner refused the connection in the browser. Do not ask again: continue without the browser")
	errWithout     = errors.New("the owner chose to continue without the browser. Do not ask for it again: go on without it, and say what you could not do")
	errNoAllow     = errors.New("nobody pressed Allow within 3 minutes, or the browser did not answer. Continue without the browser, and say what you could not do")
	errConnectFail = errors.New("the browser did not accept the connection")
	errStaysCut    = errors.New("the owner disconnected the browser. Only the owner can connect it again, in Settings, My browser. Continue without the browser")
	errLost        = errors.New("the connection to the browser ended. The next call connects again")
	errCut         = errors.New("the owner disconnected the browser. Do not connect again unless the owner asks for it")
)

// link is one connection. root is the context of chromedp that all tabs come
// from; it has no tab of its own.
type link struct {
	root          context.Context
	cancel        context.CancelFunc
	name, version string
}

// dial is the one attempt to connect. l or err are there once done is closed.
type dial struct {
	cancel context.CancelCauseFunc
	done   chan struct{}
	l      *link
	err    error
}

// probe looks at the port: one TCP connection and one GET. It never makes the
// browser ask. path is where the browser takes a connection.
func (f *Feature) probe(ctx context.Context, port int) (state, path string) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+address(port)+"/json/version", nil)
	if err != nil {
		return portOther, ""
	}
	client := http.Client{
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Do(req)
	if errors.Is(err, syscall.ECONNREFUSED) {
		return portClosed, ""
	}
	if err != nil {
		return portNoAnswer, ""
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	switch {
	case err != nil:
		return portNoAnswer, ""
	case res.StatusCode == http.StatusNotFound && len(body) == 0:
		// The browser's own switch: no path answers, and the owner is asked.
		return portReady, askPath
	case res.StatusCode == http.StatusOK:
		// Started with --remote-debugging-port. The address in it is the one on
		// the owner's computer, so only its path counts.
		var v struct {
			URL string `json:"webSocketDebuggerUrl"`
		}
		if json.Unmarshal(body, &v) == nil {
			if u, err := url.Parse(v.URL); err == nil && strings.HasPrefix(u.Path, "/devtools/browser") {
				return portReady, u.Path
			}
		}
	}
	return portOther, ""
}

func address(port int) string { return net.JoinHostPort("127.0.0.1", strconv.Itoa(port)) }

// connect gives the connection, or starts the one dial for all callers of the
// generation gen.
func (f *Feature) connect(gen context.Context, path string, port int) (*link, *dial, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case gen.Err() != nil:
		return nil, nil, context.Cause(gen)
	case f.stopped:
		return nil, nil, feature.ErrShuttingDown
	case !f.on() || f.server == nil && f.core.BrowserPort() != port:
		return nil, nil, f.off
	case f.link != nil:
		return f.link, nil, nil
	case f.dial != nil:
		return nil, f.dial, nil
	case f.cut && path != askPath:
		return nil, nil, errStaysCut
	}
	ctx, cancel := context.WithCancelCause(context.Background())
	d := &dial{cancel: cancel, done: make(chan struct{})}
	f.dial, f.permission = d, permissionWaiting
	f.work.Go(func() {
		defer log.Recover("browser connection")
		f.run(ctx, d, func() (*link, error) {
			if f.server != nil {
				return f.server.open(ctx)
			}
			return open(ctx, f.allow, func(ctx context.Context) (context.Context, context.CancelFunc) {
				return remote.NewAllocator(ctx, "ws://"+address(port)+path, remote.WithDialTimeout(f.allow))
			})
		})
	})
	return nil, d, nil
}

// run makes d's connection and keeps it until it ends.
func (f *Feature) run(ctx context.Context, d *dial, open func() (*link, error)) {
	defer d.cancel(nil)
	l, err := open()
	if err == nil {
		defer l.cancel()
	}
	f.mu.Lock()
	if f.server != nil && ctx.Err() == nil {
		f.server.problem = err
	}
	switch {
	case f.dial != d: // it was ended meanwhile, perhaps while the owner pressed Allow
		err = cmp.Or(context.Cause(ctx), errLost)
	case err == nil:
		d.l, f.link, f.dial, f.permission, f.cut = l, l, nil, permissionAllowed, false
	default:
		f.dial, f.permission = nil, permissionOf(err)
	}
	d.err = err
	close(d.done)
	f.mu.Unlock()
	if err != nil {
		if f.server != nil {
			log.Warn("browser on the server not started", "error", err)
			return
		}
		log.Info("browser not connected", "reason", permissionOf(err))
		return
	}
	log.Info("browser connected", "browser", l.name)
	f.count("browser_connected")
	f.keep(l)
}

func permissionOf(err error) string {
	switch {
	case errors.Is(err, errRefused):
		return permissionRefused
	case errors.Is(err, errNoAllow):
		return permissionTimeout
	case errors.Is(err, errConnectFail):
		return permissionFailed
	}
	return permissionUnknown
}

// open connects to the browser of the allocator that find makes and asks for its
// name, both within allow. ctx ends the dial and, later, the connection.
func open(ctx context.Context, allow time.Duration, find func(context.Context) (context.Context, context.CancelFunc)) (*link, error) {
	ctx, end := context.WithCancelCause(ctx)
	// Not a context with a time limit: the connection lives on in this one.
	limit := time.AfterFunc(allow, func() { end(errNoAllow) })
	quiet := func(string, ...any) {} // what the browser says can name the owner's pages
	alloc, stop := find(ctx)
	root, stopRoot := chromedp.NewContext(alloc, chromedp.WithLogf(quiet), chromedp.WithErrorf(quiet))
	l := &link{root: root, cancel: func() { stopRoot(); stop(); end(errLost) }}
	started := time.Now()
	v, err := chromedp.CallBrowser(root, cdpbrowser.GetVersion, cdp.Empty{})
	if limit.Stop() && err == nil {
		l.name, l.version = browserName(v.Product, v.UserAgent)
		return l, nil
	}
	cause := context.Cause(ctx)
	l.cancel()
	switch {
	case cause != nil:
		return nil, cause
	case strings.Contains(err.Error(), "403 Forbidden"):
		return nil, errRefused
	case time.Since(started) >= allow:
		return nil, errNoAllow
	}
	return nil, errConnectFail
}

// browserName reads the name and the version. Edge says Chrome as its product
// in some versions, and Edg/… in its user agent in all.
func browserName(product, agent string) (name, version string) {
	for _, text := range []string{agent, product} {
		if _, v, ok := strings.Cut(text, "Edg/"); ok {
			v, _, _ = strings.Cut(v, " ")
			return "Edge", v
		}
	}
	name, version, _ = strings.Cut(product, "/")
	return cmp.Or(strings.TrimPrefix(name, "Headless"), "Browser"), version
}

// keep holds l until it ends: a question every 30 s finds a forwarding that
// went away without a word, and the tabs that were closed.
func (f *Feature) keep(l *link) {
	tick := time.NewTicker(f.heartbeat)
	defer tick.Stop()
	for {
		select {
		case <-l.root.Done():
			f.end(l, errLost)
			return
		case <-tick.C:
			ctx, cancel := context.WithTimeout(l.root, f.silence)
			tabs, err := chromedp.Targets(ctx)
			cancel()
			if err != nil {
				f.end(l, errLost)
				return
			}
			f.forget(tabs)
			if f.server != nil && f.rest(l) {
				return
			}
		}
	}
}

// forget takes the tabs that are not in open from the work column.
func (f *Feature) forget(open []*target.Info) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for id, t := range f.threads {
		// A call that runs says it itself, and can have a newer tab.
		if len(t.turn) == 0 && !slices.ContainsFunc(open, func(i *target.Info) bool { return i.TargetID == t.current }) {
			f.show(id, "", "")
		}
	}
}

// disconnect ends the generation: its calls, the dial and the connection.
func (f *Feature) disconnect(why error) { f.end(nil, why) }

// end is disconnect. With only, it does so while that is the connection. The
// tabs stay open in the browser, those of the owner and those of the Threads:
// they can hold work.
func (f *Feature) end(only *link, why error) {
	f.mu.Lock()
	if only != nil && f.link != only {
		f.mu.Unlock()
		return
	}
	closeAll := f.endLocked(why)
	f.mu.Unlock()
	closeAll()
}

// endLocked is end for a caller that holds mu, and then calls closeAll without it.
func (f *Feature) endLocked(why error) (closeAll func()) {
	l, d := f.link, f.dial
	f.endGen(why)
	f.gen, f.endGen = context.WithCancelCause(context.Background())
	f.link, f.dial, f.permission = nil, nil, permissionUnknown
	f.cut = f.cut || errors.Is(why, errCut)
	for id, t := range f.threads {
		t.end(why)
		t.cut = t.cut || errors.Is(why, errCut)
		if f.server != nil { // they ended with Chrome
			t.context, t.own = "", nil
		}
		f.show(id, "", "")
	}
	return func() {
		if d != nil {
			d.cancel(why)
		}
		if l != nil {
			l.cancel()
			log.Info("browser disconnected")
		}
	}
}

// status is what Settings shows. Only a check or a tool call makes the browser
// ask, so without a connection the permission is what the last one found.
type status struct {
	Port int `json:"port"`
	// PortState is ready, closed, no_answer or other.
	PortState string `json:"port_state"`
	// Permission is unknown, waiting, allowed, refused, timeout or failed.
	Permission string `json:"permission"`
	// Browser is Edge or Chrome, and Version its version, while it is connected.
	Browser string `json:"browser,omitempty"`
	Version string `json:"version,omitempty"`
}

func (f *Feature) status(ctx context.Context) (status, string) {
	port := f.core.BrowserPort()
	f.mu.Lock()
	s := status{Port: port, PortState: portReady, Permission: f.permission}
	if f.link != nil {
		s.Browser, s.Version = f.link.name, f.link.version
	}
	busy := f.link != nil || f.dial != nil
	f.mu.Unlock()
	if busy {
		return s, ""
	}
	var path string
	s.PortState, path = f.probe(ctx, port)
	return s, path
}

func (f *Feature) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !f.on() {
		feature.WriteFailure(w, f.off)
		return
	}
	s, _ := f.status(r.Context())
	feature.WriteJSON(w, http.StatusOK, s)
}

// handleCheck looks at the port and, when a browser is there, connects. It does
// not wait for Allow: the page asks for the status again.
func (f *Feature) handleCheck(w http.ResponseWriter, r *http.Request) {
	if !f.on() {
		feature.WriteFailure(w, f.off)
		return
	}
	f.mu.Lock()
	gen := f.gen
	f.cut = false
	f.mu.Unlock()
	s, path := f.status(r.Context())
	if path != "" {
		_, d, err := f.connect(gen, path, s.Port)
		if err != nil {
			feature.WriteFailure(w, err)
			return
		}
		if d != nil { // a browser that does not ask is there at once
			select {
			case <-d.done:
			case <-time.After(f.grace):
			case <-r.Context().Done():
			}
		}
		s, _ = f.status(r.Context())
	}
	feature.WriteJSON(w, http.StatusOK, s)
}

func (f *Feature) handleDisconnect(w http.ResponseWriter, _ *http.Request) {
	f.disconnect(errCut)
	w.WriteHeader(http.StatusNoContent)
}

// missing is the part of the setup that is not there, in words for the owner. A
// paragraph that is only code gets a Copy button on the card: a web page cannot
// open the browser's own pages.
func missing(state string, port int) string {
	switch state {
	case portClosed:
		return fmt.Sprintf("Port %d on this server does not answer. Add this to the ssh command of your tunnel, and keep the tunnel running:\n\n`-R %d:localhost:9222`", port, port)
	case portNoAnswer:
		return fmt.Sprintf("Port %d is open, but no browser answers there. Start Edge or Chrome on your computer. Then select the box \"Allow remote debugging for this browser instance\" on the page with this address. Paste the address in the address bar:\n\n`edge://inspect/#remote-debugging`\n\n`chrome://inspect/#remote-debugging`", port)
	case portOther:
		return fmt.Sprintf("A different program answers on port %d. Stop it, or set a different port in Settings, My browser.", port)
	}
	return "Press Allow in Edge or Chrome. The browser asks: \"Allow remote debugging?\""
}
