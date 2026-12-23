package web

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"sync"
	"time"
)

const (
	// maxSessionStreams is the event streams one sign-in may hold open. A
	// page holds one or two, so this is some thirty pages.
	maxSessionStreams = 64
	// maxUploads is the attachment uploads read at once: each is held in
	// memory until it is stored. A prompt carries maxAttachments.
	maxUploads = 16
	// uploadIdleWait is how long an upload may send nothing before it fails.
	// One that still sends, however slowly, goes on.
	uploadIdleWait = time.Minute
)

// Why a request held for a sign-in ended before its client left.
var (
	errSignedOut      = errors.New("signed out")
	errSignInExpired  = errors.New("the sign-in expired")
	errStreamReplaced = errors.New("a newer stream took its place")
	errTooManyUploads = newError(http.StatusTooManyRequests, "too many uploads at once; try again when some have finished")
	errUploadStopped  = newError(http.StatusRequestTimeout, "the upload stopped; try again")
	errBackupUpload   = newError(http.StatusConflict, "another backup upload is running; try again when it has finished")
)

// sessionRequests are the requests that stay open, event streams and
// terminal commands, oldest first, by the MAC of the sign-in they came with.
// A request is checked when it starts, so without this set one would go on
// after Log out.
type sessionRequests struct {
	mu   sync.Mutex
	open map[string][]*sessionRequest
}

type sessionRequest struct {
	stream bool
	cancel context.CancelCauseFunc
}

// add records a request of the sign-in mac. A stream over maxSessionStreams
// ends the oldest one: after sleep or a lost connection that is one no page
// reads any more.
func (q *sessionRequests) add(mac string, r *sessionRequest) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.open == nil {
		q.open = map[string][]*sessionRequest{}
	}
	open := append(q.open[mac], r)
	streams, oldest := 0, 0
	for i, other := range slices.Backward(open) {
		if other.stream {
			streams, oldest = streams+1, i
		}
	}
	if r.stream && streams > maxSessionStreams {
		open[oldest].cancel(errStreamReplaced)
		open = slices.Delete(open, oldest, oldest+1)
	}
	q.open[mac] = open
}

func (q *sessionRequests) remove(mac string, r *sessionRequest) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if i := slices.Index(q.open[mac], r); i >= 0 {
		q.open[mac] = slices.Delete(q.open[mac], i, i+1)
	}
	if len(q.open[mac]) == 0 {
		delete(q.open, mac)
	}
}

// end cancels every open request of the sign-in mac for reason.
func (q *sessionRequests) end(mac string, reason error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, r := range q.open[mac] {
		r.cancel(reason)
	}
}

// forSession ties a request to its sign-in: its context also ends, with the
// reason as its cause, when that sign-in logs out or expires. An agent's work
// belongs to the service and is tied to no sign-in.
func (s *Server) forSession(stream bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		mac, exp, ok := s.sessionMAC(r)
		if !ok {
			// It logged out or expired since ServeHTTP checked it.
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		expiring, stop := context.WithDeadlineCause(r.Context(), time.Unix(exp, 0), errSignInExpired)
		defer stop()
		ctx, cancel := context.WithCancelCause(expiring)
		defer cancel(nil)
		held := &sessionRequest{stream: stream, cancel: cancel}
		s.requests.add(mac, held)
		defer s.requests.remove(mac, held)
		// A Log out since the check above did not end this request.
		if s.revoked.revoked(mac) {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		useStreamContext(w, ctx)
		next(w, r.WithContext(ctx))
	}
}

// signInEnded answers 401 when r's sign-in ended while its handler prepared
// the answer, so none of that is sent.
func signInEnded(w http.ResponseWriter, r *http.Request) bool {
	if r.Context().Err() == nil {
		return false
	}
	writeError(w, http.StatusUnauthorized, "authentication required")
	return true
}

// useStreamContext has an event socket under w write under ctx, so its end
// also ends a write the page does not read.
func useStreamContext(w http.ResponseWriter, ctx context.Context) {
	for {
		if socket, ok := w.(*socketStream); ok {
			socket.ctx = ctx
			return
		}
		outer, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return
		}
		w = outer.Unwrap()
	}
}

// uploadBody is an upload's body that fails once nothing comes for wait:
// each read moves the connection's read deadline on.
type uploadBody struct {
	io.ReadCloser
	rc   *http.ResponseController
	wait time.Duration
}

func (b uploadBody) Read(p []byte) (int, error) {
	_ = b.rc.SetReadDeadline(time.Now().Add(b.wait))
	n, err := b.ReadCloser.Read(p)
	switch {
	case err == nil:
	case errors.Is(err, os.ErrDeadlineExceeded):
		err = errUploadStopped
	default:
		// The body is read: the deadline is not for the work that follows.
		_ = b.rc.SetReadDeadline(time.Time{})
	}
	return n, err
}

// limitUploads runs next, whose body is an upload, while slots has room, and
// else answers with refusal.
func (s *Server) limitUploads(slots chan struct{}, refusal error, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
			r.Body = uploadBody{r.Body, http.NewResponseController(w), s.uploadWait}
			next(w, r)
		default:
			// The body stays unread: do not let a slow sender hold the connection.
			_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
			writeFailure(w, refusal)
		}
	}
}
