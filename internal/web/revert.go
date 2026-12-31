package web

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// RevertChange puts back one change (hunk), or the whole of path, in a file
// this Thread edited: the hunk as the task scope's patch shows it, taken back;
// the whole file as it was before the Thread changed it (HEAD, or the session
// base when its commits changed the file), or removed when that has no such
// file. Whole-file revert is refused when another non-archived Thread in the
// folder also changed the file, or might have (loadSharedEdits), and when digest
// (the listing's, "" to skip the check) is no longer the file's: it changed
// since the diff was read. A file that neither source nor HEAD has is only
// reverted when the Thread created it: the diff of any other is the whole file,
// so either revert would remove content the Thread did not write and git cannot
// give back. The record is of the path: a file deleted after the Thread created
// it and written again by someone else still counts as created; one behind a
// link that is newer than the edit does not (repoPaths.still). A renamed file's
// whole-file revert names its old path too (oldPath), which is checked and
// reverted the same way: it comes back and path goes. UAM writes the files
// itself (file_put.go). What the revert takes away is kept for UndoRevert where
// it can be (revert_undo.go); with req.Undo, a revert that could not be undone
// is refused before it changes anything.
func (m *Manager) RevertChange(ctx context.Context, id string, req RevertRequest) (Reverted, error) {
	var none Reverted
	if req.Path == "" {
		return none, newError(http.StatusBadRequest, "path is required")
	}
	if req.Hunk != "" && req.OldPath != "" {
		return none, newError(http.StatusBadRequest, "old_path goes with a whole-file revert only")
	}
	t, repo, unlock, err := m.openWriteRepo(ctx, id)
	if err != nil {
		return none, err
	}
	defer unlock()
	m.mu.Lock()
	err = t.session.readOnlyLocked()
	since := t.session.changesSince()
	m.mu.Unlock()
	if err != nil {
		return none, err
	}
	// The old path first: should path not go, both are still there.
	paths, keep := []string{req.Path}, int64(maxUndoFile)
	if req.OldPath != "" {
		paths = []string{req.OldPath, req.Path}
	}
	if req.Hunk != "" {
		keep = maxHunkFile
	}
	sources, err := m.revertSources(ctx, t.session, repo, since, paths)
	if err != nil {
		return none, err
	}
	if req.Hunk == "" {
		if err := m.revertShared(ctx, t.session, repo.top, paths); err != nil {
			return none, err
		}
	}
	root, err := os.OpenRoot(repo.top)
	if err != nil {
		return none, newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	undo := &revertUndo{id: rand.Text(), top: repo.top}
	var puts []*filePut
	for _, p := range paths {
		put, err := openPut(root, p, keep)
		if err != nil {
			return none, revertFailed(p, err)
		}
		defer put.close()
		puts, undo.files = append(puts, put), append(undo.files, undoFile{path: p, before: put.from})
	}
	if req.Undo && !undo.complete() {
		return none, &Error{Status: http.StatusConflict, Code: codeNoUndo, Refs: []string{req.Path},
			Message: "This revert could not be undone, because what it takes away is too large."}
	}
	last := puts[len(puts)-1]
	switch {
	case req.OldPath != "" && puts[0].from.there:
		return none, newError(http.StatusConflict, "Check the old path %s and move any file there before you revert the rename.", req.OldPath)
	case req.Hunk == "" && req.Digest != "" && !last.is(req.Digest):
		return none, revertFailed(req.Path, &changedError{path: req.Path})
	case req.Hunk != "":
		err = last.stageHunk(req.Hunk)
	default:
		for _, put := range puts {
			if err = repo.stageCommitted(ctx, put, sources[put.path]); err != nil {
				break
			}
		}
	}
	if err == nil {
		err = putFiles(puts)
	}
	if err != nil {
		return none, revertFailed(req.Path, err)
	}
	for i, put := range puts {
		undo.files[i].after, undo.files[i].made = put.to, put.made
	}
	out := Reverted{OK: true}
	m.mu.Lock()
	if undo.complete() {
		out.Undo = undo.id
		m.undoSeq++
		undo.seq = m.undoSeq
		t.session.files.keepUndo(undo)
	}
	m.kickDiffLocked(t.session)
	m.mu.Unlock()
	m.refreshBranches(ctx, true, t.projectID)
	return out, nil
}

// revertSources gives for each of paths the file that a whole-file revert
// brings back, or says why the Thread s cannot revert it. since is when its
// changes start.
func (m *Manager) revertSources(ctx context.Context, s *webSession, repo *gitRepo, since time.Time, paths []string) (map[string]committedFile, error) {
	mine, _ := m.taskFiles(s, repo.top)
	sources := map[string]committedFile{}
	for _, p := range paths {
		switch sure, listed := mine[p]; {
		case sure:
		case listed:
			return nil, newError(http.StatusConflict, "cannot revert %s: a link on the way to it is newer than the thread's edit, so this can be another file; edit or delete the file yourself", p)
		default:
			return nil, newError(http.StatusBadRequest, "path is not among the files this thread edited")
		}
		source := "HEAD"
		if base := repo.committedBase(ctx, since, p); base != "" {
			source = base
		}
		file, err := repo.committed(ctx, source, p)
		if err == nil && !file.there() && !m.created(s, repo.top, p) {
			var head committedFile
			if head, err = repo.committed(ctx, "HEAD", p); err == nil && !head.there() {
				err = newError(http.StatusConflict, "cannot revert %s: it is in no commit and this thread did not create it, so reverting would remove content the thread did not write; edit or delete the file yourself", p)
			}
		}
		if err != nil {
			return nil, err
		}
		sources[p] = file
	}
	return sources, nil
}

// revertShared refuses the whole-file revert of paths that another Thread in
// the folder also changed, or can have changed.
func (m *Manager) revertShared(ctx context.Context, s *webSession, top string, paths []string) error {
	if !m.loadSharedEdits(ctx, s, top) {
		return &Error{Status: http.StatusConflict, Code: codeSharedFolder,
			Message: "cannot revert the whole file because uam could not read what another thread in this folder edited; revert one hunk instead"}
	}
	if _, others := m.taskFiles(s, top); slices.ContainsFunc(paths, func(p string) bool { return others[p] }) {
		return &Error{Status: http.StatusConflict, Code: codeSharedFolder,
			Message: "cannot revert the whole file because another thread in this folder also edited it; revert one hunk instead"}
	}
	return nil
}

// revertFailed says why a revert of path changed nothing.
func revertFailed(path string, err error) error {
	var known *Error
	var blocked *blockedError
	var changed *changedError
	switch {
	case errors.As(err, &known):
		return known
	case errors.As(err, &blocked):
		return newError(http.StatusConflict, "%s is in the place of a folder of %s. Revert or move %s first.", blocked.at, path, blocked.at)
	case errors.Is(err, errNotAFile):
		return newError(http.StatusConflict, "%s is a folder with files in it, or not a normal file. Move it before you revert the file.", path)
	case errors.As(err, &changed) && len(changed.left) > 0:
		return newError(http.StatusConflict, "the file changed during the revert; refresh and try again. The other text is in %s", strings.Join(changed.left, ", "))
	case errors.As(err, &changed):
		return newError(http.StatusConflict, "the file changed since this diff was read; refresh and try again")
	}
	return newError(http.StatusConflict, "could not revert %s: %s", path, shortError(err))
}

// maxHunkFile is the largest file of which one hunk can be reverted.
const maxHunkFile = 64 << 20

// stageHunk makes the file without one hunk of its diff.
func (p *filePut) stageHunk(hunk string) error {
	if !p.from.there || !p.from.mode.IsRegular() || !p.from.kept {
		return newError(http.StatusConflict, "one part of this file cannot be reverted; revert the whole file")
	}
	data, err := revertHunk(p.from.data, hunk)
	if err != nil {
		return err
	}
	return p.stage(p.from.mode, true, fillWith(data))
}

func fillWith(data []byte) func(io.Writer) error {
	return func(w io.Writer) error {
		_, err := w.Write(data)
		return err
	}
}

// committedFile is a file or a link in a commit.
type committedFile struct{ mode, object string }

func (f committedFile) there() bool { return f.object != "" }

// committed is the file that the commit or tree source has at path. A folder or
// a submodule there is none.
func (r *gitRepo) committed(ctx context.Context, source, path string) (committedFile, error) {
	if !r.hasHead {
		return committedFile{}, nil
	}
	out, code, stderr, err := runGit(ctx, r.git, r.top, 4096, literalPathspecs, "ls-tree", "--full-tree", "-z", source, "--", path)
	if err != nil {
		return committedFile{}, err
	}
	if code != 0 {
		return committedFile{}, newError(http.StatusBadGateway, "git ls-tree failed: %s", gitMessage(stderr))
	}
	about, _, _ := strings.Cut(string(out), "\t")
	if parts := strings.Fields(about); len(parts) == 3 && parts[1] == "blob" {
		return committedFile{parts[0], parts[2]}, nil
	}
	return committedFile{}, nil
}

// stageCommitted makes the file of a commit as Git would check it out, or none
// for a file that the commit does not have. A file that is there keeps its
// permissions, but the one to run it is as in the commit.
func (r *gitRepo) stageCommitted(ctx context.Context, p *filePut, f committedFile) error {
	if !f.there() {
		return nil
	}
	if p.from.there {
		if err := checkRestore(ctx, r, p.path); err != nil {
			return err
		}
	}
	mode, exact, how := fs.FileMode(0o666), false, []string{"--filters", "--path=" + p.path}
	runs := f.mode == "100755"
	switch {
	case f.mode == "120000":
		mode, how = fs.ModeSymlink, []string{"blob"}
	case p.from.there && p.from.mode.IsRegular():
		if mode, exact = p.from.mode&^0o111, true; runs {
			mode |= p.from.mode & 0o444 >> 2
		}
	case runs:
		mode = 0o777
	}
	return p.stage(mode, exact, func(w io.Writer) error {
		if err := runGitWriteTo(ctx, r.top, w, append(append([]string{"cat-file"}, how...), f.object)...); err != nil {
			return gitFailed("git cat-file failed", err)
		}
		return nil
	})
}

// created reports whether a call of s created the repository path (the
// record's paths are as the tools gave them).
func (m *Manager) created(s *webSession, top, path string) bool {
	m.mu.Lock()
	dir, made := s.workdir, maps.Clone(s.files.created)
	m.mu.Unlock()
	return newRepoPaths(top, dir).created(made)[path]
}

// loadSharedEdits reads what every other non-archived Thread in top changed:
// its edits, which a restart forgets until the Thread is opened (readEdits), and
// what an open conversation tracks now. So otherFiles has them. False when one
// stays unknown, or the reads take longer than sharedEditsTimeout.
func (m *Manager) loadSharedEdits(ctx context.Context, s *webSession, top string) bool {
	// One deadline for every read: the repository's write gate is held.
	ctx, cancel := context.WithTimeout(ctx, sharedEditsTimeout)
	defer cancel()
	type other struct {
		o             *webSession
		workdir       string
		conv          agentapi.Conversation
		gen, revision uint64
	}
	var others []other
	m.mu.Lock()
	for _, o := range m.sessions {
		if o != s && o.countsAsOther() && o.workdir != "" {
			w := other{o: o, workdir: o.workdir}
			if o.files.native {
				w.conv, w.gen, w.revision = o.conv, o.gen, o.files.nativeRevision
			}
			others = append(others, w)
		}
	}
	m.mu.Unlock()
	topReal := realPath(top)
	for _, w := range others {
		if dir := realPath(w.workdir); !feature.InDir(topReal, dir) && !feature.InDir(dir, topReal) {
			continue
		}
		if !m.readEdits(ctx, w.o) {
			return false
		}
		if w.conv != nil {
			if _, err := m.readNativeDiff(ctx, w.o, w.conv, w.gen, w.revision); err != nil && !errors.Is(err, agentapi.ErrUnsupported) {
				return false
			}
		}
	}
	return true
}

// countsAsOther reports whether what the Thread changed is to be kept from a
// revert of another one. The caller holds Manager.mu.
func (s *webSession) countsAsOther() bool {
	return !s.removed && s.stage != StageArchived && !s.inheritedOnly()
}

// readEdits makes sure that UAM knows the files which s's edit tools touched: a
// restart forgets them until the Thread is opened. False when its record cannot
// be read, or not all of it and the conversation did not track its files.
func (m *Manager) readEdits(ctx context.Context, s *webSession) bool {
	m.mu.Lock()
	reader, _ := m.providers[s.provider].(agentapi.HistoryReader)
	convID, workdir, cut := s.convID, s.workdir, s.files.editsCut
	m.mu.Unlock()
	switch {
	case m.knowsEdits(s):
		return true
	case cut:
		return m.tracksFiles(s)
	case reader == nil:
		return false
	}
	h, err := m.readHistory(ctx, reader, convID, workdir)
	if err != nil {
		return false
	}
	notes := notesOf(h.Items)
	m.mu.Lock()
	if !s.removed {
		m.noteHistoryLocked(s, h, notes, true)
	}
	m.mu.Unlock()
	return m.knowsEdits(s) || m.tracksFiles(s)
}

// knowsEdits reports whether UAM knows all files that s's edit tools touched:
// without a conversation no tool ran.
func (m *Manager) knowsEdits(s *webSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return s.removed || s.files.editsKnown || s.inheritedOnly() || s.convID == ""
}

// tracksFiles reports whether the provider keeps a list of the files that s
// changed, and UAM has read it.
func (m *Manager) tracksFiles(s *webSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return s.files.native && s.files.nativePaths != nil
}

// checkRestore refuses to restore paths when git would delete an ignored file
// for them: nothing else shows that file, and git asks nobody.
func checkRestore(ctx context.Context, repo *gitRepo, paths ...string) error {
	root, err := os.OpenRoot(repo.top)
	if err != nil {
		return newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	var held []string
	for _, path := range paths {
		at, err := inTheWay(root, path)
		if err != nil {
			return newError(http.StatusConflict, "Could not check %s. Check the file before restoring it.", path)
		}
		if at != "" {
			held = append(held, at)
		}
	}
	if len(held) == 0 {
		return nil
	}
	args := append([]string{literalPathspecs, "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--"}, slices.Compact(held)...)
	ignored, code, _, err := runGit(ctx, repo.git, repo.top, maxStatusBytes, args...)
	if err != nil || code != 0 {
		return newError(http.StatusConflict, "Git could not check for ignored files. Check the files before you restore them.")
	}
	if name, _, ok := strings.Cut(string(ignored), "\x00"); ok {
		return newError(http.StatusConflict, "Move the ignored file %s before you restore it.", name)
	}
	return nil
}

// inTheWay is what git deletes in the repository at root to restore path: what
// is there now, or a file or a link where a folder of path was. It is "" when
// nothing is there.
func inTheWay(root *os.Root, path string) (string, error) {
	for i := range len(path) + 1 {
		if i < len(path) && path[i] != '/' || i == 0 {
			continue
		}
		info, err := root.Lstat(path[:i])
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return "", nil
		case err != nil:
			return "", err
		case i == len(path) || !info.IsDir():
			return path[:i], nil
		}
	}
	return "", nil
}

// RevertRequest names what to put back (RevertChange).
type RevertRequest struct {
	Path string `json:"path"`
	Hunk string `json:"hunk"`
	// Digest is the file's digest in the listing the diff came from.
	Digest string `json:"digest"`
	// OldPath is a renamed file's old path: a whole-file revert brings it back too.
	OldPath string `json:"old_path"`
	// Undo is set by a page that offers an undo in place of a question before
	// the revert: one that could not be undone is then refused with no_undo.
	Undo bool `json:"undo"`
}

// Reverted answers a revert. Undo names it for UndoRevert; it is absent for one
// that cannot be undone.
type Reverted struct {
	OK   bool   `json:"ok"`
	Undo string `json:"undo,omitempty"`
}

func (s *Server) handleRevertChange(w http.ResponseWriter, r *http.Request) {
	var body RevertRequest
	if !decodeBody(w, r, &body) {
		return
	}
	out, err := s.m.RevertChange(r.Context(), r.PathValue("id"), body)
	if err != nil {
		writeFailure(w, err)
		return
	}
	s.m.count("reverts")
	writeJSON(w, http.StatusOK, out)
}
