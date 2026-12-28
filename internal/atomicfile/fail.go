package atomicfile

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// failing maps each folder or file a test made fail to its error (FailWrites).
var failing sync.Map

// FailWrites has every write of a file under dir, or of the file dir, fail with err once its
// content is in the temporary file, as a disk without space does, and every
// SyncDir of these folders, until end is called. Only tests call it.
func FailWrites(dir string, err error) (end func()) {
	failing.Store(dir, err)
	return func() { failing.Delete(dir) }
}

// Failure is the error a test set for a write of path by other means than this
// package; nil for none, so always outside of tests.
func Failure(path string) error { return failure(path, path) }

// failure is the error a test set for the write of path to temp; nil for none.
func failure(path, temp string) (err error) {
	failing.Range(func(dir, cause any) bool {
		if dir := filepath.Clean(dir.(string)); path == dir || strings.HasPrefix(path, dir+string(os.PathSeparator)) {
			err = &fs.PathError{Op: "write", Path: temp, Err: cause.(error)}
		}
		return err == nil
	})
	return err
}
