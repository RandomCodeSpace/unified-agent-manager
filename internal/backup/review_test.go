package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Only UAM's data and the Copilot session folders of valid conversation IDs
// come out of an archive: never a key file, an MCP configuration, a lock
// file or another config file.
func TestReadAllowsOnlyUAMDataAndSessionFolders(t *testing.T) {
	t.Parallel()
	for _, name := range []string{
		"uam/sessions.json", "uam/web-token-usage.json", "uam/web-token-usage.db",
		"uam/web-attachments/t/f", "uam/scratch/thread-1/f", "uam/charts/c.json", "uam/sdd-org/constitution/c.md",
		"copilot/session-state/c1/events.jsonl", "copilot/session-state/c1/files/a.txt",
	} {
		data := rawArchive(t, manifestEntry(t, Entry{Path: name, Size: 1, SHA256: sum("x")}), rawEntry{h: tar.Header{Name: name}, body: "x"})
		if _, err := Read(context.Background(), bytes.NewReader(data), nil, nil); err != nil {
			t.Errorf("%s refused: %v", name, err)
		}
	}
	for _, name := range []string{
		"uam/byom.key", "uam/web-token", "uam/web-signing-key", "uam/web-push.json", "uam/boot-service.env", "uam/other.json",
		"uam/scratch", "uam/charts", "copilot/mcp-config.json", "copilot/config.json", "copilot/session-store.db",
		"copilot/session-state/c1", "copilot/session-state/bad id/f", "copilot/session-state/-lead/f",
		"copilot/session-state/c1/inuse.42.lock", "copilot/session-state/c1/.workspace-fork.lock",
		"copilot/session-state/c1/.session-operation-locks/x", "copilot/session-state/c1/session-store.db",
		"copilot/mcp-oauth-config/x",
	} {
		data := rawArchive(t, manifestEntry(t, Entry{Path: name, Size: 1, SHA256: sum("x")}), rawEntry{h: tar.Header{Name: name}, body: "x"})
		if _, err := Read(context.Background(), bytes.NewReader(data), nil, nil); err == nil {
			t.Errorf("%s was read", name)
		}
		b, err := NewBuilder(t.TempDir())
		noErr(t, err)
		if err := b.Add(context.Background(), name, 1, strings.NewReader("x")); err == nil {
			t.Errorf("%s was added", name)
		}
		b.Close()
	}
}

// paxBomb is an archive whose manifest follows a long run of local PAX
// headers, which tar.Reader.Next reads in one call: about 100 MiB once
// decompressed, a few hundred KiB compressed.
func paxBomb(t *testing.T) []byte {
	t.Helper()
	var one bytes.Buffer
	tw := tar.NewWriter(&one)
	noErr(t, tw.WriteHeader(&tar.Header{Name: "x", Typeflag: tar.TypeReg, Mode: 0o600, PAXRecords: map[string]string{"comment": strings.Repeat("a", 1000_000)}, Format: tar.FormatPAX}))
	noErr(t, tw.Flush())
	// The PAX header and its records, without the entry it describes.
	paxBlock := one.Bytes()[:len(one.Bytes())-512]
	var out bytes.Buffer
	zw, err := gzip.NewWriterLevel(&out, gzip.BestSpeed)
	noErr(t, err)
	for range 100 {
		_, err := zw.Write(paxBlock)
		noErr(t, err)
	}
	rest := rawArchive(t, manifestEntry(t))
	zr, err := gzip.NewReader(bytes.NewReader(rest))
	noErr(t, err)
	_, err = io.Copy(zw, zr)
	noErr(t, err)
	noErr(t, zw.Close())
	return out.Bytes()
}

func TestReadCapsTheDecompressedBytes(t *testing.T) {
	t.Parallel()
	bomb := paxBomb(t)
	if _, err := read(context.Background(), bytes.NewReader(bomb), nil, nil, limits{total: 100, entries: 10}); err == nil {
		t.Error("read decompressed past its cap")
	}
	if _, err := ReadManifest(context.Background(), bytes.NewReader(bomb)); err == nil {
		t.Error("ReadManifest decompressed past its cap")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ReadManifest(ctx, bytes.NewReader(bomb)); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled ReadManifest: %v", err)
	}
}

// stagedRestore lays out old data in config and a staged restore of new
// data, with a Copilot session folder.
func stagedRestore(t *testing.T) (config, copilotHome, staging string) {
	t.Helper()
	config, copilotHome = t.TempDir(), t.TempDir()
	write := func(path, body string) {
		t.Helper()
		noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
		noErr(t, os.WriteFile(path, []byte(body), 0o600))
	}
	write(filepath.Join(config, "sessions.json"), "old")
	write(filepath.Join(config, "scratch", "old"), "old")
	write(filepath.Join(config, "charts", "old.json"), "old")
	write(filepath.Join(config, "web-token-usage.db"), "old")
	write(filepath.Join(config, "web-token-usage.db-wal"), "old")
	staging = filepath.Join(config, DirName, StagingName)
	write(filepath.Join(staging, "uam", "sessions.json"), "new")
	write(filepath.Join(staging, "uam", "scratch", "new"), "new")
	write(filepath.Join(staging, "uam", "web-token-usage.db"), "new")
	write(filepath.Join(staging, "copilot", "session-state", "c1", "events.jsonl"), "new")
	write(filepath.Join(staging, "copilot", "mcp-config.json"), "{}")
	write(filepath.Join(staging, "copilot", "session-state", "notes.txt"), "not a session folder")
	noErr(t, WritePlan(staging, Plan{
		Replace:  []string{"sessions.json", "scratch", "charts", "web-token-usage.db"},
		Included: []string{"sessions.json", "scratch", "web-token-usage.db"},
	}))
	return config, copilotHome, staging
}

