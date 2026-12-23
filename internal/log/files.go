package log

import (
	"os"
	"path/filepath"
	"strconv"
)

// Files lists the log files there are, the active one first, then its
// backups from the newest to the oldest.
func Files() []string {
	var files []string
	for i := 0; i <= maxBackups; i++ {
		path := filepath.Join(cacheDir(), logName)
		if i > 0 {
			path += "." + strconv.Itoa(i)
		}
		if fi, err := os.Stat(path); err == nil && fi.Mode().IsRegular() {
			files = append(files, path)
		}
	}
	return files
}
