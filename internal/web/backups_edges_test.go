package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// putBackup writes an archive of files as a backup of kind in e's folder.
func (e *backupEnv) putBackup(t *testing.T, kind string, man backup.Manifest, files map[string]string) string {
	t.Helper()
	return e.putBackupAt(t, kind, time.Now(), man, files)
}

// putBackupAt is putBackup arriving at at.
func (e *backupEnv) putBackupAt(t *testing.T, kind string, at time.Time, man backup.Manifest, files map[string]string) string {
	t.Helper()
	dir, err := e.m.backupsDir()
	noErr(t, err)
	b, err := backup.NewBuilder(dir)
	noErr(t, err)
	defer b.Close()
	for name, body := range files {
		noErr(t, b.Add(context.Background(), name, int64(len(body)), strings.NewReader(body)))
	}
	id := backup.NewID(kind, at)
	f, err := os.Create(filepath.Join(dir, id+backup.Ext))
	noErr(t, err)
	noErr(t, b.Finish(context.Background(), f, &man, nil, ""))
	noErr(t, f.Close())
	return id
}

func TestRemapConfigMovesWorktreesScratchAndBranches(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	settled := now.Add(-time.Hour)
	cfg := store.Config{
		WebProjects: map[string]store.WebProject{
			"p1": {ID: "p1", Dir: "/old/home/repo"},
			"p2": {ID: "p2", Dir: "/old/home/other"},
			"ns": {ID: "ns", Dir: "/old/config/scratch", Scratch: true},
		},
		Sessions: map[string]store.SessionRecord{
			"a": {ID: "a", Workdir: "/old/home/repo/sub", ProviderSessionID: "ca", Web: &store.WebState{ProjectID: "p1"}},
			"w": {ID: "w", Workdir: "/old/wt/repo-feature", ProviderSessionID: "cw", Web: &store.WebState{ProjectID: "p1", Place: &store.WebPlace{Mode: "worktree", Branch: "uam/feature", Worktree: "/old/wt/repo-feature"}}},
			"s": {ID: "s", Workdir: "/old/config/scratch/thread-s", Web: &store.WebState{ProjectID: "ns"}},
			"k": {ID: "k", Workdir: "/old/home/other", Web: &store.WebState{ProjectID: "p2"}},
			"z": {ID: "z", Workdir: "/old/home/other", Web: &store.WebState{ProjectID: "p2", Stage: StageArchived, ArchivedAt: settled}},
			"t": {ID: "t", Workdir: "/somewhere"},
		},
		WebBranches: map[string][]string{"/old/home/repo/.git": {"uam/feature"}, "/elsewhere/.git": {"x"}},
		WebSettings: store.WebSettings{DefaultProjectDir: "/old/home/code", WorktreesDir: "/old/wt", WorktreeRoots: []string{"/old/wt"}},
	}
	newRepo, home := t.TempDir(), t.TempDir()
	noErr(t, os.Mkdir(filepath.Join(home, "code"), 0o700))
	remapConfig(&cfg, backup.Manifest{Machine: backup.Machine{Home: "/old/home"}}, map[string]string{"p1": newRepo, "p2": remapSkip}, "/new/config", home, now)
	got := func(key string) store.SessionRecord { return cfg.Sessions[key] }
	if got("a").Workdir != filepath.Join(newRepo, "sub") {
		t.Errorf("a = %s", got("a").Workdir)
	}
	if w := got("w"); w.Workdir != newRepo || w.Web.Place.Worktree != "" || w.Web.Place.Branch != "uam/feature" {
		t.Errorf("worktree thread = %s %+v", w.Workdir, w.Web.Place)
	}
	if got("s").Workdir != "/new/config/scratch/thread-s" || cfg.WebProjects["ns"].Dir != "/new/config/scratch" {
		t.Errorf("scratch = %s %s", got("s").Workdir, cfg.WebProjects["ns"].Dir)
	}
	if k := got("k"); k.Web.Stage != StageArchived || !k.Web.ArchivedAt.Equal(now) || k.Workdir != "/old/home/other" {
		t.Errorf("skipped = %+v", k.Web)
	}
	if z := got("z"); !z.Web.ArchivedAt.Equal(settled) {
		t.Errorf("already archived = %+v", z.Web)
	}
	if _, ok := cfg.WebBranches[filepath.Join(newRepo, ".git")]; !ok || len(cfg.WebBranches["/elsewhere/.git"]) != 1 {
		t.Errorf("branches = %v", cfg.WebBranches)
	}
	if w := cfg.WebSettings; w.DefaultProjectDir != filepath.Join(home, "code") || w.WorktreesDir != "" || w.WorktreeRoots != nil {
		t.Errorf("settings = %+v", w)
	}
	cfg.WebSettings.DefaultProjectDir = "/old/home/gone"
	remapConfig(&cfg, backup.Manifest{Machine: backup.Machine{Home: "/old/home"}}, nil, "/new/config", home, now)
	if cfg.WebSettings.DefaultProjectDir != "" {
		t.Errorf("missing default folder kept: %q", cfg.WebSettings.DefaultProjectDir)
	}
}

