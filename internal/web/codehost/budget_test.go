package web

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

// budgetGate is a client of a GitLab that answers as the test says, both on the
// test's clock.
func budgetGate(t *testing.T) (*pacedGitLab, glabGate, func(byItSelf bool) error) {
	t.Helper()
	p := newPaced(t)
	gate, ok := p.m.glab.origin(t.Context(), p.repo)
	if !ok {
		t.Fatal("no origin")
	}
	return p.git, gate, func(own bool) error {
		ctx := t.Context()
		if own {
			ctx = byItself(ctx)
		}
		var user struct{}
		_, err := gitLabGetJSON(ctx, gate, "user", &user)
		return err
	}
}

func (g *pacedGitLab) later(d time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.now = g.now.Add(d)
}

func (g *pacedGitLab) answers(status int, header map[string]string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.answer = func(w http.ResponseWriter, _ string) bool {
		for name, value := range header {
			w.Header().Set(name, value)
		}
		if status != 0 {
			w.WriteHeader(status)
		}
		return status != 0
	}
}

func waitsOf(err error) bool {
	var waits *gitLabWaits
	return errors.As(err, &waits)
}

// uam asks one GitLab at most 120 times in an hour by itself. The owner's clicks
// go on, and do not count against it.
func TestGitLabBudgetOfAnHour(t *testing.T) {
	git, gate, ask := budgetGate(t)
	for range 5 {
		noErr(t, ask(false))
	}
	for i := range gitLabHourly {
		if err := ask(true); err != nil {
			t.Fatalf("request %d: %v", i, err)
		}
		git.later(time.Second)
	}
	if err := ask(true); !waitsOf(err) || !strings.Contains(err.Error(), "UAM waits until ") {
		t.Fatalf("one more: %v", err)
	}
	noErr(t, ask(false))
	if got := gate.client().askedOf(gate); got.hour != gitLabHourly+7 || got.today != got.hour || got.until.IsZero() {
		t.Fatalf("Health says %+v", got) // with the one that added the project
	}
	git.later(time.Hour - 2*time.Minute - time.Second)
	if err := ask(true); !waitsOf(err) {
		t.Fatalf("before the hour is over: %v", err)
	}
	git.later(time.Second)
	noErr(t, ask(true))
	if err := ask(true); !waitsOf(err) {
		t.Fatalf("only one was an hour ago: %v", err)
	}
}

// GitLab's Retry-After holds everybody, and what it says of its own limit only
// what uam asks by itself.
func TestGitLabBudgetObeysGitLab(t *testing.T) {
	git, gate, ask := budgetGate(t)
	git.answers(http.StatusTooManyRequests, map[string]string{"Retry-After": "600"})
	if err := ask(true); !gitLabHeld(err) || waitsOf(err) {
		t.Fatalf("the refused one: %v", err)
	}
	git.answers(0, nil)
	git.later(9 * time.Minute)
	git.take()
	if err := ask(false); !gitLabHeld(err) || !waitsOf(ask(true)) || len(git.take()) != 0 {
		t.Fatalf("within Retry-After: %v", err)
	}
	git.later(2 * time.Minute)
	noErr(t, ask(true))

	reset := func(left int) map[string]string {
		return map[string]string{"RateLimit-Limit": "100", "RateLimit-Remaining": strconv.Itoa(left), "RateLimit-Reset": strconv.FormatInt(git.now.Add(5*time.Minute).Unix(), 10)}
	}
	git.answers(0, reset(11))
	noErr(t, ask(true))
	git.answers(0, reset(10))
	noErr(t, ask(true))
	if err := ask(true); !waitsOf(err) {
		t.Fatalf("a tenth of the limit is left: %v", err)
	}
	noErr(t, ask(false))
	if until := gate.client().waits(gate).Sub(git.now); until < 5*time.Minute || until > 6*time.Minute {
		t.Fatalf("waits for %s", until)
	}
	git.answers(0, nil)
	git.later(6 * time.Minute)
	noErr(t, ask(true))
}

// Errors in a row double the wait, up to half an hour. A click tries at once,
// and an answer ends the wait.
func TestGitLabBudgetRestsAfterErrors(t *testing.T) {
	git, gate, ask := budgetGate(t)
	git.answers(http.StatusBadGateway, nil)
	for _, want := range []time.Duration{1, 2, 4, 8, 16, 30, 30} {
		git.take()
		if err := ask(true); err == nil || waitsOf(err) {
			t.Fatalf("before a wait of %d minutes: %v", want, err)
		}
		if n := len(git.take()); n != 1 {
			t.Fatalf("one request was made %d times", n)
		}
		got := gate.client().waits(gate).Sub(git.now)
		if got < want*time.Minute || got > want*time.Minute*11/10+time.Second {
			t.Fatalf("waits for %s, want %d minutes", got, want)
		}
		if err := ask(true); !waitsOf(err) || len(git.take()) != 0 {
			t.Fatalf("within the wait: %v", err)
		}
		git.later(got)
	}
	if said := gate.client().askedOf(gate); !strings.Contains(said.words(git.now), "status 502") {
		t.Fatalf("Health says %q", said.words(git.now))
	}
	_ = ask(true)
	git.take()
	if err := ask(false); err == nil || len(git.take()) != 3 {
		t.Fatalf("a click is tried three times: %v", err)
	}
	git.answers(0, nil)
	noErr(t, ask(false))
	noErr(t, ask(true))
	if words := gate.client().askedOf(gate).words(git.now.Add(25 * time.Hour)); strings.Contains(words, "error") || strings.Contains(words, "until") {
		t.Fatalf("Health says %q a day later", words)
	}
}

// Session stats count what GitLab was asked, and what had to wait.
func TestGitLabBudgetCounts(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	_, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	asked, waited := p.m.counted("gitlab_requests"), p.m.counted("gitlab_requests_waited")
	if n := len(p.run(10 * time.Minute)); n == 0 || p.m.counted("gitlab_requests")-asked != n || p.m.counted("gitlab_requests_waited") != waited {
		t.Fatalf("%d questions, counted %d and %d", n, p.m.counted("gitlab_requests")-asked, p.m.counted("gitlab_requests_waited")-waited)
	}
	p.git.answers(http.StatusTooManyRequests, map[string]string{"Retry-After": "1200"})
	if n := len(p.run(18 * time.Minute)); n != 1 || p.m.counted("gitlab_requests_waited") > waited+1 {
		t.Fatalf("%d questions while GitLab holds uam, %d waited", n, p.m.counted("gitlab_requests_waited")-waited)
	}
}
