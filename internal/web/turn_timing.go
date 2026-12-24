package web

import (
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The origins of a turn (webSession.turn.origin): a message of the owner's, one
// of the Thread's Ship (ship.go), or anything else.
const (
	turnOther = iota
	turnOwner
	turnShip
)

// turnOriginNames are the origins as a turn's timing saves them.
var turnOriginNames = map[int]string{turnOwner: "owner", turnShip: "ship"}

// threadNextTurn is what a send is starting a turn with. The turn takes it
// as it starts (observeTurnTimingLocked).
type threadNextTurn struct {
	origin int // turnOwner, turnShip or turnOther
	// woke names the started Threads whose notes a wake turn's send delivers.
	woke []store.TurnWoke
	// ci is the failed pipeline of a CI loop's turn.
	ci *store.TurnCI
	// prompt names the prompt uam sends on its own (turnInput.uamPrompt).
	prompt string
	// peer is another Thread's message (messages.go).
	peer *store.TurnPeer
}

// threadTurn is a Thread's running turn, or its last one, and what is kept
// of the earlier ones.
type threadTurn struct {
	// seq increments whenever the state changes (setBase), so a failed Send
	// only restores the previous state when nothing else changed it meanwhile.
	seq uint64
	// start is when the latest ordinary prompt to the main agent began. It
	// outlives a trimmed or evicted transcript.
	start  time.Time
	origin int    // of the last opened turn: turnOwner, turnShip or turnOther
	model  string // the model the provider last named for a turn
	// activity is the running turn's live activity (turn_activity.go); not
	// persisted.
	activity TurnActivity
	// phase is the provider's latest phase, of the running turn or, between
	// turns, of the subagents that outlived it and compaction, which
	// activity shows with the owner's pending requests (phase.go).
	phase *agentapi.Phase
	// intent is the running turn's last intent, for its todo snapshot.
	intent string
	// timings are the turns, oldest first; activeTiming is the index of the
	// running one, -1 for none.
	timings        []TurnTiming
	activeTiming   int
	timingRevision uint64
	pendingUser    string // the ID of the user message whose turn has not started
	// unsavedChanges are the files of ended turns that flush has yet to append
	// to the Task's turn-changes.jsonl (turn_changes.go), and changesOwned is
	// set once ownStoredTurnChangesLocked ran this service run.
	unsavedChanges []TurnChanges
	changesOwned   bool
	// evidence is what the turn evidence keeps of the main agent's items, by
	// ID (turn_evidence.go). Closed and staged Tasks retain these bounded
	// facts without item bodies; other evicted transcripts rebuild them.
	evidence map[string]activity
	// provCount counts the turns the provider reported starting, and
	// provRunning is set while one runs in conversation provGen.
	provCount, provGen uint64
	provRunning        bool
}

// lastOrigin is the origin of the last turn, as its timing saved it.
func (turn *threadTurn) lastOrigin() int {
	if n := len(turn.timings); n > 0 {
		for o, name := range turnOriginNames {
			if turn.timings[n-1].Origin == name {
				return o
			}
		}
	}
	return turnOther
}

// Keep no more timing records than the bounded transcript can show. Timings
// belong to UAM: provider history must never invent or replace these records.
const maxTurnTimings = maxItems

func (m *Manager) observeTurnTimingLocked(s *webSession, state agentapi.TurnState) *TurnTiming {
	if state == agentapi.TurnWorking {
		// Tool/model iterations and autopilot continuations share one foreground
		// turn until the adapter supplies a terminal boundary.
		if s.turn.activeTiming >= 0 {
			return nil
		}
		id, err := newUUID()
		if err != nil {
			return nil
		}
		s.turn.origin, s.nextTurn.origin = s.nextTurn.origin, turnOther
		timing := TurnTiming{ID: id, UserItemID: s.turn.pendingUser, StartedAt: m.now(), State: StateWorking, Peer: s.nextTurn.peer, Woke: s.nextTurn.woke, CI: s.nextTurn.ci, UAMPrompt: s.nextTurn.prompt, Origin: turnOriginNames[s.turn.origin]}
		s.turn.pendingUser, s.nextTurn.woke, s.nextTurn.ci, s.nextTurn.prompt = "", nil, nil, ""
		// A turn opening runs: its end is one for the creator's card, even
		// when it opens and ends while the Thread is starting.
		s.family.turnRan = !s.sends.undone
		if s.nextTurn.peer != nil {
			m.peerStartedLocked(s)
		}
		if len(s.turn.timings) >= maxTurnTimings {
			s.turn.timings = append([]TurnTiming(nil), s.turn.timings[len(s.turn.timings)-maxTurnTimings+1:]...)
		}
		s.turn.timings = append(s.turn.timings, timing)
		s.turn.activeTiming = len(s.turn.timings) - 1
		m.logThread(s.id, "turn started", "turn", timing.ID, "by", startedBy(timing))
		m.publishTurnTimingLocked(s, timing)
		return nil
	}
	if s.turn.activeTiming < 0 || (state != agentapi.TurnCompleted && state != agentapi.TurnCancelled && state != agentapi.TurnFailed) {
		return nil
	}
	timing := s.turn.timings[s.turn.activeTiming]
	timing.EndedAt, timing.State = m.now(), string(state)
	timing.Model = s.turn.model
	finishTimingPause(&timing, timing.EndedAt)
	// The todo list as the turn left it: its counts are written with this
	// timing, its rows by the same flush (turn_todos.go).
	timing.Todo = m.snapshotTodosLocked(s, timing)
	// Only a turn with an owner prompt has native changes to read; one the
	// provider began on its own (a background subagent's result) has none.
	if s.files.native && timing.UserItemID != "" {
		timing.Changes = &store.TurnChangeCounts{Status: "unknown"}
	}
	s.turn.timings[s.turn.activeTiming] = timing
	s.turn.activeTiming = -1
	s.turn.pendingUser = ""
	m.publishTurnTimingLocked(s, timing)
	return &timing
}

// Pending manual requests pause the clock once, even when requests overlap.
// Yolo claims do not wait for the user and are excluded by asks.pendingKinds.
func (m *Manager) updateTurnTimingPauseLocked(s *webSession) {
	if s.turn.activeTiming < 0 {
		return
	}
	timing := s.turn.timings[s.turn.activeTiming]
	permissions, questions := s.asks.pendingKinds()
	paused := permissions+questions > 0
	if paused == !timing.PausedAt.IsZero() {
		return
	}
	if paused {
		timing.PausedAt = m.now()
	} else {
		finishTimingPause(&timing, m.now())
	}
	s.turn.timings[s.turn.activeTiming] = timing
	m.publishTurnTimingLocked(s, timing)
}

// A model call's usage lands on the running turn: tokens in and out, and the
// call's duration. Subagent calls count too; they are the turn's work. It is
// not a durable change of its own: the turn's end or another change writes
// it, or a flush lazyFlushDelay later.
func (m *Manager) countTurnTokensLocked(s *webSession, usage agentapi.TokenUsage) {
	if s.turn.activeTiming < 0 {
		return
	}
	timing := s.turn.timings[s.turn.activeTiming]
	timing.InputTokens += usage.Input
	timing.OutputTokens += usage.Output
	timing.GenerationMS += usage.DurationMS
	timing.CacheReadTokens += usage.CacheRead
	timing.Calls++
	timing.NanoAIU += usage.NanoAIU
	timing.PremiumCost += usage.Cost
	s.turn.timings[s.turn.activeTiming] = timing
	m.dirty[s.id] = struct{}{}
	m.flushLaterLocked()
	m.broadcastTurnTimingLocked(s, timing)
}

func finishTimingPause(timing *TurnTiming, end time.Time) {
	if timing.PausedAt.IsZero() {
		return
	}
	timing.PausedMS += max(0, end.Sub(timing.PausedAt).Milliseconds())
	timing.PausedAt = time.Time{}
}

// Only a new live ordinary user item can anchor an observation. Replayed
// history, steers, automatic continuations and subagent items do not start it.
func (m *Manager) linkTurnTimingLocked(s *webSession, item agentapi.Item) {
	if item.AgentID != "" || item.Kind != agentapi.ItemUser || item.Delivery != "" {
		return
	}
	if i, exists := s.items.index[item.ID]; exists {
		previous := s.items.all[i]
		if previous.Delivery != agentapi.DeliverySteer || previous.SteerStatus == "" {
			return
		}
	}
	if s.turn.activeTiming < 0 {
		s.turn.pendingUser = item.ID
		return
	}
	timing := s.turn.timings[s.turn.activeTiming]
	if timing.UserItemID != "" {
		return
	}
	timing.UserItemID = item.ID
	s.turn.timings[s.turn.activeTiming] = timing
	m.publishTurnTimingLocked(s, timing)
}

func (m *Manager) forgetTurnTimingLocked(s *webSession) {
	s.turn.pendingUser = ""
	if s.turn.activeTiming < 0 {
		return
	}
	timing := s.turn.timings[s.turn.activeTiming]
	timing.State = "unknown"
	s.turn.timings[s.turn.activeTiming] = timing
	s.turn.activeTiming = -1
	m.logThread(s.id, "turn ended", "turn", timing.ID, "state", timing.State, "reason", "the history does not show its end")
	m.publishTurnTimingLocked(s, timing)
}

// publishTurnTimingLocked sends timing and makes it a durable change.
func (m *Manager) publishTurnTimingLocked(s *webSession, timing TurnTiming) {
	s.turn.timingRevision++
	m.broadcastTurnTimingLocked(s, timing)
}

func (m *Manager) broadcastTurnTimingLocked(s *webSession, timing TurnTiming) {
	m.broadcastLocked("turn_timing", s.id, func(seq uint64) any { return turnTimingEvent{Seq: seq, SessionID: s.id, TurnTiming: timing} })
}
