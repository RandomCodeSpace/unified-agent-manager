package web

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"

	_ "modernc.org/sqlite" // The "sqlite" driver, pure Go.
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
	// backupTries is how many wrong passphrases a backup takes.
	backupTries = 5
	// maxOrgFileBytes caps an SDD org file a backup copies.
	maxOrgFileBytes = 1 << 20
	// maxMCPConfigBytes caps the Copilot MCP configuration a backup seals.
	maxMCPConfigBytes = 1 << 20
	// backupEventGap is the least time between two progress events.
	backupEventGap = 250 * time.Millisecond
	// maxRemoteScan caps the folders a preview asks git about.
	maxRemoteScan = 50
	usageDBName   = "web-token-usage.db"
	usageJSONName = "web-token-usage.json"
	sddOrgDir     = "sdd-org"
	// specsReposDir holds a backup's copies of the Projects' folders in
	// their specs repos, as specs-repos/<project ID>/; a restore puts them
	// under UAM's folder, never back in the specs repo.
	specsReposDir = "specs-repos"
)

// The UAM data a restore replaces, as backup.Plan names them.
var restoredData = []string{"sessions.json", usageJSONName, agentapi.UploadsDir, "scratch", charts.Dir, sddOrgDir, specsReposDir}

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

// backupSecrets is what secrets.enc holds.
type backupSecrets struct {
	// CustomModelKeys is by name/model_id.
	CustomModelKeys map[string]string `json:"custom_model_keys,omitempty"`
	// GitLabTokens is by host.
	GitLabTokens map[string]string `json:"gitlab_tokens,omitempty"`
	// AlertURL is the address alerts go to.
	AlertURL string `json:"alert_url,omitempty"`
	// MCPConfig is the Copilot CLI's mcp-config.json, whose env and header
	// values hold keys.
	MCPConfig string `json:"mcp_config,omitempty"`
}

// strippedSecret is what an export without keys keeps of a saved key: a
// sealed value no key opens, so the store keeps the model and asks for the
// key again instead of dropping it.
const strippedSecret = "enc1:"

func (m *Manager) configDir() string { return filepath.Dir(m.store.Path()) }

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

// refuseBusyLocked is the 409 for Threads that work or wait and for work that
// changes the data (beginChange), nil when there is none. The caller holds mu.
func (m *Manager) refuseBusyLocked() error {
	if n := m.busyTasksLocked(); n > 0 {
		return &busyError{n}
	}
	if m.backups.changes.Load() > 0 {
		return newError(http.StatusConflict, "UAM is starting or changing a thread; try again in a moment")
	}
	return nil
}

var (
	errBackupRunning = newError(http.StatusConflict, "UAM is making a backup; try again when it is done")
	errRestoring     = newError(http.StatusConflict, "UAM is restoring a backup, which replaces its threads; try again if the restore stops")
)

// beginChange marks work that changes what a backup copies or a restore
// replaces, more than one write of the state file: a Thread made, removed,
// rewound or sent a command, a message on its way, a routine's run. No job
// starts until done is called. While one runs, the work is refused with the
// reason. Work that began may begin more inside it.
func (m *Manager) beginChange() (done func(), err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errShuttingDown
	}
	if err := m.refuseHeldLocked(); err != nil {
		return nil, err
	}
	return m.markChangeLocked(), nil
}

// awaitChange is beginChange for work UAM starts by itself, which waits for
// the job to end. It fails only when the service stops. The caller holds no
// lock.
func (m *Manager) awaitChange() (done func(), err error) {
	for {
		m.mu.Lock()
		hold := m.backups.hold
		m.mu.Unlock()
		if hold == nil {
			if done, err = m.beginChange(); err == nil || errors.Is(err, errShuttingDown) {
				return done, err
			}
			continue // a job began in between
		}
		select {
		case <-hold:
		case <-m.ctx.Done():
			return nil, errShuttingDown
		}
	}
}

// markChangeLocked is beginChange once nothing refuses it. The caller holds
// mu; the returned func takes no lock, so it also runs after a panic under mu.
func (m *Manager) markChangeLocked() func() {
	m.backups.changes.Add(1)
	return func() { m.backups.changes.Add(-1) }
}

