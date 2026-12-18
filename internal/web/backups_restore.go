package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"golang.org/x/mod/semver"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Preview secrets states besides the manifest's none and encrypted.
const (
	secretsUnlocked = "unlocked"
	secretsWrong    = "wrong_passphrase"
	remapSkip       = "skip"
)

// BackupPreview is POST /api/backups/{id}/preview.
type BackupPreview struct {
	// Kind is the backup's kind: an automatic one restores without a remap.
	Kind        string              `json:"kind"`
	Manifest    BackupSummary       `json:"manifest"`
	Counts      backup.Counts       `json:"counts"`
	Versions    BackupVersions      `json:"versions"`
	Projects    []BackupProject     `json:"projects"`
	Secrets     string              `json:"secrets"`
	TriesLeft   int                 `json:"tries_left"`
	BackupFirst BackupFirst         `json:"backup_first"`
	SignInAfter []BackupSignInAfter `json:"sign_in_after"`
}

// BackupSummary is the manifest without its entry list.
type BackupSummary struct {
	MadeAt            time.Time      `json:"made_at"`
	UAMVersion        string         `json:"uam_version"`
	CopilotCLIVersion string         `json:"copilot_cli_version"`
	Machine           backup.Machine `json:"machine"`
	Secrets           string         `json:"secrets"`
	UsageDetail       bool           `json:"usage_detail"`
	Size              int64          `json:"size"`
}

// BackupVersions compares the versions a backup was made with to this
// machine's.
type BackupVersions struct {
	UAM struct {
		Backup string `json:"backup"`
		Here   string `json:"here"`
		// OK is false when the backup's data is newer than this UAM reads.
		OK bool `json:"ok"`
	} `json:"uam"`
	CopilotCLI struct {
		Backup        string `json:"backup"`
		Here          string `json:"here"`
		NewerInBackup bool   `json:"newer_in_backup"`
	} `json:"copilot_cli"`
}

// BackupProject is a Project of the backup and where it could go here.
type BackupProject struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Dir        string            `json:"dir"`
	Found      bool              `json:"found"`
	Suggestion *BackupSuggestion `json:"suggestion,omitempty"`
}

// BackupSuggestion is a folder here that looks like a moved Project's.
type BackupSuggestion struct {
	Dir        string `json:"dir"`
	SameRemote bool   `json:"same_remote"`
}

// BackupFirst is what the automatic backup before a restore keeps.
type BackupFirst struct {
	Projects int    `json:"projects"`
	Threads  int    `json:"threads"`
	Path     string `json:"path"`
}

// BackupSignInAfter is a sign-in a restore does not carry.
type BackupSignInAfter struct {
	What string `json:"what"`
	Why  string `json:"why"`
}

// PreviewRequest is POST /api/backups/{id}/preview.
type PreviewRequest struct {
	Passphrase string `json:"passphrase,omitempty"`
}

// RestoreRequest is POST /api/backups/{id}/restore.
type RestoreRequest struct {
	Remap          map[string]string `json:"remap"`
	Passphrase     string            `json:"passphrase,omitempty"`
	WithoutSecrets bool              `json:"without_secrets,omitempty"`
}

