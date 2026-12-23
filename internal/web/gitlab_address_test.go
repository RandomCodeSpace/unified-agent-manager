package web

import (
	"cmp"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// ownGitLab is a company's own GitLab: one server that answers git and the API
// for the project of a shipHost, wherever it is told to be.
type ownGitLab struct {
	h *shipHost
	// host is the address the API has to be asked at, "" for any, folder the
	// subfolder GitLab is in, and path the project's.
	host, folder, path string
	ssh                string // the project's ssh address
	says               string // folder as GitLab itself writes it, when not as above

	mu     sync.Mutex
	stray  []string // what was asked elsewhere on the server
	forkOf int64
	above  []any // the merge requests of the project it is a fork of
	hidden bool  // those cannot be read
	lost   bool  // no project is there for this account
	reads  bool  // the account may only read
	pushes int
}

func (g *ownGitLab) set(change func(g *ownGitLab)) {
	g.mu.Lock()
	defer g.mu.Unlock()
	change(g)
}

func (g *ownGitLab) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := g.folder + "/" + g.path + ".git/"
	if strings.HasPrefix(r.URL.Path, path) {
		if strings.HasSuffix(r.URL.RawQuery, "git-receive-pack") {
			g.mu.Lock()
			g.pushes++
			reads := g.reads
			g.mu.Unlock()
			if reads {
				w.Header().Set("Content-Type", "text/plain; charset=UTF-8")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte("You are not allowed to push code to this project."))
				return
			}
		}
		r.URL.Path = "/" + filepath.Base(g.h.bare) + "/" + strings.TrimPrefix(r.URL.Path, path)
		(&cgi.Handler{Path: filepath.Join(gitOutput(g.h.t, g.h.repo, "--exec-path"), "git-http-backend"),
			Env: []string{"GIT_PROJECT_ROOT=" + filepath.Dir(g.h.bare), "GIT_HTTP_EXPORT_ALL=1", "REMOTE_USER=me"}}).ServeHTTP(w, r)
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	endpoint, ok := strings.CutPrefix(r.URL.RequestURI(), g.folder+"/api/v4/")
	if !ok || g.host != "" && r.Host != g.host {
		g.stray = append(g.stray, r.Host+r.URL.RequestURI())
		http.NotFound(w, r)
		return
	}
	project := "projects/" + strings.ReplaceAll(g.path, "/", "%2F")
	scheme := "http://"
	if r.TLS != nil {
		scheme = "https://"
	}
	switch {
	case strings.HasPrefix(endpoint, "projects/7/merge_requests?state=opened&"):
		if g.hidden {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(append([]any{}, g.above...))
	case g.lost || strings.HasPrefix(endpoint, "projects/") && !strings.HasPrefix(endpoint, project) && !strings.HasPrefix(endpoint, "projects/42/"):
		http.NotFound(w, r)
	case endpoint == project:
		answer := map[string]any{"id": 42, "path_with_namespace": g.path, "web_url": scheme + r.Host + cmp.Or(g.says, g.folder) + "/" + g.path, "ssh_url_to_repo": g.ssh}
		if g.forkOf != 0 {
			answer["forked_from_project"] = map[string]any{"id": g.forkOf}
		}
		_ = json.NewEncoder(w).Encode(answer)
	default:
		r.RequestURI = "/api/v4/projects/o%2Fr" + strings.TrimPrefix(endpoint, project)
		r.URL.Path, r.URL.RawPath, r.URL.RawQuery = r.RequestURI, "", ""
		if path, query, ok := strings.Cut(r.RequestURI, "?"); ok {
			r.URL.Path, r.URL.RawQuery = path, query
		}
		r.URL.Opaque = r.URL.Path // RequestURI gives this as it is
		g.h.gitLab(w, r)
	}
}

// newOwnGitLab is a Thread's repository whose origin is remote on g; HOST in
// remote is the address of the server.
func newOwnGitLab(t *testing.T, g *ownGitLab, remote string, setup func(c *gitLabClient)) *shipHost {
	t.Helper()
	h := newShipHost(t, false)
	h.freeze(t)
	g.h = h
	gitIn(t, h.bare, "config", "http.receivepack", "true")
	web := strings.HasPrefix(remote, "http")
	srv := httptest.NewUnstartedServer(g)
	if web {
		srv.Start()
	} else {
		srv.StartTLS()
	}
	t.Cleanup(srv.Close)
	at := srv.Listener.Addr().String()
	api := gitLabTestClient(srv)
	api.baseURL = "" // the address is what is tested
	// Every name is this server.
	api.http.Transport = &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "tcp", at)
		},
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // #nosec G402 -- the test's own server
	}
	api.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": gitLabFakeToken, "GITLAB_HOST": at}[name]
	}
	if setup != nil {
		setup(api)
	}
	h.m.glab.useClient(api)
	gitIn(t, h.repo, "remote", "set-url", "origin", strings.Replace(remote, "HOST", at, 1))
	return h
}

