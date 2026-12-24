package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

type taskForkProvider struct {
	*agenttest.Pager
	mu       sync.Mutex
	reads    []agentapi.ForkBoundaryRequest
	calls    []agentapi.ForkRequest
	readHook func(agentapi.ForkBoundaryRequest) error
	forkHook func(agentapi.ForkRequest) (string, error)
}

func (p *taskForkProvider) ReadForkBoundary(_ context.Context, req agentapi.ForkBoundaryRequest) (agentapi.ForkBoundary, error) {
	p.mu.Lock()
	p.reads = append(p.reads, req)
	hook := p.readHook
	p.mu.Unlock()
	if hook != nil {
		if err := hook(req); err != nil {
			return agentapi.ForkBoundary{}, err
		}
	}
	return agentapi.ForkBoundary{UserEventID: "native-owner", ToEventID: "native-next", TailEventID: "native-tail"}, nil
}

func (p *taskForkProvider) Fork(_ context.Context, req agentapi.ForkRequest) (string, error) {
	p.mu.Lock()
	p.calls = append(p.calls, req)
	n, hook := len(p.calls), p.forkHook
	p.mu.Unlock()
	if hook != nil {
		return hook(req)
	}
	return fmt.Sprintf("native-fork-%d", n), nil
}

func (p *taskForkProvider) forkCount() int { p.mu.Lock(); defer p.mu.Unlock(); return len(p.calls) }

func taskForkManager(t *testing.T) (*Manager, *taskForkProvider, *store.Store, SessionSummary) {
	t.Helper()
	caps := allCaps
	caps.Fork, caps.Import, caps.ContextSize = true, true, true
	p := &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}
	p.SetModels(selectionModels(), nil)
	st := openTestStore(t)
	m := startManager(t, st, p)
	project := addProject(t, m, t.TempDir())
	source, err := m.Create(CreateRequest{ProjectID: project, Provider: "fake", Model: "a", Effort: "high", ContextSize: "long_context", Mode: "yolo"})
	noErr(t, err)
	finishTurn(p.Last(), "original", "original reply")
	noErr(t, m.flush())
	return m, p, st, source
}

func TestForkRegistersExactNativePrefixWithoutOpeningOrSending(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	ownedFile := filepath.Join(source.Workdir, "source.txt")
	noErr(t, os.WriteFile(ownedFile, []byte("unchanged"), 0600))
	req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	p.forkHook = func(native agentapi.ForkRequest) (string, error) {
		cfg, err := st.Load()
		if err != nil {
			return "", err
		}
		reserved, exists := cfg.WebForks[req.RequestID]
		if !exists || reserved.ID == "" || reserved.ProviderSessionID != "" || reserved.Lineage.UserEventID != native.Boundary.UserEventID || reserved.SourceConversationID != source.ConversationID {
			return "", errors.New("native RPC had no exact durable reservation")
		}
		p.SetHistory("native-copy", agentapi.History{Items: []agentapi.Item{{ID: "u-original", Kind: agentapi.ItemUser, Text: "original"}, {ID: "a-original", Kind: agentapi.ItemAssistant, Text: "original reply"}}})
		return "native-copy", nil
	}
	branch, err := m.Fork(source.ID, req)
	noErr(t, err)
	if branch.ID == source.ID || branch.ConversationID != "native-copy" || branch.ForkOf != source.ID || branch.ForkUserItemID != req.UserItemID || branch.RerunOf != "" || branch.Open || branch.Stage != StageActive || branch.ProjectID != source.ProjectID || branch.Workdir != source.Workdir || branch.Model != "a" || branch.Effort != "high" || branch.ContextSize != "long_context" || branch.Mode != "yolo" {
		t.Fatalf("branch = %+v", branch)
	}
	if len(p.Opens()) != 1 || len(p.Last().Prompts()) != 0 {
		t.Fatal("fork opened a conversation or resent a prompt")
	}
	if data, err := os.ReadFile(ownedFile); err != nil || string(data) != "unchanged" {
		t.Fatal("fork changed source file")
	}
	s, _ := m.lookup(source.ID)
	m.mu.Lock()
	sourceCount := len(s.items.all)
	m.mu.Unlock()
	if sourceCount != 2 {
		t.Fatalf("source item count changed: %d", sourceCount)
	}
	noErr(t, m.flush())
	cfg, err := st.Load()
	noErr(t, err)
	stored := cfg.Sessions[store.Key("fake", branch.ID)]
	if stored.Web.Fork == nil || stored.Web.Fork.RequestID != req.RequestID || len(cfg.WebForks) != 0 {
		t.Fatalf("durable receipt = %+v, pending %+v", stored.Web, cfg.WebForks)
	}
	if _, err := m.Detail(branch.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "forked recorded prefix", func() bool { d, _ := m.Detail(branch.ID); return d.History == HistoryLoaded && len(d.Items) == 2 })
	if len(p.Opens()) != 1 {
		t.Fatal("view resumed source or target")
	}
}

