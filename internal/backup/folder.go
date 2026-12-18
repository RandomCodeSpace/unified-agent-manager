package backup

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Backup kinds: made by the owner (or uploaded), or made by UAM before a
// restore replaced its data.
const (
	KindExport    = "export"
	KindAutomatic = "automatic"
)

// Folder layout: <config>/backups holds the backups, the staged restore
// and the record of the last one applied.
const (
	DirName     = "backups"
	StagingName = "restore"
	Ext         = ".tar.gz"
	// Keep is how many backups of each kind are kept.
	Keep = 5

	planName     = "plan.json"
	readyName    = "ready"
	importedName = "imported.json"
	idTime       = "20060102T150405Z"
)

var idPattern = regexp.MustCompile(`^(export|automatic)-(\d{8}T\d{6}Z)-[0-9a-f]{6}$`)

// NewID names a new backup of kind made at now.
func NewID(kind string, now time.Time) string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return kind + "-" + now.UTC().Format(idTime) + "-" + hex.EncodeToString(b)
}

// KindOf returns id's kind, and whether id is a backup ID at all.
func KindOf(id string) (string, bool) {
	m := idPattern.FindStringSubmatch(id)
	if m == nil {
		return "", false
	}
	return m[1], true
}

// Item is a backup in the folder.
type Item struct {
	ID          string    `json:"id"`
	Kind        string    `json:"kind"`
	Name        string    `json:"name"`
	Size        int64     `json:"size"`
	MadeAt      time.Time `json:"made_at"`
	Secrets     string    `json:"secrets"`
	UsageDetail bool      `json:"usage_detail"`
}

// FileName is the name a download of a backup made at t gets.
func FileName(kind string, t time.Time) string {
	prefix := "uam-backup-"
	if kind == KindAutomatic {
		prefix = "uam-automatic-backup-"
	}
	return prefix + t.UTC().Format("2006-01-02-150405") + Ext
}

// List lists the backups in dir, newest first. A file whose manifest
// cannot be read is left out.
func List(dir string) ([]Item, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []Item{}, nil
	}
	if err != nil {
		return nil, err
	}
	items := []Item{}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), Ext)
		kind, valid := KindOf(id)
		if !ok || !valid || !e.Type().IsRegular() {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		m, err := ReadManifestFile(context.Background(), filepath.Join(dir, e.Name()))
		if err != nil {
			log.Warn("unreadable backup left out of the list", "id", id, "error", err)
			continue
		}
		items = append(items, Item{ID: id, Kind: kind, Name: FileName(kind, m.MadeAt), Size: fi.Size(), MadeAt: m.MadeAt, Secrets: m.Secrets, UsageDetail: m.UsageDetail})
	}
	// IDs start with when the file arrived, so they sort by it.
	slices.SortFunc(items, func(a, b Item) int { return cmp.Compare(idOrder(b.ID), idOrder(a.ID)) })
	return items, nil
}

// idOrder is the part of an ID after its kind: arrival time, then random.
func idOrder(id string) string {
	_, rest, _ := strings.Cut(id, "-")
	return rest
}

// Prune removes the oldest backups of kind in dir past the newest keep,
// never one of the IDs in protect, such as a backup being restored.
func Prune(dir, kind string, keep int, protect ...string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var ids []string
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), Ext)
		if k, valid := KindOf(id); ok && valid && k == kind && e.Type().IsRegular() {
			ids = append(ids, id)
		}
	}
	slices.SortFunc(ids, func(a, b string) int { return cmp.Compare(idOrder(b), idOrder(a)) })
	var errs []error
	for _, id := range ids[min(keep, len(ids)):] {
		if !slices.Contains(protect, id) {
			errs = append(errs, os.Remove(filepath.Join(dir, id+Ext)))
		}
	}
	return errors.Join(errs...)
}

// RewriteCwd sets the value of the top-level cwd: line of a Copilot
// session's workspace.yaml to cwd, keeping every other byte. It reports
// whether the file had such a line.
func RewriteCwd(data []byte, cwd string) ([]byte, bool) {
	lines := bytes.SplitAfter(data, []byte("\n"))
	for i, line := range lines {
		if !bytes.HasPrefix(line, []byte("cwd:")) {
			continue
		}
		end := line[len(bytes.TrimRight(line, "\r\n")):]
		lines[i] = slices.Concat([]byte("cwd: "+yamlScalar(cwd)), end)
		return bytes.Join(lines, nil), true
	}
	return data, false
}

