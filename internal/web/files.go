package web

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	maxFileRefs      = 20
	defaultFileLimit = 50
	maxFileLimit     = 200
	maxListBytes     = 4 << 20
	// binarySniffBytes is how much of a file is searched for a NUL byte, as
	// git does to call a file binary.
	binarySniffBytes = 8000
	msgFileNotFound  = "file not found"
	// reasonUnreadable is why a declared path is refused when it cannot be read.
	reasonUnreadable = "cannot be read"
)

// FileEntry is one project path the composer can reference.
type FileEntry struct {
	Path string `json:"path"`
	// Type is "file" or "directory".
	Type string `json:"type"`
	// Status is set by Tree only: a file's working-tree status as Changes names
	// it ("modified", "added", "untracked", "deleted", ...), or "changed" for a
	// folder that holds changed files. Empty when unchanged or unknown.
	Status string `json:"status,omitempty"`
}

// FileList answers GET /api/sessions/{id}/files and
// GET /api/projects/{id}/files. Reason says why the list is empty or cut
// short.
type FileList struct {
	Files  []FileEntry `json:"files"`
	Reason string      `json:"reason"`
	// FromProject is set by Tree when the Project's folder answered for the
	// Thread's worktree: worktreeRemoved or worktreeLacks.
	FromProject string `json:"from_project,omitempty"`
}

// Files lists up to limit paths in the Task's directory whose path matches
// q, for the @ picker. Git lists them, so .gitignore applies; parent
// directories are added, symbolic links are left out. While the Task's
// worktree is removed it lists the files of its branch, which the next prompt
// brings back (restoreWorktree).
func (m *Manager) Files(ctx context.Context, id, q string, limit int) (FileList, error) {
	s, err := m.lookup(id)
	if err != nil {
		return FileList{}, err
	}
	m.mu.Lock()
	workdir, place, dir := s.workdir, s.clonedPlace(), ""
	if p := m.projects[s.projectID]; p != nil {
		dir = p.Dir
	}
	m.mu.Unlock()
	if place != nil && place.Worktree != "" && dir != "" {
		if _, err := os.Lstat(place.Worktree); errors.Is(err, fs.ErrNotExist) {
			return m.listRemovedFiles(ctx, dir, place, q, limit)
		}
	}
	return listFiles(ctx, workdir, q, limit)
}

// listRemovedFiles is listFiles for the removed worktree of place, made in the
// repository of the Project in dir: the files it has once it is back.
func (m *Manager) listRemovedFiles(ctx context.Context, dir string, place *store.WebPlace, q string, limit int) (FileList, error) {
	out := FileList{Files: []FileEntry{}}
	repo, reason, err := openRepo(ctx, dir)
	if err != nil {
		return out, err
	}
	if repo == nil {
		out.Reason = reason
		return out, nil
	}
	base, err := m.worktreeBase(ctx, repo, place.Worktree, place.Branch, place.Existing, place.BranchRemoved, place.MergedInto)
	if err != nil {
		_, out.Reason = errorStatus(err)
		return out, nil
	}
	return listBaseFiles(ctx, dir, base, q, limit)
}

// ProjectFiles is Files for a Project's directory, for the @ picker of a new
// Thread that has no conversation yet. With a base, it lists the files of
// that branch or commit instead, as a new worktree from it will hold them.
func (m *Manager) ProjectFiles(ctx context.Context, projectID, base, q string, limit int) (FileList, error) {
	dir, err := m.projectDir(projectID)
	if err != nil {
		return FileList{}, err
	}
	if base == "" {
		return listFiles(ctx, dir, q, limit)
	}
	if !validBase(base) {
		return FileList{}, newError(http.StatusBadRequest, "base must be a branch or commit name")
	}
	return listBaseFiles(ctx, dir, base, q, limit)
}

