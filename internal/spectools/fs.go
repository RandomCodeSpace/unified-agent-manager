package spectools

import (
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"time"
)

// maxFileBytes caps one file read; a larger file reads as absent.
// maxEntries caps one directory listing.
const (
	maxFileBytes = 1 << 20
	maxEntries   = 1000
)

// tree reads files under one folder and never outside it: os.Root refuses
// paths and symbolic links that leave the folder, and every check below uses
// Lstat, so a link inside it is neither a folder nor a file.
type tree struct{ root *os.Root }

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

// read returns name's contents when it is a regular file of at most
// maxFileBytes.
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
	return string(b), true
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
// folders; at most limit.
func (t *tree) glob(base, pattern string, limit int) []string {
	var out []string
	var walk func(dir string, segs []string)
	walk = func(dir string, segs []string) {
		if len(out) >= limit || len(segs) == 0 {
			return
		}
		seg, rest := segs[0], segs[1:]
		if seg == "**" {
			walk(dir, rest)
			for _, d := range t.dirs(dir) {
				walk(path.Join(dir, d), segs)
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
				walk(p, rest)
			}
		}
	}
	walk(base, strings.Split(pattern, "/"))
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