func TestSuggestFolderMatchesTheGitRemote(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	remote := "https://example.invalid/org/repo.git"
	clone := filepath.Join(e.home, "work", "repo")
	noErr(t, os.MkdirAll(clone, 0o700))
	glabTestGit(t, clone, "init", "-q")
	glabTestGit(t, clone, "remote", "add", "origin", remote)
	p := backup.Project{Dir: "/old/home/src/repo", GitRemote: cleanRemote(remote)}
	got := e.m.suggestFolder(context.Background(), p, "/old/home", e.home, filepath.Join(e.home, "work"))
	if got == nil || got.Dir != clone || !got.SameRemote {
		t.Fatalf("remote suggestion = %+v", got)
	}
	// The same remote at the home-swapped path wins at once.
	swapped := filepath.Join(e.home, "src", "repo")
	noErr(t, os.MkdirAll(swapped, 0o700))
	glabTestGit(t, swapped, "init", "-q")
	glabTestGit(t, swapped, "remote", "add", "origin", "https://user:pw@example.invalid/org/repo")
	if got := e.m.suggestFolder(context.Background(), p, "/old/home", e.home, ""); got == nil || got.Dir != swapped || !got.SameRemote {
		t.Fatalf("swapped suggestion = %+v", got)
	}
	if got := e.m.suggestFolder(context.Background(), backup.Project{Dir: "/old/home/none/zzz", GitRemote: "https://example.invalid/x/zzz"}, "/old/home", e.home, "relative"); got != nil {
		t.Fatalf("suggestion for a missing clone = %+v", got)
	}
	for in, want := range map[string]string{"": "", "git@example.invalid:org/repo.git": "example.invalid:org/repo", "/srv/repo/": "/srv/repo"} {
		if got := cleanRemote(in); got != want {
			t.Errorf("cleanRemote(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestVersionsAndSignIns(t *testing.T) {
	t.Parallel()
	if !newerVersion("1.0.130", "v1.0.128") || newerVersion("1.0.128", "1.0.128") || newerVersion("", "1.0.1") || newerVersion("x", "1.0.1") {
		t.Fatal("newerVersion")
	}
	if n := len(signInAfter(backup.KindExport, secretsUnlocked)); n != 2 {
		t.Fatalf("unlocked sign-ins = %d", n)
	}
	if n := len(signInAfter(backup.KindExport, backup.SecretsNone)); n != 3 {
		t.Fatalf("export sign-ins = %d", n)
	}
	if n := len(signInAfter(backup.KindAutomatic, backup.SecretsNone)); n != 2 {
		t.Fatalf("automatic sign-ins = %d", n)
	}
}

func TestBackupRequestsAreChecked(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	missing := backup.NewID(backup.KindExport, time.Now())
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups", `{"passphrase":"   "}`, e.auth)
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups", `{"usage_detail":1}`, e.auth)
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+missing+"/preview", `[`, e.auth)
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+missing+"/restore", `[`, e.auth)
	e.ts.want(t, http.StatusNotFound, http.MethodPost, "/api/backups/"+missing+"/preview", `{}`, e.auth)
	e.ts.want(t, http.StatusNotFound, http.MethodPost, "/api/backups/"+missing+"/restore", `{}`, e.auth)
	e.ts.want(t, http.StatusNotFound, http.MethodGet, "/api/backups/"+missing+"/download", "", e.auth)

	// A file that is no backup cannot be previewed, downloaded or restored.
	broken := backup.NewID(backup.KindExport, time.Now())
	writeBackupFile(t, filepath.Join(e.config, backup.DirName, broken+backup.Ext), "broken")
	e.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+broken+"/preview", `{}`, e.auth)
	e.ts.want(t, http.StatusUnprocessableEntity, http.MethodGet, "/api/backups/"+broken+"/download", "", e.auth)
	e.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+broken+"/restore", `{}`, e.auth)

	// A backup a newer UAM made is refused.
	newer := e.putBackup(t, backup.KindExport, backup.Manifest{SchemaVersion: store.CurrentSchemaVersion + 1}, map[string]string{"uam/sessions.json": "{}"})
	var p BackupPreview
	w := e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+newer+"/preview", `{}`, e.auth)
	noErr(t, json.Unmarshal(w.Body.Bytes(), &p))
	if p.Versions.UAM.OK {
		t.Fatal("a newer backup previews as restorable")
	}
	e.ts.want(t, http.StatusConflict, http.MethodPost, "/api/backups/"+newer+"/restore", `{}`, e.auth)

	// A backup in use cannot be deleted.
	e.m.mu.Lock()
	e.m.backups.running = &BackupRunning{ID: newer, Kind: kindRestore, Phase: backupVerify}
	e.m.mu.Unlock()
	e.ts.want(t, http.StatusConflict, http.MethodDelete, "/api/backups/"+newer, "", e.auth)
	e.m.mu.Lock()
	e.m.backups.running = nil
	e.m.mu.Unlock()

	// Without a binary to restart onto, nothing restores. A Manager never
	// started has none, and no goroutine reads it.
	bare := NewManager(e.m.store, nil)
	if err := bare.StartRestore(context.Background(), newer, RestoreRequest{}, "v1.0.0"); statusOf(err) != http.StatusConflict {
		t.Fatalf("restore without a binary = %v", err)
	}
}

