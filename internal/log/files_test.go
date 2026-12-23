package log

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestFilesListsTheLogAndItsBackupsNewestFirst(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", dir)
	if got := Files(); len(got) != 0 {
		t.Fatalf("Files without a log = %q", got)
	}
	for _, name := range []string{"uam.log.2", "uam.log", "uam.log.lock", "uam.log.9"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "uam.log.1"), 0o700); err != nil {
		t.Fatal(err)
	}
	if got, want := Files(), []string{filepath.Join(dir, "uam.log"), filepath.Join(dir, "uam.log.2")}; !slices.Equal(got, want) {
		t.Fatalf("Files = %q, want %q", got, want)
	}
}