// PreviewBackup checks backup id whole and says what a restore would do.
func (m *Manager) PreviewBackup(ctx context.Context, id string, req PreviewRequest, version string) (BackupPreview, error) {
	path, kind, err := m.backupPath(id)
	if err != nil {
		return BackupPreview{}, err
	}
	a, err := readBackup(ctx, path)
	if err != nil {
		return BackupPreview{}, err
	}
	man := a.Manifest
	p := BackupPreview{
		Kind: kind, Counts: man.Counts, Secrets: man.Secrets, Projects: []BackupProject{},
		Manifest: BackupSummary{MadeAt: man.MadeAt, UAMVersion: man.UAMVersion, CopilotCLIVersion: man.CopilotCLIVersion, Machine: man.Machine, Secrets: man.Secrets, UsageDetail: man.UsageDetail, Size: fileSize(path)},
	}
	p.Versions.UAM.Backup, p.Versions.UAM.Here, p.Versions.UAM.OK = man.UAMVersion, version, man.SchemaVersion <= store.CurrentSchemaVersion
	here := m.copilotCLIVersion()
	p.Versions.CopilotCLI.Backup, p.Versions.CopilotCLI.Here = man.CopilotCLIVersion, here
	p.Versions.CopilotCLI.NewerInBackup = newerVersion(man.CopilotCLIVersion, here)
	if man.Secrets == backup.SecretsEncrypted && req.Passphrase != "" {
		if _, err := m.unlockSecrets(id, a, req.Passphrase); err == nil {
			p.Secrets = secretsUnlocked
		} else if !errors.As(err, new(*triesError)) {
			return BackupPreview{}, err
		} else {
			p.Secrets = secretsWrong
		}
	}
	m.mu.Lock()
	p.TriesLeft = m.triesLeftLocked(id)
	m.mu.Unlock()
	if kind == backup.KindExport {
		home, _ := m.userHomeDir()
		for _, bp := range man.Projects {
			pp := BackupProject{ID: bp.ID, Name: bp.Name, Dir: bp.Dir, Found: isDir(bp.Dir)}
			if !pp.Found {
				pp.Suggestion = m.suggestFolder(ctx, bp, man.Machine.Home, home, m.Settings().DefaultProjectDir)
			}
			p.Projects = append(p.Projects, pp)
		}
	}
	cfg, err := m.store.Load()
	if err != nil {
		return BackupPreview{}, err
	}
	now := configCounts(cfg)
	dir, _ := m.backupsDir()
	p.BackupFirst = BackupFirst{Projects: now.Projects, Threads: now.Threads, Path: dir}
	p.SignInAfter = signInAfter(kind, p.Secrets)
	return p, nil
}

func newerVersion(backupVersion, here string) bool {
	b, h := "v"+strings.TrimPrefix(backupVersion, "v"), "v"+strings.TrimPrefix(here, "v")
	return semver.IsValid(b) && semver.IsValid(h) && semver.Compare(b, h) > 0
}

func signInAfter(kind, secrets string) []BackupSignInAfter {
	out := []BackupSignInAfter{
		{What: "GitHub Copilot", Why: "Copilot's sign-in stays on the machine it was made on."},
		{What: "MCP servers that sign in", Why: "Their sign-ins stay on the machine they were made on."},
	}
	if kind == backup.KindExport && secrets != secretsUnlocked {
		out = append(out, BackupSignInAfter{What: "Custom model keys and GitLab tokens", Why: "The backup does not carry them unless you unlock them; enter them again in Settings."})
	}
	return out
}

// suggestFolder looks for a moved Project here: its path with this home in
// place of the old one, then a folder of the same name under the default
// Project folder or home with the same git remote.
func (m *Manager) suggestFolder(ctx context.Context, p backup.Project, oldHome, home, defaultDir string) *BackupSuggestion {
	sameRemote := func(dir string) bool {
		if p.GitRemote == "" {
			return false
		}
		remote, ok := originRemoteURL(ctx, dir)
		return ok && cleanRemote(remote) == p.GitRemote
	}
	var swapped string
	if rest, ok := strings.CutPrefix(p.Dir, oldHome+string(filepath.Separator)); ok && oldHome != "" && home != "" {
		if cand := filepath.Join(home, rest); isDir(cand) {
			if sameRemote(cand) {
				return &BackupSuggestion{Dir: cand, SameRemote: true}
			}
			swapped = cand
		}
	}
	if p.GitRemote != "" {
		base := filepath.Base(p.Dir)
		repo := strings.TrimSuffix(filepath.Base(p.GitRemote), ".git")
		scanned := 0
		for _, root := range []string{defaultDir, home} {
			if root == "" || !filepath.IsAbs(root) {
				continue
			}
			for _, name := range []string{base, repo} {
				cand := filepath.Join(root, name)
				if scanned >= maxRemoteScan || cand == swapped || !isDir(cand) {
					continue
				}
				scanned++
				if sameRemote(cand) {
					return &BackupSuggestion{Dir: cand, SameRemote: true}
				}
			}
		}
	}
	if swapped != "" {
		return &BackupSuggestion{Dir: swapped}
	}
	return nil
}

