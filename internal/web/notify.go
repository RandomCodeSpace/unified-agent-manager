package web

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Notices tell the owner a Task needs them or finished: a "notify" event to
// every open page, which shows a browser notification when that page is
// hidden or shows another Task, and a Web Push message to every subscribed
// browser, whose service worker shows it even with no page open. A disk that
// is nearly full is announced the same way (disk_low.go).
const (
	noticeQuestion   = "question"
	noticePermission = "permission"
	noticeFailed     = "failed"
	noticeFinished   = "finished"
	noticeShip       = "ship"

	pushFileName = "web-push.json"
	// maxPushSubscriptions bounds the stored browsers; the oldest goes first.
	maxPushSubscriptions = 20
	// pushTTL is how long a push service keeps an undelivered notice: a
	// browser offline for longer gets nothing stale.
	pushTTL = 30 * 60
	// pushSendWait bounds one push service request.
	pushSendWait = 15 * time.Second
	// maxNoticeText caps the Task name and the question title in a notice.
	maxNoticeText     = 100
	maxPushEndpoint   = 2048
	defaultSubscriber = "uam@localhost"
)

// noticeEvent is the "notify" stream event: one per transition, with the
// same seq in every page, so pages can show it once between them.
type noticeEvent struct {
	Seq       uint64 `json:"seq"`
	SessionID string `json:"session_id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Body      string `json:"body,omitempty"`
	// Ask is the ID of the request that Body names, which a page compares with
	// the one that waits by the time it shows the notice.
	Ask string `json:"ask,omitempty"`
	// Key names the notice in every page and in its push (noticeKey).
	Key string `json:"key"`
}

// noticeKey is the one name of a notice: pages claim it so it shows once,
// and the service worker reports the pushes it showed by it.
func noticeKey(id, kind string, seq uint64) string {
	return fmt.Sprintf("%s:%s:%d", id, kind, seq)
}

// pushPayload is what the service worker receives: the Task's name and
// question title only, never transcript text or a credential.
type pushPayload struct {
	Title string `json:"title"`
	Body  string `json:"body,omitempty"`
	Task  string `json:"task"`
	Kind  string `json:"kind"`
	// Key names this notice as pages know it (noticeKey), so a page that
	// saw it shown skips its own.
	Key string `json:"key"`
	// Badge is how many Tasks need the owner, for the app icon.
	Badge int `json:"badge"`
}

// noticeKind is what a Task's summary calls for: needs you (a question, a
// permission, a failure, a Ship that is stuck), finished (the turn completed,
// nothing it started still runs and no queued prompt waits to run next), or
// nothing. A settled or archived Task calls for nothing.
func noticeKind(s SessionSummary) string {
	if s.Stage != StageActive {
		return ""
	}
	switch s.State {
	case StateAwaitingPermission:
		return noticePermission
	case StateAwaitingAnswer:
		return noticeQuestion
	case StateFailed:
		if s.Retry != nil {
			return "" // uam goes on by itself
		}
		return noticeFailed
	}
	if s.Ship.needsYou() {
		return noticeShip
	}
	switch s.State {
	case StateCompleted:
		if s.SubagentsRunning == 0 && s.BackgroundTasksRunning == 0 && s.Queued == 0 {
			return noticeFinished
		}
	}
	return ""
}

// finishedHoldWait is how long a Finished notice waits after a completed
// turn's last background task ended: Copilot usually starts a turn of its
// own at once to report the task, and that turn's end is the one Finished.
var finishedHoldWait = 3 * time.Second

// noteEndLocked marks s unread when its turn ended while no visible page
// showed it. It runs from changedLocked before the summary is published. The
// owner knows an end they caused: their Stop, or a Deny no reply followed.
func (m *Manager) noteEndLocked(s *webSession, before, after SessionSummary) {
	ended := s.turnEnded(before, after) && after.StopReason != stopOwner && after.Denied == ""
	if failedOrInterrupted(after.State) {
		// Also without a turn, when the conversation does not open.
		// A retry uam gave up is news too: the wait had no notice.
		ended = !failedOrInterrupted(before.State) || s.retry.gaveUp
	}
	if !ended {
		return
	}
	s.unseenEnd = !m.onScreenLocked(s.id)
	m.persistLocked(s)
}

// markReadLocked clears s's unread mark, for every page: the owner saw how
// its last turn ended. Reading is not Task activity, so updated_at stays.
// Only an active Task counts, so viewing a settled or archived one writes
// nothing. s may be nil.
func (m *Manager) markReadLocked(s *webSession) {
	if s == nil || !s.unseenEnd {
		return
	}
	before := m.summaryLocked(s)
	s.unseenEnd = false
	if s.stage == StageActive {
		m.persistLocked(s)
		m.changedLocked(s, before)
	}
}

// MarkRead marks the named Threads as read; an unknown one is skipped.
func (m *Manager) MarkRead(ids []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, id := range ids {
		m.markReadLocked(m.sessions[id])
	}
}

// noticeLocked announces s when its summary moved into a notice kind it was
// not in before. It runs from changedLocked with the published summary.
func (m *Manager) noticeLocked(s *webSession, before, after SessionSummary) {
	kind := noticeKind(after)
	if kind == noticeFinished && s.queue.sending != nil {
		// The queue's head left it to be sent: its turn is starting.
		kind = ""
	}
	if kind != noticeFinished && s.finishedHold != nil {
		// A turn started in time: its own end announces the Thread.
		s.finishedHold.Stop()
		s.finishedHold = nil
	}
	if kind == "" || kind == noticeKind(before) || m.closed {
		return
	}
	if kind == noticeFailed && before.Retry != nil && !s.retry.gaveUp && !s.budget.limit.Reached {
		return // the owner ended the wait
	}
	if kind == noticeFinished && noticeKind(before) == noticeShip {
		// A stuck Ship moves on; no turn ended.
		return
	}
	if kind == noticeFinished && before.State == StateStarting {
		// Opening a finished Thread's conversation again (a page viewing it
		// after a restart) ends no turn.
		return
	}
	if kind == noticeFinished && before.State == StateCompleted && before.BackgroundTasksRunning > 0 {
		m.holdFinishedLocked(s)
		return
	}
	m.announceLocked(s, kind, after)
}

// holdFinishedLocked announces s as finished after finishedHoldWait unless
// a turn starts first (noticeLocked stops the hold). The caller holds mu.
func (m *Manager) holdFinishedLocked(s *webSession) {
	var hold *time.Timer
	hold = time.AfterFunc(finishedHoldWait, func() {
		defer log.Recover("finished notice", &m.mu)
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.finishedHold != hold {
			return
		}
		s.finishedHold = nil
		if after := m.summaryLocked(s); !m.closed && m.sessions[s.id] == s && noticeKind(after) == noticeFinished && s.queue.sending == nil {
			m.announceLocked(s, noticeFinished, after)
		}
	})
	s.finishedHold = hold
}

// announceLocked sends s's notice of kind to every page, to the owner's web
// address (alerts) and, unless a page shows s, to every subscribed browser.
// The caller holds mu.
func (m *Manager) announceLocked(s *webSession, kind string, after SessionSummary) {
	title, body := noticeText(s, kind, after.Ask)
	ask := ""
	if body != "" {
		ask = after.Ask.ID
	}
	payload := m.tellPagesLocked(s.id, kind, title, body, ask)
	m.alert(feature.Notice{Key: payload.Key, Kind: kind, Title: noticeName(s), State: noticeLabels[kind], URL: m.address.ThreadURL(s.id)})
	// The owner is looking at the Task: no push. A service worker shows
	// every push it gets (browsers penalise or replace silent ones), so the
	// decision is made here.
	if m.onScreenLocked(s.id) {
		return
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("push notification", &m.mu)
		defer m.wg.Done()
		m.pushNotice(payload)
	}()
}

// tellPagesLocked sends a notice to every page and returns its push. id is
// the Task's, or names a full disk (disk_low.go): an older service worker
// shows no notice without one. The caller holds mu.
func (m *Manager) tellPagesLocked(id, kind, title, body, ask string) pushPayload {
	m.broadcastLocked("notify", "", func(seq uint64) any {
		return noticeEvent{Seq: seq, SessionID: id, Kind: kind, Title: title, Body: body, Ask: ask, Key: noticeKey(id, kind, seq)}
	})
	m.count("notices_" + kind)
	// broadcastLocked took the next seq whether or not a page listens.
	return pushPayload{Title: title, Body: body, Task: id, Kind: kind, Key: noticeKey(id, kind, m.seq), Badge: m.needsYouLocked()}
}

// pushNotice sends payload to every subscribed browser.
func (m *Manager) pushNotice(payload pushPayload) {
	if m.push.send(m.ctx, payload) {
		m.count("notices_pushed")
	}
}

// maxPageID bounds the id a page names its streams with.
const maxPageID = 64

// validPageID accepts the ids pages make: letters, digits, '-' and '_'.
func validPageID(page string) bool {
	if page == "" || len(page) > maxPageID {
		return false
	}
	return strings.IndexFunc(page, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '-' && r != '_'
	}) < 0
}

// notePage names the browser tab sub's stream belongs to.
func (m *Manager) notePage(sub *Subscriber, page string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sub.page = page
}

// SetViewing records the Task page shows while it is visible, "" when it
// shows none or is hidden, and marks that Task read. It holds for the page's
// open streams; a stream that ends takes it along.
func (m *Manager) SetViewing(page, task string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for sub := range m.subs {
		if sub.page == page {
			sub.viewing, sub.visible = task, task != ""
		}
	}
	if m.onScreenLocked(task) {
		m.markReadLocked(m.sessions[task])
		// A page whose stream was cut says again what it showed all the time.
		if m.gitlab.pages[page] != task {
			m.gitLabLookAtLocked(task, true)
		}
	}
	if m.gitlab.pages == nil || len(m.gitlab.pages) >= 1000 {
		m.gitlab.pages = make(map[string]string)
	}
	m.gitlab.pages[page] = task
}

// setVisible records that page is visible, also when it shows no Task, until
// its next SetViewing.
func (m *Manager) setVisible(page string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for sub := range m.subs {
		if sub.page == page {
			sub.visible = true
		}
	}
}

// pageVisibleLocked reports whether the owner has a visible page.
func (m *Manager) pageVisibleLocked() bool {
	for sub := range m.subs {
		if sub.page != "" && sub.visible {
			return true
		}
	}
	return false
}

// onScreenLocked reports whether a visible page shows Task id.
func (m *Manager) onScreenLocked(id string) bool {
	for sub := range m.subs {
		if sub.page != "" && sub.viewing == id {
			return true
		}
	}
	return false
}

// handleViewing is POST /api/viewing with {"page","task","visible"}: the Task
// a visible page shows ("" for none), so it is read and its notices are not
// pushed, and whether the page is visible, which an older page leaves out.
func (s *Server) handleViewing(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Page    string `json:"page"`
		Task    string `json:"task"`
		Visible bool   `json:"visible"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if !validPageID(body.Page) || len(body.Task) > maxPageID*2 {
		writeError(w, http.StatusBadRequest, "invalid page or task")
		return
	}
	s.m.SetViewing(body.Page, body.Task)
	if body.Visible {
		s.m.setVisible(body.Page)
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleRead is POST /api/read with {"tasks"}: Home's Mark all as read, for
// the Threads it listed.
func (s *Server) handleRead(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Tasks []string `json:"tasks"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	s.m.MarkRead(body.Tasks)
	w.WriteHeader(http.StatusNoContent)
}

func failedOrInterrupted(state string) bool { return state == StateFailed || state == StateInterrupted }

// watchedLocked reports whether a page has Task id open.
func (m *Manager) watchedLocked(id string) bool {
	for sub := range m.subs {
		if sub.session == id {
			return true
		}
	}
	return false
}

// needsYouLocked is the Task list's Needs you count, which the app badge
// carries: active Tasks waiting on a request, ones whose Ship is stuck, and
// failed or interrupted ones, but for those that wait to start again. Opening
// one repairs nothing, so it counts until a new turn, or until it is settled.
func (m *Manager) needsYouLocked() int {
	n := 0
	for _, s := range m.sessions {
		if s.stage != StageActive {
			continue
		}
		switch st := s.state(); {
		case st == StateAwaitingPermission || st == StateAwaitingAnswer || s.shipViewLocked().needsYou():
			n++
		case failedOrInterrupted(st) && s.retry.pending == nil && !m.waitsLocked(s):
			n++
		}
	}
	return n
}

var noticeLabels = map[string]string{
	noticeQuestion:   "Needs answer",
	noticePermission: "Needs permission",
	noticeFailed:     "Error",
	noticeFinished:   "Finished",
	noticeShip:       "Ship stuck",
}

// noticeName is the Thread as a notice names it.
func noticeName(s *webSession) string { return clipNotice(cmp.Or(s.name, s.title, "New thread")) }

// noticeText is the notice's title, "<Thread>: <state label>" in the words
// the Thread list uses, and its body, for a Thread that needs the owner: the
// question, or a permission's kind with the first words of its command. A
// notice also passes the browser's push service and shows on a locked
// screen, so arguments, paths and addresses stay in UAM, and with them why a
// Ship is stuck.
func noticeText(s *webSession, kind string, ask *Ask) (title, body string) {
	title = noticeName(s) + ": " + noticeLabels[kind]
	if ask != nil && (kind == noticeQuestion || kind == noticePermission) {
		body = ask.Title
		if words := commandWords(s.asks.shownCommand); kind == noticePermission && words != "" {
			body += ": " + words
		}
		body = clipNotice(body)
	}
	return title, body
}

// maxNoticeWord bounds a word of a command in a notice.
const maxNoticeWord = 40

var (
	noticeWord    = regexp.MustCompile(`^[\w./+-]+$`)
	noticeSetting = regexp.MustCompile(`^[A-Za-z_]\w*=[\w./+-]*$`)
	noticeAction  = regexp.MustCompile(`^[a-z][a-z-]*$`)
)

// noticeTools are the programs whose first argument is an action, not data.
var noticeTools = []string{"cargo", "docker", "gh", "git", "glab", "go", "kubectl", "npm", "pnpm", "yarn"}

// commandWords names command in a notice: the program without its folder,
// and the action of a tool in noticeTools. Plain settings before the program
// and a plain cd are skipped. It is "" when the program is not a plain word.
func commandWords(command string) string {
	words := strings.Fields(command[:min(len(command), 1024)])
	if len(words) > 3 && words[0] == "cd" && noticeWord.MatchString(words[1]) && words[2] == "&&" {
		words = words[3:]
	}
	for len(words) > 0 && noticeSetting.MatchString(words[0]) {
		words = words[1:]
	}
	if len(words) == 0 {
		return ""
	}
	program := path.Base(strings.TrimRight(words[0], ";"))
	if !noticeWord.MatchString(program) || len(program) > maxNoticeWord {
		return ""
	}
	if len(words) > 1 && slices.Contains(noticeTools, program) && noticeAction.MatchString(words[1]) && len(words[1]) <= maxNoticeWord {
		return program + " " + words[1]
	}
	return program
}

// clipNotice folds whitespace and keeps at most maxNoticeText characters.
func clipNotice(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if r := []rune(text); len(r) > maxNoticeText {
		return strings.TrimSpace(string(r[:maxNoticeText-1])) + "…"
	}
	return text
}

// pushSubscription is one browser's Web Push subscription. Subscriber is the
// page's origin when it is https (Apple's push service wants one), used as
// the VAPID contact.
type pushSubscription struct {
	webpush.Subscription
	Subscriber string    `json:"subscriber,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
}

// pushFile is web-push.json in the config directory, owner-only: the VAPID
// key pair, generated once, the subscribed browsers and what they were told.
type pushFile struct {
	PublicKey     string             `json:"public_key"`
	PrivateKey    string             `json:"private_key"`
	Subscriptions []pushSubscription `json:"subscriptions,omitempty"`
	// FullDisks are the full disks that were announced and have no space yet
	// (disk_low.go). DiskFull is their record from before they had names.
	FullDisks []string `json:"full_disks,omitempty"`
	DiskFull  bool     `json:"disk_full,omitempty"`
}

// pushStore keeps web-push.json; it is read on first use.
type pushStore struct {
	records *store.Records
	mu      sync.Mutex
	path    string
	loaded  bool
	file    pushFile
	// unsaved is file.FullDisks while the file cannot be read (disk_low.go).
	unsaved []string
	// dirty is set while the last save failed: the disk check saves again
	// (setFullDisks), so a browser that was signed out stays forgotten.
	dirty bool
	// client sends to push services; tests replace it.
	client webpush.HTTPClient
}

func (p *pushStore) loadLocked() error {
	if p.loaded {
		return nil
	}
	if p.path == "" {
		return errors.New("push settings have no location")
	}
	data, err := p.records.Read(p.path) // #nosec G304 -- UAM's own file next to its config.
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case errors.Is(err, store.ErrSealed):
		// The next save keeps the old value aside.
		log.Warn("the saved push settings cannot be opened; browsers must turn on notifications again", "error", err)
	case err != nil:
		return fmt.Errorf("read push settings: %w", err)
	default:
		if err := json.Unmarshal(data, &p.file); err != nil {
			return fmt.Errorf("read push settings %s: %w", p.path, err)
		}
	}
	p.loaded = true
	return nil
}

func (p *pushStore) saveLocked() error {
	p.dirty = true
	data, err := json.MarshalIndent(p.file, "", "  ") // #nosec G117 -- web-push.json holds the VAPID private key on purpose; it is written owner-only (0600).
	if err != nil {
		return err
	}
	dir := filepath.Dir(p.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create push settings directory: %w", err)
	}
	if err := p.records.Write(p.path, pushFileName+".tmp.*", data); err != nil {
		return fmt.Errorf("write push settings: %w", err)
	}
	p.dirty = false
	return nil
}

// publicKey returns the VAPID public key, generating and storing the key
// pair the first time.
func (p *pushStore) publicKey() (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return "", err
	}
	if p.file.PublicKey != "" && p.file.PrivateKey != "" {
		return p.file.PublicKey, nil
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return "", fmt.Errorf("generate push keys: %w", err)
	}
	was := p.file
	p.file.PrivateKey, p.file.PublicKey = private, public
	// Subscriptions belong to the old key; they cannot be sent to.
	p.file.Subscriptions = nil
	if err := p.saveLocked(); err != nil {
		p.file = was
		return "", err
	}
	return public, nil
}

