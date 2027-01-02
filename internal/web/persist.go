package web

import (
	"cmp"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// changedLocked publishes s's queue when it changed and its summary when it
// changed since before, and schedules a state write when its durable
// part or its queue changed.
func (m *Manager) changedLocked(s *webSession, before SessionSummary) {
	m.updateTurnTimingPauseLocked(s)
	m.updatePhaseLocked(s)
	after := m.summaryLocked(s)
	after.UpdatedAt = before.UpdatedAt
	key := s.key()
	durable := key != s.persisted
	queue := s.queue.changed
	s.queue.changed = false
	if busy(before.State) && !busy(after.State) {
		m.gitLabLookAtLocked(s.id, false)
		m.askShipLocked(s)
	}
	if after == before && !durable && !queue {
		return
	}
	// A Task that stops working may be the last one a pending CLI or uam
	// restart waits for.
	select {
	case m.cliKick <- struct{}{}:
	default:
	}
	if m.binary != nil {
		m.binary.nudge()
	}
	// updated_at is Task activity: turn state (including waiting for input),
	// detail, name, title, stage and the last submission. Queue changes are
	// activity too. A viewer opening the conversation (open, starting) and
	// provider capability or catalog changes are not.
	if key.activity() != s.persisted.activity() || queue {
		s.updatedAt = m.now()
	}
	if m.sessions[s.id] != s {
		// Not yet (or no longer) listed; Create publishes it once registered.
		return
	}
	m.noteEndLocked(s, before, after)
	if queue {
		m.broadcastLocked("queue", s.id, func(seq uint64) any {
			return queueEvent{Seq: seq, SessionID: s.id, Queue: s.queue.snapshot(), Paused: s.queue.paused}
		})
	}
	summary := m.summaryLocked(s)
	s.limit.shownWaiting = summary.Waiting
	m.broadcastLocked("session", "", func(seq uint64) any { return sessionEvent{Seq: seq, Session: summary} })
	m.noticeLocked(s, before, summary)
	m.childEndLocked(s, before, summary)
	if before.SubagentsRunning > 0 && summary.SubagentsRunning == 0 && summary.State == StateCompleted {
		// The subagents a completed turn waited for ended and no turn followed.
		// The queue waited for the answer (heldForAnswer).
		m.peerTurnEndLocked(s, agentapi.TurnCompleted)
		m.kickDrainLocked(s)
	}
	if before.Retry != nil && !busy(summary.State) && !s.triesAgain() {
		// The failed turn does not go on after all.
		m.peerTurnEndLocked(s, agentapi.TurnFailed)
	}
	if busy(before.State) && !busy(summary.State) {
		m.wakeCreatorLocked(s)
	}
	if durable || queue {
		if durable {
			s.persisted = key
		}
		m.dirty[s.id] = struct{}{}
		select {
		case m.wake <- struct{}{}:
		default:
		}
	} else if s.stage == StageActive && listMetadataChanged(before, after) {
		// A row can change without any Task activity, for example after
		// reading a provider report. Coalesce it with the next state save.
		m.dirty[s.id] = struct{}{}
		m.flushLaterLocked()
	}
	m.startWaitingLocked()
}

// lazyFlushDelay is also how long a failed save waits for its retry (noteSave).
// It bounds how long a model call's token counts wait in memory:
// the next flush writes them, or one this long after the first unsaved count.
// Model calls come too often to write the state and the token ledger for
// each; Shutdown's flush writes what is left.
var lazyFlushDelay = 30 * time.Second

// flushLaterLocked schedules a flush lazyFlushDelay after the first change
// since the last one it scheduled.
func (m *Manager) flushLaterLocked() {
	if m.lazyFlush {
		return
	}
	m.lazyFlush = true
	time.AfterFunc(lazyFlushDelay, func() {
		m.mu.Lock()
		m.lazyFlush = false
		m.mu.Unlock()
		select {
		case m.wake <- struct{}{}:
		default:
		}
	})
}

// persistCoalesce is how long a save waits for more changes to write with it.
var persistCoalesce = 50 * time.Millisecond

func (m *Manager) persistLoop() {
	failed := "" // the last flush's error, logged once
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.wake:
			// A burst of changes becomes one write; Shutdown flushes what is
			// left when the Manager stops meanwhile.
			select {
			case <-m.ctx.Done():
				return
			case <-time.After(persistCoalesce):
			}
			select {
			case <-m.wake:
			default:
			}
			err := m.flush()
			if err != nil && err.Error() != failed {
				log.Warn("persist web sessions failed", "error", err)
			}
			failed = ""
			if err != nil {
				failed = err.Error()
			}
		}
	}
}

