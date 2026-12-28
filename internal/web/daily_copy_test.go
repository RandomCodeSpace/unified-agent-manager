package web

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The daily copy needs no switch and no idle moment: it is made with Backups
// off and while a Thread works, and the Backups page says when.
func TestStateIsCopiedWhileAThreadWorks(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, false, nil)
	sum, _ := createSession(t, e.m, e.prov)
	_, err := e.m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend})
	noErr(t, err)
	if v, err := e.m.BackupsView(); err != nil || v.DailyCopy != nil {
		t.Fatalf("daily copy before the first = %v, %v", v.DailyCopy, err)
	}
	dir := filepath.Join(e.config, backup.DirName, backup.DailyDirName)
	writeBackupFile(t, filepath.Join(dir, ".daily-123"), "half") // of a killed run
	e.m.copyStateDaily()
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("daily folder = %v, %v; want one copy", entries, err)
	}
	e.ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"backups":true}`, e.auth)
	if at := e.view(t).DailyCopy; at == nil || time.Since(*at).Abs() > time.Minute {
		t.Fatalf("daily_copy = %v, want now", at)
	}
}

// The first copy comes soon after a start, so a service that restarts often
// has one too, and the next one the day after.
func TestTheSweepCopiesTheStateDaily(t *testing.T) {
	st := openTestStore(t)
	dir := filepath.Join(filepath.Dir(st.Path()), backup.DirName, backup.DailyDirName)
	synctest.Test(t, func(t *testing.T) {
		m := NewManager(st, nil)
		m.wg.Add(1)
		go m.supervise("sweep loop", m.sweepLoop)
		for i, wait := range []time.Duration{historySweep, 25 * time.Hour} {
			time.Sleep(wait)
			synctest.Wait()
			if entries, _ := os.ReadDir(dir); len(entries) != i+1 {
				t.Errorf("%v later: copies = %v, want %d", wait, entries, i+1)
			}
			noErr(t, st.Update(func(c *store.Config) error { c.DefaultAgent = "changed"; return nil }))
		}
		m.cancel()
		m.wg.Wait()
	})
}
