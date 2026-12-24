package web

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestResumeInterruptedCleanStop(t *testing.T) {
	t.Parallel()
	m, provider, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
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
	quiet(next, session.ID)
	if d := detail(t, next, session.ID); d.QueuePaused || queueTexts(d) != "later" || summaryOf(t, next, session.ID).QueuePaused {
		t.Fatalf("queue paused=%t, messages=%q", d.QueuePaused, queueTexts(d))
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
	waitUntil(t, "the queued message", func() bool { return len(p.Last().Sends()) == 2 })
	quiet(next, session.ID)
	p.Last().EmitTurn(agentapi.TurnWorking, "")
	p.Last().EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, next.Shutdown(context.Background()))
	third := agenttest.NewProvider("fake", allCaps)
	again := startManager(t, st, third)
	if detail(t, again, session.ID).State != StateCompleted || len(third.Opens()) != 0 {
		t.Fatal("completed work reopened on the next start")
	}
}

// What waited behind a turn the restart cut goes on after that turn, once uam
// continues it: the owner sent it to follow that turn. It waits for the owner
// when the turn is not continued, and when it was paused before the restart.
func TestTheQueueGoesOnAfterAContinuedTurn(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"planned", "crash"} {
		for name, goesOn := range map[string]bool{
			"continued": true, "the continuation fails": false, "refused": false, "no conversation": false,
			"paused before": false, "never": false, "an older version went on": false,
		} {
			t.Run(end+"/"+name, func(t *testing.T) {
				t.Parallel()
				m, prov, st := newTestManager(t)
				setting := store.ResumeAlways
				if name == "never" {
					setting = store.ResumeNever
				}
				_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: &setting})
				noErr(t, err)
				sum, conv := busySession(t, m, prov)
				mustSubmit(t, m, sum.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
				mustSubmit(t, m, sum.ID, "D", mustUUID(t), ModeQueue, SubmissionQueued)
				if name == "paused before" {
					conv.EmitTurn(agentapi.TurnFailed, "broken")
					mustSubmit(t, m, sum.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
					conv.EmitTurn(agentapi.TurnWorking, "")
				}
				if end == "crash" {
					noErr(t, m.flush())
					st = crashCopy(t, st)
				} else {
					noErr(t, m.Shutdown(context.Background()))
				}
				if name == "an older version went on" {
					noErr(t, st.Update(func(cfg *store.Config) error {
						for _, r := range cfg.Sessions {
							r.Web.UpdatedAt = r.Web.UpdatedAt.Add(time.Minute)
						}
						return nil
					}))
				}
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(sum.ConversationID, nil)
				switch name {
				case "refused":
					p.SetOpenHook(func(c *agenttest.Conversation) {
						c.SetSendHook(func(context.Context, string) error { return errors.New("not now") })
					})
				case "no conversation":
					p.SetOpenError(errors.New("no network yet"))
				}
				next := startManager(t, st, p)
				waitUntil(t, "the end of the recovery", func() bool {
					next.mu.Lock()
					defer next.mu.Unlock()
					return next.sessions[sum.ID].resume.interrupted == nil
				})
				sends := func() string {
					if p.Last() == nil {
						return ""
					}
					var own []string
					for _, s := range p.Last().Sends() {
						if !strings.HasPrefix(s, "UAM restarted") {
							own = append(own, s)
						}
					}
					return strings.Join(own, ",")
				}
				if c := p.Last(); c != nil && name != "refused" {
					c.EmitTurn(agentapi.TurnWorking, "")
					if got := detail(t, next, sum.ID); queueTexts(got) != "C,D" || got.QueuePaused != (name == "paused before" || name == "an older version went on") {
						t.Fatalf("during the continued turn: queue %q, paused %t", queueTexts(got), got.QueuePaused)
					}
					if name == "the continuation fails" {
						c.EmitTurn(agentapi.TurnFailed, "broken")
					} else {
						c.EmitTurn(agentapi.TurnCompleted, "")
					}
				}
				if !goesOn {
					quiet(next, sum.ID)
					if d := detail(t, next, sum.ID); queueTexts(d) != "C,D" || !d.QueuePaused || sends() != "" {
						t.Fatalf("queue %q, paused %t, sent %q", queueTexts(d), d.QueuePaused, sends())
					}
					return
				}
				for _, want := range []string{"C", "C,D"} {
					waitUntil(t, "the message behind the turn", func() bool { return sends() == want })
					quiet(next, sum.ID)
					p.Last().EmitTurn(agentapi.TurnWorking, "")
					p.Last().EmitTurn(agentapi.TurnCompleted, "")
				}
			})
		}
	}
}