// StartRestore checks req against backup id and starts the restore in the
// background: an automatic backup of the current data, the backup staged
// with its remap and keys, then a restart that applies it.
func (m *Manager) StartRestore(ctx context.Context, id string, req RestoreRequest, version string) error {
	path, kind, err := m.backupPath(id)
	if err != nil {
		return err
	}
	if m.binary == nil {
		return newError(http.StatusConflict, "this service cannot restart itself, which a restore needs")
	}
	m.mu.Lock()
	busy := m.refuseBusyLocked()
	m.mu.Unlock()
	if busy != nil {
		return busy
	}
	a, err := readBackup(ctx, path)
	if err != nil {
		return err
	}
	man := a.Manifest
	if man.SchemaVersion > store.CurrentSchemaVersion {
		return newError(http.StatusConflict, "a newer UAM made this backup; update UAM first")
	}
	var dirs map[string]string
	var secrets *backupSecrets
	if kind == backup.KindExport {
		if dirs, err = checkRemap(man, req.Remap); err != nil {
			return err
		}
		if secrets, err = m.restoreSecrets(id, a, req); err != nil {
			return err
		}
	}
	jobCtx, err := m.startBackupJob(id, kindRestore)
	if err != nil {
		return err
	}
	go func() {
		defer log.Recover("restore", &m.mu)
		err := m.restore(jobCtx, id, path, kind, a, dirs, secrets, version)
		m.endBackupJob(id, err)
	}()
	return nil
}

// checkRemap returns each Project's folder here, by ID: the one req names,
// "skip", or its own folder when that exists here.
func checkRemap(man backup.Manifest, remap map[string]string) (map[string]string, error) {
	dirs := map[string]string{}
	known := map[string]backup.Project{}
	for _, p := range man.Projects {
		known[p.ID] = p
	}
	for pid := range remap {
		if _, ok := known[pid]; !ok {
			return nil, newError(http.StatusBadRequest, "the backup has no Project %q", pid)
		}
	}
	for _, p := range man.Projects {
		dir, ok := remap[p.ID]
		switch {
		case !ok || dir == "":
			if !isDir(p.Dir) {
				return nil, newError(http.StatusBadRequest, "choose a folder for Project %s, or skip it", p.Name)
			}
			dir = p.Dir
		case dir == remapSkip:
		case !filepath.IsAbs(dir) || !isDir(dir):
			return nil, newError(http.StatusBadRequest, "the folder for Project %s must be an existing absolute folder", p.Name)
		default:
			dir = filepath.Clean(dir)
		}
		for other, used := range dirs {
			if dir != remapSkip && used == dir {
				return nil, newError(http.StatusBadRequest, "Projects %s and %s cannot share the folder %s", known[other].Name, p.Name, dir)
			}
		}
		dirs[p.ID] = dir
	}
	return dirs, nil
}

// restoreSecrets opens the keys and tokens req asks for: nil without
// them.
func (m *Manager) restoreSecrets(id string, a *backup.Archive, req RestoreRequest) (*backupSecrets, error) {
	switch {
	case a.Manifest.Secrets != backup.SecretsEncrypted:
		if req.Passphrase != "" {
			return nil, newError(http.StatusBadRequest, "the backup holds no keys or tokens to unlock")
		}
		return nil, nil
	case req.WithoutSecrets:
		return nil, nil
	case req.Passphrase == "":
		m.mu.Lock()
		left := m.triesLeftLocked(id)
		m.mu.Unlock()
		if left == 0 {
			return nil, &triesError{0}
		}
		return nil, newError(http.StatusBadRequest, "enter the passphrase, or import without keys and tokens")
	}
	plain, err := m.unlockSecrets(id, a, req.Passphrase)
	if err != nil {
		return nil, err
	}
	var s backupSecrets
	if err := json.Unmarshal(plain, &s); err != nil {
		return nil, fmt.Errorf("read the keys and tokens: %w", err)
	}
	return &s, nil
}