// subscribe stores sub, replacing the browser's earlier subscription. ctx is
// the request's: signOutOthers ends it before keepOnly, so a browser signed
// out while it asked is not added behind that.
func (p *pushStore) subscribe(ctx context.Context, sub pushSubscription) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ctx.Err() != nil {
		return newError(http.StatusUnauthorized, "authentication required")
	}
	if err := p.loadLocked(); err != nil {
		return err
	}
	if p.file.PrivateKey == "" {
		return &Error{Status: http.StatusConflict, Message: "push keys are missing; reload the page"}
	}
	was := p.file.Subscriptions
	subs := slices.DeleteFunc(slices.Clone(was), func(s pushSubscription) bool { return s.Endpoint == sub.Endpoint })
	subs = append(subs, sub)
	if extra := len(subs) - maxPushSubscriptions; extra > 0 {
		subs = subs[extra:]
	}
	p.file.Subscriptions = subs
	if err := p.saveLocked(); err != nil {
		p.file.Subscriptions = was // the page says it is off
		return err
	}
	return nil
}

// unsubscribe forgets the subscription at endpoint, if stored.
func (p *pushStore) unsubscribe(endpoint string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return err
	}
	n := len(p.file.Subscriptions)
	p.file.Subscriptions = slices.DeleteFunc(p.file.Subscriptions, func(s pushSubscription) bool { return s.Endpoint == endpoint })
	if len(p.file.Subscriptions) == n {
		return nil
	}
	return p.saveLocked()
}

