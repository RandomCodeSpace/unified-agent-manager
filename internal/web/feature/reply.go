package feature

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"syscall"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Error is a failure with the HTTP status the server reports for it.
type Error struct {
	Status  int
	Message string
	// ProjectID names the existing Project when adding a directory that
	// already has one.
	ProjectID string
	// Code classifies a refusal, such as utility_paused. Refs lists what it
	// refused over, such as the Projects that share a name.
	Code string
	Refs []string
	// Pending is the unsaved git work a settle or archive was refused over,
	// and Uncommitted the names of the files that are in no commit, also for
	// a worktree that was not removed.
	Pending     *GitPending
	Uncommitted *Uncommitted
	// Cause is the error behind the failure, for errors.Is; nil when none.
	Cause error
	// format is the message as the source has it, before Errorf filled it in.
	format string
}

func (e *Error) Error() string { return e.Message }

func (e *Error) Unwrap() error { return e.Cause }

// GitPending is a repository's unsaved work: Uncommitted counts changed
// tracked files, Unpushed the commits HEAD has that no remote-tracking
// branch has. A repository without remotes has nowhere to push, so its
// commits do not count.
type GitPending struct {
	Uncommitted int `json:"uncommitted"`
	Unpushed    int `json:"unpushed"`
}

// Uncommitted names files that are in no commit: how many there are, new ones
// included, and the first of them. Incomplete says that not all could be read,
// so there can be more than Total.
type Uncommitted struct {
	Total      int               `json:"total"`
	Files      []UncommittedFile `json:"files"`
	Incomplete bool              `json:"incomplete,omitempty"`
}

// UncommittedFile is one of them. Status is as in the list of changes, or
// ignored for a file or a folder (it ends with a slash) that Git leaves out.
type UncommittedFile struct {
	Path    string `json:"path"`
	OldPath string `json:"old_path,omitempty"`
	Status  string `json:"status"`
}

// Errorf is an Error with a status and a message.
func Errorf(status int, format string, args ...any) *Error {
	return &Error{Status: status, Message: fmt.Sprintf(format, args...), format: format}
}

// Reason is why err refused something, for the log: its code, or its message
// as the source has it. What the message was filled in with stays out: it can be
// a name, a path or a program's own words.
func Reason(err error) string {
	var e *Error
	switch {
	case err == nil:
		return ""
	case !errors.As(err, &e):
		return "internal error"
	case e.Code != "":
		return e.Code
	case e.format != "" && e.format != "%s":
		return e.format
	}
	return http.StatusText(e.Status)
}

// ErrShuttingDown refuses, or ends, what a service that stops does not do any
// more.
var ErrShuttingDown = Errorf(http.StatusServiceUnavailable, "the uam web service is shutting down")

// ErrorStatus is the HTTP status and message of err; an error that is not
// an Error is reported as internal, without its text.
func ErrorStatus(err error) (int, string) {
	var e *Error
	if errors.As(err, &e) {
		return e.Status, e.Message
	}
	if errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT) {
		return http.StatusServiceUnavailable, "UAM could not save this: the disk has no space left. Free some space, then try again."
	}
	return http.StatusInternalServerError, "internal error"
}

// maxErrorRunes is how much of another program's error text is shown.
const maxErrorRunes = 300

// ShortError is provider error text made safe and short enough to show.
func ShortError(err error) string {
	return displaytext.Clip(displaytext.Sanitize(err.Error()), maxErrorRunes)
}

// WriteJSON answers v with status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Debug("write web response failed", "error", err)
	}
}

// DecodeBody decodes r's body, one JSON value, into v. A body it cannot take
// is answered as a failure and gives false.
func DecodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return Decode(w, json.NewDecoder(r.Body), v)
}

// Decode is DecodeBody for a decoder of the request's body.
func Decode(w http.ResponseWriter, dec *json.Decoder, v any) bool {
	if err := dec.Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			WriteError(w, http.StatusRequestEntityTooLarge, "request body is too large")
			return false
		}
		WriteError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		WriteError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

// Respond answers v with status, or err as a failure:
// Respond(w, http.StatusOK)(f.Find(ctx, q, "")).
func Respond(w http.ResponseWriter, status int) func(any, error) {
	return func(v any, err error) {
		if err != nil {
			WriteFailure(w, err)
			return
		}
		WriteJSON(w, status, v)
	}
}

// WriteError answers msg as a failure with status.
func WriteError(w http.ResponseWriter, status int, msg string) {
	WriteJSON(w, status, map[string]string{"error": msg})
}

// WriteFailure answers err: an Error with its status, its code and what it
// refused over, any other error as an internal one that is logged.
func WriteFailure(w http.ResponseWriter, err error) {
	status, msg := ErrorStatus(err)
	if status == http.StatusInternalServerError {
		log.Error("web request failed", "error", err)
	}
	var e *Error
	if !errors.As(err, &e) {
		WriteError(w, status, msg)
		return
	}
	body := map[string]any{"error": msg}
	if e.ProjectID != "" {
		body["project_id"] = e.ProjectID
	}
	if e.Code != "" {
		body["code"] = e.Code
	}
	if len(e.Refs) > 0 {
		body["refs"] = e.Refs
	}
	if e.Pending != nil {
		body["git_pending"] = e.Pending
	}
	if e.Uncommitted != nil {
		body["uncommitted"] = e.Uncommitted
	}
	WriteJSON(w, status, body)
}
