package web

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// RevertChange puts back one change (hunk), or the whole of path, in a file
// this Thread edited: the hunk as the task scope's patch shows it, applied in
// reverse; the whole file as it was before the Thread changed it (HEAD, or
// the session base when its commits changed the file), or removed when that
// has no such file. Whole-file revert is refused when another non-archived
// Thread in the folder also edited the file, or might have (loadSharedEdits),
// and when digest (the listing's, "" to skip the check) is no longer the
// file's: it changed since the diff was read. A file that neither source nor
// HEAD has is only reverted when the Thread created it: the diff of any other
// is the whole file, so either revert would remove content the Thread did not
// write and git cannot give back. The record is of the path: a file deleted
// after the Thread created it and written again by someone else still counts
// as created. A renamed file's whole-file revert names its old path too
// (oldPath), which is checked and reverted the same way: it comes back and
// path goes. What the revert takes away is kept for UndoRevert where it can be
// (revert_undo.go); with req.Undo, a revert that could not be undone is refused
// before it changes anything.
func (m *Manager) RevertChange(ctx context.Context, id string, req RevertRequest) (Reverted, error) {
	path, hunk, digest, oldPath := req.Path, req.Hunk, req.Digest, req.OldPath
	var none Reverted
	if path == "" {
		return none, newError(http.StatusBadRequest, "path is required")
	}
	if hunk != "" && oldPath != "" {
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
	paths := []string{path}
	if oldPath != "" {
		paths = append(paths, oldPath)
	}
	mine, _ := m.taskFiles(t.session, repo.top)
	sources := map[string]string{}
	for _, p := range paths {
		if !mine[p] {
			return none, newError(http.StatusBadRequest, "path is not among the files this thread edited")
		}
		source := "HEAD"
		if base := repo.committedBase(ctx, since, p); base != "" {
			source = base
		}
		if !repo.has(ctx, source, p) && !repo.has(ctx, "HEAD", p) && !m.created(t.session, repo.top, p) {
			return none, newError(http.StatusConflict, "cannot revert %s: it is in no commit and this thread did not create it, so reverting would remove content the thread did not write; edit or delete the file yourself", p)
		}
		sources[p] = source
	}
	var undo *revertUndo
	keep := func() (err error) {
		if undo, err = repo.keepForRevert(paths...); err != nil && req.Undo {
			return &Error{Status: http.StatusConflict, Code: codeNoUndo, Refs: []string{path}, Cause: err,
				Message: "This revert could not be undone, because what it takes away is too large or is not a normal file."}
		}
		return nil
	}
	if hunk != "" {
		var patch string
		if patch, err = checkHunk(ctx, repo.top, path, hunk); err != nil {
			return none, err
		}
		if err := keep(); err != nil {
			return none, err
		}
		err = revertHunk(ctx, repo.top, patch)
	} else {
		if !m.loadSharedEdits(ctx, t.session, repo.top) {
			return none, &Error{Status: http.StatusConflict, Code: codeSharedFolder,
				Message: "cannot revert the whole file because uam could not read what another thread in this folder edited; revert one hunk instead"}
		}
		if _, others := m.taskFiles(t.session, repo.top); slices.ContainsFunc(paths, func(p string) bool { return others[p] }) {
			return none, &Error{Status: http.StatusConflict, Code: codeSharedFolder,
				Message: "cannot revert the whole file because another thread in this folder also edited it; revert one hunk instead"}
		}
		// Before the check of the digest, which then also says that what is kept
		// is what the owner saw.
		if err := keep(); err != nil {
			return none, err
		}
		// Last, so nothing slow runs between this check and the write.
		if digest != "" && digest != repo.digest(path) {
			return none, newError(http.StatusConflict, "the file changed since this diff was read; refresh and try again")
		}
		// The old path first: should removing path fail, both are still there.
		if oldPath != "" {
			// A rename row describes an absent old path. Its digest is
			// only for the file under its new name.
			root, err := os.OpenRoot(repo.top)
			if err != nil {
				return none, newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
			}
			at, err := inTheWay(root, oldPath)
			_ = root.Close()
			if err != nil || at != "" {
				return none, newError(http.StatusConflict, "Check the old path %s and move any file there before you revert the rename.", oldPath)
			}
			if err := revertFile(ctx, repo, oldPath, sources[oldPath]); err != nil {
				return none, err
			}
		}
		err = revertFile(ctx, repo, path, sources[path])
	}
	if err != nil {
		return none, err
	}
	out := Reverted{OK: true}
	if undo != nil {
		if err := undo.left(); err != nil {
			m.warnThread(id, "a revert cannot be undone", "error", err)
			undo = nil
		} else {
			out.Undo = undo.id
		}
	}
	m.mu.Lock()
	if undo != nil {
		t.session.files.keepUndo(undo)
	}
	m.kickDiffLocked(t.session)
	m.mu.Unlock()
	m.refreshBranches(ctx, true, t.projectID)
	return out, nil
}

// created reports whether a call of s created the repository path (the
// record's paths are as the tools gave them).
func (m *Manager) created(s *webSession, top, path string) bool {
	m.mu.Lock()
	dir, paths := s.workdir, slices.Collect(maps.Keys(s.files.created))
	m.mu.Unlock()
	names := newRepoPaths(top, dir)
	return slices.ContainsFunc(paths, func(p string) bool { return slices.Contains(names.of(p), path) })
}

// has reports whether the commit source holds path. A repository with no
// commit holds nothing.
func (r *gitRepo) has(ctx context.Context, source, path string) bool {
	if !r.hasHead {
		return false
	}
	_, err := runGitWrite(ctx, r.top, nil, "cat-file", "-e", source+":"+path)
	return err == nil
}

// digest is path's digest as the listing gives it, "" when it cannot be read.
func (r *gitRepo) digest(path string) string {
	root, err := os.OpenRoot(r.top)
	if err != nil {
		return ""
	}
	defer func() { _ = root.Close() }()
	return fileDigest(root, path)
}

// loadSharedEdits reads the record of every other non-archived Thread in
// top whose edits are not known yet (a restart forgets them until the Thread
// is opened), so taskFiles sees them. False when one stays unknown, or the
// reads take longer than sharedEditsTimeout.
func (m *Manager) loadSharedEdits(ctx context.Context, s *webSession, top string) bool {
	// One deadline for every read: the repository's write gate is held.
	ctx, cancel := context.WithTimeout(ctx, sharedEditsTimeout)
	defer cancel()
	type want struct {
		o               *webSession
		reader          agentapi.HistoryReader
		convID, workdir string
	}
	var wants []want
	m.mu.Lock()
	for _, o := range m.sessions {
		if o != s && !o.removed && o.stage != StageArchived && !o.files.editsKnown && !o.inheritedOnly() {
			reader, _ := m.providers[o.provider].(agentapi.HistoryReader)
			wants = append(wants, want{o, reader, o.convID, o.workdir})
		}
	}
	m.mu.Unlock()
	topReal := realPath(top)
	for _, w := range wants {
		if dir := realPath(w.workdir); w.workdir == "" || !feature.InDir(topReal, dir) && !feature.InDir(dir, topReal) {
			continue
		}
		if w.reader == nil || w.convID == "" {
			return false
		}
		h, err := m.readHistory(ctx, w.reader, w.convID, w.workdir)
		if err != nil {
			return false
		}
		notes := notesOf(h.Items)
		m.mu.Lock()
		if !w.o.removed {
			m.noteHistoryLocked(w.o, h, notes, true)
		}
		known := w.o.removed || w.o.files.editsKnown
		m.mu.Unlock()
		if !known {
			return false
		}
	}
	return true
}

// checkHunk makes the patch of one hunk of path's diff against HEAD and checks
// that revertHunk can apply it. The hunk is only hunk lines, so the patch names
// no file but path.
func checkHunk(ctx context.Context, top, path, hunk string) (string, error) {
	if strings.ContainsAny(path, "\n\r\t\"\\") {
		return "", newError(http.StatusBadRequest, "this file's name cannot be patched; revert the whole file")
	}
	if !strings.HasSuffix(hunk, "\n") {
		hunk += "\n"
	}
	lines := strings.Split(strings.TrimSuffix(hunk, "\n"), "\n")
	header := hunkHeaderRE.FindStringSubmatch(lines[0])
	if header == nil {
		return "", newError(http.StatusBadRequest, "hunk must start at its @@ line")
	}
	// Exactly the header's line counts: a line past them could start another
	// file's patch ("--- a/other"), which git apply would also apply.
	oldLeft, newLeft := hunkCount(header[1]), hunkCount(header[2])
	for _, line := range lines[1:] {
		switch {
		case line == "":
			return "", newError(http.StatusBadRequest, "hunk must be one hunk of the file's diff")
		case line[0] == '\\':
		case line[0] == ' ':
			oldLeft--
			newLeft--
		case line[0] == '-':
			oldLeft--
		case line[0] == '+':
			newLeft--
		default:
			return "", newError(http.StatusBadRequest, "hunk must be one hunk of the file's diff")
		}
		if oldLeft < 0 || newLeft < 0 {
			return "", newError(http.StatusBadRequest, "hunk must be one hunk of the file's diff")
		}
	}
	if oldLeft != 0 || newLeft != 0 {
		return "", newError(http.StatusBadRequest, "hunk must be one hunk of the file's diff")
	}
	patch := "diff --git a/" + path + " b/" + path + "\n--- a/" + path + "\n+++ b/" + path + "\n" + hunk
	if _, err := runGitWrite(ctx, top, strings.NewReader(patch), "apply", "-R", "--check", "-"); err != nil {
		var gerr *gitError
		if errors.As(err, &gerr) {
			return "", newError(http.StatusConflict, "the file changed since this diff was read; refresh and try again")
		}
		return "", gitFailed("git apply failed", err)
	}
	return patch, nil
}

// revertHunk applies a patch of checkHunk in reverse.
func revertHunk(ctx context.Context, top, patch string) error {
	if _, err := runGitWrite(ctx, top, strings.NewReader(patch), "apply", "-R", "-"); err != nil {
		return gitFailed("git apply failed", err)
	}
	return nil
}

// hunkHeaderRE reads a hunk header's line counts ("@@ -3,7 +3,8 @@").
var hunkHeaderRE = regexp.MustCompile(`^@@ -\d+(,\d+)? \+\d+(,\d+)? @@`)

// hunkCount is a header's line count: ",7" is 7, an omitted count is 1.
func hunkCount(s string) int {
	if s == "" {
		return 1
	}
	n, _ := strconv.Atoi(s[1:])
	return n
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

// revertFile restores path from source (a commit), or removes it when source
// has no such file (a file the Thread created). The removal stays inside the
// repository.
func revertFile(ctx context.Context, repo *gitRepo, path, source string) error {
	if repo.hasHead {
		_, err := runGitWrite(ctx, repo.top, nil, "cat-file", "-e", source+":"+path)
		var gerr *gitError
		switch {
		case err == nil:
			if err := checkRestore(ctx, repo, path); err != nil {
				return err
			}
			if _, err := runGitWrite(ctx, repo.top, nil, "restore", "--source="+source, "--worktree", "--", path); err != nil {
				return gitFailed("git restore failed", err)
			}
			return nil
		case !errors.As(err, &gerr):
			return gitFailed("git cat-file failed", err)
		}
	}
	root, err := os.OpenRoot(repo.top)
	if err != nil {
		return newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	if err := root.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return newError(http.StatusConflict, "could not remove %s: %s", path, shortError(err))
	}
	return nil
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
