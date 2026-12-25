package computer

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// What a look at the port finds.
const (
	stateReady    = "ready"
	stateClosed   = "closed"    // nothing listens on the port of this server
	stateNoAnswer = "no_answer" // the forwarding is there, the script is not
	stateOther    = "other"     // a different program answers
	stateNoKey    = "no_key"    // the script answers, and UAM has no key
	stateWrongKey = "wrong_key"
)

const (
	checkTimeout = 3 * time.Second
	// maxAnswer is more than the script sends: 200 KB of output, as JSON.
	maxAnswer = 2 << 20
)

// client talks to the script on the owner's computer (uam-windows.ps1).
type client struct {
	port int
	key  string
	// extra is how long an answer can take over the limit of the command, and
	// again how often a stop is sent and how long it waits for the end.
	extra, stopEvery, stopWait time.Duration
}

// host is the computer as the script names it.
type host struct {
	Computer   string `json:"computer"`
	User       string `json:"user"`
	PowerShell string `json:"powershell"`
}

// answer is the end of a command.
type answer struct {
	Output string `json:"output"`
	Exit   int    `json:"exit"`
	// Error is what ended the command before its end.
	Error string `json:"error"`
	// Ended is "timeout" or "stopped" when the script stopped it.
	Ended string `json:"ended"`
}

// send makes one request. It only ever goes to this server's own port, with the
// name that the script listens for.
func (c client) send(ctx context.Context, body, into any) (status int, err error) {
	method, payload := http.MethodGet, io.Reader(http.NoBody)
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		method, payload = http.MethodPost, bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, fmt.Sprintf("http://127.0.0.1:%d/", c.port), payload)
	if err != nil {
		return 0, err
	}
	req.Host = fmt.Sprintf("localhost:%d", c.port)
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	res, err := (&http.Client{
		Transport:     &http.Transport{DisableKeepAlives: true}, // no proxy
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}).Do(req)
	if err != nil {
		return 0, err
	}
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAnswer+1))
	if err == nil && len(data) > maxAnswer {
		err = errors.New("the answer is too long")
	}
	if err != nil {
		return res.StatusCode, err
	}
	return res.StatusCode, json.Unmarshal(data, into)
}

// check asks who is there. It runs nothing.
func (c client) check(ctx context.Context) (host, string) {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	var got struct {
		host
		Error string `json:"error"`
	}
	status, err := c.send(ctx, nil, &got)
	switch {
	case errors.Is(err, syscall.ECONNREFUSED):
		return host{}, stateClosed
	case err != nil && (status != 0 || strings.Contains(err.Error(), "malformed HTTP")): // no JSON, or no HTTP
		return host{}, stateOther
	case err != nil: // too slow, or closed without an answer: nothing is behind the tunnel
		return host{}, stateNoAnswer
	case status == http.StatusUnauthorized && got.Error == "wrong key" && c.key == "":
		return host{}, stateNoKey
	case status == http.StatusUnauthorized && got.Error == "wrong key":
		return host{}, stateWrongKey
	case status != http.StatusOK || got.Computer == "" || got.PowerShell == "":
		return host{}, stateOther
	}
	for _, name := range []*string{&got.Computer, &got.User, &got.PowerShell} {
		*name = displaytext.Clip(displaytext.Sanitize(*name), 64)
	}
	return got.host, stateReady
}

var errLost = errors.New("the connection to the owner's computer ended before the answer. The command can still run there")

// run runs command and waits for its end. When ctx ends first, it stops the
// command and gives what the script says about that.
func (c client) run(ctx context.Context, id, command string, seconds int) (answer, error) {
	apart, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Duration(seconds)*time.Second+c.extra)
	defer cancel()
	type end struct {
		answer
		err error
	}
	done := make(chan end, 1)
	go func() {
		var e end
		var status int
		var got struct {
			answer
			Ended *string `json:"ended"`
		}
		status, e.err = c.send(apart, map[string]any{"id": id, "command": command, "seconds": seconds}, &got)
		e.answer = got.answer
		switch {
		case e.err != nil:
			e.err = errLost
		case status == http.StatusUnauthorized:
			e.err = errors.New(missing(stateWrongKey, c.port))
		case status != http.StatusOK || got.Ended == nil:
			e.err = fmt.Errorf("the owner's computer did not take the command: %s", cmp.Or(feature.Clamp(got.Error, 300), http.StatusText(status)))
		default:
			e.Ended = *got.Ended
		}
		done <- e
	}()
	select {
	case e := <-done:
		return e.answer, e.err
	case <-ctx.Done():
	}
	// The stop can come there before the command does, so it goes again until the command has ended.
	giveUp := time.After(c.stopWait)
	for {
		var known struct{}
		once, end := context.WithTimeout(apart, c.stopWait)
		_, _ = c.send(once, map[string]any{"id": id, "stop": true}, &known)
		end()
		select {
		case e := <-done:
			return e.answer, e.err
		case <-giveUp:
			return answer{}, errLost
		case <-time.After(c.stopEvery):
		}
	}
}

// missing is what is not there, for the agent, with the owner's next step.
func missing(state string, port int) string {
	const goOn = "The owner's computer is not connected. Go on without it, and tell the owner: "
	switch state {
	case stateClosed:
		return goOn + fmt.Sprintf("port %d on this server does not answer. Start uam-windows.ps1 on your computer, and add -R %d:localhost:%d to the ssh command of your tunnel.", port, port, DefaultPort)
	case stateNoAnswer:
		return goOn + fmt.Sprintf("the tunnel for port %d is there, but the script does not answer. Start uam-windows.ps1 on your computer.", port)
	case stateNoKey, stateWrongKey:
		return goOn + "UAM does not have the key of your computer. Paste it in Settings, My computer."
	}
	return goOn + fmt.Sprintf("a different program answers on port %d. Stop it, or set a different port in Settings, My computer.", port)
}

// text is the result as the agent reads it.
func (a answer) text(seconds int, why error) (text string, failed bool) {
	output := strings.TrimSpace(displaytext.SanitizeText(a.Output))
	var b strings.Builder
	switch {
	case a.Ended == "timeout":
		fmt.Fprintf(&b, "The command did not end within %d %s, so it was stopped.", seconds, feature.Plural(seconds, "second", "seconds"))
	case a.Ended != "":
		b.WriteString("The command was stopped")
		if why != nil {
			fmt.Fprintf(&b, " (%s)", why)
		}
		b.WriteString(".")
	case a.Error != "":
		b.WriteString("The command failed.")
	default:
		fmt.Fprintf(&b, "Exit code %d.", a.Exit)
	}
	if a.Error != "" {
		b.WriteString(" " + strings.TrimSpace(displaytext.SanitizeText(a.Error)))
	}
	if output != "" {
		b.WriteString("\n\n" + output)
	}
	return b.String(), a.Ended != "" || a.Error != "" || a.Exit != 0
}
