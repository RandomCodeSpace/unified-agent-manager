// Package alerts sends uam's notices to one web address of the owner's, such
// as an ntfy topic, a Slack or Teams webhook or a script.
//
// The address can hold a secret. After it is saved only its host leaves this
// package: no answer, log line or failure has more of it.
package alerts

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	// sendTime bounds one request, its answer included.
	sendTime = 15 * time.Second
	// maxWaiting bounds the alerts that wait for the one being sent. More
	// are left out: an address that is down gets no backlog.
	maxWaiting    = 20
	maxURL        = 2048
	maxAnswer     = 4 << 10
	kindTest      = "test"
	testTitle     = "Test alert"
	unusableText  = "The saved address cannot be used. Enter it again."
	leftOutReason = "Too many alerts waited, so UAM left one out."
)

// The formats of an alert.
const (
	formatJSON = "json"
	formatText = "text"
	formatNtfy = "ntfy"
)

var (
	formats = []string{formatJSON, formatText, formatNtfy}
	// kinds are the notices, as the owner chooses them.
	kinds = []string{"question", "permission", "failed", "finished", "ship", "disk"}
)

// Core is what alerts need of the service.
type Core interface {
	// Alerts are the saved settings, with the address in clear.
	Alerts() (store.WebAlerts, error)
	// ChangeAlerts saves what change makes of them.
	ChangeAlerts(change func(*store.WebAlerts) error) error
	// Address is where a browser opens uam.
	Address() string
	// Warn writes a line to the log without a wait for the disk.
	Warn(msg string, fields ...any)
}

// Feature sends the notices it is given to the saved address.
type Feature struct {
	core   Core
	client *http.Client
	limit  time.Duration
	// pauses are the waits before the second and the third try.
	pauses []time.Duration
	// stopped ends with the service, or with Stop.
	stopped context.Context
	stop    context.CancelFunc
	// wake tells Run that an alert waits.
	wake chan struct{}
	// changing is held over a change of the settings and over a read of them,
	// so a read gets the settings with the term they are of.
	changing sync.Mutex
	// testing is held while a test alert is on its way.
	testing sync.Mutex

	// mu guards what follows. Its holder calls nothing of core and does not
	// wait: the service hands notices over under its own lock (Notify).
	mu sync.Mutex
	// on and skip are what Notify needs of the settings.
	on      bool
	skip    []string
	waiting []feature.Notice
	term    *term
	last    Result
}

// term is the time in which one address gets alerts. A new address, or
// turning alerts off, ends it with the attempt, the pause and the test that
// run in it, and nothing of it says any more how the last alert went.
type term struct {
	ctx context.Context
	end context.CancelFunc
}

// Result is how the last alert went, for the Health page. Failure is one of
// this package's own sentences, "" when the alert arrived.
type Result struct {
	At      time.Time
	Failure string
}

