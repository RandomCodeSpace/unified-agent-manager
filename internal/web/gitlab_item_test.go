package web

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// A tip on a link reads one item, of the Thread's GitLab project or another one there.
func TestGitLabItemRoute(t *testing.T) {
	t.Parallel()
	f := newGitLabBackoffFixture(t, func(*http.Request) bool { return true })
	f.setTokens(codehosttest.Token)
	f.answers["projects/shop%2Fwarehouse/issues/57"] = codehosttest.Answer{Body: codehosttest.Issue("shop/warehouse", 5, 57, "Packing", nil)}
	auth := f.ts.login(t, "127.0.0.1:8260")
	at := "/api/sessions/" + f.source.ID + "/gitlab/item?"
	got := f.ts.want(t, http.StatusOK, http.MethodGet, at+"kind=issue&number=57&project=shop%2Fwarehouse", "", auth)
	if body := strings.TrimSpace(got.Body.String()); body != `{"state":"opened","title":"Packing"}` || got.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("item = %s, %v", body, got.Header())
	}
	f.ts.want(t, http.StatusConflict, http.MethodGet, at+"kind=mr&number=3&project=", "", auth)
	f.ts.want(t, http.StatusBadRequest, http.MethodGet, at+"kind=mr&number=x&project=", "", auth)
	gitIn(t, f.repo, "remote", "remove", "origin")
	if got := f.ts.want(t, http.StatusConflict, http.MethodGet, at+"kind=mr&number=3&project=", "", auth); !strings.Contains(got.Body.String(), "no GitLab origin") {
		t.Errorf("without an origin = %s", got.Body)
	}
}

// A read that fails leaves what the last one found, with its time, and says why. Nothing
// is started from it.
func TestGitLabFailedReadKeepsTheLastState(t *testing.T) {
	t.Parallel()
	var refuses atomic.Bool
	f := newGitLabBackoffFixture(t, func(*http.Request) bool { return !refuses.Load() })
	f.setTokens(codehosttest.Token)
	off := map[string]bool{"gitlab_auto_investigate": false}
	_, err := f.m.UpdateSettings(SettingsPatch{Switches: off})
	noErr(t, err)
	good, err := f.m.gitLabState(t.Context(), f.source.ID, true)
	if err != nil || good.Pipeline == nil || good.Error != "" {
		t.Fatalf("first read = %+v, %v", good, err)
	}
	refuses.Store(true)
	off["gitlab_auto_investigate"] = true
	_, err = f.m.UpdateSettings(SettingsPatch{Switches: off})
	noErr(t, err)
	f.advance(time.Hour)
	opens := len(f.prov.Opens())
	for _, refresh := range []bool{true, false} {
		got, err := f.m.gitLabState(t.Context(), f.source.ID, refresh)
		if err != nil || got.Error == "" || got.Pipeline == nil || got.Pipeline.ID != good.Pipeline.ID || len(got.Jobs) != len(good.Jobs) || !got.CheckedAt.Equal(*good.CheckedAt) {
			t.Errorf("refresh %v = %+v, %v", refresh, got, err)
		}
	}
	if n := len(f.prov.Opens()); n != opens {
		t.Errorf("%d threads were started from a failed read", n-opens)
	}
	refuses.Store(false)
	f.setTokens(codehosttest.Token) // git forgot the one that was refused
	f.advance(time.Hour)
	_, err = f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"gitlab_auto_investigate": false}})
	noErr(t, err)
	if got, err := f.m.gitLabState(t.Context(), f.source.ID, true); err != nil || got.Error != "" || got.Pipeline == nil || !got.CheckedAt.After(*good.CheckedAt) {
		t.Errorf("a good read after it = %+v, %v", got, err)
	}
}
