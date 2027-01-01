package web

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"slices"
	"syscall"
)

// The undo of a revert (docs/guide/git-and-gitlab.md#Changes). What a revert
// takes away can be in no commit, so it is kept in memory, with the Thread, until
// the service ends. An undo writes it back only where each file is still as the revert left it: so it
// never takes away what came after.

const (
	// maxUndoFile is the largest file that is kept, maxUndoBytes and maxUndos
	// how much and how many reverts a Thread keeps; the oldest go first.
	maxUndoFile  = 4 << 20
	maxUndoBytes = 16 << 20
	maxUndos     = 50
)

const (
	// codeNoUndo refuses a revert that was asked for with an undo and can have none.
	codeNoUndo = "no_undo"
	// codeUndoGone refuses an undo that is used or no longer kept, and
	// codeUndoChanged one of a file that changed after its revert.
	codeUndoGone    = "undo_gone"
	codeUndoChanged = "undo_changed"
)

// revertUndo is what brings back one revert. seq grows with each revert of any
// Thread.
type revertUndo struct {
	id, top string
	seq     uint64
	files   []undoFile
}

func (u *revertUndo) size() (n int) {
	for _, f := range u.files {
		n += len(f.before.data)
	}
	return n
}

// complete reports whether u has all that it needs to bring the revert back.
func (u *revertUndo) complete() bool {
	return u.size() <= maxUndoBytes && !slices.ContainsFunc(u.files, func(f undoFile) bool { return !f.before.kept || len(f.before.data) > maxUndoFile })
}

// changed reports whether the revert changed path.
func (u *revertUndo) changed(path string) bool {
	return slices.ContainsFunc(u.files, func(f undoFile) bool { return f.path == path && !f.before.same(f.after) })
}

// undoFile is one path that a revert changed: how it was before, and how the
// revert left it. made are the folders of path that the revert made, the outer
// ones first.
type undoFile struct {
	path          string
	before, after pathState
	made          []string
}

// undoable reports whether a revert of path can have an undo, as the listing
// says before the owner reverts. RevertChange decides.
func undoable(root *os.Root, path string) bool {
	info, err := root.Lstat(path)
	if err != nil {
		return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
	}
	return info.Mode()&fs.ModeSymlink != 0 || info.Mode().IsRegular() && info.Size() <= maxUndoFile
}

// keepUndo keeps u with the Thread and lets the oldest go. The caller holds
// Manager.mu.
func (files *threadChangedFiles) keepUndo(u *revertUndo) {
	files.undos = append(files.undos, u)
	total := 0
	for i, one := range slices.Backward(files.undos) {
		if total += one.size(); total > maxUndoBytes || len(files.undos)-i > maxUndos {
			files.undos = slices.Delete(files.undos, 0, i+1)
			return
		}
	}
}

// laterRevertLocked is the path of u that a later revert of any Thread changed
// too, "" for none: what that one took away is in between. A settled Thread
// cannot undo its own, so nothing waits for it. The caller holds Manager.mu.
func (m *Manager) laterRevertLocked(u *revertUndo) string {
	for _, s := range m.sessions {
		if s.readOnlyLocked() != nil {
			continue
		}
		for _, later := range s.files.undos {
			if later.top != u.top || later.seq <= u.seq {
				continue
			}
			for _, f := range u.files {
				if later.changed(f.path) {
					return f.path
				}
			}
		}
	}
	return ""
}

// UndoRevert brings back what the revert named undo took away: bytes, mode,
// kind and old name. It changes nothing, and says why, when a file is not as
// the revert left it. Two reverts of one file are undone the last one first.
func (m *Manager) UndoRevert(ctx context.Context, id, undo string) error {
	t, repo, unlock, err := m.openWriteRepo(ctx, id)
	if err != nil {
		return err
	}
	defer unlock()
	files := &t.session.files
	m.mu.Lock()
	err = t.session.readOnlyLocked()
	var u *revertUndo
	later := ""
	if at := slices.IndexFunc(files.undos, func(u *revertUndo) bool { return u.id == undo && u.top == repo.top }); at >= 0 {
		u = files.undos[at]
		later = m.laterRevertLocked(u)
	}
	m.mu.Unlock()
	switch {
	case err != nil:
		return err
	case u == nil:
		return &Error{Status: http.StatusGone, Code: codeUndoGone, Message: "This revert is undone already, it is too old to undo, or UAM started again after it."}
	case later != "":
		return undoRefused(later, "Undo the later revert of "+later+" first.")
	}
	if err := u.bringBack(); err != nil {
		return err
	}
	m.mu.Lock()
	files.undos = slices.DeleteFunc(files.undos, func(o *revertUndo) bool { return o == u })
	m.kickDiffLocked(t.session)
	m.mu.Unlock()
	m.refreshBranches(ctx, true, t.projectID)
	return nil
}

func undoRefused(path, message string) error {
	return &Error{Status: http.StatusConflict, Code: codeUndoChanged, Refs: []string{path}, Message: message}
}

// bringBack puts each file back as it was before the revert, or changes none.
// The last file of the revert is first: a rename's new path is there again
// before its old one goes.
func (u *revertUndo) bringBack() error {
	root, err := os.OpenRoot(u.top)
	if err != nil {
		return newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	var puts []*filePut
	for _, f := range slices.Backward(u.files) {
		put, err := openPut(root, f.path, 0)
		if err == nil {
			defer put.close()
			if !put.from.same(f.after) {
				err = &changedError{path: f.path}
			} else if puts = append(puts, put); f.before.there {
				err = put.stage(f.before.mode, true, fillWith(f.before.data))
			}
		}
		if err != nil {
			return undoFailed(f.path, err)
		}
	}
	if err := putFiles(puts); err != nil {
		return undoFailed(u.files[0].path, err)
	}
	for _, f := range u.files {
		for _, dir := range slices.Backward(f.made) {
			_ = root.Remove(dir) // one that has another file by now stays
		}
	}
	return nil
}

// undoFailed says why an undo of the revert of path changed nothing.
func undoFailed(path string, err error) error {
	var changed *changedError
	var blocked *blockedError
	switch {
	case errors.As(err, &blocked):
		path = blocked.at
	case errors.As(err, &changed):
		path = changed.path
		if len(changed.left) > 0 {
			return undoRefused(path, fmt.Sprintf("%s changed during the undo. The other text is in %s.", path, changed.left))
		}
	case !errors.Is(err, errNotAFile):
		return newError(http.StatusConflict, "could not undo the revert: %s", shortError(err))
	}
	return undoRefused(path, path+" changed after the revert. Undo would lose that change.")
}

func (s *Server) handleUndoRevert(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Undo string `json:"undo"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.m.UndoRevert(r.Context(), r.PathValue("id"), body.Undo); err != nil {
		writeFailure(w, err)
		return
	}
	s.m.count("reverts_undone")
	w.WriteHeader(http.StatusNoContent)
}