func TestForkConcurrentRetryAndRestartCreateOnce(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	req := ForkRequest{UserItemID: "u-original", Model: "b", RequestID: mustUUID(t)}
	const clients = 8
	results := make([]SessionSummary, clients)
	errs := make([]error, clients)
	var wg sync.WaitGroup
	for i := range clients {
		wg.Go(func() { results[i], errs[i] = m.Fork(source.ID, req) })
	}
	wg.Wait()
	for i := range clients {
		if errs[i] != nil || results[i].ID != results[0].ID {
			t.Fatalf("retry %d = %+v %v", i, results[i], errs[i])
		}
	}
	if p.forkCount() != 1 || results[0].Model != "b" || results[0].Effort != "" || results[0].ContextSize != "default" || results[0].Mode != "yolo" {
		t.Fatalf("model/duplicate = %+v calls=%d", results[0], p.forkCount())
	}
	noErr(t, m.Shutdown(context.Background()))
	m2 := startManager(t, st, p)
	again, err := m2.Fork(source.ID, req)
	if err != nil || again.ID != results[0].ID || p.forkCount() != 1 {
		t.Fatalf("restart retry = %+v %v calls=%d", again, err, p.forkCount())
	}
	req.Model = "c"
	if _, err := m2.Fork(source.ID, req); err == nil || p.forkCount() != 1 {
		t.Fatal("same request accepted another selection")
	}
}

func TestForkUncertainOutcomeNeverBlindlyRetries(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	req := ForkRequest{UserItemID: "u-original", Model: "", RequestID: mustUUID(t)}
	p.forkHook = func(agentapi.ForkRequest) (string, error) { return "", agentapi.ErrForkUncertain }
	for range 2 {
		if _, err := m.Fork(source.ID, req); err == nil {
			t.Fatal("uncertain result reported success")
		}
	}
	if p.forkCount() != 1 {
		t.Fatalf("uncertain RPC retried %d times", p.forkCount())
	}
	noErr(t, m.Shutdown(context.Background()))
	m2 := startManager(t, st, p)
	if _, err := m2.Fork(source.ID, req); err == nil || p.forkCount() != 1 {
		t.Fatal("restart blindly forked again")
	}
	req.RequestID = mustUUID(t)
	if _, err := m2.Fork(source.ID, req); err == nil || p.forkCount() != 1 {
		t.Fatal("new browser request blindly repeated unresolved selection")
	}
}

func TestForkExplicitDefaultClearsModelSpecificSettings(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "", RequestID: mustUUID(t)})
	if err != nil || branch.Model != "" || branch.Effort != "" || branch.ContextSize != "default" || branch.Mode != "yolo" || p.forkCount() != 1 {
		t.Fatalf("Default branch = %+v %v", branch, err)
	}
}

func TestForkSavedProviderResultReconcilesRegistrationFailure(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	m.mu.Lock()
	project := m.projects[source.ProjectID]
	m.mu.Unlock()
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		m.mu.Lock()
		delete(m.projects, source.ProjectID)
		m.mu.Unlock()
		return "native-preserved", nil
	}
	if _, err := m.Fork(source.ID, req); err == nil {
		t.Fatal("registration succeeded in removed project")
	}
	cfg, err := st.Load()
	noErr(t, err)
	reserved := cfg.WebForks[req.RequestID]
	if reserved.ProviderSessionID != "native-preserved" || reserved.ID == "" {
		t.Fatalf("lost native result: %+v", reserved)
	}
	m.mu.Lock()
	m.projects[source.ProjectID] = project
	m.mu.Unlock()
	branch, err := m.Fork(source.ID, req)
	if err != nil || branch.ID != reserved.ID || branch.ConversationID != "native-preserved" || p.forkCount() != 1 || len(p.Opens()) != 1 {
		t.Fatalf("reconciliation = %+v %v", branch, err)
	}
}

