package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// stoppedThread is a Thread the owner stopped while its turn ran, at rest.
func stoppedThread(t *testing.T, m *Manager, prov *agenttest.Provider) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	sum, conv := busySession(t, m, prov)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	return sum, conv
}

// turnIsStopped has the provider start a turn and reports whether uam took
// it for one to stop. That is decided while the event is applied, so the
// answer is there when EmitTurn returns.
func turnIsStopped(m *Manager, id string, conv *agenttest.Conversation) bool {
	seq := stopSeqOf(m, id)
	conv.EmitTurn(agentapi.TurnWorking, "")
	return stopSeqOf(m, id) != seq
}

// shortStopWait makes a Stop go on at once past an operation that holds the
// Thread.
func shortStopWait(t *testing.T) {
	t.Helper()
	wait := stopOpWait
	stopOpWait = 20 * time.Millisecond
	t.Cleanup(func() { stopOpWait = wait })
}

func hasNotice(d SessionDetail, text string) bool {
	return slices.ContainsFunc(d.Items, func(it agentapi.Item) bool { return it.Kind == agentapi.ItemNotice && strings.Contains(it.Text, text) })
}

// openingProvider calls opened with each conversation it opens, before the
// service has it: what the provider reports while a Thread reopens.
type openingProvider struct {
	*agenttest.Provider
	opened func(*agenttest.Conversation)
}

func (p openingProvider) Open(ctx context.Context, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	conv, err := p.Provider.Open(ctx, req)
	if err == nil && p.opened != nil {
		p.opened(conv.(*agenttest.Conversation))
	}
	return conv, err
}

// restartOn stops m and starts a service on the same store, with the
// Thread's conversation reopened for a viewer.
func restartOn(t *testing.T, m *Manager, st *store.Store, sum SessionSummary, opened func(*agenttest.Conversation)) (*Manager, *agenttest.Conversation) {
	t.Helper()
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	prov := agenttest.NewProvider("fake", allCaps)
	prov.AddConversation(sum.ConversationID, nil)
	m2 := startManager(t, st, openingProvider{prov, opened})
	if err := m2.View(context.Background(), sum.ID); err != nil {
		t.Fatal(err)
	}
	conv := prov.Last()
	if conv == nil {
		t.Fatal("the conversation was not reopened")
	}
	return m2, conv
}

