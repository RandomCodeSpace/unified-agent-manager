package backup

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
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
			markSwapped(t, staging)
			noErr(t, os.MkdirAll(filepath.Join(staging, asideDir), 0o700))
		}},
		{name: "ready", setup: func(*testing.T, string, string) {}},
		{name: "ready, aside", setup: func(t *testing.T, config, staging string) {
			move(t, filepath.Join(config, "sessions.json"), filepath.Join(staging, asideDir, "sessions.json"))
			move(t, filepath.Join(config, "web-token-usage.db"), filepath.Join(staging, asideDir, "web-token-usage.db"))
		}},
		{name: "ready, swapped, aside", setup: func(t *testing.T, config, staging string) {
			allAside(t, config, staging)
			markSwapped(t, staging)
			move(t, filepath.Join(staging, "uam", "sessions.json"), filepath.Join(config, "sessions.json"))
		}},
		{name: "ready, swapped", noOld: true, setup: func(t *testing.T, config, staging string) {
			for _, f := range []string{"sessions.json", "scratch", "charts", "web-token-usage.db", "web-token-usage.db-wal"} {
				noErr(t, os.RemoveAll(filepath.Join(config, f)))
			}
			markSwapped(t, staging)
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
	markSwapped(t, staging)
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

// markSwapped writes the swapped mark as swapIn does, listing the staged
// copies stagedRestore moves in.
func markSwapped(t *testing.T, staging string) {
	t.Helper()
	noErr(t, os.WriteFile(filepath.Join(staging, swappedName), []byte(`["sessions.json","scratch","web-token-usage.db"]`), 0o600))
}

// A start cut short during the swap, followed by a start that cannot read
// the plan, still puts the earlier data back: the swap records what it
// moved, so the rollback never needs the plan.
func TestUnreadablePlanAfterACrashedSwapPutsTheEarlierDataBack(t *testing.T) {
	t.Parallel()
	for _, step := range []string{"aside:scratch", "swapped", "in:scratch", "disarm"} {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			config, copilotHome, staging := stagedRestore(t)
			runCrashing(func() { _, _ = applyStaged(config, copilotHome, crashAt(step)) })
			noErr(t, os.WriteFile(filepath.Join(staging, planName), []byte("{"), 0o600))
			if _, err := ApplyStaged(config, copilotHome); err == nil {
				t.Fatal("a start with a truncated plan succeeded")
			}
			checkOld(t, config)
			if _, held, swapped := Held(config); held || swapped {
				t.Fatalf("after the rollback: held %v, swapped %v", held, swapped)
			}
		})
	}
}

// The record of the import lands before the ready mark goes, so a start
// killed right after the restore is applied still shows it; a failure
// removing the ready mark keeps the earlier record.
func TestImportRecordLandsBeforeTheReadyMarkGoes(t *testing.T) {
	t.Parallel()
	config, copilotHome, _ := stagedRestore(t)
	runCrashing(func() { _, _ = applyStaged(config, copilotHome, crashAt("tidy")) })
	if rec, err := LastImport(config); err != nil || rec == nil {
		t.Fatalf("import record after a kill past the ready mark = %v %v", rec, err)
	}
	if applied, err := ApplyStaged(config, copilotHome); applied || err != nil {
		t.Fatalf("next start = %v %v", applied, err)
	}

	config, copilotHome, _ = stagedRestore(t)
	if _, err := applyStaged(config, copilotHome, failAt("ready")); err == nil {
		t.Fatal("the failed apply reported no error")
	}
	if rec, err := LastImport(config); err != nil || rec != nil {
		t.Fatalf("import record after a failed apply = %v %v", rec, err)
	}
	checkOld(t, config)
}

// The rollback's own refusals: a swapped mark naming data a restore never
// replaces, a failed move back, and a failed apply that keeps the earlier
// import record. WritePlan needs its staging folder.
func TestRollbackRefusals(t *testing.T) {
	t.Parallel()
	if err := WritePlan(filepath.Join(t.TempDir(), "missing"), Plan{}); err == nil {
		t.Error("WritePlan wrote into a missing folder")
	}

	config, copilotHome, staging := stagedRestore(t)
	noErr(t, os.WriteFile(filepath.Join(staging, swappedName), []byte(`["../web-token"]`), 0o600))
	if _, err := ApplyStaged(config, copilotHome); err == nil || !strings.Contains(err.Error(), "never replaces") {
		t.Errorf("a swapped mark naming ../web-token = %v", err)
	}

	config, copilotHome, staging = stagedRestore(t)
	runCrashing(func() { _, _ = applyStaged(config, copilotHome, crashAt("swapped")) })
	if _, err := applyStaged(config, copilotHome, failAt("resume:back:charts")); err == nil {
		t.Error("a failed move back reported no error")
	}
	if got := readOr(filepath.Join(staging, asideDir, "charts", "old.json")); got != "old" {
		t.Errorf("aside charts after a failed move back = %q", got)
	}

	config, copilotHome, _ = stagedRestore(t)
	prev := []byte(`{"counts":{"projects":1,"threads":2,"routines":3},"at":"2026-12-01T00:00:00Z"}`)
	noErr(t, os.WriteFile(filepath.Join(config, DirName, importedName), prev, 0o600))
	if _, err := applyStaged(config, copilotHome, failAt("ready")); err == nil {
		t.Fatal("the failed apply reported no error")
	}
	if rec, err := LastImport(config); err != nil || rec == nil || rec.Counts.Threads != 2 {
		t.Errorf("import record after a failed apply = %+v %v", rec, err)
	}
}

