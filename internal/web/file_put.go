package web

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

// The files that UAM itself puts into a work tree (RevertChange, UndoRevert).
//
// Git does not write there: it runs the hooks of the repository, and it
// replaces what came after the last look. UAM makes the new file beside the old
// one and gives each the other's name in one step. Only then it looks at the
// one it took away. When that is not what it read before, both go back and
// nothing is different. So what somebody writes at the same moment stays. When
// UAM stops half way, the old file or the new one is in place, and the other is
// beside it under a name that starts with besidePrefix.

const besidePrefix = ".uam-"

// maxDigestBytes is how much of the files of one list is read for their digests.
const maxDigestBytes = 64 << 20

// errNotAFile says that a folder with files in it, or a special file, is at a path.
var errNotAFile = errors.New("not a file")

// blockedError says that at, where a folder of a path was, is a file or a link.
type blockedError struct{ at string }

func (e *blockedError) Error() string { return e.at + " is not a folder" }

// changedError says that path is not as it was read. left are the files that
// have a text which came meanwhile and has no other place.
type changedError struct {
	path string
	left []string
}

func (e *changedError) Error() string { return e.path + " changed" }

// pathState is what is at a path: nothing, a file, a link or an empty folder.
// sum is of the bytes of a file or the target of a link; data has them when kept
// is set.
type pathState struct {
	there bool
	mode  fs.FileMode
	sum   [sha256.Size]byte
	data  []byte
	kept  bool
}

func (s pathState) same(o pathState) bool {
	return s.there == o.there && s.mode == o.mode && s.sum == o.sum
}

// digest names the state: it is another one for each other content or mode.
func (s pathState) digest() string {
	if !s.there {
		return "gone"
	}
	sum := sha256.Sum256(append([]byte(s.mode.String()+"\n"), s.sum[:]...))
	return hex.EncodeToString(sum[:16])
}

// readState reads what is at name without following a link there. It keeps the
// content of a file of up to keep bytes.
func readState(root *os.Root, name string, keep int64) (pathState, error) {
	info, err := root.Lstat(name)
	switch {
	case errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR):
		return pathState{kept: true}, nil
	case err != nil:
		return pathState{}, err
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := root.Readlink(name)
		return pathState{there: true, mode: info.Mode().Type(), sum: sha256.Sum256([]byte(target)), data: []byte(target), kept: true}, err
	case !info.IsDir() && !info.Mode().IsRegular():
		return pathState{}, errNotAFile
	}
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return pathState{}, err
	}
	defer func() { _ = f.Close() }()
	if info, err = f.Stat(); err != nil {
		return pathState{}, err
	}
	state := pathState{there: true, mode: info.Mode(), kept: info.IsDir() || info.Size() <= keep}
	if info.IsDir() {
		if _, err := f.Readdirnames(1); !errors.Is(err, io.EOF) {
			return pathState{}, errors.Join(errNotAFile, err)
		}
		return state, nil
	}
	if !info.Mode().IsRegular() {
		return pathState{}, errNotAFile
	}
	hash, data := sha256.New(), bytes.Buffer{}
	out := io.Writer(hash)
	if state.kept {
		out = io.MultiWriter(hash, &data)
	}
	_, err = io.Copy(out, f)
	hash.Sum(state.sum[:0])
	if state.kept = state.kept && int64(data.Len()) <= keep; state.kept {
		state.data = data.Bytes()
	}
	return state, err
}

// fileStamp names what is at a path without a look into it: it changes with
// each write, also one that keeps the length and sets the time back.
func fileStamp(info fs.FileInfo) string {
	var inode uint64
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		inode = stat.Ino
	}
	return strings.Join([]string{"~" + strconv.FormatInt(info.Size(), 36), strconv.FormatInt(info.ModTime().UnixNano(), 36),
		strconv.FormatInt(changeTime(info).UnixNano(), 36), strconv.FormatUint(inode, 36)}, "-")
}

// stampAt is the fileStamp of path in root, "gone" for none there and "" when it
// cannot be looked at.
func stampAt(root *os.Root, path string) string {
	info, err := root.Lstat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "gone"
	case err != nil:
		return ""
	}
	return fileStamp(info)
}

// fileDigest is the digest of path as a list of changes has it: of its content,
// or the fileStamp of a file that is larger than an undo keeps or than what is
// left to read for the list.
func fileDigest(root *os.Root, path string, left *int64) string {
	info, err := root.Lstat(path)
	if err != nil || info.Mode().IsRegular() && info.Size() > min(*left, maxUndoFile) {
		return stampAt(root, path)
	}
	state, err := readState(root, path, 0)
	if err != nil {
		return stampAt(root, path)
	}
	*left -= info.Size()
	return state.digest()
}