var plainScalar = regexp.MustCompile(`^/[A-Za-z0-9/._+@-]*$`)

// yamlScalar is s as a YAML scalar: plain when it is a simple path,
// double-quoted otherwise.
func yamlScalar(s string) string {
	if plainScalar.MatchString(s) {
		return s
	}
	return strconv.Quote(s)
}

// Plan is what ApplyStaged replaces: every name of Replace under the config
// folder, by the staged copy when Included lists it, or by nothing.
type Plan struct {
	Replace  []string `json:"replace"`
	Included []string `json:"included"`
	Counts   Counts   `json:"counts"`
}

// KeyFileName is the store's key file, which a restore with keys and tokens
// stages beside the store it sealed with it.
const KeyFileName = "byom.key"

// replaceable reports whether a plan may name name: the UAM data an archive
// carries, or the key file a restore staged itself.
func replaceable(name string) bool {
	return slices.Contains(uamFiles, name) || slices.Contains(uamTrees, name) || name == KeyFileName
}

// Imported is the record of the last restore applied.
type Imported struct {
	Counts Counts    `json:"counts"`
	At     time.Time `json:"at"`
}

// Apply bookkeeping in the staging folder: the originals moved aside, and
// the mark that every original is aside.
const (
	asideDir    = "old"
	swappedName = "swapped"
)

// writeSynced writes data to path whole: through a synced temporary file
// in the same folder, renamed into place, and the folder synced.
func writeSynced(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err == nil {
		err = syncDir(dir)
	}
	return err
}

func syncDir(dir string) error {
	d, err := os.Open(dir) // #nosec G304 -- a folder of the service's own config.
	if err != nil {
		return err
	}
	return errors.Join(d.Sync(), d.Close())
}

// WritePlan writes plan in staging, then marks the staging ready to apply;
// each lands whole.
func WritePlan(staging string, plan Plan) error {
	data, err := json.Marshal(plan)
	if err == nil {
		err = writeSynced(filepath.Join(staging, planName), data)
	}
	if err == nil {
		err = writeSynced(filepath.Join(staging, readyName), nil)
	}
	return err
}

// Disarm removes the staged restore under configDir, ready mark first, so
// no start applies it.
func Disarm(configDir string) error {
	staging := filepath.Join(configDir, DirName, StagingName)
	err := os.Remove(filepath.Join(staging, readyName))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return os.RemoveAll(staging)
}

// ApplyStaged applies a restore staged under configDir before anything
// opens UAM's data. It adds the staged Copilot session folders copilotHome
// does not have, and the staged mcp-config.json when it has none; it then
// moves the originals of every name the plan replaces aside and the staged
// copies in. A failure puts the originals back and keeps the restore
// staged, so the next start tries again; a crash leaves a state the next
// start finishes. Once applied, the ready mark goes first, so no later
// start applies it again. Staging never marked ready is removed.
//
// The marks in the staging folder say what a start finds, and so what it
// does:
//
//	ready  swapped  old/   start-up action
//	no     any      any    remove the staging: never armed, or applied
//	                       and only the clean-up was cut short
//	yes    no       no     apply from the start
//	yes    no       yes    move the originals in old/ back, then apply
//	                       from the start; without swapped, old/ holds
//	                       originals only, never a name that is also in
//	                       the config folder
//	yes    yes      any    move the staged copies moved in back to the
//	                       staging, remove swapped, move the originals in
//	                       old/ back, then apply from the start
//
// So a start cut short while applying or rolling back, and a rollback
// that failed, are rolled back again by the next start. A failed rollback
// stops at its first failure: while swapped stays, no original comes back
// over a staged copy, and no staged copy goes in over an original.
func ApplyStaged(configDir, copilotHome string) (bool, error) {
	return applyStaged(configDir, copilotHome, nil)
}

