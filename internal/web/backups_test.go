package web

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Synthetic secrets: no real key or token is ever used in these tests.
const (
	testModelKey   = "synthetic-model-key-0001"
	testGitLabPAT  = "synthetic-gitlab-token-0001"
	testAlertURL   = "https://alerts.example.invalid/synthetic-topic-0001"
	testPassphrase = "synthetic passphrase"
)

func init() {
	// Backups seal with a cheap key cost in tests, so -race runs stay fast;
	// production uses backup.DefaultLogN.
	backup.SealLogN = 10
}

type backupEnv struct {
	m                      *Manager
	prov                   *agenttest.Provider
	ts                     *testServer
	auth                   reqOpt
	config, home, copilot  string
	projectA, projectB     string
	threadA, threadB, conv string
}

// newBackupEnv starts a manager with its own home, config folder and
// Copilot home, a restartable binary, and, when on, the backups switch on.
func newBackupEnv(t *testing.T, on bool, setup func(*store.Config)) *backupEnv {
	t.Helper()
	home := t.TempDir()
	e := &backupEnv{home: home, config: filepath.Join(home, ".config", "uam"), copilot: filepath.Join(home, ".copilot")}
	st, err := store.Open(filepath.Join(e.config, "sessions.json"))
	noErr(t, err)
	if setup != nil {
		noErr(t, st.Update(func(c *store.Config) error { setup(c); return nil }))
	}
	e.prov = agenttest.NewProvider("fake", allCaps)
	e.m = NewManager(st, []agentapi.Provider{e.prov})
	e.m.homeDir, e.m.copilotHome = home, e.copilot
	_, w, _ := fakeBinary(t, "v1.0.0")
	e.m.binary = w
	noErr(t, e.m.Start(context.Background()))
	t.Cleanup(func() { _ = e.m.Shutdown(context.Background()) })
	srv, err := NewServer(ServerConfig{Manager: e.m, Token: testToken, Version: "v1.0.0"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	e.ts = &testServer{srv: srv, m: e.m, prov: e.prov}
	e.auth = withCookie(e.ts)
	if on {
		e.ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"backups":true}`, e.auth)
	}
	return e
}

func withSecrets(c *store.Config) {
	c.WebSettings.CustomModels = []store.WebCustomModel{
		{Name: "lab", BaseURL: "https://models.example.invalid/v1", ModelID: "m1", APIKey: testModelKey},
		{Name: "envlab", BaseURL: "https://env.example.invalid/v1", ModelID: "m2", APIKeyEnv: store.CustomModelKeyPrefix + "LAB"},
	}
	c.WebSettings.GitLabHosts = []store.WebGitLabHost{{Host: "gitlab.example.invalid", AuthSource: "pat", Token: testGitLabPAT}, {Host: "glab.example.invalid", AuthSource: "glab"}}
	c.WebSettings.Alerts = store.WebAlerts{URL: testAlertURL, Format: "ntfy"}
}

func writeBackupFile(t *testing.T, path, body string) {
	t.Helper()
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
	noErr(t, os.WriteFile(path, []byte(body), 0o600))
}

// addThreads adds two Projects with a Thread each, the first with its
// Copilot session folder, lock files beside it and a folder UAM does not use.
func (e *backupEnv) addThreads(t *testing.T) {
	t.Helper()
	e.projectA, e.projectB = t.TempDir(), t.TempDir()
	pa, pb := addProject(t, e.m, e.projectA), addProject(t, e.m, e.projectB)
	a, err := e.m.Create(CreateRequest{Provider: e.prov.Name(), ProjectID: pa, Name: "a"})
	noErr(t, err)
	b, err := e.m.Create(CreateRequest{Provider: e.prov.Name(), ProjectID: pb, Name: "b"})
	noErr(t, err)
	e.threadA, e.threadB, e.conv = a.ID, b.ID, a.ConversationID
	state := filepath.Join(e.copilot, "session-state")
	writeBackupFile(t, filepath.Join(state, e.conv, "workspace.yaml"), "id: "+e.conv+"\ncwd: "+e.projectA+"\nsummary_count: 0\n")
	writeBackupFile(t, filepath.Join(state, e.conv, "events.jsonl"), `{"type":"session.start"}`+"\n")
	writeBackupFile(t, filepath.Join(state, e.conv, "inuse.42.lock"), "")
	writeBackupFile(t, filepath.Join(state, e.conv, ".session-operation-locks", "x"), "")
	writeBackupFile(t, filepath.Join(state, "not-uams", "events.jsonl"), "{}\n")
	writeBackupFile(t, filepath.Join(e.copilot, "session-store.db"), "index")
	writeBackupFile(t, filepath.Join(e.copilot, "mcp-config.json"), `{"mcpServers":{"s":{"env":{"TOKEN":"synthetic-mcp-env"}}}}`)
	writeBackupFile(t, filepath.Join(e.config, "web-attachments", a.ID, "upload"), "attached")
	writeBackupFile(t, filepath.Join(e.config, "charts", "c.json"), "[]")
}

func (e *backupEnv) view(t *testing.T) BackupsView {
	t.Helper()
	var v BackupsView
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusOK, http.MethodGet, "/api/backups", "", e.auth).Body.Bytes(), &v))
	return v
}

// waitIdle waits for the running backup or restore to end, or to reach phase.
func (e *backupEnv) waitPhase(t *testing.T, phase string) BackupsView {
	t.Helper()
	var v BackupsView
	// A backup job derives keys and packs files: slow under -race, so it
	// gets a longer bound than waitUntil's; a passing wait returns as soon
	// as the phase shows.
	waitUntilFor(t, 30*time.Second, "backup phase "+phase, func() bool {
		v = e.view(t)
		if v.Running != nil && v.Running.Phase == backupFailed {
			t.Fatalf("backup failed: %s", v.Running.Note)
		}
		if phase == "" {
			return v.Running == nil
		}
		if phase == backupRestart {
			// Armed: the staging is ready and the restart asked for.
			if _, err := os.Stat(filepath.Join(e.m.stagingDir(), "ready")); err != nil || e.m.binary.status().Restart == restartNone {
				return false
			}
		}
		return v.Running != nil && v.Running.Phase == phase
	})
	return v
}

func (e *backupEnv) export(t *testing.T, body string) (string, []byte) {
	t.Helper()
	var started struct {
		ID string `json:"id"`
	}
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups", body, e.auth).Body.Bytes(), &started))
	e.waitPhase(t, "")
	data := e.ts.want(t, http.StatusOK, http.MethodGet, "/api/backups/"+started.ID+"/download", "", e.auth)
	if cd := data.Header().Get(headerContentDisposition); !strings.HasPrefix(cd, "attachment;") || !strings.Contains(cd, "uam-backup-") {
		t.Fatalf("Content-Disposition = %q", cd)
	}
	return started.ID, data.Body.Bytes()
}

func (e *backupEnv) upload(t *testing.T, data []byte) string {
	t.Helper()
	w := e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/upload", string(data), e.auth, withHeader("Content-Type", "application/octet-stream"))
	var got struct {
		ID string `json:"id"`
	}
	noErr(t, json.Unmarshal(w.Body.Bytes(), &got))
	if kind, ok := backup.KindOf(got.ID); !ok || kind != backup.KindExport {
		t.Fatalf("upload id = %q", got.ID)
	}
	return got.ID
}

func entryNames(a *backup.Archive) []string {
	var names []string
	for _, e := range a.Manifest.Entries {
		names = append(names, e.Path)
	}
	return names
}

func readArchiveFile(t *testing.T, data []byte, name string) string {
	t.Helper()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	_, err = backup.Read(context.Background(), bytes.NewReader(data), root, nil)
	noErr(t, err)
	got, err := os.ReadFile(filepath.Join(dir, name))
	noErr(t, err)
	return string(got)
}

func TestBackupRoutesAnswer404WhileOff(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, false, nil)
	e.ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"backups":"yes"}`, e.auth)
	e.ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"backups":null}`, e.auth)
	id := backup.NewID(backup.KindExport, time.Now())
	for _, r := range [][2]string{
		{http.MethodGet, "/api/backups"},
		{http.MethodPost, "/api/backups"},
		{http.MethodDelete, "/api/backups/running"},
		{http.MethodGet, "/api/backups/" + id + "/download"},
		{http.MethodDelete, "/api/backups/" + id},
		{http.MethodPost, "/api/backups/upload"},
		{http.MethodPost, "/api/backups/" + id + "/preview"},
		{http.MethodPost, "/api/backups/" + id + "/restore"},
	} {
		body, opts := "", []reqOpt{e.auth}
		if r[0] == http.MethodPost {
			body = "{}"
		}
		if strings.HasSuffix(r[1], "/upload") {
			opts = append(opts, withHeader("Content-Type", "application/octet-stream"))
		}
		e.ts.want(t, http.StatusNotFound, r[0], r[1], body, opts...)
	}
}

// Exports leave keys out unless a passphrase seals them, copy only the
// Copilot sessions UAM's Threads use without their lock files, and say how
// it goes on the backups event.
func TestExportLeavesSecretsOutAndCopiesOnlyUsedSessions(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, withSecrets)
	e.addThreads(t)
	sub, _, err := e.m.Subscribe("")
	noErr(t, err)
	defer e.m.Unsubscribe(sub)
	v := e.view(t)
	if !v.Enabled || v.Running != nil || len(v.Items) != 0 || v.Estimate.Projects != 2 || v.Estimate.Threads != 2 || v.Estimate.Bytes == 0 {
		t.Fatalf("view = %+v", v)
	}
	id, data := e.export(t, `{}`)
	a, err := backup.Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	names := entryNames(a)
	for _, want := range []string{"uam/sessions.json", "copilot/session-state/" + e.conv + "/events.jsonl", "copilot/session-state/" + e.conv + "/workspace.yaml", "uam/web-attachments/" + e.threadA + "/upload", "uam/charts/c.json"} {
		if !slices.Contains(names, want) {
			t.Errorf("archive misses %s: %q", want, names)
		}
	}
	for _, name := range names {
		if strings.Contains(name, "lock") || strings.Contains(name, "not-uams") || strings.Contains(name, "session-store.db") || strings.Contains(name, "byom.key") || strings.Contains(name, "mcp-config") {
			t.Errorf("archive holds %s", name)
		}
	}
	if bytes.Contains(data, []byte(testModelKey)) || a.Manifest.Secrets != backup.SecretsNone || a.Secrets != nil {
		t.Fatal("an export without a passphrase holds a key")
	}
	if sessions := readArchiveFile(t, data, "uam/sessions.json"); strings.Contains(sessions, testModelKey) || strings.Contains(sessions, testGitLabPAT) || strings.Contains(sessions, "synthetic-topic") {
		t.Fatal("sessions.json holds a secret")
	}
	if a.Manifest.Counts != (backup.Counts{Projects: 2, Threads: 2}) || len(a.Manifest.Projects) != 2 || a.Manifest.Machine.Home != e.home || a.Manifest.UAMVersion != "v1.0.0" {
		t.Fatalf("manifest = %+v", a.Manifest)
	}
	v = e.view(t)
	if len(v.Items) != 1 || v.Items[0].ID != id || v.Items[0].Kind != backup.KindExport || v.Items[0].Secrets != backup.SecretsNone {
		t.Fatalf("items = %+v", v.Items)
	}
	fi, err := os.Stat(filepath.Join(e.config, backup.DirName))
	noErr(t, err)
	if fi.Mode().Perm() != 0o700 {
		t.Fatalf("backups folder mode = %v", fi.Mode())
	}
	fi, err = os.Stat(filepath.Join(e.config, backup.DirName, id+backup.Ext))
	noErr(t, err)
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("backup file mode = %v", fi.Mode())
	}
	// The event carried the progress and the finished list.
	var progress, finished bool
	for {
		select {
		case raw := <-sub.Frames():
			sub.Sent(raw)
			f := parseFrame(t, raw)
			if f.event != "backups" {
				continue
			}
			if string(f.data["running"]) != "null" {
				progress = true
			} else if strings.Contains(string(f.data["items"]), id) {
				finished = true
			}
			continue
		default:
		}
		break
	}
	if !progress || !finished {
		t.Fatalf("backups events: progress %v, finished %v", progress, finished)
	}
	e.ts.want(t, http.StatusNoContent, http.MethodDelete, "/api/backups/"+id, "", e.auth)
	if v := e.view(t); len(v.Items) != 0 {
		t.Fatalf("items after delete = %+v", v.Items)
	}
	e.ts.want(t, http.StatusNotFound, http.MethodDelete, "/api/backups/"+id, "", e.auth)
	e.ts.want(t, http.StatusNotFound, http.MethodGet, "/api/backups/..%2Fsessions/download", "", e.auth)
}

func TestBackupsKeepFiveOfEachKind(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	for range backup.Keep + 1 {
		e.export(t, `{}`)
	}
	if v := e.view(t); len(v.Items) != backup.Keep {
		t.Fatalf("items = %d", len(v.Items))
	}
}

func TestBackupAndRestoreRefusedWhileAThreadRuns(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	sum, conv := createSession(t, e.m, e.prov)
	_, err := e.m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend})
	noErr(t, err)
	conv.EmitTurn(agentapi.TurnWorking, "")
	w := e.ts.want(t, http.StatusConflict, http.MethodPost, "/api/backups", `{}`, e.auth)
	if !strings.Contains(w.Body.String(), `"running":1`) {
		t.Fatalf("409 body = %s", w.Body)
	}
	id := backup.NewID(backup.KindExport, time.Now())
	writeBackupFile(t, filepath.Join(e.config, backup.DirName, id+backup.Ext), "")
	e.ts.want(t, http.StatusConflict, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
}

// A backup with keys moves to another machine: a wrong passphrase uses up
// tries, the Projects point at new folders or are skipped and archived, the
// Copilot sessions follow with their cwd, and UAM restarts onto it.
func TestRestoreOnAnotherMachineRemapsAndUnlocksSecrets(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	src.addThreads(t)
	org := filepath.Join(src.home, "org", "constitution.md")
	writeBackupFile(t, org, "# Org constitution\n")
	src.ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_constitution":"~/org/constitution.md"}`, src.auth)
	_, data := src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	if bytes.Contains(data, []byte(testModelKey)) || bytes.Contains(data, []byte("synthetic-mcp-env")) {
		t.Fatal("the archive holds a secret in clear")
	}

	dst := newBackupEnv(t, true, nil)
	dst.addThreads(t) // the data the restore replaces
	// The fake provider numbers conversations the same in both managers; a
	// restore never replaces a session folder of the same ID, so the
	// target's own goes.
	noErr(t, os.RemoveAll(filepath.Join(dst.copilot, "session-state", dst.conv)))
	writeBackupFile(t, filepath.Join(dst.copilot, "mcp-config.json"), `{"mcpServers":{}}`)
	id := dst.upload(t, data)
	var p BackupPreview
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{}`, dst.auth).Body.Bytes(), &p))
	if p.Secrets != "encrypted" || p.TriesLeft != 5 || p.Counts.Threads != 2 || len(p.Projects) != 2 || !p.Versions.UAM.OK || p.BackupFirst.Threads != 2 || len(p.SignInAfter) == 0 {
		t.Fatalf("preview = %+v", p)
	}
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{"passphrase":"wrong"}`, dst.auth).Body.Bytes(), &p))
	if p.Secrets != "wrong_passphrase" || p.TriesLeft != 4 {
		t.Fatalf("wrong passphrase preview = %s %d", p.Secrets, p.TriesLeft)
	}
	newA := t.TempDir()
	byName := map[string]string{}
	for _, pr := range p.Projects {
		byName[pr.Dir] = pr.ID
	}
	remap := `{"` + byName[src.projectA] + `":"` + newA + `","` + byName[src.projectB] + `":"skip"}`
	w := dst.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+id+"/restore", `{"remap":`+remap+`,"passphrase":"wrong"}`, dst.auth)
	if !strings.Contains(w.Body.String(), `"tries_left":3`) {
		t.Fatalf("422 body = %s", w.Body)
	}
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{"passphrase":"`+testPassphrase+`"}`, dst.auth).Body.Bytes(), &p))
	if p.Secrets != "unlocked" {
		t.Fatalf("right passphrase preview = %s", p.Secrets)
	}
	dst.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{"remap":`+remap+`,"passphrase":"`+testPassphrase+`"}`, dst.auth)
	v := dst.waitPhase(t, backupRestart)
	if dst.m.binary.status().Restart == restartNone {
		t.Fatal("no restart was requested")
	}
	var automatic int
	for _, it := range v.Items {
		if it.Kind == backup.KindAutomatic {
			automatic++
		}
	}
	if automatic != 1 {
		t.Fatalf("items = %+v", v.Items)
	}

	// The next start applies the staged restore before opening the store.
	applied, err := backup.ApplyStaged(dst.config, dst.copilot)
	noErr(t, err)
	if !applied {
		t.Fatal("nothing was staged")
	}
	st, err := store.Open(filepath.Join(dst.config, "sessions.json"))
	noErr(t, err)
	cfg, err := st.Load()
	noErr(t, err)
	if len(cfg.WebSettings.CustomModels) != 2 || cfg.WebSettings.CustomModels[0].APIKey != testModelKey || cfg.WebSettings.GitLabHosts[0].Token != testGitLabPAT || cfg.WebSettings.GitLabHosts[1].Token != "" {
		t.Fatalf("secrets = %+v %+v", cfg.WebSettings.CustomModels, cfg.WebSettings.GitLabHosts)
	}
	if a := cfg.WebSettings.Alerts; a.URL != testAlertURL || a.Format != "ntfy" {
		t.Fatalf("alerts = %+v", a)
	}
	var recA, recB *store.SessionRecord
	for _, rec := range cfg.Sessions {
		switch rec.ID {
		case src.threadA:
			recA = &rec
		case src.threadB:
			recB = &rec
		case dst.threadA, dst.threadB:
			t.Fatalf("the replaced Thread %s is still there", rec.ID)
		}
	}
	if recA == nil || recA.Workdir != newA || recA.Web.Stage != "" {
		t.Fatalf("thread A = %+v", recA)
	}
	if recB == nil || recB.Web.Stage != StageArchived || recB.Web.ArchivedAt.IsZero() {
		t.Fatalf("thread B = %+v", recB)
	}
	ws, err := os.ReadFile(filepath.Join(dst.copilot, "session-state", src.conv, "workspace.yaml"))
	noErr(t, err)
	if !strings.Contains(string(ws), "cwd: "+newA+"\n") || !strings.Contains(string(ws), "summary_count: 0") {
		t.Fatalf("workspace.yaml = %q", ws)
	}
	mcp, err := os.ReadFile(filepath.Join(dst.copilot, "mcp-config.json"))
	noErr(t, err)
	if string(mcp) != `{"mcpServers":{}}` {
		t.Fatal("the restore replaced the target's own mcp-config.json")
	}
	copied := filepath.Join(dst.config, "sdd-org", "constitution", "constitution.md")
	if cfg.WebSettings.SDDSpecKitConstitution != copied {
		t.Fatalf("constitution setting = %q", cfg.WebSettings.SDDSpecKitConstitution)
	}
	if got, err := os.ReadFile(copied); err != nil || string(got) != "# Org constitution\n" {
		t.Fatalf("constitution copy = %q %v", got, err)
	}
	if last, _ := backup.LastImport(dst.config); last == nil || last.Counts.Threads != 2 {
		t.Fatalf("last import = %+v", last)
	}
}