// filePut puts one path from the state from into the state to.
type filePut struct {
	path     string
	from, to pathState
	root     *os.Root
	// dir is the folder of path, held open: a link that comes in its place
	// changes nothing. It is the last one that is there while missing are not.
	dir     *os.Root
	missing []string
	// made are the folders that the put made, the outer ones first.
	made []string
	// beside is a file in dir: the new one until it is in place, then what was
	// there before; "" for none.
	beside       string
	placed, done bool
}

func (p *filePut) name() string { return path.Base(p.path) }

// openPut opens the folder of name in root and reads what is at name. Every
// folder on the way must be one: Git has no file behind a link.
func openPut(root *os.Root, name string, keep int64) (*filePut, error) {
	p := &filePut{path: name, root: root}
	var err error
	if p.dir, err = root.OpenRoot("."); err != nil {
		return nil, err
	}
	at := ""
	for part := range strings.SplitSeq(path.Dir(name), "/") {
		if part == "." {
			break
		}
		at = path.Join(at, part)
		if len(p.missing) == 0 {
			err = p.enter(part, at)
		}
		if len(p.missing) > 0 || errors.Is(err, fs.ErrNotExist) {
			p.missing, err = append(p.missing, at), nil
		}
		if err != nil {
			p.close()
			return nil, err
		}
	}
	if len(p.missing) > 0 {
		p.from = pathState{kept: true}
	} else if p.from, err = readState(p.dir, p.name(), keep); err != nil {
		p.close()
		return nil, err
	}
	return p, nil
}

// enter goes on from dir to the folder part in it, which is at in the root.
func (p *filePut) enter(part, at string) error {
	info, err := p.dir.Lstat(part)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return &blockedError{at}
	}
	next, err := p.dir.OpenRoot(part)
	if err != nil {
		return err
	}
	if opened, err := next.Stat("."); err != nil || !os.SameFile(info, opened) {
		_ = next.Close()
		return &blockedError{at}
	}
	_ = p.dir.Close()
	p.dir = next
	return nil
}

// close ends the put. One that is not done leaves nothing behind.
func (p *filePut) close() {
	if !p.done {
		if p.beside != "" {
			_ = p.dir.Remove(p.beside)
		}
		for _, dir := range slices.Backward(p.made) {
			_ = p.root.Remove(dir) // one that has another file by now stays
		}
	}
	_ = p.dir.Close()
}

// is reports whether the put read what a list of changes gave digest for.
func (p *filePut) is(digest string) bool {
	if strings.HasPrefix(digest, "~") {
		return stampAt(p.dir, p.name()) == digest
	}
	return p.from.digest() == digest
}

// stage makes the new file beside the path, with the content that fill writes.
// The mode of a new file goes through the umask, unless it is exact.
func (p *filePut) stage(mode fs.FileMode, exact bool, fill func(io.Writer) error) error {
	for _, at := range p.missing {
		if err := p.dir.Mkdir(path.Base(at), 0o777); err != nil { // #nosec G301 -- a folder of the owner's repository, as Git makes it.
			return err
		}
		p.made = append(p.made, at)
		if err := p.enter(path.Base(at), at); err != nil {
			return err
		}
	}
	p.missing = nil
	name := besideName(p.path)
	var err error
	switch {
	case mode.IsDir():
		if err = p.dir.Mkdir(name, 0o700); err == nil {
			p.beside = name
			err = p.dir.Chmod(name, mode)
		}
	case mode&fs.ModeSymlink != 0:
		var target strings.Builder
		if err = fill(&target); err == nil {
			err = p.dir.Symlink(target.String(), name)
		}
	default:
		perm := mode.Perm()
		if exact {
			perm = 0o600
		}
		var f *os.File
		if f, err = p.dir.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm); err != nil {
			return err
		}
		p.beside = name
		if err = fill(f); err == nil && exact {
			err = f.Chmod(mode)
		}
		if err == nil {
			err = f.Sync()
		}
		err = errors.Join(err, f.Close())
	}
	if err != nil {
		return err
	}
	p.beside = name
	p.to, err = readState(p.dir, name, 0)
	return err
}