// refuseHeldLocked refuses work that changes the data while a backup or
// restore runs, nil while none does. The caller holds mu.
func (m *Manager) refuseHeldLocked() error {
	switch r := m.backups.running; {
	case m.backups.hold == nil:
		return nil
	case r != nil && r.Kind == kindRestore:
		return errRestoring
	}
	return errBackupRunning
}

// holdPromptLocked reports whether a prompt, or a command when it names one,
// waits in the queue for the running backup. It refuses a command, which
// cannot wait there, and during a restore every prompt: the restored data
// would replace the queue. The caller holds mu.
func (m *Manager) holdPromptLocked(command string) (bool, error) {
	err := m.refuseHeldLocked()
	if err == errBackupRunning && command == "" {
		return true, nil
	}
	return false, err
}

// turnWaitLocked is closed when what keeps a turn in the real path dir from
// starting ends: a backup or restore, or a git action that writes there. nil
// when nothing does. The caller holds mu.
func (m *Manager) turnWaitLocked(dir string) chan struct{} {
	if m.backups.hold != nil {
		return m.backups.hold
	}
	return m.gitWriteLocked(dir)
}

// releaseTurnsLocked lets turns and other work start again, and sends and
// fires what waited for the job. The caller holds mu.
func (m *Manager) releaseTurnsLocked() {
	if m.backups.hold == nil {
		return
	}
	close(m.backups.hold)
	m.backups.hold = nil
	for _, s := range m.sessions {
		if !busy(s.state()) {
			m.kickDrainLocked(s)
		}
	}
	m.startWaitingLocked()
	m.kickRoutines()
	if m.binary != nil {
		m.binary.nudge()
	}
}

type busyError struct{ running int }

func (e *busyError) Error() string {
	return fmt.Sprintf("%d threads are running; wait for them to finish or stop them", e.running)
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

type triesError struct{ left int }

func (e *triesError) Error() string {
	if e.left == 0 {
		return "no tries are left for this backup's passphrase; import without keys and tokens"
	}
	return "the passphrase does not open the keys and tokens"
}

// noteBackupLocked sends the backups event: always when force, else at most
// every backupEventGap. The caller holds mu.
func (m *Manager) noteBackupLocked(force bool, items *[]backup.Item) {
	now := time.Now()
	if !force && now.Sub(m.backups.sentAt) < backupEventGap {
		return
	}
	m.backups.sentAt = now
	var running *BackupRunning
	if r := m.backups.running; r != nil {
		c := *r
		running = &c
	}
	m.broadcastLocked("backups", "", func(seq uint64) any { return backupsEvent{Seq: seq, Running: running, Items: items} })
}

// setBackupPhase moves the running job to phase with total bytes to go.
func (m *Manager) setBackupPhase(id, phase string, total int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.backups.running; r != nil && r.ID == id {
		r.Phase, r.DoneBytes, r.TotalBytes = phase, 0, total
		m.noteBackupLocked(true, nil)
	}
}

func (m *Manager) backupProgress(id string) func(int64) {
	return func(done int64) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if r := m.backups.running; r != nil && r.ID == id {
			r.DoneBytes = done
			m.noteBackupLocked(false, nil)
		}
	}
}

// startBackupJob claims the one job slot for id, refused while Threads run
// or another job runs.
func (m *Manager) startBackupJob(id, kind string) (context.Context, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errShuttingDown
	}
	if r := m.backups.running; r != nil && r.Phase != backupFailed {
		return nil, newError(http.StatusConflict, "a backup or restore is already running")
	}
	if err := m.refuseBusyLocked(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(m.ctx)
	m.backups.running = &BackupRunning{ID: id, Kind: kind, Phase: backupCollect}
	m.backups.cancel = cancel
	m.backups.hold = make(chan struct{})
	m.noteBackupLocked(true, nil)
	return ctx, nil
}