// known has c know a GitLab host as Settings → GitLab does.
func known(host string) func(c *gitLabClient) {
	return func(c *gitLabClient) {
		c.getenv = func(string) string { return "" }
		c.hosts = func() []store.WebGitLabHost {
			return []store.WebGitLabHost{{Host: "gitlab.com", Token: "glpat-public"}, {Host: host, Token: gitLabFakeToken}}
		}
	}
}

// tools has c find glab and ssh, which answer as said says.
func tools(said map[string]string) func(c *gitLabClient) {
	return func(c *gitLabClient) {
		c.lookPath = func(name string) (string, error) { return name, nil }
		c.run = func(_ context.Context, _, _ string, _ []string, name string, args ...string) (string, error) {
			if out, ok := said[name+" "+strings.Join(args, " ")]; ok {
				return out, nil
			}
			return "", errors.New("not said")
		}
	}
}

// A project has one name, whatever its origin: for the Ship and the merge of a
// request, for the issues and for the pipelines. It is the one that has the
// sign-in.
func TestOneNameForAProject(t *testing.T) {
	t.Parallel()
	const at = "gitlab.corp.example:8443"
	g := &ownGitLab{host: at, path: "group/sub/project", ssh: "ssh://git@ssh.corp.example:2222/group/sub/project.git"}
	h := newOwnGitLab(t, g, g.ssh, known(at))
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state = "opened" })
	if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"open_issues": true}}); err != nil {
		t.Fatal(err)
	}
	names := map[string]string{}
	for _, remote := range []string{g.ssh, "https://" + at + "/group/sub/project.git"} {
		names["Ship of "+remote] = h.m.shipRepo(t.Context(), h.wt, remote, g.path)
	}
	req, err := h.m.findRequest(t.Context(), h.wt, h.branch, "main", false)
	if err != nil || req == nil {
		t.Fatalf("request = %+v, %v", req, err)
	}
	names["merge"] = req.repo
	h.m.mu.Lock()
	project := h.m.sessions[h.id].projectID
	h.m.mu.Unlock()
	issues, ok, err := h.m.issueRepo(t.Context(), project)
	if !ok || err != nil {
		t.Fatalf("issues = %+v, %v", issues, err)
	}
	names["issues"] = issues.arg()
	_, _, gate, _, err := h.m.gitLabSelection(t.Context(), h.id)
	noErr(t, err)
	names["pipelines"] = gate.repoArg()
	for of, name := range names {
		if name != "https://"+at+"/group/sub/project" {
			t.Errorf("%s: %s", of, name)
		}
	}
}

