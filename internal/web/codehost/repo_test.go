package codehost

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

func TestWebURLOf(t *testing.T) {
	t.Parallel()
	gate := Repo{Host: "ssh.example.com", Path: "group/sub/repo"}
	for _, tc := range []struct{ name, raw, want string }{
		{"ssh host differs", "https://gitlab.example.com/group/sub/repo", "https://gitlab.example.com/group/sub/repo"},
		{"port", "https://gitlab.example.com:8443/group/sub/repo", "https://gitlab.example.com:8443/group/sub/repo"},
		{"sub-path", "https://example.com/gitlab/group/sub/repo/", "https://example.com/gitlab/group/sub/repo"},
		{"http", "http://gitlab.example.com/group/sub/repo", "http://gitlab.example.com/group/sub/repo"},
		{"case", "https://GitLab.Example.com/Group/Sub/Repo", "https://gitlab.example.com/group/sub/repo"},
		{"other project", "https://gitlab.example.com/group/other", ""},
		{"user", "https://user:secret@gitlab.example.com/group/sub/repo", ""},
		{"scheme", "javascript://gitlab.example.com/group/sub/repo", ""},
		{"no host", "https:///group/sub/repo", ""},
		{"query", "https://gitlab.example.com/group/sub/repo?x=1", ""},
		{"fragment", "https://gitlab.example.com/group/sub/repo#x", ""},
		{"empty", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := webURLOf(gate, tc.raw); got != tc.want {
				t.Fatalf("webURLOf = %q, want %q", got, tc.want)
			}
		})
	}
}

// Find reads the web address once per origin remote URL, again when the
// remote changes, and falls back to the remote's address when GitLab
// refuses or the read fails.
func TestFindReadsTheWebAddressOnce(t *testing.T) {
	t.Parallel()
	var reads atomic.Int32
	var web, token atomic.Value
	web.Store("")
	token.Store("")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != codehosttest.Token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		reads.Add(1)
		if web.Load() == "busy" {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = io.WriteString(w, `{"web_url":"`+web.Load().(string)+`"}`)
	}))
	t.Cleanup(srv.Close)
	api := gitLabTestClient(srv)
	api.getenv = func(name string) string {
		if name == "GITLAB_HOST" {
			return "ssh.example.com"
		}
		if name == "GITLAB_TOKEN" {
			return token.Load().(string)
		}
		return ""
	}
	set := func(tok, url string) {
		token.Store(tok)
		web.Store(url)
	}
	dir := glabTestRepo(t, "git@ssh.example.com:group/repo.git")
	clock := newClock()
	api.now = clock.Now
	read := func() Repo {
		t.Helper()
		gate, err := api.Repo(t.Context(), dir)
		noErr(t, err)
		gate, _ = gate.Find(t.Context())
		return gate
	}
	set("", "")
	if gate := read(); gate.Web != "" || gate.URL() != "https://ssh.example.com/group/repo" || reads.Load() != 0 {
		t.Fatalf("signed out = %q %q, %d reads", gate.Web, gate.URL(), reads.Load())
	}
	set(codehosttest.Token, "https://gitlab.example.com:8443/gitlab/group/repo")
	if gate := read(); gate.Web != "https://gitlab.example.com:8443/gitlab/group/repo" || reads.Load() != 1 {
		t.Fatalf("signed in = %q, %d reads", gate.Web, reads.Load())
	}
	set(codehosttest.Token, "https://changed.example.com/group/repo")
	if gate := read(); gate.Web != "https://gitlab.example.com:8443/gitlab/group/repo" || reads.Load() != 1 {
		t.Fatalf("cached = %q, %d reads", gate.Web, reads.Load())
	}
	glabTestGit(t, dir, "remote", "set-url", "origin", "https://ssh.example.com/group/repo.git")
	clock.Later(keepClick)
	if gate := read(); gate.Web != "https://changed.example.com/group/repo" || reads.Load() != 2 {
		t.Fatalf("after the remote changed = %q, %d reads", gate.Web, reads.Load())
	}
	glabTestGit(t, dir, "remote", "set-url", "origin", "https://ssh.example.com/group/repo")
	clock.Later(keepClick)
	set(codehosttest.Token, "https://other.example.com/group/elsewhere")
	if gate := read(); gate.Web != "" || gate.URL() != "https://ssh.example.com/group/repo" || reads.Load() != 3 {
		t.Fatalf("bad web_url = %q %q, %d reads", gate.Web, gate.URL(), reads.Load())
	}
}

