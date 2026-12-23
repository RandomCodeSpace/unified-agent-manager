package web

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// gitLabFound is a project as GitLab itself describes it, on the GitLab that
// has it.
type gitLabFound struct {
	host, path, base, web string
	// glab is the host glab signs in to for it, when that is not host.
	glab string
	// id is the project's, and forkOf the one it was forked from; 0 when
	// GitLab does not say.
	id, forkOf int64
}

// on gives gate the address of the GitLab the project was found on.
func (f gitLabFound) on(gate glabGate) glabGate {
	if f.host != "" {
		gate.Host, gate.Path, gate.base, gate.glab = f.host, f.path, f.base, f.glab
		gate.Web, gate.id, gate.forkOf = f.web, f.id, f.forkOf
	}
	return gate
}

// gitLabLost is why a project was not found: err is what the address of its
// origin gave, and after is how long GitLab itself said to wait. passes is set
// when another question can have another answer, and other when what is at the
// address is no GitLab.
type gitLabLost struct {
	err           error
	after         time.Duration
	passes, other bool
}

func (l *gitLabLost) add(err error) {
	var refused *gitLabAPIError
	if errors.As(err, &refused) {
		l.after = max(l.after, refused.RetryAfter)
	}
	l.passes = l.passes || passingError(err)
}

// findGitLabProject reads gate's project from GitLab. The origin address mostly
// says where that is. It does not for a GitLab in a subfolder, and an ssh
// address does not say a web port, a subfolder or another host for the web: when
// the address gives no project, gitLabElsewhere has the other places to look, and
// elsewhere says to look there.
func findGitLabProject(ctx context.Context, gate glabGate, elsewhere bool) (gitLabFound, gitLabLost) {
	found, _, err := readGitLabProject(ctx, gate)
	if err == nil {
		return found, gitLabLost{}
	}
	lost := gitLabLost{err: err}
	lost.add(err)
	var refused *gitLabAPIError
	lost.other = errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound && refused.Other
	if !elsewhere || !notThere(err) {
		return gitLabFound{}, lost
	}
	for _, place := range gitLabElsewhere(ctx, gate) {
		found, ssh, err := readGitLabProject(ctx, place.gate)
		// GitLab's answer has to name this very project; it does not tell
		// capitals from small letters.
		if err == nil && found.web != "" && strings.HasSuffix(strings.ToLower(found.web), strings.ToLower("/"+strings.Trim(gate.Path, "/"))) && (place.sure || slices.Contains(place.ssh, ssh)) {
			return found, gitLabLost{}
		}
		lost.add(err)
	}
	return gitLabFound{}, lost
}

// passingError reports whether err, of a question to GitLab, can be over at the
// next question.
func passingError(err error) bool {
	var refused *gitLabAPIError
	if err == nil || errors.Is(err, errGitLabNoCredentials) {
		return false
	}
	return !errors.As(err, &refused) || refused.StatusCode == 0 || refused.StatusCode == http.StatusRequestTimeout || refused.StatusCode == http.StatusTooManyRequests || refused.StatusCode >= http.StatusInternalServerError
}

// readGitLabProject reads the project at gate, and its ssh address there as
// host/path.
func readGitLabProject(ctx context.Context, gate glabGate) (gitLabFound, string, error) {
	var project struct {
		ID     int64  `json:"id"`
		WebURL string `json:"web_url"`
		SSH    string `json:"ssh_url_to_repo"`
		ForkOf struct {
			ID int64 `json:"id"`
		} `json:"forked_from_project"`
	}
	if err := gitLabGetKnown(ctx, gate, gitLabProject(gate), &project); err != nil {
		return gitLabFound{}, "", err
	}
	var ssh string
	if host, path, ok := parseRemote(project.SSH); ok {
		ssh = strings.ToLower(host + "/" + path)
	}
	return gitLabFound{host: gate.Host, path: gate.Path, base: gate.base, glab: gate.glab, web: glabWebURL(gate, project.WebURL), id: project.ID, forkOf: project.ForkOf.ID}, ssh, nil
}

