package web

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// What uam asks a GitLab by itself has one limit for each GitLab, whatever asks:
// at most gitLabHourly requests in an hour and one at a time. More of them wait,
// as do all while GitLab says so (Retry-After, RateLimit-Reset) or does not work
// (gitLabRest). The owner's own clicks only wait for a Retry-After.
const (
	gitLabHourly = 120
	// gitLabRest is the longest wait after errors in a row: 1, 2, 4 and so on
	// minutes.
	gitLabRest = 30 * time.Minute
)

type gitLabByItself struct{}

// byItself marks what ctx is for as uam's own work, which nobody clicked for.
func byItself(ctx context.Context) context.Context {
	return context.WithValue(ctx, gitLabByItself{}, true)
}

func isByItself(ctx context.Context) bool { return ctx.Value(gitLabByItself{}) != nil }

// gitLabWaits is a request that was not made: uam asks this GitLab nothing by
// itself before until.
type gitLabWaits struct{ until time.Time }

func (e *gitLabWaits) Error() string {
	return "UAM waits until " + e.until.Local().Format("15:04") + " before it asks GitLab again"
}

// gitLabUse is what uam asked one GitLab. Guarded by the client's mu.
type gitLabUse struct {
	turn chan struct{} // holds the one request of uam's own
	// asked are the requests of the last hour, and own those of uam's own.
	asked, own []time.Time
	day        string // today counts the requests of it
	today      int
	fails      int           // in a row
	rest       time.Time     // uam's own wait: after an error
	reset      time.Time     // or as little is left of GitLab's limit
	stop       time.Time     // all wait: GitLab said so
	clock      time.Duration // the server's clock is this much ahead of ours
	last       string        // the last error, at lastAt
	lastAt     time.Time
}

// until is when uam's own requests go on, zero for now.
func (u *gitLabUse) until(now time.Time) time.Time {
	u.own = lastHour(u.own, now)
	var at time.Time
	if len(u.own) >= gitLabHourly {
		at = u.own[len(u.own)-gitLabHourly].Add(time.Hour)
	}
	for _, t := range []time.Time{u.rest, u.reset, u.stop} {
		if t.After(at) {
			at = t
		}
	}
	if !at.After(now) {
		return time.Time{}
	}
	return at
}

func lastHour(times []time.Time, now time.Time) []time.Time {
	return slices.DeleteFunc(times, func(t time.Time) bool { return now.Sub(t) >= time.Hour })
}

// gitLabSpread adds up to a tenth to d, so that the uams of a company do not all ask
// their GitLab in the same second.
func gitLabSpread(d time.Duration) time.Duration {
	return d + time.Duration(rand.Int64N(int64(d/10)+1)) // #nosec G404 -- no secret
}

// useLocked is what was asked the GitLab whose API is at address. The caller
// holds mu.
func (c *gitLabClient) useLocked(address string) *gitLabUse {
	host := address
	if u, err := url.Parse(address); err == nil {
		host = u.Host
	}
	if c.uses == nil {
		c.uses = make(map[string]*gitLabUse)
	}
	if c.uses[host] == nil {
		c.uses[host] = &gitLabUse{turn: make(chan struct{}, 1)}
	}
	return c.uses[host]
}

// waits is when uam's own requests to gate's GitLab go on, zero for now.
func (c *gitLabClient) waits(gate glabGate) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.useLocked(c.gitLabBase(gate)).until(c.now())
}

// clock is what the clock of gate's GitLab says at at.
func (c *gitLabClient) clock(gate glabGate, at time.Time) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return at.Add(c.useLocked(c.gitLabBase(gate)).clock)
}