// listBaseFiles is listFiles for the files git holds in base under workdir:
// regular files only, as on a checkout, with their parent directories.
func listBaseFiles(ctx context.Context, workdir, base, q string, limit int) (FileList, error) {
	out := FileList{Files: []FileEntry{}}
	repo, reason, err := openRepo(ctx, workdir)
	if err != nil {
		return out, err
	}
	if repo == nil {
		out.Reason = reason
		return out, nil
	}
	if !refExists(ctx, repo, base+"^{commit}") {
		return out, newError(http.StatusBadRequest, "%q is not a branch or commit of this repository", clipRunes(displaytext.Sanitize(base), maxDetailRunes))
	}
	// Run in the workdir: ls-tree lists only what is under it, relative to it.
	raw, code, stderr, err := runGit(ctx, repo.git, workdir, maxListBytes+1, "ls-tree", "-r", "-z", base+"^{commit}")
	if err != nil {
		return out, err
	}
	if code != 0 {
		return out, newError(http.StatusBadGateway, "git ls-tree failed: %s", gitMessage(stderr))
	}
	if len(raw) > maxListBytes {
		raw = raw[:bytes.LastIndexByte(raw[:maxListBytes], 0)+1]
		out.Reason = "the project has more files than uam lists; some are missing"
	}
	types := map[string]string{}
	for rec := range strings.SplitSeq(string(raw), "\x00") {
		meta, p, ok := strings.Cut(rec, "\t")
		// Links and submodules are left out, as listFiles leaves them out.
		if !ok || p == "" || !strings.HasPrefix(meta, "100644 blob ") && !strings.HasPrefix(meta, "100755 blob ") {
			continue
		}
		types[p] = "file"
		for dir := path.Dir(p); dir != "." && types[dir] == ""; dir = path.Dir(dir) {
			types[dir] = "directory"
		}
	}
	matches := rankFilePaths(types, q)
	for _, p := range matches[:min(len(matches), limit)] {
		out.Files = append(out.Files, FileEntry{Path: p, Type: types[p]})
	}
	return out, nil
}

func rankFilePaths[V any](paths map[string]V, q string) []string {
	q = strings.ToLower(q)
	type match struct {
		path  string
		score int
	}
	matches := make([]match, 0, len(paths))
	for p := range paths {
		if score, ok := matchScore(p, q); ok {
			matches = append(matches, match{p, score})
		}
	}
	sort.Slice(matches, func(i, j int) bool {
		a, b := matches[i], matches[j]
		if a.score != b.score {
			return a.score < b.score
		}
		if len(a.path) != len(b.path) {
			return len(a.path) < len(b.path)
		}
		return a.path < b.path
	})
	out := make([]string, len(matches))
	for i, mt := range matches {
		out[i] = mt.path
	}
	return out
}