// putFiles does all puts, in their order, or none of them.
func putFiles(puts []*filePut) error {
	var err error
	for _, p := range puts {
		if err = p.swap(); err != nil {
			break
		}
	}
	for _, p := range puts {
		if err == nil {
			err = p.check()
		}
	}
	if err == nil {
		for _, p := range puts {
			if p.done = true; p.beside != "" {
				_ = p.dir.Remove(p.beside)
			}
		}
		return nil
	}
	var left []string
	for _, p := range slices.Backward(puts) {
		if p.placed && !p.back() {
			left = append(left, path.Join(path.Dir(p.path), p.beside))
			p.beside = ""
		}
	}
	var changed *changedError
	if errors.As(err, &changed) {
		changed.left = left
	} else if len(left) > 0 {
		err = fmt.Errorf("%w; a text that has no other place is in %s", err, strings.Join(left, ", "))
	}
	return err
}

// swap puts the new state in place. What was there is then beside it.
func (p *filePut) swap() (err error) {
	switch {
	case p.from.same(p.to):
		return nil
	case p.from.there && p.to.there:
		err = exchange(p.dir, p.beside, p.name())
	case p.to.there:
		if err = place(p.dir, p.beside, p.name()); err == nil {
			p.beside = ""
		}
	default:
		aside := besideName(p.path)
		if err = p.dir.Rename(p.name(), aside); err == nil {
			p.beside = aside
		}
	}
	p.placed = err == nil
	if errors.Is(err, fs.ErrExist) || errors.Is(err, fs.ErrNotExist) {
		return &changedError{path: p.path}
	}
	return err
}

// check looks at what the put took away: it must be what was read before.
func (p *filePut) check() error {
	at := p.beside
	switch {
	case !p.placed:
		at = p.name()
	case !p.from.there:
		return nil // place takes nothing away
	}
	if now, err := readState(p.dir, at, 0); err != nil || !now.same(p.from) {
		return &changedError{path: p.path}
	}
	return nil
}

// back takes back a put that is in place. False says that a text which came
// meanwhile stays beside the path, because another one is there.
func (p *filePut) back() bool {
	switch {
	case p.from.there && p.to.there:
		err := exchange(p.dir, p.beside, p.name())
		if errors.Is(err, fs.ErrNotExist) { // the new file is gone already
			err = place(p.dir, p.beside, p.name())
			p.to = pathState{}
		}
		if err != nil {
			return false
		}
	case p.from.there:
		if place(p.dir, p.beside, p.name()) != nil {
			return false
		}
	default:
		aside := besideName(p.path)
		if p.dir.Rename(p.name(), aside) != nil {
			return true // the new file is gone already
		}
		p.beside = aside
	}
	if !p.to.there {
		p.beside = ""
		return true
	}
	// Beside the path is now the new file, or what somebody made of it.
	if now, err := readState(p.dir, p.beside, 0); err == nil && now.same(p.to) {
		return true // close removes it
	}
	if !p.from.there && place(p.dir, p.beside, p.name()) == nil {
		p.beside = ""
		return true
	}
	return false
}

// besideName is a new name for a file beside the one at name, for a short time.
func besideName(name string) string {
	base := path.Base(name)
	return besidePrefix + rand.Text()[:10] + "-" + strings.ToValidUTF8(base[:min(len(base), 100)], "")
}

// exchangeIn is replaced by tests.
var exchangeIn = atomicfile.ExchangeIn

// exchange gives each of two names in dir the other's file in one step.
func exchange(dir *os.Root, a, b string) error {
	at, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer func() { _ = at.Close() }()
	if err = exchangeIn(at, a, b); !notOnThisDisk(err) {
		return err
	}
	// Without that step b has no file for a moment.
	aside := besideName(b)
	if err := dir.Rename(b, aside); err != nil {
		return err
	}
	if err := place(dir, a, b); err != nil {
		if back := place(dir, aside, b); back != nil {
			return fmt.Errorf("%w; the file is now %s", err, aside)
		}
		return err
	}
	return dir.Rename(aside, a)
}

// place gives the file a in dir the name b, which no other file may have.
func place(dir *os.Root, a, b string) error {
	err := dir.Link(a, b)
	if err == nil {
		return dir.Remove(a)
	}
	if !notOnThisDisk(err) && !errors.Is(err, fs.ErrPermission) {
		return err
	}
	// A disk without hard links, or a folder.
	if _, err := dir.Lstat(b); !errors.Is(err, fs.ErrNotExist) {
		return errors.Join(fs.ErrExist, err)
	}
	return dir.Rename(a, b)
}

// notOnThisDisk reports whether err says that the file system cannot do a step.
func notOnThisDisk(err error) bool {
	return errors.Is(err, errors.ErrUnsupported) || errors.Is(err, syscall.EINVAL)
}
