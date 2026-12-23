package web

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestProjectWebURLFromRemote(t *testing.T) {
	t.Parallel()
	for remote, want := range map[string]string{
		"https://github.com/org/repo.git":                                   "https://github.com/org/repo",
		"git@github.com:org/repo.git":                                       "https://github.com/org/repo",
		"https://gitlab.example.com/group/sub/project.git":                  "https://gitlab.example.com/group/sub/project",
		"git@gitlab.example.com:group/sub/project.git":                      "https://gitlab.example.com/group/sub/project",
		"ssh://git@gitlab.example.com:2222/group/sub/project.git":           "https://gitlab.example.com/group/sub/project",
		"https://user:secret@gitlab.example.com:8443/group/sub/project.git": "https://gitlab.example.com:8443/group/sub/project",
		"":                        "",
		"/srv/git/repo.git":       "",
		"file:///srv/git/repo":    "",
		"https://github.com/repo": "",
	} {
		link, _ := branchLinkFromRemote(remote)
		if got := projectWebURL(link); got != want {
			t.Errorf("remote %q = %q, want %q", remote, got, want)
		}
	}
}

func TestProjectWebURLFromBranchLink(t *testing.T) {
	t.Parallel()
	for link, want := range map[string]string{
		"https://github.com/org/repo/tree/{branch}":              "https://github.com/org/repo",
		"https://code.example.com:8443/team/app/-/tree/{branch}": "https://code.example.com:8443/team/app",
		// Another shape names no project page.
		"https://bitbucket.org/org/repo/src/{branch}":      "",
		"https://code.example.com/repo?at=x/tree/{branch}": "",
		"https://code.example.com/repo#x/tree/{branch}":    "",
		"": "",
		// Unsafe: the branch link's own checks.
		"http://github.com/org/repo/tree/{branch}":              "",
		"https://user:secret@github.com/org/repo/tree/{branch}": "",
		"https:///org/repo/tree/{branch}":                       "",
		"javascript:alert(1)/tree/{branch}":                     "",
		"https://github.com/org/repo/tree/main":                 "",
		"https://github.com/{branch}/repo/tree/{branch}":        "",
	} {
		if got := projectWebURL(link); got != want {
			t.Errorf("branch link %q = %q, want %q", link, got, want)
		}
	}
}

// The Project's JSON carries its web address: from the branch link, else
// from the origin remote read locally; none when uam knows neither.
func TestProjectJSONCarriesWebURL(t *testing.T) {
	t.Parallel()
	dir, run := branchLinkRepo(t, "git@github.com:org/repo.git")
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	p, err := ts.m.AddProject(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	listed := func() any {
		t.Helper()
		ts.m.refreshBranches(context.Background(), true, p.ID)
		w := ts.do(http.MethodGet, "/api/projects", "", auth)
		var out struct {
			Projects []map[string]any `json:"projects"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out.Projects) != 2 || out.Projects[1]["id"] != p.ID {
			t.Fatalf("projects = %d %s", w.Code, w.Body)
		}
		return out.Projects[1]["web_url"]
	}
	patch := func(link, want string) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"branch_link": link})
		w := ts.do(http.MethodPatch, "/api/projects/"+p.ID, string(body), auth)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"web_url":"`+want+`"`) {
			t.Fatalf("patch %q = %d %s, want web_url %q", link, w.Code, w.Body, want)
		}
	}
	if got := listed(); got != "https://github.com/org/repo" {
		t.Fatalf("detected link's address = %v", got)
	}
	// The owner's link on another host wins over the remote.
	patch("https://code.example.com/team/app/-/tree/{branch}", "https://code.example.com/team/app")
	// A link of another shape, or none: the origin remote gives the address.
	patch("https://code.example.com/browse/app?at={branch}", "https://github.com/org/repo")
	patch("", "https://github.com/org/repo")
	run("remote", "remove", "origin")
	if got := listed(); got != nil {
		t.Fatalf("address without an origin = %v", got)
	}
}
