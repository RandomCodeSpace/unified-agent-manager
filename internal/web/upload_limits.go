package web

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"time"
)

const (
	// maxUploads is the attachment uploads read at once: each is held in
	// memory until it is stored. A prompt carries maxAttachments.
	maxUploads = 16
	// uploadIdleWait is how long an upload may send nothing before it fails.
	// One that still sends, however slowly, goes on.
	uploadIdleWait = time.Minute
)

var (
	errTooManyUploads = newError(http.StatusTooManyRequests, "too many uploads at once; try again when some have finished")
	errUploadSignIn   = newError(http.StatusUnauthorized, "authentication required")
	errUploadStopped  = newError(http.StatusRequestTimeout, "the upload stopped; try again")
	errBackupUpload   = newError(http.StatusConflict, "another backup upload is running; try again when it has finished")
)

// uploadBody is an upload's body that fails once nothing comes for wait, or
// ctx ends: each read moves the connection's read deadline on.
type uploadBody struct {
	io.ReadCloser
	ctx  context.Context
	rc   *http.ResponseController
	wait time.Duration
}

func (b uploadBody) Read(p []byte) (int, error) {
	_ = b.rc.SetReadDeadline(time.Now().Add(b.wait))
	// Checked after the deadline: a sign-out ends ctx first and then sets its
	// own (openRequests.end), so it is seen here or ends the read. The server
	// reads no more of the body either.
	if b.ctx.Err() != nil {
		_ = b.rc.SetReadDeadline(time.Unix(1, 0))
		return 0, errUploadSignIn
	}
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
			r.Body = uploadBody{r.Body, r.Context(), http.NewResponseController(w), s.uploadWait}
			next(w, r)
		default:
			// The body stays unread: do not let a slow sender hold the connection.
			_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(loginReadWait))
			writeFailure(w, refusal)
		}
	}
}