// Import without keys and tokens keeps the custom models, waiting for keys.
func TestRestoreWithoutSecrets(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	_, data := src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	dst := newBackupEnv(t, true, nil)
	id := dst.upload(t, data)
	dst.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, dst.auth)
	dst.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{"without_secrets":true}`, dst.auth)
	dst.waitPhase(t, backupRestart)
	_, err := backup.ApplyStaged(dst.config, dst.copilot)
	noErr(t, err)
	st, err := store.Open(filepath.Join(dst.config, "sessions.json"))
	noErr(t, err)
	cfg, err := st.Load()
	noErr(t, err)
	models := cfg.WebSettings.CustomModels
	if len(models) != 2 || models[0].APIKey != "" || models[0].KeyError == "" || models[1].APIKeyEnv == "" {
		t.Fatalf("custom models = %+v", models)
	}
	if a := cfg.WebSettings.Alerts; a.URL != "" || a.SealedURL == "" || a.URLError == "" {
		t.Fatalf("alerts = %+v", a)
	}
}

// Tries run out: five wrong passphrases lock the backup's keys.
func TestPassphraseTriesRunOut(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	id, _ := src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	for want := 4; want >= 0; want-- {
		w := src.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+id+"/restore", `{"passphrase":"wrong"}`, src.auth)
		if !strings.Contains(w.Body.String(), `"tries_left":`+string(rune('0'+want))) {
			t.Fatalf("tries left after a wrong passphrase = %s, want %d", w.Body, want)
		}
	}
	w := src.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+id+"/restore", `{"passphrase":"`+testPassphrase+`"}`, src.auth)
	if !strings.Contains(w.Body.String(), `"tries_left":0`) {
		t.Fatalf("locked = %s", w.Body)
	}
	src.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, src.auth)
}

// Restoring the automatic backup a restore made puts the earlier data back,
// keys included, on the same machine.
func TestRestoreOfAnAutomaticBackupPutsTheEarlierDataBack(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, withSecrets)
	e.addThreads(t)
	other := newBackupEnv(t, true, nil)
	_, data := other.export(t, `{}`)
	id := e.upload(t, data)
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
	e.waitPhase(t, backupRestart)
	// The restore made the automatic backup before its restart phase.
	var automatic string
	waitUntil(t, "the automatic backup listed", func() bool {
		for _, it := range e.view(t).Items {
			if it.Kind == backup.KindAutomatic {
				automatic = it.ID
			}
		}
		return automatic != ""
	})
	// The restart never happens in a test: forget the job.
	e.m.mu.Lock()
	e.m.backups.running = nil
	e.m.mu.Unlock()
	var p BackupPreview
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+automatic+"/preview", `{}`, e.auth).Body.Bytes(), &p))
	if p.Counts.Threads != 2 {
		t.Fatalf("automatic preview = %+v", p)
	}
	e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+automatic+"/restore", `{"remap":{"x":"/nowhere"}}`, e.auth)
	e.waitPhase(t, backupRestart)
	_, err := backup.ApplyStaged(e.config, e.copilot)
	noErr(t, err)
	st, err := store.Open(filepath.Join(e.config, "sessions.json"))
	noErr(t, err)
	cfg, err := st.Load()
	noErr(t, err)
	if len(cfg.Sessions) != 2 || cfg.WebSettings.CustomModels[0].APIKey != testModelKey {
		t.Fatalf("restored = %d sessions, models %+v", len(cfg.Sessions), cfg.WebSettings.CustomModels)
	}
	for _, rec := range cfg.Sessions {
		if rec.ID == e.threadA && rec.Workdir != e.projectA {
			t.Fatalf("thread A moved to %s", rec.Workdir)
		}
	}
}

func TestRestoreChecksTheRemap(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, nil)
	src.addThreads(t)
	_, data := src.export(t, `{}`)
	dst := newBackupEnv(t, true, nil)
	id := dst.upload(t, data)
	var p BackupPreview
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{}`, dst.auth).Body.Bytes(), &p))
	first := p.Projects[0].ID
	for _, body := range []string{
		`{"remap":{"` + first + `":"relative/dir"}}`,
		`{"remap":{"` + first + `":"/does/not/exist/here"}}`,
		`{"remap":{"unknown":"skip"}}`,
		`{"remap":{"` + first + `":"skip"},"passphrase":"x"}`,
		`{"remap":{"` + first + `":"` + src.projectA + `","` + p.Projects[1].ID + `":"` + src.projectA + `"}}`,
	} {
		dst.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+id+"/restore", body, dst.auth)
	}
}

