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
	"strconv"
	"strings"
	"syscall"
	"time"

	cdpbrowser "github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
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
	errNoAllow     = errors.New("nobody pressed Allow in the browser within 3 minutes. Continue without the browser, and say what you could not do")
	errConnectFail = errors.New("the browser did not accept the connection")
	errLost        = errors.New("the connection to the owner's browser ended. The next call connects again")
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
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	switch {
	case res.StatusCode == http.StatusNotFound && len(body) == 0:
		// The browser's own switch: no path answers, and the owner is asked.
		return portReady, "/devtools/browser"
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

// connect gives the connection, or starts the one dial for all callers.
func (f *Feature) connect(path string, port int) (*link, *dial, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case f.stopped:
		return nil, nil, feature.ErrShuttingDown
	case !f.core.BrowserOn() || f.core.BrowserPort() != port:
		return nil, nil, errOff
	case f.link != nil:
		return f.link, nil, nil
	case f.dial != nil:
		return nil, f.dial, nil
	}
	ctx, cancel := context.WithCancelCause(context.Background())
	d := &dial{cancel: cancel, done: make(chan struct{})}
	f.dial, f.permission = d, permissionWaiting
	f.work.Go(func() {
		defer log.Recover("browser connection")
		f.run(ctx, d, "ws://"+address(port)+path)
	})
	return nil, d, nil
}

// run makes d's connection and keeps it until it ends.
func (f *Feature) run(ctx context.Context, d *dial, addr string) {
	defer d.cancel(nil)
	l, err := open(ctx, addr, f.allow)
	f.mu.Lock()
	if cause := context.Cause(ctx); cause != nil && err == nil {
		// It was ended while the owner pressed Allow.
		err = cause
		defer l.cancel()
	}
	if f.dial == d {
		f.dial = nil
	}
	if d.err = err; err == nil {
		d.l, f.link, f.permission = l, l, permissionAllowed
	} else {
		f.permission = permissionOf(err)
	}
	close(d.done)
	f.mu.Unlock()
	if err != nil {
		log.Info("browser not connected", "reason", permissionOf(err))
		return
	}
	log.Info("browser connected", "browser", l.name)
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

// open connects to the browser at addr and asks for its name. ctx ends the
// dial and, later, the connection.
func open(ctx context.Context, addr string, allow time.Duration) (*link, error) {
	quiet := func(string, ...any) {} // what the browser says can name the owner's pages
	alloc, stop := remote.NewAllocator(ctx, addr, remote.WithDialTimeout(allow))
	root, end := chromedp.NewContext(alloc, chromedp.WithLogf(quiet), chromedp.WithErrorf(quiet))
	l := &link{root: root, cancel: func() { end(); stop() }}
	started := time.Now()
	v, err := chromedp.CallBrowser(root, cdpbrowser.GetVersion, cdp.Empty{})
	if err == nil {
		l.name, l.version = browserName(v.Product, v.UserAgent)
		return l, nil
	}
	l.cancel()
	switch {
	case context.Cause(ctx) != nil:
		return nil, context.Cause(ctx)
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
// went away without a word.
func (f *Feature) keep(l *link) {
	tick := time.NewTicker(f.heartbeat)
	defer tick.Stop()
	for {
		select {
		case <-l.root.Done():
			f.drop(l, errLost)
			return
		case <-tick.C:
			ctx, cancel := context.WithTimeout(l.root, heartbeatWait)
			_, err := chromedp.CallBrowser(ctx, cdpbrowser.GetVersion, cdp.Empty{})
			cancel()
			if err != nil {
				f.drop(l, errLost)
				return
			}
		}
	}
}

// drop ends the connection l. The tabs stay open in the browser, those of the
// owner and those of the Threads: they can hold work.
func (f *Feature) drop(l *link, why error) {
	f.mu.Lock()
	if f.link != l {
		f.mu.Unlock()
		return
	}
	f.link, f.permission = nil, permissionUnknown
	for id, t := range f.threads {
		t.end(why)
		f.core.SetBrowser(id, "", "")
	}
	f.mu.Unlock()
	l.cancel()
	log.Info("browser disconnected")
}

// disconnect ends the dial and the connection.
func (f *Feature) disconnect(why error) {
	f.mu.Lock()
	l, d := f.link, f.dial
	f.mu.Unlock()
	if d != nil {
		d.cancel(why)
	}
	if l != nil {
		f.drop(l, why)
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
	if !f.core.BrowserOn() {
		feature.WriteFailure(w, errOff)
		return
	}
	s, _ := f.status(r.Context())
	feature.WriteJSON(w, http.StatusOK, s)
}

// handleCheck looks at the port and, when a browser is there, connects. It does
// not wait for Allow: the page asks for the status again.
func (f *Feature) handleCheck(w http.ResponseWriter, r *http.Request) {
	if !f.core.BrowserOn() {
		feature.WriteFailure(w, errOff)
		return
	}
	s, path := f.status(r.Context())
	if path != "" {
		_, d, err := f.connect(path, s.Port)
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
