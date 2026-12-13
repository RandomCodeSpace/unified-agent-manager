package web

import (
	"context"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestResumeInterruptedCleanStop(t *testing.T) {
	t.Parallel()
	m, provider, st := newTestManager(t)
	on := true
	_, err := m.UpdateSettings(SettingsPatch{ResumeInterrupted: &on})
	noErr(t, err)
	session, conv := busySession(t, m, provider)
	mustSubmit(t, m, session.ID, "later", mustUUID(t), ModeQueue, SubmissionQueued)
	conv.EmitInteraction(agentapi.Interaction{ID: "question", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Color?", Custom: true}}})
	noErr(t, m.Shutdown(context.Background()))

	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(session.ConversationID, nil)
	next := startManager(t, st, p)
	waitUntil(t, "new question request", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
	if sent := p.Last().Sends(); len(sent) != 1 || !strings.Contains(sent[0], "unanswered question") {
		t.Fatalf("continuation = %q", sent)
	}
	if d := detail(t, next, session.ID); !d.QueuePaused || queueTexts(d) != "later" {
		t.Fatalf("queue paused=%t, messages=%q", d.QueuePaused, queueTexts(d))
	}
	// The list's row says so too: the summary carries the pause.
	if !summaryOf(t, next, session.ID).QueuePaused {
		t.Fatal("the summary does not say the queue is paused")
	}
	// The turn the continuation starts is uam's, not the owner's message.
	p.Last().EmitTurn(agentapi.TurnWorking, "")
	if tt := detail(t, next, session.ID).TurnTimings; len(tt) == 0 || tt[len(tt)-1].UAMPrompt != "resume_answer" {
		t.Fatalf("turn timings after the continuation = %+v", tt)
	}
	rec, _ := loadRecord(t, st, p.Name(), session.ID)
	if rec.Web.ResumeTurn != "" {
		t.Fatal("startup did not consume the restart marker")
	}
	p.Last().EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, next.Shutdown(context.Background()))
	third := agenttest.NewProvider("fake", allCaps)
	again := startManager(t, st, third)
	if detail(t, again, session.ID).State != StateCompleted || len(third.Opens()) != 0 {
		t.Fatal("completed work reopened on the next start")
	}
}

func TestResumeInterruptedCrash(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	id := mustUUID(t)
	seedWebRecord(t, st, id, "work", StateWorking)
	seedWebRecord(t, st, mustUUID(t), "old", StateInterrupted)
	seedWebRecord(t, st, mustUUID(t), "done", StateCompleted)
	seedWebRecord(t, st, mustUUID(t), "stopped", StateCancelled)
	seedWebRecord(t, st, mustUUID(t), "routine", StateWorking)
	seedWebRecord(t, st, mustUUID(t), "budget", StateWorking)
	seedWebRecord(t, st, mustUUID(t), "uncertain", StateWorking)
	seedWebRecord(t, st, mustUUID(t), "owner", StateWorking)
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.ResumeInterrupted = true
		for _, r := range cfg.Sessions {
			switch r.ProviderSessionID {
			case "routine":
				r.Web.RoutineID = "run"
			case "budget":
				r.Web.Budget = &store.Budget{Reached: true}
			case "uncertain":
				r.Web.RequestID, r.Web.RequestStatus = mustUUID(t), SubmissionUncertain
			case "owner":
				stop := uint64(1)
				r.Web.OwnerStop = &stop
			}
		}
		return nil
	}))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation("work", nil)
	m := startManager(t, st, p)
	waitUntil(t, "crash continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
	if got := p.Last().Sends(); len(got) != 1 || !strings.Contains(got[0], "unfinished work") || p.Last().ID() != "work" {
		t.Fatalf("resumed %s with %q", p.Last().ID(), got)
	}
	if detail(t, m, id).State != StateWorking {
		t.Fatal("turn did not resume")
	}
	noErr(t, m.Shutdown(context.Background()))
	if got := len(p.Opens()); got != 1 {
		t.Fatalf("opened %d conversations", got)
	}
}

func TestResumeInterruptedSkipsChangedTurn(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	sum, _ := createSession(t, m, p)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	m.mu.Lock()
	m.settings.ResumeInterrupted = true
	s.setBase(StateInterrupted, interruptedDetail)
	r := interruptedTurn{s, StateAwaitingPermission, s.turnSeq}
	// The tool asks again through the permission gate, never through ask_user.
	if !m.canResumeLocked(&r) || !strings.Contains(r.prompt(), "call the tool that needed permission again directly") || !strings.Contains(r.prompt(), "Do not ask me for permission with ask_user") {
		m.mu.Unlock()
		t.Fatal("permission needs a fresh request")
	}
	// A form is asked again with the tool that asked it, not as a plain question.
	if a := (interruptedTurn{s, StateAwaitingAnswer, s.turnSeq}).prompt(); !strings.Contains(a, "the same tool that asked it (ask_user, uam_form") || strings.Contains(a, "using ask_user again") {
		m.mu.Unlock()
		t.Fatalf("answer prompt = %q", a)
	}
	s.setBase(StateWorking, "")
	s.setBase(StateInterrupted, interruptedDetail)
	m.mu.Unlock()
	m.resumeTurn(r)
	if len(p.Last().Sends()) != 0 {
		t.Fatal("sent a stale continuation")
	}
}
