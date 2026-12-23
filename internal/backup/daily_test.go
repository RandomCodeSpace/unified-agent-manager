package backup

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

var dailyStart = time.Date(2026, 3, 1, 12, 0, 0, 0, time.Local)

// dailyDir is the state file and the folder of its copies, both in a new
// settings folder.
func dailyDir(t *testing.T) (state, dir string) {
	t.Helper()
	config := t.TempDir()
	return filepath.Join(config, "sessions.json"), filepath.Join(config, DirName, DailyDirName)
}

func saveState(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func copyDaily(t *testing.T, state, dir string, now time.Time) {
	t.Helper()
	if err := CopyDaily(state, dir, now); err != nil {
		t.Fatal(err)
	}
}

func dailyNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func TestCopyDailyCopiesOnceADayOwnerOnly(t *testing.T) {
	state, dir := dailyDir(t)
	saveState(t, state, `{"n":1}`)
	copyDaily(t, state, dir, dailyStart)
	saveState(t, state, `{"n":2}`)
	copyDaily(t, state, dir, dailyStart.Add(time.Hour))
	path := filepath.Join(dir, "sessions-2026-03-01.json")
	if names := dailyNames(t, dir); !slices.Equal(names, []string{filepath.Base(path)}) {
		t.Fatalf("copies = %v, want the first of the day only", names)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != `{"n":1}` {
		t.Fatalf("copy = %q, %v", data, err)
	}
	for p, want := range map[string]fs.FileMode{path: 0o600, dir: 0o700} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != want {
			t.Fatalf("%s: mode %v, %v; want %v", p, info.Mode(), err, want)
		}
	}
	copyDaily(t, state, dir, dailyStart.AddDate(0, 0, 1))
	if names := dailyNames(t, dir); len(names) != 2 {
		t.Fatalf("copies on the next day = %v, want 2", names)
	}
}

func TestCopyDailySkipsAnUnchangedState(t *testing.T) {
	state, dir := dailyDir(t)
	saveState(t, state, `{"n":1}`)
	copyDaily(t, state, dir, dailyStart)
	copyDaily(t, state, dir, dailyStart.AddDate(0, 0, 1))
	if names := dailyNames(t, dir); len(names) != 1 {
		t.Fatalf("copies = %v, want no second one of the same state", names)
	}
}

func TestCopyDailyKeepsTheLastSeven(t *testing.T) {
	state, dir := dailyDir(t)
	for day := range 9 {
		saveState(t, state, `{"n":`+string(rune('0'+day))+`}`)
		copyDaily(t, state, dir, dailyStart.AddDate(0, 0, day))
	}
	names := dailyNames(t, dir)
	if len(names) != 7 || names[0] != "sessions-2026-03-03.json" || names[6] != "sessions-2026-03-09.json" {
		t.Fatalf("copies = %v, want the last seven", names)
	}
}

// A broken state file must not push the good copies out.
func TestCopyDailyRefusesABrokenState(t *testing.T) {
	state, dir := dailyDir(t)
	saveState(t, state, `{"n":`)
	if err := CopyDaily(state, dir, dailyStart); err == nil {
		t.Fatal("copied a broken state file")
	}
	if names := dailyNames(t, dir); len(names) != 0 {
		t.Fatalf("copies = %v, want none", names)
	}
}

func TestCopyDailyWithoutAStateDoesNothing(t *testing.T) {
	state, dir := dailyDir(t)
	copyDaily(t, state, dir, dailyStart)
	if last, err := LastDaily(dir); err != nil || !last.IsZero() {
		t.Fatalf("last = %v, %v; want none", last, err)
	}
}

func TestLastDailyIsWhenTheNewestCopyWasMade(t *testing.T) {
	state, dir := dailyDir(t)
	saveState(t, state, `{"n":1}`)
	before := time.Now().Add(-time.Second)
	copyDaily(t, state, dir, dailyStart)
	saveState(t, filepath.Join(dir, "notes.json"), "{}") // the owner's own file
	last, err := LastDaily(dir)
	if err != nil || last.Before(before) || last.After(time.Now().Add(time.Second)) {
		t.Fatalf("last = %v, %v; want now", last, err)
	}
}
