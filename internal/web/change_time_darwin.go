package web

import (
	"io/fs"
	"syscall"
	"time"
)

// changeTime is when the system last changed anything of a file, its name
// included: unlike the modification time, no program can set it.
func changeTime(info fs.FileInfo) time.Time {
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		return time.Unix(stat.Ctimespec.Unix())
	}
	return info.ModTime()
}