// New builds the alerts over core. They end with ctx.
func New(ctx context.Context, core Core) *Feature {
	f := &Feature{
		core: core, limit: sendTime, pauses: []time.Duration{2 * time.Second, 10 * time.Second}, wake: make(chan struct{}, 1),
		client: &http.Client{
			Transport: http.DefaultTransport.(*http.Transport).Clone(),
			// Another address must not get what this one's owner is to read.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	f.stopped, f.stop = context.WithCancel(ctx)
	f.beginLocked()
	return f
}

// Start reads the saved settings, before the first notice.
func (f *Feature) Start() error {
	a, err := f.core.Alerts()
	if err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.on, f.skip = a.On, a.Skip
	return nil
}

// Stop ends the alert or the test being sent, and Run.
func (f *Feature) Stop() { f.stop() }

// beginLocked begins a new term, in which nothing waits yet.
func (f *Feature) beginLocked() {
	if f.term != nil {
		f.term.end()
	}
	f.waiting, f.term = nil, &term{}
	f.term.ctx, f.term.end = context.WithCancel(f.stopped)
}

// current is the saved settings and the term they are of.
func (f *Feature) current() (store.WebAlerts, *term, error) {
	f.changing.Lock()
	defer f.changing.Unlock()
	a, err := f.core.Alerts()
	f.mu.Lock()
	defer f.mu.Unlock()
	return a, f.term, err
}

// Routes registers the alerts' HTTP routes.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/alerts", f.handleGet)
	mux.HandleFunc("PATCH /api/alerts", f.handleChange)
	mux.HandleFunc("POST /api/alerts/test", f.handleTest)
}

// View is the settings as a browser sees them.
type View struct {
	On bool `json:"on"`
	// Host is the saved address's host, "" without an address.
	Host   string `json:"host"`
	Format string `json:"format"`
	// Notices are the kinds that are sent.
	Notices []string `json:"notices"`
	// Error says why the saved address cannot be used.
	Error string `json:"error,omitempty"`
}

// Change is PATCH /api/alerts; an absent field changes nothing.
type Change struct {
	On *bool `json:"on"`
	// URL is a new address; "" removes the saved one and turns alerts off.
	URL     *string   `json:"url"`
	Format  *string   `json:"format"`
	Notices *[]string `json:"notices"`
}

func view(a store.WebAlerts) View {
	v := View{On: a.On, Host: host(a.URL), Format: format(a), Notices: []string{}, Error: a.URLError}
	for _, kind := range kinds {
		if !slices.Contains(a.Skip, kind) {
			v.Notices = append(v.Notices, kind)
		}
	}
	return v
}

// format is a's format; one of a newer version reads as plain JSON.
func format(a store.WebAlerts) string {
	if slices.Contains(formats, a.Format) {
		return a.Format
	}
	return formatJSON
}

func host(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Host
}

// Status is what the Health page says about alerts that are on.
type Status struct {
	On   bool
	Host string
	// Problem says why no alert can be sent, "" when one can.
	Problem string
	Last    Result
}

// Status is the state of the alerts now.
func (f *Feature) Status() Status {
	a, _, err := f.current()
	if err != nil || !a.On {
		return Status{}
	}
	st := Status{On: true, Host: host(a.URL), Last: f.Last()}
	if a.URL == "" {
		st.Problem = unusableText
	}
	return st
}

// Last is how the last alert since the start went; its time is zero before
// the first one.
func (f *Feature) Last() Result {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.last
}

// cleanURL checks an address the owner entered. Its errors never repeat it.
func cleanURL(address string) (string, error) {
	address = strings.TrimSpace(address)
	u, err := url.Parse(address)
	switch {
	case len(address) > maxURL:
		return "", feature.Errorf(http.StatusBadRequest, "the address is longer than %d characters", maxURL)
	case err != nil || u.Hostname() == "" || u.Opaque != "":
		return "", feature.Errorf(http.StatusBadRequest, "the address is not a web address, such as https://ntfy.example.com/my-topic")
	case u.Scheme == "http" && !loopback(u.Hostname()):
		return "", feature.Errorf(http.StatusBadRequest, "the address must start with https://; http:// works only for this computer (localhost)")
	case u.Scheme != "https" && u.Scheme != "http":
		return "", feature.Errorf(http.StatusBadRequest, "the address must start with https://")
	}
	u.Fragment, u.RawFragment = "", ""
	return u.String(), nil
}

func loopback(name string) bool {
	ip := net.ParseIP(name)
	return strings.EqualFold(name, "localhost") || ip != nil && ip.IsLoopback()
}

// apply makes c's change to a.
func (c Change) apply(a *store.WebAlerts) error {
	if c.URL != nil {
		a.URL, a.SealedURL, a.URLError = "", "", ""
		if strings.TrimSpace(*c.URL) == "" {
			a.On = false
		} else {
			address, err := cleanURL(*c.URL)
			if err != nil {
				return err
			}
			a.URL = address
		}
	}
	if c.Format != nil {
		if !slices.Contains(formats, *c.Format) {
			return feature.Errorf(http.StatusBadRequest, "format must be one of %s", strings.Join(formats, ", "))
		}
		a.Format = *c.Format
		if a.Format == formatJSON {
			a.Format = ""
		}
	}
	if c.Notices != nil {
		a.Skip = nil
		for _, kind := range *c.Notices {
			if !slices.Contains(kinds, kind) {
				return feature.Errorf(http.StatusBadRequest, "notices must be some of %s", strings.Join(kinds, ", "))
			}
		}
		for _, kind := range kinds {
			if !slices.Contains(*c.Notices, kind) {
				a.Skip = append(a.Skip, kind)
			}
		}
	}
	if c.On != nil {
		if *c.On && a.URL == "" {
			return feature.Errorf(http.StatusBadRequest, "enter an address first")
		}
		a.On = *c.On
	}
	return nil
}

func (f *Feature) handleGet(w http.ResponseWriter, _ *http.Request) {
	a, err := f.core.Alerts()
	feature.Respond(w, http.StatusOK)(view(a), err)
}

func (f *Feature) handleChange(w http.ResponseWriter, r *http.Request) {
	var c Change
	if !feature.DecodeBody(w, r, &c) {
		return
	}
	feature.Respond(w, http.StatusOK)(f.change(c))
}

// change saves c. A new address, or no alerts any more, ends the term.
func (f *Feature) change(c Change) (View, error) {
	f.changing.Lock()
	defer f.changing.Unlock()
	var saved store.WebAlerts
	var off bool
	if err := f.core.ChangeAlerts(func(a *store.WebAlerts) error {
		was := a.On
		if err := c.apply(a); err != nil {
			return err
		}
		saved, off = *a, was && !a.On
		return nil
	}); err != nil {
		return View{}, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.on, f.skip = saved.On, saved.Skip
	if c.URL != nil {
		f.last = Result{} // It was about the address before.
	}
	if c.URL != nil || off {
		f.beginLocked()
	}
	return view(saved), nil
}

// TestResult is the answer to POST /api/alerts/test.
type TestResult struct {
	OK bool `json:"ok"`
	// Text is what happened, in a sentence.
	Text string `json:"text"`
}

// handleTest sends one alert to the saved address now, once, also while
// alerts are off.
func (f *Feature) handleTest(w http.ResponseWriter, r *http.Request) {
	if !f.testing.TryLock() {
		feature.WriteError(w, http.StatusConflict, "a test alert is on its way; wait for its result")
		return
	}
	defer f.testing.Unlock()
	a, t, err := f.current()
	if err != nil {
		feature.WriteFailure(w, err)
		return
	}
	if a.URL == "" {
		feature.WriteError(w, http.StatusConflict, "enter an address first")
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer context.AfterFunc(t.ctx, cancel)()
	failure, _ := f.post(ctx, a, feature.Notice{Key: kindTest, Kind: kindTest, Title: testTitle, State: "Sent from UAM", URL: f.core.Address()})
	switch {
	case r.Context().Err() != nil:
		// The browser left: that says nothing about the address.
	case f.note(t, failure):
		result := TestResult{Text: failure}
		if failure == "" {
			result = TestResult{OK: true, Text: "The address took the test alert."}
		}
		feature.WriteJSON(w, http.StatusOK, result)
	case f.stopped.Err() != nil:
		feature.WriteError(w, http.StatusServiceUnavailable, "the uam web service is shutting down")
	default:
		feature.WriteJSON(w, http.StatusOK, TestResult{Text: "The settings changed during the test. Send it again."})
	}
}

// Notify takes n for the saved address when the owner wants its kind there.
// It does not wait and takes only this feature's own lock, so it is the one
// call the service makes while it holds its lock: thus alerts go in the order
// of their notices.
func (f *Feature) Notify(n feature.Notice) {
	if !f.take(n) {
		f.core.Warn("alert not sent", "reason", leftOutReason)
	}
}

// take puts n in the queue when the owner wants its kind there, and reports
// false when the queue is full.
func (f *Feature) take(n feature.Notice) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case !f.on || slices.Contains(f.skip, n.Kind):
		return true
	case len(f.waiting) == maxWaiting:
		f.last = Result{At: time.Now(), Failure: leftOutReason}
		return false
	}
	f.waiting = append(f.waiting, n)
	select {
	case f.wake <- struct{}{}:
	default:
	}
	return true
}

// Run sends the waiting alerts one after the other until the service stops.
// What goes wrong is for the Health page and changes nothing else.
func (f *Feature) Run() {
	for f.stopped.Err() == nil {
		if n, t, ok := f.next(); ok {
			f.send(t, n)
			continue
		}
		select {
		case <-f.wake:
		case <-f.stopped.Done():
		}
	}
}

// next takes the alert that waits longest, with the term it waited in.
func (f *Feature) next() (feature.Notice, *term, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.waiting) == 0 {
		return feature.Notice{}, nil, false
	}
	n := f.waiting[0]
	f.waiting = slices.Delete(f.waiting, 0, 1)
	return n, f.term, true
}

