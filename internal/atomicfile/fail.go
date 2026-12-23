package atomicfile

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// failing maps each folder a test made fail to its error (FailWrites).
var failing sync.Map

// FailWrites has every write of a file under dir fail with err once its
// content is in the temporary file, as a disk without space does, until end is
// called. Only tests call it.
func FailWrites(dir string, err error) (end func()) {
	failing.Store(dir, err)
	return func() { failing.Delete(dir) }
}

// failure is the error a test set for the write of path to temp; nil for none.
func failure(path, temp string) (err error) {
	failing.Range(func(dir, cause any) bool {
		if strings.HasPrefix(path, filepath.Clean(dir.(string))+string(os.PathSeparator)) {
			err = &fs.PathError{Op: "write", Path: temp, Err: cause.(error)}
		}
		return err == nil
	})
	return err
}
