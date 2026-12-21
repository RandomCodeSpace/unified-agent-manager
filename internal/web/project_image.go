package web

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/xml"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Only the relative name and a versioned, authenticated URL travel in Project
// events. The image is an immutable snapshot, never a path supplied by a client.
type projectImage struct {
	Path string `json:"path"`
	URL  string `json:"url"`
	mime string
	data []byte
}

const maxProjectImageBytes = 512 << 10

// Look for a dedicated override first, then app icons and logos in common
// locations. Never walk a checkout, run project code or follow remote links.
func findProjectImage(id, dir string) *projectImage {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	folders := []string{
		".uam", ".", "public", "static", "app", "src/app", "web/public", "frontend/public",
		"assets", "src/assets", "web/assets", "docs/assets",
	}
	names := []string{
		"icon.svg", "icon.png", "favicon.svg", "favicon.png", "apple-touch-icon.png", "icon-192.png",
		"favicon.ico", "logo.svg", "logo.png", "icon.webp", "logo.webp",
	}
	for _, folder := range folders {
		if info, err := root.Lstat(folder); err != nil || !info.IsDir() {
			continue
		}
		for _, name := range names {
			path := filepath.Join(folder, name)
			if image := readProjectImage(root, path); image != nil {
				image.URL = fmt.Sprintf("/api/projects/%s/icon?v=%x", url.PathEscape(id), sha256.Sum256(image.data))
				return image
			}
		}
	}
	return nil
}

func readProjectImage(root *os.Root, path string) *projectImage {
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > maxProjectImageBytes {
		return nil
	}
	f, err := root.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, maxProjectImageBytes+1))
	if err != nil || int64(len(data)) != info.Size() {
		return nil
	}
	mime := projectImageType(filepath.Ext(path), data)
	if mime == "" {
		return nil
	}
	return &projectImage{Path: path, mime: mime, data: data}
}

func projectImageType(ext string, data []byte) string {
	switch ext {
	case ".svg":
		var svg struct {
			XMLName xml.Name `xml:"http://www.w3.org/2000/svg svg"`
		}
		if xml.Unmarshal(data, &svg) == nil {
			return "image/svg+xml"
		}
	case ".png":
		if cfg, err := png.DecodeConfig(bytes.NewReader(data)); err == nil && cfg.Width <= 4096 && cfg.Height <= 4096 {
			return "image/png"
		}
	case ".ico":
		if len(data) >= 22 && bytes.HasPrefix(data, []byte{0, 0, 1, 0}) {
			count := int(binary.LittleEndian.Uint16(data[4:]))
			if count > 0 && 6+16*count < len(data) {
				return "image/x-icon"
			}
		}
	case ".webp":
		if http.DetectContentType(data) == "image/webp" {
			return "image/webp"
		}
	}
	return ""
}

func (img *projectImage) same(other *projectImage) bool {
	if img == nil || other == nil {
		return img == other
	}
	return img.URL == other.URL && img.Path == other.Path
}

// refreshProjectImage reads the registered folder, even for a Thread in a
// worktree. A slow scan cannot replace a newer result or a concurrent edit.
func (m *Manager) refreshProjectImage(id string) (Project, bool) {
	m.mu.Lock()
	p := m.projects[id]
	if p == nil {
		m.mu.Unlock()
		return Project{}, false
	}
	dir, previous, scratch := p.Dir, p.image, p.Scratch
	m.mu.Unlock()
	var image *projectImage
	if !scratch {
		image = findProjectImage(id, dir)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if p != m.projects[id] {
		return Project{}, false
	}
	if p.image == previous && !image.same(previous) {
		p.image = image
		m.publishProjectLocked(*p)
	}
	return *p, true
}

func (s *Server) handleProjectImage(w http.ResponseWriter, r *http.Request) {
	s.m.mu.Lock()
	var image *projectImage
	if p := s.m.projects[r.PathValue("id")]; p != nil {
		image = p.image
	}
	s.m.mu.Unlock()
	if image == nil {
		writeError(w, http.StatusNotFound, "project icon not found")
		return
	}
	// SVG is untrusted. Render only as an image, never as an active document.
	h := w.Header()
	h.Set(headerContentSecurity, "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
	h.Set(headerContentDisposition, "attachment")
	h.Set(headerContentType, image.mime)
	h.Set(headerCacheControl, "private, no-cache")
	h.Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(image.data)))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(image.data))
}