// endBackupJob ends the job id: cleared on success, kept as failed with why
// otherwise, and the list sent again. Turns start again, except after a
// restore that is ready: its restart comes first.
func (m *Manager) endBackupJob(id string, err error) {
	items := m.listForEvent()
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.backups.running
	if r == nil || r.ID != id {
		return
	}
	if m.backups.cancel != nil {
		m.backups.cancel()
		m.backups.cancel = nil
	}
	switch {
	case err == nil && r.Kind == kindRestore:
		// The row stays at its restart phase until the service restarts.
	case err == nil:
		m.backups.running = nil
	case errors.Is(err, context.Canceled):
		m.backups.running = nil
		log.Info("backup cancelled", "id", id)
	default:
		log.Warn("backup failed", "id", id, "error", err)
		r.Phase, r.Note = backupFailed, err.Error()
	}
	if err != nil || r.Kind != kindRestore {
		m.releaseTurnsLocked()
	}
	m.noteBackupLocked(true, items)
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
		err = backup.CopyDaily(m.store.Path(), dir, m.now())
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
	est.Bytes = fileSize(m.store.Path()) + fileSize(filepath.Join(config, usageJSONName))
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

// goBackupJob runs the job id on its own. A stop of the service ends it
// through its context and waits until its files are put away.
func (m *Manager) goBackupJob(what, id string, job func() error) {
	m.wg.Go(func() { m.runBackupJob(what, id, job) })
}

// runBackupJob runs the job id and ends it, also after a panic, so no turn
// waits for a job that is gone.
func (m *Manager) runBackupJob(what, id string, job func() error) {
	err := errors.New("it stopped on an internal error; see the log")
	defer func() { m.endBackupJob(id, err) }()
	defer log.Recover(what, &m.mu)
	err = job()
}

type backupOptions struct {
	kind        string
	usageDetail bool
	passphrase  string
	version     string
}

// makeBackup writes backup fileID into the backups folder for job id. An
// export prunes the exports after it; a restore prunes the automatic
// backups only once it has read the backup it restores. The automatic
// backup of a restore shows as its backup_first phase.
func (m *Manager) makeBackup(ctx context.Context, id, fileID string, opts backupOptions) error {
	dir, err := m.backupsDir()
	if err != nil {
		return err
	}
	phase := func(p string, total int64) {
		if opts.kind == backup.KindAutomatic {
			p = backupFirst
		}
		m.setBackupPhase(id, p, total)
	}
	phase(backupCollect, 0)
	if err := m.saveState(); err != nil {
		return fmt.Errorf("save UAM's data first: %w", err)
	}
	est := m.backupEstimate()
	total := est.Bytes
	if opts.usageDetail {
		total += est.UsageDetailBytes
	}
	b, err := backup.NewBuilder(dir)
	if err != nil {
		return err
	}
	defer b.Close()
	b.Progress = m.backupProgress(id)
	phase(backupWrite, total)
	man, secrets, err := m.collectBackup(ctx, b, opts)
	if err != nil {
		return err
	}
	phase(backupCompress, total)
	err = saveBackup(dir, fileID, func(f *os.File) error {
		return b.Finish(ctx, f, &man, secrets, opts.passphrase)
	})
	if err == nil && opts.kind == backup.KindExport {
		m.pruneBackups(dir, backup.KindExport)
	}
	return err
}

// pruneBackups keeps the newest backup.Keep backups of kind, and always
// the one a running backup or restore uses.
func (m *Manager) pruneBackups(dir, kind string, keep ...string) {
	protect := slices.Clone(keep)
	m.mu.Lock()
	if r := m.backups.running; r != nil {
		protect = append(protect, r.ID)
	}
	m.mu.Unlock()
	if err := backup.Prune(dir, kind, backup.Keep, protect...); err != nil {
		log.Warn("prune backups failed", "kind", kind, "error", err)
	}
}

// saveBackup writes backup id into dir whole and synced, so a crash never
// loses a backup UAM called made.
func saveBackup(dir, id string, write func(*os.File) error) error {
	return atomicfile.WriteFrom(filepath.Join(dir, id+backup.Ext), ".writing-*"+backup.Ext, write)
}

// collectBackup adds UAM's data and the Copilot sessions its Threads use to
// b, and returns the manifest and, with a passphrase, the secrets to seal.
func (m *Manager) collectBackup(ctx context.Context, b *backup.Builder, opts backupOptions) (backup.Manifest, []byte, error) {
	cfg, err := m.store.Load()
	if err != nil {
		return backup.Manifest{}, nil, err
	}
	home, _ := m.userHomeDir()
	config := m.configDir()
	man := backup.Manifest{
		MadeAt: m.now().UTC(), UAMVersion: opts.version, CopilotCLIVersion: m.copilotCLIVersion(), SchemaVersion: cfg.SchemaVersion,
		Machine: backup.Machine{Home: home, ConfigDir: config}, Counts: configCounts(cfg), UsageDetail: opts.usageDetail,
	}
	for _, p := range cfg.WebProjects {
		if p.Scratch {
			continue
		}
		remote, _ := originRemoteURL(ctx, p.Dir)
		man.Projects = append(man.Projects, backup.Project{ID: p.ID, Name: p.Name, Dir: p.Dir, GitRemote: cleanRemote(remote)})
	}
	slices.SortFunc(man.Projects, func(a, b backup.Project) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	configRoot, err := os.OpenRoot(config)
	if err != nil {
		return backup.Manifest{}, nil, err
	}
	defer func() { _ = configRoot.Close() }()

	sessions, secrets, err := m.backupSessions(cfg, configRoot, opts)
	if err != nil {
		return backup.Manifest{}, nil, err
	}
	trees := []string{agentapi.UploadsDir, "scratch", charts.Dir}
	steps := []func() error{
		func() error {
			return b.Add(ctx, backup.UAMTree+"sessions.json", int64(len(sessions)), strings.NewReader(string(sessions)))
		},
		func() error { return addConfigFile(ctx, b, configRoot, usageJSONName) },
		func() error {
			if !opts.usageDetail {
				return nil
			}
			return m.addUsageDetail(ctx, b, configRoot)
		},
		func() error {
			if opts.kind == backup.KindAutomatic {
				return addConfigTree(ctx, b, configRoot, sddOrgDir)
			}
			return addOrgFiles(ctx, b, cfg.WebSettings, home)
		},
		func() error { return m.addCopilotSessions(ctx, b, cfg) },
		func() error { return addSpecsRepos(ctx, b, cfg, m.specsBoundsFor(&cfg)) },
	}
	for _, tree := range trees {
		steps = append(steps, func() error { return addConfigTree(ctx, b, configRoot, tree) })
	}
	for _, step := range steps {
		if err := step(); err != nil {
			return backup.Manifest{}, nil, err
		}
	}
	return man, secrets, nil
}

// backupSessions is sessions.json as a backup holds it: as stored for an
// automatic backup, whose sealed keys open with this machine's key file;
// without keys for an export. With a passphrase it also returns the keys
// and tokens to seal.
func (m *Manager) backupSessions(cfg store.Config, configRoot *os.Root, opts backupOptions) (sessions, secrets []byte, err error) {
	if opts.kind == backup.KindAutomatic {
		sessions, err = configRoot.ReadFile(filepath.Base(m.store.Path()))
		return sessions, nil, err
	}
	var plain backupSecrets
	cfg.WebSettings, plain = stripSecrets(cfg.WebSettings)
	cfg.StripUnreadableKeys(strippedSecret)
	sessions, err = json.Marshal(cfg)
	if err == nil && opts.passphrase != "" {
		plain.MCPConfig = m.readMCPConfig()
		secrets, err = json.Marshal(plain)
	}
	return sessions, secrets, err
}

// addConfigFile adds the config folder's file name when there is one.
func addConfigFile(ctx context.Context, b *backup.Builder, configRoot *os.Root, name string) error {
	if _, err := configRoot.Stat(name); err != nil {
		return nil
	}
	return b.AddFile(ctx, backup.UAMTree+name, configRoot, name)
}

func configCounts(cfg store.Config) backup.Counts {
	c := backup.Counts{Routines: len(cfg.WebRoutines)}
	for _, p := range cfg.WebProjects {
		if !p.Scratch {
			c.Projects++
		}
	}
	for _, rec := range cfg.Sessions {
		if rec.Web != nil {
			c.Threads++
		}
	}
	return c
}

// stripSecrets returns w without its saved keys and tokens, and them.
func stripSecrets(w store.WebSettings) (store.WebSettings, backupSecrets) {
	var plain backupSecrets
	w.CustomModels = append([]store.WebCustomModel(nil), w.CustomModels...)
	for i := range w.CustomModels {
		c := &w.CustomModels[i]
		if c.APIKey == "" && c.SealedKey == "" {
			continue
		}
		if c.APIKey != "" {
			if plain.CustomModelKeys == nil {
				plain.CustomModelKeys = map[string]string{}
			}
			plain.CustomModelKeys[c.Name+"/"+c.ModelID] = c.APIKey
		}
		c.APIKey, c.SealedKey = strippedSecret, ""
	}
	w.GitLabHosts = append([]store.WebGitLabHost(nil), w.GitLabHosts...)
	for i := range w.GitLabHosts {
		h := &w.GitLabHosts[i]
		if h.Token == "" && h.SealedToken == "" {
			continue
		}
		if h.Token != "" {
			if plain.GitLabTokens == nil {
				plain.GitLabTokens = map[string]string{}
			}
			plain.GitLabTokens[h.Host] = h.Token
		}
		h.Token, h.SealedToken = strippedSecret, ""
	}
	if a := &w.Alerts; a.URL != "" || a.SealedURL != "" {
		plain.AlertURL = a.URL
		a.URL, a.SealedURL = strippedSecret, ""
	}
	return w, plain
}

// readMCPConfig is the Copilot CLI's mcp-config.json, "" when it has none.
func (m *Manager) readMCPConfig() string {
	home, err := m.copilotHomeDir()
	if err != nil {
		return ""
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		return ""
	}
	defer func() { _ = root.Close() }()
	f, err := root.Open("mcp-config.json")
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, maxMCPConfigBytes+1))
	if err != nil || len(data) > maxMCPConfigBytes {
		return ""
	}
	return string(data)
}

