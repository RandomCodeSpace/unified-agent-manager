package codehost

import (
	"errors"
	"net/http"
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
	c.NoteNoSignIn("")
	if _, err := gate.FindSignedIn(t.Context()); !errors.Is(err, ErrNoCredentials) || c.LacksSignIn(host) || c.LacksSignIn("") {
		t.Fatalf("a click began the wait: %v", err)
	}
	if _, err := gate.FindSignedIn(ByItself(t.Context())); !errors.Is(err, ErrNoCredentials) || !c.LacksSignIn(host) {
		t.Fatalf("uam's own look did not begin the wait: %v", err)
	}
	c.getenv = token
	clock.Later(signInWait - time.Second)
	c.NoteNoSignIn(host) // which makes it no longer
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
		c.NoteNoSignIn(host)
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
		if err := gate.Get(ByItself(t.Context()), gate.Endpoint(), new(any), Ask{Keep: time.Minute, Refused: true}); !errors.As(err, &refused) || refused.StatusCode != http.StatusNotFound {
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
	gate.Shown()
	if !asks() {
		t.Fatal("Shown does not end it")
	}
}

// A kept answer counts by its age, and Get gives the headers of one that is not kept.
func TestGetKeepsAsItIsAsked(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{"projects/group%2Fsub%2Frepo": {Body: `{"id":42}`}, "/version": {Body: "{}"}})
	clock := newClock()
	gate.c.now = clock.Now
	asks := func(how Ask) bool {
		t.Helper()
		before := gitLabCalls(gate)
		var project struct{ ID int64 }
		if err := gate.Get(t.Context(), gate.Endpoint(), &project, how); err != nil || project.ID != 42 {
			t.Fatalf("project = %+v, %v", project, err)
		}
		return gitLabCalls(gate) != before
	}
	var header http.Header
	if !asks(Ask{Header: &header}) || header.Get("Content-Type") != "application/json" || !asks(Ask{}) {
		t.Fatal("an answer was kept for an Ask that keeps none")
	}
	if !asks(Ask{Keep: time.Minute}) || asks(Ask{Keep: time.Minute}) || !asks(Ask{Keep: -1}) || asks(Ask{Rarely: true}) {
		t.Fatal("the kept answer does not count as asked")
	}
	if gate.Forget(); !asks(Ask{Rarely: true}) {
		t.Fatal("the answer counts after Forget")
	}
	clock.Later(time.Minute)
	if !asks(Ask{Keep: time.Minute}) {
		t.Fatal("an old answer counts")
	}
	if err := gate.Get(t.Context(), "/version", new(any), Ask{}); err != nil {
		t.Fatalf("an address beside the API: %v", err)
	}
}