func readOr(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return "<missing>"
	}
	return string(data)
}

func checkOld(t *testing.T, config string) {
	t.Helper()
	for path, want := range map[string]string{
		"sessions.json": "old", "scratch/old": "old", "charts/old.json": "old", "web-token-usage.db": "old", "web-token-usage.db-wal": "old", "scratch/new": "<missing>",
	} {
		if got := readOr(filepath.Join(config, path)); got != want {
			t.Errorf("%s = %q, want %q", path, got, want)
		}
	}
}

func checkNew(t *testing.T, config string) {
	t.Helper()
	for path, want := range map[string]string{
		"sessions.json": "new", "scratch/new": "new", "scratch/old": "<missing>", "charts/old.json": "<missing>", "web-token-usage.db": "new", "web-token-usage.db-wal": "<missing>",
	} {
		if got := readOr(filepath.Join(config, path)); got != want {
			t.Errorf("%s = %q, want %q", path, got, want)
		}
	}
}

var applySteps = []string{"copilot", "aside:sessions.json", "aside:scratch", "aside:web-token-usage.db", "swapped", "in:sessions.json", "in:scratch", "in:web-token-usage.db", "disarm"}

// A failure at any step leaves the earlier data and the staged restore in
// place; the next start applies it whole.
func TestApplyStagedRollsBackAFailureAtEachStep(t *testing.T) {
	t.Parallel()
	for _, step := range applySteps {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			config, copilotHome, staging := stagedRestore(t)
			applied, err := applyStaged(config, copilotHome, func(s string) error {
				if s == step {
					return errors.New("injected")
				}
				return nil
			})
			if err == nil || applied {
				t.Fatalf("apply with a failure at %s = %v %v", step, applied, err)
			}
			checkOld(t, config)
			if _, err := os.Stat(filepath.Join(staging, readyName)); err != nil {
				t.Fatal("the failed restore was disarmed")
			}
			applied, err = ApplyStaged(config, copilotHome)
			if err != nil || !applied {
				t.Fatalf("second apply = %v %v", applied, err)
			}
			checkNew(t, config)
		})
	}
}

type crash struct{}

// A start killed at any step leaves a restore the next start finishes, and
// once it is applied a later start never applies it again.
func TestApplyStagedResumesAfterACrashAtEachStep(t *testing.T) {
	t.Parallel()
	for _, step := range applySteps {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			config, copilotHome, _ := stagedRestore(t)
			func() {
				defer func() {
					if r := recover(); r != nil && r != (crash{}) {
						panic(r)
					}
				}()
				_, _ = applyStaged(config, copilotHome, func(s string) error {
					if s == step {
						panic(crash{})
					}
					return nil
				})
			}()
			_, err := ApplyStaged(config, copilotHome)
			noErr(t, err)
			checkNew(t, config)
			if got := readOr(filepath.Join(copilotHome, "session-state", "c1", "events.jsonl")); got != "new" {
				t.Errorf("session = %q", got)
			}
			// Data written after the restore survives every later start.
			noErr(t, os.WriteFile(filepath.Join(config, "sessions.json"), []byte("after"), 0o600))
			for range 2 {
				if applied, err := ApplyStaged(config, copilotHome); applied || err != nil {
					t.Fatalf("later start = %v %v", applied, err)
				}
			}
			if got := readOr(filepath.Join(config, "sessions.json")); got != "after" {
				t.Fatalf("sessions.json after a later start = %q", got)
			}
		})
	}
}

// A replace that cannot move the staged data in puts the earlier data back
// instead of losing it.
func TestApplyStagedKeepsTheOldDataWhenAMoveFails(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	uam := filepath.Join(staging, "uam")
	noErr(t, os.Chmod(uam, 0o500))
	t.Cleanup(func() { _ = os.Chmod(uam, 0o700) })
	if applied, err := ApplyStaged(config, copilotHome); err == nil || applied {
		t.Fatalf("apply from a locked staging = %v %v", applied, err)
	}
	checkOld(t, config)
}

// WritePlan leaves no temporary file, and ApplyStaged refuses a plan that
// names data outside the restored set.
func TestWritePlanAndPlanNames(t *testing.T) {
	t.Parallel()
	staging := t.TempDir()
	noErr(t, WritePlan(staging, Plan{Replace: []string{"sessions.json"}}))
	entries, err := os.ReadDir(staging)
	noErr(t, err)
	if len(entries) != 2 {
		t.Fatalf("staging holds %d files", len(entries))
	}
	for _, plan := range []Plan{{Replace: []string{"web-token"}}, {Replace: []string{"utility-log.jsonl"}}, {Replace: []string{"../x"}}, {Included: []string{"charts"}}} {
		config := t.TempDir()
		st := filepath.Join(config, DirName, StagingName)
		noErr(t, os.MkdirAll(st, 0o700))
		noErr(t, WritePlan(st, plan))
		name := plan
		if _, err := ApplyStaged(config, ""); err == nil {
			t.Errorf("the plan %+v was applied", name)
		}
	}
}