// A merged branch goes, here and on origin, from a GitLab wherever a company
// has it. The branch was squashed, and its file changed again since, so only
// GitLab's word proves it.
func TestMergedBranchGoesOnACompanysGitLab(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		gitLab *ownGitLab
		remote string
		setup  func(c *gitLabClient)
	}{
		"a group in a group, on a port": {&ownGitLab{path: "group/sub/team/project"}, "http://HOST/group/sub/team/project.git", nil},
		"in a subfolder":                {&ownGitLab{folder: "/gitlab", path: "group/project"}, "http://HOST/gitlab/group/project.git", nil},
		"in a subfolder with capitals":  {&ownGitLab{folder: "/GitLab", says: "/gitlab", path: "group/project"}, "http://HOST/GitLab/group/project.git", nil},
		"in a folder of a subfolder":    {&ownGitLab{folder: "/apps/gitlab", path: "group/sub/project"}, "http://HOST/apps/gitlab/group/sub/project.git", nil},
		"ssh on another host": {&ownGitLab{host: "gitlab.corp.example", path: "group/sub/project", ssh: "ssh://git@ssh.corp.example:2222/group/sub/project.git"},
			"ssh://git@ssh.corp.example:2222/group/sub/project.git", known("gitlab.corp.example")},
		"ssh on a name of the web host": {&ownGitLab{host: "gitlab.corp.example", path: "group/project", ssh: "git@gitlab.corp.example:group/project.git"},
			"git@ssh.gitlab.corp.example:group/project.git", known("gitlab.corp.example")},
		"ssh with an alias": {&ownGitLab{host: "gitlab.corp.example", path: "group/project", ssh: "git@gitlab.corp.example:group/project.git"},
			"git@work:group/project.git", func(c *gitLabClient) {
				known("gitlab.corp.example")(c)
				tools(map[string]string{"ssh -G -- work": "user git\nhostname gitlab.corp.example\nport 22\n"})(c)
			}},
		"ssh, with the port and the subfolder glab is told": {&ownGitLab{host: "gitlab.corp.example:8443", folder: "/tools", path: "group/project"},
			"git@gitlab.corp.example:group/project.git", func(c *gitLabClient) {
				known("gitlab.corp.example")(c)
				tools(map[string]string{"glab config get api_host --host gitlab.corp.example": "gitlab.corp.example:8443\n", "glab config get subfolder --host gitlab.corp.example": "/tools/\n"})(c)
			}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := tc.gitLab
			h := newOwnGitLab(t, g, tc.remote, tc.setup)
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.second = true })
			h.m.fetchMerged(false)
			if proof := h.proofOf(); proof.kept != "merge request !14 is open" {
				t.Fatalf("with an open request: %+v", proof)
			}
			h.set(func(h *shipHost) { h.second = false })
			if _, err := h.m.Settle(h.id); err != nil {
				t.Fatal(err)
			}
			h.removals()
			waitUntil(t, "the branch on origin to go", func() bool { return !h.onRemote(h.branch) })
			if branchExists(t, h.repo, h.branch) {
				t.Fatal("the branch stayed here")
			}
			g.mu.Lock()
			defer g.mu.Unlock()
			// The place is looked for once, and gitlab.com hears of nothing.
			if len(g.stray) > 2 || slices.ContainsFunc(g.stray, func(at string) bool { return strings.HasPrefix(at, "gitlab.com") }) {
				t.Fatalf("asked elsewhere: %q", g.stray)
			}
		})
	}
}

// Another GitLab with a project of the same name is not the one of origin.
func TestAnotherGitLabProvesNothing(t *testing.T) {
	t.Parallel()
	for name, ssh := range map[string]string{
		"its own ssh host":  "git@gitlab.corp.example:group/project.git",
		"it does not say":   "",
		"a project renamed": "git@git.elsewhere.example:group/other.git",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newOwnGitLab(t, &ownGitLab{host: "gitlab.corp.example", path: "group/project", ssh: ssh}, "git@git.elsewhere.example:group/project.git", known("gitlab.corp.example"))
			mergedOnHost(t, h)
			h.m.fetchMerged(false)
			if proof := h.proofOf(); proof.tip != "" || !strings.Contains(proof.kept, "GitLab gives UAM no access to the project") {
				t.Fatalf("proof = %+v", proof)
			}
			if _, deny := h.yolo().delete(t, "git push origin --delete "+h.branch); !strings.Contains(deny, "GitLab gives UAM no access") {
				t.Fatalf("refusal = %q", deny)
			}
		})
	}
}

