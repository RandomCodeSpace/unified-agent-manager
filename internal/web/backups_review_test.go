package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func (e *backupEnv) items(t *testing.T, kind string) []string {
	t.Helper()
	var ids []string
	for _, it := range e.view(t).Items {
		if it.Kind == kind {
			ids = append(ids, it.ID)
		}
	}
	return ids
}

// Restoring the oldest of five automatic backups keeps it until it is read,
// and an upload during a restore never prunes the backup being restored.
func TestPruningKeepsTheBackupBeingRestored(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var automatic []string
	for i := range backup.Keep {
		automatic = append(automatic, e.putBackupAt(t, backup.KindAutomatic, base.Add(time.Duration(i)*time.Hour), backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"}))
	}
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+automatic[0]+"/restore", `{}`, e.auth)
	e.waitPhase(t, backupRestart)
	// The new automatic backup is in, and the one being restored stays
	// among the five kept until the restore is done with it.
	var got []string
	waitUntil(t, "the restore's prune", func() bool {
		got = e.items(t, backup.KindAutomatic)
		return len(got) == backup.Keep
	})
	if got[len(got)-1] != automatic[0] {
		t.Fatalf("automatic backups after the restore = %v", got)
	}

	other := newBackupEnv(t, true, nil)
	var exports []string
	for i := range backup.Keep {
		exports = append(exports, other.putBackupAt(t, backup.KindExport, base.Add(time.Duration(i)*time.Hour), backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"}))
	}
	_, data := newBackupEnv(t, true, nil).export(t, `{}`)
	other.m.mu.Lock()
	other.m.backups.running = &BackupRunning{ID: exports[0], Kind: kindRestore, Phase: backupVerify}
	other.m.mu.Unlock()
	other.upload(t, data)
	if got := other.items(t, backup.KindExport); len(got) != backup.Keep || got[len(got)-1] != exports[0] {
		t.Fatalf("exports after the upload = %v", got)
	}
	// Once nothing uses it, the next upload prunes it.
	other.m.mu.Lock()
	other.m.backups.running = nil
	other.m.mu.Unlock()
	other.upload(t, data)
	if got := strings.Join(other.items(t, backup.KindExport), " "); len(other.items(t, backup.KindExport)) != backup.Keep || strings.Contains(got, exports[0]) {
		t.Fatalf("exports after the restore = %s", got)
	}
}

// A restore is armed only once its restart is decided: a cancelled job or
// an updating CLI leaves no ready mark, and cancelling a pending restart
// disarms the staged restore.
func TestRestoreIsArmedOnlyForItsRestart(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	ready := filepath.Join(e.m.stagingDir(), "ready")
	// Cancelling a restart with no restore armed changes nothing else.
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/service/restart", "", e.auth)
	if err := e.m.armRestore(context.Background(), "nojob", backup.Plan{}); err == nil {
		t.Fatal("a restore without its job was armed")
	}
	ctx, err := e.m.startBackupJob("job", kindRestore)
	noErr(t, err)
	noErr(t, os.MkdirAll(e.m.stagingDir(), 0o700))
	noErr(t, e.m.CancelBackup())
	if err := e.m.armRestore(ctx, "job", backup.Plan{}); err == nil {
		t.Fatal("a cancelled restore was armed")
	}
	if _, err := os.Stat(ready); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a cancelled restore left its ready mark")
	}
	e.m.endBackupJob("job", ctx.Err())

	ctx, err = e.m.startBackupJob("job2", kindRestore)
	noErr(t, err)
	noErr(t, os.MkdirAll(e.m.stagingDir(), 0o700))
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").State = cliUpdating
	e.m.cli.mu.Unlock()
	if err := e.m.armRestore(ctx, "job2", backup.Plan{}); err == nil {
		t.Fatal("a restore was armed while the CLI updates")
	}
	if _, err := os.Stat(ready); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a refused restore left its ready mark")
	}
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").State = cliIdle
	e.m.cli.mu.Unlock()
	e.m.endBackupJob("job2", errors.New("refused"))
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)

	// A pending restart, as after the daemon postponed it, is cancelled
	// with the staged restore.
	other := newBackupEnv(t, true, nil)
	_, data := other.export(t, `{}`)
	id := e.upload(t, data)
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
	e.waitPhase(t, backupRestart)
	if _, err := os.Stat(ready); err != nil {
		t.Fatal("the restore was not armed")
	}
	// A CLI update holds the postponed restart pending: postpone nudges
	// the restart loop, which would otherwise begin it again.
	setCLIState(e.m, cliUpdating)
	e.m.binary.postpone()
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/service/restart", "", e.auth)
	setCLIState(e.m, cliIdle)
	if _, err := os.Stat(e.m.stagingDir()); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("cancelling the pending restart left the restore staged")
	}
	if v := e.view(t); v.Running == nil || v.Running.Phase != backupFailed {
		t.Fatalf("running after the cancelled restart = %+v", v.Running)
	}
}