func TestForkRegistrationPreservesAnOccupiedReservedTaskIdentity(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	var targetID string
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		cfg, err := st.Load()
		if err != nil {
			return "", err
		}
		targetID = cfg.WebForks[req.RequestID].ID
		err = st.Update(func(cfg *store.Config) error {
			other := cfg.Sessions[store.Key("fake", source.ID)]
			other.ID, other.ProviderSessionID = targetID, "other-native-session"
			if !cfg.PutSession(store.Key("fake", targetID), other) {
				return errors.New("fixture collision")
			}
			return nil
		})
		return "preserved-native-fork", err
	}
	if _, err := m.Fork(source.ID, req); err == nil {
		t.Fatal("fork overwrote occupied target identity")
	}
	cfg, err := st.Load()
	noErr(t, err)
	other := cfg.Sessions[store.Key("fake", targetID)]
	if other.ProviderSessionID != "other-native-session" || other.Web.Fork != nil || cfg.WebForks[req.RequestID].ProviderSessionID != "preserved-native-fork" {
		t.Fatal("registration lost another Task or its exact native result")
	}
	if p.forkCount() != 1 {
		t.Fatal("collision reforked")
	}
}

func TestForkRejectsInvalidModelBusyHolderAndChangedSourceBeforeRPC(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"model", "busy", "queue-dispatch", "holder", "changed", "unsupported", "missing-project", "missing-source-record"} {
		t.Run(kind, func(t *testing.T) {
			m, p, st, source := taskForkManager(t)
			req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
			s, _ := m.lookup(source.ID)
			switch kind {
			case "model":
				req.Model = "not-offered"
			case "busy":
				p.Last().EmitTurn(agentapi.TurnWorking, "")
			case "queue-dispatch":
				m.mu.Lock()
				s.queue.sending = &QueuedPrompt{RequestID: "sending"}
				m.mu.Unlock()
			case "holder":
				if _, err := m.Close(source.ID); err != nil {
					t.Fatal(err)
				}
				p.SetInUse([]string{source.ConversationID}, nil)
			case "changed":
				p.readHook = func(agentapi.ForkBoundaryRequest) error { m.mu.Lock(); s.gen++; m.mu.Unlock(); return nil }
			case "unsupported":
				p.forkHook = func(agentapi.ForkRequest) (string, error) { return "", agentapi.ErrUnsupported }
			case "missing-project":
				m.mu.Lock()
				delete(m.projects, source.ProjectID)
				m.mu.Unlock()
			case "missing-source-record":
				noErr(t, st.Update(func(cfg *store.Config) error { delete(cfg.Sessions, store.Key("fake", source.ID)); return nil }))
			}
			if _, err := m.Fork(source.ID, req); err == nil {
				t.Fatal("invalid fork accepted")
			}
			wantCalls := 0
			if kind == "unsupported" {
				wantCalls = 1
			}
			if p.forkCount() != wantCalls {
				t.Fatalf("native calls=%d want%d", p.forkCount(), wantCalls)
			}
			cfg, err := st.Load()
			noErr(t, err)
			if len(cfg.WebForks) != 0 {
				t.Fatal("definite refusal left an uncertain reservation")
			}
		})
	}
}

