package browser

// The Edge or Chrome on the owner's computer, behind a port that the owner
// forwards to this server.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	probeTimeout   = 2 * time.Second
	connectTimeout = 30 * time.Second
	allowTimeout   = 3 * time.Minute // for a person

	// askPath is where a browser takes a connection that asks its owner for each.
	askPath = "/devtools/browser"
	// goOn is the only answer of the card that waits for Allow.
	goOn = "Continue without it"
)

// The states of the forwarded port.
const (
	portReady    = "ready"
	portClosed   = "closed"    // nothing listens on this server
	portNoAnswer = "no_answer" // the forwarding is there, the browser is not
	portOther    = "other"     // no browser
)

var portProblems = map[string]string{
	portClosed:   "port %d on this server does not answer",
	portNoAnswer: "port %d on this server is open, but no browser answers there",
	portOther:    "a different program answers on port %d of this server",
}

var (
	errRefused  = errors.New("the owner refused the connection in the browser. Do not ask again: continue without the browser")
	errWithout  = errors.New("the owner chose to continue without the browser. Do not ask for it again: go on without it, and say what you could not do")
	errNoAllow  = errors.New("nobody pressed Allow in the browser. Continue without it, and say what you could not do")
	errStaysCut = errors.New("the owner disconnected the browser. Only the owner can connect it again, in Settings → Browser and computer. Continue without the browser")
	errAttached = errors.New("attached")
)

func address(port int) string { return net.JoinHostPort("127.0.0.1", strconv.Itoa(port)) }

// ownPath is the address of a browser that does not ask, as it says it.
var ownPath = regexp.MustCompile(`^/devtools/browser/[\w-]+$`)

// probe looks at the port: one TCP connection and one GET. It never makes the
// browser ask. path is where the browser takes a connection.
func probe(ctx context.Context, port int) (state, path string) {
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
			if u, err := url.Parse(v.URL); err == nil && ownPath.MatchString(u.Path) {
				return portReady, u.Path
			}
		}
	}
	return portOther, ""
}

// attach connects s to the owner's browser and gives it a tab of its own. A
// browser that asks gets a card on the Thread while it waits for Allow.
func (f *Feature) attach(ctx context.Context, cli string, s *session, call agentapi.HostToolCall, open func(context.Context, []string, ...string) error) error {
	port := f.core.BrowserPort()
	state, path := probe(ctx, port)
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	if state != portReady {
		return fmt.Errorf("the owner's browser is not connected: "+portProblems[state]+". Tell the owner that Settings → Browser and computer shows what to do. Continue without the browser, and say what you could not do", port)
	}
	f.mu.Lock()
	cut := f.cut
	f.mu.Unlock()
	if cut {
		return errStaysCut
	}
	limit := connectTimeout
	wait, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	declined, answered := false, make(chan struct{})
	if path == askPath {
		limit = f.allow
		call.ReportProgress("Waiting for your browser")
		go func() {
			defer close(answered)
			defer log.Recover("browser card")
			if f.core.AskOwner(wait, s.thread, call.CallID, "This thread needs your browser", `Press Allow in Edge or Chrome. The browser asks: "Allow remote debugging?"`, goOn) == nil {
				declined = true
				stop(errWithout)
			}
		}()
	} else {
		close(answered)
	}
	// playwright-cli has the same limit, and says more when it ends.
	bound, end := context.WithTimeout(wait, limit+answerWait)
	defer end()
	err := open(bound, []string{fmt.Sprintf("PLAYWRIGHT_MCP_CDP_TIMEOUT=%d", limit.Milliseconds())},
		"attach", "--cdp=ws://"+address(port)+path, fmt.Sprintf("--idle-timeout=%d", f.ownerRest.Milliseconds()))
	stop(errAttached)
	<-answered
	switch {
	case declined: // it counts more than an Allow at the same time
		return errWithout
	case ctx.Err() != nil:
		return context.Cause(ctx)
	case err != nil:
		return attachError(err, path == askPath)
	}
	// Without a tab of its own, the first page would load in the owner's current
	// tab. The attach has also written the text of that tab.
	bound, end = context.WithTimeout(ctx, connectTimeout)
	defer end()
	if _, err := run(bound, cli, s.dir, nil, "-s="+s.name(), "tab-new", "about:blank"); ctx.Err() != nil {
		return context.Cause(ctx)
	} else if err != nil {
		return fmt.Errorf("the browser made no tab: %s", clip(err.Error(), 300))
	}
	if err := errors.Join(os.RemoveAll(s.out), os.Mkdir(s.out, 0o700)); err != nil {
		return fmt.Errorf("the folder of the session cannot be emptied: %w", err)
	}
	log.Info("browser connected", "session", s.name())
	return nil
}

func attachError(err error, asks bool) error {
	switch text := err.Error(); {
	case strings.Contains(text, "403 Forbidden"):
		return errRefused
	case asks && (strings.Contains(text, "TimeoutError") || errors.Is(err, context.DeadlineExceeded)):
		return errNoAllow
	default:
		return fmt.Errorf("the browser did not accept the connection. Tell the owner, and continue without it. It said: %s", clip(text, 300))
	}
}