// keepOnly forgets every subscription but the one at endpoint: the browsers
// signOutOthers ended are not told about Threads any more.
func (p *pushStore) keepOnly(endpoint string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return err
	}
	n := len(p.file.Subscriptions)
	p.file.Subscriptions = slices.DeleteFunc(p.file.Subscriptions, func(s pushSubscription) bool { return s.Endpoint != endpoint })
	if len(p.file.Subscriptions) == n && !p.dirty {
		return nil
	}
	return p.saveLocked()
}

// send pushes payload to every subscription, one at a time, and forgets
// the ones the push service says are gone (404, 410). Failures are logged
// without the endpoint, which is a capability URL. It reports whether a
// push service accepted the notice for at least one subscription.
func (p *pushStore) send(ctx context.Context, payload pushPayload) (sent bool) {
	p.mu.Lock()
	if err := p.loadLocked(); err != nil {
		p.mu.Unlock()
		log.Warn("web push skipped", "error", err)
		return
	}
	subs := slices.Clone(p.file.Subscriptions)
	public, private, client := p.file.PublicKey, p.file.PrivateKey, p.client
	p.mu.Unlock()
	if len(subs) == 0 || private == "" {
		return
	}
	if client == nil {
		client = &http.Client{Timeout: pushSendWait}
	}
	urgency := webpush.UrgencyHigh
	if payload.Kind == noticeFinished {
		urgency = webpush.UrgencyNormal
	}
	// A Topic replaces a still-undelivered notice of the same Task.
	sum := sha256.Sum256([]byte(payload.Task))
	topic := hex.EncodeToString(sum[:16])
	var gone []string
	for _, sub := range subs {
		if ctx.Err() != nil {
			return
		}
		// A fresh message each time: the library pads it in place.
		message, err := json.Marshal(payload)
		if err != nil {
			return
		}
		sendCtx, cancel := context.WithTimeout(ctx, pushSendWait)
		resp, err := webpush.SendNotificationWithContext(sendCtx, message, &sub.Subscription, &webpush.Options{
			HTTPClient: client, Subscriber: cmp.Or(sub.Subscriber, defaultSubscriber), Topic: topic, TTL: pushTTL,
			Urgency: urgency, VAPIDPublicKey: public, VAPIDPrivateKey: private,
		})
		if err != nil {
			cancel()
			log.Warn("web push failed", "error", redactPushError(err, sub.Endpoint))
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		cancel()
		switch {
		case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
			gone = append(gone, sub.Endpoint)
		case resp.StatusCode < 200 || resp.StatusCode > 299:
			log.Warn("web push refused", "status", resp.StatusCode, "service", pushService(sub.Endpoint))
		default:
			sent = true
		}
	}
	for _, endpoint := range gone {
		if err := p.unsubscribe(endpoint); err != nil {
			log.Warn("forget an expired web push subscription failed", "error", err)
		}
	}
	return sent
}

// pushService is an endpoint's host, safe to log.
func pushService(endpoint string) string {
	if u, err := url.Parse(endpoint); err == nil {
		return u.Host
	}
	return ""
}

// redactPushError keeps the endpoint's path out of a logged error.
func redactPushError(err error, endpoint string) string {
	return strings.ReplaceAll(err.Error(), endpoint, pushService(endpoint))
}

// validPushSubscription checks what a browser sent: an https endpoint and
// the P-256 public key and 16-byte secret Web Push encryption needs.
func validPushSubscription(sub webpush.Subscription) bool {
	u, err := url.Parse(sub.Endpoint)
	if err != nil || len(sub.Endpoint) > maxPushEndpoint || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return false
	}
	key, auth := decodePushKey(sub.Keys.P256dh), decodePushKey(sub.Keys.Auth)
	return len(key) == 65 && key[0] == 4 && len(auth) == 16
}

