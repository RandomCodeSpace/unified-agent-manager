package web

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// Backups (Settings → Backups, behind the backups switch) export UAM's data
// and the Copilot sessions its Threads use, and restore a backup in place of
// the current data. A restore is staged under the backups folder and applied
// by the next start (backup.ApplyStaged), before anything opens the store,
// so the shutdown's last save cannot overwrite it.

// Running phases, as the running row reports them.
const (
	backupCollect  = "collect"
	backupWrite    = "write"
	backupCompress = "compress"
	backupFirst    = "backup_first"
	backupVerify   = "verify"
	backupStage    = "stage"
	backupRestart  = "restart"
	backupFailed   = "failed"
	// kindRestore is the running row of a restore.
	kindRestore = "restore"
)

const (
	// maxRemoteScan caps the folders a preview asks git about.
	maxRemoteScan = 50
	usageDBName   = "web-token-usage.db"
	usageJSONName = "web-token-usage.json"
)

// The UAM data a restore replaces, as backup.Plan names them.
var restoredData = []string{"sessions.json", usageJSONName, agentapi.UploadsDir, "scratch", charts.Dir}

// BackupRunning is the backup or restore under way, or one that failed
// (Phase backupFailed, Note saying why) until it is dismissed.
type BackupRunning struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Phase      string `json:"phase"`
	DoneBytes  int64  `json:"done_bytes"`
	TotalBytes int64  `json:"total_bytes"`
	Note       string `json:"note"`
}

// BackupEstimate is what a backup made now would hold.
type BackupEstimate struct {
	Projects         int   `json:"projects"`
	Threads          int   `json:"threads"`
	Routines         int   `json:"routines"`
	Bytes            int64 `json:"bytes"`
	UsageDetailBytes int64 `json:"usage_detail_bytes"`
}

// BackupsView is GET /api/backups.
type BackupsView struct {
	Enabled  bool           `json:"enabled"`
	Running  *BackupRunning `json:"running"`
	Items    []backup.Item  `json:"items"`
	Estimate BackupEstimate `json:"estimate"`
	// LastImport is the last restore applied, for the banner after the
	// restart; nil when there was none.
	LastImport *backup.Imported `json:"last_import"`
	// DailyCopy is when UAM last copied its own state (copyStateDaily); nil
	// before the first copy.
	DailyCopy *time.Time `json:"daily_copy"`
}

type backupsEvent struct {
	Seq     uint64         `json:"seq"`
	Running *BackupRunning `json:"running"`
	// Items is set, an empty list included, when a backup or restore ends
	// and after an upload or a delete.
	Items *[]backup.Item `json:"items,omitempty"`
}

// backupState is the manager's backups bookkeeping, under Manager.mu.
type backupState struct {
	running *BackupRunning
	cancel  context.CancelFunc
	// tries is how many wrong passphrases each backup has left, by
	// triesKey, as read from triesFileName; nil until read.
	tries map[string]int
	// triesMu guards tries and is held over the read and the save of their
	// file, so a slow disk does not hold the service up. It is
	// never taken with mu held.
	triesMu sync.Mutex
	sentAt  time.Time
	// arm serializes arming a restore with cancelling its restart: it
	// covers the ready mark, the restart request and the disarm. Taken
	// before Manager.mu, never after.
	arm sync.Mutex
	// hold is closed when the running job ends; nil while none runs. changes
	// counts the work in flight that changes the data (beginChange); it goes
	// up under Manager.mu only. One of the two is always zero: such work does
	// not begin during a job, nor a job during such work.
	hold    chan struct{}
	changes atomic.Int32
}

// configDir is UAM's config folder, "" for a Manager without a store, as some
// tests make it.
func (m *Manager) configDir() string {
	if m.store == nil {
		return ""
	}
	return filepath.Dir(m.store.Path())
}

func (m *Manager) backupsDir() (string, error) {
	dir := filepath.Join(m.configDir(), backup.DirName)
	return dir, errors.Join(os.MkdirAll(dir, 0o700), os.Chmod(dir, 0o700)) // #nosec G302 -- a folder, which needs its search bit; owner-only.
}

// backupsOff answers 404 while the backups switch is off.
func (s *Server) backupsOff(w http.ResponseWriter) bool {
	if s.m.Settings().Backups {
		return false
	}
	writeError(w, http.StatusNotFound, "backups are off in Settings")
	return true
}

// writeBackupFailure answers err, with the running count or tries left a
// refusal carries.
func writeBackupFailure(w http.ResponseWriter, err error) {
	var busy *busyError
	var tries *triesError
	switch {
	case errors.As(err, &busy):
		writeJSON(w, http.StatusConflict, map[string]any{"error": busy.Error(), "running": busy.running})
	case errors.As(err, &tries):
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": tries.Error(), "tries_left": tries.left})
	default:
		writeFailure(w, err)
	}
}