func addConfigTree(ctx context.Context, b *backup.Builder, configRoot *os.Root, tree string) error {
	root, err := configRoot.OpenRoot(tree)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	return b.AddTree(ctx, backup.UAMTree+tree+"/", root, nil)
}

// addUsageDetail adds the usage database, copied with VACUUM INTO so the
// copy is consistent while the ledger writes.
func (m *Manager) addUsageDetail(ctx context.Context, b *backup.Builder, configRoot *os.Root) error {
	if _, err := configRoot.Stat(usageDBName); err != nil {
		return nil
	}
	dir, err := m.backupsDir()
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(dir, ".usage-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	src := filepath.Join(m.configDir(), usageDBName)
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: src}).EscapedPath()+"?_pragma=busy_timeout(5000)")
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, "VACUUM INTO ?", filepath.Join(tmp, usageDBName))
	if err = errors.Join(err, db.Close()); err != nil {
		return fmt.Errorf("copy the usage database: %w", err)
	}
	root, err := os.OpenRoot(tmp)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	return b.AddFile(ctx, backup.UAMTree+usageDBName, root, usageDBName)
}

// orgSettings are the SDD org file settings, by the kind a backup files
// them under.
func orgSettings(w *store.WebSettings) map[string]*string {
	return map[string]*string{
		spectools.OrgConstitution:      &w.SDDSpecKitConstitution,
		spectools.OrgExtensionCatalogs: &w.SDDSpecKitCatalogs,
		spectools.OrgOpenSpecConfig:    &w.SDDOpenSpecConfig,
	}
}

