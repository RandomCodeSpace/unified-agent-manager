package web

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// saidOnPage is a page's word that it shows the notice, or that it was closed.
func (h *shipHost) saidOnPage(closed string) {
	h.t.Helper()
	if w := h.ts.do(http.MethodPost, "/api/worktrees/remote-notice", `{"closed":`+closed+`}`, withCookie(h.ts)); w.Code != http.StatusNoContent {
		h.t.Fatalf("notice = %d %s", w.Code, w.Body)
	}
}

// due reports whether the pages show the notice, now and after a restart.
func (h *shipHost) due() (now, restarted bool) {
	h.t.Helper()
	cfg, err := h.m.store.Load()
	noErr(h.t, err)
	w := h.ts.do(http.MethodGet, "/api/settings", "", withCookie(h.ts))
	return strings.Contains(w.Body.String(), `"remote_notice":true`), loadedSettings(cfg.WebSettings).RemoteNotice
}

// passes moves uam's clock and makes a sweep of the branches on origin.
func (h *shipHost) passes(d time.Duration) {
	h.now.Store(new(h.clock().Add(d)))
	h.m.findRemotes()
	h.m.deleteRemoteBranches()
}

// No branch on origin goes before a page has said that uam does this, and the
// owner has had the time to turn it off.
func TestFirstDeletionOnOriginIsAnnounced(t *testing.T) {
	t.Parallel()
	start := func(t *testing.T) *shipHost {
		h := newShipHost(t, false)
		h.freeze(t)
		h.m.mu.Lock()
		h.m.remoteNotice = remoteNotice{}
		h.m.mu.Unlock()
		h.m.saveRemoteNotice()
		mergedOnHost(t, h)
		h.m.fetchMerged(false)
		if now, _ := h.due(); now {
			t.Fatal("the notice shows while there is nothing to delete on origin")
		}
		return h
	}
	stays := func(t *testing.T, h *shipHost, what string) {
		t.Helper()
		if left := h.remotes(); !h.onRemote(h.branch) || len(left) != 1 || left[0].Tries != 0 || !left[0].Next.IsZero() {
			t.Fatalf("%s: on origin %v, still to do %+v", what, h.onRemote(h.branch), left)
		}
	}
	t.Run("a page shows it", func(t *testing.T) {
		t.Parallel()
		h := start(t)
		h.away()
		h.passes(0)
		stays(t, h, "nobody looked")
		h.passes(72 * time.Hour)
		stays(t, h, "nobody looked for days")
		if now, _ := h.due(); !now {
			t.Fatal("no notice")
		}
		h.saidOnPage("false")
		h.passes(remoteGrace - time.Second)
		stays(t, h, "shown a moment ago")
		h.saidOnPage("false") // another page does not start the time again
		if now, restarted := h.due(); !now || !restarted {
			t.Fatalf("the notice went before anybody closed it: %v, after a restart %v", now, restarted)
		}
		h.passes(time.Second)
		if h.onRemote(h.branch) || len(h.remotes()) != 0 {
			t.Fatal("the branch is still on origin")
		}
		h.saidOnPage("true")
		if now, restarted := h.due(); now || restarted {
			t.Fatalf("closed, it shows: %v, after a restart %v", now, restarted)
		}
	})
	t.Run("turned off in time", func(t *testing.T) {
		t.Parallel()
		h := start(t)
		h.away()
		h.passes(0)
		h.saidOnPage("false")
		if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_remote_branches": true}}); err != nil {
			t.Fatal(err)
		}
		h.passes(72 * time.Hour)
		stays(t, h, "turned off")
		if now, restarted := h.due(); now || restarted {
			t.Fatalf("turned off, it shows: %v, after a restart %v", now, restarted)
		}
		if got := h.clean(); got.Remote != 0 || !h.onRemote(h.branch) {
			t.Fatalf("clean-up = %+v", got)
		}
	})
	// The button names origin, so the click is told enough. The notice still
	// comes, as it also says where new Threads start.
	t.Run("the owner's clean-up", func(t *testing.T) {
		t.Parallel()
		h := start(t)
		if got := h.clean(); got != (CleanResult{Worktrees: 1, Branches: 1, Remote: 1}) {
			t.Fatalf("clean-up = %+v", got)
		}
		waitUntil(t, "the branch on origin to go", func() bool { return !h.onRemote(h.branch) })
		if now, restarted := h.due(); !now || !restarted {
			t.Fatalf("the notice shows: %v, after a restart %v", now, restarted)
		}
	})
}

// The notice's record stays in a state file that is read and written again.
func TestRemoteNoticeIsKept(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	at := time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC)
	for range 2 {
		noErr(t, st.Update(func(cfg *store.Config) error {
			if cfg.WebSettings.RemoteNoticeAt.IsZero() {
				cfg.WebSettings.RemoteNoticeAt, cfg.WebSettings.RemoteNoticeClosed = at, true
			}
			cfg.WebSettings.Ship = !cfg.WebSettings.Ship
			return nil
		}))
	}
	cfg, err := st.Load()
	noErr(t, err)
	if !cfg.WebSettings.RemoteNoticeAt.Equal(at) || !cfg.WebSettings.RemoteNoticeClosed {
		t.Fatalf("kept as %v, %v", cfg.WebSettings.RemoteNoticeAt, cfg.WebSettings.RemoteNoticeClosed)
	}
}

// Who has Threads from an earlier version, and set neither of what the notice
// tells, reads it on the first page after the update, before a branch is due.
func TestNoticeComesWithAnUpdate(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		settings func(s *store.WebSettings)
		threads  int
		want     bool
	}{
		"an update":           {func(*store.WebSettings) {}, 1, true},
		"a new installation":  {func(*store.WebSettings) {}, 0, false},
		"branches stay":       {func(s *store.WebSettings) { s.KeepRemoteBranches = true }, 1, false},
		"threads in a folder": {func(s *store.WebSettings) { s.ThreadsInFolder = true }, 1, false},
		"read already":        {func(s *store.WebSettings) { s.RemoteNoticeAt, s.RemoteNoticeClosed = time.Unix(1, 0), true }, 1, false},
	} {
		var s store.WebSettings
		tc.settings(&s)
		if got := noticeForUpdate(s, tc.threads); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	m, prov, _ := newTestManager(t)
	createSession(t, m, prov)
	if m.Settings().RemoteNotice {
		t.Fatal("the notice shows with the first Thread")
	}
	st := m.store
	noErr(t, m.Shutdown(t.Context()))
	m = NewManager(st, []agentapi.Provider{agenttest.NewProvider("fake", allCaps)})
	noErr(t, m.Start(t.Context()))
	defer func() { _ = m.Shutdown(context.Background()) }()
	if !m.Settings().RemoteNotice {
		t.Fatal("no notice after an update")
	}
	m.RemoteNoticeShown(false)
	if m.remoteTold() {
		t.Fatal("told at once")
	}
}
