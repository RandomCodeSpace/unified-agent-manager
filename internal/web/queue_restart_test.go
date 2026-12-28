package web

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const queuedAttachmentBytes = "ATTACHMENT-BYTES"

// restartWithQueue queues "a" and "b" (which carries an attachment) behind a
// running turn, stops the service and starts it again on the same store. It
// returns the new service and the queue as it was before the stop.
func restartWithQueue(t *testing.T) (m2 *Manager, prov2 *agenttest.Provider, st *store.Store, sum SessionSummary, a, b string, queued []QueuedPrompt) {
	t.Helper()
	m, prov, st := newTestManager(t)
	sum, _ = busySession(t, m, prov)
	att := mustUpload(t, m, sum.ID, "notes.txt", []byte(queuedAttachmentBytes))
	a, b = mustUUID(t), mustUUID(t)
	mustSubmit(t, m, sum.ID, "a", a, ModeQueue, SubmissionQueued)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "b", RequestID: b, Mode: ModeQueue, Attachments: []string{att.ID}}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("queue with an attachment = %+v, %v", sub, err)
	}
	queued = detail(t, m, sum.ID).Queue
	// A kill loses nothing: the queue is on disk as soon as the change is
	// saved, by reference and without the attachment's bytes.
	noErr(t, m.flush())
	rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
	if saved := string(rec.Web.Queue); !strings.Contains(saved, a) || !strings.Contains(saved, att.ID) || strings.Contains(saved, queuedAttachmentBytes) {
		t.Fatalf("saved queue = %s", saved)
	}
	noErr(t, m.Shutdown(context.Background()))
	prov2 = agenttest.NewProvider("fake", allCaps)
	prov2.AddConversation(sum.ConversationID, nil)
	return startManager(t, st, prov2), prov2, st, sum, a, b, queued
}

func queueJSON(t *testing.T, queue []QueuedPrompt) string {
	t.Helper()
	data, err := json.Marshal(queue)
	noErr(t, err)
	return string(data)
}

// A Thread's queued prompts come back after a restart as they were, paused:
// nothing is sent until the owner resumes the queue.
func TestQueuedPromptsSurviveARestartPaused(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, a, _, queued := restartWithQueue(t)
	d := detail(t, m, sum.ID)
	if d.State != StateInterrupted || !d.QueuePaused || d.Queued != 2 || queueJSON(t, d.Queue) != queueJSON(t, queued) {
		t.Fatalf("after the restart: state %s, paused %v, queued %d, queue %s, want %s", d.State, d.QueuePaused, d.Queued, queueJSON(t, d.Queue), queueJSON(t, queued))
	}
	if len(d.Queue[1].Attachments) != 1 || d.Queue[1].Settings != queued[1].Settings {
		t.Fatalf("restored prompt = %+v", d.Queue[1])
	}
	// The same request sent again is still the queued prompt, not a new one.
	mustSubmit(t, m, sum.ID, "a", a, ModeQueue, SubmissionQueued)
	if opens := prov.Opens(); len(opens) != 0 || len(detail(t, m, sum.ID).Queue) != 2 {
		t.Fatalf("the restored queue did not wait: %d opens", len(opens))
	}
}

// The owner removes a restored prompt or resumes the restored queue as with
// any paused queue, and both are saved.
func TestRestoredQueueIsRemovedAndResumedByTheOwner(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, a, b, _ := restartWithQueue(t)
	noErr(t, m.CancelQueued(sum.ID, a))
	if d := detail(t, m, sum.ID); queueTexts(d) != "b" || !d.QueuePaused {
		t.Fatalf("after removing one: queue %q, paused %v", queueTexts(d), d.QueuePaused)
	}
	noErr(t, m.flush())
	rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
	if saved := string(rec.Web.Queue); strings.Contains(saved, a) || !strings.Contains(saved, b) {
		t.Fatalf("saved queue after removing one = %s", saved)
	}

	noErr(t, m.ResumeQueue(sum.ID))
	if last := waitLastSubmission(t, m, sum.ID, b); last.Status != SubmissionAccepted {
		t.Fatalf("resumed prompt = %+v", last)
	}
	if sends := prov.Last().Sends(); len(sends) != 1 || sends[0] != "b" {
		t.Fatalf("sends after the resume = %q", sends)
	}
	noErr(t, m.flush())
	rec, _ = loadRecord(t, st, prov.Name(), sum.ID)
	if d := detail(t, m, sum.ID); len(d.Queue) != 0 || d.QueuePaused || len(rec.Web.Queue) != 0 {
		t.Fatalf("after the resume: queue %q, paused %v, saved %s", queueTexts(d), d.QueuePaused, rec.Web.Queue)
	}
}

