package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

// Exit codes of uam thread (threadHelp).
const (
	exitFailed = 1 // the work failed or was stopped
	exitPerson = 2 // a person must answer, allow or sign in
	exitTime   = 3 // the time limit passed
	exitCall   = 4 // UAM does not run, or the call is wrong
)

// exitError ends uam with its code; the message goes to standard error.
type exitError struct {
	code int
	msg  string
}

func (e *exitError) Error() string { return e.msg }
func (e *exitError) ExitCode() int { return e.code }

func exitErrorf(code int, format string, args ...any) error {
	return &exitError{code: code, msg: fmt.Sprintf(format, args...)}
}

// awayError is a request the service gave no usable answer to: it stopped,
// restarts, or ended this sign-in. The same request may be sent again.
type awayError struct{ err error }

func (e *awayError) Error() string { return e.err.Error() }
func (e *awayError) Unwrap() error { return e.err }

var (
	// awayLimit is how long a command waits for a service that went away to
	// come back, and awayPause how long it waits between two tries.
	awayLimit = 2 * time.Minute
	awayPause = 500 * time.Millisecond
	// streamQuiet is how long an event stream may say nothing: the service
	// sends a sign of life each 15 seconds.
	streamQuiet = 45 * time.Second
	// callTimeout bounds one request. Starting a Thread can fetch a branch
	// and open a conversation first.
	callTimeout = 5 * time.Minute
)

// service is the running uam web service as uam thread reaches it: through
// the browser's HTTP API at the address this host uses, signed in with the
// token file. The cookie stays in this process.
type service struct {
	http   *http.Client
	state  web.DaemonState
	cookie *http.Cookie
	// known is set once the service answered, and away is since when it
	// does not.
	known bool
	away  time.Time
}

func newService() *service {
	// No proxy: the service is on this host. No compression: nothing to gain.
	return &service{http: &http.Client{Transport: &http.Transport{DisableCompression: true}}}
}

// signIn finds the running service and signs in. A restart can change its
// port and its token, so each new try reads both again.
func (s *service) signIn(ctx context.Context) error {
	st, running := web.ReadRunning(daemonruntime.DefaultDir())
	if !running {
		return exitErrorf(exitCall, "UAM does not run; start it with uam web")
	}
	if st.LegacyNoAuth {
		return exitErrorf(exitCall, "%s", legacyNoAuthNotice)
	}
	token, err := web.LoadOrCreateToken(web.TokenPath())
	if err != nil {
		return exitErrorf(exitCall, "%v", err)
	}
	s.state = st
	body, err := json.Marshal(map[string]string{"token": token})
	if err != nil {
		return err
	}
	resp, err := s.send(ctx, http.MethodPost, "api/login", body)
	if err != nil {
		var refused *apiError
		if errors.As(err, &refused) && refused.status == http.StatusUnauthorized {
			return exitErrorf(exitCall, "UAM did not accept its access token file; use the settings folder (UAM_CONFIG_DIR) of the running service")
		}
		return err
	}
	_ = resp.Body.Close()
	for _, c := range resp.Cookies() {
		s.cookie = c
	}
	if s.cookie == nil {
		return exitErrorf(exitCall, "UAM did not sign this command in")
	}
	s.known = true
	return nil
}

// apiError is a request the service refused.
type apiError struct {
	status    int
	code, msg string
}

func (e *apiError) Error() string { return e.msg }

// ExitCode is what the refusal means for a script.
func (e *apiError) ExitCode() int {
	switch {
	case e.code == "provider_signed_out" || e.code == "account_not_linked":
		return exitPerson
	case e.status == http.StatusBadRequest || e.status == http.StatusNotFound || e.status == http.StatusRequestEntityTooLarge || e.status == http.StatusTooManyRequests:
		return exitCall
	}
	return exitFailed
}

// send sends one request and returns its answer, or the refusal.
func (s *service) send(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, s.state.URL()+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.cookie != nil {
		req.AddCookie(s.cookie)
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, &awayError{err}
	}
	if resp.StatusCode < 300 {
		return resp, nil
	}
	defer func() { _ = resp.Body.Close() }()
	refused := struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}{Error: resp.Status}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&refused)
	return nil, &apiError{status: resp.StatusCode, code: refused.Code, msg: refused.Error}
}

// request is send behind the sign-in. What the service only refuses for now
// comes back as an awayError.
func (s *service) request(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	if s.cookie == nil {
		if err := s.signIn(ctx); err != nil {
			if s.known {
				return nil, &awayError{err}
			}
			return nil, err
		}
	}
	resp, err := s.send(ctx, method, path, body)
	var refused *apiError
	if errors.As(err, &refused) && (refused.status == http.StatusUnauthorized || refused.status == http.StatusServiceUnavailable) {
		err = &awayError{err}
	}
	if err != nil && errors.As(err, new(*awayError)) {
		s.cookie = nil
	}
	return resp, err
}

// call sends in to the service and reads its answer into out; nil for
// neither. When the answer is lost it sends the same request again, so a
// request that starts work carries a request ID, which the service does once.
func (s *service) call(ctx context.Context, method, path string, in, out any) error {
	var body []byte
	if method != http.MethodGet {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
	}
	for {
		data, err := s.answer(ctx, method, path, body)
		if err == nil {
			s.away = time.Time{}
			if out == nil {
				return nil
			}
			return json.Unmarshal(data, out)
		}
		if err := s.again(ctx, err); err != nil {
			return err
		}
	}
}

func (s *service) answer(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	resp, err := s.request(ctx, method, path, body)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, &awayError{err}
	}
	return data, nil
}

// again waits before the next try after err. It returns err when a new try
// does not help, and gives up when the service was away for awayLimit.
func (s *service) again(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !errors.As(err, new(*awayError)) {
		return err
	}
	now := time.Now()
	if s.away.IsZero() {
		s.away = now
		fmt.Fprintln(os.Stderr, "uam: UAM does not answer; waiting for it to come back")
	}
	if now.Sub(s.away) >= awayLimit {
		return exitErrorf(exitCall, "UAM did not come back: %v", err)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(awayPause):
		return nil
	}
}

// streamEvent is one event of the service's event stream.
type streamEvent struct {
	name string
	data []byte
}

// events opens the workspace's event stream, which begins with a snapshot.
// The channel closes when the stream ends or says nothing for streamQuiet;
// the caller ends it with ctx.
func (s *service) events(ctx context.Context) (<-chan streamEvent, error) {
	ctx, cancel := context.WithCancel(ctx)
	quiet := time.AfterFunc(streamQuiet, cancel)
	resp, err := s.request(ctx, http.MethodGet, "api/events", nil)
	if err != nil {
		quiet.Stop()
		cancel()
		return nil, err
	}
	events := make(chan streamEvent)
	go func() {
		defer close(events)
		defer cancel()
		defer quiet.Stop()
		defer func() { _ = resp.Body.Close() }()
		in, name := bufio.NewReader(resp.Body), ""
		for {
			line, err := in.ReadBytes('\n')
			if err != nil {
				return
			}
			quiet.Reset(streamQuiet)
			field, value, _ := strings.Cut(strings.TrimRight(string(line), "\r\n"), ": ")
			switch field {
			case "event":
				name = value
			case "data":
				select {
				case events <- streamEvent{name: name, data: []byte(value)}:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return events, nil
}
