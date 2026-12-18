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
// never one of the IDs in protect, such as a backup being restored; those
// count toward keep.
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
	for _, id := range ids {
		if slices.Contains(protect, id) {
			keep--
		}
	}
	var errs []error
	for _, id := range ids {
		switch {
		case slices.Contains(protect, id):
		case keep > 0:
			keep--
		default:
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
// the mark that every original is aside, which lists the staged copies the
// swap moves in.
const (
	asideDir    = "old"
	swappedName = "swapped"
)

// WriteSynced writes data to path whole, owner-only: through a synced temporary file
// in the same folder, renamed into place, and the folder synced.
func WriteSynced(path string, data []byte) error {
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

// syncTree syncs every file and folder under name in root, so what was
// written there survives a power loss.
func syncTree(root *os.Root, name string) error {
	return fs.WalkDir(root.FS(), name, func(rel string, d fs.DirEntry, err error) error {
		if err != nil || (!d.IsDir() && !d.Type().IsRegular()) {
			return err
		}
		f, err := root.Open(rel)
		if err != nil {
			return err
		}
		return errors.Join(f.Sync(), f.Close())
	})
}

// WritePlan syncs everything staged, writes plan in staging, then marks
// the staging ready to apply; each lands whole.
func WritePlan(staging string, plan Plan) error {
	root, err := os.OpenRoot(staging)
	if err != nil {
		return err
	}
	err = errors.Join(syncTree(root, "."), root.Close())
	var data []byte
	if err == nil {
		data, err = json.Marshal(plan)
	}
	if err == nil {
		err = WriteSynced(filepath.Join(staging, planName), data)
	}
	if err == nil {
		err = WriteSynced(filepath.Join(staging, readyName), nil)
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
//	yes    yes      any    move the staged copies swapped lists back to
//	                       the staging, remove swapped, move the
//	                       originals in old/ back, then apply from the
//	                       start
//
// The rollback reads swapped, old/ and the earlier import record kept in
// imported.prev, which it puts back, never plan.json, so a plan that
// cannot be read still leaves the earlier data in place. A start cut short
// while applying or rolling back, and a rollback that failed, are rolled
// back again by the next start. The import record is written before ready
// goes. A failed rollback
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
	// Whatever an earlier start moved goes back first, so every apply
	// starts from the earlier data. The swap records what it moved, so
	// this needs no plan.
	if err := putBack(staging, configDir, func(s string) error { return step("resume:" + s) }); err != nil {
		return false, fmt.Errorf("put back the data an earlier start moved: %w", err)
	}
	plan, err := readPlan(staging)
	if err != nil {
		return false, err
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
		// The record lands before the ready mark goes, so a start that
		// finds no ready mark also finds the record.
		err = recordImport(staging, configDir, plan.Counts)
	}
	if err == nil {
		err = step("ready")
	}
	if err == nil {
		// From here no start applies this again.
		err = os.Remove(filepath.Join(staging, readyName))
	}
	if err != nil {
		if backErr := putBack(staging, configDir, step); backErr != nil {
			return false, fmt.Errorf("%w; putting the earlier data back also failed: %w", err, backErr)
		}
		return false, err
	}
	// Applied: what is left only tidies up, so a failure is logged. The
	// staging goes only once the ready mark's removal is on disk; else the
	// next start removes it.
	err = errors.Join(step("tidy"), syncDir(staging))
	if err == nil {
		err = os.RemoveAll(staging)
	}
	if err != nil {
		log.Warn("finish the applied restore failed", "error", err)
	}
	return true, nil
}

// prevImport is the import record a restore replaces, kept in the staging
// so a rollback puts it back.
type prevImport struct {
	Had  bool   `json:"had"`
	Data []byte `json:"data,omitempty"`
}

const prevImportName = "imported.prev"

// recordImport keeps the earlier import record in staging, then writes the
// record of a restore applied with counts. An earlier record it cannot
// read is not kept, so a rollback leaves the file as it finds it.
func recordImport(staging, configDir string, counts Counts) error {
	path := filepath.Join(configDir, DirName, importedName)
	prev, err := os.ReadFile(path) // #nosec G304 -- the service's own backups folder.
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		keep, mErr := json.Marshal(prevImport{Had: err == nil, Data: prev})
		if err = mErr; err == nil {
			err = WriteSynced(filepath.Join(staging, prevImportName), keep)
		}
		if err != nil {
			return err
		}
	}
	rec, err := json.Marshal(Imported{Counts: counts, At: time.Now().UTC()})
	if err != nil {
		return err
	}
	return WriteSynced(path, rec)
}

// restoreImport puts back the import record recordImport kept, if any.
func restoreImport(staging, configDir string) error {
	keep := filepath.Join(staging, prevImportName)
	data, err := os.ReadFile(keep) // #nosec G304 -- the service's own staging folder.
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	var prev prevImport
	if err == nil {
		err = json.Unmarshal(data, &prev)
	}
	path := filepath.Join(configDir, DirName, importedName)
	switch {
	case err != nil:
	case prev.Had:
		err = WriteSynced(path, prev.Data)
	default:
		if err = os.Remove(path); err == nil || errors.Is(err, fs.ErrNotExist) {
			err = syncDir(filepath.Dir(path))
		}
	}
	if err != nil {
		return fmt.Errorf("put back the earlier import record: %w", err)
	}
	return errors.Join(os.Remove(keep), syncDir(staging))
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
	// The aside folder is on disk before anything moves into it.
	if err := os.MkdirAll(aside, 0o700); err != nil {
		return err
	}
	if err := syncDir(staging); err != nil {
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
	moved, err := json.Marshal(plan.Included)
	if err == nil {
		err = WriteSynced(filepath.Join(staging, swappedName), moved)
	}
	if err != nil {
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

// putBack undoes swapIn: each staged copy the swapped mark lists as moved
// in goes back to the staging, the mark goes, then everything in the aside
// folder comes back. It needs no plan. It stops at the first failure,
// which leaves a state the next start rolls back again.
func putBack(staging, configDir string, step func(string) error) error {
	if err := restoreImport(staging, configDir); err != nil {
		return err
	}
	swapped := filepath.Join(staging, swappedName)
	data, err := os.ReadFile(swapped) // #nosec G304 -- the service's own staging folder.
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err == nil {
		var included []string
		if err := json.Unmarshal(data, &included); err != nil {
			return fmt.Errorf("read the swapped mark: %w", err)
		}
		for _, name := range included {
			if !replaceable(name) {
				return fmt.Errorf("the swapped mark names %q, which a restore never replaces", name)
			}
			src := filepath.Join(staging, "uam", name)
			_, err := os.Lstat(src)
			if errors.Is(err, fs.ErrNotExist) {
				err = os.Rename(filepath.Join(configDir, name), src)
			}
			if err != nil {
				return err
			}
		}
		if len(included) > 0 {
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
	entries, err := os.ReadDir(aside)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := step("back:" + e.Name()); err != nil {
			return err
		}
		if err := os.Rename(filepath.Join(aside, e.Name()), filepath.Join(configDir, e.Name())); err != nil {
			return err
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
		if err := copyNew(src, dst, "mcp-config.json"); err != nil {
			return err
		}
	}
	// copilotHome's own entries, and copilotHome in its parent, may be new.
	home, err := dst.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(home.Sync(), home.Close(), syncDir(filepath.Dir(copilotHome)))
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
		// The copy lands on disk before the restore can go on without it.
		err = syncTree(dst, tmp)
	}
	if err == nil {
		err = dst.Rename(tmp, name)
	}
	if err != nil {
		return errors.Join(err, dst.RemoveAll(tmp))
	}
	parent, err := dst.Open(path.Dir(name))
	if err != nil {
		return err
	}
	return errors.Join(parent.Sync(), parent.Close())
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
