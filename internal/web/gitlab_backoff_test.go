package web

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

type gitLabBackoffFixture struct {
	ts        *testServer
	m         *Manager
	prov      *agenttest.Provider
	creds     *codehosttest.Credentials
	api       *gitLabClient
	repo      string
	projectID string
	sha       string
	source    SessionSummary
	requests  *atomic.Int32
	clockMu   sync.Mutex
	now       time.Time
	hostFills map[string]int
	answers   map[string]codehosttest.Answer
}

func newGitLabBackoffFixture(t *testing.T, accept func(r *http.Request) bool) *gitLabBackoffFixture {
	t.Helper()
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://gitlab.example.com/group/sub/repo.git")
	sha := gitOutput(t, repo, "rev-parse", "HEAD")

	responses := make(map[string]codehosttest.Answer)
	for endpoint, resp := range codehosttest.Answers("main") {
		resp.Body = strings.ReplaceAll(resp.Body, codehosttest.SHA, sha)
		responses[strings.ReplaceAll(endpoint, codehosttest.SHA, sha)] = resp
	}
	responses["user"] = codehosttest.Answer{Body: `{"id":7,"username":"alex","name":"Alex Morgan"}`}

	var requests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		ok := r.Header.Get("PRIVATE-TOKEN") == codehosttest.Token || r.Header.Get("Authorization") == "Bearer "+codehosttest.Token
		if accept != nil {
			ok = accept(r)
		}
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"message":"401 Unauthorized"}`)
			return
		}
		endpoint := strings.TrimPrefix(r.URL.RequestURI(), "/api/v4/")
		resp, found := responses[endpoint]
		if strings.Contains(endpoint, "updated_after=") {
			// The pipeline is new.
			for key, listed := range responses {
				if strings.HasPrefix(key, "projects/42/pipelines?") {
					resp, found = listed, true
				}
			}
		}
		if !found {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if resp.Status != 0 {
			w.WriteHeader(resp.Status)
		}
		_, _ = io.WriteString(w, resp.Body)
	}))
	t.Cleanup(srv.Close)

	f := &gitLabBackoffFixture{
		creds:     &codehosttest.Credentials{Helper: "manager\n"},
		requests:  &requests,
		now:       time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC),
		hostFills: make(map[string]int),
		answers:   responses,
	}
	nowFn := func() time.Time {
		f.clockMu.Lock()
		defer f.clockMu.Unlock()
		return f.now
	}

	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", utilityCaps)
	prov.SetModels(selectionModels(), nil)
	m := NewManager(st, []agentapi.Provider{prov})
	m.now = nowFn

	api := gitLabTestClient(srv)
	api.now = nowFn
	api.getenv = func(string) string { return "" }
	api.hosts = m.gitLabHostSettings
	api.run = func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
		if strings.Join(args, " ") == "credential fill" {
			for line := range strings.SplitSeq(stdin, "\n") {
				if host, ok := strings.CutPrefix(line, "host="); ok {
					f.clockMu.Lock()
					f.hostFills[strings.TrimSpace(host)]++
					f.clockMu.Unlock()
				}
			}
		}
		return f.creds.Run(ctx, dir, stdin, env, name, args...)
	}
	m.useGitLab(t, api)
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })

	s, err := NewServer(ServerConfig{
		Manager: m,
		Token:   testToken,
		Version: "test",
		Assets:  fstest.MapFS{"index.html": {Data: []byte("test")}},
	})
	noErr(t, err)
	t.Cleanup(s.Close)

	// Something automatic acts on the pipelines, so they are read without a page.
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"gitlab_auto_investigate": true}})
	noErr(t, err)
	f.push(t, repo, sha)
	projectID := addProject(t, m, repo)
	source, err := m.Create(CreateRequest{Provider: "fake", ProjectID: projectID, Name: "GitLab Backoff Task"})
	noErr(t, err)
	noErr(t, m.recordGitLabCommit(t.Context(), source.ID, sha, "main"))

	f.ts = &testServer{srv: s, m: m, prov: prov}
	f.m = m
	f.prov = prov
	f.api = api
	f.repo = repo
	f.projectID = projectID
	f.sha = sha
	f.source = source
	return f
}

// push has origin's main be sha since a moment, so that its pipeline is due.
func (f *gitLabBackoffFixture) push(t *testing.T, repo, sha string) {
	t.Helper()
	gitAt(t, f.currentTime().Add(-gitLabAfterPush[0]-time.Second), repo, "update-ref", "--create-reflog", "refs/remotes/origin/main", sha)
}

func (f *gitLabBackoffFixture) advance(d time.Duration) {
	f.clockMu.Lock()
	f.now = f.now.Add(d)
	f.clockMu.Unlock()
}

func (f *gitLabBackoffFixture) currentTime() time.Time {
	f.clockMu.Lock()
	defer f.clockMu.Unlock()
	return f.now
}

func (f *gitLabBackoffFixture) fillsForHost(host string) int {
	f.clockMu.Lock()
	defer f.clockMu.Unlock()
	return f.hostFills[host]
}

func (f *gitLabBackoffFixture) setTokens(tokens ...string) {
	f.creds.Give(tokens...)
}

func (f *gitLabBackoffFixture) addRepoSession(t *testing.T, remote, name string) SessionSummary {
	t.Helper()
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", remote)
	sha := gitOutput(t, repo, "rev-parse", "HEAD")
	f.push(t, repo, sha)
	projectID := addProject(t, f.m, repo)
	sess, err := f.m.Create(CreateRequest{Provider: "fake", ProjectID: projectID, Name: name})
	noErr(t, err)
	noErr(t, f.m.recordGitLabCommit(t.Context(), sess.ID, sha, "main"))
	return sess
}

func TestGitLabMonitorNoAuthBackoffAndPerHostSharing(t *testing.T) {
	t.Parallel()
	f := newGitLabBackoffFixture(t, nil)
	// Second repo on the same host and third repo on a different host.
	f.addRepoSession(t, "https://gitlab.example.com/group/second.git", "Second Same Host")
	f.addRepoSession(t, "https://gitlab.other.com/team/app.git", "Different Host")

	beforeExample := f.fillsForHost("gitlab.example.com")
	beforeOther := f.fillsForHost("gitlab.other.com")

	// First monitor pass hits codehost.ErrNoCredentials once per host, skipping the
	// second repo on gitlab.example.com within the very same pass.
	f.m.gitLabMonitorPass(t.Context())
	if got := f.fillsForHost("gitlab.example.com") - beforeExample; got != 1 {
		t.Fatalf("gitlab.example.com fills on pass 1 = %d, want 1", got)
	}
	if got := f.fillsForHost("gitlab.other.com") - beforeOther; got != 1 {
		t.Fatalf("gitlab.other.com fills on pass 1 = %d, want 1", got)
	}
	if !f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("expected unauthenticated backoff to be active for gitlab.example.com")
	}

	// Second monitor pass one minute later skips credential resolution entirely.
	f.advance(time.Minute)
	f.m.gitLabMonitorPass(t.Context())
	if got := f.fillsForHost("gitlab.example.com") - beforeExample; got != 1 {
		t.Fatalf("gitlab.example.com fills on pass 2 = %d, want 1", got)
	}
	if got := f.fillsForHost("gitlab.other.com") - beforeOther; got != 1 {
		t.Fatalf("gitlab.other.com fills on pass 2 = %d, want 1", got)
	}
}

func TestGitLabMonitorNoAuthBackoffExpires(t *testing.T) {
	t.Parallel()
	f := newGitLabBackoffFixture(t, nil)
	before, _ := f.creds.Counts()

	f.m.gitLabMonitorPass(t.Context())
	fills, _ := f.creds.Counts()
	if fills != before+1 {
		t.Fatalf("pass 1 fills = %d, want %d", fills, before+1)
	}

	// Credentials appear before backoff expires; monitor stays backed off until expiry.
	f.setTokens(codehosttest.Token)
	f.advance(10*time.Minute - time.Second)
	f.m.gitLabMonitorPass(t.Context())
	if fills, _ = f.creds.Counts(); fills != before+1 {
		t.Fatalf("pass before expiry invoked credential helper: fills=%d, want %d", fills, before+1)
	}
	if state, err := f.m.gitLabState(t.Context(), f.source.ID, false); err != nil || state.Pipeline != nil {
		t.Fatalf("expected no pipeline before backoff expiry, got %+v, %v", state, err)
	}

	// Once gitLabNoAuthBackoff has elapsed, monitor retries and loads the pipeline.
	f.advance(time.Second)
	f.m.gitLabMonitorPass(t.Context())
	if fills, _ = f.creds.Counts(); fills != before+2 {
		t.Fatalf("pass after expiry did not retry credentials: fills=%d, want %d", fills, before+2)
	}
	state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
	if err != nil || state.Pipeline == nil || state.Pipeline.ID != 91 || state.Error != "" {
		t.Fatalf("pipeline after backoff expiry = %+v, %v", state, err)
	}
	if f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("backoff stayed active after successful poll")
	}
}

func TestGitLabMonitorNoAuthBackoffClearedBySettings(t *testing.T) {
	t.Parallel()
	t.Run("saving-pat", func(t *testing.T) {
		t.Parallel()
		f := newGitLabBackoffFixture(t, nil)
		before, _ := f.creds.Counts()

		f.m.gitLabMonitorPass(t.Context())
		f.m.gitLabMonitorPass(t.Context())
		if fills, _ := f.creds.Counts(); fills != before+1 {
			t.Fatalf("expected backoff after pass 1: fills=%d, want %d", fills, before+1)
		}

		// PATCH /api/settings triggers m.host.Forget() and clears backoff immediately.
		body := `{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"pat","token":"` + codehosttest.Token + `"}]}`
		if w := f.ts.do(http.MethodPatch, "/api/settings", body, withCookie(f.ts)); w.Code != http.StatusOK {
			t.Fatalf("PATCH /api/settings = %d %s", w.Code, w.Body)
		}
		if f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("PATCH /api/settings did not clear unauthenticated backoff")
		}

		// Without advancing the clock, the next monitor pass immediately fetches the pipeline.
		f.m.gitLabMonitorPass(t.Context())
		state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
		if err != nil || state.Pipeline == nil || state.Pipeline.ID != 91 || state.Error != "" {
			t.Fatalf("pipeline after settings save = %+v, %v", state, err)
		}
	})

	t.Run("saving-unchanged-hosts", func(t *testing.T) {
		t.Parallel()
		f := newGitLabBackoffFixture(t, nil)
		before, _ := f.creds.Counts()

		f.m.gitLabMonitorPass(t.Context())
		if !f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("expected backoff after pass 1")
		}

		// User signed in externally and clicked Save in GitLab settings (unchanged list).
		f.setTokens(codehosttest.Token)
		if w := f.ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[]}`, withCookie(f.ts)); w.Code != http.StatusOK {
			t.Fatalf("PATCH /api/settings = %d %s", w.Code, w.Body)
		}
		if f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("unchanged gitlab_hosts save did not clear backoff")
		}

		f.m.gitLabMonitorPass(t.Context())
		if fills, _ := f.creds.Counts(); fills != before+2 {
			t.Fatalf("fills after settings clear = %d, want %d", fills, before+2)
		}
		state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
		if err != nil || state.Pipeline == nil || state.Pipeline.ID != 91 {
			t.Fatalf("pipeline after unchanged settings save = %+v, %v", state, err)
		}
	})
}