func TestFailedAndCancelledJobs(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	e.addThreads(t)
	// An unreadable session folder fails the export, which says why.
	locked := filepath.Join(e.copilot, "session-state", e.conv, "files")
	noErr(t, os.MkdirAll(locked, 0o700))
	noErr(t, os.Chmod(locked, 0))
	t.Cleanup(func() { _ = os.Chmod(locked, 0o700) })
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups", `{}`, e.auth)
	var v BackupsView
	waitUntil(t, "the export to fail", func() bool {
		v = e.view(t)
		return v.Running != nil && v.Running.Phase == backupFailed
	})
	if v.Running.Note == "" || len(v.Items) != 0 {
		t.Fatalf("failed view = %+v", v)
	}
	noErr(t, os.Chmod(locked, 0o700))
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)

	// A backup whose sessions.json is broken fails at staging and leaves
	// no staging behind.
	bad := e.putBackup(t, backup.KindExport, backup.Manifest{}, map[string]string{"uam/sessions.json": "{"})
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+bad+"/restore", `{}`, e.auth)
	waitUntil(t, "the restore to fail", func() bool {
		v = e.view(t)
		return v.Running != nil && v.Running.Phase == backupFailed
	})
	if _, err := os.Stat(e.m.stagingDir()); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a failed restore left its staging")
	}
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)

	// A cancelled job clears its row; another job's end changes nothing.
	ctx, err := e.m.startBackupJob("job", backup.KindExport)
	noErr(t, err)
	e.m.endBackupJob("other", nil)
	if e.view(t).Running == nil {
		t.Fatal("another job's end cleared the row")
	}
	noErr(t, e.m.CancelBackup())
	<-ctx.Done()
	e.m.endBackupJob("job", ctx.Err())
	if v := e.view(t); v.Running != nil {
		t.Fatalf("cancelled row = %+v", v.Running)
	}
}