// notThere reports whether err leaves it open that the project is on a GitLab
// at another address: no sign-in for this host, nothing there that answers, or
// an answer that is not a GitLab's with the project. A GitLab that refuses the
// sign-in or is busy is the right one.
func notThere(err error) bool {
	var refused *gitLabAPIError
	if !errors.As(err, &refused) {
		return !gitLabHeld(err)
	}
	return refused.StatusCode == 0 || refused.StatusCode == http.StatusNotFound || refused.StatusCode < http.StatusBadRequest
}

// gitLabPlace is a place where a project may be. It counts when sure, as the
// origin address is on this host, or when GitLab names one of ssh as the
// project's ssh address.
type gitLabPlace struct {
	gate glabGate
	sure bool
	ssh  []string
}

// gitLabElsewhere are the places where gate's project may be besides the
// address its origin gives: for a web address, a GitLab in a subfolder of the
// host; for an ssh one, the host behind an alias of the owner's ssh settings,
// and the GitLab hosts uam knows, each at the address glab is told (placed). A
// token only goes to the host it was saved for.
func gitLabElsewhere(ctx context.Context, gate glabGate) []gitLabPlace {
	c := gate.client()
	var places []gitLabPlace
	add := func(next glabGate, sure bool, ssh ...string) {
		if next.Host != gate.Host || next.base != gate.base {
			places = append(places, gitLabPlace{next, sure, ssh})
		}
	}
	if webRemote(gate.remote) {
		// The first names of the path, of which a group and a project are left.
		parts := strings.Split(gate.Path, "/")
		for n := 1; n <= min(2, len(parts)-2); n++ {
			next := gate
			next.base, next.Path = gate.base+pathIn(parts[:n]...), strings.Join(parts[n:], "/")
			add(next, true)
		}
		return places
	}
	at := c.sshHost(ctx, gate.Host, gate.Dir)
	if at == "github.com" {
		return nil
	}
	ssh := []string{strings.ToLower(gate.Host + "/" + gate.Path), strings.ToLower(at + "/" + gate.Path)}
	hosts := append([]string{gate.Host, at}, c.knownHosts(ctx, gate.Dir)...)
	for i, host := range hosts {
		// The names of a company's projects are not for gitlab.com.
		if slices.Contains(hosts[:i], host) || host == "gitlab.com" && !strings.HasSuffix(at, ".gitlab.com") {
			continue
		}
		next := gate
		next.Host, _ = splitGitLabHost(host)
		next.base = "https://" + host
		add(next.placed(ctx), next.Host == gate.Host || next.Host == at || strings.HasSuffix(at, "."+next.Host), ssh...)
	}
	return places
}

func pathIn(names ...string) string {
	return (&url.URL{Path: "/" + strings.Join(names, "/")}).EscapedPath()
}

// knownHosts are the GitLab hosts of uam's settings, the one GITLAB_HOST
// names and glab's default.
func (c *gitLabClient) knownHosts(ctx context.Context, dir string) []string {
	var hosts []string
	for _, h := range c.hostList() {
		hosts = append(hosts, h.Host)
	}
	hosts = append(hosts, c.getenv("GITLAB_HOST"))
	if bin, err := c.lookPath("glab"); err == nil {
		hosts = append(hosts, c.glabSetting(ctx, bin, dir, "host", ""))
	}
	for i, host := range hosts {
		hosts[i] = gitLabHostPort(host)
	}
	return slices.DeleteFunc(hosts, func(host string) bool { return host == "" })
}

// sshHost is the host ssh connects to for host, which can be an alias in the
// owner's ssh settings.
func (c *gitLabClient) sshHost(ctx context.Context, host, dir string) string {
	bin, err := c.lookPath("ssh")
	if err != nil {
		return host
	}
	out, err := c.run(ctx, dir, "", nil, bin, "-G", "--", host)
	if err != nil {
		return host
	}
	for line := range strings.Lines(out) {
		if name, ok := strings.CutPrefix(line, "hostname "); ok {
			if clean := cleanGitLabHost(name); clean != "" {
				return clean
			}
		}
	}
	return host
}