func listFiles(ctx context.Context, workdir, q string, limit int) (FileList, error) {
	out := FileList{Files: []FileEntry{}}
	repo, reason, err := openRepo(ctx, workdir)
	if err != nil {
		return out, err
	}
	if repo == nil {
		out.Reason = reason
		return out, nil
	}
	// Run in the workdir, not the top level: paths come out relative to it
	// and only files under it are listed.
	raw, code, stderr, err := runGit(ctx, repo.git, workdir, maxListBytes+1, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if err != nil {
		return out, err
	}
	if code != 0 {
		return out, newError(http.StatusBadGateway, "git ls-files failed: %s", gitMessage(stderr))
	}
	if len(raw) > maxListBytes {
		raw = raw[:bytes.LastIndexByte(raw[:maxListBytes], 0)+1]
		out.Reason = "the project has more files than uam lists; some are missing"
	}
	candidates := map[string]bool{}
	for _, p := range strings.Split(string(raw), "\x00") {
		if p == "" || candidates[p] {
			continue
		}
		candidates[p] = true
		for dir := path.Dir(p); dir != "." && !candidates[dir]; dir = path.Dir(dir) {
			candidates[dir] = true
		}
	}
	matches := rankFilePaths(candidates, q)
	root, err := os.OpenRoot(workdir)
	if err != nil {
		return out, newError(http.StatusBadGateway, "could not open the project directory: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	for _, p := range matches {
		if len(out.Files) == limit {
			break
		}
		// Git lists what it tracks; the tree on disk decides. Links, special
		// files and paths that are gone are left out.
		info, err := root.Lstat(p)
		switch {
		case err != nil:
		case info.IsDir():
			out.Files = append(out.Files, FileEntry{Path: p, Type: "directory"})
		case info.Mode().IsRegular():
			out.Files = append(out.Files, FileEntry{Path: p, Type: "file"})
		}
	}
	return out, nil
}

// Fuzzy matches rank after every substring match: those within the base name
// first, then those across the path, each by how far its letters spread.
const (
	fuzzyInBase = 1 << 16
	fuzzyInPath = 2 << 16
)

// matchScore ranks p for the lower-case query q, lowest first: a base name
// starting with q, then a base name containing it, then a path containing
// it, then q's letters in order with gaps between them (as an editor's
// "Go to file" matches), in the base name before across the path, the
// tighter the better.
func matchScore(p, q string) (int, bool) {
	if q == "" {
		return 0, true
	}
	lower := strings.ToLower(p)
	base := lower[strings.LastIndexByte(lower, '/')+1:]
	switch {
	case strings.HasPrefix(base, q):
		return 0, true
	case strings.Contains(base, q):
		return 1, true
	case strings.Contains(lower, q):
		return 2, true
	}
	query := []rune(q)
	if gap, ok := spread([]rune(base), query); ok {
		return fuzzyInBase + gap, true
	}
	if gap, ok := spread([]rune(lower), query); ok {
		return fuzzyInPath + gap, true
	}
	return 0, false
}

// spread finds q's letters in order in s and reports how many other letters
// the tightest such match spans; false when they are not all there.
func spread(s, q []rune) (int, bool) {
	best := -1
	for start := range s {
		if s[start] != q[0] {
			continue
		}
		j := 1
		end := start
		for i := start + 1; i < len(s) && j < len(q); i++ {
			if s[i] == q[j] {
				j++
				end = i
			}
		}
		if j < len(q) {
			break // no later start can find them all either
		}
		if gap := end - start + 1 - len(q); best < 0 || gap < best {
			best = gap
		}
	}
	return best, best >= 0
}

// maxTreeEntries caps one folder of the file tree.
const maxTreeEntries = 2000

// Tree lists the entries directly inside dir, relative to the Task's
// directory ("" is the top), for the Files panel: folders first, then files,
// each by path. Git lists them, so .gitignore applies; symbolic links and
// special files are left out, and a dir that passes through a link is a 404.
func (m *Manager) Tree(ctx context.Context, id, dir string) (FileList, error) {
	roots, err := m.fileRoots(id)
	if err != nil {
		return FileList{}, err
	}
	if dir == "." {
		dir = ""
	}
	root, why := roots.folder(dir)
	if root == "" {
		return FileList{}, newError(http.StatusNotFound, "folder not found")
	}
	list, err := listDir(ctx, root, dir)
	if list.FromProject = why; why != "" {
		// What does not open from here is not listed.
		list.Files = slices.DeleteFunc(list.Files, func(f FileEntry) bool { return privatePath(f.Path) })
	}
	return list, err
}

func listDir(ctx context.Context, workdir, dir string) (FileList, error) {
	out := FileList{Files: []FileEntry{}}
	if dir != "" && !validFolderPath(dir) {
		return out, newError(http.StatusBadRequest, "dir must be a relative folder path")
	}
	repo, reason, err := openRepo(ctx, workdir)
	if err != nil {
		return out, err
	}
	if repo == nil {
		out.Reason = reason
		return out, nil
	}
	root, err := os.OpenRoot(workdir)
	if err != nil {
		return out, newError(http.StatusBadGateway, "could not open the project directory: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	if !realFolder(root, dir) {
		return out, newError(http.StatusNotFound, "folder not found")
	}
	args := []string{literalPathspecs, "ls-files", "--cached", "--others", "--exclude-standard", "-z"}
	prefix := ""
	if dir != "" {
		prefix = dir + "/"
		args = append(args, "--", prefix)
	}
	raw, code, stderr, err := runGit(ctx, repo.git, workdir, maxListBytes+1, args...)
	if err != nil {
		return out, err
	}
	if code != 0 {
		return out, newError(http.StatusBadGateway, "git ls-files failed: %s", gitMessage(stderr))
	}
	if len(raw) > maxListBytes {
		raw = raw[:bytes.LastIndexByte(raw[:maxListBytes], 0)+1]
		out.Reason = "the project has more files than uam lists; some are missing"
	}
	seen := map[string]bool{}
	var names []string
	for p := range strings.SplitSeq(string(raw), "\x00") {
		rest, ok := strings.CutPrefix(p, prefix)
		if !ok || rest == "" {
			continue
		}
		name, _, _ := strings.Cut(rest, "/")
		if seen[name] {
			continue
		}
		if len(names) == maxTreeEntries {
			out.Reason = "this folder has more entries than uam lists; some are missing"
			break
		}
		seen[name] = true
		names = append(names, name)
	}
	status := childStatus(ctx, repo, workdir, dir)
	for _, name := range names {
		rel := path.Join(dir, name)
		info, err := root.Lstat(rel)
		switch {
		case err != nil:
			// A tracked file deleted from the working tree stays listed, marked.
			if status[name] == "deleted" {
				out.Files = append(out.Files, FileEntry{Path: rel, Type: "file", Status: "deleted"})
			}
		case info.IsDir():
			out.Files = append(out.Files, FileEntry{Path: rel, Type: "directory", Status: status[name]})
		case info.Mode().IsRegular():
			out.Files = append(out.Files, FileEntry{Path: rel, Type: "file", Status: status[name]})
		}
	}
	sort.Slice(out.Files, func(i, j int) bool {
		a, b := out.Files[i], out.Files[j]
		if a.Type != b.Type {
			return a.Type == "directory"
		}
		return a.Path < b.Path
	})
	return out, nil
}

// validFolderPath reports whether dir is a clean relative path that stays inside its root.
func validFolderPath(dir string) bool {
	return len(dir) <= 4096 && utf8.ValidString(dir) && !strings.ContainsRune(dir, 0) && filepath.IsLocal(dir) && path.Clean(dir) == dir
}

// realFolder reports whether every component of dir is a real folder of root:
// git refuses paths beyond a link, and so does a folder reference.
func realFolder(root *os.Root, dir string) bool {
	for p := dir; p != "" && p != "."; p = path.Dir(p) {
		if info, err := root.Lstat(p); err != nil || !info.IsDir() {
			return false
		}
	}
	return true
}

// taskFolder reports whether p, relative to workdir, names a folder the tree
// route lists: inside workdir, and reached through no link.
func taskFolder(workdir, p string) bool {
	if p == "" || p == "." || !validFolderPath(p) {
		return false
	}
	root, err := os.OpenRoot(workdir)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	return realFolder(root, p)
}

// childStatus maps each name directly in dir to its git status: a file's own,
// or "changed" for a folder holding changed files. git status reports paths
// from the repository root, so the workdir's prefix inside the repository is
// cut first. It is best effort: on any failure the listing goes unmarked.
func childStatus(ctx context.Context, repo *gitRepo, workdir, dir string) map[string]string {
	prefix, code, _, err := runGit(ctx, repo.git, workdir, 4096, "rev-parse", "--show-prefix")
	if err != nil || code != 0 {
		return nil
	}
	spec := "."
	if dir != "" {
		spec = dir
	}
	raw, code, _, err := runGit(ctx, repo.git, workdir, maxStatusBytes+1, literalPathspecs, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", spec)
	if err != nil || code != 0 || len(raw) > maxStatusBytes {
		return nil
	}
	base := strings.TrimSpace(string(prefix))
	if dir != "" {
		base += dir + "/"
	}
	out := map[string]string{}
	for _, e := range parseStatus(raw) {
		rest, ok := strings.CutPrefix(e.path, base)
		if !ok || rest == "" {
			continue
		}
		if name, _, nested := strings.Cut(rest, "/"); nested {
			out[name] = "changed"
		} else {
			out[name] = e.status
		}
	}
	return out
}

// checkFiles validates the files a prompt references, relative to workdir,
// and returns them with absolute paths. Every path is resolved inside the
// directory through os.Root; a bad one is a 400 that names it.
func checkFiles(workdir string, rels []string) ([]agentapi.File, error) {
	if len(rels) == 0 {
		return nil, nil
	}
	if len(rels) > maxFileRefs {
		return nil, newError(http.StatusBadRequest, "a prompt can reference at most %d files", maxFileRefs)
	}
	root, err := os.OpenRoot(workdir)
	if err != nil {
		return nil, newError(http.StatusConflict, "the project directory %s cannot be opened", workdir)
	}
	defer func() { _ = root.Close() }()
	out := make([]agentapi.File, 0, len(rels))
	for _, rel := range rels {
		if slices.ContainsFunc(out, func(f agentapi.File) bool { return f.Rel == rel }) {
			continue
		}
		dir, reason := checkFile(root, rel)
		if reason != "" {
			return nil, newError(http.StatusBadRequest, "file %q %s", clipRunes(displaytext.Sanitize(rel), maxDetailRunes), reason)
		}
		out = append(out, agentapi.File{Path: filepath.Join(workdir, filepath.FromSlash(rel)), Rel: rel, Dir: dir})
	}
	return out, nil
}

// checkFile reports whether rel names a directory, or why it cannot be
// referenced: absolute, leaving the directory, through or at a symbolic
// link, missing, special, or binary (a NUL byte in its first bytes).
func checkFile(root *os.Root, rel string) (dir bool, reason string) {
	switch {
	case rel == "" || !utf8.ValidString(rel) || strings.ContainsRune(rel, 0):
		return false, "is not a valid path"
	case path.IsAbs(rel) || filepath.IsAbs(rel):
		return false, "is absolute; use a path relative to the project"
	case slices.Contains(strings.Split(rel, "/"), ".."):
		return false, "leaves the project directory"
	case path.Clean(rel) != rel || !filepath.IsLocal(rel):
		return false, "is not a clean relative path"
	}
	parts := strings.Split(rel, "/")
	var info fs.FileInfo
	for i := range parts {
		var err error
		info, err = root.Lstat(strings.Join(parts[:i+1], "/"))
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return false, "does not exist"
		case err != nil:
			return false, reasonUnreadable
		case info.Mode()&fs.ModeSymlink != 0:
			return false, "is a symbolic link or inside one"
		case i < len(parts)-1 && !info.IsDir():
			return false, "does not exist"
		}
	}
	if info.IsDir() {
		return true, ""
	}
	if !info.Mode().IsRegular() {
		return false, "is not a regular file or directory"
	}
	// O_NONBLOCK keeps a FIFO swapped in after the check from blocking;
	// O_NOFOLLOW refuses a link swapped in.
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false, reasonUnreadable
	}
	defer func() { _ = f.Close() }()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return false, "is not a regular file or directory"
	}
	head, err := io.ReadAll(io.LimitReader(f, binarySniffBytes))
	if err != nil {
		return false, reasonUnreadable
	}
	if bytes.IndexByte(head, 0) >= 0 {
		return false, "is a binary file"
	}
	return false, ""
}

// maxServedImageBytes caps an image served from a Task's directory.
const maxServedImageBytes = 20 << 20

// imageExtensions maps the file extensions the raw route serves to the type
// the bytes must sniff as. SVG is left out: DetectContentType cannot tell it
// apart from other XML, and opened as a document it runs script.
var imageExtensions = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
}

