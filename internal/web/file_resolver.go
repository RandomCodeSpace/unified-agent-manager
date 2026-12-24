package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/toolargs"
)

const (
	maxResolvePaths     = toolargs.MaxPaths
	maxResolvePathBytes = toolargs.MaxPathBytes
	maxResolveBodyBytes = 512 << 10
)

// resolvedFile answers one path. Exists says whether Path itself names a
// readable file of the Thread's folder. When it does not, Target may name the
// one file a bare name (`gen.py`) or a partial path (`lib/gen.py`) means, with
// Kind "file" and Exists false, so a client that predates Target links nothing.
// A folder the tree route lists is Kind "directory", also with Exists false.
// Search says the Thread's folder must be searched for the name, which a
// request with "search" does. Matches are the first files that a name can
// mean when it means several, with Kind "unavailable", and More says that
// there are others. FromProject says that the file or folder is in
// the Project's folder, and why (worktreeRemoved, worktreeLacks). Project says
// that an absolute path names the file Target of that Project's folder.
type resolvedFile struct {
	Path   string `json:"path"`
	Exists bool   `json:"exists"`
	Kind   string `json:"kind"`
	Target string `json:"target,omitempty"`
	Search bool   `json:"search,omitempty"`

	Matches []string `json:"matches,omitempty"`
	More    bool     `json:"more,omitempty"`

	FromProject string       `json:"from_project,omitempty"`
	Project     *fileProject `json:"project,omitempty"`
}

func validResolvePath(path string) bool { return toolargs.ValidPath(path) }

func (s *Server) handleResolveFiles(w http.ResponseWriter, r *http.Request) {
	// Read the complete bounded envelope so an oversized trailing suffix also
	// returns 413, and reject invalid UTF-8 before JSON replaces it with U+FFFD.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxResolveBodyBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
		} else {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
		}
		return
	}
	var req struct {
		Paths  []string `json:"paths"`
		Search bool     `json:"search"`
	}
	if !utf8.Valid(body) || json.Unmarshal(body, &req) != nil || len(req.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "paths must be a nonempty array of file paths")
		return
	}
	paths := make([]string, 0, min(len(req.Paths), maxResolvePaths))
	seen := make(map[string]bool)
	for _, path := range req.Paths {
		if !validResolvePath(path) {
			writeError(w, http.StatusBadRequest, "invalid file path")
			return
		}
		if !seen[path] {
			if len(paths) == maxResolvePaths {
				writeError(w, http.StatusBadRequest, "at most 64 unique paths are allowed")
				return
			}
			seen[path] = true
			paths = append(paths, path)
		}
	}
	files, err := s.m.resolveFiles(r.Context(), r.PathValue("id"), paths, req.Search)
	if err != nil {
		if r.Context().Err() == nil {
			writeFailure(w, err)
		}
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Files []resolvedFile `json:"files"`
	}{files})
}

// resolveFiles answers paths. What the disk and the Thread's record tell is
// answered at once; the search of the folder, which can take long, runs only
// with search.
func (m *Manager) resolveFiles(ctx context.Context, id string, paths []string, search bool) ([]resolvedFile, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return nil, newError(http.StatusNotFound, msgSessionNotFound)
	}
	in := s.nameSearchLocked()
	roots := m.fileRootsLocked(s)
	projects := m.projectsLocked()
	m.mu.Unlock()
	roots = roots.standing()
	why := roots.whyProject()
	if roots.own == "" {
		in.workdir, in.from = roots.project, why
	}

	files := make([]resolvedFile, 0, len(paths))
	for _, path := range paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		file := resolvedFile{Path: path, Kind: "unavailable"}
		// A name with a backslash or line break is never offered as a link.
		switch {
		case strings.ContainsAny(path, "\\\r\n"):
		case roots.hasOwn(path):
			file.Exists, file.Kind = true, "file"
		case roots.own != "" && taskFolder(roots.own, path):
			file.Kind = "directory"
		default:
			switch same := roots.inProject(path); {
			case same == "":
			case isProjectFile(roots.project, same):
				file.Exists, file.Kind, file.FromProject = true, "file", why
			case taskFolder(roots.project, same):
				file.Kind, file.FromProject = "directory", why
			}
			if file.Kind == "unavailable" && filepath.IsAbs(path) {
				if file.Project, file.Target = ofProject(projects, path); file.Project != nil {
					file.Kind = "file"
				}
			}
		}
		files = append(files, file)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := m.findTargets(ctx, in, files, search); err != nil {
		return nil, err
	}
	return files, nil
}

// nameSearch is what a name without its folder is looked up in: the Thread's
// record, then its folder.
type nameSearch struct {
	// workdir is the Thread's folder; its Project's when the worktree is not
	// there any more, or "" when there is no such folder either.
	workdir string
	// from is resolvedFile.FromProject for what is found in workdir: set, that
	// is the Project's folder.
	from string
	// roots are the spellings of workdir an absolute record path may use.
	roots []string
	// recorded are the files the Thread's edit tools touched and its native
	// session diff listed; changed is when files last changed or may have.
	recorded []string
	changed  time.Time
}

