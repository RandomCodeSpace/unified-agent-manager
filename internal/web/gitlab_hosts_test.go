package web

import (
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

func TestGitLabHostSettings(t *testing.T) {
	t.Parallel()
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
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com:8443"},{"host":"gitlab.example.com:443"}]}`, auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `{"host":"gitlab.example.com:8443","token_present":false}`) || !strings.Contains(w.Body.String(), `{"host":"gitlab.example.com","token_present":false}`) {
		t.Fatalf("ports = %d %s", w.Code, w.Body)
	}
	w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":" https://GitLab.Example.com/ ","auth_source":"pat","token":"glpat-secret-value"}]}`, auth)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "glpat-secret") || !strings.Contains(w.Body.String(), `"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"pat","token_present":true}]`) {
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
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"gitlab_hosts":[{"host":"gitlab.example.com","token_present":true}]`) {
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