// applyStaged is ApplyStaged with step, when not nil, called before each
// step; tests fail or crash a step with it.
func applyStaged(configDir, copilotHome string, step func(string) error) (bool, error) {
	if step == nil {
		step = func(string) error { return nil }
	}
	staging := filepath.Join(configDir, DirName, StagingName)
	if _, err := os.Stat(filepath.Join(staging, readyName)); err != nil {
		if _, dirErr := os.Stat(staging); dirErr == nil {
			return false, os.RemoveAll(staging)
		}
		return false, nil
	}
	plan, err := readPlan(staging)
	if err != nil {
		return false, err
	}
	// Whatever an earlier start moved goes back first, so every apply
	// starts from the earlier data.
	if err := putBack(staging, configDir, plan, func(s string) error { return step("resume:" + s) }); err != nil {
		return false, fmt.Errorf("put back the data an earlier start moved: %w", err)
	}
	// Copilot first: it only adds folders, so a failure there leaves UAM's
	// data as it was.
	if err := step("copilot"); err != nil {
		return false, err
	}
	if copilotHome != "" {
		if err := addCopilot(staging, copilotHome); err != nil {
			return false, fmt.Errorf("add the restored Copilot sessions: %w", err)
		}
	}
	err = swapIn(staging, configDir, plan, step)
	if err == nil {
		err = step("disarm")
	}
	if err == nil {
		// The ready mark goes first: from here no start applies this again.
		err = os.Remove(filepath.Join(staging, readyName))
	}
	if err != nil {
		if backErr := putBack(staging, configDir, plan, step); backErr != nil {
			return false, fmt.Errorf("%w; putting the earlier data back also failed: %w", err, backErr)
		}
		return false, err
	}
	// Applied: what is left only tidies up, so a failure is logged.
	tidy := errors.Join(step("tidy"), syncDir(staging))
	rec, err := json.Marshal(Imported{Counts: plan.Counts, At: time.Now().UTC()})
	if err == nil {
		err = writeSynced(filepath.Join(configDir, DirName, importedName), rec)
	}
	if err = errors.Join(tidy, err, os.RemoveAll(staging)); err != nil {
		log.Warn("finish the applied restore failed", "error", err)
	}
	return true, nil
}

func readPlan(staging string) (Plan, error) {
	var plan Plan
	data, err := os.ReadFile(filepath.Join(staging, planName)) // #nosec G304 -- the service's own staging folder.
	if err == nil {
		err = json.Unmarshal(data, &plan)
	}
	if err != nil {
		return Plan{}, fmt.Errorf("read the staged restore's plan: %w", err)
	}
	for _, name := range plan.Replace {
		if !replaceable(name) {
			return Plan{}, fmt.Errorf("the staged restore names %q, which a restore never replaces", name)
		}
	}
	for _, name := range plan.Included {
		if !slices.Contains(plan.Replace, name) {
			return Plan{}, fmt.Errorf("the staged restore includes %q without replacing it", name)
		}
	}
	return plan, nil
}

// dataFiles are the files name stands for: an SQLite database comes with
// its journal files.
func dataFiles(name string) []string {
	if strings.HasSuffix(name, ".db") {
		return []string{name, name + "-wal", name + "-shm"}
	}
	return []string{name}
}

// swapIn moves the original of every name the plan replaces into the
// staging's aside folder, marks that done, then moves each staged copy in.
// Nothing is removed; each move is a rename.
func swapIn(staging, configDir string, plan Plan, step func(string) error) error {
	aside := filepath.Join(staging, asideDir)
	if err := os.MkdirAll(aside, 0o700); err != nil {
		return err
	}
	for _, name := range plan.Replace {
		if err := step("aside:" + name); err != nil {
			return err
		}
		for _, f := range dataFiles(name) {
			if err := moveAside(filepath.Join(configDir, f), filepath.Join(aside, f)); err != nil {
				return err
			}
		}
	}
	if err := step("swapped"); err != nil {
		return err
	}
	// Every move aside lands on disk before the mark says so.
	if err := errors.Join(syncDir(aside), syncDir(configDir)); err != nil {
		return err
	}
	if err := writeSynced(filepath.Join(staging, swappedName), nil); err != nil {
		return err
	}
	for _, name := range plan.Included {
		if err := step("in:" + name); err != nil {
			return err
		}
		if err := os.Rename(filepath.Join(staging, "uam", name), filepath.Join(configDir, name)); err != nil {
			return err
		}
	}
	return syncDir(configDir)
}

// moveAside moves dst to aside unless it is there already or dst is
// missing.
func moveAside(dst, aside string) error {
	if _, err := os.Lstat(aside); err == nil {
		return nil
	}
	if _, err := os.Lstat(dst); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return os.Rename(dst, aside)
}

