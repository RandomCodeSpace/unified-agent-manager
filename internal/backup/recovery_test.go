package backup

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func failAt(step string) func(string) error {
	return func(s string) error {
		if s == step {
			return errors.New("injected")
		}
		return nil
	}
}

func crashAt(steps ...string) func(string) error {
	return func(s string) error {
		for _, step := range steps {
			if s == step {
				panic(crash{})
			}
		}
		return nil
	}
}

// runCrashing runs apply, which may crash with crash{}.
func runCrashing(apply func()) {
	defer func() {
		if r := recover(); r != nil && r != (crash{}) {
			panic(r)
		}
	}()
	apply()
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// A staged copy that cannot go back to the staging stops the rollback with
// every original still aside and the swapped mark kept, so no start can
// move a staged copy over an original.
func TestRollbackStopsWhenAStagedCopyCannotGoBack(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	uam := filepath.Join(staging, "uam")
	t.Cleanup(func() { _ = os.Chmod(uam, 0o700) })
	_, err := applyStaged(config, copilotHome, func(s string) error {
		if s == "in:scratch" {
			noErr(t, os.Chmod(uam, 0o500))
			return errors.New("injected")
		}
		return nil
	})
	if err == nil {
		t.Fatal("the failed apply reported no error")
	}
	if !exists(filepath.Join(staging, swappedName)) {
		t.Fatal("the swapped mark went while a staged copy stayed in")
	}
	for _, f := range []string{"sessions.json", "charts/old.json", "web-token-usage.db", "web-token-usage.db-wal", "scratch/old"} {
		if got := readOr(filepath.Join(staging, asideDir, f)); got != "old" {
			t.Errorf("aside %s = %q", f, got)
		}
	}
	// The next start rolls back again first; while the copy still cannot
	// go back it fails the same way, keeping every original aside.
	if _, err := ApplyStaged(config, copilotHome); err == nil {
		t.Fatal("a start with the staging still locked succeeded")
	}
	if got := readOr(filepath.Join(staging, asideDir, "sessions.json")); got != "old" || !exists(filepath.Join(staging, swappedName)) {
		t.Fatalf("after the retried rollback: aside sessions.json %q", got)
	}
	noErr(t, os.Chmod(uam, 0o700))
	applied, err := ApplyStaged(config, copilotHome)
	if err != nil || !applied {
		t.Fatalf("next start = %v %v", applied, err)
	}
	checkNew(t, config)
}

var rollbackSteps = []string{"unswap", "back:sessions.json", "back:scratch", "back:charts", "back:web-token-usage.db"}

// A start killed while it rolls back leaves a state the next start either
// finishes or rolls back whole.
func TestRollbackSurvivesACrashAtEachStep(t *testing.T) {
	t.Parallel()
	for _, step := range rollbackSteps {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			config, copilotHome, _ := stagedRestore(t)
			fail := failAt("in:scratch")
			runCrashing(func() {
				_, _ = applyStaged(config, copilotHome, func(s string) error {
					if err := fail(s); err != nil {
						return err
					}
					return crashAt(step)(s)
				})
			})
			applied, err := ApplyStaged(config, copilotHome)
			if err != nil || !applied {
				t.Fatalf("next start = %v %v", applied, err)
			}
			checkNew(t, config)
		})
		t.Run(step+"/failing again", func(t *testing.T) {
			t.Parallel()
			config, copilotHome, _ := stagedRestore(t)
			fail := failAt("in:scratch")
			runCrashing(func() {
				_, _ = applyStaged(config, copilotHome, func(s string) error {
					if err := fail(s); err != nil {
						return err
					}
					return crashAt(step)(s)
				})
			})
			if _, err := applyStaged(config, copilotHome, failAt("disarm")); err == nil {
				t.Fatal("the failing start reported no error")
			}
			checkOld(t, config)
		})
	}
}

// Once the ready mark is gone the restore is applied: a failure tidying up
// after it is logged and never puts the earlier data back.
func TestApplyStagedKeepsTheRestoreWhenTidyingFails(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	applied, err := applyStaged(config, copilotHome, failAt("tidy"))
	if err != nil || !applied {
		t.Fatalf("apply with a failing tidy = %v %v", applied, err)
	}
	checkNew(t, config)
	if exists(filepath.Join(staging, readyName)) {
		t.Fatal("the applied restore stayed ready")
	}
}

