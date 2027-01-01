package web

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// savedAt is the time of the last change in the answer: another one in each run.
var savedAt = regexp.MustCompile(`,"changed_at":"[^"]+"`)

func TestGitLabHostSettings(t *testing.T) {
	t.Parallel()
	plain := func(body fmt.Stringer) string { return savedAt.ReplaceAllString(body.String(), "") }
	ts := newTestServer(t, ServerConfig{})
	ts.m.testClient(t).transport = codehosttest.To(codehosttest.New(t, nil).Server)
	auth := withCookie(ts)
	for _, body := range []string{
		`{"gitlab_hosts":null}`,
		`{"gitlab_hosts":[{"host":"https://user@gitlab.example.com/x"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"magic"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com"},{"host":"GitLab.example.com"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com","token":"two words"}]}`,
	} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, auth); w.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s", body, w.Code, w.Body)
		}
	}
	// A host with a port is one of its own; the usual port goes.
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com:8443"},{"host":"gitlab.example.com:443"}]}`, auth); w.Code != http.StatusOK || !strings.Contains(plain(w.Body), `{"host":"gitlab.example.com:8443","token_present":false}`) || !strings.Contains(plain(w.Body), `{"host":"gitlab.example.com","token_present":false}`) {
		t.Fatalf("ports = %d %s", w.Code, w.Body)
	}
	w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":" https://GitLab.Example.com/ ","auth_source":"pat","token":"glpat-secret-value"}]}`, auth)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "glpat-secret") || !strings.Contains(plain(w.Body), `"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"pat","token_present":true}]`) {
		t.Fatalf("save = %d %s", w.Code, w.Body)
	}
	if got := ts.m.glabStatus(t.Context(), ""); got.Hostname != "gitlab.example.com" || got.AuthSource != "pat" {
		t.Fatalf("status after save = %+v", got)
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", auth); strings.Contains(w.Body.String(), "glpat-secret") || !strings.Contains(w.Body.String(), `"token_present":true`) {
		t.Fatalf("get = %s", w.Body)
	}
	// An empty token keeps the saved one, also under another source.
	w = ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"auto","token":""}]}`, auth)
	if w.Code != http.StatusOK || !strings.Contains(plain(w.Body), `"gitlab_hosts":[{"host":"gitlab.example.com","token_present":true}]`) {
		t.Fatalf("keep = %d %s", w.Code, w.Body)
	}
	cfg, err := ts.m.store.Load()
	if err != nil || len(cfg.WebSettings.GitLabHosts) != 1 || cfg.WebSettings.GitLabHosts[0].Token != "glpat-secret-value" {
		t.Fatalf("stored = %+v, %v", cfg.WebSettings.GitLabHosts, err)
	}
	w = ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com","clear_token":true}]}`, auth)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"token_present":false`) {
		t.Fatalf("clear = %d %s", w.Code, w.Body)
	}
	if got := ts.m.glabStatus(t.Context(), ""); got.Hostname != "gitlab.example.com" || got.AuthSource != codehost.SourceNone {
		t.Fatal("a cleared token was still used")
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[]}`, auth); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "gitlab_hosts") {
		t.Fatalf("remove = %d %s", w.Code, w.Body)
	}
}

// Each change of how UAM signs in to a host gives it another time, which every
// page gets with the settings. Nothing else does.
func TestGitLabHostChangedAt(t *testing.T) {
	t.Parallel()
	start := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	host := func(change func(*GitLabHostPatch)) []GitLabHostPatch {
		p := GitLabHostPatch{Host: "gitlab.example.com", AuthSource: "pat"}
		change(&p)
		return []GitLabHostPatch{p, {Host: "other.example.com"}}
	}
	same := func(*GitLabHostPatch) {}
	// As an older version stored them.
	saved := []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "pat", Token: "glpat-one"}, {Host: "other.example.com"}}
	for i, step := range []struct {
		name    string
		change  func(*GitLabHostPatch)
		changes bool
	}{
		{"old data, nothing new", same, false},
		{"a new token", func(p *GitLabHostPatch) { p.Token = "glpat-two" }, true},
		{"nothing new", same, false},
		{"the same token once more", func(p *GitLabHostPatch) { p.Token = "glpat-two" }, true},
		{"another source", func(p *GitLabHostPatch) { p.AuthSource = "auto" }, true},
		{"no token", func(p *GitLabHostPatch) { p.AuthSource, p.ClearToken = "auto", true }, true},
		{"still no token", func(p *GitLabHostPatch) { p.AuthSource, p.ClearToken = "auto", true }, false},
	} {
		// The clock stands still for two changes, and goes back for the others.
		next := mergeGitLabHosts(host(step.change), saved, start.Add(-time.Duration(i/3)*time.Hour))
		before, after := saved[0].ChangedAt, next[0].ChangedAt
		if step.changes != after.After(before) || !step.changes && !after.Equal(before) {
			t.Fatalf("%s: %v after %v", step.name, after, before)
		}
		if !next[1].ChangedAt.IsZero() {
			t.Fatalf("%s: the other host was marked too: %+v", step.name, next[1])
		}
		saved = next
	}
	gone := mergeGitLabHosts([]GitLabHostPatch{{Host: "other.example.com"}}, saved, start)
	if back := mergeGitLabHosts(host(same), gone, start.Add(time.Hour)); !back[0].ChangedAt.After(saved[0].ChangedAt) {
		t.Fatalf("a host that came back has its old time: %+v", back[0])
	}

	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	mark := func(token string) string {
		w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"pat","token":"`+token+`"}]}`, auth)
		at := savedAt.FindString(w.Body.String())
		if w.Code != http.StatusOK || at == "" || strings.Contains(w.Body.String(), "glpat") {
			t.Fatalf("save = %d %s", w.Code, w.Body)
		}
		return at
	}
	one, two := mark("glpat-one"), mark("glpat-two")
	if one == two || mark("") != two {
		t.Fatalf("marks %s, %s", one, two)
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", auth); savedAt.FindString(w.Body.String()) != two {
		t.Fatalf("get = %s", w.Body)
	}
}