// A folder has at most one Project, so a link to it is that folder.
func TestCheckRemapResolvesLinks(t *testing.T) {
	t.Parallel()
	dir := resolvedPath(t.TempDir())
	real, link := filepath.Join(dir, "real"), filepath.Join(dir, "link")
	noErr(t, os.Mkdir(real, 0o700))
	noErr(t, os.Symlink(real, link))
	man := backup.Manifest{Projects: []backup.Project{{ID: "a", Name: "A", Dir: real}, {ID: "b", Name: "B", Dir: "/old/b"}}}
	for _, remap := range []map[string]string{{"b": link}, {"a": link, "b": real}} {
		if got, err := checkRemap(man, remap); err == nil || !strings.Contains(err.Error(), "cannot share the folder "+real) {
			t.Fatalf("checkRemap(%v) = %v, %v", remap, got, err)
		}
	}
	got, err := checkRemap(man, map[string]string{"a": remapSkip, "b": link})
	noErr(t, err)
	if want := map[string]string{"a": remapSkip, "b": real}; !maps.Equal(got, want) {
		t.Fatalf("checkRemap = %v, want %v", got, want)
	}
	if _, err := checkRemap(man, nil); err == nil || !strings.Contains(err.Error(), "choose a folder for Project B") {
		t.Fatalf("a Project whose folder is not here = %v", err)
	}
}

