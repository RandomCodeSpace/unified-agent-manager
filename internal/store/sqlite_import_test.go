package store

import (
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

// setAside are the databases in dir that a start put aside.
func setAside(t *testing.T, dir string) []string {
	t.Helper()
	names, err := filepath.Glob(filepath.Join(dir, DatabaseName+".bak.*"))
	ok(t, err)
	return names
}

// An older version can go on with the old files when a start ended before its
// first move. The next start then imports what is there now.
func TestSQLiteImportsAgainWhatAnOlderVersionChanged(t *testing.T) {
	const todos, added = "web-attachments/one/todos.json", "web-attachments/one/12345678-1234-4234-9234-123456789abc.json"
	const newer = `{"schema_version":4,"default_agent":"later","sessions":{}}`
	for name, test := range map[string]struct {
		change map[string]string // "": gone
		agent  string
	}{
		"the state file changed":  {map[string]string{LegacyName: newer}, "later"},
		"another file changed":    {map[string]string{todos: "new"}, "before"},
		"a file is new":           {map[string]string{added: "{}"}, "before"},
		"a file is gone":          {map[string]string{todos: ""}, "before"},
		"everything is different": {map[string]string{LegacyName: newer, todos: "", added: "{}"}, "later"},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			files := map[string]string{LegacyName: strings.Replace(newer, "later", "before", 1), todos: "{}"}
			writeFiles(t, dir, files)
			folder := importOnly(t, dir)
			// It ended with the folder for the old files made, and with no file in it.
			ok(t, os.MkdirAll(filepath.Join(dir, folder, "web-attachments/one"), 0o700))
			ok(t, stopOlderVersions(filepath.Join(dir, folder, LegacyName)))
			for name, data := range test.change {
				if files[name] = data; data == "" {
					ok(t, os.Remove(filepath.Join(dir, name)))
					continue
				}
				writeFiles(t, dir, map[string]string{name: data})
			}
			st := newDatabase(t, dir)
			cfg, err := st.Load()
			ok(t, err)
			if cfg.DefaultAgent != test.agent {
				t.Errorf("has the state of %q, want %q", cfg.DefaultAgent, test.agent)
			}
			folders, _ := filepath.Glob(filepath.Join(dir, "before-sqlite-*"))
			if len(folders) != 1 {
				t.Fatalf("folders of old files: %v", folders)
			}
			for name, want := range files {
				data, err := os.ReadFile(filepath.Join(folders[0], name))
				if string(data) != want || (want == "") != errors.Is(err, fs.ErrNotExist) {
					t.Errorf("the old %s = %q, %v", name, data, err)
				}
				if name == LegacyName {
					continue
				}
				if data, err := st.Records().Read(filepath.Join(dir, name)); string(data) != want {
					t.Errorf("%s = %q, %v", name, data, err)
				}
			}
			// The first import stays whole beside the new one.
			aside := setAside(t, dir)
			if len(aside) != 1 {
				t.Fatalf("databases set aside: %v", aside)
			}
			unused, err := connect(aside[0], true)
			ok(t, err)
			data, err := readMaps(unused, "config", nil)
			ok(t, errors.Join(err, unused.Close()))
			if !strings.Contains(string(data), "before") {
				t.Errorf("the unused import has %s", data)
			}
		})
	}
}

// Without the state file, a new import would have no Threads.
func TestSQLiteDoesNotImportAgainWithoutTheStateFile(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{LegacyName: emptyState})
	importOnly(t, dir)
	ok(t, os.Remove(filepath.Join(dir, LegacyName)))
	for range 2 {
		if _, err := Open(filepath.Join(dir, DatabaseName)); err == nil || !strings.Contains(err.Error(), "Put it back") {
			t.Fatal("start without the state file:", err)
		}
	}
	writeFiles(t, dir, map[string]string{LegacyName: emptyState})
	newDatabase(t, dir)
	if aside := setAside(t, dir); len(aside) != 0 {
		t.Fatal("set aside", aside)
	}
}

// A database that a version worked with is the state, whatever is beside it.
func TestSQLiteKeepsADatabaseInUse(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{LegacyName: emptyState, "charts/x.json": "{}"})
	st := newDatabase(t, dir)
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "mine"; return nil }))
	ok(t, st.Close())
	ok(t, os.RemoveAll(filepath.Join(dir, LegacyName)))
	writeFiles(t, dir, map[string]string{LegacyName: `{"schema_version":4,"default_agent":"put back"}`, "charts/x.json": "put back"})
	cfg, err := newDatabase(t, dir).Load()
	ok(t, err)
	if aside := setAside(t, dir); cfg.DefaultAgent != "mine" || len(aside) != 0 {
		t.Fatalf("has the state of %q, set aside %v", cfg.DefaultAgent, aside)
	}
}

