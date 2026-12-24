package codehost

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// lookups are the waits before uam looks by itself again for a project
// that GitLab does not show; after them it does not. A click looks again after
// clickAgain, which is for the many questions of one click, and changed
// GitLab settings at once.
var lookups = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute}

const clickAgain = 5 * time.Second

// lookup is what the last search for the project of an origin gave.
type lookup struct {
	found Repo
	// err is why it was not found at at, after fails times in a row, and until when
	// uam looks for it again by itself. tried is set once the other places than its
	// own address do not have it.
	err       error
	at, until time.Time
	fails     int
	tried     bool
}

// Find is r as GitLab itself names the project, with its web address and its ID. The
// remote does not always say where its GitLab is (findProject). It is read once per origin
// remote URL, so a new remote reads it again. When it is not found, r stays as
// it is, and the error counts until it is looked for again (lookups).
func (r Repo) Find(ctx context.Context) (Repo, error) {
	if r.GitHub() {
		return r, nil
	}
	if r.c == nil {
		return r, ErrNoHost
	}
	r = r.Placed(ctx)
	c := r.c
	now, own := c.now(), IsByItself(ctx)
	c.mu.Lock()
	e := c.found[r.Remote]
	c.mu.Unlock()
	if e.found.Host != "" {
		return e.found.in(r.Dir), nil
	}
	recent := now.Sub(e.at) < clickAgain
	if own && now.Before(e.until) || !own && recent && !errors.Is(e.err, ErrNoCredentials) {
		return r, e.err
	}
	if !own && !recent {
		e = lookup{}
	}
	found, lost := findProject(ctx, r, !e.tried)
	var waits *WaitError
	if ctx.Err() != nil || errors.As(lost.err, &waits) {
		return r, cmp.Or(lost.err, ctx.Err())
	}
	e.found, e.err, e.at, e.tried = found, lost.err, now, !lost.passes
	rest := r.Waits()
	switch {
	case lost.err == nil || errors.Is(lost.err, ErrNoCredentials) && !lost.passes: // which asks nothing (FindSignedIn)
	case lost.passes && !rest.IsZero():
		e.until = rest // which gets longer with each error
	case !lost.passes && (lost.other || e.fails >= len(lookups)):
		e.until = now.AddDate(10, 0, 0)
	default:
		e.until = now.Add(lookups[min(e.fails, len(lookups)-1)])
		e.fails++
	}
	if at := now.Add(lost.after); at.After(e.until) {
		e.until = at
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.found == nil {
		c.found = make(map[string]lookup)
	}
	c.found[r.Remote] = e
	if lost.err != nil {
		return r, lost.err
	}
	return found.in(r.Dir), nil
}

// FindSignedIn is Find, but it leaves a host without a sign-in alone while the wait
// for that lasts (NoteNoSignIn), and begins it for uam's own work.
func (r Repo) FindSignedIn(ctx context.Context) (Repo, error) {
	if r.GitHub() {
		return r, nil
	}
	if r.c == nil {
		return r, ErrNoHost
	}
	r = r.Placed(ctx)
	host, now := r.SignIn(), r.c.now()
	if r.c.lacksSignIn(host, now) { // the same now, so that a wait that ends here can begin again
		return r, noCredentials{host}
	}
	r, err := r.Find(ctx)
	if IsByItself(ctx) && errors.Is(err, ErrNoCredentials) {
		r.c.NoteNoSignIn(host, now)
	}
	return r, err
}

// Known is r as Find found it before, without a question.
func (r Repo) Known() Repo {
	if r.c == nil {
		return r
	}
	r.c.mu.Lock()
	defer r.c.mu.Unlock()
	if found := r.c.found[r.Remote].found; found.Host != "" {
		return found.in(r.Dir)
	}
	return r
}

// in is r for a checkout in dir.
func (r Repo) in(dir string) Repo {
	r.Dir = dir
	return r
}

// lost is why a project was not found: err is what the address of its
// origin gave, and after is how long GitLab itself said to wait. passes is set
// when another question can have another answer, and other when what is at the
// address is no GitLab.
type lost struct {
	err           error
	after         time.Duration
	passes, other bool
}

func (l *lost) add(err error) {
	var refused *Error
	if errors.As(err, &refused) {
		l.after = max(l.after, refused.RetryAfter)
	}
	l.passes = l.passes || Temporary(err)
}

// findProject reads r's project from GitLab. The origin address mostly
// says where that is. It does not for a GitLab in a subfolder, and an ssh
// address does not say a web port, a subfolder or another host for the web: when
// the address gives no project, places has the others to look at, and
// elsewhere says to look there.
func findProject(ctx context.Context, r Repo, elsewhere bool) (Repo, lost) {
	found, _, err := readProject(ctx, r)
	if err == nil {
		return found, lost{}
	}
	why := lost{err: err}
	why.add(err)
	var refused *Error
	why.other = errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound && refused.other
	if !elsewhere || !notThere(err) {
		return Repo{}, why
	}
	for _, place := range places(ctx, r) {
		found, ssh, err := readProject(ctx, place.repo)
		// GitLab's answer has to name this very project; it does not tell
		// capitals from small letters.
		if err == nil && found.Web != "" && strings.HasSuffix(strings.ToLower(found.Web), strings.ToLower("/"+strings.Trim(r.Path, "/"))) && (place.sure || slices.Contains(place.ssh, ssh)) {
			return found, lost{}
		}
		why.add(err)
	}
	return Repo{}, why
}

// readProject reads the project at r, and its ssh address there as
// host/path.
func readProject(ctx context.Context, r Repo) (Repo, string, error) {
	var project struct {
		ID     int64  `json:"id"`
		WebURL string `json:"web_url"`
		SSH    string `json:"ssh_url_to_repo"`
		ForkOf struct {
			ID int64 `json:"id"`
		} `json:"forked_from_project"`
	}
	if err := r.Get(ctx, r.endpoint(), &project, Ask{Rarely: true}); err != nil {
		return Repo{}, "", err
	}
	var ssh string
	if host, path, ok := ParseRemote(project.SSH); ok {
		ssh = strings.ToLower(host + "/" + path)
	}
	r.Web, r.ID, r.ForkOf = webURLOf(r, project.WebURL), project.ID, project.ForkOf.ID
	return r, ssh, nil
}

// notThere reports whether err leaves it open that the project is on a GitLab
// at another address: no sign-in for this host, nothing there that answers, or
// an answer that is not a GitLab's with the project. A GitLab that refuses the
// sign-in or is busy is the right one.
func notThere(err error) bool {
	var refused *Error
	if !errors.As(err, &refused) {
		return !Held(err)
	}
	return refused.StatusCode == 0 || refused.StatusCode == http.StatusNotFound || refused.StatusCode < http.StatusBadRequest
}

// place is a place where a project may be. It counts when sure, as the
// origin address is on this host, or when GitLab names one of ssh as the
// project's ssh address.
type place struct {
	repo Repo
	sure bool
	ssh  []string
}

// places are the places where r's project may be besides the
// address its origin gives: for a web address, a GitLab in a subfolder of the
// host; for an ssh one, the host behind an alias of the owner's ssh settings,
// and the GitLab hosts uam knows, each at the address glab is told (Placed). A
// token only goes to the host it was saved for.
func places(ctx context.Context, r Repo) []place {
	c := r.c
	var out []place
	add := func(next Repo, sure bool, ssh ...string) {
		if next.Host != r.Host || next.base != r.base {
			out = append(out, place{next, sure, ssh})
		}
	}
	if webRemote(r.Remote) {
		// The first names of the path, of which a group and a project are left.
		parts := strings.Split(r.Path, "/")
		for n := 1; n <= min(2, len(parts)-2); n++ {
			next := r
			next.base, next.Path = r.base+pathIn(parts[:n]...), strings.Join(parts[n:], "/")
			add(next, true)
		}
		return out
	}
	at := c.sshHost(ctx, r.Host, r.Dir)
	if at == "github.com" {
		return nil
	}
	ssh := []string{strings.ToLower(r.Host + "/" + r.Path), strings.ToLower(at + "/" + r.Path)}
	hosts := append([]string{r.Host, at}, c.knownHosts(ctx, r.Dir)...)
	for i, host := range hosts {
		// The names of a company's projects are not for gitlab.com.
		if slices.Contains(hosts[:i], host) || host == "gitlab.com" && !strings.HasSuffix(at, ".gitlab.com") {
			continue
		}
		next := r
		next.Host, _ = splitHost(host)
		next.base, next.placed = "https://"+host, false
		add(next.Placed(ctx), next.Host == r.Host || next.Host == at || strings.HasSuffix(at, "."+next.Host), ssh...)
	}
	return out
}

func pathIn(names ...string) string {
	return (&url.URL{Path: "/" + strings.Join(names, "/")}).EscapedPath()
}

// knownHosts are the GitLab hosts of uam's settings, the one GITLAB_HOST
// names and glab's default.
func (c *Client) knownHosts(ctx context.Context, dir string) []string {
	var hosts []string
	for _, h := range c.hosts() {
		hosts = append(hosts, h.Host)
	}
	hosts = append(hosts, c.getenv("GITLAB_HOST"))
	if bin, err := c.lookPath("glab"); err == nil {
		hosts = append(hosts, c.glabSetting(ctx, bin, dir, "host", ""))
	}
	for i, host := range hosts {
		hosts[i] = CleanHost(host)
	}
	return slices.DeleteFunc(hosts, func(host string) bool { return host == "" })
}

// sshHost is the host ssh connects to for host, which can be an alias in the
// owner's ssh settings.
func (c *Client) sshHost(ctx context.Context, host, dir string) string {
	bin, err := c.lookPath("ssh")
	if err != nil {
		return host
	}
	out, err := c.helper(ctx, dir, "", nil, bin, "-G", "--", host)
	if err != nil {
		return host
	}
	for line := range strings.Lines(out) {
		if name, ok := strings.CutPrefix(line, "hostname "); ok {
			if clean := cleanHostName(name); clean != "" {
				return clean
			}
		}
	}
	return host
}
