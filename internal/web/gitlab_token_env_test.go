package web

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
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// A project that is not found is looked for by uam itself after one minute, five
// and thirty, and then no more; where no GitLab is, once. A GitLab that works no
// more is asked as its host is (gitLabRest), and never before the time it gave. A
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
			clock := &testClock{at: time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)}
			start := clock.now()
			c := newGitLabClient(func() []store.WebGitLabHost {
				return []store.WebGitLabHost{{Host: "own.example", AuthSource: gitLabAuthPAT, Token: "glpat-own"}, {Host: "known.example", AuthSource: gitLabAuthPAT, Token: "glpat-known"}}
			})
			c.now, c.retryDelay = clock.now, time.Nanosecond
			c.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
			c.run = func(context.Context, string, string, []string, string, ...string) (string, error) {
				return "", errors.New("not installed")
			}
			c.getenv = func(string) string { return "" }
			var asked []string
			c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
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
				if at := host + " " + clock.now().Sub(start).String(); !slices.Contains(asked, at) { // a broken one is tried again at once
					asked = append(asked, at)
				}
				return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader("{}")), Request: r}, nil
			})
			g := glabGovernor{api: c}
			gate, ok := glabOriginFromRemote(t.TempDir(), tc.remote)
			if gate.api = c; !ok {
				t.Fatal("no origin")
			}
			hour := func() []string {
				asked, start = nil, clock.now()
				for range 60 * 60 / 5 {
					if _, err := g.withWeb(byItself(t.Context()), gate); err == nil {
						t.Fatal("found")
					}
					clock.later(5 * time.Second)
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
				_, _ = g.withWeb(t.Context(), gate)
			}
			if len(asked) == 0 || asked[0] != "own 1h0m0s" {
				t.Errorf("a click: asked %q", asked)
			}
			g.forget()
			if got := hour(); !slices.Equal(got, tc.want) {
				t.Errorf("after changed settings: asked %q, want %q", got, tc.want)
			}
		})
	}
}

// The search for the GitLab of an origin asks several hosts, each with its own
// token only, and glab gets the environment's token only for the host it is for.
func TestHostSearchKeepsEachTokenAtItsHost(t *testing.T) {
	t.Parallel()
	c := newGitLabClient(func() []store.WebGitLabHost {
		return []store.WebGitLabHost{{Host: "third.example", AuthSource: gitLabAuthPAT, Token: "glpat-third"}}
	})
	c.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "own.example"}[name]
	}
	sent := map[string][]string{}
	c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		sent[r.URL.Host] = append(sent[r.URL.Host], r.Header.Get("PRIVATE-TOKEN")+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})
	c.lookPath = func(name string) (string, error) { return "/bin/" + name, nil }
	runs := map[string][]string{} // glab's arguments to its environment
	c.run = func(_ context.Context, _, _ string, env []string, name string, args ...string) (string, error) {
		if name == "/bin/glab" {
			runs[strings.Join(args, " ")] = env
		}
		return "", nil
	}
	gate, ok := glabOriginFromRemote(t.TempDir(), "git@git.other.example:team/app.git")
	gate.api = c
	if found, lost := findGitLabProject(t.Context(), gate, true); !ok || found.host != "" || lost.err == nil || lost.passes {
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
		for _, name := range gitLabTokenVars {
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
