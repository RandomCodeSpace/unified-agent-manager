package web

import (
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// viewSecurity replaces the policy for a file of a Task's directory opened
	// in its own tab or the app's preview, such as an HTML report: its scripts run
	// and it loads what it likes, but without allow-same-origin its origin is
	// opaque, so it holds no cookie, cannot read this service's responses and
	// cannot reach the opener or navigate the top level.
	// connect-src and form-action 'none' stop fetch, WebSockets and form
	// posts, at the cost of calls to outside APIs. They do not keep the page's
	// data in: the address of an image, script or window it opens can carry
	// data to any host. In a tab of its own the page can also look like any
	// other, UAM's sign-in page included. A page is as trusted as its author.
	viewSecurity = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; connect-src 'none'; form-action 'none'; frame-ancestors 'self'"
	// mediaSecurity replaces viewSecurity for PDFs, audio and video: browsers
	// refuse to run their built-in PDF and media viewers in a sandboxed
	// document, and these types run no page script when served as their own
	// type under nosniff.
	mediaSecurity = "frame-ancestors 'self'"
	// fileKeyRoute is the view route under a file key (fileKey), the one
	// route that checks its own credential instead of the cookie.
	fileKeyRoute = "GET /api/sessions/{id}/files/key/{key}/{path...}"
)

// handleViewFile serves any file of the Task's directory, named by the path
// after view/ so that a page's relative links resolve to its siblings. Every
// response is sandboxed (viewSecurity); browser support for embedding a type
// varies, and a type the route does not display is a download. Files change,
// so each load revalidates. The cookie-checked view
// route redirects to the same path under a file key, which the sandboxed
// page's own requests then carry. That key opens the Thread's own folder. A
// file of a Project's folder, which the Thread's worktree does not have or
// which a reply names by its absolute path, gets a key for itself alone: the
// page that an agent wrote there reads nothing beside it.
func (s *Server) handleViewFile(w http.ResponseWriter, r *http.Request) {
	id, path, asked := r.PathValue("id"), r.PathValue("path"), r.URL.Query()
	// other is the Project that has the file, when that is not the Thread's.
	other := asked.Get("project")
	alone := other != ""
	if key := r.PathValue("key"); key != "" {
		alone = alone || !s.validFileKey(key, r.Host, id)
		if alone && !s.validFileKey(key, r.Host, oneFileScope(id, other, path)) || (s.secureRequest(r) && !s.validFileCookie(r, id)) {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
	} else {
		if roots, err := s.m.fileRoots(id); err == nil && !alone {
			alone = roots.viewFromProject(path)
		}
		scope := id
		if alone {
			scope = oneFileScope(id, other, path)
		}
		exp := time.Now().Add(fileKeyTTL).Unix()
		session := s.requestFileSession(r)
		key := fileKey(s.keyFor(session), r.Host, session, scope, exp)
		prefix := "/api/sessions/" + url.PathEscape(id) + "/files/key/"
		target := prefix + key + "/" + viewPath(path)
		if s.secureRequest(r) {
			setFileCookie(w, fileCookie(s.keyFor(session), r.Host, session, id, exp), prefix, int(fileKeyTTL/time.Second))
		}
		target += viewQuery(r)
		http.Redirect(w, r, target, http.StatusFound) // #nosec G710 -- a path under /api/sessions/ built from the route's escaped values; never another host.
		return
	}
	open := func(p string) (*ServedFile, error) { return s.m.ViewFile(id, p) }
	if alone {
		if roots, err := s.m.fileRoots(id); other == "" && err == nil {
			w.Header().Set(headerFromProject, roots.whyProject())
		}
		open = func(p string) (*ServedFile, error) {
			if p != path { // a page that is open alone is sent without the files beside it
				return nil, errFileNotFound
			}
			return s.m.ViewProjectFile(id, other, p)
		}
	}
	s.serveView(w, r, open, s.viewPolicy, "/api/sessions/"+url.PathEscape(id)+"/files/key/"+url.PathEscape(r.PathValue("key"))+"/")
}

// oneFileScope is what a file key for one file of a Project's folder is made
// for, in place of the Task id: the Project other, or the Thread's own for "".
func oneFileScope(id, other, path string) string {
	return "project-file|" + id + "|" + other + "|" + path
}

// viewQuery is the query a view or artifact route passes on when it redirects
// to a file key: a page's own parameters reach the page. What the key opens
// stays: its scope names the Project, so another one needs another key.
func viewQuery(r *http.Request) string {
	if query := r.URL.Query(); len(query) > 0 {
		return "?" + query.Encode()
	}
	return ""
}

// serveView answers a view or artifact route with the file at its path, read
// through open, under policy's Content-Security-Policy for its type: a folder
// named without its slash moves to the slashed path under base, the route's
// escaped prefix. A page to show, in a frame or a tab, is sent whole
// (servePage); every other request gets the file as it is.
func (s *Server) serveView(w http.ResponseWriter, r *http.Request, open fileOpener, policy func(string) string, base string) {
	f, err := open(r.PathValue("path"))
	if errors.Is(err, errViewFolder) {
		target := base + viewPath(r.PathValue("path")) + "/"
		http.Redirect(w, r, target, http.StatusFound) // #nosec G710 -- a path under /api/sessions/ built from the route's escaped values; never another host.
		return
	}
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer func() { _ = f.File.Close() }()
	if refuseAppCode(w, r) {
		return
	}
	h := w.Header()
	h.Set(headerContentType, f.MIME)
	h.Set(headerCacheControl, "private, no-cache")
	h.Set("ETag", fmt.Sprintf(`"%x-%x"`, f.Info.Size(), f.Info.ModTime().UnixNano()))
	h.Set(headerContentSecurity, policy(f.MIME))
	h.Set(headerFrameOptions, "SAMEORIGIN")
	disposition := "inline"
	if f.MIME == "application/octet-stream" || r.URL.Query().Get("download") == "1" {
		disposition = "attachment"
	}
	if value := mime.FormatMediaType(disposition, map[string]string{"filename": f.Info.Name()}); value != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, disposition)
	}
	if disposition == "inline" && strings.HasPrefix(f.MIME, "text/html") {
		switch dest := r.Header.Get("Sec-Fetch-Dest"); dest {
		case "iframe", "document":
			head := pageScript
			if dest == "iframe" && r.Pattern == artifactKeyRoute {
				head = "<style data-uam-theme>" + artifactTheme + "</style>" + head
			}
			servePage(w, r, f, open, head, r.Pattern == artifactKeyRoute)
			return
		}
	}
	http.ServeContent(w, r, "", f.Info.ModTime(), f.File)
}

