package web

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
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
// own push subscription, "" for none.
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
	s.open.endOthers(session)
	if err := s.m.push.keepOnly(pushEndpoint); err != nil {
		log.Warn("the signed-out browsers may still get notifications", "error", err)
	}
	log.Info("web signed out all other browsers", "new_token", newToken)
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

// openRequests are the API requests being answered, by the sign-in each came
// in under, so that ending a sign-in ends its streams too.
type openRequests struct {
	mu sync.Mutex
	by map[*openRequest]struct{}
}

type openRequest struct {
	session string
	cancel  context.CancelFunc
	// conn is the request's own connection, nil when the server does not own
	// it: an event socket took it over, and closes it when its context ends.
	conn *http.ResponseController
	// mu keeps close off a connection that is done with this request and
	// may carry the next one.
	mu   sync.Mutex
	done bool
}

// close ends the connection of a request that is still open.
func (o *openRequest) close() {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.done && o.conn != nil {
		_, _ = o.conn.SetReadDeadline(time.Unix(1, 0)), o.conn.SetWriteDeadline(time.Unix(1, 0))
	}
}

// endOthers ends every open request of another sign-in than session. None is
// waited for with mu held, which every API request takes, and all contexts
// end before the first connection does.
func (o *openRequests) endOthers(session string) {
	o.mu.Lock()
	var others []*openRequest
	for r := range o.by {
		if r.session != session {
			others = append(others, r)
		}
	}
	o.mu.Unlock()
	for _, r := range others {
		r.cancel()
	}
	for _, r := range others {
		r.close()
	}
}

// holdOpen records r under its sign-in until done. Ending that sign-in ends
// r's context, as when its browser goes away, and its connection. The caller
// authenticates r after this, so no request slips between the two.
func (s *Server) holdOpen(w http.ResponseWriter, r *http.Request) (held *http.Request, done func()) {
	session := s.openSession(r)
	if session == "" {
		return r, func() {}
	}
	ctx, cancel := context.WithCancel(r.Context())
	open := &openRequest{session: session, cancel: cancel}
	if _, inSocket := w.(*socketStream); !inSocket && r.URL.Path != eventSocketPath {
		open.conn = http.NewResponseController(w)
	}
	s.open.mu.Lock()
	if s.open.by == nil {
		s.open.by = map[*openRequest]struct{}{}
	}
	s.open.by[open] = struct{}{}
	s.open.mu.Unlock()
	return r.WithContext(ctx), func() {
		s.open.mu.Lock()
		delete(s.open.by, open)
		s.open.mu.Unlock()
		open.mu.Lock()
		open.done = true
		open.mu.Unlock()
		cancel()
	}
}

// openSession names the sign-in r comes in under: its cookie's, or the one
// that the file key in its path (exp.session.mac) says it was issued under.
// The key itself is checked by its route.
func (s *Server) openSession(r *http.Request) string {
	if session := s.requestFileSession(r); session != "" {
		return session
	}
	for part := range strings.SplitSeq(r.URL.Path, "/") {
		if key := strings.Split(part, "."); len(key) == 3 && len(key[1]) == 2*fileSessionBytes && len(key[2]) == 2*sha256.Size {
			return key[1]
		}
	}
	return ""
}

// signOutBody is what both routes take: the browser's own push subscription.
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
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": token})
}