// What a branch refuses, by the step that finds it: before the provider is
// asked to copy, and after it copied. Only the last kind keeps its reservation.
func TestForkRefusalsSayTheirReason(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		prepare func(*Manager, *taskForkProvider, *webSession, *ForkRequest)
		status  int
		want    string
		pending int
	}{
		{"request id", func(_ *Manager, _ *taskForkProvider, _ *webSession, req *ForkRequest) { req.RequestID = "x" }, http.StatusBadRequest, msgRequestIDNotUUID, 0},
		{"no message", func(_ *Manager, _ *taskForkProvider, _ *webSession, req *ForkRequest) { req.UserItemID = "" }, http.StatusBadRequest, "choose an exact recorded owner message", 0},
		{"changed during the holder check", func(m *Manager, p *taskForkProvider, s *webSession, _ *ForkRequest) {
			m.mu.Lock()
			s.origin.imported = true
			m.mu.Unlock()
			p.SetInUseHook(func(context.Context, []string) ([]string, error) {
				m.mu.Lock()
				s.gen++
				m.mu.Unlock()
				return nil, nil
			})
		}, http.StatusConflict, "the thread changed while checking its holder; choose the turn again", 0},
		{"holder not known", func(m *Manager, p *taskForkProvider, s *webSession, _ *ForkRequest) {
			m.mu.Lock()
			s.origin.imported = true
			m.mu.Unlock()
			p.SetInUse(nil, errors.New("boom"))
		}, http.StatusBadGateway, errHolderUnknown.Message, 0},
		{"put away during the holder check", func(m *Manager, p *taskForkProvider, s *webSession, _ *ForkRequest) {
			m.mu.Lock()
			s.origin.imported = true
			m.mu.Unlock()
			p.SetInUseHook(func(context.Context, []string) ([]string, error) {
				m.mu.Lock()
				s.removed = true
				m.mu.Unlock()
				return nil, nil
			})
		}, http.StatusNotFound, msgSessionNotFound, 0},
		{"turn is gone", func(_ *Manager, p *taskForkProvider, _ *webSession, _ *ForkRequest) {
			p.readHook = func(agentapi.ForkBoundaryRequest) error { return agentapi.ErrItemNotFound }
		}, http.StatusNotFound, "the exact recorded owner turn is no longer available", 0},
		{"removed during the read", func(m *Manager, p *taskForkProvider, s *webSession, _ *ForkRequest) {
			p.readHook = func(agentapi.ForkBoundaryRequest) error { m.mu.Lock(); s.removed = true; m.mu.Unlock(); return nil }
		}, http.StatusNotFound, msgSessionNotFound, 0},
		{"unusable copy", func(_ *Manager, p *taskForkProvider, s *webSession, _ *ForkRequest) {
			p.forkHook = func(agentapi.ForkRequest) (string, error) { return s.convID, nil }
		}, http.StatusConflict, errForkUncertain.Message, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			m, p, st, source := taskForkManager(t)
			s, _ := m.lookup(source.ID)
			req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
			tc.prepare(m, p, s, &req)
			if _, err := m.Fork(source.ID, req); statusOf(err) != tc.status || err.Error() != tc.want {
				t.Fatalf("fork = %v, want %d %q", err, tc.status, tc.want)
			}
			if n := len(pendingForks(t, st)); n != tc.pending || p.forkCount() != tc.pending {
				t.Fatalf("%d reservations and %d copies, want %d", n, p.forkCount(), tc.pending)
			}
		})
	}
}

func TestForkStopsAtTheMostUnresolvedBranches(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebForks = map[string]store.WebFork{}
		for range maxPendingForks {
			id := mustUUID(t)
			cfg.WebForks[id] = store.WebFork{ID: mustUUID(t), Provider: "fake", SourceConversationID: source.ConversationID, ProjectID: source.ProjectID, Workdir: source.Workdir, Mode: store.ModeSafe, CreatedAt: time.Now(),
				TailEventID: "t", Lineage: store.ForkLineage{SourceTaskID: source.ID, UserItemID: "u-" + id, UserEventID: "e", ToEventID: "f", RequestID: id}}
		}
		return nil
	}))
	if _, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}); err == nil || !strings.Contains(err.Error(), "unresolved branch requests must be reconciled") || p.forkCount() != 0 {
		t.Fatalf("fork past the bound = %v after %d copies", err, p.forkCount())
	}
}

// A title that comes while the record is read changes nothing in it.
func TestForkGoesOnWhenTheTitleComes(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	s, _ := m.lookup(source.ID)
	p.readHook = func(agentapi.ForkBoundaryRequest) error {
		m.mu.Lock()
		defer m.mu.Unlock()
		s.title = "A title of its own"
		return nil
	}
	if _, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}); err != nil || p.forkCount() != 1 {
		t.Fatalf("fork = %v after %d native calls", err, p.forkCount())
	}
}

func pendingForks(t *testing.T, st *store.Store) map[string]store.WebFork {
	t.Helper()
	cfg, err := st.Load()
	noErr(t, err)
	return cfg.WebForks
}

