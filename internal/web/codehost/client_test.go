package codehost

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// uam by itself leaves a host without a sign-in alone for a while.
func TestAHostWithoutASignInWaits(t *testing.T) {
	t.Parallel()
	const host = codehosttest.Host
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{"projects/group%2Fsub%2Frepo": {Body: `{"id":42}`}})
	c, clock := gate.c, newClock()
	c.now = clock.Now
	token := c.getenv
	c.getenv = func(string) string { return "" }
	c.NoteNoSignIn("", clock.Now())
	if _, err := gate.FindSignedIn(t.Context()); !errors.Is(err, ErrNoCredentials) || c.LacksSignIn(host) || c.LacksSignIn("") {
		t.Fatalf("a click began the wait: %v", err)
	}
	if _, err := gate.FindSignedIn(ByItself(t.Context())); !errors.Is(err, ErrNoCredentials) || !c.LacksSignIn(host) {
		t.Fatalf("uam's own look did not begin the wait: %v", err)
	}
	c.getenv = token
	clock.Later(signInWait - time.Second)
	c.NoteNoSignIn(host, clock.Now()) // which makes it no longer
	if _, err := gate.FindSignedIn(ByItself(t.Context())); !errors.Is(err, ErrNoCredentials) || gitLabCalls(gate) != "" {
		t.Fatalf("asked in the wait: %v", err)
	}
	clock.Later(time.Second)
	if got, err := gate.FindSignedIn(ByItself(t.Context())); err != nil || got.ID != 42 || gate.Known().ID != 42 {
		t.Fatalf("after the wait: %+v, %v", got, err)
	}
	for name, end := range map[string]func(){
		"the host": func() { c.RetrySignIn(host) }, "each host": func() { c.RetrySignIn("") }, "Recheck": c.Recheck, "Forget": c.Forget,
	} {
		c.NoteNoSignIn(host, clock.Now())
		if end(); c.LacksSignIn(host) {
			t.Errorf("%s does not end the wait", name)
		}
	}
	if gate.Known().ID != 0 {
		t.Error("the project is still known after Forget")
	}
}

// uam by itself asks again for what GitLab refused after an hour, and at once when
// the owner looks or GitLab showed the project.
func TestARefusalCountsForAnHour(t *testing.T) {
	t.Parallel()
	answers := map[string]codehosttest.Answer{}
	gate := gitLabClientFake(t, answers)
	clock := newClock()
	gate.c.now = clock.Now
	asks := func() bool {
		before := gitLabCalls(gate)
		var refused *Error
		if err := gate.Get(ByItself(t.Context()), gate.endpoint(), new(any), Ask{Keep: time.Minute, Refused: true}); !errors.As(err, &refused) || refused.StatusCode != http.StatusNotFound {
			t.Fatalf("err = %v", err)
		}
		return gitLabCalls(gate) != before
	}
	if !asks() || asks() {
		t.Fatal("the refusal does not count")
	}
	clock.Later(refusedFor)
	if !asks() {
		t.Fatal("the refusal counts for longer than an hour")
	}
	gate.c.RetryRefused()
	if !asks() {
		t.Fatal("RetryRefused does not end it")
	}
	gate.shown()
	if !asks() {
		t.Fatal("shown does not end it")
	}
}

