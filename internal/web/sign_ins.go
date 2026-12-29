package web

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// keptSignInFileName is the kept sign-in's file, next to sessions.json.
const keptSignInFileName = "web-kept-sign-in.json"

// keptSignIn is the one browser that stays signed in when the signing key
// changes under it: the one that signed out all the others or made a new
// access token. Its cookie and its file links keep the key they were signed
// with; every other one is signed with a key that is no longer accepted.
type keptSignIn struct {
	// Session is fileSession of its cookie.
	Session string `json:"session"`
	Key     []byte `json:"key"`
	// With names the signing key it was kept beside (keyName). Beside another
	// one, such as after uam web token set, it is signed out as well.
	With string `json:"with"`
}

// keyName names a signing key without giving it away.
func keyName(key []byte) string {
	sum := sha256.Sum256(append([]byte("uam-web-key-name|"), key...))
	return hex.EncodeToString(sum[:16])
}

// readKeptSignIn is the sign-in that the file at path has beside key. Without
// a readable one no browser is kept: it has to sign in again.
func readKeptSignIn(path string, key []byte) keptSignIn {
	data, err := os.ReadFile(path) // #nosec G304 -- UAM's own file next to its config.
	if errors.Is(err, fs.ErrNotExist) {
		return keptSignIn{}
	}
	var entries []keptSignIn
	if err == nil {
		err = json.Unmarshal(data, &entries)
	}
	if err != nil {
		log.Warn("the browser kept at the last sign-out of all others has to sign in again", "error", err)
		return keptSignIn{}
	}
	for _, kept := range entries {
		if kept.With == keyName(key) {
			return kept
		}
	}
	return keptSignIn{}
}

// keyFor is the key that session (fileSession) signs its cookie and its file
// links with: one key for as long as it lasts.
func (s *Server) keyFor(session string) []byte {
	s.keyMu.RLock()
	defer s.keyMu.RUnlock()
	if session != "" && session == s.kept.Session {
		return s.kept.Key
	}
	return s.signKey
}

// accessToken is the token sign-in takes, with the key its cookies get.
func (s *Server) accessToken() (token string, key []byte) {
	s.keyMu.RLock()
	defer s.keyMu.RUnlock()
	return s.token, s.signKey
}

// signOutOthers ends every sign-in but r's, with their file links, open
// requests and notifications, and returns the access token. A newToken takes
// the token's place; without one the signing secret is replaced. Either makes
// a new signing key. Threads are not touched. pushEndpoint is r's browser's
// own push subscription, "" for none. A token with an error means that the
// sign-out took effect but the notification settings could not be saved.
func (s *Server) signOutOthers(r *http.Request, newToken bool, pushEndpoint string) (string, error) {
	s.signOutMu.Lock()
	defer s.signOutMu.Unlock()
	// Another browser may have signed this one out while it waited.
	session := s.requestFileSession(r)
	if session == "" {
		return "", newError(http.StatusUnauthorized, "authentication required")
	}
	fresh, err := randomToken()
	if err != nil {
		return "", err
	}
	dir := s.m.configDir()
	token, secret := s.token, s.signSecret
	file := filepath.Join(dir, signingKeyFileName)
	if newToken {
		token, file = fresh, filepath.Join(dir, tokenFileName)
	} else {
		secret = fresh
	}
	key := signingKey(secret, token)
	kept := keptSignIn{Session: session, Key: s.keyFor(session), With: keyName(key)}
	// The file has the present entry and the coming one, each for its own
	// key. So whichever key is in place at the next start, the browser that
	// belongs to it is kept, also when uam ends between these two writes.
	err = writeKeptSignIns(filepath.Join(dir, keptSignInFileName), s.kept, kept)
	if err == nil {
		err = s.saveKey(file, fresh)
	}
	if err != nil {
		log.Error("web sign-out of all other browsers failed", "error", err)
		return "", newError(http.StatusInternalServerError, "the new key could not be saved, so nothing changed; check the free disk space and try again")
	}
	s.keyMu.Lock()
	s.token, s.signSecret, s.signKey, s.kept = token, secret, key, kept
	s.keyMu.Unlock()
	s.open.end(errSignedOut, func(r *openRequest) bool { return r.session != session })
	log.Info("web signed out all other browsers", "new_token", newToken)
	if err := s.m.push.keepOnly(pushEndpoint); err != nil {
		log.Warn("the signed-out browsers may still get notifications", "error", err)
		return token, &Error{Status: http.StatusInternalServerError, Code: "notifications_not_saved",
			Message: "Other browsers are signed out, but their notifications may continue. Check the disk and sign out the other browsers again."}
	}
	return token, nil
}

func writeKeptSignIns(path string, entries ...keptSignIn) error {
	data, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, keptSignInFileName+".tmp.*", data)
}