// The owner's Stop is saved by itself, not read back from the state the
// Thread shows: a restart neither forgets one whose turn ended by itself
// first, nor brings back one the owner lifted.
func TestOwnerStopSurvivesARestart(t *testing.T) {
	t.Parallel()
	t.Run("the turn ended before the stop reached it", func(t *testing.T) {
		m, prov, st := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		if _, err := m.Cancel(sum.ID); err != nil {
			t.Fatal(err)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
		if got := mustSummary(t, m, sum.ID); got.State != StateCompleted {
			t.Fatalf("state = %s", got.State)
		}
		m2, conv2 := restartOn(t, m, st, sum, nil)
		if !turnIsStopped(m2, sum.ID, conv2) {
			t.Fatal("after a restart, the provider's own turn ran in the stopped thread")
		}
		waitUntil(t, "the turn's stop", func() bool { return conv2.Cancels() == 1 })
	})
	t.Run("the owner lifted it", func(t *testing.T) {
		m, prov, st := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		wrapped := &typedConversation{Conversation: conv, execute: func(_ context.Context, _ string, p agentapi.Prompt) (*agentapi.CommandResult, error) {
			return &agentapi.CommandResult{Kind: "text", Text: "ran"}, p.BeforeTurn()
		}}
		prov.SetCommands([]agentapi.Command{{Name: "review"}}, nil)
		setSession(m, sum.ID, func(s *webSession) { s.conv = wrapped })
		s, err := m.lookup(sum.ID)
		noErr(t, err)
		if sub, err := m.executeCommand(s, CommandRequest{Name: "review", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("command = %+v, %v", sub, err)
		}
		if got := mustSummary(t, m, sum.ID); got.State != StateCancelled || got.StopReason != stopOwner {
			t.Fatalf("state = %s (%s)", got.State, got.StopReason)
		}
		m2, conv2 := restartOn(t, m, st, sum, nil)
		if turnIsStopped(m2, sum.ID, conv2) {
			t.Fatal("after a restart, the turn the owner's command leads to was stopped")
		}
	})
}

// A Stop that comes while a prompt is on its way holds the prompt: it is not
// sent once its request is saved, a failed save does not undo the Stop, and
// the turn of a prompt the provider already has is stopped.
func TestStopOvertakesAPromptOnItsWay(t *testing.T) {
	// reserving runs a prompt up to the save of its request and stops the
	// Thread there; it returns what ends the hold, and the prompt's result.
	reserving := func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) (release func(), done chan error) {
		t.Helper()
		shortStopWait(t)
		m.persistMu.Lock()
		done, rid := make(chan error, 1), mustUUID(t)
		go func() {
			_, err := m.Submit(sum.ID, PromptRequest{Text: "go", RequestID: rid, Mode: ModeSend})
			done <- err
		}()
		waitUntil(t, "the prompt at its save", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
		if _, err := m.Cancel(sum.ID); err != nil {
			t.Fatal(err)
		}
		return sync.OnceFunc(m.persistMu.Unlock), done
	}
	t.Run("before its request is saved", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		release, done := reserving(t, m, sum, conv)
		release()
		if err := <-done; statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "stopped") {
			t.Fatalf("the overtaken prompt = %v", err)
		}
		if got := mustSummary(t, m, sum.ID); len(conv.Sends()) != 0 || got.State != StateCancelled || got.StopReason != stopOwner {
			t.Fatalf("sends %q, state %s (%s)", conv.Sends(), got.State, got.StopReason)
		}
		if !turnIsStopped(m, sum.ID, conv) {
			t.Fatal("the Stop did not hold after the prompt it overtook")
		}
	})
	t.Run("its request cannot be saved", func(t *testing.T) {
		m, prov, st := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		release, done := reserving(t, m, sum, conv)
		dir := filepath.Dir(st.Path())
		if err := os.Chmod(dir, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
		release()
		err := <-done
		_ = os.Chmod(dir, 0o700)
		if err == nil || len(conv.Sends()) != 0 {
			t.Fatalf("the prompt = %v, sends %q", err, conv.Sends())
		}
		if !turnIsStopped(m, sum.ID, conv) {
			t.Fatal("the prompt's failed save undid the Stop")
		}
	})
	t.Run("the provider already has it", func(t *testing.T) {
		shortStopWait(t)
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		conv.SetSendHook(func(context.Context, string) error {
			if _, err := m.Cancel(sum.ID); err != nil {
				t.Error(err)
			}
			conv.EmitTurn(agentapi.TurnWorking, "") // the prompt's turn starts
			return nil
		})
		mustSubmit(t, m, sum.ID, "go", mustUUID(t), ModeSend, SubmissionAccepted)
		waitUntil(t, "the stop of the prompt's turn", func() bool { return conv.Cancels() == 2 })
		conv.EmitTurn(agentapi.TurnCancelled, "")
		got := detail(t, m, sum.ID)
		if got.State != StateCancelled || got.StopReason != stopOwner || got.StateDetail != "" || hasNotice(got, "by itself") {
			t.Fatalf("after the stop = %s (%s) %q, blamed on the provider %v", got.State, got.StopReason, got.StateDetail, hasNotice(got, "by itself"))
		}
	})
}

// A queued prompt that left the queue while a repository write held it is
// not sent when the owner stops the Thread meanwhile: it goes back to the
// front of the queue, which waits for the owner.
func TestStopHoldsAPromptThatLeftTheQueue(t *testing.T) {
	shortStopWait(t)
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "next", mustUUID(t), ModeQueue, SubmissionQueued)
	hold := make(chan struct{})
	m.mu.Lock()
	s := m.sessions[sum.ID]
	dir := realPath(s.workdir)
	m.gitWrites = map[string]chan struct{}{dir: hold}
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	waitUntil(t, "the queued prompt on its way", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return s.queue.sending != nil
	})
	if _, err := m.Cancel(sum.ID); err != nil { // Stop thread: its subagent runs
		t.Fatal(err)
	}
	m.mu.Lock()
	delete(m.gitWrites, dir)
	m.mu.Unlock()
	close(hold)
	waitUntil(t, "the prompt back in the paused queue", func() bool {
		d := detail(t, m, sum.ID)
		return d.QueuePaused && queueTexts(d) == "next"
	})
	if sends := conv.Sends(); len(sends) != 1 {
		t.Fatalf("sent after the Stop: %q", sends)
	}
	// Resume is the owner letting it through.
	if err := m.ResumeQueue(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitSends(t, conv, 2)
}

