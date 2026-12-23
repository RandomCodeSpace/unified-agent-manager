package web

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// addUnreadable puts into the state file at path what a newer version could
// have written: a custom model with a saved key and a Project this one cannot
// use.
func addUnreadable(t *testing.T, path string) {
	t.Helper()
	data, err := os.ReadFile(path)
	noErr(t, err)
	var file map[string]any
	noErr(t, json.Unmarshal(data, &file))
	settings, _ := file["web_settings"].(map[string]any)
	if settings == nil {
		settings = map[string]any{}
		file["web_settings"] = settings
	}
	models, _ := settings["custom_models"].([]any)
	settings["custom_models"] = append(models, map[string]any{
		"name": "far", "base_url": "https://far.example.invalid", "model_id": "x", "wire_api": "streams", "api_key": "enc1:c3ludGhldGlj", "region": "eu",
	})
	projects, _ := file["web_projects"].(map[string]any)
	if projects == nil {
		projects = map[string]any{}
		file["web_projects"] = projects
	}
	projects["remote"] = map[string]any{"id": "remote", "name": "far", "dir": "ssh://build/work", "charts": []any{map[string]any{"id": "c"}}}
	data, err = json.Marshal(file)
	noErr(t, err)
	noErr(t, os.WriteFile(path, data, 0o600))
}

// farModel is the unreadable custom model as the state in data has it.
func farModel(t *testing.T, data []byte) map[string]any {
	t.Helper()
	var file struct {
		WebSettings struct {
			CustomModels []map[string]any `json:"custom_models"`
		} `json:"web_settings"`
	}
	noErr(t, json.Unmarshal(data, &file))
	for _, m := range file.WebSettings.CustomModels {
		if m["name"] == "far" {
			return m
		}
	}
	t.Fatalf("the unreadable model is gone: %s", data)
	return nil
}

// What this version cannot read stays saved, is told to the browser, and moves
// with a backup, without its key when the backup has none.
func TestUnreadableEntriesAreToldAndMoveWithABackup(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	addUnreadable(t, src.m.store.Path())
	noErr(t, src.m.store.Update(func(*store.Config) error { return nil }))
	saved, err := os.ReadFile(src.m.store.Path())
	noErr(t, err)
	if m := farModel(t, saved); m["region"] != "eu" || m["api_key"] != "enc1:c3ludGhldGlj" {
		t.Fatalf("saved = %v", m)
	}
	sub, snapshot, err := src.m.Subscribe("")
	noErr(t, err)
	defer src.m.Unsubscribe(sub)
	var told string
	decodeField(t, parseFrame(t, snapshot), "unreadable", &told)
	if told != "1 custom model and 1 project" {
		t.Fatalf("told %q", told)
	}

	_, data := src.export(t, `{}`)
	if m := farModel(t, []byte(readArchiveFile(t, data, "uam/sessions.json"))); m["region"] != "eu" || m["api_key"] != strippedSecret {
		t.Fatalf("exported = %v", m)
	}
	dst := newBackupEnv(t, true, nil)
	dst.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+dst.upload(t, data)+"/restore", `{}`, dst.auth)
	dst.waitPhase(t, backupRestart)
	_, err = backup.ApplyStaged(dst.config, dst.copilot)
	noErr(t, err)
	restored, err := os.ReadFile(filepath.Join(dst.config, "sessions.json"))
	noErr(t, err)
	if m := farModel(t, restored); m["region"] != "eu" || !strings.Contains(string(restored), "ssh://build/work") {
		t.Fatalf("restored = %s", restored)
	}
}

// The pinned charts of a Project this version cannot read keep their rows.
func TestSweepPinsKeepsTheRowsOfAnUnreadableProject(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	addUnreadable(t, e.m.store.Path())
	rows := filepath.Join(core{e.m}.DataDir(), charts.Dir, "c.json")
	writeBackupFile(t, rows, "[]")
	cfg, err := e.m.store.Load()
	noErr(t, err)
	e.m.sweepPins(cfg)
	if _, err := os.Stat(rows); err != nil {
		t.Fatalf("the rows went: %v", err)
	}
}

// A Thread of a Project this version cannot use keeps that Project, so the
// version that can use it finds the Thread where it was. One whose Project is
// really gone still gets the Project of its folder.
func TestAThreadKeepsAProjectThisVersionCannotUse(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	dir := t.TempDir()
	far, orphan := mustUUID(t), mustUUID(t)
	now := time.Now().UTC()
	seedLegacyWebRecord(t, st, far, dir, &store.WebState{Turn: StateIdle, UpdatedAt: now, ProjectID: "remote"})
	seedLegacyWebRecord(t, st, orphan, dir, &store.WebState{Turn: StateIdle, UpdatedAt: now, ProjectID: "gone"})
	addUnreadable(t, st.Path())
	for range 2 { // the second start reads what the first one saved
		m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
		sum := summaryOf(t, m, far)
		if sum.ProjectID != "remote" {
			t.Fatalf("the thread moved to project %q", sum.ProjectID)
		}
		if got := summaryOf(t, m, orphan).ProjectID; got == "gone" || got == "remote" {
			t.Fatalf("a thread without a project = %q", got)
		}
		if _, err := m.Settle(far); err != nil {
			t.Fatal(err)
		}
		if _, err := m.Reopen(far); err != nil {
			t.Fatal(err)
		}
		if _, err := m.Create(CreateRequest{ProjectID: "remote", Provider: "fake"}); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("a new thread in the project = %v", err)
		}
		noErr(t, m.Shutdown(context.Background()))
		cfg, err := st.Load()
		noErr(t, err)
		if got := cfg.Sessions[store.Key("fake", far)].Web.ProjectID; got != "remote" {
			t.Fatalf("saved project = %q", got)
		}
	}
}