// The service applies a staged restore before it opens the store.
func TestApplyStagedRestoreAtStart(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	copilotHome := filepath.Join(home, ".copilot")
	config := filepath.Join(home, "config")
	staging := filepath.Join(config, backup.DirName, backup.StagingName)
	writeBackupFile(t, filepath.Join(staging, "uam", "sessions.json"), "new")
	writeBackupFile(t, filepath.Join(staging, "copilot", "session-state", "c", "events.jsonl"), "{}")
	noErr(t, backup.WritePlan(staging, backup.Plan{Replace: []string{"sessions.json"}, Included: []string{"sessions.json"}}))
	noErr(t, applyStagedRestore(filepath.Join(config, "sessions.json"), copilotHome))
	if got, _ := os.ReadFile(filepath.Join(config, "sessions.json")); string(got) != "new" {
		t.Fatalf("sessions.json = %q", got)
	}
	if _, err := os.Stat(filepath.Join(copilotHome, "session-state", "c", "events.jsonl")); err != nil {
		t.Fatal(err)
	}
	noErr(t, applyStagedRestore(filepath.Join(config, "sessions.json"), copilotHome))
}

func TestCopilotHomeMustBeAbsolute(t *testing.T) {
	t.Parallel()
	m := NewManager(openTestStore(t), nil)
	m.copilotHome = "relative/copilot"
	if _, err := m.configurationScope(""); statusOf(err) != http.StatusConflict {
		t.Fatalf("relative COPILOT_HOME = %v", err)
	}
}

// Org files: an absolute path is copied; a missing or oversized one is left
// out. Usage detail without a database adds nothing. The Copilot CLI's
// version goes in the manifest, and a large MCP configuration is left out.
func TestExportOptionalParts(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	catalogs := filepath.Join(e.home, "catalogs.yml")
	writeBackupFile(t, catalogs, "catalogs: []\n")
	big := filepath.Join(e.home, "config.yaml")
	writeBackupFile(t, big, strings.Repeat("x", maxOrgFileBytes+1))
	e.ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_catalogs":"`+catalogs+`","sdd_openspec_config":"`+big+`","sdd_speckit_constitution":"/nowhere/constitution.md"}`, e.auth)
	writeBackupFile(t, filepath.Join(e.copilot, "mcp-config.json"), strings.Repeat(" ", maxMCPConfigBytes+1))
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").Running = "1.0.128"
	e.m.cli.mu.Unlock()
	_, data := e.export(t, `{"usage_detail":true,"passphrase":"`+testPassphrase+`"}`)
	a, err := backup.Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	names := strings.Join(entryNames(a), " ")
	if !strings.Contains(names, "uam/sdd-org/extension_catalogs/catalogs.yml") || strings.Contains(names, "config.yaml") || strings.Contains(names, "constitution") || strings.Contains(names, usageDBName) {
		t.Fatalf("entries = %s", names)
	}
	if a.Manifest.CopilotCLIVersion != "1.0.128" {
		t.Fatalf("CLI version = %q", a.Manifest.CopilotCLIVersion)
	}
	plain, err := a.OpenSecrets(testPassphrase)
	noErr(t, err)
	if strings.Contains(string(plain), "mcp_config") {
		t.Fatal("a too large MCP configuration was sealed")
	}
}

// A Project whose folder is not here is previewed as not found, and a
// restore needs a folder for it.
func TestRestoreNeedsAFolderForAMissingProject(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	id := e.putBackup(t, backup.KindExport, backup.Manifest{Projects: []backup.Project{{ID: "p", Name: "gone", Dir: "/gone/here/repo", GitRemote: "https://user:secret@example.invalid/x/repo.git"}}}, map[string]string{"uam/sessions.json": "{}"})
	var p BackupPreview
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{}`, e.auth).Body.Bytes(), &p))
	if len(p.Projects) != 1 || p.Projects[0].Found || p.Projects[0].Suggestion != nil || p.Projects[0].GitRemote != "https://example.invalid/x/repo" {
		t.Fatalf("projects = %+v", p.Projects)
	}
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
	// Usage detail restores the usage database too.
	usage := e.putBackup(t, backup.KindExport, backup.Manifest{UsageDetail: true}, map[string]string{"uam/sessions.json": "{}", "uam/" + usageDBName: "db"})
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+usage+"/restore", `{}`, e.auth)
	e.waitPhase(t, backupRestart)
	data, err := os.ReadFile(filepath.Join(e.m.stagingDir(), "plan.json"))
	noErr(t, err)
	if !strings.Contains(string(data), usageDBName) {
		t.Fatalf("plan = %s", data)
	}
}
