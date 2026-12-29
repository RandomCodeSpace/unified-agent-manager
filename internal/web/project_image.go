package web

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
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

// maxTrackedImages is how many tracked files findProjectImage looks at.
const maxTrackedImages = 20

// projectImageNames are the files that can be a Project's image, best first.
var projectImageNames = []string{
	"icon.svg", "icon.png", "favicon.svg", "favicon.png", "apple-touch-icon.png", "icon-192.png",
	"favicon.ico", "logo.svg", "logo.png", "icon.webp", "logo.webp",
}

// Look for a dedicated override first, then app icons and logos in common
// locations, then in the files that git tracks. Never walk a checkout, run
// project code or follow remote links.
func findProjectImage(ctx context.Context, id, dir string) *projectImage {
	if ctx.Err() != nil {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	folders := []string{
		".uam", ".", "public", "static", "app", "src/app", "web/public", "frontend/public",
		"assets", "src/assets", "web/assets", "docs/assets",
	}
	found := func(path string) *projectImage {
		image := readProjectImage(root, path)
		if image != nil {
			image.URL = fmt.Sprintf("/api/projects/%s/icon?v=%x", url.PathEscape(id), sha256.Sum256(image.data))
		}
		return image
	}
	for _, folder := range folders {
		if info, err := root.Lstat(folder); err != nil || !info.IsDir() {
			continue
		}
		for _, name := range projectImageNames {
			if image := found(filepath.Join(folder, name)); image != nil {
				return image
			}
		}
	}
	for _, path := range trackedProjectImages(ctx, dir) {
		if image := found(path); image != nil {
			return image
		}
	}
	return nil
}

// trackedProjectImages are the files with an image's name that git tracks in
// dir: the nearest to dir first, then the best name. A folder of tests or of
// other projects' code has no image of this Project. Git answers from its
// index, so a large checkout costs no more.
func trackedProjectImages(ctx context.Context, dir string) []string {
	git, err := execpath.Resolve("git")
	if err != nil {
		return nil
	}
	args := []string{"ls-files", "--cached", "-z", "--"}
	for _, name := range projectImageNames {
		args = append(args, ":(glob)**/"+name)
	}
	raw, code, _, err := runGit(ctx, git, dir, maxFileListBytes, args...)
	if err != nil || code != 0 {
		return nil
	}
	paths := slices.DeleteFunc(strings.Split(string(raw), "\x00"), func(path string) bool {
		return path == "" || slices.ContainsFunc(strings.Split(filepath.Dir(path), "/"), func(folder string) bool {
			switch folder {
			case "node_modules", "vendor", "third_party", "test", "tests", "testdata", "fixtures", "examples":
				return true
			}
			return false
		})
	})
	slices.SortFunc(paths, func(a, b string) int {
		return cmp.Or(
			cmp.Compare(strings.Count(a, "/"), strings.Count(b, "/")),
			cmp.Compare(slices.Index(projectImageNames, filepath.Base(a)), slices.Index(projectImageNames, filepath.Base(b))),
			cmp.Compare(a, b))
	})
	paths = slices.Compact(paths) // git names a file in conflict once for each side
	return paths[:min(len(paths), maxTrackedImages)]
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
			XMLName xml.Name `xml:"http://www.w3.org/2000/svg svg"` // svgNamespace
		}
		if svgDecoder(data).Decode(&svg) == nil {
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

var svgEntity = regexp.MustCompile(`<!ENTITY\s+([\w.:-]+)\s+(?:"([^"]*)"|'([^']*)')`)

const svgNamespace = "http://www.w3.org/2000/svg"

// svgDecoder reads what drawing programs write too: an older encoding, and
// names for its namespaces. Neither makes the text much longer than the file,
// which can come from anywhere: only the name of SVG's own namespace stands for
// its text, any other name of the file for none, and the encoding is told once.
func svgDecoder(data []byte) *xml.Decoder {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.Entity = make(map[string]string)
	for _, m := range svgEntity.FindAllSubmatch(data, -1) {
		value := string(m[2]) + string(m[3])
		if value != svgNamespace {
			value = ""
		}
		d.Entity[string(m[1])] = value
	}
	told := false
	d.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) {
		if told {
			return nil, errors.New("a second encoding")
		}
		told = true
		// Each byte as a letter of its own: the tags are ASCII, and no other
		// word of the file is used.
		raw, err := io.ReadAll(in)
		text := make([]rune, len(raw))
		for i, b := range raw {
			text[i] = rune(b)
		}
		return strings.NewReader(string(text)), err
	}
	return d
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
		image = findProjectImage(m.ctx, id, dir)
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
