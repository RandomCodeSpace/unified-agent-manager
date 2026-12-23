package atomicfile

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestWriteReplacesTheFileOwnerOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state")
	if err := os.WriteFile(path, []byte("a longer old text"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Write(path, "state.tmp.*", []byte("new")); err != nil {
		t.Fatal(err)
	}
	wantFile(t, path, "new", 0o600)
}

func TestWriteFromKeepsTheModeFillSets(t *testing.T) {
	path := filepath.Join(t.TempDir(), "program")
	err := WriteFrom(path, ".program-*", func(f *os.File) error {
		_, err := f.WriteString("run")
		return errors.Join(err, f.Chmod(0o755))
	})
	if err != nil {
		t.Fatal(err)
	}
	wantFile(t, path, "run", 0o755)
}

func TestAFailedWriteKeepsTheOldFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state")
	if err := Write(path, "state.tmp.*", []byte("old")); err != nil {
		t.Fatal(err)
	}
	full := errors.New("no space left")
	err := WriteFrom(path, "state.tmp.*", func(f *os.File) error {
		_, _ = f.WriteString("ne")
		return full
	})
	if !errors.Is(err, full) {
		t.Fatalf("err = %v, want fill's", err)
	}
	wantFile(t, path, "old", 0o600)
}

func TestFailWritesFailsOnlyItsFolder(t *testing.T) {
	path, other := filepath.Join(t.TempDir(), "state"), filepath.Join(t.TempDir(), "state")
	for _, p := range []string{path, other} {
		if err := Write(p, "state.tmp.*", []byte("old")); err != nil {
			t.Fatal(err)
		}
	}
	end := FailWrites(filepath.Dir(path), syscall.ENOSPC)
	defer end()
	if err := Write(path, "state.tmp.*", []byte("new")); !errors.Is(err, syscall.ENOSPC) {
		t.Fatalf("err = %v, want no space", err)
	}
	wantFile(t, path, "old", 0o600)
	if err := Write(other, "state.tmp.*", []byte("new")); err != nil {
		t.Fatal(err)
	}
	end()
	if err := Write(path, "state.tmp.*", []byte("new")); err != nil {
		t.Fatal(err)
	}
	wantFile(t, path, "new", 0o600)
}

func TestCreateKeepsAFileThatExists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	if err := Create(path, "token.tmp.*", []byte("first")); err != nil {
		t.Fatal(err)
	}
	if err := Create(path, "token.tmp.*", []byte("second")); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("err = %v, want fs.ErrExist", err)
	}
	wantFile(t, path, "first", 0o600)
}

func TestAFolderThatCannotBeSyncedIsAnError(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root opens every folder")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o300); err != nil { // files can be made, the folder not opened
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	if err := Write(filepath.Join(dir, "state"), "state.tmp.*", nil); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("err = %v, want the folder's", err)
	}
}

// Some file systems, such as proc, sync no folder.
func TestSyncDirAcceptsAFileSystemWithoutFolderSync(t *testing.T) {
	if _, err := os.Stat("/proc/self"); err != nil {
		t.Skip("no proc file system")
	}
	if err := SyncDir("/proc"); err != nil {
		t.Fatal(err)
	}
}

// wantFile checks path, and that no temporary file is left beside it.
func wantFile(t *testing.T, path, text string, mode fs.FileMode) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != text || info.Mode().Perm() != mode {
		t.Fatalf("file = %q %v, want %q %v", data, info.Mode().Perm(), text, mode)
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil || len(entries) != 1 {
		t.Fatalf("folder = %v, %v; want one file", entries, err)
	}
}