// listForEvent is the backups list for the backups event, nil when it
// cannot be read.
func (m *Manager) listForEvent() *[]backup.Item {
	dir, err := m.backupsDir()
	var items []backup.Item
	if err == nil {
		items, err = backup.List(dir)
	}
	if err != nil {
		log.Warn("list backups failed", "error", err)
		return nil
	}
	return &items
}

// BackupsView is the backups page.
func (m *Manager) BackupsView() (BackupsView, error) {
	// The running job is read before the list, so the list holds every
	// backup the job has made by the phase it shows, such as the automatic
	// backup a restore makes first.
	v := BackupsView{Enabled: true}
	m.mu.Lock()
	if r := m.backups.running; r != nil {
		c := *r
		v.Running = &c
	}
	m.mu.Unlock()
	dir, err := m.backupsDir()
	if err == nil {
		v.Items, err = backup.List(dir)
	}
	if err != nil {
		return BackupsView{}, err
	}
	if v.LastImport, err = backup.LastImport(m.configDir()); err != nil {
		log.Warn("read the last import failed", "error", err)
	}
	switch at, err := backup.LastDaily(filepath.Join(dir, backup.DailyDirName)); {
	case err != nil:
		log.Warn("read the daily copies failed", "error", err)
	case !at.IsZero():
		v.DailyCopy = &at
	}
	v.Estimate = m.backupEstimate()
	return v, nil
}

// copyStateDaily keeps a copy of UAM's own state for each of the last days it
// changed (backup.CopyDaily), also while Threads work.
func (m *Manager) copyStateDaily() {
	dir, err := m.backupsDir()
	if err == nil {
		dir = filepath.Join(dir, backup.DailyDirName)
		removeTempFiles(dir, backup.DailyTempPrefix)
		err = backup.CopySnapshot(m.store.Path(), dir, m.now(), m.store.Snapshot)
	}
	if err != nil {
		log.Warn("copy UAM's state failed", "error", err)
	}
}

// backupEstimate counts what a backup would hold and sizes its files.
func (m *Manager) backupEstimate() BackupEstimate {
	var est BackupEstimate
	var convIDs []string
	m.mu.Lock()
	for _, p := range m.projects {
		if !p.Scratch {
			est.Projects++
		}
	}
	est.Threads = len(m.sessions)
	for _, s := range m.sessions {
		if s.convID != "" {
			convIDs = append(convIDs, s.convID)
		}
	}
	m.mu.Unlock()
	cfg, err := m.store.Load()
	if err == nil {
		est.Routines = len(cfg.WebRoutines)
	}
	config := m.configDir()
	if r := m.store.Records(); r != nil {
		est.Bytes = r.PortableSize()
	} else {
		est.Bytes = fileSize(m.store.Path()) + fileSize(filepath.Join(config, usageJSONName))
	}
	for _, dir := range []string{agentapi.UploadsDir, "scratch", charts.Dir} {
		est.Bytes += treeSize(filepath.Join(config, dir))
	}
	if home, err := m.copilotHomeDir(); err == nil {
		for _, id := range convIDs {
			if store.ValidProviderSessionID(id) {
				est.Bytes += treeSize(filepath.Join(home, "session-state", id))
			}
		}
	}
	db := filepath.Join(config, usageDBName)
	est.UsageDetailBytes = fileSize(db) + fileSize(db+"-wal")
	return est
}

func fileSize(path string) int64 {
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return 0
	}
	return fi.Size()
}

func treeSize(dir string) int64 {
	n, _ := treeSizeUntil(context.Background(), dir)
	return n
}

// treeSizeUntil is treeSize that stops counting when ctx ends. whole is false
// then, and when a folder or file could not be read.
func treeSizeUntil(ctx context.Context, dir string) (n int64, whole bool) {
	whole = true
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			whole = false
			return fs.SkipAll
		}
		if err != nil {
			whole = whole && errors.Is(err, fs.ErrNotExist)
			return nil
		}
		if d.Type().IsRegular() {
			if fi, err := d.Info(); err == nil {
				n += fi.Size()
			}
		}
		return nil
	})
	return n, whole
}

// BackupRequest is POST /api/backups.
type BackupRequest struct {
	UsageDetail bool   `json:"usage_detail"`
	Passphrase  string `json:"passphrase,omitempty"`
}

// StartBackup starts an export in the background and returns its ID.
func (m *Manager) StartBackup(req BackupRequest, version string) (string, error) {
	if strings.TrimSpace(req.Passphrase) == "" && req.Passphrase != "" {
		return "", newError(http.StatusBadRequest, "the passphrase must not be blank")
	}
	id := backup.NewID(backup.KindExport, m.now())
	ctx, err := m.startBackupJob(id, backup.KindExport)
	if err != nil {
		return "", err
	}
	m.goBackupJob("backup", id, func() error {
		return m.makeBackup(ctx, id, id, backupOptions{kind: backup.KindExport, usageDetail: req.UsageDetail, passphrase: req.Passphrase, version: version})
	})
	return id, nil
}