// refuseAppCode refuses a file of a Thread, a grant or a published page to
// UAM's own page as code: a script, a style sheet, a worker. Such a file
// belongs to its own sandboxed page, whose opaque origin makes the page's
// requests cross-site. The kinds that are no code are listed, so a new kind
// is refused. A browser that sends neither header, as over plain HTTP from
// another machine, cannot be told apart.
func refuseAppCode(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Add("Vary", "Sec-Fetch-Site")
	w.Header().Add("Vary", "Sec-Fetch-Dest")
	if site := r.Header.Get("Sec-Fetch-Site"); site != "same-origin" && site != "same-site" {
		return false
	}
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "", "empty", "document", "iframe", "frame", "embed", "object", "image", "font", "audio", "video", "track":
		return false
	}
	writeError(w, http.StatusForbidden, "this file runs only in its own page")
	return true
}

// viewPath escapes a view route's file path segment by segment, keeping the
// separators so a page's relative links resolve to its siblings. A dot
// segment is escaped as well, so it stays part of the path the route passes on.
func viewPath(p string) string {
	segments := strings.Split(p, "/")
	for i, segment := range segments {
		if segment == "." || segment == ".." {
			segments[i] = strings.ReplaceAll(segment, ".", "%2E")
		} else {
			segments[i] = url.PathEscape(segment)
		}
	}
	return strings.Join(segments, "/")
}

// viewPolicy is the content security policy for a Task file served as mime.
func viewPolicy(mime string) string {
	if mime == "application/pdf" || strings.HasPrefix(mime, "video/") || strings.HasPrefix(mime, "audio/") {
		return mediaSecurity
	}
	return viewSecurity
}