// A file system without an exchange of two names, such as NFS, takes two steps.
func TestSQLiteMovesWithoutAnExchange(t *testing.T) {
	exchange = func(string, string) error { return syscall.EINVAL }
	t.Cleanup(func() { exchange = atomicfile.Exchange })
	dir := t.TempDir()
	files := map[string]string{LegacyName: emptyState, "charts/x.json": "{}"}
	writeFiles(t, dir, files)
	folder := importOnly(t, dir)
	end := atomicfile.FailWrites(filepath.Join(dir, LegacyName), syscall.ENOSPC)
	if _, err := Open(filepath.Join(dir, DatabaseName)); !errors.Is(err, syscall.ENOSPC) {
		t.Fatal("a full disk gives", err)
	}
	olderVersionsAreSafe(t, dir, emptyState)
	end()
	newDatabase(t, dir)
	olderVersionsAreSafe(t, dir, "")
	for name, want := range files {
		if data, err := os.ReadFile(filepath.Join(dir, folder, name)); err != nil || string(data) != want {
			t.Errorf("the old %s = %q, %v", name, data, err)
		}
	}
}

// The upload folder can be a link in a version from before uam.db. The start says
// what to do, and that is enough.
func TestSQLiteSaysHowToReplaceALinkedFolder(t *testing.T) {
	for tree, relative := range map[string]bool{"web-attachments": false, "charts": true} {
		t.Run(tree, func(t *testing.T) {
			parent := t.TempDir()
			dir, other := filepath.Join(parent, "config"), filepath.Join(parent, "the other's disk")
			writeFiles(t, dir, map[string]string{LegacyName: emptyState})
			record := map[string]string{"web-attachments": "one/todos.json", "charts": "x.json"}[tree]
			writeFiles(t, other, map[string]string{record: "{}"})
			to := other
			if relative {
				to = "../" + filepath.Base(other)
			}
			ok(t, os.Symlink(to, filepath.Join(dir, tree)))
			st, err := Open(filepath.Join(dir, DatabaseName))
			if err == nil {
				_ = st.Close()
				t.Fatal("started")
			}
			_, command, _ := strings.Cut(err.Error(), "run this command: ")
			if out, err := exec.Command("sh", "-c", command).CombinedOutput(); err != nil {
				t.Fatalf("%q: %v %s", command, err, out)
			}
			data, err := newDatabase(t, dir).Records().Read(filepath.Join(dir, tree, record))
			if err != nil || string(data) != "{}" {
				t.Fatalf("%s = %q, %v", record, data, err)
			}
		})
	}
}

// A link to a folder that is gone has no command that corrects it.
func TestSQLiteSaysThatALinkedFolderIsGone(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{LegacyName: emptyState})
	ok(t, os.Symlink(filepath.Join(dir, "gone"), filepath.Join(dir, "charts")))
	if st, err := Open(filepath.Join(dir, DatabaseName)); err == nil || !strings.Contains(err.Error(), "its folder is not there") {
		if err == nil {
			_ = st.Close()
		}
		t.Fatal("start =", err)
	}
	ok(t, os.Remove(filepath.Join(dir, "charts")))
	newDatabase(t, dir)
}

// The folder of an unused import goes, but not with a file of the owner in it.
func TestSQLiteKeepsAFileBesideTheOldOnes(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{LegacyName: emptyState})
	note := filepath.Join(importOnly(t, dir), "note.txt")
	writeFiles(t, dir, map[string]string{note: "mine", LegacyName: strings.Replace(emptyState, "{", "{ ", 1)})
	newDatabase(t, dir)
	if data, err := os.ReadFile(filepath.Join(dir, note)); err != nil || string(data) != "mine" {
		t.Errorf("the owner's file = %q, %v", data, err)
	}
	if aside := setAside(t, dir); len(aside) != 1 {
		t.Errorf("databases set aside: %v", aside)
	}
}

// A start can tell a long import from one that hangs: each file and each folder is a step.
func TestSQLiteReportsTheStepsOfAnImport(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{LegacyName: emptyState}
	for _, id := range strings.Split("abcdefghij", "") {
		files["web-attachments/"+id+"/todos.json"] = "{}"
	}
	writeFiles(t, dir, files)
	steps := 0
	open := func() int {
		steps = 0
		st, err := OpenReporting(filepath.Join(dir, DatabaseName), func() { steps++ })
		ok(t, err)
		ok(t, st.Close())
		return steps
	}
	// Read, checked and moved, and its new and its old folder synced.
	if n := open(); n < 5*len(files) {
		t.Errorf("%d steps for %d files", n, len(files))
	}
	if n := open(); n != 0 {
		t.Errorf("%d steps with nothing to import", n)
	}
}