// A Resume that lands while a viewer reopens the conversation sends the
// queue's head once the conversation is open.
func TestRestoredQueueResumedWhileTheConversationOpensIsSent(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, a, _, _ := restartWithQueue(t)
	opening, release := make(chan struct{}), make(chan struct{})
	prov.SetOpenHook(func(*agenttest.Conversation) {
		close(opening)
		<-release
	})
	go func() { _ = m.View(context.Background(), sum.ID) }()
	<-opening
	if d := detail(t, m, sum.ID); d.State != StateStarting || !d.QueuePaused {
		t.Fatalf("while opening: state %s, paused %v", d.State, d.QueuePaused)
	}
	noErr(t, m.ResumeQueue(sum.ID))
	close(release)
	if last := waitLastSubmission(t, m, sum.ID, a); last.Status != SubmissionAccepted {
		t.Fatalf("resumed prompt = %+v", last)
	}
	if sends := prov.Last().Sends(); len(sends) != 1 || sends[0] != "a" {
		t.Fatalf("sends after the resume = %q", sends)
	}
}

// A saved queue is untrusted: only the owner's well-formed prompts load.
func TestLoadedQueueKeepsOnlyWellFormedOwnerPrompts(t *testing.T) {
	t.Parallel()
	good, peer := "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	saved, err := json.Marshal([]QueuedPrompt{
		{RequestID: good, Text: "keep"},
		{RequestID: good, Text: "same request again"},
		{RequestID: "not-a-uuid", Text: "bad id"},
		{RequestID: peer, Text: "from another Thread", From: &store.TurnPeer{Message: "p"}},
		{RequestID: "33333333-3333-4333-8333-333333333333", Text: strings.Repeat("x", maxPromptBytes+1)},
		{RequestID: "44444444-4444-4444-8444-444444444444", Text: " "},
	})
	noErr(t, err)
	if got := loadedQueue(saved, false); len(got) != 1 || got[0].Text != "keep" {
		t.Fatalf("loaded queue = %+v", got)
	}
	if got := loadedQueue(json.RawMessage(`{"not":"a list"}`), false); got != nil {
		t.Fatalf("a queue that is not a list = %+v", got)
	}
	var many []QueuedPrompt
	for range maxQueue + 3 {
		many = append(many, QueuedPrompt{RequestID: mustUUID(t), Text: "x"})
	}
	saved, _ = json.Marshal(many)
	// Messages that came back can make it longer than a full one: none is dropped.
	if got := loadedQueue(saved, false); len(got) != len(many) {
		t.Fatalf("loaded %d prompts, want %d", len(got), len(many))
	}
}

// A queued prompt the stop caught on its way out, before anything was sent,
// is back in the queue after the restart.
func TestQueuedPromptTakenForSendingWhenTheServiceStopsIsKept(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeQueue, SubmissionQueued)
	// A git action in the Thread's folder holds the next turn's start.
	m.mu.Lock()
	s := m.sessions[sum.ID]
	m.gitWrites = map[string]chan struct{}{realPath(s.workdir): make(chan struct{})}
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the queued prompt is taken for sending", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return s.queue.sending != nil
	})
	noErr(t, m.Shutdown(context.Background()))
	if len(conv.Sends()) != 1 {
		t.Fatalf("stopping sent the queue: %q", conv.Sends())
	}
	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if d := detail(t, m2, sum.ID); queueTexts(d) != "B" || !d.QueuePaused {
		t.Fatalf("after the restart: queue %q, paused %v", queueTexts(d), d.QueuePaused)
	}
}

// crashCopy is the database as a kill would leave it now, with the commits that
// are only in its write-ahead log, opened as a store of its own.
func crashCopy(t *testing.T, st *store.Store) *store.Store {
	t.Helper()
	path := filepath.Join(t.TempDir(), filepath.Base(st.Path()))
	for _, suffix := range []string{"", "-wal"} {
		data, err := os.ReadFile(st.Path() + suffix)
		noErr(t, err)
		noErr(t, os.WriteFile(path+suffix, data, 0600))
	}
	copied, err := store.Open(path)
	noErr(t, err)
	t.Cleanup(func() { noErr(t, copied.Close()) })
	return copied
}

