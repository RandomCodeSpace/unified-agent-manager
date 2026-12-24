package codehost

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// pacedGitLab is a GitLab on the test's clock that answers as the test says. It
// counts what it is asked.
type pacedGitLab struct {
	*codehosttest.Clock
	mu     sync.Mutex
	status int
	header map[string]string
	asked  int
}

func (g *pacedGitLab) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.asked++
	w.Header().Set("Date", g.Now().UTC().Format(http.TimeFormat))
	w.Header().Set("X-Gitlab-Meta", "{}")
	for name, value := range g.header {
		w.Header().Set(name, value)
	}
	if g.status != 0 {
		w.WriteHeader(g.status)
		return
	}
	_, _ = io.WriteString(w, "{}")
}

func (g *pacedGitLab) answers(status int, header map[string]string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.status, g.header = status, header
}

// take is how often it was asked since the last take.
func (g *pacedGitLab) take() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := g.asked
	g.asked = 0
	return n
}

// budgetGate is a client of a GitLab that answers as the test says, both on the
// test's clock.
func budgetGate(t *testing.T) (*pacedGitLab, Repo, func(byItSelf bool) error) {
	t.Helper()
	git := &pacedGitLab{Clock: newClock()}
	srv := httptest.NewServer(git)
	t.Cleanup(srv.Close)
	c := gitLabTestClient(srv)
	c.now = git.Now
	gate, err := c.Repo(t.Context(), glabTestRepo(t, "https://gitlab.example.com/group/repo.git"))
	noErr(t, err)
	return git, gate, func(own bool) error {
		ctx := t.Context()
		if own {
			ctx = ByItself(ctx)
		}
		var user struct{}
		return gate.Get(ctx, "user", &user, Ask{})
	}
}

func waitsOf(err error) bool {
	var waits *WaitError
	return errors.As(err, &waits)
}

// uam asks one GitLab at most 120 times in an hour by itself. The owner's clicks
// go on, and do not count against it.
func TestGitLabBudgetOfAnHour(t *testing.T) {
	git, gate, ask := budgetGate(t)
	for range 5 {
		noErr(t, ask(false))
	}
	for i := range hourly {
		if err := ask(true); err != nil {
			t.Fatalf("request %d: %v", i, err)
		}
		git.Later(time.Second)
	}
	if err := ask(true); !waitsOf(err) || !strings.Contains(err.Error(), "UAM waits until ") {
		t.Fatalf("one more: %v", err)
	}
	noErr(t, ask(false))
	if got, times := gate.Usage(), hourly+6; !strings.Contains(got, fmt.Sprintf("%d times in the last hour and %d times today. UAM asks nothing by itself until ", times, times)) {
		t.Fatalf("Health says %q", got)
	}
	git.Later(time.Hour - 2*time.Minute - time.Second)
	if err := ask(true); !waitsOf(err) {
		t.Fatalf("before the hour is over: %v", err)
	}
	git.Later(time.Second)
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
	if err := ask(true); !Held(err) || waitsOf(err) {
		t.Fatalf("the refused one: %v", err)
	}
	git.answers(0, nil)
	git.Later(9 * time.Minute)
	git.take()
	if err := ask(false); !Held(err) || !waitsOf(ask(true)) || git.take() != 0 {
		t.Fatalf("within Retry-After: %v", err)
	}
	git.Later(2 * time.Minute)
	noErr(t, ask(true))

	reset := func(left int) map[string]string {
		return map[string]string{"RateLimit-Limit": "100", "RateLimit-Remaining": strconv.Itoa(left), "RateLimit-Reset": strconv.FormatInt(git.Now().Add(5*time.Minute).Unix(), 10)}
	}
	git.answers(0, reset(11))
	noErr(t, ask(true))
	git.answers(0, reset(10))
	noErr(t, ask(true))
	if err := ask(true); !waitsOf(err) {
		t.Fatalf("a tenth of the limit is left: %v", err)
	}
	noErr(t, ask(false))
	if until := gate.Waits().Sub(git.Now()); until < 5*time.Minute || until > 6*time.Minute {
		t.Fatalf("waits for %s", until)
	}
	git.answers(0, nil)
	git.Later(6 * time.Minute)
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
		if n := git.take(); n != 1 {
			t.Fatalf("one request was made %d times", n)
		}
		got := gate.Waits().Sub(git.Now())
		if got < want*time.Minute || got > want*time.Minute*11/10+time.Second {
			t.Fatalf("waits for %s, want %d minutes", got, want)
		}
		if err := ask(true); !waitsOf(err) || git.take() != 0 {
			t.Fatalf("within the wait: %v", err)
		}
		git.Later(got)
	}
	if said := gate.Usage(); !strings.Contains(said, "status 502") {
		t.Fatalf("Health says %q", said)
	}
	_ = ask(true)
	git.take()
	if err := ask(false); err == nil || git.take() != 3 {
		t.Fatalf("a click is tried three times: %v", err)
	}
	git.answers(0, nil)
	noErr(t, ask(false))
	noErr(t, ask(true))
	git.Later(25 * time.Hour)
	if words := gate.Usage(); strings.Contains(words, "error") || strings.Contains(words, "until") {
		t.Fatalf("Health says %q a day later", words)
	}
}