func decodePushKey(s string) []byte {
	for _, enc := range []*base64.Encoding{base64.RawURLEncoding, base64.URLEncoding, base64.RawStdEncoding, base64.StdEncoding} {
		if b, err := enc.DecodeString(s); err == nil {
			return b
		}
	}
	return nil
}

// handlePushKey is GET /api/push: the VAPID public key a browser subscribes with.
func (s *Server) handlePushKey(w http.ResponseWriter, _ *http.Request) {
	key, err := s.m.push.publicKey()
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"public_key": key})
}

// handlePushSubscribe is POST /api/push/subscribe: store this browser's
// subscription (the PushSubscription's JSON).
func (s *Server) handlePushSubscribe(w http.ResponseWriter, r *http.Request) {
	var body webpush.Subscription
	if !decodeBody(w, r, &body) {
		return
	}
	if !validPushSubscription(body) {
		writeError(w, http.StatusBadRequest, "invalid push subscription")
		return
	}
	sub := pushSubscription{Subscription: body, CreatedAt: time.Now().UTC()}
	if origin := r.Header.Get("Origin"); strings.HasPrefix(origin, "https://") {
		sub.Subscriber = origin
	}
	writeNoContent(w, s.m.push.subscribe(r.Context(), sub))
}

// handlePushUnsubscribe is POST /api/push/unsubscribe with {"endpoint"}.
func (s *Server) handlePushUnsubscribe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Endpoint string `json:"endpoint"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	writeNoContent(w, s.m.push.unsubscribe(body.Endpoint))
}