// mediaTypes maps the audio and video extensions the raw route also serves,
// for uam_surface's Video and AudioPlayer, to their type. They are typed by
// extension like the view route's media and served under nosniff, so the
// bytes never run as a page; ServeContent answers Range requests for seeking.
var mediaTypes = map[string]string{
	".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4",
}

// ServedFile is a file of a Task's directory, open for reading, with the
// type it is served as.
type ServedFile struct {
	File *os.File
	Info fs.FileInfo
	MIME string
	// FromProject is why an image came from the Project's folder:
	// worktreeRemoved or worktreeLacks.
	FromProject string
	// Path is where the view routes found the file in the folder they serve,
	// with each link on the way followed.
	Path string
}

// RawImage opens the image at p, absolute or relative to the Task's
// directory, for the raw file route. Symbolic links are resolved first and
// the real file must lie inside the Task's real directory; anything else,
// missing files included, is a 404 that says nothing more. Only a regular
// file whose extension and bytes agree on png, jpeg, gif or webp, at most
// maxServedImageBytes, is served, or an audio or video file (mediaTypes). A
// file that the Thread's worktree does not have comes from the Project's
// folder (fileRoots).
func (m *Manager) RawImage(id, p string) (*ServedFile, error) {
	roots, err := m.fileRoots(id)
	if err != nil {
		return nil, err
	}
	img, err := openImage(roots.own, p)
	if same := roots.inProject(p); err != nil && !roots.hasOwn(p) && same != "" {
		root, name, projectErr := resolveProjectFile(roots.project, same)
		if projectErr != nil {
			return nil, err
		}
		if img, err = serveImage(root, name); err == nil {
			img.FromProject = roots.whyProject()
		}
	}
	return img, err
}