func randomToken() (string, error) {
	raw := make([]byte, tokenBytes)
	if _, err := io.ReadFull(rand.Reader, raw); err != nil {
		return "", fmt.Errorf("generate access token: %w", err)
	}
	return hex.EncodeToString(raw), nil
}

// maxSessionStreams is the event streams one sign-in may hold open. A page
// holds one or two, so this is some thirty pages.
const maxSessionStreams = 64

// Why a request ended before its client left.
var (
	errSignedOut      = errors.New("signed out")
	errSignInExpired  = errors.New("the sign-in expired")
	errStreamReplaced = errors.New("a newer stream took its place")
)

// openRequests are the API requests being answered, by the sign-in each came
// in under, so that ending a sign-in ends its streams and terminal commands
// too. An agent's work belongs to the service and is under no sign-in.
type openRequests struct {
	mu   sync.Mutex
	by   map[*openRequest]struct{}
	last uint64 // the number of the newest one
}

type openRequest struct {
	session string
	cancel  context.CancelCauseFunc
	// stream says that it is an event stream; number rises with each request.
	stream bool
	number uint64
	// conn is the request's own connection, nil when the server does not own
	// it: an event socket took it over, and closes it when its context ends.
	conn *http.ResponseController
	// mu keeps close off a connection that is done with this request and
	// may carry the next one.
	mu   sync.Mutex
	done bool
}

// openRequestKey is the context key of a request's own openRequest.
type openRequestKey struct{}

func openRequestOf(r *http.Request) *openRequest {
	open, _ := r.Context().Value(openRequestKey{}).(*openRequest)
	return open
}

// close ends the connection of a request that is still open.
func (o *openRequest) close() {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.done && o.conn != nil {
		_, _ = o.conn.SetReadDeadline(time.Unix(1, 0)), o.conn.SetWriteDeadline(time.Unix(1, 0))
	}
}

// keep has close leave the connection alone from here on.
func (o *openRequest) keep() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.done = true
}

// add records r. An event stream over maxSessionStreams ends the oldest one
// of its sign-in: after sleep or a lost connection that is one no page reads
// any more.
func (o *openRequests) add(r *openRequest) {
	var oldest *openRequest
	streams := 0
	o.mu.Lock()
	if o.by == nil {
		o.by = map[*openRequest]struct{}{}
	}
	o.last++
	r.number = o.last
	o.by[r] = struct{}{}
	if r.stream {
		for other := range o.by {
			if other.stream && other.session == r.session {
				if streams++; oldest == nil || other.number < oldest.number {
					oldest = other
				}
			}
		}
	}
	if streams <= maxSessionStreams {
		oldest = nil
	}
	delete(o.by, oldest)
	o.mu.Unlock()
	if oldest != nil {
		oldest.cancel(errStreamReplaced)
		oldest.close()
	}
}

func (o *openRequests) remove(r *openRequest) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.by, r)
}

// end ends every open request that ends names, for reason. None is waited
// for with mu held, which every API request takes, and all contexts end
// before the first connection does.
func (o *openRequests) end(reason error, ends func(*openRequest) bool) {
	o.mu.Lock()
	var ended []*openRequest
	for r := range o.by {
		if ends(r) {
			ended = append(ended, r)
		}
	}
	o.mu.Unlock()
	for _, r := range ended {
		r.cancel(reason)
	}
	for _, r := range ended {
		r.close()
	}
}

// holdOpen records r under its sign-in until done. The end of that sign-in,
// by a sign-out or its expiry, ends r's context with the reason as its cause;
// a sign-out ends its connection as well. The caller authenticates r after
// this, so no request slips between the two.
func (s *Server) holdOpen(w http.ResponseWriter, r *http.Request) (held *http.Request, done func()) {
	session, until := s.openSession(r)
	if session == "" {
		return r, func() {}
	}
	ctx, stop := r.Context(), context.CancelFunc(func() {})
	if !until.IsZero() {
		ctx, stop = context.WithDeadlineCause(ctx, until, errSignInExpired)
	}
	ctx, cancel := context.WithCancelCause(ctx)
	open := &openRequest{session: session, cancel: cancel, stream: eventStreamPath(r.URL.Path)}
	ctx = context.WithValue(ctx, openRequestKey{}, open)
	if socket, ok := w.(*socketStream); ok {
		socket.ctx = ctx // its end also ends a write that the page does not read
	} else if r.URL.Path != eventSocketPath {
		open.conn = http.NewResponseController(w)
	}
	s.open.add(open)
	return r.WithContext(ctx), func() {
		s.open.remove(open)
		open.keep()
		cancel(nil)
		stop()
	}
}