type recordPatch struct {
	id, provider, name, convID string
	mode                       store.Mode
	updated                    time.Time
	web                        store.WebState
	// queue becomes web.Queue, and sent web.SentPrompt, outside mu; paused is
	// the queue's.
	queue  []QueuedPrompt
	sent   *sentPrompt
	paused bool
}

// flush writes the durable state of every dirty session, then the token
// ledger, and reports either failure.
func (m *Manager) flush() error {
	return errors.Join(m.flushParts())
}

// saveState is flush for a caller that answers on the sessions' save alone:
// a token ledger failure is logged, and the next flush writes it again.
func (m *Manager) saveState() error {
	err, ledgerErr := m.flushParts()
	if ledgerErr != nil {
		log.Warn("persist token usage failed", "error", ledgerErr)
	}
	return err
}

// keptRecords are the histories of the turns that a flush writes.
type keptRecords struct {
	todos   []keptTodos
	changes []keptTurnChanges
	plans   []keptPlanReviews
}

// appendKept appends each history to its own file, for a store of files.
func (m *Manager) appendKept(kept keptRecords) {
	for _, k := range kept.todos {
		m.appendTurnTodos(k)
	}
	for _, k := range kept.changes {
		m.appendTurnChanges(k)
	}
	for _, k := range kept.plans {
		m.appendPlanReviews(k)
	}
}

// writeKept writes the histories of the Threads in cfg, in its transaction.
func (m *Manager) writeKept(cfg *store.Config, records *store.Records, kept keptRecords) error {
	owns := func(s *webSession) bool {
		rec, ok := cfg.Sessions[store.Key(s.provider, s.id)]
		return ok && rec.ID == s.id && rec.Surface == store.SurfaceWeb
	}
	for _, k := range kept.todos {
		if owns(k.s) {
			if _, err := m.writeTurnTodos(records, k); err != nil {
				return err
			}
		}
	}
	for _, k := range kept.changes {
		if owns(k.s) {
			if _, err := m.writeTurnChanges(records, k); err != nil {
				return err
			}
		}
	}
	for _, k := range kept.plans {
		if owns(k.s) {
			if _, err := m.writePlanReviews(records, k); err != nil {
				return err
			}
		}
	}
	return nil
}

// finishKept takes the histories out of the queues in memory, which happens
// only once the whole transaction ended.
func (m *Manager) finishKept(kept keptRecords, failed bool) {
	for _, k := range kept.todos {
		m.finishTurnTodos(k, failed)
	}
	for _, k := range kept.changes {
		m.finishTurnChanges(k, failed)
	}
	for _, k := range kept.plans {
		m.finishPlanReviews(k, failed)
	}
}

