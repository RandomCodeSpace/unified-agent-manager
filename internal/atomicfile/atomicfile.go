// Package atomicfile writes files whole. The content goes to a new temporary
// file beside the target, owner-only (0600), is synced to disk and put in
// place by name, and the folder is synced, so a crash or a power loss leaves
// the old file or the new one, never part of either.
package atomicfile

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// Write replaces path with data. pattern names the temporary file, as
// os.CreateTemp takes it; path's folder must exist.
func Write(path, pattern string, data []byte) error {
	return place(path, pattern, bytesOf(data), os.Rename)
}

// WriteFrom is Write for content that fill writes. fill may also change the
// file's mode and times.
func WriteFrom(path, pattern string, fill func(*os.File) error) error {
	return place(path, pattern, fill, os.Rename)
}

// Create is Write for a file that must not exist yet: one that does is kept,
// and the error is fs.ErrExist.
func Create(path, pattern string, data []byte) error {
	return place(path, pattern, bytesOf(data), os.Link)
}

func bytesOf(data []byte) func(*os.File) error {
	return func(f *os.File) error {
		_, err := f.Write(data)
		return err
	}
}

func place(path, pattern string, fill func(*os.File) error, publish func(from, to string) error) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	if err = fill(f); err == nil {
		err = failure(path, f.Name())
	}
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if err := publish(f.Name(), path); err != nil {
		return err
	}
	return SyncDir(dir)
}

// SyncDir syncs dir, so the names just made, renamed or removed in it survive
// a power loss. A file system that cannot sync a folder has nothing to sync.
func SyncDir(dir string) error {
	if err := Failure(dir); err != nil {
		return err
	}
	f, err := os.Open(dir) // #nosec G304 -- a folder of UAM's own data.
	if err != nil {
		return err
	}
	err = f.Sync()
	if errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENOTSUP) {
		err = nil
	}
	return errors.Join(err, f.Close())
}
