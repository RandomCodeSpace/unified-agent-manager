package web

import (
	"path/filepath"
	"slices"
	"time"
)

// repoPaths names a Thread's files as git lists them in one work tree.
type repoPaths struct {
	top, dir string            // resolved: the work tree and the Thread's folder
	folders  map[string]string // resolved folders, by the path given
}

func newRepoPaths(top, dir string) repoPaths {
	return repoPaths{resolvedPath(top), resolvedPath(dir), map[string]string{}}
}

// of returns the names in the work tree, slash-separated, of the file a tool
// gave as p, relative to the Thread's folder or absolute: its place once the
// links on the way to it are followed, then the path as written, which a
// folder since replaced by a link still has in git. A path outside the work
// tree has none. A link to a file is named itself, not its target.
func (r repoPaths) of(p string) []string {
	return r.names(r.real(p), rawJoin(r.dir, p))
}

// written is of for a file an edit tool wrote. Writing to a link changes
// the file it points to, so that file is named first.
func (r repoPaths) written(p string) []string {
	raw := rawJoin(r.dir, p)
	return r.names(resolvedPath(raw), r.real(p), raw)
}

// still is written for an edit that ended at at, with only the names that are
// sure to be the file it changed: a link on the way that is newer can have led
// to another file then, or not have been there.
func (r repoPaths) still(p string, at time.Time) []string {
	raw := rawJoin(r.dir, p)
	if place, sure := placeThen(raw, at); sure {
		return r.names(place, r.real(p), raw)
	}
	if _, sure := placeThen(filepath.Dir(raw), at); sure {
		return r.names(r.real(p), raw)
	}
	return r.names(raw)
}

// placeThen is resolvedPath, and whether path led there at at already: each link
// on the way is older. A program can say its time without the part of a
// millisecond.
func placeThen(path string, at time.Time) (place string, sure bool) {
	place, newest, known := followLinks(path)
	return place, known && !newest.After(at.Add(time.Millisecond))
}

// created are the names of the files that a Thread created, by when it did
// (threadChangedFiles.created).
func (r repoPaths) created(made map[string]time.Time) map[string]bool {
	names := map[string]bool{}
	for p, at := range made {
		sure := []string{rawJoin(r.dir, p)}
		if _, ok := placeThen(filepath.Dir(sure[0]), at); ok {
			sure = append(sure, r.real(p))
		}
		for _, name := range r.names(sure...) {
			names[name] = true
		}
	}
	return names
}

// edited are the names of the files that edits touched, with false for one that
// is not sure (still).
func (r repoPaths) edited(edits map[string]time.Time) map[string]bool {
	names := map[string]bool{}
	for p, at := range edits {
		sure := r.still(p, at)
		for _, name := range r.written(p) {
			names[name] = names[name] || slices.Contains(sure, name)
		}
	}
	return names
}

// real is p with the links in its folder resolved.
func (r repoPaths) real(p string) string {
	folder, name := filepath.Split(rawJoin(r.dir, p))
	real, ok := r.folders[folder]
	if !ok {
		real = resolvedPath(folder)
		r.folders[folder] = real
	}
	return filepath.Join(real, name)
}

// names are the paths inside the work tree, relative to it, each once.
func (r repoPaths) names(paths ...string) []string {
	var names []string
	for _, p := range paths {
		rel, err := filepath.Rel(r.top, p)
		if err != nil || !filepath.IsLocal(rel) || rel == "." {
			continue
		}
		if rel = filepath.ToSlash(rel); !slices.Contains(names, rel) {
			names = append(names, rel)
		}
	}
	return names
}
