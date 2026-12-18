package backup

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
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
		m, err := ReadManifestFile(filepath.Join(dir, e.Name()))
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

// Prune removes the oldest backups of kind in dir past the newest keep.
func Prune(dir, kind string, keep int) error {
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
		errs = append(errs, os.Remove(filepath.Join(dir, id+Ext)))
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

// Imported is the record of the last restore applied.
type Imported struct {
	Counts Counts    `json:"counts"`
	At     time.Time `json:"at"`
}

// WritePlan writes plan in staging and marks the staging ready to apply.
func WritePlan(staging string, plan Plan) error {
	data, err := json.Marshal(plan)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(staging, planName), data, 0o600); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(staging, readyName), nil, 0o600)
}

// ApplyStaged applies a restore staged under configDir before anything
// opens UAM's data: it replaces the names its plan lists, adds the staged
// Copilot session folders copilotHome does not have yet, and the staged
// mcp-config.json when copilotHome has none. Staging never marked ready is
// removed. Each step can run again after a crash halfway.
func ApplyStaged(configDir, copilotHome string) (bool, error) {
	staging := filepath.Join(configDir, DirName, StagingName)
	if _, err := os.Stat(filepath.Join(staging, readyName)); err != nil {
		if _, dirErr := os.Stat(staging); dirErr == nil {
			return false, os.RemoveAll(staging)
		}
		return false, nil
	}
	data, err := os.ReadFile(filepath.Join(staging, planName)) // #nosec G304 -- the service's own staging folder.
	if err != nil {
		return false, err
	}
	var plan Plan
	if err := json.Unmarshal(data, &plan); err != nil {
		return false, err
	}
	for _, name := range plan.Replace {
		if !validName(UAMTree + name) {
			return false, fmt.Errorf("the staged restore names %q", name)
		}
		src, dst := filepath.Join(staging, "uam", name), filepath.Join(configDir, name)
		if _, err := os.Lstat(src); err != nil {
			if slices.Contains(plan.Included, name) {
				continue // moved in by an earlier, interrupted apply
			}
			if err := removeData(dst); err != nil {
				return false, err
			}
			continue
		}
		if err := removeData(dst); err != nil {
			return false, err
		}
		if err := os.Rename(src, dst); err != nil {
			return false, err
		}
	}
	if copilotHome != "" {
		if err := addCopilot(staging, copilotHome); err != nil {
			return false, err
		}
	}
	rec, err := json.Marshal(Imported{Counts: plan.Counts, At: time.Now().UTC()})
	if err != nil {
		return false, err
	}
	if err := os.WriteFile(filepath.Join(configDir, DirName, importedName), rec, 0o600); err != nil {
		return false, err
	}
	return true, os.RemoveAll(staging)
}

// removeData removes dst, and an SQLite database's journal files with it.
func removeData(dst string) error {
	errs := []error{os.RemoveAll(dst)}
	if strings.HasSuffix(dst, ".db") {
		errs = append(errs, os.RemoveAll(dst+"-wal"), os.RemoveAll(dst+"-shm"))
	}
	return errors.Join(errs...)
}

// addCopilot moves the staged session folders and mcp-config.json into
// copilotHome where it has none of the same name.
func addCopilot(staging, copilotHome string) error {
	from := filepath.Join(staging, "copilot", "session-state")
	entries, err := os.ReadDir(from)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if len(entries) > 0 {
		if err := os.MkdirAll(filepath.Join(copilotHome, "session-state"), 0o700); err != nil {
			return err
		}
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if err := moveNew(filepath.Join(from, e.Name()), filepath.Join(copilotHome, "session-state", e.Name())); err != nil {
			return err
		}
	}
	mcp := filepath.Join(staging, "copilot", "mcp-config.json")
	if _, err := os.Stat(mcp); err == nil {
		return moveNew(mcp, filepath.Join(copilotHome, "mcp-config.json"))
	}
	return nil
}

// moveNew moves src to dst unless dst exists, copying across file systems.
func moveNew(src, dst string) error {
	if _, err := os.Lstat(dst); err == nil {
		return nil
	}
	err := os.Rename(src, dst)
	var linkErr *os.LinkError
	if err == nil || !errors.As(err, &linkErr) || !errors.Is(linkErr.Err, syscall.EXDEV) {
		return err
	}
	fi, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		data, err := os.ReadFile(src) // #nosec G304 -- the service's own staging folder.
		if err != nil {
			return err
		}
		return os.WriteFile(dst, data, 0o600) // #nosec G703 -- dst is a fixed name or a staged session folder's name under the service's own Copilot home.
	}
	if err := os.CopyFS(dst, os.DirFS(src)); err != nil {
		return errors.Join(err, os.RemoveAll(dst))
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