// resolveTaskFile resolves p, absolute or relative to workdir, to a regular
// file inside workdir's real directory, and returns that directory opened as
// a root with the file's path in it. Anything else, missing files included,
// is a 404 that says nothing more.
func resolveTaskFile(workdir, p string) (*os.Root, string, error) {
	notFound := newError(http.StatusNotFound, msgFileNotFound)
	if p == "" || len(p) > 4096 || !utf8.ValidString(p) || strings.ContainsRune(p, 0) {
		return nil, "", newError(http.StatusBadRequest, "path is required")
	}
	if workdir == "" { // a worktree that is gone, never this process's folder
		return nil, "", notFound
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(workdir, p)
	}
	realDir, err := filepath.EvalSymlinks(workdir)
	if err != nil {
		return nil, "", notFound
	}
	realPath, err := filepath.EvalSymlinks(filepath.Clean(p))
	if err != nil {
		return nil, "", notFound
	}
	rel, err := filepath.Rel(realDir, realPath)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return nil, "", notFound
	}
	// os.Root confines every call below, so a link swapped in after the
	// resolution above still cannot leave the directory.
	root, err := os.OpenRoot(realDir)
	if err != nil {
		return nil, "", notFound
	}
	// Only a regular file is opened, so a name linked to a device or FIFO
	// never reaches open(2).
	if info, err := root.Stat(rel); err != nil || !info.Mode().IsRegular() {
		_ = root.Close()
		return nil, "", notFound
	}
	return root, rel, nil
}

