package spectools

import (
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// maxFileBytes caps one file read; a larger file reads as absent.
// maxEntries caps one directory listing. maxGlobDirs caps the folders all
// globs of one tree enter, and maxGlobDepth how far below its base one glob
// goes.
const (
	maxFileBytes = 1 << 20
	maxEntries   = 1000
	maxGlobDirs  = 256
	maxGlobDepth = 16
)

// tree reads files under one folder and never outside it: os.Root refuses
// paths and symbolic links that leave the folder, and every check below uses
// Lstat, so a link inside it is neither a folder nor a file.
type tree struct {
	root *os.Root
	// globDirs counts the folders globs entered.
	globDirs int
}

func openTree(dir string) *tree {
	if dir == "" {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	return &tree{root: root}
}

// openSpecsTree opens specs.Dir through the specs repo's root: the
// Project's folder must be a real folder in it, not a link, and the os.Root
// on the repo refuses a path that leaves it. Nil when it cannot be read.
func openSpecsTree(specs *Specs) *tree {
	if specs == nil || specs.Dir == "" || specs.Repo == "" {
		return nil
	}
	rel, err := filepath.Rel(specs.Repo, specs.Dir)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return nil
	}
	repo, err := os.OpenRoot(specs.Repo)
	if err != nil {
		return nil
	}
	defer func() { _ = repo.Close() }()
	if info, err := repo.Lstat(rel); err != nil || !info.IsDir() {
		return nil
	}
	root, err := repo.OpenRoot(rel)
	if err != nil {
		return nil
	}
	return &tree{root: root}
}

func (t *tree) close() {
	if t != nil {
		_ = t.root.Close()
	}
}

func (t *tree) lstat(name string) fs.FileInfo {
	if t == nil {
		return nil
	}
	info, err := t.root.Lstat(name)
	if err != nil {
		return nil
	}
	return info
}

// isDir reports whether name is a folder, not a link to one.
func (t *tree) isDir(name string) bool {
	info := t.lstat(name)
	return info != nil && info.IsDir()
}

// isFile reports whether name is a regular file, not a link to one.
func (t *tree) isFile(name string) bool {
	info := t.lstat(name)
	return info != nil && info.Mode().IsRegular()
}

// read returns name's contents, without a UTF-8 byte order mark, when it
// is a regular file of at most maxFileBytes.
func (t *tree) read(name string) (string, bool) {
	info := t.lstat(name)
	if info == nil || !info.Mode().IsRegular() || info.Size() > maxFileBytes {
		return "", false
	}
	f, err := t.root.Open(name)
	if err != nil {
		return "", false
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, maxFileBytes+1))
	if err != nil || len(b) > maxFileBytes {
		return "", false
	}
	return strings.TrimPrefix(string(b), "\ufeff"), true
}

// list returns name's entries, at most maxEntries, unsorted; nil when name
// is not a folder.
func (t *tree) list(name string) []fs.DirEntry {
	if !t.isDir(name) {
		return nil
	}
	f, err := t.root.Open(name)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	entries, _ := f.ReadDir(maxEntries)
	return entries
}

// dirs returns the names of name's subfolders, links excluded.
func (t *tree) dirs(name string) []string {
	var out []string
	for _, e := range t.list(name) {
		if e.Type().IsDir() {
			out = append(out, e.Name())
		}
	}
	return out
}

// modified is the latest modification time of folder name and its direct
// entries: a folder's own time changes only when entries come or go.
func (t *tree) modified(name string) time.Time {
	info := t.lstat(name)
	if info == nil {
		return time.Time{}
	}
	latest := info.ModTime()
	for _, e := range t.list(name) {
		if i, err := e.Info(); err == nil && i.ModTime().After(latest) {
			latest = i.ModTime()
		}
	}
	return latest
}

// newest returns the subfolder of parent modified last, skipping the names
// in skip; "" when there is none.
func (t *tree) newest(parent string, skip ...string) (string, time.Time) {
	var best string
	var at time.Time
	for _, name := range t.dirs(parent) {
		if contains(skip, name) {
			continue
		}
		m := t.modified(path.Join(parent, name))
		if best == "" || m.After(at) || m.Equal(at) && name > best {
			best, at = name, m
		}
	}
	return best, at
}

// glob returns the files under base that match pattern, a slash-separated
// path whose segments are path.Match patterns or "**" for any number of
// folders; at most limit. It goes at most maxGlobDepth folders below base,
// and stops when the tree's globs entered maxGlobDirs folders.
func (t *tree) glob(base, pattern string, limit int) []string {
	var segs []string
	for _, seg := range strings.Split(pattern, "/") {
		if seg != "**" || len(segs) == 0 || segs[len(segs)-1] != "**" {
			segs = append(segs, seg)
		}
	}
	var out []string
	var walk func(dir string, depth int, segs []string)
	enter := func(dir string, depth int, segs []string) {
		if depth <= maxGlobDepth && t.globDirs < maxGlobDirs {
			t.globDirs++
			walk(dir, depth, segs)
		}
	}
	walk = func(dir string, depth int, segs []string) {
		if len(out) >= limit || len(segs) == 0 {
			return
		}
		seg, rest := segs[0], segs[1:]
		if seg == "**" {
			walk(dir, depth, rest)
			for _, d := range t.dirs(dir) {
				enter(path.Join(dir, d), depth+1, segs)
			}
			return
		}
		for _, e := range t.list(dir) {
			if ok, _ := path.Match(seg, e.Name()); !ok {
				continue
			}
			p := path.Join(dir, e.Name())
			switch {
			case len(rest) == 0 && e.Type().IsRegular():
				if len(out) < limit && !contains(out, p) {
					out = append(out, p)
				}
			case len(rest) > 0 && e.Type().IsDir():
				enter(p, depth+1, rest)
			}
		}
	}
	if t != nil {
		walk(base, 0, segs)
	}
	return out
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}
