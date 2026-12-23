package agentapi

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// Only a regular file of the provider's name, in the temp folder or in the
// provider's own folder in it, is read; links count as what they name for the
// folders and are refused for the file.
func TestReadSavedOutput(t *testing.T) {
	base := t.TempDir()
	tmp, elsewhere := filepath.Join(base, "tmp"), filepath.Join(base, "elsewhere")
	const (
		name   = "1796930285587-copilot-tool-output-924560-63e59bb9.txt"
		folder = "copilot-4df5fb9c-d484-4564-950a-bf5b064b08c0"
	)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	write := func(path string) string {
		t.Helper()
		must(os.MkdirAll(filepath.Dir(path), 0o700))
		must(os.WriteFile(path, []byte("whole output"), 0o600))
		return path
	}
	link := func(target, path string) string {
		t.Helper()
		must(os.MkdirAll(filepath.Dir(path), 0o700))
		must(os.Symlink(target, path))
		return path
	}
	direct, own := write(filepath.Join(tmp, name)), write(filepath.Join(tmp, folder, name))
	outside := write(filepath.Join(elsewhere, name))
	// The temp folder's name can be a link, and the provider can report either.
	linked := link(tmp, filepath.Join(base, "linked"))
	pipe := filepath.Join(tmp, "1-copilot-tool-output-pipe.txt")
	must(syscall.Mkfifo(pipe, 0o600))
	must(os.Mkdir(filepath.Join(tmp, "2-copilot-tool-output-dir.txt"), 0o700))
	for path, ok := range map[string]bool{
		direct: true, own: true, filepath.Join(linked, name): true, filepath.Join(linked, folder, name): true,
		"":                                       false,
		outside:                                  false,
		write(filepath.Join(tmp, "notes.txt")):   false,
		write(filepath.Join(tmp, "other", name)): false,
		write(filepath.Join(tmp, folder, "deeper", name)):                                    false,
		filepath.Join(tmp, "3-copilot-tool-output-gone.txt"):                                 false,
		link(direct, filepath.Join(tmp, "4-copilot-tool-output-link.txt")):                   false,
		filepath.Join(link(elsewhere, filepath.Join(tmp, folder[:len(folder)-1]+"1")), name): false,
		pipe: false,
		filepath.Join(tmp, "2-copilot-tool-output-dir.txt"): false,
	} {
		for _, dir := range []string{tmp, linked} {
			t.Setenv("TMPDIR", dir)
			text, whole, err := ReadSavedOutput(path, 64)
			if ok != (err == nil) || ok && (text != "whole output" || !whole) {
				t.Errorf("TMPDIR %s: %s = %q, whole %v, %v; want readable %v", filepath.Base(dir), strings.TrimPrefix(path, base), text, whole, err, ok)
			}
		}
	}
	if text, whole, err := ReadSavedOutput(own, 5); err != nil || whole || text != "whole" {
		t.Errorf("cut read = %q, whole %v, %v", text, whole, err)
	}
}
