package codehost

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
// at most hourly requests in an hour and one at a time. More of them wait,
// as do all while GitLab says so (Retry-After, RateLimit-Reset) or does not work
// (maxRest). The owner's own clicks only wait for a Retry-After.
const (
	hourly = 120
	// maxRest is the longest wait after errors in a row: 1, 2, 4 and so on
	// minutes.
	maxRest = 30 * time.Minute
	// clockRoom is what GitLab may need to write a change down.
	clockRoom = time.Minute
)

type ownWork struct{}

// ByItself marks what ctx is for as uam's own work, which nobody clicked for.
func ByItself(ctx context.Context) context.Context {
	return context.WithValue(ctx, ownWork{}, true)
}

// IsByItself reports whether ctx is for uam's own work.
func IsByItself(ctx context.Context) bool { return ctx.Value(ownWork{}) != nil }

// WaitError is a request that was not made: uam asks this GitLab nothing by
// itself before Until.
type WaitError struct{ Until time.Time }

func (e *WaitError) Error() string {
	return "UAM waits until " + e.Until.Local().Format("15:04") + " before it asks GitLab again"
}

// use is what uam asked one GitLab. Guarded by the client's mu.
type use struct {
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
func (u *use) until(now time.Time) time.Time {
	u.own = lastHour(u.own, now)
	var at time.Time
	if len(u.own) >= hourly {
		at = u.own[len(u.own)-hourly].Add(time.Hour)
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

// Spread adds up to a tenth to d, so that the uams of a company do not all ask
// their GitLab in the same second.
func Spread(d time.Duration) time.Duration {
	return d + time.Duration(rand.Int64N(int64(d/10)+1)) // #nosec G404 -- no secret
}

// useLocked is what was asked the GitLab whose API is at address. The caller
// holds mu.
func (c *Client) useLocked(address string) *use {
	host := address
	if u, err := url.Parse(address); err == nil {
		host = u.Host
	}
	if c.uses == nil {
		c.uses = make(map[string]*use)
	}
	if c.uses[host] == nil {
		c.uses[host] = &use{turn: make(chan struct{}, 1)}
	}
	return c.uses[host]
}

// Waits is when uam's own requests to r's GitLab go on, zero for now.
func (r Repo) Waits() time.Time {
	c := r.c
	if c == nil {
		return time.Time{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.useLocked(r.api()).until(c.now())
}

// Since is at on the clock of r's GitLab, with some room for what GitLab writes a
// moment later: what changed after at has no earlier date than this.
func (r Repo) Since(at time.Time) time.Time {
	c := r.c
	if c == nil {
		return at
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return at.Add(c.useLocked(r.api()).clock - clockRoom)
}

// enter has a request to the GitLab at address counted, or refused while it has
// to wait. The caller calls leave when it is over.
func (c *Client) enter(ctx context.Context, address string) (leave func(), err error) {
	c.mu.Lock()
	use := c.useLocked(address)
	c.mu.Unlock()
	leave = func() {}
	own := IsByItself(ctx)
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
		c.count("gitlab_requests_waited")
		return nil, &WaitError{Until: until}
	}
	if use.stop.After(now) {
		return nil, &Error{StatusCode: http.StatusTooManyRequests, RetryAfter: use.stop.Sub(now)}
	}
	use.asked = append(lastHour(use.asked, now), now)
	if own {
		use.own = append(use.own, now)
	}
	if day := now.Local().Format(time.DateOnly); use.day != day {
		use.day, use.today = day, 0
	}
	use.today++
	c.count("gitlab_requests")
	return leave, nil
}

// ask makes one GET of the API at address, in its turn.
func (c *Client) ask(ctx context.Context, address, path, token string, private bool) (*http.Response, error) {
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
func (c *Client) heard(address string, resp *http.Response, err error) {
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
		failed := responseError(status, resp.Header)
		use.stop = now.Add(Spread(max(time.Minute, failed.RetryAfter)))
		use.last, use.lastAt = failed.Error(), now
	case status == 0 || status >= http.StatusInternalServerError:
		if use.rest.After(now) {
			return // the owner's clicks do not make the wait longer
		}
		use.rest = now.Add(Spread(min(time.Minute<<min(use.fails, 8), maxRest)))
		use.fails++
		use.last, use.lastAt = (&Error{StatusCode: status}).Error(), now
		if errors.Is(err, context.DeadlineExceeded) {
			use.last = ErrSlow.Error()
		}
	default:
		use.fails, use.rest = 0, time.Time{}
	}
}

// limits has uam's own requests wait for the next period of GitLab's limit once
// only a tenth is left of it: the rest is for the owner and their other tools.
func (u *use) limits(h http.Header, now time.Time) {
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
		u.reset = now.Add(Spread(min(in, time.Hour)))
	}
}

// Usage says for Health how often uam asked r's GitLab, and what went wrong last.
func (r Repo) Usage() string {
	c := r.c
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	use, now := c.useLocked(r.api()), c.now()
	use.asked = lastHour(use.asked, now)
	today := 0
	if use.day == now.Local().Format(time.DateOnly) {
		today = use.today
	}
	out := fmt.Sprintf("UAM asked it %d times in the last hour and %d times today.", len(use.asked), today)
	if use.last != "" && now.Sub(use.lastAt) < 24*time.Hour {
		out += fmt.Sprintf(" Last error, at %s: %s.", use.lastAt.Local().Format("15:04"), strings.TrimSuffix(use.last, "."))
	}
	if until := use.until(now); !until.IsZero() {
		out += " UAM asks nothing by itself until " + until.Local().Format("15:04") + "."
	}
	return out
}

// Held reports whether err is of a request that GitLab or uam's own limit holds
// back.
func Held(err error) bool {
	var waits *WaitError
	var refused *Error
	return errors.As(err, &waits) || errors.As(err, &refused) && refused.StatusCode == http.StatusTooManyRequests
}

// Temporary reports whether err, of a question to GitLab, can be over at the next
// question.
func Temporary(err error) bool {
	var refused *Error
	if err == nil || errors.Is(err, ErrNoCredentials) {
		return false
	}
	return !errors.As(err, &refused) || refused.StatusCode == 0 || refused.StatusCode == http.StatusRequestTimeout || refused.StatusCode == http.StatusTooManyRequests || refused.StatusCode >= http.StatusInternalServerError
}
