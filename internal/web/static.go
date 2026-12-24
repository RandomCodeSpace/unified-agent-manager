package web

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
)

// The placeholder keeps source-only checkouts buildable; release tags include dist.
//
//go:embed all:dist*
var embedded embed.FS

const (
	// frameDocument is the only response with another policy: the document
	// Mermaid renders in (docs/reference/web-design-notes.md, "Diagrams in a sandboxed frame"). The page
	// embeds it with sandbox="allow-scripts" and no allow-same-origin, so its
	// origin is opaque: it holds no cookie and, with connect-src 'none', can
	// reach no route. Its requests carry no cookie either, so a sign-in proxy in
	// front of the service would answer a separate script with a redirect to
	// its login page: the one script is inline, and framePolicy allows exactly
	// that script by its hash. Inline styles are allowed because Mermaid's SVG
	// needs them.
	frameDocument = "diagram-frame.html"
	// indexDocument is the app's page, served for every client-side route.
	indexDocument = "index.html"
	// serviceWorker is the app's service worker; it must sit at the root to
	// control the whole app.
	serviceWorker = "sw.js"
	noCache       = "no-cache"
)

var (
	embeddedFrameOnce     sync.Once
	embeddedFrameSecurity string
	embeddedFrameETag     string
)

// embeddedFramePolicy caches framePolicy for the compile-time embedded dist
// assets so NewServer does not re-hash the multi-megabyte frame document.
func embeddedFramePolicy(assets fs.FS) (policy, etag string) {
	embeddedFrameOnce.Do(func() {
		frame, _ := fs.ReadFile(assets, frameDocument)
		embeddedFrameSecurity, embeddedFrameETag = framePolicy(frame)
	})
	return embeddedFrameSecurity, embeddedFrameETag
}

// framePolicy returns the frame document's policy, which allows the document's
// one inline script by its SHA-256 (no script without one), and a weak
// validator for the document; weak, since it may be sent gzipped.
func framePolicy(doc []byte) (policy, etag string) {
	script := "'none'"
	if _, rest, ok := bytes.Cut(doc, []byte("<script>")); ok {
		if code, _, ok := bytes.Cut(rest, []byte("</script>")); ok {
			sum := sha256.Sum256(code)
			script = "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		}
	}
	sum := sha256.Sum256(doc)
	return "default-src 'none'; script-src " + script + "; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
		fmt.Sprintf(`W/"%x"`, sum[:12])
}

// handleStatic serves the embedded single-page application: real files as
// themselves, anything else that looks like an app route as index.html, and
// never a directory listing.
func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" {
		name = indexDocument
	}
	if s.serveAsset(w, r, name) {
		return
	}
	if path.Ext(name) != "" {
		http.NotFound(w, r)
		return
	}
	if !s.serveAsset(w, r, indexDocument) {
		http.NotFound(w, r)
	}
}

func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, name string) bool {
	f, err := s.assets.Open(name)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}
	content, ok := f.(io.ReadSeeker)
	if !ok {
		return false
	}
	switch name {
	case indexDocument:
		w.Header().Set(headerCacheControl, noCache)
	case serviceWorker:
		// The service worker (push and notification clicks only, no caching):
		// revalidated, so a new version reaches every browser.
		w.Header().Set(headerCacheControl, noCache)
	case "manifest.webmanifest":
		// The web app manifest: its type is not in Go's built-in table, and it is
		// revalidated so a changed name or icon reaches installed apps.
		w.Header().Set(headerContentType, "application/manifest+json")
		w.Header().Set(headerCacheControl, noCache)
	case frameDocument:
		// The document carries the whole renderer: revalidated, it costs a 304.
		h := w.Header()
		h.Set(headerContentSecurity, s.diagramFramePolicy())
		h.Set(headerFrameOptions, "SAMEORIGIN")
		h.Set(headerCacheControl, noCache)
		h.Set("ETag", s.frameETag)
	default:
		switch ext := path.Ext(name); {
		case strings.HasPrefix(name, "assets/"):
			// Vite names every file under assets/ by its content hash.
			w.Header().Set(headerCacheControl, "public, max-age=31536000, immutable")
		case path.Dir(name) == "." && (ext == ".png" || ext == ".svg"):
			// App icons keep their names: cached for a day, not for good.
			w.Header().Set(headerCacheControl, "public, max-age=86400")
		}
	}
	if sibling := s.precompressed(w, r, name); sibling != nil {
		defer func() { _ = sibling.Close() }()
		content = sibling.(io.ReadSeeker)
	}
	http.ServeContent(w, r, name, info.ModTime(), content)
	return true
}

// precompressed opens the build's compressed copy of name (web/scripts/precompress.ts)
// that the request accepts, brotli before gzip, and sets its encoding and type.
// Ranges keep the identity bytes, as response compression does, and so does a
// name whose type its extension does not tell, so that no type is sniffed from
// compressed bytes. Caching and validators stay as set for name.
func (s *Server) precompressed(w http.ResponseWriter, r *http.Request, name string) fs.File {
	h := w.Header()
	kind := h.Get(headerContentType)
	if kind == "" {
		kind = mime.TypeByExtension(path.Ext(name))
	}
	if kind == "" || r.Header.Get("Range") != "" {
		return nil
	}
	accepted := r.Header.Values(headerAcceptEncoding)
	for _, c := range [...]struct{ coding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}} {
		if !acceptsCoding(accepted, c.coding) {
			continue
		}
		f, err := s.assets.Open(name + c.suffix)
		if err != nil {
			continue
		}
		if _, ok := f.(io.ReadSeeker); !ok {
			_ = f.Close()
			continue
		}
		h.Set(headerContentType, kind)
		h.Set(headerContentEncoding, c.coding)
		return f
	}
	return nil
}
