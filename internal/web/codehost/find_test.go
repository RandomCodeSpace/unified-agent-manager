package codehost

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// A project that is not found is looked for by uam itself after one minute, five
// and thirty, and then no more; where no GitLab is, once. A GitLab that works no
// more is asked as its host is (maxRest), and never before the time it gave. A
// click, or changed settings, look again at once.
func TestProjectIsLookedForLessOften(t *testing.T) {
	t.Parallel()
	gitLab := http.Header{"X-Gitlab-Meta": {"{}"}}
	for name, tc := range map[string]struct {
		remote, own string // what the origin's host answers
		header      http.Header
		known       string // and a GitLab of the settings
		want        []string
		about       bool // each wait is a little longer
	}{
		"not on this GitLab": {"https://own.example/a/project.git", "404", gitLab, "404", []string{"own 0s", "own 1m0s", "own 6m0s", "own 36m0s"}, false},
		"refused":            {"https://own.example/a/project.git", "403", gitLab, "404", []string{"own 0s", "own 1m0s", "own 6m0s", "own 36m0s"}, false},
		"no GitLab":          {"https://own.example/a/project.git", "404", nil, "404", []string{"own 0s"}, false},
		"no GitLab, ssh":     {"git@own.example:a/project.git", "404", nil, "404", []string{"own 0s", "known 0s"}, false},
		"no sign-in, ssh":    {"git@none.example:a/project.git", "404", nil, "404", []string{"own 0s", "known 0s"}, false},
		"a long wait":        {"https://own.example/a/project.git", "429", gitLab, "404", []string{"own 0s", "own 10m0s", "own 20m0s", "own 30m0s", "own 40m0s", "own 50m0s"}, true},
		"a long wait there":  {"git@none.example:a/project.git", "404", nil, "429", []string{"own 0s", "known 0s", "own 10m0s", "own 15m0s", "known 15m0s", "own 45m0s", "known 45m0s"}, true},
		"another waits, ssh": {"git@own.example:a/project.git", "404", gitLab, "429", []string{"own 0s", "known 0s", "own 10m0s", "own 15m0s", "known 15m0s", "own 45m0s", "known 45m0s"}, true},
		"broken":             {"https://own.example/a/project.git", "500", gitLab, "404", []string{"own 0s", "own 1m0s", "own 3m0s", "own 7m0s", "own 15m0s", "own 31m0s"}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			clock := newClock()
			start := clock.Now()
			c := New(Options{Hosts: func() []store.WebGitLabHost {
				return []store.WebGitLabHost{{Host: "own.example", AuthSource: sourcePAT, Token: "glpat-own"}, {Host: "known.example", AuthSource: sourcePAT, Token: "glpat-known"}}
			}})
			c.now, c.retryDelay = clock.Now, time.Nanosecond
			c.lookPath = notInstalled
			c.helper = func(context.Context, string, string, []string, string, ...string) (string, error) {
				return "", errors.New("not installed")
			}
			c.getenv = func(string) string { return "" }
			var asked []string
			c.http.Transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
				host, _, _ := strings.Cut(r.URL.Host, ".")
				status, _ := strconv.Atoi(map[string]string{"own": tc.own, "known": tc.known}[host])
				header := gitLab.Clone()
				if host == "own" {
					header = tc.header.Clone()
				}
				if header == nil {
					header = http.Header{}
				}
				if header.Set("Retry-After", "600"); status != http.StatusTooManyRequests {
					header.Del("Retry-After")
				}
				if at := host + " " + clock.Now().Sub(start).String(); !slices.Contains(asked, at) { // a broken one is tried again at once
					asked = append(asked, at)
				}
				return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader("{}")), Request: r}, nil
			})
			gate, ok := c.repoAt(t.TempDir(), tc.remote)
			if !ok {
				t.Fatal("no origin")
			}
			hour := func() []string {
				asked, start = nil, clock.Now()
				for range 60 * 60 / 5 {
					if _, err := gate.Find(ByItself(t.Context())); err == nil {
						t.Fatal("found")
					}
					clock.Later(5 * time.Second)
				}
				return asked
			}
			got := hour()
			if tc.about {
				of := func(host string, asked []string) (out []time.Duration) {
					for _, q := range asked {
						if d, err := time.ParseDuration(strings.TrimPrefix(q, host+" ")); err == nil {
							out = append(out, d)
						}
					}
					return out
				}
				if !near(of("own", got), of("own", tc.want)...) || !near(of("known", got), of("known", tc.want)...) {
					t.Errorf("asked %q, want about %q", got, tc.want)
				}
				return
			}
			if !slices.Equal(got, tc.want) {
				t.Errorf("asked %q, want %q", got, tc.want)
			}
			if got := hour(); len(got) != 0 {
				t.Errorf("later: asked %q", got)
			}
			asked = nil
			for range 5 {
				_, _ = gate.Find(t.Context())
			}
			if len(asked) == 0 || asked[0] != "own 1h0m0s" {
				t.Errorf("a click: asked %q", asked)
			}
			c.Forget()
			if got := hour(); !slices.Equal(got, tc.want) {
				t.Errorf("after changed settings: asked %q, want %q", got, tc.want)
			}
		})
	}
}

