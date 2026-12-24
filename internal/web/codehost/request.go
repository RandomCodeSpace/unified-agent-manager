package codehost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	// responseLimit is the longest answer that is read.
	responseLimit = 4 << 20
	// maxTransient is how often a request is made again that a proxy could not
	// pass on.
	maxTransient = 2
)

// Ask is how an earlier answer may stand for a request of Repo.Get. The zero Ask
// always makes one.
type Ask struct {
	// Keep has an answer that is younger than it count. With a negative one none
	// does, but the new answer is kept.
	Keep time.Duration
	// Rarely is Keep for what hardly changes, as an account: a day for uam's own
	// work and some minutes for the owner's click.
	Rarely bool
	// Refused is for what uam asks again and again, with Keep or Rarely: what
	// GitLab refused, as of a project that was deleted, uam asks again by itself only
	// after refusedFor.
	Refused bool
	// Header gets the headers of an answer that is not kept.
	Header *http.Header
}

// Get reads endpoint of GitLab's API v4, or with a "/" before it an address beside
// the API, into into. It is only for the readers that are still in internal/web,
// and goes from the face of the package with the last of them.
func (r Repo) Get(ctx context.Context, endpoint string, into any, how Ask) error {
	if r.c == nil {
		return ErrNoHost
	}
	keep := how.Keep
	if how.Rarely {
		keep = keepRarely(ctx)
	}
	switch {
	case keep == 0:
		header, err := r.fetch(ctx, endpoint, into)
		if how.Header != nil {
			*how.Header = header
		}
		return err
	case how.Refused:
		return r.fetchAllowed(ctx, endpoint, keep, into)
	}
	return r.fetchKept(ctx, endpoint, keep, into)
}

// endpoint is the address of r's project in GitLab's API, for Get.
func (r Repo) endpoint() string { return "projects/" + url.PathEscape(r.Path) }

// keepOwn is how long an answer that hardly changes is kept for uam's own
// requests, and keepClick for the owner's click.
const (
	keepOwn   = 24 * time.Hour
	keepClick = 10 * time.Minute
	// refusedFor is how long uam goes by a refusal: it stays so until
	// somebody changes it.
	refusedFor = time.Hour
)

// kept is an answer that can count again.
type kept struct {
	body json.RawMessage
	at   time.Time
}

// refusal is what GitLab answered with err at at (Ask.Refused).
type refusal struct {
	err error
	at  time.Time
}

func keepRarely(ctx context.Context) time.Duration {
	if IsByItself(ctx) {
		return keepOwn
	}
	return keepClick
}

// shown notes that GitLab shows r's project, whatever it said before.
func (r Repo) shown() {
	if r.c == nil {
		return
	}
	r.c.mu.Lock()
	defer r.c.mu.Unlock()
	delete(r.c.refused, r.knownKey(r.endpoint()))
}

// fetch makes the request of a Get, its answer bounded.
func (r Repo) fetch(caller context.Context, endpoint string, into any) (http.Header, error) {
	ctx, cancel := context.WithTimeout(caller, Timeout)
	defer cancel()
	path, outside := strings.CutPrefix(endpoint, "/")
	if !outside {
		path = "api/v4/" + endpoint
	}
	resp, err := r.c.get(ctx, r, path)
	if err != nil {
		return nil, slow(caller, ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if json.NewDecoder(io.LimitReader(resp.Body, responseLimit)).Decode(into) != nil {
		if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
			return nil, errPage
		}
		return nil, slow(caller, ctx, errors.New("GitLab returned an invalid or oversized response"))
	}
	return resp.Header, nil
}

// fetchAllowed is fetchKept with Ask.Refused.
func (r Repo) fetchAllowed(ctx context.Context, endpoint string, keep time.Duration, into any) error {
	c, key := r.c, r.knownKey(endpoint)
	c.mu.Lock()
	refused := c.refused[key]
	c.mu.Unlock()
	if refused.err != nil && IsByItself(ctx) && c.now().Sub(refused.at) < refusedFor {
		return refused.err
	}
	at := c.now()
	err := r.fetchKept(ctx, endpoint, keep, into)
	var answer *Error
	c.mu.Lock()
	defer c.mu.Unlock()
	if !errors.As(err, &answer) || Temporary(err) {
		delete(c.refused, key)
		return err
	}
	if c.refused == nil || len(c.refused) > 1000 {
		c.refused = make(map[string]refusal)
	}
	c.refused[key] = refusal{err: err, at: at}
	return err
}

// fetchKept is fetch when no answer that is younger than keep is there. Who asks
// the same meanwhile gets the same answer.
func (r Repo) fetchKept(ctx context.Context, endpoint string, keep time.Duration, into any) error {
	c, key := r.c, r.knownKey(endpoint)
	c.mu.Lock()
	for c.reading[key] != nil { // somebody asks the same now
		other := c.reading[key]
		c.mu.Unlock()
		select {
		case <-other:
		case <-ctx.Done():
			return ctx.Err()
		}
		c.mu.Lock()
	}
	known, ok := c.known[key]
	if ok && c.now().Sub(known.at) < keep {
		c.mu.Unlock()
		return known.into(into)
	}
	if c.reading == nil {
		c.reading = make(map[string]chan struct{})
	}
	done := make(chan struct{})
	c.reading[key] = done
	c.mu.Unlock()
	known = kept{at: c.now()}
	_, err := r.fetch(ctx, endpoint, &known.body)
	if err == nil {
		err = known.into(into)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.reading, key)
	close(done)
	if err != nil {
		return err
	}
	if c.known == nil || len(c.known) > 1000 {
		c.known = make(map[string]kept)
	}
	c.known[key] = known
	return nil
}

func (k kept) into(into any) error {
	if json.Unmarshal(k.body, into) != nil {
		return errors.New("GitLab returned an invalid or oversized response")
	}
	return nil
}

func (r Repo) knownKey(endpoint string) string {
	return r.SignIn() + "\n" + r.api() + "\n" + endpoint
}

// Forget has r's project read again: a request about it failed.
func (r Repo) Forget() {
	if r.c == nil {
		return
	}
	r.c.mu.Lock()
	defer r.c.mu.Unlock()
	delete(r.c.known, r.knownKey(r.endpoint()))
}

// get reads path (under the host's web address, such as api/v4/user) with
// host's credential. A 401 tries the other header style once, then one
// fresh credential; 502, 503 and 504 are retried twice for the owner's own
// clicks (budget.go has the wait of the others). The caller closes
// the body of a 2xx response; any other status is a *Error.
func (c *Client) get(ctx context.Context, r Repo, path string) (*http.Response, error) {
	tok, err := c.token(ctx, r, nil)
	if err != nil {
		return nil, err
	}
	private, altTried, refreshed, transient := tok.private, false, false, 0
	for {
		resp, err := c.ask(ctx, r.api(), path, tok.token, private)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return resp, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
		switch resp.StatusCode {
		case http.StatusUnauthorized:
			if !altTried {
				altTried, private = true, !private
				continue
			}
			if !refreshed {
				refreshed = true
				fresh, err := c.token(ctx, r, tok)
				if err == nil && fresh.token != tok.token {
					tok, private = fresh, fresh.private
					continue
				}
			}
		case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
			if transient < maxTransient && !IsByItself(ctx) {
				transient++
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(min(c.retryDelay*time.Duration(transient), 2*time.Second)):
				}
				continue
			}
		}
		return nil, responseError(resp.StatusCode, resp.Header)
	}
}