// A moved Project is found again by its home folder or its git remote.
func TestPreviewSuggestsAFolderForAMovedProject(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	moved := filepath.Join(e.home, "code", "repo")
	noErr(t, os.MkdirAll(moved, 0o700))
	got := e.m.suggestFolder(context.Background(), backup.Project{Dir: "/old/home/code/repo"}, "/old/home", e.home, "")
	if got == nil || got.Dir != moved || got.SameRemote {
		t.Fatalf("home suggestion = %+v", got)
	}
	if got := e.m.suggestFolder(context.Background(), backup.Project{Dir: "/elsewhere/repo2"}, "/old/home", e.home, ""); got != nil {
		t.Fatalf("suggestion for nothing = %+v", got)
	}
	if got := cleanRemote("https://user:secret@example.invalid/org/repo.git\n"); got != "https://example.invalid/org/repo" {
		t.Fatalf("clean remote = %q", got)
	}
}

// Usage detail copies the usage database with VACUUM INTO.
func TestExportWithUsageDetail(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	db, err := sql.Open("sqlite", filepath.Join(e.config, usageDBName))
	noErr(t, err)
	_, err = db.Exec("CREATE TABLE IF NOT EXISTS backup_probe (v TEXT); INSERT INTO backup_probe VALUES ('kept')")
	noErr(t, errors.Join(err, db.Close()))
	if v := e.view(t); v.Estimate.UsageDetailBytes == 0 {
		t.Fatalf("estimate = %+v", v.Estimate)
	}
	_, data := e.export(t, `{"usage_detail":true}`)
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	a, err := backup.Read(context.Background(), bytes.NewReader(data), root, nil)
	noErr(t, err)
	if !a.Manifest.UsageDetail {
		t.Fatal("manifest without usage detail")
	}
	copyDB, err := sql.Open("sqlite", filepath.Join(dir, "uam", usageDBName))
	noErr(t, err)
	defer func() { _ = copyDB.Close() }()
	var v string
	noErr(t, copyDB.QueryRow("SELECT v FROM backup_probe").Scan(&v))
	if v != "kept" {
		t.Fatalf("copied row = %q", v)
	}
}

// Cancel with nothing running answers the page; a failed row is dismissed;
// an upload that is no backup is refused.
func TestCancelAndFailedBackups(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)
	e.m.mu.Lock()
	e.m.backups.running = &BackupRunning{ID: "x", Kind: backup.KindExport, Phase: backupFailed, Note: "disk full"}
	e.m.mu.Unlock()
	if v := e.view(t); v.Running == nil || v.Running.Note != "disk full" {
		t.Fatalf("failed row = %+v", v.Running)
	}
	e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)
	if v := e.view(t); v.Running != nil {
		t.Fatalf("dismissed row = %+v", v.Running)
	}
	e.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/upload", "not a backup", e.auth, withHeader("Content-Type", "application/octet-stream"))
	e.ts.want(t, http.StatusUnsupportedMediaType, http.MethodPost, "/api/backups/upload", "{}", e.auth)
	e.m.mu.Lock()
	e.m.backups.running = &BackupRunning{ID: "x", Kind: kindRestore, Phase: backupRestart}
	e.m.mu.Unlock()
	e.ts.want(t, http.StatusConflict, http.MethodDelete, "/api/backups/running", "", e.auth)
	e.ts.want(t, http.StatusConflict, http.MethodPost, "/api/backups", "{}", e.auth)
}