// A kill after the drain took the queue's head, before the send reserved its
// request, loses nothing: the head is still in the saved queue, comes back
// paused and, resumed, is sent once.
func TestQueuedPromptTakenForSendingSurvivesACrash(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	b := mustUUID(t)
	mustSubmit(t, m, sum.ID, "B", b, ModeQueue, SubmissionQueued)
	// A git action in the Thread's folder holds the send after the take.
	m.mu.Lock()
	s := m.sessions[sum.ID]
	m.gitWrites = map[string]chan struct{}{realPath(s.workdir): make(chan struct{})}
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the queued prompt is taken for sending", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return s.queue.sending != nil
	})
	if err := m.CancelQueued(sum.ID, b); err == nil {
		t.Fatal("the prompt taken for sending was cancelled")
	}
	noErr(t, m.flush())
	prov2 := agenttest.NewProvider("fake", allCaps)
	prov2.AddConversation(sum.ConversationID, nil)
	m2 := startManager(t, crashCopy(t, st), prov2)
	if d := detail(t, m2, sum.ID); queueTexts(d) != "B" || !d.QueuePaused {
		t.Fatalf("after the crash: queue %q, paused %v", queueTexts(d), d.QueuePaused)
	}
	noErr(t, m2.ResumeQueue(sum.ID))
	if last := waitLastSubmission(t, m2, sum.ID, b); last.Status != SubmissionAccepted {
		t.Fatalf("resumed prompt = %+v", last)
	}
	if sends := prov2.Last().Sends(); len(sends) != 1 || sends[0] != "B" {
		t.Fatalf("sends after the resume = %q", sends)
	}
}

func TestQueueRemovalSavesCancellationBeforeReturning(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, a, b, _ := restartWithQueue(t)
	for _, id := range []string{a, b} {
		var err error
		if id == a {
			err = m.CancelQueued(sum.ID, id)
		} else {
			err = m.ClearQueue(sum.ID)
		}
		noErr(t, err)
		rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
		s := sessionFromRecord(rec)
		sub, ok := s.findRequest(id)
		if strings.Contains(string(rec.Web.Queue), id) || !ok || sub.Status != SubmissionCancelled {
			t.Fatalf("cancelled %s: saved queue %s, receipt %+v", id, rec.Web.Queue, sub)
		}
	}
}

// A rejected submission keeps its reason across a restart, so the composer
// still says why it was rejected.
func TestRejectedSubmissionKeepsItsReasonAcrossARestart(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	sum, conv := createSession(t, m, prov)
	conv.SetSendHook(func(context.Context, string) error { return errors.New("the provider refused the prompt") })
	sub := mustSubmit(t, m, sum.ID, "hello", mustUUID(t), ModeSend, SubmissionRejected)
	noErr(t, m.Shutdown(context.Background()))
	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if last := detail(t, m2, sum.ID).LastSubmission; sub.Error == "" || last == nil || last.Status != SubmissionRejected || last.Error != sub.Error {
		t.Fatalf("after the restart = %+v, before %+v", last, sub)
	}
}

// A stop of the service that comes while uam prepares the queue's head for
// the agent, before anything was sent, puts it back: the message is not
// refused, and the next start has it.
func TestAStopBeforeTheSendKeepsTheQueuedMessage(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	att, err := m.Upload(sum.ID, "a.txt", []byte("words"))
	noErr(t, err)
	b := mustUUID(t)
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: b, Mode: ModeQueue, Attachments: []string{att.ID}})
	if err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("queued = %+v, %v", sub, err)
	}
	// The send reads the attachment from a pipe: opening it here waits until
	// the send is there.
	file := filepath.Join(m.taskUploadDir(sum.ID), att.ID)
	noErr(t, os.Remove(file))
	noErr(t, syscall.Mkfifo(file, 0o600))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	pipe, err := os.OpenFile(file, os.O_WRONLY, 0)
	noErr(t, err)
	stopped := make(chan error, 1)
	go func() { stopped <- m.Shutdown(context.Background()) }()
	waitUntil(t, "the stop", m.isClosed)
	_, err = pipe.WriteString("words")
	noErr(t, errors.Join(err, pipe.Close(), <-stopped))
	next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	d := detail(t, next, sum.ID)
	if queueTexts(d) != "B" || !d.QueuePaused || len(conv.Sends()) != 1 || d.LastSubmission != nil && d.LastSubmission.RequestID == b {
		t.Fatalf("queue %q, paused %t, sends %q, last %+v", queueTexts(d), d.QueuePaused, conv.Sends(), d.LastSubmission)
	}
}