func openImage(workdir, p string) (*ServedFile, error) {
	root, rel, err := resolveTaskFile(workdir, p)
	if err != nil {
		return nil, err
	}
	return serveImage(root, rel)
}

// serveImage opens the image or media file rel of root, which it closes.
func serveImage(root *os.Root, rel string) (*ServedFile, error) {
	defer func() { _ = root.Close() }()
	// Nothing without an image or media name is opened.
	ext := strings.ToLower(filepath.Ext(rel))
	media, isMedia := mediaTypes[ext]
	if _, ok := imageExtensions[ext]; !ok && !isMedia {
		return nil, newError(http.StatusUnsupportedMediaType, "only png, jpeg, gif and webp images and mp4, webm, mp3, ogg, wav and m4a media are served")
	}
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, newError(http.StatusNotFound, msgFileNotFound)
	}
	if isMedia {
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() {
			_ = f.Close()
			return nil, newError(http.StatusNotFound, msgFileNotFound)
		}
		return &ServedFile{File: f, Info: info, MIME: media}, nil
	}
	img, err := checkImage(f, filepath.Ext(rel))
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return img, nil
}

func checkImage(f *os.File, ext string) (*ServedFile, error) {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, newError(http.StatusNotFound, msgFileNotFound)
	}
	want, ok := imageExtensions[strings.ToLower(ext)]
	if !ok {
		return nil, newError(http.StatusUnsupportedMediaType, "only png, jpeg, gif and webp images are served")
	}
	if info.Size() > maxServedImageBytes {
		return nil, newError(http.StatusUnsupportedMediaType, "images larger than 20 MiB are not served")
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(f, head)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, newError(http.StatusNotFound, msgFileNotFound)
	}
	if http.DetectContentType(head[:n]) != want {
		return nil, newError(http.StatusUnsupportedMediaType, "the file is not a %s image", strings.TrimPrefix(want, "image/"))
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, newError(http.StatusNotFound, msgFileNotFound)
	}
	return &ServedFile{File: f, Info: info, MIME: want}, nil
}

// viewTypes maps the file extensions the view route serves inline to their
// type. Style sheets and scripts keep theirs so a page's own assets load
// under nosniff. Any other file is text when its first bytes hold no NUL,
// otherwise a download.
var viewTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".svg": "image/svg+xml",
	".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".avif": "image/avif", ".ico": "image/x-icon",
	".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
	".json": "application/json", ".map": "application/json", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
	".pdf": "application/pdf",
	".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
}

var errFileNotFound = newError(http.StatusNotFound, msgFileNotFound)

// errViewFolder answers a folder named without its trailing slash: the view
// route sends the browser to the slashed path, so the folder's index.html
// resolves its relative links against the folder itself.
var errViewFolder = newError(http.StatusNotFound, "open the folder with a trailing slash")

// ViewFile opens the file at rel, relative to the Task's directory, for the
// view route, with the confinement of RawImage. Its type comes from the
// extension (viewTypes), else text/plain or application/octet-stream.
func (m *Manager) ViewFile(id, rel string) (*ServedFile, error) {
	roots, err := m.fileRoots(id)
	if err != nil {
		return nil, err
	}
	return openView(roots.own, rel)
}

