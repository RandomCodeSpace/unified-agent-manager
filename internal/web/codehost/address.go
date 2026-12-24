package codehost

import (
	"cmp"
	"context"
	"net"
	"net/url"
	"strings"
	"time"
)

// ParseRemote reads a git remote URL (https, http, ssh or git's scp
// spelling) as its lower-case host and owner/repository path, without any
// user, password or port.
func ParseRemote(remote string) (host, path string, ok bool) {
	raw := strings.TrimSpace(remote)
	if !strings.Contains(raw, "://") {
		// Git's scp spelling requires an explicit user and host.
		_, hostPath, ok := strings.Cut(raw, "@")
		host, path, colon := strings.Cut(hostPath, ":")
		if !ok || !colon {
			return "", "", false
		}
		raw = "ssh://" + host + "/" + path
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "ssh") || u.Hostname() == "" {
		return "", "", false
	}
	host = strings.ToLower(u.Hostname())
	path = strings.TrimSuffix(strings.Trim(u.Path, "/"), ".git")
	if !strings.Contains(path, "/") || strings.ContainsAny(path, "\x00\r\n") {
		return "", "", false
	}
	return host, path, true
}

// WebURL is the https address of the repository that a git remote names, "" for
// none.
func WebURL(remote string) string {
	host, path, ok := ParseRemote(remote)
	if !ok {
		return ""
	}
	return Repo{Host: host, base: apiBase(remote)}.page("/" + path)
}

// apiBase is the web address of the GitLab behind remote: https on
// its host, or the remote's own scheme and port for https and for plain
// http on a loopback host (a local GitLab), so a token never crosses the
// network in clear.
func apiBase(remote string) string {
	host, _, ok := ParseRemote(remote)
	if !ok {
		return ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]" // an IPv6 address
	}
	u, err := url.Parse(strings.TrimSpace(remote))
	if err != nil || u.Host == "" {
		return "https://" + host
	}
	switch {
	case u.Scheme == "https":
		return "https://" + strings.ToLower(u.Host)
	case u.Scheme == "http" && loopback(u.Hostname()):
		return "http://" + strings.ToLower(u.Host)
	}
	return "https://" + host
}

func loopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// webURLOf checks a project's web_url: http(s) with a host, no user,
// query or fragment, ending with the origin's project path, so links built
// from it name the same project; else "".
func webURLOf(r Repo, raw string) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return ""
	}
	path := strings.TrimSuffix(u.Path, "/")
	suffix := "/" + r.Path
	if len(path) < len(suffix) || !strings.EqualFold(path[len(path)-len(suffix):], suffix) {
		return ""
	}
	return (&url.URL{Scheme: u.Scheme, Host: strings.ToLower(u.Host), Path: path[:len(path)-len(suffix)] + suffix}).String()
}

// splitHost splits the port, with its colon, off a host.
func splitHost(host string) (name, port string) {
	if i := strings.LastIndexByte(host, ':'); i > 0 && strings.Count(host, ":") == 1 {
		return host[:i], host[i:]
	}
	return host, ""
}

// cleanHostName is raw as a bare lower-case host name (an https:// prefix
// dropped), or "" when it is not one.
func cleanHostName(raw string) string {
	host := CleanHost(raw)
	if _, port := splitHost(host); port != "" {
		return ""
	}
	return host
}

// CleanHost is cleanHostName for a host that may name its port, which goes
// when it is the usual one.
func CleanHost(raw string) string {
	host := strings.ToLower(strings.TrimSpace(raw))
	host = strings.TrimSuffix(strings.TrimPrefix(host, "https://"), "/")
	u, err := url.Parse("https://" + host)
	if host == "" || err != nil || u.Host != host || u.Hostname() == "" || strings.HasSuffix(host, ":") || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	return placeOf("https", host)
}

// webRemote reports whether remote is a web address: what an ssh one says after
// the host is only the project's path.
func webRemote(remote string) bool {
	u, err := url.Parse(remote)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http")
}

func (r Repo) valid() bool {
	u, err := url.Parse("https://" + r.Host)
	return err == nil && u.Hostname() != "" && u.User == nil && u.Path == "" && u.RawQuery == "" && u.Fragment == "" &&
		strings.Contains(r.Path, "/") && !strings.ContainsAny(r.Path, "\x00\r\n?#\\")
}