// A question a restart cut off is asked again once: the next restart leaves
// the re-asked question waiting, the mark surviving both restarts, and the
// owner's message still resumes the Thread. After that, a new question cut
// off by a restart is asked again once.
func TestResumeInterruptedReasksAQuestionOnce(t *testing.T) {
	t.Parallel()
	m, provider, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
	noErr(t, err)
	session, conv := busySession(t, m, provider)
	ask := func(c *agenttest.Conversation, id string) {
		t.Helper()
		c.EmitInteraction(agentapi.Interaction{ID: id, Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Color?", Custom: true}}})
	}
	ask(conv, "question")
	noErr(t, m.Shutdown(context.Background()))
	reasked := func() bool {
		t.Helper()
		rec, _ := loadRecord(t, st, provider.Name(), session.ID)
		return rec.Web.Reasked
	}
	if reasked() {
		t.Fatal("marked before any restart asked again")
	}
	// restart starts the Thread's next manager and reports whether it asked
	// the agent to ask again.
	restart := func(reask bool) (*Manager, *agenttest.Provider) {
		t.Helper()
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(session.ConversationID, nil)
		next := startManager(t, st, p)
		if !reask {
			if d := detail(t, next, session.ID); d.State != StateInterrupted || len(p.Opens()) != 0 {
				t.Fatalf("state %s, %d opens; want the question left waiting", d.State, len(p.Opens()))
			}
			return next, p
		}
		waitUntil(t, "question asked again", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
		if sent := p.Last().Sends(); len(sent) != 1 || !strings.Contains(sent[0], "unanswered question") {
			t.Fatalf("continuation = %q", sent)
		}
		p.Last().EmitTurn(agentapi.TurnWorking, "")
		ask(p.Last(), "again")
		return next, p
	}

	first, _ := restart(true)
	noErr(t, first.Shutdown(context.Background()))
	if !reasked() {
		t.Fatal("the re-ask was not stored")
	}
	second, p := restart(false)
	if !reasked() {
		t.Fatal("the mark did not survive the second restart")
	}
	// The owner's message resumes the Thread and ends the mark.
	mustSubmit(t, second, session.ID, "blue", mustUUID(t), ModeSend, SubmissionAccepted)
	if sent := p.Last().Sends(); len(sent) != 1 || sent[0] != "blue" {
		t.Fatalf("owner's message = %q", sent)
	}
	p.Last().EmitTurn(agentapi.TurnWorking, "")
	ask(p.Last(), "next")
	noErr(t, second.Shutdown(context.Background()))
	if reasked() {
		t.Fatal("the owner's message left the mark")
	}
	third, _ := restart(true)
	// The owner's answer to the re-asked question ends the mark too.
	waitUntil(t, "re-asked question", func() bool { return detail(t, third, session.ID).State == StateAwaitingAnswer })
	if _, err := third.Answer(session.ID, "again", agentapi.Answer{Answers: [][]string{{"blue"}}}); err != nil {
		t.Fatal(err)
	}
	noErr(t, third.Shutdown(context.Background()))
	if reasked() {
		t.Fatal("the owner's answer left the mark")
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
		cfg.WebSettings.ResumeTurns = store.ResumeAlways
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
	m.settings.ResumeTurns = store.ResumeAlways
	s.setBase(StateInterrupted, interruptedDetail)
	r := interruptedTurn{s: s, state: StateAwaitingPermission, seq: s.turn.seq}
	// The tool asks again through the permission gate, never through ask_user.
	if !m.canResumeLocked(&r) || !strings.Contains(r.prompt(), "call the tool that needed permission again directly") || !strings.Contains(r.prompt(), "Do not ask me for permission with ask_user") {
		m.mu.Unlock()
		t.Fatal("permission needs a fresh request")
	}
	// A form is asked again with the tool that asked it, not as a plain question.
	if a := (interruptedTurn{s: s, state: StateAwaitingAnswer, seq: s.turn.seq}).prompt(); !strings.Contains(a, "the same tool that asked it (ask_user or another tool's form)") || strings.Contains(a, "using ask_user again") {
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

// After a crash each setting resumes its Threads: the default those in
// Allow all only, and the true of earlier versions every one.
func TestResumeTurnsByMode(t *testing.T) {
	t.Parallel()
	for s, want := range map[*webSession]bool{{mode: store.ModeAssisted}: false, {mode: store.ModeYolo}: true, {mode: store.ModeYolo, modeChange: threadModeChange{unknown: true}}: false} {
		if got := (Settings{}).resumes(s); got != want {
			t.Errorf("default resumes %+v = %v", s.mode, got)
		}
	}
	for name, c := range map[string]struct {
		set  string
		old  bool
		want []string
	}{
		"default":              {"", false, []string{"yolo"}},
		"always":               {store.ResumeAlways, false, []string{"safe", "yolo"}},
		"never":                {store.ResumeNever, false, nil},
		"on in a version ago":  {"", true, []string{"safe", "yolo"}},
		"never over an old on": {store.ResumeNever, true, nil},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			st := openTestStore(t)
			modes := map[string]store.Mode{"safe": store.ModeSafe, "yolo": store.ModeYolo}
			p := agenttest.NewProvider("fake", allCaps)
			for conv := range modes {
				seedWebRecord(t, st, mustUUID(t), conv, StateWorking)
				p.AddConversation(conv, nil)
			}
			noErr(t, st.Update(func(cfg *store.Config) error {
				cfg.WebSettings.ResumeTurns, cfg.WebSettings.LegacyResumeInterrupted = c.set, c.old
				for key, r := range cfg.Sessions {
					r.Mode = modes[r.ProviderSessionID]
					cfg.Sessions[key] = r
				}
				return nil
			}))
			m := startManager(t, st, p)
			waitUntil(t, "the resumes to end", func() bool {
				m.mu.Lock()
				defer m.mu.Unlock()
				for _, s := range m.sessions {
					if s.resume.interrupted != nil {
						return false
					}
				}
				return true
			})
			var got []string
			for _, s := range m.List() {
				if s.State == StateWorking || s.State == StateStarting {
					got = append(got, s.ConversationID)
				}
			}
			slices.Sort(got)
			if !slices.Equal(got, c.want) {
				t.Fatalf("resumed %v, want %v", got, c.want)
			}
		})
	}
}

// useRounds has the Thread id use up what uam sends by itself since the
// owner's last message.
func useRounds(m *Manager, id string) {
	setSession(m, id, func(s *webSession) {
		s.loops.ci = &store.WebCILoop{Rounds: maxCIRounds}
		s.loops.gateRounds, s.retry.count = checkGateRounds, 1
		m.persistLocked(s)
	})
}

func usedRounds(m *Manager, id string) (ci, gate, retries int) {
	setSession(m, id, func(s *webSession) {
		if s.loops.ci != nil {
			ci = s.loops.ci.Rounds
		}
		gate, retries = s.loops.gateRounds, s.retry.count
	})
	return ci, gate, retries
}

// The rounds uam sends are counted since the owner's last message: a restart
// and the continuation after it start none of them again. The owner's own
// message, sent again because the stop kept it from the agent, does.
func TestOnlyTheOwnersMessageStartsTheRoundsAgain(t *testing.T) {
	t.Parallel()
	t.Run("a continuation", func(t *testing.T) {
		t.Parallel()
		m, prov, st := newTestManager(t)
		_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
		noErr(t, err)
		sum, _ := busySession(t, m, prov)
		useRounds(m, sum.ID)
		noErr(t, m.Shutdown(context.Background()))
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, nil)
		next := startManager(t, st, p)
		if sent := recovered(t, next, p, sum.ID); len(sent) != 1 || !strings.Contains(sent[0], "UAM restarted") {
			t.Fatalf("continuation = %q", sent)
		}
		if ci, gate, retries := usedRounds(next, sum.ID); ci != maxCIRounds || gate != checkGateRounds || retries != 1 {
			t.Fatalf("after the continuation: %d pipeline rounds, %d check rounds, %d retries", ci, gate, retries)
		}
		p.Last().EmitTurn(agentapi.TurnWorking, "")
		p.Last().EmitTurn(agentapi.TurnCompleted, "")
		mustSubmit(t, next, sum.ID, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
		if ci, gate, retries := usedRounds(next, sum.ID); ci != 0 || gate != 0 || retries != 0 {
			t.Fatalf("after the owner's message: %d pipeline rounds, %d check rounds, %d retries", ci, gate, retries)
		}
	})
	t.Run("the owner's message sent again", func(t *testing.T) {
		t.Parallel()
		sum, _, st := cutSend(t, "direct", "planned", true)
		noErr(t, st.Update(func(cfg *store.Config) error {
			for _, rec := range cfg.Sessions {
				rec.Web.CILoop = &store.WebCILoop{Rounds: maxCIRounds}
			}
			return nil
		}))
		p := agenttest.NewProvider("fake", allCaps)
		p.AddConversation(sum.ConversationID, journal(false))
		m := startManager(t, st, p)
		if sent := recovered(t, m, p, sum.ID); !slices.Equal(sent, []string{"B"}) {
			t.Fatalf("sent = %q", sent)
		}
		if ci, _, _ := usedRounds(m, sum.ID); ci != 0 {
			t.Fatalf("%d pipeline rounds after the owner's message", ci)
		}
	})
	t.Run("the wrap-up at a budget", func(t *testing.T) {
		t.Parallel()
		m, prov := startUsageManager(t, nil, nil)
		sum, conv := budgetThread(t, m, prov, t.TempDir())
		reply(conv, "r1", "Here is the result.")
		useRounds(m, sum.ID)
		reportUnits(conv, 7.5)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the wrap-up prompt", func() bool { return len(conv.Sends()) == 2 })
		if ci, gate, _ := usedRounds(m, sum.ID); ci != maxCIRounds || gate != checkGateRounds {
			t.Fatalf("after the wrap-up prompt: %d pipeline rounds, %d check rounds", ci, gate)
		}
	})
}