// A branch of a fork can still have an open request in the project it was
// forked from, which its own project does not list. GitLab would close it.
func TestForkKeepsABranchWithARequestAbove(t *testing.T) {
	t.Parallel()
	request := func(source int) []any { return []any{map[string]any{"iid": 9, "source_project_id": source}} }
	for name, tc := range map[string]struct {
		change func(g *ownGitLab)
		stays  bool
	}{
		"from this fork":        {func(g *ownGitLab) { g.above = request(42) }, true},
		"from another fork":     {func(g *ownGitLab) { g.above = request(43) }, false},
		"none that UAM can see": {func(g *ownGitLab) { g.above, g.hidden = request(42), true }, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := &ownGitLab{path: "me/project", forkOf: 7}
			tc.change(g)
			h := newOwnGitLab(t, g, "http://HOST/me/project.git", nil)
			mergedOnHost(t, h)
			h.m.fetchMerged(false)
			if proof := h.proofOf(); tc.stays != (proof.kept == "merge request !9 of the project this is a fork of is open") || tc.stays == (proof.tip != "") {
				t.Fatalf("proof = %+v", proof)
			}
			result, err := h.m.deleteRemoteBranch(t.Context(), store.WebRemoteBranch{Repo: h.bareCopy(), Branch: h.branch, Head: h.rev(h.branch)})
			if want := map[bool]remoteResult{true: remoteWaits, false: remoteGone}[tc.stays]; result != want || h.onRemote(h.branch) != tc.stays {
				t.Fatalf("on origin: %s, %v", result, err)
			}
		})
	}
}