func openView(workdir, rel string) (*ServedFile, error) {
	if workdir == "" { // a worktree that is gone
		return nil, errFileNotFound
	}
	// Joined, never taken as absolute: the route names a path inside the
	// directory.
	p := filepath.Join(workdir, filepath.FromSlash(rel))
	root, name, err := resolveTaskFile(workdir, p)
	if err != nil {
		// A folder serves its index.html, resolved with the same confinement.
		var indexErr error
		if root, name, indexErr = resolveTaskFile(workdir, filepath.Join(p, indexDocument)); indexErr != nil {
			return nil, err
		}
		if rel != "" && !strings.HasSuffix(rel, "/") {
			_ = root.Close()
			return nil, errViewFolder
		}
	}
	return serveFile(root, name)
}

// serveFile opens the file rel of root, which it closes, for the view route.
func serveFile(root *os.Root, rel string) (*ServedFile, error) {
	defer func() { _ = root.Close() }()
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, newError(http.StatusNotFound, msgFileNotFound)
	}
	served, err := viewType(f, rel)
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return served, nil
}

func viewType(f *os.File, rel string) (*ServedFile, error) {
	notFound := newError(http.StatusNotFound, msgFileNotFound)
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, notFound
	}
	if mime, ok := viewTypes[strings.ToLower(filepath.Ext(rel))]; ok {
		return &ServedFile{File: f, Info: info, MIME: mime, Path: rel}, nil
	}
	head, err := io.ReadAll(io.LimitReader(f, binarySniffBytes))
	if err != nil {
		return nil, notFound
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, notFound
	}
	mime := "text/plain; charset=utf-8"
	if bytes.IndexByte(head, 0) >= 0 {
		mime = "application/octet-stream"
	}
	return &ServedFile{File: f, Info: info, MIME: mime, Path: rel}, nil
}

// handleFileList serves the @ picker's listing of a Task's or a Project's
// directory; list is Files or ProjectFiles.
func (s *Server) handleFileList(list func(*Manager, context.Context, string, string, int) (FileList, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		limit := defaultFileLimit
		if v := q.Get("limit"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > maxFileLimit {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("limit must be between 1 and %d", maxFileLimit))
				return
			}
			limit = n
		}
		respond(w, http.StatusOK)(list(s.m, r.Context(), r.PathValue("id"), q.Get("q"), limit))
	}
}

// handleProjectFiles is handleFileList for a new Thread of a Project; the
// base query parameter lists a branch or commit for a new worktree from it.
func (s *Server) handleProjectFiles(w http.ResponseWriter, r *http.Request) {
	base := r.URL.Query().Get("base")
	s.handleFileList(func(m *Manager, ctx context.Context, id, q string, limit int) (FileList, error) {
		return m.ProjectFiles(ctx, id, base, q, limit)
	})(w, r)
}

// handleTree lists one folder of the Task's directory, named by the dir
// query parameter relative to it, for the Files panel.
func (s *Server) handleTree(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Tree(r.Context(), r.PathValue("id"), r.URL.Query().Get("dir")))
}

// handleRawImage serves an image file of the Task's directory, named by the
// path query parameter, for the images a reply's markdown refers to by path,
// and the audio and video of a uam_surface card (Range requests included).
// An image's type is what the bytes sniffed as, media's its extension's;
// never HTML. Unlike the other API
// routes it may be revalidated: the browser sends If-Modified-Since or
// If-None-Match and gets a 304 while the file is unchanged.
func (s *Server) handleRawImage(w http.ResponseWriter, r *http.Request) {
	img, err := s.m.RawImage(r.PathValue("id"), r.URL.Query().Get("path"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer func() { _ = img.File.Close() }()
	h := w.Header()
	if img.FromProject != "" {
		h.Set(headerFromProject, img.FromProject)
	}
	h.Set(headerContentType, img.MIME)
	h.Set(headerContentTypeOptions, "nosniff")
	h.Set(headerCacheControl, "private, no-cache")
	h.Set("ETag", fmt.Sprintf(`"%x-%x"`, img.Info.Size(), img.Info.ModTime().UnixNano()))
	if value := mime.FormatMediaType("inline", map[string]string{"filename": img.Info.Name()}); value != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, "inline")
	}
	http.ServeContent(w, r, "", img.Info.ModTime(), img.File)
}
