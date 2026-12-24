package codehost

import (
	"cmp"
	"context"
	"errors"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
)

const gitHub = "github.com"

// Repo is a repository on GitHub or GitLab, as the origin of a checkout names it. It is
// a value: a method that learns more about it gives another one. Only Client.Repo and
// Client.At make one that can ask.
type Repo struct {
	// Host is the host of the origin and Path the repository's path there, or after Find
	// as GitLab names it.
	Host, Path string
	// Dir is the folder of the checkout, and Remote the address of its origin.
	Dir, Remote string
	// Web is the project's web address when GitLab gave it, ID its number and ForkOf
	// that of the project it was forked from: empty before Find.
	Web        string
	ID, ForkOf int64

	// base is the address its API is under (apiBase, then placed), and signIn the
	// host, with its port, that has the sign-in for it when that is not Host.
	base, signIn string
	placed       bool // glab's settings are in Path, base and signIn (Placed)
	// own is the path of the origin's project when this is another one (other).
	own string
	c   *Client
}

// ErrNoHost is a folder whose origin is on no host that a Repo can ask. The zero Repo
// answers each question with it.
var ErrNoHost = errors.New("origin is not a GitHub or GitLab address")

// Repo is the repository that the origin of the checkout in dir names, as that says it.
// Each host but github.com counts as a GitLab. It reads the origin and nothing else:
// Placed, and Find, which begins with it, can run glab.
func (c *Client) Repo(ctx context.Context, dir string) (Repo, error) {
	remote, err := c.git(ctx, dir, "remote", "get-url", "origin")
	r, ok := c.repoAt(dir, remote)
	if err != nil || !ok {
		return Repo{}, ErrNoHost
	}
	return r, nil
}

// repoAt is the repository at the address remote, as that says it.
func (c *Client) repoAt(dir, remote string) (Repo, bool) {
	host, path, ok := ParseRemote(remote)
	if !ok {
		return Repo{}, false
	}
	r := Repo{Host: host, Path: path, Dir: dir, Remote: strings.TrimSpace(remote), c: c}
	if !r.GitHub() {
		r.base = apiBase(remote)
	}
	return r, true
}

// GitHub reports whether r is on github.com, and not on a GitLab, which has a base: the
// owner can name one at another port there (At).
func (r Repo) GitHub() bool { return r.Host == gitHub && r.base == "" }

// SignIn is the host that has the sign-in for r, with its port when that is not the
// usual one: glab knows r's GitLab by it.
func (r Repo) SignIn() string { return cmp.Or(r.signIn, r.Host) }

// Arg is r as the --repo of gh and glab takes it. It names the host: glab reads a
// path alone as one on its default host, and gh as one on that of GH_HOST.
func (r Repo) Arg() string {
	if r.GitHub() {
		return r.Host + "/" + r.Path
	}
	return "https://" + r.SignIn() + "/" + r.Path
}

// Key tells r's project from every other one. Its first line is SignIn.
func (r Repo) Key() string { return r.SignIn() + "\n" + r.base + "\n" + r.Path }

// URL is the repository's web address: GitLab's when it gave one, else https on
// the API's host.
func (r Repo) URL() string {
	if r.Web != "" {
		return r.Web
	}
	return r.page("/" + r.Path)
}

// issueURL is the web address of r's issue number. It does not depend on Find.
func (r Repo) issueURL(number int64) string {
	issues := "/-/issues/"
	if r.GitHub() {
		issues = "/issues/"
	}
	return r.page("/" + r.Path + issues + strconv.FormatInt(number, 10))
}

// page is path's https address on r's host: below the API's address, else on the
// remote's host.
func (r Repo) page(path string) string {
	u := url.URL{Scheme: "https", Host: r.Host, Path: path}
	if strings.Contains(r.Host, ":") {
		u.Host = "[" + r.Host + "]"
	}
	if base, err := url.Parse(r.base); err == nil && base.Scheme == "https" {
		u.Host, u.Path = base.Host, base.Path+path
	}
	return u.String()
}

// api is the web address r's API is under.
func (r Repo) api() string { return cmp.Or(r.base, "https://"+r.Host) }

// other is the project at path, whose ID is id, 0 when that is not known, on r's
// GitLab. The origin's own project stays r: GitLab can have a new name for it, and
// does not tell capitals from small letters.
func (r Repo) other(path string, id int64) Repo {
	if r.ID != 0 && r.ID == id || strings.EqualFold(path, r.Path) {
		return r
	}
	r.own, r.Path, r.Web, r.ID, r.ForkOf = r.Path, path, "", 0, 0
	return r
}

// below is the path that u has below the address of r's GitLab, which can be on a
// port and in a subfolder. ok is false for an address at another place, and here is
// then where r's GitLab is.
func (r Repo) below(u *url.URL) (path, here string, ok bool) {
	place := func(u *url.URL) string {
		port := u.Port()
		if port == "443" || port == "80" {
			port = ""
		}
		return strings.ToLower(u.Hostname()) + ":" + port
	}
	// What GitLab says of itself counts before the address of its API.
	for _, site := range slices.Compact([]string{strings.TrimSuffix(r.Web, "/"+r.Path), r.base}) {
		at, err := url.Parse(site)
		if err != nil || at.Host == "" {
			continue
		}
		here = cmp.Or(here, at.Host+at.Path)
		folder := at.Path + "/"
		if place(at) == place(u) && len(u.Path) > len(folder) && strings.EqualFold(u.Path[:len(folder)], folder) {
			return u.Path[len(at.Path):], here, true
		}
	}
	return "", here, false
}

// GlabInstalled reports whether glab is on the service's PATH. GitLab does not need
// it, but for the commands of cli.
func (c *Client) GlabInstalled() bool {
	_, err := c.lookPath("glab")
	return err == nil
}

// DefaultHost is the GitLab to look at outside a project, with its port: the first
// of the settings, else GITLAB_HOST, else glab's default. It is "" for none.
func (c *Client) DefaultHost(ctx context.Context) string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "/"
	}
	if hosts := c.knownHosts(ctx, home); len(hosts) > 0 {
		return hosts[0]
	}
	return ""
}

// At is the GitLab at host, which can have a port, as a Repo without a project.
func (c *Client) At(ctx context.Context, host string) Repo {
	at := "https://" + host
	name, _ := splitHost(host)
	return Repo{Host: name, Remote: at, base: at, c: c}.Placed(ctx)
}
