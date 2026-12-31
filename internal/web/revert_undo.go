package web

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"syscall"
)

// The undo of a revert (docs/guide/git-and-gitlab.md#Changes). What a revert
// takes away can be in no commit, so it is kept before the revert writes, in
// memory, with the Thread. An undo writes it back only where each file is
// still as the revert left it: so it never takes away what came after.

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

var errNotKept = errors.New("cannot be kept for an undo")

// revertUndo is what brings back one revert.
type revertUndo struct {
	id, top string
	files   []undoFile
}

func (u *revertUndo) size() (n int) {
	for _, f := range u.files {
		n += len(f.before.data) + len(f.inWay.data)
	}
	return n
}

// has reports whether the revert changed path.
func (u *revertUndo) has(path string) bool {
	return slices.ContainsFunc(u.files, func(f undoFile) bool { return f.path == path })
}

// undoFile is one path that a revert changes: how it was before, and how the
// revert left it.
type undoFile struct {
	path string
	// folder is the folder of path with its links resolved: an undo writes
	// where the revert did, or not at all.
	folder        string
	before, after pathState
	// way is a file or a link that was in the place of a folder of path, which
	// Git deletes to restore path (inTheWay), and inWay how it was; "" for none.
	way   string
	inWay pathState
	// made are the folders of path that were not there, the outer ones first.
	made []string
}

// pathState is what is at a path: nothing, a file or a link. sum is of the
// bytes of a file or the target of a link, which data has when they are kept.
type pathState struct {
	there bool
	mode  fs.FileMode
	sum   [sha256.Size]byte
	data  []byte
}

func (s pathState) same(o pathState) bool {
	return s.there == o.there && s.mode == o.mode && s.sum == o.sum
}

// readState reads what is at path without following a link there. It keeps the
// content when keep is set; errNotKept says that it cannot: the file is larger
// than maxUndoFile, or it is a folder or a special file.
func readState(root *os.Root, path string, keep bool) (pathState, error) {
	info, err := root.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return pathState{}, nil
	}
	if err != nil {
		return pathState{}, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		target, err := root.Readlink(path)
		return pathState{there: true, mode: info.Mode().Type(), sum: sha256.Sum256([]byte(target)), data: []byte(target)}, err
	}
	if !info.Mode().IsRegular() {
		return pathState{}, errNotKept
	}
	f, err := root.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return pathState{}, err
	}
	defer func() { _ = f.Close() }()
	if info, err = f.Stat(); err != nil {
		return pathState{}, err
	}
	if !info.Mode().IsRegular() || keep && info.Size() > maxUndoFile {
		return pathState{}, errNotKept
	}
	state := pathState{there: true, mode: info.Mode()}
	if !keep {
		hash := sha256.New()
		_, err = io.Copy(hash, f)
		hash.Sum(state.sum[:0])
		return state, err
	}
	if state.data, err = io.ReadAll(io.LimitReader(f, maxUndoFile+1)); err == nil && len(state.data) > maxUndoFile {
		err = errNotKept
	}
	state.sum = sha256.Sum256(state.data)
	return state, err
}

// undoable reports whether a revert of path can have an undo, as the listing
// says before the owner reverts. keepForRevert decides.
func undoable(root *os.Root, path string) bool {
	info, err := root.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return true
	}
	if err != nil {
		at, err := inTheWay(root, path)
		return err == nil && at != path && (at == "" || undoable(root, at))
	}
	return info.Mode()&fs.ModeSymlink != 0 || info.Mode().IsRegular() && info.Size() <= maxUndoFile
}

// keepForRevert keeps what is at paths now, before a revert writes there. An
// error says that this revert can have no undo.
func (r *gitRepo) keepForRevert(paths ...string) (*revertUndo, error) {
	root, err := os.OpenRoot(r.top)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	u := &revertUndo{id: rand.Text(), top: r.top}
	for _, p := range paths {
		f := undoFile{path: p, folder: resolvedFolder(r.top, p)}
		at, err := inTheWay(root, p)
		if err != nil {
			return nil, err
		}
		if at != "" && at != p {
			f.way = at
			if f.inWay, err = readState(root, at, true); err != nil {
				return nil, err
			}
		}
		// Behind a link in the way there can be another file at p, which a
		// restore leaves alone and the removal of a new file takes away. One that
		// cannot even be looked at, as outside the repository, is not removed.
		if f.before, err = readState(root, p, true); err != nil {
			if _, unseen := root.Lstat(p); f.way == "" || unseen == nil {
				return nil, err
			}
		}
		for i, c := range p {
			if c != '/' {
				continue
			}
			if _, err := root.Lstat(p[:i]); f.way != "" && i >= len(f.way) || errors.Is(err, fs.ErrNotExist) {
				f.made = append(f.made, p[:i])
			}
		}
		u.files = append(u.files, f)
	}
	if u.size() > maxUndoBytes {
		return nil, errNotKept
	}
	return u, nil
}