// CancelBackup cancels the running backup or restore before its restart,
// or dismisses a failed one.
func (m *Manager) CancelBackup() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.backups.running
	switch {
	case r == nil:
		return nil
	case r.Phase == backupRestart:
		return newError(http.StatusConflict, "UAM is restarting onto the restored data")
	case r.Phase == backupFailed:
		m.backups.running = nil
		m.noteBackupLocked(true, nil)
	case m.backups.cancel != nil:
		m.backups.cancel()
	}
	return nil
}

// backupPath is the file of backup id, 404 when id names none.
func (m *Manager) backupPath(id string) (string, string, error) {
	kind, ok := backup.KindOf(id)
	if !ok {
		return "", "", newError(http.StatusNotFound, "backup not found")
	}
	dir, err := m.backupsDir()
	if err != nil {
		return "", "", err
	}
	path := filepath.Join(dir, id+backup.Ext)
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return "", "", newError(http.StatusNotFound, "backup not found")
	}
	return path, kind, nil
}

// DeleteBackup removes backup id.
func (m *Manager) DeleteBackup(id string) error {
	path, _, err := m.backupPath(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	if r := m.backups.running; r != nil && r.ID == id && r.Phase != backupFailed {
		m.mu.Unlock()
		return newError(http.StatusConflict, "the backup is in use")
	}
	m.mu.Unlock()
	if err := os.Remove(path); err != nil {
		return err
	}
	items := m.listForEvent()
	m.mu.Lock()
	m.noteBackupLocked(true, items)
	m.mu.Unlock()
	return nil
}

// UploadBackup keeps the backup body as a new export, once its manifest
// reads.
func (m *Manager) UploadBackup(body io.Reader) (string, error) {
	dir, err := m.backupsDir()
	if err != nil {
		return "", err
	}
	id := backup.NewID(backup.KindExport, m.now())
	err = saveBackup(dir, id, func(f *os.File) error {
		var tooLarge *http.MaxBytesError
		if _, err := io.Copy(f, body); errors.As(err, &tooLarge) {
			return newError(http.StatusRequestEntityTooLarge, "the backup is larger than the upload cap of %d bytes", tooLarge.Limit)
		} else if err != nil {
			return err
		}
		_, err := f.Seek(0, io.SeekStart)
		if err == nil {
			_, err = backup.ReadManifest(m.ctx, f)
		}
		if err != nil {
			return newError(http.StatusBadRequest, "%s", err.Error())
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	m.pruneBackups(dir, backup.KindExport)
	items := m.listForEvent()
	m.mu.Lock()
	m.noteBackupLocked(true, items)
	m.mu.Unlock()
	return id, nil
}

// readBackup checks backup id whole, without writing it anywhere.
func readBackup(ctx context.Context, path string) (*backup.Archive, error) {
	f, err := os.Open(path) // #nosec G304 -- a backup file under the service's own backups folder, by a checked ID.
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	a, err := backup.Read(ctx, f, nil, nil)
	if err != nil {
		return nil, newError(http.StatusUnprocessableEntity, "%s", err.Error())
	}
	return a, nil
}

func (s *Server) handleBackups(w http.ResponseWriter, _ *http.Request) {
	if s.backupsOff(w) {
		return
	}
	respond(w, http.StatusOK)(s.m.BackupsView())
}

func (s *Server) handleStartBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	var req BackupRequest
	if !decodeOptionalBody(w, r, &req) {
		return
	}
	id, err := s.m.StartBackup(req, s.version)
	if err != nil {
		writeBackupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"id": id})
}

func (s *Server) handleCancelBackup(w http.ResponseWriter, _ *http.Request) {
	if s.backupsOff(w) {
		return
	}
	if err := s.m.CancelBackup(); err != nil {
		writeFailure(w, err)
		return
	}
	respond(w, http.StatusOK)(s.m.BackupsView())
}

func (s *Server) handleDownloadBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	path, kind, err := s.m.backupPath(r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	man, err := backup.ReadManifestFile(r.Context(), path)
	if err != nil {
		writeFailure(w, newError(http.StatusUnprocessableEntity, "%s", err.Error()))
		return
	}
	f, err := os.Open(path) // #nosec G304 -- a backup file under the service's own backups folder, by a checked ID.
	if err != nil {
		writeFailure(w, err)
		return
	}
	defer func() { _ = f.Close() }()
	fi, err := f.Stat()
	if err != nil {
		writeFailure(w, err)
		return
	}
	w.Header().Set(headerContentType, "application/gzip")
	w.Header().Set(headerContentDisposition, mime.FormatMediaType("attachment", map[string]string{"filename": backup.FileName(kind, man.MadeAt)}))
	http.ServeContent(w, r, "", fi.ModTime(), f)
}

func (s *Server) handleDeleteBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	if err := s.m.DeleteBackup(r.PathValue("id")); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleUploadBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	respond(w, http.StatusOK)(func() (any, error) {
		id, err := s.m.UploadBackup(r.Body)
		return map[string]string{"id": id}, err
	}())
}

// backupUploadPath is the upload route, whose body is the archive.
const backupUploadPath = "/api/backups/upload"