// bareCopy is a repository with h's origin that has no branch of its own but
// main, as h's once uam deleted the branch.
func (h *shipHost) bareCopy() string {
	h.t.Helper()
	dir := filepath.Join(h.t.TempDir(), "copy.git")
	gitIn(h.t, h.repo, "clone", "-q", "--bare", h.repo, dir)
	gitIn(h.t, dir, "branch", "-D", h.branch)
	gitIn(h.t, dir, "remote", "set-url", "origin", gitOutput(h.t, h.repo, "remote", "get-url", "origin"))
	gitIn(h.t, dir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
	gitIn(h.t, dir, "fetch", "-q", "origin")
	gitIn(h.t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	return dir
}

// A branch that GitLab does not let uam delete stays with GitLab's own reason,
// and is tried again when the owner asks and not before.
func TestRefusedDeletionIsNotRepeated(t *testing.T) {
	t.Parallel()
	const protected = "You can only delete protected branches using the web interface."
	hook := func(g *ownGitLab) string { return filepath.Join(g.h.bare, "hooks", "pre-receive") }
	for name, tc := range map[string]struct {
		refuse, allow func(g *ownGitLab)
		why           string
	}{
		"protected": {
			refuse: func(g *ownGitLab) {
				noErr(g.h.t, os.MkdirAll(filepath.Dir(hook(g)), 0o700))
				noErr(g.h.t, os.WriteFile(hook(g), []byte("#!/bin/sh\necho 'GitLab: "+protected+"' >&2\nexit 1\n"), 0o700))
			},
			allow: func(g *ownGitLab) { noErr(g.h.t, os.Remove(hook(g))) },
			why:   protected,
		},
		"the account may only read": {
			refuse: func(g *ownGitLab) { g.reads = true },
			allow:  func(g *ownGitLab) { g.reads = false },
			why:    "You are not allowed to push code to this project.",
		},
		"the account has no access any more": {
			refuse: func(g *ownGitLab) { g.lost = true },
			allow:  func(g *ownGitLab) { g.lost = false },
			why:    "main does not have its last commit, and " + errNoAccess.Error(),
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := &ownGitLab{path: "group/project"}
			h := newOwnGitLab(t, g, "http://HOST/group/project.git", nil)
			mergedOnHost(t, h)
			h.m.fetchMerged(false)
			g.set(func(g *ownGitLab) { g.pushes = 0; tc.refuse(g) })
			if _, err := h.m.Settle(h.id); err != nil {
				t.Fatal(err)
			}
			h.removals()
			waitUntil(t, "the refusal", func() bool { left := h.remotes(); return len(left) == 1 && left[0].Refused != "" })
			if left := h.remotes(); left[0].Refused != tc.why || !h.onRemote(h.branch) {
				t.Fatalf("still to do = %+v", left)
			}
			g.mu.Lock()
			pushes := g.pushes
			g.mu.Unlock()
			h.now.Store(new(h.clock().Add(48 * time.Hour)))
			h.m.deleteRemoteBranches()
			g.mu.Lock()
			if g.pushes != pushes || pushes > 1 {
				g.mu.Unlock()
				t.Fatalf("pushed %d times, then %d", pushes, g.pushes)
			}
			tc.allow(g)
			g.mu.Unlock()
			if remote := h.list().Remote; remote.Deleted != 0 || !slices.Equal(remote.Refused, []RefusedBranch{{h.branch, tc.why}}) {
				t.Fatalf("listed as %+v", remote)
			}
			if got := h.clean(); got.Remote != 1 {
				t.Fatalf("clean-up = %+v", got)
			}
			waitUntil(t, "the branch on origin to go", func() bool { return !h.onRemote(h.branch) && len(h.remotes()) == 0 })
			if remote := h.list().Remote; remote.Deleted != 1 || len(remote.Refused) != 0 {
				t.Fatalf("listed as %+v", remote)
			}
		})
	}
}

func TestPushRefused(t *testing.T) {
	t.Parallel()
	for out, want := range map[string]string{
		"remote: \nremote: ====\nremote: \nremote: ERROR: You are not allowed to push code to this project.\nremote: \nremote: ====\nfatal: Could not read from remote repository.": "You are not allowed to push code to this project.",
		"ERROR: This deploy key does not have write access to this project.\nfatal: Could not read from remote repository.":                                                         "This deploy key does not have write access to this project.",
		"To host:o/r.git\n ! [remote rejected] topic (deletion prohibited)\nerror: failed to push some refs":                                                                        "deletion prohibited",
		"fatal: unable to access 'https://host/o/r.git/': The requested URL returned error: 403":                                                                                    "the server does not allow it",
		"To host:o/r.git\n ! [rejected] topic (stale info)\nerror: failed to push some refs":                                                                                        "",
		"ssh: connect to host git.example.com port 22: Connection refused\nfatal: Could not read from remote repository.":                                                           "",
		"remote: Internal server error\nfatal: unable to access 'https://host/o/r.git/': The requested URL returned error: 500":                                                     "",
	} {
		if got := pushRefused(out); got != want {
			t.Errorf("%q = %q, want %q", out, got, want)
		}
	}
}

// Git's credential helpers know a server on a port of its own by that port.
func TestCredentialHelperHearsThePort(t *testing.T) {
	t.Parallel()
	for remote, want := range map[string]string{
		"https://git.example.com:8443/group/project.git":   "https\nhost=git.example.com:8443",
		"https://git.example.com/group/project.git":        "https\nhost=git.example.com",
		"ssh://git@git.example.com:2222/group/project.git": "https\nhost=git.example.com",
		"http://localhost:8080/group/project.git":          "http\nhost=localhost:8080",
	} {
		c := newGitLabClient(nil)
		c.getenv = func(string) string { return "" }
		c.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
		var asked string
		c.run = func(_ context.Context, _, stdin string, _ []string, _ string, args ...string) (string, error) {
			asked = stdin
			return "username=me\npassword=glpat-x\n", nil
		}
		gate, ok := glabOriginFromRemote("", remote)
		if tok, err := c.token(t.Context(), gate, nil); !ok || err != nil || tok.token != "glpat-x" || asked != "protocol="+want+"\n\n" {
			t.Errorf("%s asked for %q: %+v, %v", remote, asked, tok, err)
		}
	}
}

// The subfolder that glab is told is the first name of the project's address,
// whatever its capitals.
func TestSubfolderIsFoundWithoutRegardToCase(t *testing.T) {
	t.Parallel()
	gate, _ := glabOriginFromRemote(t.TempDir(), "https://git.corp.example/GitLab/group/project.git")
	gate.api = newGitLabClient(nil)
	tools(map[string]string{"glab config get subfolder --host git.corp.example": "gitlab\n"})(gate.api)
	if gate = gate.placed(t.Context()); gate.base != "https://git.corp.example/gitlab" || gate.Path != "group/project" {
		t.Fatalf("placed = %+v", gate)
	}
}
