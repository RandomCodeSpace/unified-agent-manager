package web

import (
	"context"
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A stop of uam, or of the owner, while a routine's run that waited opens its
// conversation again: its first message goes back to the queue, and the run
// starts with its autopilot later.
func TestAStoppedStartKeepsARoutinesFirstMessage(t *testing.T) {
	t.Parallel()
	for _, by := range []string{"uam", "owner"} {
		t.Run(by, func(t *testing.T) {
			t.Parallel()
			m, _, project := newCommandRoutineManager(t)
			setLimit(t, m, 1)
			busy := launchNamed(t, m, project, "busy", nil)
			waitWorks(t, m, busy)
			in := hourly("Unattended")
			in.Autopilot = ptr(true)
			sum := mustSummary(t, m, runNow(t, m, project, mustRoutine(t, m, project, in).ID).TaskID)
			wantWaiting(t, m, "limit", sum)
			st := m.store
			noErr(t, m.Shutdown(context.Background()))
			provider := func() *commandProvider {
				p := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
				p.SetModels(routineModels, nil)
				p.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
				p.AddConversation(busy.ConversationID, nil)
				return p
			}
			prov := provider()
			opening, open := make(chan struct{}), make(chan struct{})
			prov.SetOpenHook(func(*agenttest.Conversation) { close(opening); <-open })
			next := startManager(t, st, prov)
			<-opening
			if by == "owner" {
				// A Stop that comes between the open and the command.
				next.mu.Lock()
				s := next.sessions[sum.ID]
				s.stopSeq++
				next.holdStopLocked(s)
				next.mu.Unlock()
				close(open)
				quiet(next, sum.ID)
				if d := detail(t, next, sum.ID); len(d.Queue) != 1 || !d.QueuePaused || d.Waiting.Reason != "" {
					t.Fatalf("after the Stop: %d queued, paused %t, %+v", len(d.Queue), d.QueuePaused, d.Waiting)
				}
				noErr(t, next.ResumeQueue(sum.ID))
			} else {
				stopped := make(chan error, 1)
				go func() { stopped <- next.Shutdown(context.Background()) }()
				waitUntil(t, "the stop", next.isClosed)
				close(open)
				noErr(t, <-stopped)
				prov = provider()
				next = startManager(t, st, prov)
			}
			waitWorks(t, next, sum)
			if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) || len(sentIn(prov.Provider, sum)) != 1 {
				t.Fatalf("commands %q, sent %q", got, sentIn(prov.Provider, sum))
			}
		})
	}
}

// A stop of uam while a continuation from the line opens its conversation
// keeps it for the next start: nothing was sent.
func TestAStoppedStartKeepsAContinuation(t *testing.T) {
	t.Parallel()
	m, _, st, project := limited(t, 1)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
	noErr(t, err)
	cut := launchNamed(t, m, project, "cut", nil)
	waitWorks(t, m, cut)
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(cut.ConversationID, nil)
	opening, open := make(chan struct{}), make(chan struct{})
	p.SetOpenHook(func(*agenttest.Conversation) { close(opening); <-open })
	next := startManager(t, st, p)
	<-opening
	stopped := make(chan error, 1)
	go func() { stopped <- next.Shutdown(context.Background()) }()
	waitUntil(t, "the stop", next.isClosed)
	close(open)
	noErr(t, <-stopped)
	p = agenttest.NewProvider("fake", allCaps)
	p.AddConversation(cut.ConversationID, nil)
	inTurn(t, startManager(t, st, p), p, step{cut, "UAM restarted during your last turn"})
}