// send makes one GET. A transport error never carries its text: it can name
// the request, and the caller only needs to know GitLab was not reached.
func (c *Client) send(ctx context.Context, address, token string, private bool) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil) // #nosec G704 -- the origin's own GitLab host; a project that the owner names is checked and escaped.
	if err != nil {
		return nil, errors.New("invalid GitLab address")
	}
	req.Header.Set("Accept", "application/json")
	if private {
		req.Header.Set("PRIVATE-TOKEN", token)
	} else {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.http.Do(req) // #nosec G107 G704 -- the origin's own GitLab host, an escaped fixed endpoint.
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, &Error{}
	}
	return resp, nil
}

// sameHostRedirect follows a redirect only on the same host and scheme:
// PRIVATE-TOKEN is not a header net/http strips when a redirect leaves it.
func sameHostRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != via[0].URL.Scheme {
		return http.ErrUseLastResponse
	}
	return nil
}

// Error is an answer of GitLab that is no success, or with StatusCode 0 no answer
// at all. Never expose response bodies or transport errors here: they can echo
// tokens.
type Error struct {
	StatusCode int
	RetryAfter time.Duration
	other      bool // the answer is not a GitLab's
}

func (e *Error) Error() string {
	switch e.StatusCode {
	case http.StatusUnauthorized:
		return "GitLab authentication expired. Check GitLab access in Settings."
	case http.StatusForbidden:
		return "GitLab access was denied. Check the account's project permissions."
	case http.StatusNotFound:
		return "The GitLab resource is unavailable or the account cannot access it."
	case http.StatusTooManyRequests:
		return "GitLab is rate limiting requests. Try again later."
	case 0:
		return "GitLab could not be reached. Check its address and the network."
	}
	if e.StatusCode >= 300 && e.StatusCode < 400 {
		return errPage.Error()
	}
	return fmt.Sprintf("GitLab could not complete the request (status %d). Try again later.", e.StatusCode)
}

var (
	// errPage is a web page in place of data, such as the sign-in page of
	// a proxy in front of GitLab.
	errPage = errors.New("GitLab answered with a web page, not with data. A sign-in page or a proxy can be in front of it")
	// ErrSlow is a GitLab that did not answer in time, and the cause of a context whose
	// Timeout ended it (Repo.Status).
	ErrSlow = fmt.Errorf("GitLab did not answer within %d seconds. Try again later", Timeout/time.Second)
)

// slow is err, or ErrSlow when the limit of one read ended it and
// not the caller.
func slow(caller, limit context.Context, err error) error {
	if caller.Err() == nil && errors.Is(limit.Err(), context.DeadlineExceeded) {
		return ErrSlow
	}
	return err
}

func responseError(status int, headers http.Header) *Error {
	err := &Error{StatusCode: status, other: headers.Get("X-Gitlab-Meta") == ""}
	if seconds, parseErr := strconv.Atoi(headers.Get("Retry-After")); parseErr == nil && seconds > 0 {
		err.RetryAfter = time.Duration(min(seconds, 3600)) * time.Second
	} else if at, parseErr := http.ParseTime(headers.Get("Retry-After")); parseErr == nil {
		err.RetryAfter = min(max(time.Until(at), 0), time.Hour)
	}
	return err
}
