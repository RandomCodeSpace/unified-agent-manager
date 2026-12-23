package web

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// removeTempFiles removes the files in dir that atomicfile left when the
// process was killed mid-write: a name of one of prefixes and the digits
// os.CreateTemp adds. The caller is the only writer of those files and writes
// none meanwhile.
func removeTempFiles(dir string, prefixes ...string) {
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		temp := slices.ContainsFunc(prefixes, func(p string) bool {
			digits, ok := strings.CutPrefix(e.Name(), p)
			return ok && digits != "" && strings.Trim(digits, "0123456789") == ""
		})
		if temp && e.Type().IsRegular() {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}