// stagingDir is where a restore is staged.
func (m *Manager) stagingDir() string {
	return filepath.Join(m.configDir(), backup.DirName, backup.StagingName)
}

// restore makes the automatic backup, stages backup id and restarts.
func (m *Manager) restore(ctx context.Context, id, path, kind string, a *backup.Archive, dirs map[string]string, secrets *backupSecrets, version string) (err error) {
	staging := m.stagingDir()
	defer func() {
		if err != nil {
			_ = os.RemoveAll(staging)
		}
	}()
	automatic := backup.NewID(backup.KindAutomatic, m.now())
	if err := m.makeBackup(ctx, id, automatic, backupOptions{kind: backup.KindAutomatic, usageDetail: a.Manifest.UsageDetail, version: version}); err != nil {
		return fmt.Errorf("make the automatic backup first: %w", err)
	}
	var total int64
	for _, e := range a.Manifest.Entries {
		total += e.Size
	}
	m.setBackupPhase(id, backupVerify, total)
	root, err := extractStaging(ctx, staging, path, m.backupProgress(id))
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	m.setBackupPhase(id, backupStage, 0)
	plan := backup.Plan{Replace: slices.Clone(restoredData), Counts: a.Manifest.Counts}
	if a.Manifest.UsageDetail {
		plan.Replace = append(plan.Replace, usageDBName)
	}
	if kind == backup.KindExport {
		if err := m.stageExport(root, a.Manifest, dirs, secrets); err != nil {
			return err
		}
		// A key file only an export with keys stages; without one, this
		// machine's stays for its automatic backups.
		if _, err := root.Lstat(filepath.Join("uam", keyFileName)); err == nil {
			plan.Replace = append(plan.Replace, keyFileName)
		}
	}
	for _, name := range plan.Replace {
		if _, err := root.Lstat(filepath.Join("uam", name)); err == nil {
			plan.Included = append(plan.Included, name)
		}
	}
	if err := backup.WritePlan(staging, plan); err != nil {
		return err
	}
	if dir, err := m.backupsDir(); err == nil {
		if err := backup.Prune(dir, backup.KindAutomatic, backup.Keep); err != nil {
			log.Warn("prune backups failed", "error", err)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	m.setBackupPhase(id, backupRestart, 0)
	if _, err := m.RequestRestart(ctx, true); err != nil {
		return fmt.Errorf("restart UAM: %w", err)
	}
	log.Info("restore staged; UAM restarts onto it", "backup", id)
	return nil
}

// extractStaging checks the backup at path again and writes it into a new
// staging folder.
func extractStaging(ctx context.Context, staging, path string, progress func(int64)) (*os.Root, error) {
	if err := errors.Join(os.RemoveAll(staging), os.MkdirAll(staging, 0o700)); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(staging)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path) // #nosec G304 -- a backup file under the service's own backups folder, by a checked ID.
	if err == nil {
		_, err = backup.Read(ctx, f, root, progress)
		err = errors.Join(err, f.Close())
	}
	if err != nil {
		_ = root.Close()
		return nil, err
	}
	return root, nil
}

// keyFileName is the store's key file (store's customKeyFileName).
const keyFileName = "byom.key"

// stageExport prepares an export's staged data for this machine: the
// store with the remap and the keys, sealed with this machine's key file
// (one is made when it has none), each moved session's cwd, and the MCP
// configuration.
func (m *Manager) stageExport(root *os.Root, man backup.Manifest, dirs map[string]string, secrets *backupSecrets) error {
	name := filepath.Join("uam", "sessions.json")
	data, err := root.ReadFile(name)
	var cfg store.Config
	if err == nil {
		err = cfg.UnmarshalJSON(data)
	}
	if err != nil {
		return fmt.Errorf("read the backup's sessions.json: %w", err)
	}
	keepSealed(&cfg.WebSettings)
	home, _ := m.userHomeDir()
	moved := remapConfig(&cfg, man, dirs, m.configDir(), home, m.now().UTC())
	repointOrgFiles(&cfg.WebSettings, root, m.configDir())
	if secrets != nil {
		applySecrets(&cfg.WebSettings, *secrets)
		key, err := os.ReadFile(filepath.Join(m.configDir(), keyFileName)) // #nosec G304 -- the store's own key file.
		if err == nil {
			err = root.WriteFile(filepath.Join("uam", keyFileName), key, 0o600)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if secrets.MCPConfig != "" {
			err = errors.Join(root.MkdirAll("copilot", 0o700), root.WriteFile(filepath.Join("copilot", "mcp-config.json"), []byte(secrets.MCPConfig), 0o600))
			if err != nil {
				return err
			}
		}
	}
	st, err := store.Open(filepath.Join(root.Name(), name))
	if err == nil {
		err = errors.Join(root.Remove(name), st.Update(func(c *store.Config) error { *c = cfg; return nil }))
	}
	if err != nil {
		return fmt.Errorf("stage the restored data: %w", err)
	}
	for conv, dir := range moved {
		ws := filepath.Join("copilot", "session-state", conv, "workspace.yaml")
		data, err := root.ReadFile(ws)
		if next, ok := backup.RewriteCwd(data, dir); err == nil && ok {
			if err := root.WriteFile(ws, next, 0o600); err != nil {
				return err
			}
		}
	}
	return nil
}

// remapConfig points cfg's Projects and Threads at their folders here and
// archives the Threads of a skipped Project. It returns the new working
// directory of each moved conversation.
func remapConfig(cfg *store.Config, man backup.Manifest, dirs map[string]string, configDir, home string, now time.Time) map[string]string {
	type move struct{ from, to string }
	moves := map[string]move{}
	skipped := map[string]bool{}
	for pid, p := range cfg.WebProjects {
		to := dirs[pid]
		switch {
		case p.Scratch:
			to = filepath.Join(configDir, "scratch")
		case to == remapSkip:
			skipped[pid] = true
			continue
		case to == "":
			continue
		}
		if to != p.Dir {
			moves[pid] = move{p.Dir, to}
			p.Dir = to
			cfg.WebProjects[pid] = p
		}
	}
	under := func(path, dir string) (string, bool) {
		if path == dir {
			return "", true
		}
		rest, ok := strings.CutPrefix(path, dir+string(filepath.Separator))
		return rest, ok
	}
	moved := map[string]string{}
	for key, rec := range cfg.Sessions {
		if rec.Web == nil {
			continue
		}
		pid := rec.Web.ProjectID
		if skipped[pid] {
			if rec.Web.Stage != StageArchived {
				rec.Web.Stage, rec.Web.ArchivedAt = StageArchived, now
			}
			cfg.Sessions[key] = rec
			continue
		}
		mv, ok := moves[pid]
		if !ok {
			continue
		}
		if rest, ok := under(rec.Workdir, mv.from); ok {
			rec.Workdir = filepath.Join(mv.to, rest)
		} else {
			// A worktree on the old machine: the Thread works in its
			// Project's folder now, on the same branch name.
			rec.Workdir = mv.to
			if rec.Web.Place != nil {
				place := *rec.Web.Place
				place.Worktree = ""
				rec.Web.Place = &place
			}
		}
		cfg.Sessions[key] = rec
		if rec.ProviderSessionID != "" {
			moved[rec.ProviderSessionID] = rec.Workdir
		}
	}
	if len(cfg.WebBranches) > 0 {
		branches := map[string][]string{}
		for gitDir, names := range cfg.WebBranches {
			for _, mv := range moves {
				if rest, ok := under(gitDir, mv.from); ok {
					gitDir = filepath.Join(mv.to, rest)
					break
				}
			}
			branches[gitDir] = names
		}
		cfg.WebBranches = branches
	}
	w := &cfg.WebSettings
	if rest, ok := under(w.DefaultProjectDir, man.Machine.Home); ok && man.Machine.Home != "" && home != "" {
		w.DefaultProjectDir = filepath.Join(home, rest)
	}
	if w.DefaultProjectDir != "" && !isDir(w.DefaultProjectDir) {
		w.DefaultProjectDir = ""
	}
	w.WorktreesDir, w.WorktreeRoots = "", nil
	return moved
}

// repointOrgFiles points the SDD org file settings at the copies a backup
// staged under sdd-org/<kind>/; a setting whose file it left out is kept.
func repointOrgFiles(w *store.WebSettings, root *os.Root, configDir string) {
	for kind, source := range orgSettings(w) {
		if *source == "" || strings.HasPrefix(*source, "https://") {
			continue
		}
		entries, err := fs.ReadDir(root.FS(), filepath.ToSlash(filepath.Join("uam", sddOrgDir, kind)))
		if err != nil || len(entries) != 1 {
			continue
		}
		*source = filepath.Join(configDir, sddOrgDir, kind, entries[0].Name())
	}
}

// keepSealed marks the sealed values a backup carries, such as the ones an
// export without keys left (strippedSecret), as sealed, so the staged
// store writes them as they are instead of sealing them again; the store
// then asks for those keys again.
func keepSealed(w *store.WebSettings) {
	for i := range w.CustomModels {
		c := &w.CustomModels[i]
		if strings.HasPrefix(c.APIKey, strippedSecret) {
			c.SealedKey, c.APIKey = c.APIKey, ""
		}
	}
	for i := range w.GitLabHosts {
		h := &w.GitLabHosts[i]
		if strings.HasPrefix(h.Token, strippedSecret) {
			h.SealedToken, h.Token = h.Token, ""
		}
	}
}

// applySecrets puts the unlocked keys and tokens back in w.
func applySecrets(w *store.WebSettings, s backupSecrets) {
	for i := range w.CustomModels {
		c := &w.CustomModels[i]
		if key, ok := s.CustomModelKeys[c.Name+"/"+c.ModelID]; ok {
			c.APIKey = key
		}
	}
	for i := range w.GitLabHosts {
		h := &w.GitLabHosts[i]
		if token, ok := s.GitLabTokens[h.Host]; ok {
			h.Token = token
		}
	}
}

func (s *Server) handlePreviewBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	var req PreviewRequest
	if !decodeOptionalBody(w, r, &req) {
		return
	}
	p, err := s.m.PreviewBackup(r.Context(), r.PathValue("id"), req, s.version)
	if err != nil {
		writeBackupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleRestoreBackup(w http.ResponseWriter, r *http.Request) {
	if s.backupsOff(w) {
		return
	}
	var req RestoreRequest
	if !decodeOptionalBody(w, r, &req) {
		return
	}
	if err := s.m.StartRestore(r.Context(), r.PathValue("id"), req, s.version); err != nil {
		writeBackupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"id": r.PathValue("id")})
}

// applyStagedRestore applies a restore staged before the last restart, as
// the service starts and before the store at storePath opens. A failure is
// logged and the staging kept, so the next start tries again; the
// automatic backup made before it still holds the earlier data.
func applyStagedRestore(storePath string) {
	copilotHome, err := (&Manager{}).copilotHomeDir()
	if err != nil {
		log.Warn("restore leaves the Copilot sessions out", "error", err)
		copilotHome = ""
	}
	applied, err := backup.ApplyStaged(filepath.Dir(storePath), copilotHome)
	switch {
	case err != nil:
		log.Error("apply the staged restore failed", "error", err)
	case applied:
		log.Info("applied the staged restore")
	}
}