// send sends n, in as many tries as it needs and gets.
func (f *Feature) send(t *term, n feature.Notice) {
	for try := 0; ; try++ {
		// Read for each try: the owner may not want this kind any more.
		a, now, err := f.current()
		if err != nil || now != t || !a.On || slices.Contains(a.Skip, n.Kind) {
			return
		}
		failure, again := f.post(t.ctx, a, n)
		if failure == "" || !again || try == len(f.pauses) {
			if f.note(t, failure) && failure != "" {
				log.Warn("alert not sent", "reason", failure)
			}
			return
		}
		select {
		case <-time.After(f.pauses[try]):
		case <-t.ctx.Done():
			return
		}
	}
}

// note keeps how the last alert went, unless t ended meanwhile.
func (f *Feature) note(t *term, failure string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.term != t || t.ctx.Err() != nil {
		return false
	}
	f.last = Result{At: time.Now(), Failure: failure}
	return true
}

// post sends n to a's address once. failure is "" when the address took it,
// and again says that another try can help.
func (f *Feature) post(ctx context.Context, a store.WebAlerts, n feature.Notice) (failure string, again bool) {
	if a.URL == "" {
		return unusableText, false
	}
	ctx, cancel := context.WithTimeout(ctx, f.limit)
	defer cancel()
	req, err := request(ctx, a, n)
	if err != nil {
		return unusableText, false
	}
	resp, err := f.client.Do(req)
	if err != nil {
		return reason(err), true
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxAnswer))
	switch code := resp.StatusCode; {
	case code >= 200 && code < 300:
		return "", false
	case code >= 300 && code < 400:
		return "The address leads to another one. Enter that one.", false
	default:
		return fmt.Sprintf("The address answered with error %d.", code), code >= 500 || code == http.StatusTooManyRequests || code == http.StatusRequestTimeout
	}
}