// A protected backup counts toward those kept, so pruning never leaves
// more than keep unless more than keep are protected.
func TestPruneCountsProtectedBackups(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var ids []string
	for i := range 6 {
		id := NewID(KindExport, at.Add(time.Duration(i)*time.Hour))
		ids = append(ids, id)
		noErr(t, os.WriteFile(filepath.Join(dir, id+Ext), nil, 0o600))
	}
	noErr(t, Prune(dir, KindExport, 5, ids[0]))
	entries, err := os.ReadDir(dir)
	noErr(t, err)
	if len(entries) != 5 || !exists(filepath.Join(dir, ids[0]+Ext)) || exists(filepath.Join(dir, ids[1]+Ext)) {
		t.Fatalf("after pruning with the oldest protected: %d left", len(entries))
	}
}

// A failed tidy-up after the restore is applied leaves the staging for the
// next start to remove, never removing it unsynced.
func TestTidyFailureLeavesTheStagingToTheNextStart(t *testing.T) {
	t.Parallel()
	config, copilotHome, staging := stagedRestore(t)
	if applied, err := applyStaged(config, copilotHome, failAt("tidy")); !applied || err != nil {
		t.Fatalf("apply with a failing tidy = %v %v", applied, err)
	}
	if !exists(staging) {
		t.Fatal("the staging was removed after a failed tidy")
	}
	if applied, err := ApplyStaged(config, copilotHome); applied || err != nil || exists(staging) {
		t.Fatalf("next start = %v %v, staging kept %v", applied, err, exists(staging))
	}
	checkNew(t, config)
}

// A start killed after the import record is written, but before the ready
// mark goes, and a next start that fails, leave the earlier record: the
// rollback puts it back with the data.
func TestRollbackRestoresTheEarlierImportRecord(t *testing.T) {
	t.Parallel()
	prev := `{"counts":{"projects":1,"threads":2,"routines":3},"at":"2026-12-01T00:00:00Z"}`
	for _, had := range []bool{true, false} {
		config, copilotHome, _ := stagedRestore(t)
		path := filepath.Join(config, DirName, importedName)
		if had {
			noErr(t, os.WriteFile(path, []byte(prev), 0o600))
		}
		runCrashing(func() { _, _ = applyStaged(config, copilotHome, crashAt("ready")) })
		if _, err := applyStaged(config, copilotHome, failAt("disarm")); err == nil {
			t.Fatal("the failing start reported no error")
		}
		checkOld(t, config)
		if got, want := readOr(path), map[bool]string{true: prev, false: "<missing>"}[had]; got != want {
			t.Errorf("had %v: import record after the rollback = %s", had, got)
		}
	}
}

// An import record that cannot be read is never replaced by an empty one
// when the apply rolls back.
func TestUnreadableImportRecordIsNeverEmptied(t *testing.T) {
	t.Parallel()
	config, copilotHome, _ := stagedRestore(t)
	path := filepath.Join(config, DirName, importedName)
	noErr(t, os.WriteFile(path, []byte(`{"counts":{},"at":"2026-12-01T00:00:00Z"}`), 0o000))
	if _, err := applyStaged(config, copilotHome, failAt("ready")); err == nil {
		t.Fatal("the failed apply reported no error")
	}
	noErr(t, os.Chmod(path, 0o600))
	if got := readOr(path); got == "" || got == "<missing>" {
		t.Fatalf("import record after the rollback = %q", got)
	}
}

// Import records that cannot be kept or put back fail the start with the
// earlier data in place.
func TestImportRecordFailures(t *testing.T) {
	t.Parallel()
	// A folder in the record's place: the new record cannot be written.
	config, copilotHome, _ := stagedRestore(t)
	noErr(t, os.MkdirAll(filepath.Join(config, DirName, importedName, "x"), 0o700))
	if applied, err := ApplyStaged(config, copilotHome); applied || err == nil {
		t.Fatalf("apply with no room for the record = %v %v", applied, err)
	}
	checkOld(t, config)

	// A kept record that cannot be read stops the rollback.
	config, copilotHome, staging := stagedRestore(t)
	noErr(t, os.WriteFile(filepath.Join(staging, prevImportName), []byte("{"), 0o600))
	if _, err := ApplyStaged(config, copilotHome); err == nil || !strings.Contains(err.Error(), "earlier import record") {
		t.Fatalf("start with a broken kept record = %v", err)
	}
}