// near reports whether got are the times want, each at most a tenth and 10 seconds
// for each before it later.
func near(got []time.Duration, want ...time.Duration) bool {
	if len(got) != len(want) {
		return false
	}
	for i, w := range want {
		if got[i] < w || got[i] > w+w/10+time.Duration(i+1)*10*time.Second {
			return false
		}
	}
	return true
}

// The search for the GitLab of an origin asks several hosts, each with its own
// token only, and glab gets the environment's token only for the host it is for.
func TestHostSearchKeepsEachTokenAtItsHost(t *testing.T) {
	t.Parallel()
	c := New(Options{Hosts: func() []store.WebGitLabHost {
		return []store.WebGitLabHost{{Host: "third.example", AuthSource: sourcePAT, Token: "glpat-third"}}
	}})
	c.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "own.example"}[name]
	}
	sent := map[string][]string{}
	c.http.Transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
		sent[r.URL.Host] = append(sent[r.URL.Host], r.Header.Get("PRIVATE-TOKEN")+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})
	c.lookPath = func(name string) (string, error) { return "/bin/" + name, nil }
	runs := map[string][]string{} // glab's arguments to its environment
	c.helper = func(_ context.Context, _, _ string, env []string, name string, args ...string) (string, error) {
		if name == "/bin/glab" {
			runs[strings.Join(args, " ")] = env
		}
		return "", nil
	}
	gate, ok := c.repoAt(t.TempDir(), "git@git.other.example:team/app.git")
	if found, lost := findProject(t.Context(), gate, true); !ok || found.Host != "" || lost.err == nil || lost.passes {
		t.Fatalf("found = %+v, lost = %+v", found, lost)
	}
	for host, tokens := range sent {
		want := map[string]string{"own.example": "glpat-env", "third.example": "glpat-third"}[host]
		if want == "" || slices.ContainsFunc(tokens, func(token string) bool { return token != want }) {
			t.Errorf("%s got %q, want only %q", host, tokens, want)
		}
	}
	if len(sent) != 2 {
		t.Errorf("asked %v, want the two hosts with a token", sent)
	}
	_, _ = c.glabToken(t.Context(), "own.example", ""), c.glabToken(t.Context(), "git.other.example", "")
	for _, args := range []string{"config get host", "config get api_host --host own.example", "config get subfolder --host git.other.example", "auth status --hostname own.example --show-token"} {
		if runs[args] == nil {
			t.Errorf("glab %s did not run: %v", args, runs)
		}
	}
	for args, env := range runs {
		for _, name := range tokenVars {
			own := strings.Contains(args, "own.example") && strings.Contains(args, "token")
			if slices.Contains(env, name+"=") == own {
				t.Errorf("glab %s: %s taken away is %v, want %v", args, name, !own, own)
			}
		}
		if !slices.Contains(env, "GLAB_SEND_TELEMETRY=false") || !slices.Contains(env, "GLAB_CHECK_UPDATE=false") {
			t.Errorf("glab %s also reports the run: %q", args, env)
		}
	}
}

// The subfolder that glab is told is the first name of the project's address,
// whatever its capitals.
func TestSubfolderIsFoundWithoutRegardToCase(t *testing.T) {
	t.Parallel()
	c := New(Options{})
	tools(map[string]string{"glab config get subfolder --host git.corp.example": "gitlab\n"})(c)
	gate, _ := c.repoAt(t.TempDir(), "https://git.corp.example/GitLab/group/project.git")
	if gate = gate.Placed(t.Context()); gate.base != "https://git.corp.example/gitlab" || gate.Path != "group/project" {
		t.Fatalf("placed = %+v", gate)
	}
}

// The places to look for a project are not tried while uam waits: nothing was
// asked, so nothing says that the project is not there.
func TestProjectIsNotLookedForWhileUAMWaits(t *testing.T) {
	t.Parallel()
	if notThere(&WaitError{Until: time.Now()}) || !notThere(ErrNoCredentials) {
		t.Fatal("a question that was not asked counts as an answer")
	}
}