func TestGitLabMonitorNoAuthBackoffClearedByManualRefresh(t *testing.T) {
	t.Parallel()
	f := newGitLabBackoffFixture(t, nil)
	before, _ := f.creds.Counts()

	f.m.gitLabMonitorPass(t.Context())
	if !f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("expected backoff after pass 1")
	}

	// Explicit refresh while still unauthenticated must NOT skip credential resolution.
	w := f.ts.do(http.MethodPost, "/api/sessions/"+f.source.ID+"/gitlab/refresh", "", withCookie(f.ts))
	if w.Code != http.StatusOK {
		t.Fatalf("manual refresh = %d %s", w.Code, w.Body)
	}
	var first GitLabPipelineState
	noErr(t, json.Unmarshal(w.Body.Bytes(), &first))
	if !strings.Contains(first.Error, "no GitLab credentials") {
		t.Fatalf("manual refresh error = %q", first.Error)
	}
	if fills, _ := f.creds.Counts(); fills != before+2 {
		t.Fatalf("manual refresh skipped credential helper: fills=%d, want %d", fills, before+2)
	}
	if f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("manual refresh should not leave background backoff active")
	}

	// Re-arm backoff via background monitor pass, then provide credentials and
	// verify explicit refresh bypasses and clears backoff immediately.
	f.m.gitLabMonitorPass(t.Context())
	f.m.gitLabMonitorPass(t.Context())
	if fills, _ := f.creds.Counts(); fills != before+3 {
		t.Fatalf("re-armed backoff fills = %d, want %d", fills, before+3)
	}

	f.setTokens(codehosttest.Token)
	w = f.ts.do(http.MethodPost, "/api/sessions/"+f.source.ID+"/gitlab/refresh", "", withCookie(f.ts))
	if w.Code != http.StatusOK {
		t.Fatalf("manual refresh with credentials = %d %s", w.Code, w.Body)
	}
	var refreshed GitLabPipelineState
	noErr(t, json.Unmarshal(w.Body.Bytes(), &refreshed))
	if refreshed.Pipeline == nil || refreshed.Pipeline.ID != 91 || refreshed.Error != "" {
		t.Fatalf("refreshed state = %+v", refreshed)
	}
	// Refresh replaces the whole state in the thread header. Without the
	// same project as a page load, the pipeline and its open menu disappear.
	w = f.ts.do(http.MethodGet, "/api/sessions/"+f.source.ID+"/gitlab", "", withCookie(f.ts))
	var loaded GitLabPipelineState
	noErr(t, json.Unmarshal(w.Body.Bytes(), &loaded))
	if loaded.Origin == nil || refreshed.Origin == nil || *refreshed.Origin != *loaded.Origin {
		t.Fatalf("GitLab origin after refresh = %+v, after page load = %+v", refreshed.Origin, loaded.Origin)
	}
	if f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("manual refresh did not clear unauthenticated backoff")
	}
}

