package web

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// errSlow is no answer in time, in the words a provider has for it.
var errSlow error = slowError{}

type slowError struct{}

func (slowError) Error() string        { return "Fake is slow. UAM tries again." }
func (slowError) Is(target error) bool { return target == agentapi.ErrNoAnswer }

// slowProvider does not answer its check in time until let is closed; then
// it answers as accountProvider does. checks counts the ones begun, running
// those that overlap.
type slowProvider struct {
	*accountProvider
	let     chan struct{}
	checks  atomic.Int32
	patient atomic.Bool // a check waits for let instead of failing at once
}

func (p *slowProvider) Check(ctx context.Context) error {
	p.checks.Add(1)
	if p.patient.Load() {
		select {
		case <-p.let:
		case <-ctx.Done():
		}
	}
	select {
	case <-p.let:
		return p.accountProvider.Check(ctx)
	default:
		return errSlow
	}
}

func newSlowProvider(signedIn bool) *slowProvider {
	return &slowProvider{accountProvider: newAccountProvider(signedIn), let: make(chan struct{})}
}

// quickAsks shortens the waits between the checks of a slow provider. The
// test must not be parallel.
func quickAsks(t *testing.T, waits ...time.Duration) {
	t.Helper()
	old := slowCheckWaits
	slowCheckWaits = waits
	t.Cleanup(func() { slowCheckWaits = old })
}

// A CLI that does not answer in time is not unavailable: the provider is
// starting, is asked again until it answers, and browsers are told.
func TestSlowProviderIsAskedAgainUntilItAnswers(t *testing.T) {
	for _, tc := range []struct {
		name     string
		signedIn bool
	}{{"signed in", true}, {"signed out", false}} {
		t.Run(tc.name, func(t *testing.T) {
			quickAsks(t, 5*time.Millisecond)
			prov := newSlowProvider(tc.signedIn)
			m := startManager(t, openTestStore(t), prov)
			sub, _, err := m.Subscribe("")
			noErr(t, err)
			defer m.Unsubscribe(sub)
			info := providerInfo(t, m, "fake")
			if !info.Starting || info.Available || info.SignedOut || info.Reason != "Fake is slow. UAM tries again." {
				t.Fatalf("before an answer = %+v", info)
			}
			for deadline := time.Now().Add(5 * time.Second); prov.checks.Load() < 4; time.Sleep(time.Millisecond) {
				if time.Now().After(deadline) {
					t.Fatalf("asked %d times", prov.checks.Load())
				}
			}
			if !providerInfo(t, m, "fake").Starting {
				t.Fatal("no answer ended the wait")
			}
			close(prov.let)
			frameOf(t, sub, "providers")
			info = providerInfo(t, m, "fake")
			if info.Starting || info.Available != tc.signedIn || info.SignedOut == tc.signedIn || len(info.Models) != 1 {
				t.Fatalf("after the answer = %+v", info)
			}
			// It answered: nothing asks it any more.
			asked := prov.checks.Load()
			time.Sleep(50 * time.Millisecond)
			if n := prov.checks.Load(); n != asked {
				t.Fatalf("asked %d times more", n-asked)
			}
		})
	}
}

// A Thread started meanwhile waits for the answer, and one that comes too
// early for it says what it waits for.
func TestCreateWaitsForASlowProvider(t *testing.T) {
	quickAsks(t, time.Hour)
	prov := newSlowProvider(true)
	m := startManager(t, openTestStore(t), prov)
	req := CreateRequest{ProjectID: addProject(t, m, t.TempDir()), Provider: "fake", Model: "a"}
	if _, err := m.Create(req); err == nil || err.Error() != "Fake is slow. UAM tries again. Send this again when it is ready." {
		t.Fatalf("Create before an answer = %v", err)
	}
	prov.patient.Store(true)
	time.AfterFunc(20*time.Millisecond, func() { close(prov.let) })
	got, err := m.Create(req)
	noErr(t, err)
	if got.Model != "a" {
		t.Fatalf("created on %q", got.Model)
	}
	if info := providerInfo(t, m, "fake"); !info.Available || info.Starting {
		t.Fatalf("after the answer = %+v", info)
	}
}

// The account page can start the runtime before the next check: signed out or
// in, the provider is what the runtime says, and starting no more.
func TestAccountReadEndsTheSlowStart(t *testing.T) {
	quickAsks(t, time.Hour)
	for _, signedIn := range []bool{true, false} {
		prov := newSlowProvider(signedIn)
		m := startManager(t, openTestStore(t), prov)
		sub, _, err := m.Subscribe("")
		noErr(t, err)
		close(prov.let)
		_, err = m.Account(t.Context(), "fake")
		noErr(t, err)
		frameOf(t, sub, "providers")
		m.Unsubscribe(sub)
		if info := providerInfo(t, m, "fake"); info.Starting || info.Available != signedIn || info.SignedOut == signedIn || len(info.Models) != 1 {
			t.Fatalf("signed in %v: after the account was read = %+v", signedIn, info)
		}
	}
}

// A check cut short by who asked says nothing about the provider.
func TestCancelledCheckChangesNothing(t *testing.T) {
	quickAsks(t, time.Hour)
	prov := newSlowProvider(true)
	m := startManager(t, openTestStore(t), prov)
	before := providerInfo(t, m, "fake")
	prov.SetCheckError(context.Canceled)
	close(prov.let)
	if err := m.checkAvailability(t.Context(), prov, checkTimeout); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled check = %v", err)
	}
	if got := providerInfo(t, m, "fake"); !got.Starting || got.Reason != before.Reason {
		t.Fatalf("after a cancelled check = %+v", got)
	}
}

// What the runtime said stays when a later check gets no answer; a refusal
// from before it ran gives way, as the owner may have just put it right.
func TestNoAnswerKeepsWhatIsKnown(t *testing.T) {
	t.Parallel()
	p := newAccountProvider(true)
	for name, known := range map[string]ProviderInfo{
		"available":     {Available: true},
		"signed out":    {SignedOut: true, Reason: "sign in"},
		"other account": {AccountMismatch: true, Reason: "linked to octo"},
	} {
		got := known
		got.answer(p, errSlow)
		if got.Starting || got.Available != known.Available || got.SignedOut != known.SignedOut || got.Reason != known.Reason {
			t.Errorf("%s: after no answer = %+v", name, got)
		}
	}
	for name, known := range map[string]ProviderInfo{"nothing": {}, "not installed": {Reason: "not installed"}, "too old": {CLITooOld: true, Reason: "too old"}} {
		got := known
		got.answer(p, errSlow)
		if !got.Starting || got.CLITooOld || !strings.HasPrefix(got.Reason, "Fake is slow") {
			t.Errorf("%s: after no answer = %+v", name, got)
		}
		got.answer(p, errors.New("exit 1"))
		if got.Starting || got.Available || got.Reason != "exit 1" {
			t.Errorf("%s: a broken CLI after a slow one = %+v", name, got)
		}
	}
	if want := []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, time.Minute}; !slices.Equal(slowCheckWaits, want) {
		t.Errorf("waits = %v, want %v", slowCheckWaits, want)
	}
}