// localOrgFile is an org file setting's path on this machine, "" for an
// address or none.
func localOrgFile(source, home string) string {
	if rest, ok := strings.CutPrefix(source, "~/"); ok && home != "" {
		return filepath.Join(home, rest)
	}
	if filepath.IsAbs(source) {
		return filepath.Clean(source)
	}
	return ""
}

// addOrgFiles copies the SDD org files on this machine, up to
// maxOrgFileBytes each, as sdd-org/<kind>/<name>. One it cannot read is
// left out; a failed copy fails the backup, whose payload it cut short.
func addOrgFiles(ctx context.Context, b *backup.Builder, w store.WebSettings, home string) error {
	for kind, source := range orgSettings(&w) {
		path := localOrgFile(*source, home)
		if path == "" {
			continue
		}
		root, err := os.OpenRoot(filepath.Dir(path))
		if err != nil {
			log.Warn("SDD org file left out of the backup", "kind", kind, "error", err)
			continue
		}
		fi, err := root.Stat(filepath.Base(path))
		switch {
		case err != nil:
			log.Warn("SDD org file left out of the backup", "kind", kind, "error", err)
			err = nil
		case !fi.Mode().IsRegular() || fi.Size() > maxOrgFileBytes:
			log.Warn("SDD org file left out of the backup", "kind", kind, "size", fi.Size())
		default:
			err = b.AddFile(ctx, backup.UAMTree+sddOrgDir+"/"+kind+"/"+filepath.Base(path), root, filepath.Base(path))
		}
		_ = root.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// addSpecsRepos copies each Project's folder in its specs repo, with the
// setting on, as specs-repos/<project ID>/: regular files only, through an
// os.Root on that folder, without .git and links. A choice bounds refuses
// and a folder it cannot open are left out.
func addSpecsRepos(ctx context.Context, b *backup.Builder, cfg store.Config, bounds specsBounds) error {
	if !cfg.WebSettings.SDDSpecsRepo {
		return nil
	}
	for _, pid := range slices.Sorted(maps.Keys(cfg.WebProjects)) {
		p := cfg.WebProjects[pid]
		r := p.SpecsRepo
		if r == nil || p.Scratch || !validSpecsBackupID(pid) {
			continue
		}
		if err := bounds.check(*r, pid); err != nil {
			log.Warn("specs repo left out of the backup", "project", pid, "error", err)
			continue
		}
		repo, err := os.OpenRoot(r.Dir)
		if err != nil {
			log.Warn("specs repo left out of the backup", "project", pid, "error", err)
			continue
		}
		info, err := repo.Lstat(r.Folder)
		var root *os.Root
		if err == nil && info.IsDir() {
			root, err = repo.OpenRoot(r.Folder)
		}
		_ = repo.Close()
		if root == nil || err != nil {
			continue
		}
		err = b.AddTree(ctx, backup.UAMTree+specsReposDir+"/"+pid+"/", root, func(_ string, d fs.DirEntry) bool { return d.Name() == ".git" })
		_ = root.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// specsBackupID is a Project ID that can name its folder in a backup.
var specsBackupID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// validSpecsBackupID reports whether a Project ID can name its folder in a
// backup.
func validSpecsBackupID(id string) bool {
	return specsBackupID.MatchString(id)
}

// copilotLockFile reports the Copilot session files a backup leaves out:
// the CLI's live locks and index (backup.LockFile).
func copilotLockFile(_ string, d fs.DirEntry) bool { return backup.LockFile(d.Name()) }

// addCopilotSessions adds session-state/<convID> for each Thread's
// conversation, without lock files.
func (m *Manager) addCopilotSessions(ctx context.Context, b *backup.Builder, cfg store.Config) error {
	home, err := m.copilotHomeDir()
	if err != nil {
		return nil
	}
	state, err := os.OpenRoot(filepath.Join(home, "session-state"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = state.Close() }()
	seen := map[string]bool{}
	for _, rec := range cfg.Sessions {
		id := rec.ProviderSessionID
		if rec.Web == nil || seen[id] || !store.ValidProviderSessionID(id) {
			continue
		}
		seen[id] = true
		root, err := state.OpenRoot(id)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		err = b.AddTree(ctx, backup.CopilotTree+"session-state/"+id+"/", root, copilotLockFile)
		_ = root.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) copilotCLIVersion() string {
	m.cli.mu.Lock()
	defer m.cli.mu.Unlock()
	if st := m.cli.by["copilot"]; st != nil {
		return cmp.Or(st.Running, st.Installed)
	}
	return ""
}

// cleanRemote is a git remote URL without credentials, a trailing .git or
// slash, for the manifest and for comparing remotes.
func cleanRemote(remote string) string {
	remote = strings.TrimSpace(remote)
	if remote == "" {
		return ""
	}
	if u, err := url.Parse(remote); err == nil && u.Scheme != "" && u.Host != "" {
		u.User = nil
		remote = u.String()
	} else if at := strings.Index(remote, "@"); at >= 0 && strings.Contains(remote[at:], ":") {
		remote = remote[at+1:] // user@host:path keeps host:path
	}
	return strings.TrimSuffix(strings.TrimSuffix(remote, "/"), ".git")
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

// triesFileName is the file in the backups folder that keeps the tries
// left, so a restart does not reset them.
const triesFileName = "tries.json"

// triesKey names the keys and tokens an archive seals, whatever upload of
// it holds them: the SHA-256 of its secrets.enc.
func triesKey(a *backup.Archive) string {
	h := sha256.Sum256(a.Secrets)
	return hex.EncodeToString(h[:])
}

// triesLocked is the tries left by key, read from the backups folder the
// first time. A file it cannot read is an error, never a reset. The
// caller holds triesMu.
func (m *Manager) triesLocked() (map[string]int, error) {
	if m.backups.tries != nil {
		return m.backups.tries, nil
	}
	var tries map[string]int
	data, err := os.ReadFile(filepath.Join(m.configDir(), backup.DirName, triesFileName)) // #nosec G304 -- the service's own backups folder.
	if err == nil {
		err = json.Unmarshal(data, &tries)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("read the passphrase tries: %w", err)
	}
	if tries == nil {
		tries = map[string]int{}
	}
	m.backups.tries = tries
	return tries, nil
}

// saveTriesLocked keeps the tries left in the backups folder. The caller
// holds triesMu.
func (m *Manager) saveTriesLocked() error {
	dir, err := m.backupsDir()
	if err != nil {
		return err
	}
	data, err := json.Marshal(m.backups.tries)
	if err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(dir, triesFileName), "."+triesFileName+".tmp-*", data)
}

// triesLeftLocked is how many wrong passphrases the keys of key still
// take. The caller holds triesMu.
func (m *Manager) triesLeftLocked(key string) (int, error) {
	tries, err := m.triesLocked()
	if err != nil {
		return 0, err
	}
	if left, ok := tries[key]; ok {
		return left, nil
	}
	return backupTries, nil
}

// takeTry takes one try at key's passphrase, refused when none is left or
// the try cannot be kept.
func (m *Manager) takeTry(key string) error {
	m.backups.triesMu.Lock()
	defer m.backups.triesMu.Unlock()
	left, err := m.triesLeftLocked(key)
	switch {
	case err != nil:
		return err
	case left == 0:
		return &triesError{0}
	}
	m.backups.tries[key] = left - 1
	if err := m.saveTriesLocked(); err != nil {
		m.setTriesLocked(key, left)
		return err
	}
	return nil
}

// setTriesLocked sets the tries left for key; a full count needs no entry.
// The caller holds triesMu.
func (m *Manager) setTriesLocked(key string, left int) {
	if left >= backupTries {
		delete(m.backups.tries, key)
	} else {
		m.backups.tries[key] = left
	}
}

// giveTry gives back a try that did not meet a wrong passphrase.
func (m *Manager) giveTry(key string) {
	m.backups.triesMu.Lock()
	defer m.backups.triesMu.Unlock()
	// takeTry read the tries, so this read cannot fail.
	left, _ := m.triesLeftLocked(key)
	m.setTriesLocked(key, left+1)
	if err := m.saveTriesLocked(); err != nil {
		log.Warn("save the passphrase tries failed", "error", err)
	}
}

// unlockSecrets opens a's secrets with passphrase. A try is taken before
// the key is derived, so attempts at once cannot pass the limit, and given
// back unless the passphrase was wrong.
func (m *Manager) unlockSecrets(a *backup.Archive, passphrase string) ([]byte, error) {
	key := triesKey(a)
	if err := m.takeTry(key); err != nil {
		return nil, err
	}
	plain, err := a.OpenSecrets(passphrase)
	if errors.Is(err, backup.ErrWrongPassphrase) {
		m.backups.triesMu.Lock()
		defer m.backups.triesMu.Unlock()
		left, _ := m.triesLeftLocked(key)
		return nil, &triesError{left}
	}
	m.giveTry(key)
	return plain, err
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