func TestGitLabMonitorNoAuthBackoffClearedByCheckAccess(t *testing.T) {
	t.Parallel()
	f := newGitLabBackoffFixture(t, nil)
	before, _ := f.creds.Counts()

	f.m.gitLabMonitorPass(t.Context())
	f.m.gitLabMonitorPass(t.Context())
	if fills, _ := f.creds.Counts(); fills != before+1 {
		t.Fatalf("expected backoff after pass 1: fills=%d, want %d", fills, before+1)
	}

	// Credentials appear externally; GET /api/glab must never skip and must clear backoff.
	f.setTokens(codehosttest.Token)
	w := f.ts.do(http.MethodGet, "/api/glab?project_id="+f.projectID, "", withCookie(f.ts))
	if w.Code != http.StatusOK {
		t.Fatalf("GET /api/glab = %d %s", w.Code, w.Body)
	}
	var status codehost.Status
	noErr(t, json.Unmarshal(w.Body.Bytes(), &status))
	if !status.Authenticated || status.AuthSource != "gcm" || status.Username != "alex" {
		t.Fatalf("check access status = %+v", status)
	}
	if f.m.host.LacksSignIn("gitlab.example.com") {
		t.Fatal("GET /api/glab did not clear unauthenticated backoff")
	}

	// Next background pass runs immediately without waiting for gitLabNoAuthBackoff.
	f.m.gitLabMonitorPass(t.Context())
	state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
	if err != nil || state.Pipeline == nil || state.Pipeline.ID != 91 || state.Error != "" {
		t.Fatalf("pipeline after check access = %+v, %v", state, err)
	}
}