// resolvedFolder is the folder of name in the work tree top, with its links resolved.
func resolvedFolder(top, name string) string {
	return resolvedPath(filepath.Join(top, filepath.FromSlash(path.Dir(name))))
}

// left notes how the revert left the files.
func (u *revertUndo) left() error {
	root, err := os.OpenRoot(u.top)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for i := range u.files {
		f := &u.files[i]
		if f.way != "" {
			now, err := readState(root, f.way, false)
			if err == nil && now.same(f.inWay) {
				f.way, f.inWay, f.made = "", pathState{}, nil // the revert went through the link
			} else {
				f.before, f.folder = pathState{}, resolvedFolder(u.top, f.path) // the other file is still where the link leads
			}
		}
		if f.after, err = readState(root, f.path, false); err != nil {
			return err
		}
	}
	return nil
}

// changed is the first path that is not as the revert left it, "" for none.
func (u *revertUndo) changed(root *os.Root) string {
	for _, f := range u.files {
		if now, err := readState(root, f.path, false); err != nil || !now.same(f.after) || resolvedFolder(u.top, f.path) != f.folder {
			return f.path
		}
		if f.way == "" {
			continue
		}
		// What was in the way comes back in the place of the folders that the
		// revert made, so nothing else may be in them.
		for i, dir := range f.made {
			next := f.path
			if i+1 < len(f.made) {
				next = f.made[i+1]
			}
			if names, err := fs.ReadDir(root.FS(), dir); err != nil || len(names) != 1 || path.Join(dir, names[0].Name()) != next {
				return dir
			}
		}
	}
	return ""
}

// restore writes back what the revert took away. The last file of the revert
// is first: a rename's new path is there again before its old one goes, so
// that a failure in between loses neither.
func (u *revertUndo) restore(root *os.Root) error {
	for _, f := range slices.Backward(u.files) {
		if f.before.there {
			if err := root.MkdirAll(path.Dir(f.path), 0o755); err != nil {
				return err
			}
			if err := f.before.write(root, f.path); err != nil {
				return err
			}
			continue
		}
		if err := root.Remove(f.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		for _, dir := range slices.Backward(f.made) {
			// A folder that has another file by now stays.
			if err := root.Remove(dir); err != nil && f.way != "" {
				return err
			}
		}
		if f.way != "" {
			if err := f.inWay.write(root, f.way); err != nil {
				return err
			}
		}
	}
	return nil
}

// write puts the state at name, in one step: a failure leaves what is there.
func (s pathState) write(root *os.Root, name string) (err error) {
	next := path.Join(path.Dir(name), ".uam-undo-"+rand.Text())
	defer func() {
		if err != nil {
			_ = root.Remove(next)
		}
	}()
	if s.mode&fs.ModeSymlink != 0 {
		if err := root.Symlink(string(s.data), next); err != nil {
			return err
		}
		return root.Rename(next, name)
	}
	f, err := root.OpenFile(next, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(s.data)
	if err == nil {
		err = f.Chmod(s.mode)
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return root.Rename(next, name)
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
	at := slices.IndexFunc(files.undos, func(u *revertUndo) bool { return u.id == undo && u.top == repo.top })
	var u *revertUndo
	var later []*revertUndo
	if at >= 0 {
		u, later = files.undos[at], slices.Clone(files.undos[at+1:])
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if u == nil {
		return &Error{Status: http.StatusGone, Code: codeUndoGone, Message: "This revert is undone already, or it is too old to undo."}
	}
	root, err := os.OpenRoot(repo.top)
	if err != nil {
		return newError(http.StatusBadGateway, "could not open the repository: %s", shortError(err))
	}
	defer func() { _ = root.Close() }()
	if changed := u.changed(root); changed != "" {
		message := changed + " changed after the revert. Undo would lose that change."
		if slices.ContainsFunc(later, func(l *revertUndo) bool { return l.has(changed) }) {
			message = "Undo the later revert of " + changed + " first."
		}
		return &Error{Status: http.StatusConflict, Code: codeUndoChanged, Refs: []string{changed}, Message: message}
	}
	if err := u.restore(root); err != nil {
		return newError(http.StatusConflict, "could not undo the revert: %s", shortError(err))
	}
	m.mu.Lock()
	files.undos = slices.DeleteFunc(files.undos, func(o *revertUndo) bool { return o == u })
	m.kickDiffLocked(t.session)
	m.mu.Unlock()
	m.refreshBranches(ctx, true, t.projectID)
	return nil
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