func TestForkSourceDeleteClearsOnlyItsReservations(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	other, err := m.Create(CreateRequest{ProjectID: source.ProjectID, Provider: "fake", Model: "a"})
	noErr(t, err)
	finishTurn(p.Last(), "second", "second reply")
	p.forkHook = func(agentapi.ForkRequest) (string, error) { return "", agentapi.ErrForkUncertain }
	mine, kept := ForkRequest{UserItemID: "u-original", RequestID: mustUUID(t)}, ForkRequest{UserItemID: "u-second", RequestID: mustUUID(t)}
	if _, err := m.Fork(source.ID, mine); err == nil {
		t.Fatal("uncertain result reported success")
	}
	if _, err := m.Fork(other.ID, kept); err == nil {
		t.Fatal("uncertain result reported success")
	}
	if _, err := m.Archive(source.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(source.ID))
	pending := pendingForks(t, st)
	if _, ok := pending[mine.RequestID]; ok || len(pending) != 1 || pending[kept.RequestID].Lineage.SourceTaskID != other.ID {
		t.Fatalf("pending after deleting the source = %+v", pending)
	}
}

func TestForkDismissClearsExactlyThatUncertainReservation(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	p.forkHook = func(agentapi.ForkRequest) (string, error) { return "", agentapi.ErrForkUncertain }
	dismissed, kept := ForkRequest{UserItemID: "u-original", Model: "", RequestID: mustUUID(t)}, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	for _, req := range []ForkRequest{dismissed, kept} {
		if _, err := m.Fork(source.ID, req); errCode(err) != "fork_uncertain" {
			t.Fatalf("fork = %v, want uncertain", err)
		}
	}
	noErr(t, m.DismissFork(source.ID, ForkRequest{UserItemID: dismissed.UserItemID, Model: dismissed.Model}))
	if pending := pendingForks(t, st); len(pending) != 1 || pending[kept.RequestID].Lineage.Model != "a" {
		t.Fatalf("pending after dismiss = %+v", pending)
	}
	if err := m.DismissFork(source.ID, dismissed); statusOf(err) != http.StatusNotFound {
		t.Fatalf("second dismiss = %v, want 404", err)
	}
	// Only an explicit new request after Dismiss reaches the provider again.
	p.forkHook = nil
	if _, err := m.Fork(source.ID, ForkRequest{UserItemID: dismissed.UserItemID, Model: dismissed.Model, RequestID: mustUUID(t)}); err != nil || p.forkCount() != 3 {
		t.Fatalf("fork after dismiss = %v, calls %d", err, p.forkCount())
	}
}

func TestForkSavedResultIsAddedOrDismissedWithoutForking(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	saved := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	m.mu.Lock()
	project := m.projects[source.ProjectID]
	m.mu.Unlock()
	removeProject := func() {
		m.mu.Lock()
		delete(m.projects, source.ProjectID)
		m.mu.Unlock()
	}
	p.forkHook = func(agentapi.ForkRequest) (string, error) { removeProject(); return "native-saved", nil }
	if _, err := m.Fork(source.ID, saved); errCode(err) != "fork_saved" {
		t.Fatalf("registration failure = %v, want fork_saved", err)
	}
	// A fresh picker request for the same reply and model adds the saved result; it never forks again.
	again := ForkRequest{UserItemID: saved.UserItemID, Model: saved.Model, RequestID: mustUUID(t)}
	if _, err := m.Fork(source.ID, again); errCode(err) != "fork_saved" || p.forkCount() != 1 {
		t.Fatalf("add while the project is gone = %v, calls %d", err, p.forkCount())
	}
	noErr(t, m.DismissFork(source.ID, ForkRequest{UserItemID: saved.UserItemID, Model: saved.Model}))
	if len(pendingForks(t, st)) != 0 {
		t.Fatal("dismiss left the saved reservation")
	}
	m.mu.Lock()
	m.projects[source.ProjectID] = project
	m.mu.Unlock()
	p.forkHook = func(agentapi.ForkRequest) (string, error) { removeProject(); return "native-added", nil }
	if _, err := m.Fork(source.ID, saved); errCode(err) != "fork_saved" {
		t.Fatalf("registration failure = %v, want fork_saved", err)
	}
	m.mu.Lock()
	m.projects[source.ProjectID] = project
	m.mu.Unlock()
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: saved.UserItemID, Model: saved.Model, RequestID: mustUUID(t)})
	if err != nil || branch.ConversationID != "native-added" || p.forkCount() != 2 || len(pendingForks(t, st)) != 0 {
		t.Fatalf("add existing branch = %+v %v, calls %d", branch, err, p.forkCount())
	}
}