// enter has a request to the GitLab at address counted, or refused while it has
// to wait. The caller calls leave when it is over.
func (c *gitLabClient) enter(ctx context.Context, address string) (leave func(), err error) {
	c.mu.Lock()
	use := c.useLocked(address)
	c.mu.Unlock()
	leave = func() {}
	own := isByItself(ctx)
	if own {
		select {
		case use.turn <- struct{}{}:
			leave = func() { <-use.turn }
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if until := use.until(now); own && !until.IsZero() {
		leave()
		c.counts("gitlab_requests_waited")
		return nil, &gitLabWaits{until}
	}
	if use.stop.After(now) {
		return nil, &gitLabAPIError{StatusCode: http.StatusTooManyRequests, RetryAfter: use.stop.Sub(now)}
	}
	use.asked = append(lastHour(use.asked, now), now)
	if own {
		use.own = append(use.own, now)
	}
	if day := now.Local().Format(time.DateOnly); use.day != day {
		use.day, use.today = day, 0
	}
	use.today++
	c.counts("gitlab_requests")
	return leave, nil
}

func (c *gitLabClient) counts(name string) {
	if c.count != nil {
		c.count(name)
	}
}

// ask makes one GET of the API at address, in its turn.
func (c *gitLabClient) ask(ctx context.Context, address, path, token string, private bool) (*http.Response, error) {
	leave, err := c.enter(ctx, address)
	if err != nil {
		return nil, err
	}
	defer leave()
	resp, err := c.send(ctx, address+"/"+path, token, private)
	c.heard(address, resp, err)
	return resp, err
}

// heard notes the answer of the GitLab at address, resp, or err without one.
func (c *gitLabClient) heard(address string, resp *http.Response, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	use, now := c.useLocked(address), c.now()
	status := 0
	if resp != nil {
		status = resp.StatusCode
		use.limits(resp.Header, now)
	}
	switch {
	case errors.Is(err, context.Canceled):
		return // the caller went away
	case status == http.StatusTooManyRequests:
		failed := gitLabResponseError(status, resp.Header)
		use.stop = now.Add(gitLabSpread(max(time.Minute, failed.RetryAfter)))
		use.last, use.lastAt = failed.Error(), now
	case status == 0 || status >= http.StatusInternalServerError:
		if use.rest.After(now) {
			return // the owner's clicks do not make the wait longer
		}
		use.rest = now.Add(gitLabSpread(min(time.Minute<<min(use.fails, 8), gitLabRest)))
		use.fails++
		use.last, use.lastAt = (&gitLabAPIError{StatusCode: status}).Error(), now
		if errors.Is(err, context.DeadlineExceeded) {
			use.last = errGitLabSlow.Error()
		}
	default:
		use.fails, use.rest = 0, time.Time{}
	}
}

// limits has uam's own requests wait for the next period of GitLab's limit once
// only a tenth is left of it: the rest is for the owner and their other tools.
func (u *gitLabUse) limits(h http.Header, now time.Time) {
	limit, _ := strconv.Atoi(h.Get("RateLimit-Limit"))
	left, err := strconv.Atoi(h.Get("RateLimit-Remaining"))
	reset, _ := strconv.ParseInt(h.Get("RateLimit-Reset"), 10, 64)
	if date, err := http.ParseTime(h.Get("Date")); err == nil {
		u.clock = date.Sub(now)
	}
	if err != nil || limit <= 0 || left*10 > limit {
		return
	}
	if in := time.Unix(reset, 0).Sub(now.Add(u.clock)); in > 0 {
		u.reset = now.Add(gitLabSpread(min(in, time.Hour)))
	}
}

// gitLabAsked is what Health says of one GitLab.
type gitLabAsked struct {
	hour, today int
	last        string
	lastAt      time.Time
	until       time.Time
}

func (c *gitLabClient) askedOf(gate glabGate) gitLabAsked {
	c.mu.Lock()
	defer c.mu.Unlock()
	use, now := c.useLocked(c.gitLabBase(gate)), c.now()
	use.asked = lastHour(use.asked, now)
	out := gitLabAsked{hour: len(use.asked), last: use.last, lastAt: use.lastAt, until: use.until(now)}
	if use.day == now.Local().Format(time.DateOnly) {
		out.today = use.today
	}
	return out
}

// words says it at now for Health.
func (a gitLabAsked) words(now time.Time) string {
	out := fmt.Sprintf("UAM asked it %d times in the last hour and %d times today.", a.hour, a.today)
	if a.last != "" && now.Sub(a.lastAt) < gitLabWatchDay {
		out += fmt.Sprintf(" Last error, at %s: %s.", a.lastAt.Local().Format("15:04"), strings.TrimSuffix(a.last, "."))
	}
	if !a.until.IsZero() {
		out += " UAM asks nothing by itself until " + a.until.Local().Format("15:04") + "."
	}
	return out
}