// A reply another Thread sends does not join the turn of a Thread the owner
// stopped: that turn is ending.
func TestStoppedThreadTakesNoPeerReplySteer(t *testing.T) {
	t.Parallel()
	m, _, _, a, ca, b, cb := twoThreads(t)
	msg := steeredMessage(t, m, ca, cb, b)
	mustSubmit(t, m, a.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	ca.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Cancel(a.ID); err != nil {
		t.Fatal(err)
	}
	if res := replyTo(t, cb, a.ID, msg, "it is /tmp/b"); res.Failed {
		t.Fatalf("reply_to = %+v", res)
	}
	m.mu.Lock()
	s := m.sessions[a.ID]
	m.mu.Unlock()
	m.drain(s) // what the reply's arrival starts, run here to its end
	if steers := ca.Steers(); len(steers) != 0 {
		t.Fatalf("steered into the stopped turn: %q", steers)
	}
	if d := detail(t, m, a.ID); len(d.Queue) != 1 {
		t.Fatalf("queue = %q", queueTexts(d))
	}
}

// Only an approval or an answer lifts the owner's Stop: a Deny does not, the
// work an approval starts is not taken for the provider's own, and a Stop
// that comes while an answer is given stands.
func TestOnlyAnApprovalLiftsTheOwnersStop(t *testing.T) {
	t.Parallel()
	t.Run("deny", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		conv.EmitInteraction(permissionRequest("p1"))
		if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "deny"}); err != nil {
			t.Fatal(err)
		}
		if !turnIsStopped(m, sum.ID, conv) {
			t.Fatal("a denied request let the stopped thread run")
		}
	})
	t.Run("the approved work starts during the answer", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		conv.EmitInteraction(permissionRequest("p1"))
		stopped := false
		conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error {
			stopped = turnIsStopped(m, sum.ID, conv)
			return nil
		})
		if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "allow"}); err != nil {
			t.Fatal(err)
		}
		if stopped {
			t.Fatal("the work the owner approved was stopped as the provider's own")
		}
	})
	t.Run("a stop during the answer", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		conv.EmitInteraction(permissionRequest("p1"))
		conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error {
			_, err := m.Cancel(sum.ID)
			return err
		})
		if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "allow"}); err != nil {
			t.Fatal(err)
		}
		if !turnIsStopped(m, sum.ID, conv) {
			t.Fatal("an answer given before a newer Stop lifted that Stop")
		}
	})
	t.Run("a stopped thread cannot solicit a launch", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		target := namedProject(t, m, "Target")
		res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"go"}`, target))}, launchStart)
		if !res.Failed || !strings.Contains(res.Text, "stopped") || card.ID != "" || !turnIsStopped(m, sum.ID, conv) {
			t.Fatalf("launch = %+v, card %q", res, card.ID)
		}
	})
	t.Run("a request uam itself raised", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		sum, conv := stoppedThread(t, m, prov)
		// Exercise UAM's answer path independently of the stopped agent's tools.
		done := make(chan error, 1)
		go func() {
			done <- m.confirmLaunch(t.Context(), sum.ID, "call-1", launchStart, "Start a new thread?", false)
		}()
		var card string
		waitUntil(t, "the launch card", func() bool {
			for _, ix := range detail(t, m, sum.ID).Interactions {
				if ix.ToolCallID == "call-1" && ix.State == agentapi.InteractionPending {
					card = ix.ID
					return true
				}
			}
			return false
		})
		_, err := m.Answer(sum.ID, card, agentapi.Answer{Answers: [][]string{{launchStart}}})
		noErr(t, err)
		noErr(t, <-done)
		if turnIsStopped(m, sum.ID, conv) {
			t.Fatal("the owner's Start thread did not lift the Stop")
		}
	})
}

// A command that is refused, or that a newer Stop overtook, leaves the
// owner's Stop standing; one that prompts and goes through lifts it, with
// or without arguments.
func TestRefusedCommandKeepsTheOwnersStop(t *testing.T) {
	stoppedRoot := func(t *testing.T) (*Manager, SessionSummary, *agenttest.Conversation, *typedConversation) {
		t.Helper()
		m, _, _, root, conv, wrapped := commandManager(t)
		conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
		if _, err := m.Cancel(root.ID); err != nil {
			t.Fatal(err)
		}
		return m, root, conv, wrapped
	}
	t.Run("refused", func(t *testing.T) {
		m, root, conv, wrapped := stoppedRoot(t)
		wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
			return nil, errors.New("unknown option")
		}
		if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "review", Arguments: "extra"}); err != nil || sub.Status != SubmissionRejected {
			t.Fatalf("/review extra = %+v, %v", sub, err)
		}
		if !turnIsStopped(m, root.ID, conv) {
			t.Fatal("a refused command lifted the Stop")
		}
		conv.EmitTurn(agentapi.TurnCancelled, "")
		wrapped.execute = conv.PromptCommand
		if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"}); err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("/review = %+v, %v", sub, err)
		}
		if turnIsStopped(m, root.ID, conv) {
			t.Fatal("the owner's /review did not lift the Stop")
		}
	})
	t.Run("lifts it while an answer fails", func(t *testing.T) {
		m, root, conv, wrapped := stoppedRoot(t)
		wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) { return nil, nil }
		conv.EmitInteraction(permissionRequest("p1"))
		conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error {
			if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot", Arguments: "on"}); err != nil || sub.Status != SubmissionAccepted {
				t.Errorf("/autopilot on = %+v, %v", sub, err)
			}
			return errors.New("lost")
		})
		if _, err := m.Answer(root.ID, "p1", agentapi.Answer{Decision: "allow"}); err == nil {
			t.Fatal("the answer went through")
		}
		if turnIsStopped(m, root.ID, conv) {
			t.Fatal("the failed answer put back the Stop the owner's command had lifted")
		}
	})
	t.Run("overtaken by a stop", func(t *testing.T) {
		shortStopWait(t)
		m, _, _, root, conv, wrapped := commandManager(t)
		conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
		var calls atomic.Int32
		wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
			calls.Add(1)
			return nil, nil
		}
		// The reservation's time is read once the catalog was listed, with
		// no lock held: the owner's Stop comes there.
		var armed atomic.Bool
		listed := &lateConversation{Conversation: wrapped, listed: func() { armed.Store(true) }}
		clock := m.now
		m.mu.Lock()
		m.sessions[root.ID].conv = &struct {
			*lateConversation
			agentapi.CommandExecutor
		}{listed, wrapped}
		m.now = func() time.Time {
			if armed.Load() && m.mu.TryLock() {
				armed.Store(false)
				m.mu.Unlock()
				if _, err := m.Cancel(root.ID); err != nil {
					t.Error(err)
				}
			}
			return clock()
		}
		m.mu.Unlock()
		// Autopilot lets the provider start turns with no prompt to tell
		// by, so the command itself is not run.
		sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot", Arguments: "on"})
		if err != nil || sub.Status != SubmissionRejected || !strings.Contains(sub.Error, "stopped") || calls.Load() != 0 {
			t.Fatalf("/autopilot on after the Stop = %+v, %v, ran %d times", sub, err, calls.Load())
		}
		if !turnIsStopped(m, root.ID, conv) {
			t.Fatal("the overtaken command lifted the Stop")
		}
	})
}

// A turn the provider starts while a stopped Thread's conversation is being
// reopened is stopped once the conversation is there, and the Thread never
// shows as working for it.
func TestStopReachesATurnStartedWhileReopening(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, _ := stoppedThread(t, m, prov)
	m2, conv := restartOn(t, m, st, sum, func(c *agenttest.Conversation) { c.EmitTurn(agentapi.TurnWorking, "") })
	if got := mustSummary(t, m2, sum.ID); got.State == StateWorking {
		t.Fatal("the stopped thread shows as working for the provider's own turn")
	}
	waitUntil(t, "the stop of the turn that started during the open", func() bool { return conv.Cancels() == 1 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	got := detail(t, m2, sum.ID)
	if got.State != StateCancelled || got.StopReason != stopOwner || got.StateDetail != uninvitedStopDetail || !hasNotice(got, uninvitedStopDetail) {
		t.Fatalf("after the stop = %s (%s) %q", got.State, got.StopReason, got.StateDetail)
	}
}

// The stop of a turn the provider started is for that turn only: when it
// ended by itself first, the owner's next turn is not stopped, and the record
// says what happened.
func TestStopOfAProvidersTurnLeavesTheOwnersNextTurn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := stoppedThread(t, m, prov)
	stops := conv.Cancels()
	m.mu.Lock()
	s := m.sessions[sum.ID]
	m.mu.Unlock()
	s.op.Lock() // the stop waits here, as behind any operation on the Thread
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	s.op.Unlock()
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the record of the turn that ended by itself", func() bool {
		return hasNotice(detail(t, m, sum.ID), "It ended before UAM could stop it")
	})
	if got := mustSummary(t, m, sum.ID); conv.Cancels() != stops || got.State != StateWorking {
		t.Fatalf("the owner's turn: %d stops, state %s", conv.Cancels()-stops, got.State)
	}
}

// lockProbe reports, for each log line about the stop of a provider's turn,
// whether the service's lock stayed held while the line was written.
type lockProbe struct {
	mu   *sync.Mutex
	held chan bool
}

func (p lockProbe) Write(line []byte) (int, error) {
	if bytes.Contains(line, []byte("owner-stopped thread")) {
		free := lockWithin(p.mu, time.Second)
		if free {
			p.mu.Unlock()
		}
		select {
		case p.held <- !free:
		default:
		}
	}
	return len(line), nil
}

// Stopping a turn the provider started writes its log line after the event
// was applied, not under the lock every Thread's events wait for.
func TestStopOfAProvidersTurnLogsOffTheLock(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, conv := stoppedThread(t, m, prov)
	probe := lockProbe{mu: &m.mu, held: make(chan bool, 1)}
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(probe, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	if !turnIsStopped(m, sum.ID, conv) {
		t.Fatal("the provider's turn was not stopped")
	}
	if <-probe.held {
		t.Fatal("the log line was written under the service's lock")
	}
}

// A creator the owner stopped keeps the notes of the Threads it started: no
// wake turn is queued for them, a turn that is being stopped does not take
// them, and the owner's next message delivers them. The note says who
// stopped the child, and nothing about the creator.
func TestStoppedCreatorKeepsItsChildNotes(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := busySession(t, m, prov)
	target := namedProject(t, m, "Target")
	_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
	child.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Cancel(caller.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "") // the creator's turn ended before the stop reached it
	child.EmitTurn(agentapi.TurnCancelled, "")
	var note string
	waitUntil(t, "the end note", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		if notes := m.sessions[caller.ID].family.childNotes; len(notes) == 1 {
			note = notes[0].Text
		}
		return note != ""
	})
	if !strings.Contains(note, "ended its turn: stopped by the owner.") || strings.Contains(note, "along with") {
		t.Fatalf("note = %q", note)
	}
	if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 1 {
		t.Fatalf("a stopped creator was woken: queue %q, sends %q", queueTexts(d), conv.Sends())
	}
	if !turnIsStopped(m, caller.ID, conv) {
		t.Fatal("the provider's own turn ran in the stopped creator")
	}
	if got := conv.Request().Hooks.Pre(t.Context(), agentapi.ToolUse{Tool: "view"}).Context; strings.Contains(got, "uam thread:") {
		t.Fatalf("the turn being stopped took the note: %q", got)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	mustSubmit(t, m, caller.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
	if got := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(got, "ended its turn: stopped by the owner.") {
		t.Fatalf("the owner's turn got %q", got)
	}
}

// A Thread stopped before its first prompt was sent stays stopped like any
// other, before a restart as after one.
func TestThreadStoppedWhileOpeningStaysStopped(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root, _ := createSession(t, m, prov)
	child, conv := createSession(t, m, prov)
	rid := mustUUID(t)
	m.mu.Lock()
	c := m.sessions[child.ID]
	c.origin.spawnedBy, c.origin.createRequest = root.ID, rid
	// The owner stopped its creator while it was opening.
	m.spawns = map[string]*pendingSpawn{child.ID: {creator: root.ID, stoppedBy: stopOwner}}
	m.mu.Unlock()
	if sub := mustSubmit(t, m, child.ID, "go", rid, ModeSend, SubmissionRejected); !strings.Contains(sub.Error, "stopped by the owner") {
		t.Fatalf("first prompt = %+v", sub)
	}
	if !turnIsStopped(m, child.ID, conv) {
		t.Fatal("the provider's own turn ran in a thread stopped while it opened")
	}
}

// A command that only changes a setting leaves the owner's Stop standing.
func TestOwnerStopStaysForASettingsCommand(t *testing.T) {
	t.Parallel()
	m, _, _, root, conv, wrapped := commandManager(t)
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	if _, err := m.Cancel(root.ID); err != nil {
		t.Fatal(err)
	}
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) { return nil, nil }
	if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "autopilot", Arguments: "off"}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/autopilot off = %+v, %v", sub, err)
	}
	if !turnIsStopped(m, root.ID, conv) {
		t.Fatal("/autopilot off lifted the Stop")
	}
}

// commandThread is commandManager's Thread, which the owner then stopped,
// offering also a command that is not known to prompt and a skill.
func commandThread(t *testing.T) (*Manager, SessionSummary, *agenttest.Conversation, *typedConversation) {
	t.Helper()
	m, prov, _, root, conv, wrapped := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "review"}, {Name: "plan"}, {Name: "autopilot"}, {Name: "deploy", Kind: agentapi.CommandSkill}}, nil)
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	if _, err := m.Cancel(root.ID); err != nil {
		t.Fatal(err)
	}
	return m, root, conv, wrapped
}

// The owner's command lifts the Stop when its result is an agent prompt,
// whatever the command is called: that prompt's turn is the owner's.
func TestCommandThatPromptsLiftsTheOwnersStop(t *testing.T) {
	t.Parallel()
	m, root, conv, wrapped := commandThread(t)
	wrapped.execute = conv.PromptCommand
	if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "plan", Arguments: "the release"}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("/plan = %+v, %v", sub, err)
	}
	if runs := conv.CommandRuns(); len(runs) != 1 || runs[0].Name != "plan" {
		t.Fatalf("command prompts sent = %+v", runs)
	}
	if turnIsStopped(m, root.ID, conv) {
		t.Fatal("the turn of the owner's /plan was stopped")
	}
}

// A command whose result is only text or a menu starts no turn, so the
// owner's Stop stands, whatever the command is called.
func TestCommandThatDoesNotPromptKeepsTheOwnersStop(t *testing.T) {
	t.Parallel()
	for name, result := range map[string]*agentapi.CommandResult{
		"review":    {Kind: "text", Text: "nothing to review"},
		"deploy":    {Kind: "select", Title: "Choose", Command: "deploy", Options: []agentapi.CommandOption{{Name: "now"}}},
		"autopilot": {Kind: "select", Title: "Autopilot", Command: "autopilot", Options: []agentapi.CommandOption{{Name: "on"}}},
	} {
		t.Run(name, func(t *testing.T) {
			m, root, conv, wrapped := commandThread(t)
			wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) { return result, nil }
			if sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: name}); err != nil || sub.Status != SubmissionAccepted {
				t.Fatalf("/%s = %+v, %v", name, sub, err)
			}
			if !turnIsStopped(m, root.ID, conv) {
				t.Fatalf("/%s, which started no turn, lifted the Stop", name)
			}
		})
	}
}

// The owner's Stop that comes while a command is being resolved is newer
// than the command: its prompt is not sent, and the Thread stays stopped.
func TestStopOvertakesACommandBeforeItsPrompt(t *testing.T) {
	shortStopWait(t)
	m, root, conv, wrapped := commandThread(t)
	wrapped.execute = func(ctx context.Context, name string, args agentapi.Prompt) (*agentapi.CommandResult, error) {
		if _, err := m.Cancel(root.ID); err != nil {
			t.Error(err)
		}
		return conv.PromptCommand(ctx, name, args)
	}
	sub, err := m.Command(root.ID, CommandRequest{RequestID: mustUUID(t), Name: "plan", Arguments: "the release"})
	if err != nil || sub.Status != SubmissionRejected || !strings.Contains(sub.Error, "stopped") {
		t.Fatalf("/plan overtaken by a Stop = %+v, %v", sub, err)
	}
	if runs := conv.CommandRuns(); len(runs) != 0 {
		t.Fatalf("command prompts sent = %+v", runs)
	}
	if !turnIsStopped(m, root.ID, conv) {
		t.Fatal("the overtaken command lifted the Stop")
	}
}