// Passphrase tries belong to the keys, not to one upload of them, and a
// try is taken before the key is derived.
func TestPassphraseTriesFollowTheKeys(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	_, data := src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	dst := newBackupEnv(t, true, nil)
	first, second := dst.upload(t, data), dst.upload(t, data)
	for range 4 {
		dst.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+first+"/restore", `{"passphrase":"wrong"}`, dst.auth)
	}
	var p BackupPreview
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+second+"/preview", `{"passphrase":"`+testPassphrase+`"}`, dst.auth).Body.Bytes(), &p))
	if p.Secrets != secretsUnlocked || p.TriesLeft != 1 {
		t.Fatalf("second upload = %s, %d tries left", p.Secrets, p.TriesLeft)
	}

	m := dst.m
	var wg sync.WaitGroup
	var mu sync.Mutex
	taken := 0
	for range 10 {
		wg.Go(func() {
			if m.takeTry("key") == nil {
				mu.Lock()
				taken++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if taken != backupTries {
		t.Fatalf("tries taken at once = %d", taken)
	}
	m.giveTry("key")
	if err := m.takeTry("key"); err != nil {
		t.Fatalf("a try given back: %v", err)
	}
}

// Every Project restored, moved or not, takes back its Threads that ran in
// a worktree or another folder.
func TestRemapDetachesWorktreeThreadsOfUnmovedProjects(t *testing.T) {
	t.Parallel()
	repo := t.TempDir()
	cfg := store.Config{
		WebProjects: map[string]store.WebProject{"p": {ID: "p", Dir: repo}},
		Sessions: map[string]store.SessionRecord{
			"w": {ID: "w", Workdir: "/old/wt/feature", Web: &store.WebState{ProjectID: "p", Place: &store.WebPlace{Mode: "worktree", Branch: "uam/f", Worktree: "/old/wt/feature"}}},
			"o": {ID: "o", Workdir: "/elsewhere", Web: &store.WebState{ProjectID: "p"}},
			"i": {ID: "i", Workdir: filepath.Join(repo, "sub"), Web: &store.WebState{ProjectID: "p"}},
		},
	}
	remapConfig(&cfg, backup.Manifest{}, map[string]string{"p": repo}, "/new/config", "", time.Now())
	if w := cfg.Sessions["w"]; w.Workdir != repo || w.Web.Place.Worktree != "" || w.Web.Place.Branch != "uam/f" {
		t.Errorf("worktree thread = %s %+v", w.Workdir, w.Web.Place)
	}
	if o := cfg.Sessions["o"]; o.Workdir != repo {
		t.Errorf("thread outside its Project = %s", o.Workdir)
	}
	if i := cfg.Sessions["i"]; i.Workdir != filepath.Join(repo, "sub") {
		t.Errorf("thread inside its Project = %s", i.Workdir)
	}
}

// A record whose conversation ID is not valid never steers a write: the
// store is cleaned before the session folders' cwd lines are rewritten.
func TestStagingRewritesOnlyValidSessionFolders(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	target := t.TempDir()
	sessions := `{"schema_version":4,"default_agent":"copilot","sessions":{"copilot:aaaaaaaa":{"id":"aaaaaaaa-0000-0000-0000-000000000000","agent":"copilot","name":"x","mode":"safe","workdir":"/gone/p","tmux_session":"","created_at":"2026-12-01T00:00:00Z","last_seen_at":"2026-12-01T00:00:00Z","pinned":false,"group":"","sort_index":0,"provider_session_id":"../../uam/charts","surface":"web","web":{"project_id":"p"}}},"web_projects":{"p":{"id":"p","name":"p","dir":"/gone/p","created_at":"2026-12-01T00:00:00Z"}}}`
	id := e.putBackup(t, backup.KindExport, backup.Manifest{Projects: []backup.Project{{ID: "p", Name: "p", Dir: "/gone/p"}}}, map[string]string{
		"uam/sessions.json":         sessions,
		"uam/charts/workspace.yaml": "cwd: /kept\n",
	})
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{"remap":{"p":"`+target+`"}}`, e.auth)
	e.waitPhase(t, backupRestart)
	got, err := os.ReadFile(filepath.Join(e.m.stagingDir(), "uam", "charts", "workspace.yaml"))
	noErr(t, err)
	if string(got) != "cwd: /kept\n" {
		t.Fatalf("a record steered a write: %q", got)
	}
}

// Deleting the last backup sends an empty list, and an upload past the cap
// is refused whole.
func TestBackupsEventSendsAnEmptyListAndUploadCap(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	id, data := e.export(t, `{}`)
	sub, _, err := e.m.Subscribe("")
	noErr(t, err)
	defer e.m.Unsubscribe(sub)
	e.ts.want(t, http.StatusNoContent, http.MethodDelete, "/api/backups/"+id, "", e.auth)
	var empty bool
	for !empty {
		select {
		case raw := <-sub.Frames():
			sub.Sent(raw)
			f := parseFrame(t, raw)
			empty = f.event == "backups" && string(f.data["items"]) == "[]"
		case <-time.After(5 * time.Second):
			t.Fatal("no backups event with an empty list")
		}
	}
	e.ts.srv.backupUploadLimit = int64(len(data) - 1)
	e.ts.want(t, http.StatusRequestEntityTooLarge, http.MethodPost, "/api/backups/upload", string(data), e.auth, withHeader("Content-Type", "application/octet-stream"))
	if v := e.view(t); len(v.Items) != 0 {
		t.Fatalf("a refused upload was kept: %+v", v.Items)
	}
}

// A restore that cannot be applied stops the start with what to do.
func TestStartStopsOnAFailedRestore(t *testing.T) {
	t.Parallel()
	config := t.TempDir()
	staging := filepath.Join(config, backup.DirName, backup.StagingName)
	writeBackupFile(t, filepath.Join(staging, "ready"), "")
	err := applyStagedRestore(filepath.Join(config, "sessions.json"), "")
	if err == nil || !strings.Contains(err.Error(), staging) {
		t.Fatalf("start with a broken restore = %v", err)
	}
}

func setCLIState(m *Manager, state string) {
	m.cli.mu.Lock()
	m.cliStatusLocked("copilot").State = state
	m.cli.mu.Unlock()
}