// safeURL keeps an address GitLab returned when it is on the
// project's web host (r.Web's scheme and host), where its API is, or https
// on the remote's.
func (r Repo) safeURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
		return ""
	}
	web, webErr := url.Parse(r.Web)
	onWeb := r.Web != "" && webErr == nil && u.Scheme == web.Scheme && strings.EqualFold(u.Host, web.Host)
	if base, err := url.Parse(r.base); err == nil && r.base != "" {
		onWeb = onWeb || u.Scheme == base.Scheme && strings.EqualFold(u.Host, base.Host)
	}
	if !onWeb && (u.Scheme != "https" || !strings.EqualFold(u.Host, r.Host)) {
		return ""
	}
	return u.String()
}

// glabSite is what glab's configuration says of the GitLab behind a remote:
// the host it signs in to for it, and where its API is when that is not at the
// root of https on that host.
type glabSite struct {
	host, api, protocol, folder string
	at                          time.Time
}

// site reads glab's configuration for the GitLab at the address at, a host with
// the port it has when that is not the usual one, once per signInWait.
// A sign-in is for one host and port. That of the host alone counts for another
// port only when glab's own setting puts the API there. Without glab, or before
// a sign-in, only the host is known.
func (c *Client) site(ctx context.Context, at, dir string) glabSite {
	site := glabSite{host: at, at: c.now()}
	bin, err := c.lookPath("glab")
	if err != nil {
		return site
	}
	c.mu.Lock()
	known, ok := c.sites[at]
	c.mu.Unlock()
	if ok && site.at.Sub(known.at) < signInWait {
		return known
	}
	get := func(key, host string) string {
		out := c.glabSetting(ctx, bin, dir, key, host)
		if strings.ContainsAny(out, " \t\r\n@?#\\") || strings.Contains(out, "..") {
			return ""
		}
		return out
	}
	if host, port := splitHost(at); port != "" && get("user", at) == "" {
		if strings.EqualFold(placeOf(get("api_protocol", host), cmp.Or(get("api_host", host), host)), at) {
			site.host = host
		}
	}
	site.api, site.protocol, site.folder = strings.ToLower(get("api_host", site.host)), get("api_protocol", site.host), strings.Trim(get("subfolder", site.host), "/")
	if strings.Contains(site.api, "/") {
		site.api = ""
	}
	if ctx.Err() != nil {
		return site
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sites == nil {
		c.sites = make(map[string]glabSite)
	}
	c.sites[at] = site
	return site
}

// placeOf is host with the port that scheme gives it: none for the usual
// one of https.
func placeOf(scheme, host string) string {
	switch u := (&url.URL{Host: host}); {
	case scheme == "http" && u.Port() == "":
		return host + ":80"
	case scheme != "http" && u.Port() == "443":
		return strings.TrimSuffix(host, ":443")
	}
	return host
}

// place is the host of r's address with the port it has there (placeOf).
func (r Repo) place() string {
	if u, err := url.Parse(r.base); err == nil && u.Host != "" {
		return placeOf(u.Scheme, u.Host)
	}
	return r.Host
}

// Placed is r with what glab's configuration says of its GitLab
// (site): the API's own address, which an SSH remote does not name, and the
// folder GitLab is below, which is then no part of the project's path. An
// address in clear is taken for a loopback host only, as apiBase does. It can run
// glab: check first what needs no program.
func (r Repo) Placed(ctx context.Context) Repo {
	if r.placed || r.c == nil || r.GitHub() {
		return r
	}
	r.placed = true
	site := r.c.site(ctx, r.place(), r.Dir)
	if r.signIn = site.host; site.host == r.Host {
		r.signIn = ""
	}
	if site.api != "" {
		scheme := "https"
		if u, err := url.Parse("http://" + site.api); err == nil && site.protocol == "http" && loopback(u.Hostname()) {
			scheme = "http"
		}
		r.base = scheme + "://" + site.api
	}
	if site.folder != "" {
		r.base += "/" + site.folder
		// Only a web address has the folder in it. GitLab does not tell capitals
		// from small letters.
		if n := len(site.folder) + 1; webRemote(r.Remote) && len(r.Path) > n && strings.EqualFold(r.Path[:n], site.folder+"/") && strings.Contains(r.Path[n:], "/") {
			r.Path = r.Path[n:]
		}
	}
	return r
}