// flushParts is flush with the sessions' and the token ledger's errors apart.
func (m *Manager) flushParts() (err, ledgerErr error) {
	m.persistMu.Lock()
	defer m.persistMu.Unlock()
	defer func() { m.noteSave(errors.Join(err, ledgerErr)) }()
	defer func() { ledgerErr = m.flushTokenLedger() }()
	m.mu.Lock()
	patches := make([]recordPatch, 0, len(m.dirty))
	var kept keptRecords
	for id := range m.dirty {
		s := m.sessions[id]
		if s == nil {
			continue
		}
		timings := store.CloneTurnTimings(s.turn.timings)
		if len(s.todos.unsaved) > 0 {
			kept.todos = append(kept.todos, keptTodos{s: s, records: slices.Clone(s.todos.unsaved), timings: timings, live: s.turn.activity.Todos})
		}
		if len(s.turn.unsavedChanges) > 0 {
			kept.changes = append(kept.changes, keptTurnChanges{s: s, records: cloneTurnChanges(s.turn.unsavedChanges), timings: timings})
		}
		if len(s.plan.unsaved) > 0 {
			kept.plans = append(kept.plans, keptPlanReviews{s: s, records: slices.Clone(s.plan.unsaved)})
		}
		key := s.key()
		ownerStop := s.stop.ownerSeq
		var commandResult json.RawMessage
		if key.commandResult != nil {
			commandResult, _ = json.Marshal(key.commandResult)
		}
		patches = append(patches, recordPatch{
			id: s.id, provider: s.provider, name: s.name, convID: s.convID, mode: s.mode, updated: s.updatedAt, queue: s.savedQueue(), sent: s.savedSentPrompt(), paused: s.queue.paused && !s.opensLater(),
			web: store.WebState{
				Turn: key.turn, TurnTimings: timings, RequestID: key.reqID, RequestStatus: key.reqStatus, RequestError: key.reqError, CommandResult: commandResult, CommandSubmissions: json.RawMessage(key.commandLedger), UpdatedAt: s.updatedAt, OwnerAt: key.ownerAt, Detail: s.detail,
				ProjectID: key.projectID, Model: key.model, Effort: key.effort, ContextSize: key.contextSize, Agent: key.agent, OutputStyle: key.style, Skills: keySkills(key.skills), Title: key.title,
				Stage: key.stage, SettledAt: key.settledAt, SettledBy: key.settledBy, ArchivedAt: key.archivedAt, TerminalSession: s.origin.terminalID, Imported: s.origin.imported,
				CreateRequest: s.origin.createRequest, SpawnedBy: s.origin.spawnedBy, ThreadGroup: s.group, ModeInherited: key.modeInherited, ExecutionMode: s.execution.lastMode, LeaveAutopilot: s.execution.leaveAutopilot, WakeCreator: s.family.wakeCreator, RoutineID: s.origin.routineID, AutoInvestigation: s.origin.autoInvestigation, Pinned: s.pinned, NoSettleSuggestion: s.settle.off, RerunOf: s.origin.rerunOf, Fork: s.origin.fork, Rewind: s.rewind.Clone(), Outcome: s.assist.outcome, Suggestions: s.assist.suggestions, SettleVerdict: s.settle.verdict, UnseenEnd: s.unseenEnd, InterruptedAt: s.resume.interruptedAt, ResumeTurn: s.savedResumeTurn(), RunningWork: savedWork(cmp.Or(key.work, s.resume.stoppedWork), s.updatedAt), Reasked: s.asks.reasked, Tagged: slices.Clone(s.peers.tagged),
				StopReason: key.stopReason, OwnerStop: &ownerStop, FailureKind: string(key.failKind), Retry: key.retry, NativeChanges: s.files.native, Place: s.folder.clonedPlace(), Budget: budgetRecord(key.budget), Handoff: handoffRecord(key.handoff), Context: (*store.WebContext)(s.usage.context),
				ChildNotes: slices.Clone(s.family.childNotes), CILoop: cloneCILoop(s.loops.ci), GateRounds: s.loops.gateRounds, Retries: s.retry.count, Review: cloneReviewLoop(s.loops.review), Ship: cloneShip(s.ship.current), ShipReview: cloneShipReview(s.ship.review), ChildThreads: cloneChildThreads(s.family.childThreads), SteeredPeers: slices.Clone(s.peers.steeredItems),
				MemoryNotes: slices.Clone(s.memory.notes), SubagentLabels: maps.Clone(s.subagents.labels), SubagentModes: maps.Clone(s.subagents.modes), NativePaths: s.files.nativePathsRecord(), SentMessages: slices.Clone(s.peers.outbox), EndOwed: s.savedEndOwed(),
				Issue: s.origin.issue, StartAfter: s.limit.startAfter, ListCache: s.savedListCache(),
			},
		})
		if s.ship.click != nil {
			s.ship.click.record(s, &patches[len(patches)-1].web)
		}
	}
	m.dirty = map[string]struct{}{}
	writeDeclined := m.declinedDirty
	var declined map[string]store.WebMessagePair
	if writeDeclined && len(m.declined) > 0 {
		declined = maps.Clone(m.declined)
	}
	m.declinedDirty = false
	m.mu.Unlock()
	if len(patches) == 0 && !writeDeclined {
		return nil, nil
	}
	// These cannot fail to encode (TestSavedPartsAlwaysEncode).
	for i := range patches {
		if len(patches[i].queue) > 0 {
			patches[i].web.Queue, _ = json.Marshal(patches[i].queue)
		}
		if patches[i].sent != nil {
			patches[i].web.SentPrompt, _ = json.Marshal(patches[i].sent)
		}
		if !patches[i].paused && (len(patches[i].queue) > 0 || patches[i].sent != nil) {
			patches[i].web.QueueOpenAt = patches[i].updated
		}
	}
	if m.store.Records() == nil {
		m.appendKept(kept)
	}
	var keys []string
	if !writeDeclined {
		keys = make([]string, len(patches))
		for i, p := range patches {
			keys[i] = store.Key(p.provider, p.id)
		}
	}
	err = m.store.UpdateSessions(keys, func(cfg *store.Config, records *store.Records) error {
		for _, p := range patches {
			key := store.Key(p.provider, p.id)
			rec, ok := cfg.Sessions[key]
			// Never recreate a record removed behind the service's back, and
			// never touch a record this surface does not own.
			if !ok || rec.ID != p.id || rec.Surface != store.SurfaceWeb {
				continue
			}
			rec.Name = p.name
			rec.Mode = p.mode
			rec.ProviderSessionID = p.convID
			rec.LastSeenAt = p.updated
			// Update in place: fields a newer uam wrote must survive.
			web := store.WebState{}
			if rec.Web != nil {
				web = *rec.Web
			}
			// A queued turn snapshot must never overwrite a newer owner grant or revocation.
			p.web.Directories = web.Directories
			web.Update(p.web)
			rec.Web = &web
			cfg.Sessions[key] = rec
		}
		if writeDeclined {
			cfg.WebMessagePairs = declined
		}
		if records != nil {
			return m.writeKept(cfg, records, kept)
		}
		return nil
	})
	if m.store.Records() != nil {
		m.finishKept(kept, err != nil)
	}
	if err != nil {
		// Retry with the next change, or later (noteSave), rather than spinning
		// on a store that refuses writes (for example a read-only newer schema).
		m.mu.Lock()
		for _, p := range patches {
			m.dirty[p.id] = struct{}{}
		}
		m.declinedDirty = m.declinedDirty || writeDeclined
		m.mu.Unlock()
		return err, nil
	}
	return nil, nil
}

// noteSave keeps the latest flush's failure, or clears it, and tells the
// browsers when that changes: a failed save is retried with the next change or
// after lazyFlushDelay, as the disk may have space again with no change after
// it, and until one succeeds the owner's latest changes are not on disk. A
// state file set aside stays reported until a restart, even when nothing was
// written.
func (m *Manager) noteSave(err error) {
	retry := err != nil
	if err == nil {
		err = m.store.SetAside()
	}
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if retry && !m.closed {
		m.flushLaterLocked()
	}
	if msg == m.saveError {
		return
	}
	m.saveError = msg
	m.broadcastLocked("save_status", "", func(seq uint64) any { return saveStatusEvent{Seq: seq, SaveError: msg} })
}