func TestForkDismissWaitsForAnInFlightFork(t *testing.T) {
	t.Parallel()
	m, p, st, source := taskForkManager(t)
	release, started := make(chan struct{}), make(chan struct{})
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		close(started)
		<-release
		return "", agentapi.ErrForkUncertain
	}
	flying := ForkRequest{UserItemID: "u-original", Model: "", RequestID: mustUUID(t)}
	forked := make(chan error, 1)
	go func() { _, err := m.Fork(source.ID, flying); forked <- err }()
	<-started
	done := make(chan error, 1)
	go func() { done <- m.DismissFork(source.ID, flying) }()
	select {
	case err := <-done:
		t.Fatalf("dismiss returned during the native call: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	if err := <-forked; errCode(err) != "fork_uncertain" {
		t.Fatalf("fork = %v", err)
	}
	noErr(t, <-done)
	if _, ok := pendingForks(t, st)[flying.RequestID]; ok {
		t.Fatal("dismiss left the uncertain reservation")
	}
}

// forkAgentProvider forks and lists custom agents; agents may change.
type forkAgentProvider struct {
	*taskForkProvider
	agentsMu sync.Mutex
	agents   []agentapi.ConfigurationDefinition
}

func (p *forkAgentProvider) setAgents(ids ...string) {
	p.agentsMu.Lock()
	defer p.agentsMu.Unlock()
	p.agents = nil
	for _, id := range ids {
		p.agents = append(p.agents, agentapi.ConfigurationDefinition{ID: id, Name: id, Source: "project"})
	}
}

func (p *forkAgentProvider) DiscoverAgents(context.Context, []string) (agentapi.ConfigurationCatalog, error) {
	p.agentsMu.Lock()
	defer p.agentsMu.Unlock()
	return agentapi.ConfigurationCatalog{Definitions: slices.Clone(p.agents)}, nil
}
func (p *forkAgentProvider) DiscoverSkills(context.Context, []string, []string) (agentapi.ConfigurationCatalog, error) {
	return agentapi.ConfigurationCatalog{}, nil
}
func (p *forkAgentProvider) DiscoverHooks(context.Context, []string) (agentapi.ConfigurationCatalog, error) {
	return agentapi.ConfigurationCatalog{}, nil
}
func (p *forkAgentProvider) DiscoverInstructions(context.Context, []string) (agentapi.ConfigurationCatalog, error) {
	return agentapi.ConfigurationCatalog{}, nil
}

func forkAgentManager(t *testing.T) (*Manager, *forkAgentProvider, *store.Store, SessionSummary) {
	t.Helper()
	caps := allCaps
	caps.Fork, caps.Import, caps.ContextSize, caps.CustomAgents = true, true, true, true
	p := &forkAgentProvider{taskForkProvider: &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}}
	p.SetModels(selectionModels(), nil)
	p.setAgents("reviewer")
	st := openTestStore(t)
	m := startManager(t, st, p)
	source, err := m.Create(CreateRequest{ProjectID: addProject(t, m, t.TempDir()), Provider: "fake", Model: "a", Agent: "reviewer"})
	noErr(t, err)
	finishTurn(p.Last(), "original", "original reply")
	noErr(t, m.flush())
	return m, p, st, source
}

// A branch keeps the source's custom agent with its own selected model, and
// its first open, on a later send, selects that agent and then the model.
func TestForkInheritsTheSourceCustomAgent(t *testing.T) {
	t.Parallel()
	m, p, st, source := forkAgentManager(t)
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		p.SetHistory("native-copy", agentapi.History{Items: []agentapi.Item{{ID: "u-original", Kind: agentapi.ItemUser, Text: "original"}}})
		return "native-copy", nil
	}
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "b", RequestID: mustUUID(t)})
	if err != nil || branch.Agent != "reviewer" || branch.Model != "b" || branch.Open || len(p.Opens()) != 1 {
		t.Fatalf("branch = %+v, %v; opens %d", branch, err, len(p.Opens()))
	}
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, st, "fake", branch.ID); rec.Web == nil || rec.Web.Agent != "reviewer" || rec.Web.Model != "b" {
		t.Fatalf("stored branch = %+v", rec.Web)
	}
	if _, err := m.Submit(branch.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	opened := p.Last()
	if req := opened.Request(); req.ConversationID != branch.ConversationID || req.Agent != "reviewer" || req.Model != "b" || !slices.Equal(opened.ModelSets(), []string{"b"}) || len(opened.Sends()) != 1 {
		t.Fatalf("first branch open %+v, model sets %q, sends %q", req, opened.ModelSets(), opened.Sends())
	}
}