// A repository on github.com has gh, and each other one glab with the token of the
// service's environment only where that is for its host.
func TestRepoOfEachHost(t *testing.T) {
	t.Parallel()
	var ran []string
	c := New(Options{
		Git: runGit, Getenv: func(string) string { return "" }, LookPath: notInstalled,
		GH: func(_ context.Context, dir string, args ...string) (string, error) {
			ran = append(ran, "gh "+strings.Join(args, " "))
			return dir, nil
		},
		Glab: func(_ context.Context, dir string, env []string, args ...string) (string, error) {
			ran = append(ran, fmt.Sprintf("glab %s %d", strings.Join(args, " "), len(env)))
			return dir, nil
		},
	})
	for _, tc := range []struct{ remote, arg, url, issue, key string }{
		{"git@github.com:o/r.git", "github.com/o/r", "https://github.com/o/r", "https://github.com/o/r/issues/12", "github.com\n\no/r"},
		{"ssh://git@git.example:2222/team/app", "https://git.example/team/app", "https://git.example/team/app", "https://git.example/team/app/-/issues/12", "git.example\nhttps://git.example\nteam/app"},
		{"https://[2001:db8::1]:8443/team/app", "https://[2001:db8::1]:8443/team/app", "https://[2001:db8::1]:8443/team/app", "https://[2001:db8::1]:8443/team/app/-/issues/12", "[2001:db8::1]:8443\nhttps://[2001:db8::1]:8443\nteam/app"},
	} {
		dir := glabTestRepo(t, tc.remote)
		r, err := c.Repo(t.Context(), dir)
		r = r.Placed(t.Context())
		if err != nil || r.Arg() != tc.arg || r.URL() != tc.url || r.issueURL(12) != tc.issue || r.Key() != tc.key || r.GitHub() != strings.HasPrefix(tc.arg, "github.com") {
			t.Errorf("%s = %+v, %v: %s, %s, %s, %q", tc.remote, r, err, r.Arg(), r.URL(), r.issueURL(12), r.Key())
		}
		if out, err := r.cli(t.Context(), "issue", "list"); err != nil || out != dir {
			t.Errorf("%s ran in %q, %v", tc.remote, out, err)
		}
		if r.GitHub() {
			found, err := r.Find(t.Context())
			signedIn, signInErr := r.FindSignedIn(t.Context())
			if err != nil || signInErr != nil || found != r || signedIn != r {
				t.Errorf("GitLab was asked for %+v", r)
			}
		}
	}
	if want := []string{"gh issue list", "glab issue list 4", "glab issue list 4"}; !slices.Equal(ran, want) {
		t.Errorf("ran %q, want %q", ran, want)
	}
	if out, err := c.GH(t.Context(), "/", "--version"); err != nil || out != "/" {
		t.Errorf("gh = %q, %v", out, err)
	}
	for _, dir := range []string{t.TempDir(), glabTestRepo(t, "/srv/git/app.git")} {
		if r, err := c.Repo(t.Context(), dir); !errors.Is(err, ErrNoHost) || r != (Repo{}) {
			t.Errorf("a repository without a host = %+v, %v", r, err)
		}
	}
}