// openSession names the sign-in r comes in under and when it expires: its
// cookie's, or the one that the file key in its path (exp.session.mac) says
// it was issued under, whose expiry is not known. The key itself is checked
// by its route.
func (s *Server) openSession(r *http.Request) (session string, until time.Time) {
	if mac, exp, ok := s.sessionMAC(r); ok {
		return fileSession(mac), time.Unix(exp, 0)
	}
	for part := range strings.SplitSeq(r.URL.Path, "/") {
		if key := strings.Split(part, "."); len(key) == 3 && len(key[1]) == 2*fileSessionBytes && len(key[2]) == 2*sha256.Size {
			return key[1], time.Time{}
		}
	}
	return "", time.Time{}
}

// letRefusalOut keeps the end of r's sign-in off its connection from here on:
// the request is refused, and that answer still goes out.
func letRefusalOut(w http.ResponseWriter, r *http.Request) {
	if open := openRequestOf(r); open != nil {
		open.keep()
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	}
}

// signInEnded answers 401 when r's sign-in ended while its handler prepared
// the answer, so none of that is sent.
func signInEnded(w http.ResponseWriter, r *http.Request) bool {
	if r.Context().Err() == nil {
		return false
	}
	letRefusalOut(w, r)
	writeError(w, http.StatusUnauthorized, "authentication required")
	return true
}

// signOutBody is what handleSignOutOthers and handleNewAccessToken take: the browser's own push subscription.
type signOutBody struct {
	PushEndpoint string `json:"push_endpoint"`
}

// handleSignOutOthers is POST /api/logout/others.
func (s *Server) handleSignOutOthers(w http.ResponseWriter, r *http.Request) {
	var body signOutBody
	if !decodeBody(w, r, &body) {
		return
	}
	_, err := s.signOutOthers(r, false, body.PushEndpoint)
	writeNoContent(w, err)
}

// handleNewAccessToken is POST /api/access-token: it answers the new token,
// the only time the API gives one out.
func (s *Server) handleNewAccessToken(w http.ResponseWriter, r *http.Request) {
	var body signOutBody
	if !decodeBody(w, r, &body) {
		return
	}
	token, err := s.signOutOthers(r, true, body.PushEndpoint)
	if token == "" {
		writeFailure(w, err)
		return
	}
	// The new token is in use even if the notification settings could not be saved.
	reply := map[string]string{"token": token}
	if err != nil {
		reply["warning"] = err.Error()
	}
	writeJSON(w, http.StatusOK, reply)
}

func (s *Server) handleAuth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"authenticated": s.authenticated(r), "required": true})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	// Login needs no cookie, so bound how long and how much a client may send
	// before it is judged; slow senders must not hold connections open.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
	r.Body = http.MaxBytesReader(w, r.Body, maxLoginBytes)
	var body struct {
		Token string `json:"token"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if wait := s.signIns.admit(r); wait > 0 {
		log.Warn("web login limited", "remote", r.RemoteAddr, "client", signInClient(r))
		setRetryAfter(w, wait)
		writeError(w, http.StatusTooManyRequests, "too many sign-in attempts; try again later")
		return
	}
	// Compare digests: ConstantTimeCompare returns early on a length
	// mismatch, and an owner-set token's length is part of the secret.
	token, key := s.accessToken()
	given, want := sha256.Sum256([]byte(strings.TrimSpace(body.Token))), sha256.Sum256([]byte(token))
	if subtle.ConstantTimeCompare(given[:], want[:]) != 1 {
		log.Warn("web login rejected", "remote", r.RemoteAddr, "client", signInClient(r))
		writeError(w, http.StatusUnauthorized, "invalid access token")
		return
	}
	s.signIns.succeeded(r)
	now := time.Now().Unix()
	s.setCookie(w, r, cookieName, "/", sessionCookie(key, r.Host, now+cookieMaxAge), cookieMaxAge)
	s.setCookie(w, r, knownCookieName, "/api/login", knownCookie(key, r.Host, now+knownMaxAge), knownMaxAge)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	// The route is behind authentication, so the cookie verified: end its
	// session on the server too, or a copy of it would work until it expires.
	// Other browsers' cookies have their own MAC and stay signed in. The file
	// views opened under the session end with it. Its open requests end now,
	// but for this one.
	s.setCookie(w, r, cookieName, "/", "", -1)
	if mac, exp, ok := s.sessionMAC(r); ok {
		err := s.revoked.revoke(mac, exp, time.Now().Unix())
		session, asking := fileSession(mac), openRequestOf(r)
		s.open.end(errSignedOut, func(r *openRequest) bool { return r.session == session && r != asking })
		if err != nil {
			log.Warn("web logout: the signed-out session may come back after a restart", "error", err)
			writeError(w, http.StatusInternalServerError, "This browser is signed out, but UAM could not save the change. The sign-in may work again after a restart.")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