// reason says why a request failed in uam's own words: the error itself
// repeats the address.
func reason(err error) string {
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var timeout net.Error
	switch {
	case errors.As(err, &dns) && !dns.IsTimeout:
		return "The host of the address was not found."
	case errors.As(err, &cert):
		return "The certificate of the address is not trusted."
	case errors.Is(err, syscall.ECONNREFUSED):
		return "The address refused the connection."
	case errors.As(err, &timeout) && timeout.Timeout():
		return fmt.Sprintf("The address did not answer in %d seconds.", int(sendTime.Seconds()))
	}
	return "The connection to the address failed."
}

// message is a plain JSON alert.
type message struct {
	// Key is the same for each try to send one notice.
	Key   string `json:"key"`
	Kind  string `json:"kind"`
	Title string `json:"title"`
	State string `json:"state"`
	URL   string `json:"url"`
}

// slackEscape escapes the characters Slack reads as markup.
var slackEscape = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// request is n as a's format has it.
func request(ctx context.Context, a store.WebAlerts, n feature.Notice) (*http.Request, error) {
	var body []byte
	var err error
	switch format(a) {
	case formatNtfy:
		body = []byte(n.State)
	case formatText:
		body, err = json.Marshal(map[string]string{"text": slackEscape.Replace(n.Title+": "+n.State) + "\n" + n.URL})
	default:
		body, err = json.Marshal(message(n))
	}
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "uam")
	if format(a) == formatNtfy {
		req.Header.Set("Content-Type", "text/plain; charset=utf-8")
		req.Header.Set("Title", mime.BEncoding.Encode("utf-8", n.Title))
		req.Header.Set("Click", n.URL)
		return req, nil
	}
	req.Header.Set("Content-Type", "application/json")
	return req, nil
}