// Another project of the same GitLab, and the addresses that are on it.
func TestOtherProjectsOfAGitLab(t *testing.T) {
	t.Parallel()
	r := Repo{Host: "git.example", Path: "team/app", Web: "https://web.example/tools/team/app", ID: 4, ForkOf: 7, base: "https://git.example:8443/tools"}
	for _, tc := range []struct {
		path string
		id   int64
		ok   bool
	}{{"Team/App", 0, false}, {"team/renamed", 4, false}, {"shop/list", 5, true}, {"shop/list", 0, true}} {
		other := r.other(tc.path, tc.id)
		if !tc.ok && other != r || tc.ok && (other.Path != tc.path || other.own != r.Path || other.Web != "" || other.ID != 0 || other.ForkOf != 0 || other.base != r.base) {
			t.Errorf("%s = %+v", tc.path, other)
		}
	}
	for raw, want := range map[string]string{
		"https://web.example/tools/shop/list/-/issues/5":       "/shop/list/-/issues/5",
		"https://web.example:443/Tools/shop/list":              "/shop/list",
		"https://git.example:8443/tools/shop/list":             "/shop/list",
		"https://git.example/tools/shop/list":                  "",
		"https://web.example/shop/list":                        "",
		"https://elsewhere.example/tools/shop/list/-/issues/5": "",
	} {
		u, err := url.Parse(raw)
		noErr(t, err)
		path, here, ok := r.below(u)
		if path != want || ok != (want != "") || here != "web.example/tools" {
			t.Errorf("%s = %q, %q, %v", raw, path, here, ok)
		}
	}
}

// Without a project the GitLab to look at is the first that uam is told of.
func TestDefaultHost(t *testing.T) {
	t.Parallel()
	c := New(Options{Getenv: func(string) string { return "" }, LookPath: notInstalled})
	if got := c.DefaultHost(t.Context()); got != "" || c.GlabInstalled() {
		t.Fatalf("default host = %q", got)
	}
	c.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": "https://Git.example:8443/"}[name] }
	at := c.DefaultHost(t.Context())
	if r := c.At(t.Context(), at); at != "git.example:8443" || r.Host != "git.example" || r.SignIn() != at || r.api() != "https://"+at {
		t.Fatalf("%q = %+v", at, r)
	}
	// A GitLab at another port of github.com is not GitHub, and has a sign-in of its own.
	if r := c.At(t.Context(), "github.com:8443"); r.GitHub() || r.SignIn() != "github.com:8443" {
		t.Fatalf("a GitLab on github.com = %+v", r)
	}
	tools(map[string]string{"glab config get host": "glab.example:8443\n"})(c)
	c.getenv = func(string) string { return "" }
	if got := c.DefaultHost(t.Context()); got != "glab.example:8443" || !c.GlabInstalled() {
		t.Fatalf("glab's default host = %q", got)
	}
}

// Repo says what the origin says and runs no glab. Placed asks glab where that GitLab is,
// and once only.
func TestRepoIsPlacedLater(t *testing.T) {
	t.Parallel()
	c := New(Options{Git: runGit})
	tools(map[string]string{"glab config get subfolder --host git.corp.example": "git~lab\n"})(c)
	helper, runs := c.helper, 0
	c.helper = func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
		runs++
		return helper(ctx, dir, stdin, env, name, args...)
	}
	r, err := c.Repo(t.Context(), glabTestRepo(t, "https://git.corp.example/git~lab/team/app.git"))
	if err != nil || r.Path != "git~lab/team/app" || runs != 0 {
		t.Fatalf("Repo = %+v, %v, after %d runs", r, err, runs)
	}
	placed := r.Placed(t.Context())
	if placed.Path != "team/app" || placed.URL() != "https://git.corp.example/git~lab/team/app" || runs == 0 {
		t.Fatalf("placed = %+v after %d runs", placed, runs)
	}
	if again := placed.Placed(t.Context()); again != placed {
		t.Fatalf("placed again = %+v", again)
	}
}
