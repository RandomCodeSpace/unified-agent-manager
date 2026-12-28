package web

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"

	_ "modernc.org/sqlite" // The "sqlite" driver, pure Go.
)

// maxMCPConfigBytes caps the Copilot MCP configuration a backup seals.
const maxMCPConfigBytes = 1 << 20

// backupSecrets is what secrets.enc holds.
type backupSecrets struct {
	// CustomModelKeys is by name/model_id.
	CustomModelKeys map[string]string `json:"custom_model_keys,omitempty"`
	// GitLabTokens is by host.
	GitLabTokens map[string]string `json:"gitlab_tokens,omitempty"`
	// AlertURL is the address alerts go to.
	AlertURL string `json:"alert_url,omitempty"`
	// ComputerKey is the key of the owner's Windows computer.
	ComputerKey string `json:"computer_key,omitempty"`
	// MCPConfig is the Copilot CLI's mcp-config.json, whose env and header
	// values hold keys.
	MCPConfig string `json:"mcp_config,omitempty"`
}

// strippedSecret is what an export without keys keeps of a saved key: a
// sealed value no key opens, so the store keeps the model and asks for the
// key again instead of dropping it.
const strippedSecret = "enc1:"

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

	sessions, secrets, err := m.backupSessions(cfg, opts)
	if err != nil {
		return backup.Manifest{}, nil, err
	}
	trees := []string{agentapi.UploadsDir, "scratch", charts.Dir}
	steps := []func() error{
		func() error {
			return b.Add(ctx, backup.UAMTree+"sessions.json", int64(len(sessions)), strings.NewReader(string(sessions)))
		},
		func() error {
			r := m.store.Records()
			if r == nil {
				return addConfigFile(ctx, b, configRoot, usageJSONName)
			}
			add := func(name string, data []byte) error {
				return b.Add(ctx, backup.UAMTree+name, int64(len(data)), bytes.NewReader(data))
			}
			data, err := r.Read(m.tokenLedgerPath())
			if err == nil {
				if err = add(usageJSONName, data); err != nil {
					return err
				}
			} else if !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			for _, tree := range []string{agentapi.UploadsDir, charts.Dir} {
				if err = r.Walk(tree, add); err != nil {
					return err
				}
			}
			return nil
		},
		func() error {
			if !opts.usageDetail {
				return nil
			}
			return m.addUsageDetail(ctx, b, configRoot)
		},
		func() error { return m.addCopilotSessions(ctx, b, cfg) },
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
func (m *Manager) backupSessions(cfg store.Config, opts backupOptions) (sessions, secrets []byte, err error) {
	if opts.kind == backup.KindAutomatic {
		sessions, err = m.store.Snapshot()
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
	if c := &w.Computer; c.Key != "" || c.SealedKey != "" {
		plain.ComputerKey = c.Key
		c.Key, c.SealedKey = strippedSecret, ""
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
	prefix := backup.UAMTree + tree + "/"
	// The record in the database counts, not a file that somebody put back
	// under its old name.
	return b.AddTree(ctx, prefix, root, func(rel string, _ fs.DirEntry) bool { return b.Has(prefix + rel) })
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