func (s *webSession) nameSearchLocked() nameSearch {
	in := nameSearch{workdir: s.workdir, roots: []string{s.workdir, s.realWorkdir}, recorded: slices.Collect(maps.Keys(s.files.edits))}
	for _, at := range s.files.edits {
		if at.After(in.changed) {
			in.changed = at
		}
	}
	// A shell command's files are known from Copilot's own record alone, and
	// before that is read from the folder.
	for _, at := range []time.Time{s.files.nativePathsAt, s.files.changedAt} {
		if at.After(in.changed) {
			in.changed = at
		}
	}
	in.recorded = append(in.recorded, s.files.nativePaths...)
	return in
}

// has reports whether rel is a readable file of workdir, by the rules of the
// folder that workdir is.
func (in nameSearch) has(rel string) bool {
	if in.from != "" {
		return isProjectFile(in.workdir, rel)
	}
	return readableTaskFile(in.workdir, rel)
}

// maxNameMatches bounds the files offered for a name that means several.
const maxNameMatches = 10

// mean sets the file that f's name means, or the ones it can mean, never a
// guess between several.
func (f *resolvedFile) mean(files []string, from string) {
	switch len(files) {
	case 0:
		return
	case 1:
		f.Kind, f.Target = "file", files[0]
	default:
		f.Matches, f.More = files[:min(len(files), maxNameMatches)], len(files) > maxNameMatches
	}
	f.FromProject = from
}

// findTargets finds the files that each missing relative path can mean. The
// Thread's record decides first. Without a recorded match, they are the files
// of the Thread's folder whose path ends in the name: with search the
// folder's list is read for them, else the name is marked for a search.
func (m *Manager) findTargets(ctx context.Context, in nameSearch, files []resolvedFile, search bool) error {
	asked := map[string][]int{}
	for i := range files {
		f := &files[i]
		if f.Exists || f.Kind == "directory" || filepath.IsAbs(f.Path) || strings.ContainsAny(f.Path, "\\\r\n") {
			continue
		}
		name := filepath.ToSlash(filepath.Clean(f.Path))
		if !filepath.IsLocal(name) {
			continue
		}
		matches := in.recordedMatches(name)
		if f.mean(matches, in.from); len(matches) == 0 {
			f.Search = !search
			asked[name] = append(asked[name], i)
		}
	}
	if !search || len(asked) == 0 || in.workdir == "" {
		return nil
	}
	since := in.changed
	if now := time.Now(); since.After(now) {
		since = now
	}
	list, err := m.filesUnder(ctx, in.workdir, since)
	if err != nil {
		return err
	}
	if !list.complete {
		return nil
	}
	for name, found := range list.named(slices.Collect(maps.Keys(asked))) {
		matches := in.regularFiles(found, maxNameMatches+1)
		for _, i := range asked[name] {
			files[i].mean(matches, in.from)
		}
	}
	return nil
}

// regularFiles are the first of paths, at most limit, that are readable files
// of workdir now, a symbolic link to one not among them.
func (in nameSearch) regularFiles(paths []string, limit int) []string {
	root, err := os.OpenRoot(in.workdir)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	var out []string
	for _, p := range paths[:min(len(paths), maxNamedChecks)] {
		if info, err := root.Lstat(filepath.FromSlash(p)); err != nil || !info.Mode().IsRegular() || !in.has(p) {
			continue
		}
		if out = append(out, p); len(out) == limit {
			break
		}
	}
	return out
}

// recordedMatches lists the distinct readable files of the record, relative
// to workdir, whose path is name or ends in "/" + name. An absolute record
// path counts through either root: workdir or its real location.
func (in nameSearch) recordedMatches(name string) []string {
	var matches []string
	for _, p := range in.recorded {
		rel := p
		if filepath.IsAbs(p) {
			rel = ""
			for _, root := range in.roots {
				if r, err := filepath.Rel(root, filepath.Clean(p)); root != "" && err == nil && filepath.IsLocal(r) {
					rel = r
					break
				}
			}
			if rel == "" {
				continue
			}
		}
		rel = filepath.ToSlash(filepath.Clean(rel))
		if (rel == name || strings.HasSuffix(rel, "/"+name)) && !slices.Contains(matches, rel) && in.has(rel) {
			matches = append(matches, rel)
		}
	}
	slices.Sort(matches)
	return matches
}

// The opened descriptor proves readability and type at this instant. It does
// not authorize a later view, which repeats its own checks. No content is read.
func readableTaskFile(workdir, path string) bool {
	root, rel, err := resolveTaskFile(workdir, path)
	return err == nil && readable(root, rel)
}

// readable reports whether the regular file rel of root, which it closes, can
// be read.
func readable(root *os.Root, rel string) bool {
	defer func() { _ = root.Close() }()
	file, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	return err == nil && info.Mode().IsRegular()
}