// A source agent that is no longer offered for the Project refuses the
// branch before the native copy, and a saved native copy is not added with
// the default agent either.
func TestForkFailsClosedWhenTheSourceCustomAgentIsGone(t *testing.T) {
	t.Parallel()
	m, p, st, source := forkAgentManager(t)
	p.setAgents()
	if _, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}); statusOf(err) != http.StatusBadRequest || p.forkCount() != 0 || len(pendingForks(t, st)) != 0 {
		t.Fatalf("gone agent = %v; forks %d", err, p.forkCount())
	}
	p.setAgents("reviewer")
	p.forkHook = func(agentapi.ForkRequest) (string, error) { p.setAgents(); return "native-copy", nil }
	req := ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)}
	_, err := m.Fork(source.ID, req)
	var failure *Error
	if !errors.As(err, &failure) || failure.Code != "fork_saved" || p.forkCount() != 1 {
		t.Fatalf("agent gone after the copy = %v; forks %d", err, p.forkCount())
	}
	if pending := pendingForks(t, st)[req.RequestID]; pending.ProviderSessionID != "native-copy" || pending.Agent != "reviewer" {
		t.Fatalf("saved result = %+v", pending)
	}
	for _, sum := range m.List() {
		if sum.ConversationID == "native-copy" {
			t.Fatalf("branch added without its agent: %+v", sum)
		}
	}
}

