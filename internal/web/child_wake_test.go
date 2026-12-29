package web

import (
	"fmt"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// A wake whose notes the running turn took has nothing left to deliver: it goes
// from the queue at once. In a queue that the end of that turn pauses, it would
// wait for the owner and keep the creator from being settled.
func TestAWakeLeavesTheQueueWithItsNotes(t *testing.T) {
	t.Parallel()
	for _, owner := range []bool{false, true} {
		t.Run(fmt.Sprintf("the owner's turn takes them=%t", owner), func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			creator, conv := createSession(t, m, prov)
			_, child := spawnOK(t, m, prov, conv, "launch", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, creator.ProjectID))
			// Closed as idle, the creator opens again for the wake: as the open
			// ends, the notes still wait, with the wake on its way.
			setSession(m, creator.ID, func(s *webSession) {
				s.activeAt = m.now().Add(-2 * idleClose)
				s.queue.paused = owner
			})
			m.closeIdle(mustLookup(t, m, creator.ID))
			runTurn(child, "c", "done")
			want := wakePrompt
			if owner {
				want = "mine"
				mustSubmit(t, m, creator.ID, want, mustUUID(t), ModeSend, SubmissionAccepted)
			}
			var opened *agenttest.Conversation
			waitUntil(t, "the turn that takes the notes", func() bool {
				opened = taskConv(t, prov, creator.ID)
				return opened != conv && len(opened.Sends()) == 1
			})
			quiet(m, creator.ID)
			if d := detail(t, m, creator.ID); queueTexts(d) != wakePrompt || opened.Sends()[0] != want {
				t.Fatalf("before the notes: queue %q, sent %q", queueTexts(d), opened.Sends())
			}
			opened.EmitTurn(agentapi.TurnWorking, "")
			if note := opened.Request().Hooks.Prompt(t.Context()); note == "" {
				t.Fatal("the turn got no note")
			}
			if d := detail(t, m, creator.ID); len(d.Queue) != 0 || d.QueuePaused {
				t.Fatalf("with the notes delivered: queue %q, paused %t", queueTexts(d), d.QueuePaused)
			}
			// The owner's own message waits as before.
			mustSubmit(t, m, creator.ID, "later", mustUUID(t), ModeQueue, SubmissionQueued)
			opened.EmitTurn(agentapi.TurnFailed, "broken")
			waitUntil(t, "the end of the turn", func() bool { return mustSummary(t, m, creator.ID).State == StateFailed })
			if d := detail(t, m, creator.ID); queueTexts(d) != "later" || !d.QueuePaused {
				t.Fatalf("after the failed turn: queue %q, paused %t", queueTexts(d), d.QueuePaused)
			}
			noErr(t, m.ClearQueue(creator.ID))
			_, err := m.Settle(creator.ID)
			noErr(t, err)
			time.Sleep(20 * time.Millisecond)
			if n := len(opened.Sends()); n != 1 {
				t.Fatalf("%d prompts reached the agent", n)
			}
		})
	}
}