// A kept answer counts by its age, and Get gives the headers of one that is not kept.
func TestGetKeepsAsItIsAsked(t *testing.T) {
	t.Parallel()
	var asked atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"id":%d}`, asked.Add(1)) // each answer has the next number
	}))
	t.Cleanup(srv.Close)
	clock := newClock()
	gate := Repo{Host: codehosttest.Host, Path: codehosttest.Path, Dir: t.TempDir(), c: gitLabTestClient(srv)}
	gate.c.now = clock.Now
	var header http.Header
	for _, step := range []struct {
		name  string
		first func()
		how   Ask
		want  int64
	}{
		{"with the headers", nil, Ask{Header: &header}, 1},
		{"without Keep", nil, Ask{}, 2},
		{"nothing is kept yet", nil, Ask{Keep: time.Minute}, 3},
		{"kept", nil, Ask{Keep: time.Minute}, 3},
		{"a negative Keep", nil, Ask{Keep: -1}, 4},
		{"its answer is kept", nil, Ask{Rarely: true}, 4},
		{"after Forget", gate.Forget, Ask{Rarely: true}, 5},
		{"too old", func() { clock.Later(time.Minute) }, Ask{Keep: time.Minute}, 6},
	} {
		if step.first != nil {
			step.first()
		}
		var project struct{ ID int64 }
		if err := gate.Get(t.Context(), gate.endpoint(), &project, step.how); err != nil || project.ID != step.want {
			t.Fatalf("%s: answer %d, %v, want %d", step.name, project.ID, err, step.want)
		}
	}
	if header.Get("Content-Type") != "application/json" {
		t.Fatalf("headers = %v", header)
	}
	if err := gate.Get(t.Context(), "/version", new(any), Ask{}); err != nil {
		t.Fatalf("an address beside the API: %v", err)
	}
}

// The wait for a sign-in counts from the begin of the search for it, however long that
// takes.
func TestTheWaitForASignInBeginsWithTheSearch(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, nil)
	c, clock := gate.c, newClock()
	c.now, c.getenv = clock.Now, func(string) string { return "" }
	c.helper = func(context.Context, string, string, []string, string, ...string) (string, error) {
		clock.Later(15 * time.Second)
		return "", errors.New("no credential helper")
	}
	began := clock.Now()
	if _, err := gate.FindSignedIn(ByItself(t.Context())); !errors.Is(err, ErrNoCredentials) || !clock.Now().After(began) {
		t.Fatalf("err = %v", err)
	}
	clock.Later(began.Add(signInWait - time.Second).Sub(clock.Now()))
	if !c.LacksSignIn(gate.SignIn()) {
		t.Fatal("the wait ends too early")
	}
	clock.Later(time.Second)
	if c.LacksSignIn(gate.SignIn()) {
		t.Fatal("the wait is longer than signInWait")
	}
}

// A wait that ends while it is looked at has either no search or one that begins the next
// wait. Each look at the clock takes a second, and the wait ends at one of the first looks.
func TestTheWaitForASignInIsRenewed(t *testing.T) {
	t.Parallel()
	for looks := range time.Duration(6) {
		gate := gitLabClientFake(t, nil)
		c, end, searches := gate.c, newClock().Now(), 0
		c.getenv = func(string) string { return "" }
		c.helper = func(context.Context, string, string, []string, string, ...string) (string, error) {
			searches++
			return "", errors.New("no credential helper")
		}
		now := end.Add(-looks * time.Second)
		c.now = func() time.Time {
			now = now.Add(time.Second)
			return now
		}
		c.signInWaits = map[string]time.Time{gate.SignIn(): end}
		for searches == 0 {
			if _, err := gate.FindSignedIn(ByItself(t.Context())); !errors.Is(err, ErrNoCredentials) {
				t.Fatalf("err = %v", err)
			}
		}
		if !c.signInWaits[gate.SignIn()].After(end) {
			t.Errorf("%d looks before the end: the search that failed began no wait", looks)
		}
	}
}

// The zero Repo, as of a folder whose origin could not be read, asks nothing and stops
// nobody.
func TestTheZeroRepo(t *testing.T) {
	t.Parallel()
	var none Repo
	ctx, at := t.Context(), newClock().Now()
	_, find := none.Find(ctx)
	_, signedIn := none.FindSignedIn(ctx)
	_, cli := none.cli(ctx, "version")
	_, branch := none.defaultBranch(ctx)
	_, moves := none.Moves(ctx, at)
	_, runs := none.Runs(ctx, "main", codehosttest.SHA)
	for name, err := range map[string]error{"Find": find, "FindSignedIn": signedIn, "CLI": cli, "DefaultBranch": branch, "Moves": moves, "Runs": runs, "Get": none.Get(ctx, "user", new(any), Ask{Rarely: true})} {
		if !errors.Is(err, ErrNoHost) {
			t.Errorf("%s = %v", name, err)
		}
	}
	_, pipeline := none.Pipeline(ctx, codehosttest.SHA, "main")
	_, log := none.JobLog(ctx, 1, 1)
	if pipeline == nil || log == nil {
		t.Errorf("Pipeline = %v, JobLog = %v", pipeline, log)
	}
	none.Forget()
	none.shown()
	if none.Known() != none || none.Placed(ctx) != none || !none.Waits().IsZero() || none.Since(at) != at || none.Usage() != "" || none.Status(ctx, true).AuthSource != SourceNone {
		t.Error("the zero Repo has an answer")
	}
}