// A new branch reads apart from its source by title, says it has not
// started rather than closed until its first message, and shows the copied
// prompt's attachments as the source does: its own stored copies.
func TestForkIsTitledNotStartedAndKeepsItsAttachments(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	att, err := m.Upload(source.ID, "note.txt", []byte("branch note"))
	noErr(t, err)
	s, _ := m.lookup(source.ID)
	m.mu.Lock()
	u := s.uploads[att.ID]
	m.mu.Unlock()
	m.markUsed(s, []*upload{u})
	p.forkHook = func(agentapi.ForkRequest) (string, error) {
		p.SetHistory("native-copy", agentapi.History{Items: []agentapi.Item{{ID: "u-original", Kind: agentapi.ItemUser, Text: "original", Attachments: []agentapi.Attachment{{Name: "note.txt", MIME: mimeText, SHA256: u.SHA256}}}}})
		return "native-copy", nil
	}
	sourceTitle := summaryOf(t, m, source.ID).Title
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	if sourceTitle == "" || branch.Title != sourceTitle+" (branch)" || branch.State != StateClosed || !branch.NotStarted {
		t.Fatalf("branch title %q (source %q), state %q, not started %v", branch.Title, sourceTitle, branch.State, branch.NotStarted)
	}
	if got := branchTitle(branch.Title); got != branch.Title {
		t.Fatalf("a branch of a branch = %q", got)
	}
	waitUntil(t, "forked history", func() bool { d, _ := m.Detail(branch.ID); return d.History == HistoryLoaded && len(d.Items) == 1 })
	d, _ := m.Detail(branch.ID)
	if got := d.Items[0].Attachments; len(got) != 1 || got[0].ID != att.ID {
		t.Fatalf("branch attachments = %+v", got)
	}
	info, data, _, err := m.Attachment(branch.ID, att.ID)
	if err != nil || string(data) != "branch note" || info.Name != "note.txt" {
		t.Fatalf("branch attachment = %+v %q, %v", info, data, err)
	}
	// The branch's copy outlives the source's.
	noErr(t, os.RemoveAll(m.taskUploadDir(source.ID)))
	if _, data, _, err := m.Attachment(branch.ID, att.ID); err != nil || string(data) != "branch note" {
		t.Fatalf("branch attachment after the source went = %q, %v", data, err)
	}
	if _, err := m.Submit(branch.ID, PromptRequest{Text: "next", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	if summaryOf(t, m, branch.ID).NotStarted {
		t.Fatal("a branch that was sent a message still reads not started")
	}
}

// A branch carries the files its source kept beside its uploads: its
// charts, todo list and asides, as copies of its own.
func TestForkCarriesTheThreadFiles(t *testing.T) {
	t.Parallel()
	m, _, _, source := taskForkManager(t)
	storeChart(t, m, source.ID, "chart-1", charts.Chart{})
	s, _ := m.lookup(source.ID)
	noErr(t, m.keepAside(s, &Aside{Question: "why", Answer: "because"}))
	m.appendTurnTodos(keptTodos{s: s, live: TodoView{Known: true}})
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	if _, err := m.features.charts.Chart(branch.ID, "chart-1"); err != nil {
		t.Errorf("branch chart: %v", err)
	}
	if h, err := m.TodoHistory(branch.ID); err != nil || h.Live == nil {
		t.Errorf("branch todos = %+v, %v", h, err)
	}
	if got, err := m.Asides(branch.ID); err != nil || len(got) != 1 || got[0].Answer != "because" {
		t.Errorf("branch asides = %+v, %v", got, err)
	}
	// The copies are the branch's own: the source's next aside stays with it.
	noErr(t, m.keepAside(s, &Aside{Question: "and", Answer: "then"}))
	if got, _ := m.Asides(branch.ID); len(got) != 1 {
		t.Errorf("branch asides after the source's next = %+v", got)
	}
	if info, err := os.Stat(filepath.Join(m.taskUploadDir(branch.ID), asidesFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("branch asides file: %v", err)
	}
}

// A branch carries its source's published versions, so their cards open.
func TestForkCarriesPublishedPages(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	writeTree(t, source.Workdir, map[string]string{"site/index.html": "page", "site/css/a.css": "a"})
	res := publishCall(t, p.Last(), "c1", `{"path":"site","title":"Site"}`)
	if res.Failed {
		t.Fatal(res.Text)
	}
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	list, err := m.Artifacts(branch.ID)
	if err != nil || len(list) != 1 || list[0].Versions[0].CallID != "c1" || summaryArtifacts(m, branch.ID) != 1 {
		t.Fatalf("branch artifacts = %+v, %v", list, err)
	}
	f, err := m.ArtifactFile(branch.ID, list[0].ID, 1, "css/a.css")
	noErr(t, err)
	_ = f.File.Close()
}

// A publish into a branch while its inherited pages are still being copied
// waits for the copy, so it neither removes an inherited version nor has its
// count overwritten.
func TestForkCopyHoldsOffABranchPublish(t *testing.T) {
	t.Parallel()
	m, p, _, source := taskForkManager(t)
	site := map[string]string{"site/index.html": "page", "other/index.html": "other"}
	for i := range 200 {
		site[fmt.Sprintf("site/f%03d.txt", i)] = "x"
	}
	writeTree(t, source.Workdir, site)
	if res := publishCall(t, p.Last(), "c1", `{"path":"site","title":"Site"}`); res.Failed {
		t.Fatal(res.Text)
	}
	published := make(chan error, 1)
	go func() {
		for {
			m.mu.Lock()
			var id string
			for k := range m.sessions {
				if k != source.ID {
					id = k
				}
			}
			m.mu.Unlock()
			if id != "" {
				_, err := m.publish(context.Background(), id, agentapi.HostToolCall{TaskID: id, CallID: "c2", Name: publishToolName, Arguments: json.RawMessage(`{"path":"other","title":"Other"}`)})
				published <- err
				return
			}
			runtime.Gosched()
		}
	}()
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	noErr(t, <-published)
	list, err := m.Artifacts(branch.ID)
	if err != nil || len(list) != 2 || summaryArtifacts(m, branch.ID) != 2 {
		t.Fatalf("branch artifacts = %+v, %v, count %d", list, err, summaryArtifacts(m, branch.ID))
	}
	for _, a := range list {
		f, err := m.ArtifactFile(branch.ID, a.ID, 1, "index.html")
		if err != nil {
			t.Fatalf("%s: %v", a.Title, err)
		}
		_ = f.File.Close()
	}
}
