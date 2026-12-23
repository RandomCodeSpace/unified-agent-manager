package web

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// A run killed mid-write leaves its temp files beside the store; the next
// start removes them, and the list of refused web hosts of an earlier version,
// and leaves every other file alone.
func TestStartRemovesTempFilesOfAKilledRun(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	dir := filepath.Dir(st.Path())
	orphans := []string{".token-usage-4269162127", ".worktrees-1", ".uam-counts-2", ".fetch-fuses-3", "fetch-fuses.json", utilityLogFile + ".tmp.4"}
	kept := []string{"web-token-usage.json.bak.1", ".token-usage-notes", "notes.txt"}
	for _, name := range append(append([]string{}, orphans...), kept...) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	startManager(t, st, agenttest.NewProvider("fake", allCaps))
	for _, name := range orphans {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Errorf("%s survived the start: %v", name, err)
		}
	}
	for _, name := range kept {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("the start removed %s: %v", name, err)
		}
	}
}

// unsyncedDir is a folder that takes new files but cannot be opened, so not
// synced either: a write that syncs its folder fails there.
func unsyncedDir(t *testing.T) string {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root opens every folder")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o300); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	return dir
}

// A file UAM counts as written has its name on disk too.
func TestWritesSyncTheirFolder(t *testing.T) {
	t.Parallel()
	for name, write := range map[string]func(dir string) error{
		"new token": func(dir string) error {
			_, err := LoadOrCreateToken(filepath.Join(dir, tokenFileName))
			return err
		},
		"chosen token": func(dir string) error {
			return SetToken(filepath.Join(dir, tokenFileName), strings.Repeat("t", minTokenLen))
		},
		"No Project marker": func(dir string) error {
			return (&Manager{now: time.Now}).markScratch(dir)
		},
	} {
		t.Run(name, func(t *testing.T) {
			if err := write(unsyncedDir(t)); !errors.Is(err, fs.ErrPermission) {
				t.Fatalf("err = %v, want the folder's sync to fail", err)
			}
		})
	}
}
