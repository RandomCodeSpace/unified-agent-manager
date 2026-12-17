// Package sourcebundle writes out the source tree the binary was built from.
//
// scripts/source-bundle writes bundle.tar.gz before a build: the git-visible
// tree, frontend source included, with ignored files left out. Release tags
// commit it, so a versioned go install carries it too. bundle.placeholder keeps
// source-only checkouts buildable without it.
package sourcebundle

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"embed"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"golang.org/x/mod/modfile"
	"golang.org/x/mod/module"
)

//go:embed bundle*
var embedded embed.FS

// bundle is what Write reads; tests replace it.
var bundle fs.FS = embedded

// ErrUnavailable means the binary was built without its source archive.
var ErrUnavailable = errors.New("this build does not bundle its source; build it with make build or make install, or go install a release tag")

// Result describes a written copy.
type Result struct {
	Files int
	// From is the module path of the bundled source, To the copy's.
	From, To string
}

// Write extracts the bundled source into dir, which must be empty or absent.
// A non-empty modulePath replaces the bundled module path in every text file,
// along with the repository path without its host and the module proxy's
// escaped form, so imports, build settings and links name the new location.
func Write(dir, modulePath string) (Result, error) {
	data, err := fs.ReadFile(bundle, "bundle.tar.gz")
	if errors.Is(err, fs.ErrNotExist) {
		return Result{}, ErrUnavailable
	}
	if err != nil {
		return Result{}, err
	}
	return extract(data, dir, modulePath)
}

func extract(archive []byte, dir, to string) (Result, error) {
	from, err := bundledModule(archive)
	if err != nil {
		return Result{}, err
	}
	if to == "" {
		to = from
	}
	if err := module.CheckPath(to); err != nil {
		return Result{}, fmt.Errorf("module path: %w", err)
	}
	r := newRewriter(from, to)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return Result{}, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return Result{}, err
	}
	if len(entries) > 0 {
		return Result{}, fmt.Errorf("%s is not empty", dir)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Result{}, err
	}
	defer func() { _ = root.Close() }()
	res := Result{From: from, To: to}
	err = eachEntry(archive, func(h *tar.Header, body io.Reader) error {
		name := filepath.FromSlash(path.Clean(h.Name))
		switch h.Typeflag {
		case tar.TypeXGlobalHeader:
			return nil
		case tar.TypeDir:
			return root.MkdirAll(name, 0o750)
		case tar.TypeReg:
			content, err := io.ReadAll(body)
			if err != nil {
				return err
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755
			}
			if err := root.MkdirAll(filepath.Dir(name), 0o750); err != nil {
				return err
			}
			if err := root.WriteFile(name, r.rewrite(content), mode); err != nil {
				return err
			}
			res.Files++
			return nil
		default:
			return fmt.Errorf("%s: unsupported archive entry type %q", h.Name, h.Typeflag)
		}
	})
	if err != nil {
		return Result{}, fmt.Errorf("write %s: %w", dir, err)
	}
	return res, nil
}

func bundledModule(archive []byte) (string, error) {
	var modulePath string
	err := eachEntry(archive, func(h *tar.Header, body io.Reader) error {
		if h.Typeflag != tar.TypeReg || path.Clean(h.Name) != "go.mod" {
			return nil
		}
		content, err := io.ReadAll(body)
		if err != nil {
			return err
		}
		modulePath = modfile.ModulePath(content)
		return nil
	})
	if err != nil {
		return "", err
	}
	if modulePath == "" {
		return "", errors.New("bundled source has no go.mod module path")
	}
	return modulePath, nil
}

func eachEntry(archive []byte, fn func(*tar.Header, io.Reader) error) error {
	zr, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return err
	}
	tr := tar.NewReader(zr)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := fn(h, tr); err != nil {
			return err
		}
	}
}

type replacement struct{ old, new []byte }

// rewriter replaces whole path matches: a match must not continue a longer
// name on either side, so github.com/a/b leaves github.com/a/bc alone.
type rewriter []replacement

func newRewriter(from, to string) rewriter {
	var r rewriter
	add := func(old, new string) {
		if old != "" && old != new {
			r = append(r, replacement{[]byte(old), []byte(new)})
		}
	}
	add(from, to)
	add(withoutHost(from), withoutHost(to))
	escFrom, errFrom := module.EscapePath(from)
	escTo, errTo := module.EscapePath(to)
	if errFrom == nil && errTo == nil && escFrom != from {
		add(escFrom, escTo)
	}
	// At one position the longest form wins: the full path before its suffix.
	sort.SliceStable(r, func(i, j int) bool { return len(r[i].old) > len(r[j].old) })
	return r
}

// withoutHost drops the first path element: owner/repo for a hosted repository.
func withoutHost(p string) string {
	_, rest, ok := strings.Cut(p, "/")
	if !ok {
		return ""
	}
	return rest
}

func (r rewriter) rewrite(b []byte) []byte {
	if len(r) == 0 || bytes.IndexByte(b, 0) >= 0 || !utf8.Valid(b) {
		return b
	}
	found := false
	for _, rep := range r {
		if bytes.Contains(b, rep.old) {
			found = true
			break
		}
	}
	if !found {
		return b
	}
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); {
		rep, ok := r.matchAt(b, i)
		if !ok {
			out = append(out, b[i])
			i++
			continue
		}
		out = append(out, rep.new...)
		i += len(rep.old)
	}
	return out
}

func (r rewriter) matchAt(b []byte, i int) (replacement, bool) {
	if i > 0 && (isNameByte(b[i-1]) || b[i-1] == '.') {
		return replacement{}, false
	}
	for _, rep := range r {
		end := i + len(rep.old)
		if bytes.HasPrefix(b[i:], rep.old) && (end == len(b) || !isNameByte(b[end])) {
			return rep, true
		}
	}
	return replacement{}, false
}

// isNameByte reports bytes that continue a path element. A dot may follow a
// match, as in repo.git or the end of a sentence, but not precede one.
func isNameByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '!'
}