func TestGitLabMonitorAuthErrorDoesNotBackoffAndPreservesGCMRefresh(t *testing.T) {
	t.Parallel()

	t.Run("401-does-not-trigger-no-auth-backoff", func(t *testing.T) {
		t.Parallel()
		f := newGitLabBackoffFixture(t, func(*http.Request) bool { return false })
		f.setTokens("oauth-one", "oauth-two", "oauth-three")

		reqsBefore := f.requests.Load()
		f.m.gitLabMonitorPass(t.Context())
		reqsAfterPass1 := f.requests.Load()
		if reqsAfterPass1 <= reqsBefore {
			t.Fatalf("pass 1 did not reach GitLab API: %d -> %d", reqsBefore, reqsAfterPass1)
		}
		if f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("401 Unauthorized must not trigger unauthenticated monitor backoff")
		}
		state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
		if err != nil || !strings.Contains(state.Error, "authentication expired") {
			t.Fatalf("401 state = %+v, %v", state, err)
		}

		// A later pass is NOT suppressed by unauthenticated backoff.
		f.advance(codehost.Spread(time.Hour) + time.Hour/10)
		f.m.gitLabMonitorPass(t.Context())
		if f.requests.Load() <= reqsAfterPass1 {
			t.Fatalf("pass 2 was unexpectedly backed off after 401: requests=%d", f.requests.Load())
		}
		if f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("401 Unauthorized on pass 2 must not trigger unauthenticated monitor backoff")
		}
	})

	t.Run("401-gcm-refresh-and-single-retry", func(t *testing.T) {
		t.Parallel()
		const freshOAuth = "fresh-oauth-token"
		var expired atomic.Bool
		f := newGitLabBackoffFixture(t, func(r *http.Request) bool {
			return !expired.Load() || r.Header.Get("Authorization") == "Bearer "+freshOAuth
		})
		f.setTokens("stale-oauth", freshOAuth)
		fillsBefore, rejectsBefore := f.creds.Counts()

		// A look at the sign-in keeps the GCM token, which then goes stale before a
		// background monitor pass.
		if status := f.m.glabStatus(t.Context(), f.repo); status.AuthSource != "gcm" || !status.Authenticated {
			t.Fatalf("status = %+v", status)
		}
		expired.Store(true)
		f.m.gitLabMonitorPass(t.Context())

		fills, rejects := f.creds.Counts()
		if fills-fillsBefore != 2 || len(rejects)-len(rejectsBefore) != 1 {
			t.Fatalf("GCM refresh delta fills=%d rejects=%d, want 2 and 1", fills-fillsBefore, len(rejects)-len(rejectsBefore))
		}
		if f.m.host.LacksSignIn("gitlab.example.com") {
			t.Fatal("GCM 401 refresh must not arm unauthenticated backoff")
		}
		state, err := f.m.gitLabState(t.Context(), f.source.ID, false)
		if err != nil || state.Pipeline == nil || state.Pipeline.ID != 91 || state.Error != "" {
			t.Fatalf("pipeline after GCM 401 refresh = %+v, %v", state, err)
		}
	})
}