// Every marker state a start can find, as the table in folder.go lists
// it, gets its start-up action: finished when the start succeeds, the
// earlier data back when it fails.
func TestStartUpActionForEachMarkerState(t *testing.T) {
	t.Parallel()
	move := func(t *testing.T, from, to string) {
		t.Helper()
		noErr(t, os.MkdirAll(filepath.Dir(to), 0o700))
		noErr(t, os.Rename(from, to))
	}
	allAside := func(t *testing.T, config, staging string) {
		for _, f := range []string{"sessions.json", "scratch", "charts", "web-token-usage.db", "web-token-usage.db-wal"} {
			move(t, filepath.Join(config, f), filepath.Join(staging, asideDir, f))
		}
	}
	rows := []struct {
		name   string
		setup  func(t *testing.T, config, staging string)
		noOld  bool // the state holds no earlier data to put back
		notRdy bool
	}{
		{name: "not ready, swapped, aside", notRdy: true, setup: func(t *testing.T, config, staging string) {
			noErr(t, os.Remove(filepath.Join(staging, readyName)))
			noErr(t, os.WriteFile(filepath.Join(staging, swappedName), nil, 0o600))
			noErr(t, os.MkdirAll(filepath.Join(staging, asideDir), 0o700))
		}},
		{name: "ready", setup: func(*testing.T, string, string) {}},
		{name: "ready, aside", setup: func(t *testing.T, config, staging string) {
			move(t, filepath.Join(config, "sessions.json"), filepath.Join(staging, asideDir, "sessions.json"))
			move(t, filepath.Join(config, "web-token-usage.db"), filepath.Join(staging, asideDir, "web-token-usage.db"))
		}},
		{name: "ready, swapped, aside", setup: func(t *testing.T, config, staging string) {
			allAside(t, config, staging)
			noErr(t, os.WriteFile(filepath.Join(staging, swappedName), nil, 0o600))
			move(t, filepath.Join(staging, "uam", "sessions.json"), filepath.Join(config, "sessions.json"))
		}},
		{name: "ready, swapped", noOld: true, setup: func(t *testing.T, config, staging string) {
			for _, f := range []string{"sessions.json", "scratch", "charts", "web-token-usage.db", "web-token-usage.db-wal"} {
				noErr(t, os.RemoveAll(filepath.Join(config, f)))
			}
			noErr(t, os.WriteFile(filepath.Join(staging, swappedName), nil, 0o600))
			move(t, filepath.Join(staging, "uam", "sessions.json"), filepath.Join(config, "sessions.json"))
		}},
	}
	for _, row := range rows {
		t.Run(row.name, func(t *testing.T) {
			t.Parallel()
			config, copilotHome, staging := stagedRestore(t)
			row.setup(t, config, staging)
			applied, err := ApplyStaged(config, copilotHome)
			noErr(t, err)
			switch {
			case row.notRdy:
				if applied || exists(staging) {
					t.Fatalf("a staging never marked ready: applied %v, kept %v", applied, exists(staging))
				}
				checkOld(t, config)
			case !applied:
				t.Fatal("the restore was not applied")
			default:
				checkNew(t, config)
			}
		})
		if row.notRdy {
			continue
		}
		t.Run(row.name+"/failing", func(t *testing.T) {
			t.Parallel()
			config, copilotHome, staging := stagedRestore(t)
			row.setup(t, config, staging)
			if _, err := applyStaged(config, copilotHome, failAt("disarm")); err == nil {
				t.Fatal("the failing start reported no error")
			}
			if exists(filepath.Join(staging, swappedName)) || !exists(filepath.Join(staging, readyName)) {
				t.Fatal("the rollback left the swapped mark or dropped the ready mark")
			}
			if row.noOld {
				if exists(filepath.Join(config, "sessions.json")) || readOr(filepath.Join(staging, "uam", "sessions.json")) != "new" {
					t.Fatal("the staged copy did not go back to the staging")
				}
				return
			}
			checkOld(t, config)
		})
	}
}

// An aside folder the rollback cannot read fails the rollback instead of
// counting its originals as absent; every later start fails the same way
// until it can be read, then applies the restore.
func TestRollbackReportsAnUnreadableAsideFolder(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	aside := filepath.Join(staging, asideDir)
	t.Cleanup(func() { _ = os.Chmod(aside, 0o700) })
	_, err := applyStaged(config, copilotHome, func(s string) error {
		if s == "in:scratch" {
			noErr(t, os.Chmod(aside, 0o600))
			return errors.New("injected")
		}
		return nil
	})
	if err == nil || !strings.Contains(err.Error(), "putting the earlier data back also failed") {
		t.Fatalf("rollback with an unreadable aside folder = %v", err)
	}
	if _, err := ApplyStaged(config, copilotHome); err == nil {
		t.Fatal("a start with an unreadable aside folder succeeded")
	}
	if _, held, swapped := Held(config); !held || swapped {
		t.Fatalf("held %v, swapped %v", held, swapped)
	}
	noErr(t, os.Chmod(aside, 0o700))
	applied, err := ApplyStaged(config, copilotHome)
	if err != nil || !applied {
		t.Fatalf("start after the folder is readable = %v %v", applied, err)
	}
	checkNew(t, config)
}

// Held reports earlier data only for a restore still ready to apply: a
// stale aside folder left by an applied restore holds nothing.
func TestHeldIgnoresAnAppliedRestore(t *testing.T) {
	t.Parallel()
	config, _, staging := stagedRestore(t)
	if _, held, swapped := Held(config); held || swapped {
		t.Fatalf("a fresh staging: held %v, swapped %v", held, swapped)
	}
	noErr(t, os.MkdirAll(filepath.Join(staging, asideDir), 0o700))
	noErr(t, os.WriteFile(filepath.Join(staging, asideDir, "sessions.json"), []byte("old"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(staging, swappedName), nil, 0o600))
	if _, held, swapped := Held(config); !held || !swapped {
		t.Fatalf("a half-applied staging: held %v, swapped %v", held, swapped)
	}
	noErr(t, os.Remove(filepath.Join(staging, readyName)))
	if _, held, swapped := Held(config); held || swapped {
		t.Fatalf("an applied staging: held %v, swapped %v", held, swapped)
	}
}

// A start that finds swapped rolls the earlier start back before it moves
// anything aside again.
func TestStartRollsBackASwappedStagingFirst(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	runCrashing(func() { _, _ = applyStaged(config, copilotHome, crashAt("in:scratch")) })
	if !exists(filepath.Join(staging, swappedName)) {
		t.Fatal("the crashed start left no swapped mark")
	}
	var steps []string
	applied, err := applyStaged(config, copilotHome, func(s string) error {
		steps = append(steps, s)
		return nil
	})
	if err != nil || !applied {
		t.Fatalf("next start = %v %v", applied, err)
	}
	if i, j := slices.Index(steps, "resume:unswap"), slices.Index(steps, "aside:sessions.json"); i < 0 || j < i {
		t.Fatalf("steps = %v", steps)
	}
	checkNew(t, config)
}
