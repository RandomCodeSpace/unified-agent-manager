package backup

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

// The daily copies: DirName/DailyDirName holds UAM's state file as it was on
// the last days it changed. They need no idle moment, as a full backup does,
// and hold no Copilot session.
const (
	DailyDirName = "daily"
	// DailyTempPrefix starts the name of a copy being written; what os.CreateTemp
	// adds follows.
	DailyTempPrefix = ".daily-"

	dailyKeep = 7
	dailyName = "sessions-2006-01-02.json"
)

var dailyPattern = regexp.MustCompile(`^sessions-\d{4}-\d{2}-\d{2}\.json$`)

// CopyDaily copies the state file at path into dir, owner-only, unless today
// has a copy or the file is as in the newest one, and keeps the newest seven.
// Without a state file it does nothing. The store replaces the file whole, so
// it is complete whenever it is read; one that is broken all the same is
// refused, so it never takes the place of a good copy.
func CopyDaily(path, dir string, now time.Time) error {
	return CopySnapshot(path, dir, now, func() ([]byte, error) { return os.ReadFile(path) }) // #nosec G304 -- the state file of the service itself.
}

// CopySnapshot fetches sealed portable state only when a new copy is due.
func CopySnapshot(path, dir string, now time.Time, snapshot func() ([]byte, error)) error {
	names, err := dailyCopies(dir)
	if err != nil {
		return err
	}
	to := filepath.Join(dir, now.Format(dailyName))
	if _, err := os.Stat(to); err == nil {
		return nil
	}
	data, err := snapshot()
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !json.Valid(data) {
		return fmt.Errorf("%s is not complete", path)
	}
	if n := len(names); n > 0 {
		if last, err := os.ReadFile(filepath.Join(dir, names[n-1])); err == nil && bytes.Equal(last, data) { // #nosec G304 -- a copy this made.
			return nil
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := atomicfile.Write(to, DailyTempPrefix+"*", data); err != nil {
		return err
	}
	var errs []error
	for _, name := range names[:max(0, len(names)-(dailyKeep-1))] {
		errs = append(errs, os.Remove(filepath.Join(dir, name)))
	}
	return errors.Join(errs...)
}

// LastDaily is when the newest daily copy in dir was made; zero without one.
func LastDaily(dir string) (time.Time, error) {
	names, err := dailyCopies(dir)
	if err != nil || len(names) == 0 {
		return time.Time{}, err
	}
	info, err := os.Stat(filepath.Join(dir, names[len(names)-1]))
	if err != nil {
		return time.Time{}, err
	}
	return info.ModTime(), nil
}

// dailyCopies names the copies in dir, oldest first.
func dailyCopies(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir) // sorted by name, so by date
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if e.Type().IsRegular() && dailyPattern.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	return names, nil
}
