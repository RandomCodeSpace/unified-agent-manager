package web

import (
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// signInWindow is how long attempts count against a client.
	signInWindow = 10 * time.Minute
	// signInPerClient is the attempts one client address may make per window;
	// an owner mistyping the token a few times stays well below it.
	signInPerClient = 10
	// signInGlobal is the attempts all clients together may make per window,
	// so many addresses cannot guess at speed. 300 per 10 minutes is about
	// 43,000 guesses a day, hopeless against even a minimum 24-character
	// token, yet far above what real sign-ins reach, so it only trips under
	// a brute-force run and never as a routine lockout.
	signInGlobal = 300
)

// signInLimiter counts sign-in token checks per client address
// and in total, in fixed windows. A blocked request is not checked at all.
// Clients can share one address, as behind a proxy on another machine, and
// many can use up the total, so a browser that signed in before (known) has
// its own count and no other: nobody else's wrong tries keep it out.
// Entries of other clients are created only while the global window has
// room, and expired ones are swept, so the map stays bounded.
type signInLimiter struct {
	mu  sync.Mutex
	now func() time.Time
	// known names the browser of a request that signed in before, or is "".
	known   func(*http.Request) string
	clients map[string]*signInCount
	global  signInCount
}

type signInCount struct {
	start time.Time
	n     int
}

func newSignInLimiter() *signInLimiter {
	return &signInLimiter{now: time.Now, known: func(*http.Request) string { return "" }, clients: map[string]*signInCount{}}
}

// wait returns how long until the window has room, or 0 when it has.
func (c *signInCount) wait(now time.Time, limit int) time.Duration {
	if now.Sub(c.start) >= signInWindow {
		c.start, c.n = now, 0
	}
	if c.n < limit {
		return 0
	}
	return c.start.Add(signInWindow).Sub(now)
}

// signInClient keys a request by its peer address. Behind a reverse proxy on
// loopback every peer is the proxy, so there the key is the rightmost
// X-Forwarded-For entry, the hop that proxy appended; any other peer's
// header is ignored, since a remote client could write anything in it.
func signInClient(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)
	if peer == nil {
		return host
	}
	if !peer.IsLoopback() {
		return clientKey(peer)
	}
	values := r.Header.Values("X-Forwarded-For")
	if len(values) == 0 {
		return clientKey(peer)
	}
	hops := strings.Split(values[len(values)-1], ",")
	if client := net.ParseIP(strings.TrimSpace(hops[len(hops)-1])); client != nil {
		return clientKey(client)
	}
	return clientKey(peer)
}

// clientKey is an IPv4 address, or an IPv6 address's /64: one host is
// usually given a whole /64, so a finer key would give it many budgets.
func clientKey(ip net.IP) string {
	if ip.To4() != nil {
		return ip.To4().String()
	}
	return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
}

// key is what r's attempts are counted under, and whether that is a known
// browser.
func (l *signInLimiter) key(r *http.Request) (key string, known bool) {
	if browser := l.known(r); browser != "" {
		return "browser " + browser, true
	}
	return signInClient(r), false
}

// admit records an attempt by r's client and returns 0, or returns how long
// to wait when the client, or all clients but the known browsers, are over
// the limit.
func (l *signInLimiter) admit(r *http.Request) time.Duration {
	key, known := l.key(r)
	l.mu.Lock()
	now := l.now()
	var wait time.Duration
	if !known {
		wait = l.global.wait(now, signInGlobal)
	}
	client := l.clients[key]
	if wait == 0 && client == nil {
		if len(l.clients) >= signInGlobal {
			for k, c := range l.clients {
				if now.Sub(c.start) >= signInWindow {
					delete(l.clients, k)
				}
			}
		}
		client = &signInCount{start: now}
		l.clients[key] = client
	}
	if wait == 0 {
		wait = client.wait(now, signInPerClient)
	}
	if wait == 0 {
		client.n++
		if !known {
			l.global.n++
		}
	}
	l.mu.Unlock()
	return wait
}

// setRetryAfter sets Retry-After to wait in whole seconds, rounded up.
func setRetryAfter(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(int((wait+time.Second-1)/time.Second)))
}

// succeeded clears r's client after a correct token, and gives back the
// attempt admit took from all clients.
func (l *signInLimiter) succeeded(r *http.Request) {
	key, known := l.key(r)
	l.mu.Lock()
	delete(l.clients, key)
	if !known && l.global.n > 0 {
		l.global.n--
	}
	l.mu.Unlock()
}