// putBack undoes swapIn: each staged copy moved in goes back to the
// staging, the swapped mark goes, then each original comes back. It stops
// at the first failure, which leaves a state the next start rolls back
// again.
func putBack(staging, configDir string, plan Plan, step func(string) error) error {
	swapped := filepath.Join(staging, swappedName)
	_, err := os.Lstat(swapped)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err == nil {
		for _, name := range plan.Included {
			src := filepath.Join(staging, "uam", name)
			_, err := os.Lstat(src)
			if errors.Is(err, fs.ErrNotExist) {
				err = os.Rename(filepath.Join(configDir, name), src)
			}
			if err != nil {
				return err
			}
		}
		if len(plan.Included) > 0 {
			err = errors.Join(syncDir(filepath.Join(staging, "uam")), syncDir(configDir))
		}
		if err = errors.Join(err, step("unswap")); err != nil {
			return err
		}
		// No staged copy is in, so the originals can come back.
		if err := errors.Join(os.Remove(swapped), syncDir(staging)); err != nil {
			return err
		}
	}
	aside := filepath.Join(staging, asideDir)
	for _, name := range plan.Replace {
		if err := step("back:" + name); err != nil {
			return err
		}
		for _, f := range dataFiles(name) {
			from := filepath.Join(aside, f)
			_, err := os.Lstat(from)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err == nil {
				err = os.Rename(from, filepath.Join(configDir, f))
			}
			if err != nil {
				return err
			}
		}
	}
	return syncDir(configDir)
}

// Held describes a restore staged under configDir that a start could not
// apply: the folder that holds earlier data moved aside, whether it holds
// any, and whether staged copies may be in the config folder. Without the
// ready mark the restore was applied, or never armed, and nothing is held.
// A mark or folder it cannot read counts as present.
func Held(configDir string) (aside string, held, swapped bool) {
	staging := filepath.Join(configDir, DirName, StagingName)
	aside = filepath.Join(staging, asideDir)
	present := func(path string) bool {
		_, err := os.Lstat(path)
		return !errors.Is(err, fs.ErrNotExist)
	}
	if !present(filepath.Join(staging, readyName)) {
		return aside, false, false
	}
	entries, err := os.ReadDir(aside)
	held = len(entries) > 0 || (err != nil && !errors.Is(err, fs.ErrNotExist))
	return aside, held, present(filepath.Join(staging, swappedName))
}

// addCopilot copies the staged session folders, and the staged
// mcp-config.json, into copilotHome where it has none of the same name.
// Every copy goes through os.Root and lands by a rename from a sibling
// temporary name, so a folder is never seen half copied.
func addCopilot(staging, copilotHome string) error {
	src, err := os.OpenRoot(filepath.Join(staging, "copilot"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	if err := os.MkdirAll(copilotHome, 0o700); err != nil {
		return err
	}
	dst, err := os.OpenRoot(copilotHome)
	if err != nil {
		return err
	}
	defer func() { _ = dst.Close() }()
	entries, err := fs.ReadDir(src.FS(), "session-state")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() || !store.ValidProviderSessionID(e.Name()) {
			continue
		}
		if err := copyNew(src, dst, "session-state/"+e.Name()); err != nil {
			return err
		}
	}
	if _, err := src.Lstat("mcp-config.json"); err == nil {
		return copyNew(src, dst, "mcp-config.json")
	}
	return nil
}

// copyNew copies the file or folder name of src to the same name in dst
// unless dst has it: into a sibling temporary name first, then renamed.
func copyNew(src, dst *os.Root, name string) error {
	if _, err := dst.Lstat(name); err == nil {
		return nil
	}
	tmp := path.Join(path.Dir(name), ".restoring-"+path.Base(name))
	if err := errors.Join(dst.RemoveAll(tmp), dst.MkdirAll(path.Dir(name), 0o700)); err != nil {
		return err
	}
	err := fs.WalkDir(src.FS(), name, func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		to := tmp + strings.TrimPrefix(rel, name)
		switch {
		case d.IsDir():
			return dst.MkdirAll(to, 0o700)
		case d.Type().IsRegular():
			data, err := src.ReadFile(rel)
			if err != nil {
				return err
			}
			return dst.WriteFile(to, data, 0o600)
		}
		return nil // only files and folders: the staging holds nothing else
	})
	if err == nil {
		err = dst.Rename(tmp, name)
	}
	if err != nil {
		return errors.Join(err, dst.RemoveAll(tmp))
	}
	return nil
}

// LastImport is the record of the last restore applied under configDir,
// nil when there is none.
func LastImport(configDir string) (*Imported, error) {
	data, err := os.ReadFile(filepath.Join(configDir, DirName, importedName)) // #nosec G304 -- the service's own backups folder.
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rec Imported
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}
