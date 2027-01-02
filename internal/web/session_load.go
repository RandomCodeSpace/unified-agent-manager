package web

import (
	"cmp"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// lacksProject reports whether a web record has no stored Project: no
// project_id, or one naming a Project that is not in web_projects (written
// by a run whose migration could not be saved). One this version cannot use
// is there: its Threads wait for the version that can.
func lacksProject(cfg *store.Config, rec store.SessionRecord) bool {
	if rec.Surface != store.SurfaceWeb || rec.ID == "" || rec.Workdir == "" {
		return false
	}
	if rec.Web == nil || rec.Web.ProjectID == "" {
		return true
	}
	_, ok := cfg.WebProjects[rec.Web.ProjectID]
	return !ok && !cfg.HasUnreadable(rec.Web.ProjectID, "web_projects")
}

// needsProject reports whether a web record still lacks a Project.
func needsProject(cfg store.Config) bool {
	for _, rec := range cfg.Sessions {
		if lacksProject(&cfg, rec) {
			return true
		}
	}
	return false
}

// assignProjects gives every web record that lacks a Project the Project for
// its workdir, creating one named after the directory when needed. Only such
// records are touched, so running it again changes nothing. A removed
// Project does not come back: removing it deleted its Tasks in the same
// update. The directory need not exist any more. A record in a folder of No
// Project's root goes to No Project, never to a Project of its own.
func assignProjects(cfg *store.Config, now time.Time) error {
	byDir := map[string]string{}
	scratchID, scratchDir := "", ""
	for id, p := range cfg.WebProjects {
		byDir[p.Dir] = id
		if p.Scratch {
			scratchID, scratchDir = id, p.Dir
		}
	}
	for key, rec := range cfg.Sessions {
		if !lacksProject(cfg, rec) {
			continue
		}
		id, ok := byDir[rec.Workdir]
		if !ok && scratchID != "" && filepath.Dir(rec.Workdir) == scratchDir {
			id, ok = scratchID, true
		}
		if !ok {
			var err error
			if id, err = newUUID(); err != nil {
				return fmt.Errorf("generate project id: %w", err)
			}
			if cfg.WebProjects == nil {
				cfg.WebProjects = map[string]store.WebProject{}
			}
			cfg.WebProjects[id] = store.WebProject{ID: id, Name: loadedName("", rec.Workdir), Dir: rec.Workdir, CreatedAt: now}
			byDir[rec.Workdir] = id
		}
		web := store.WebState{}
		if rec.Web != nil {
			web = *rec.Web
		}
		web.ProjectID = id
		rec.Web = &web
		cfg.Sessions[key] = rec
	}
	return nil
}

// loadedName is a stored Project name made safe to show, or the directory's
// base name when it has none.
func loadedName(name, dir string) string {
	if clean, err := cleanName(name, filepath.Base(dir)); err == nil {
		return clean
	}
	return clipRunes(displaytext.Sanitize(dir), maxNameRunes)
}

// loadSaved reads the saved part of s's record named key into v. The Thread
// loads without a part that this version cannot read; the log names it.
func (s *webSession) loadSaved(key string, saved json.RawMessage, v any) {
	if len(saved) == 0 {
		return
	}
	if err := json.Unmarshal(saved, v); err != nil {
		log.Warn("saved part of a web session not read", "thread", s.id, "part", key, "error", err)
	}
}

func sessionFromRecord(rec store.SessionRecord) *webSession {
	s := newSession(rec.ID, rec.Agent, rec.Name, rec.Workdir, rec.ProviderSessionID, rec.CreatedAt)
	s.updatedAt, s.ownerAt = rec.LastSeenAt, time.Time{}
	if rec.Mode == store.ModeYolo || rec.Mode == store.ModeAssisted {
		s.mode = rec.Mode
	}
	if web := rec.Web; web != nil {
		s.turn.timings = store.CloneTurnTimings(web.TurnTimings)
		if len(s.turn.timings) > maxTurnTimings {
			s.turn.timings = s.turn.timings[len(s.turn.timings)-maxTurnTimings:]
		}
		for i := range s.turn.timings {
			if s.turn.timings[i].State == StateWorking {
				s.turn.timings[i].State = "unknown"
			}
		}
		s.loadSaved("command_submissions", web.CommandSubmissions, &s.sends.ledger)
		s.sends.savedLedger = string(web.CommandSubmissions)
		if knownStates[web.Turn] {
			s.base = web.Turn
		}
		s.detail, s.stop.code = web.Detail, web.StopReason
		switch {
		case web.OwnerStop != nil:
			s.stop.ownerSeq = *web.OwnerStop
		case s.base == StateCancelled && s.stop.code == stopOwner:
			// Saved before the field existed: the state is all there is.
			s.stop.ownerSeq = 1
		}
		s.stop.seq = s.stop.ownerSeq
		if web.FailureKind != "" && s.base == StateFailed {
			s.failKind = agentapi.ErrorKindOf(web.FailureKind)
		}
		s.loops.gateRounds, s.retry.count = max(0, web.GateRounds), max(0, web.Retries)
		if s.retry.pending = loadedRetry(web.Retry, s.base, s.failKind); s.retry.pending != nil {
			s.retry.count = s.retry.pending.Attempt - 1
			s.family.turnRan = true // the failed turn has not ended (childEndLocked)
		}
		s.projectID, s.model, s.title = web.ProjectID, web.Model, cleanTitle(web.Title)
		s.origin.terminalID = web.TerminalSession
		s.origin.imported = web.Imported
		s.files.native = web.NativeChanges
		s.origin.createRequest = web.CreateRequest
		s.origin.spawnedBy, s.family.wakeCreator = web.SpawnedBy, web.WakeCreator
		s.origin.autoInvestigation = web.AutoInvestigation
		s.modeChange.inherited = web.ModeInherited && s.origin.spawnedBy != "" && s.mode == store.ModeYolo
		s.execution.lastMode, s.execution.leaveAutopilot = web.ExecutionMode, web.LeaveAutopilot
		s.peers.steeredItems = slices.Clone(web.SteeredPeers[max(0, len(web.SteeredPeers)-maxItems):])
		s.family.childNotes = loadChildNotes(web.ChildNotes)
		s.loops.ci = cloneCILoop(web.CILoop)
		s.loops.review = cloneReviewLoop(web.Review)
		s.ship.current, s.ship.review = cloneShip(web.Ship), cloneShipReview(web.ShipReview)
		s.stayQuiet()
		s.family.childThreads = cloneChildThreads(web.ChildThreads[max(0, len(web.ChildThreads)-maxChildThreads):])
		s.origin.routineID, s.pinned, s.settle.off = web.RoutineID, web.Pinned, web.NoSettleSuggestion
		s.origin.issue = loadIssue(web.Issue)
		s.origin.rerunOf, s.assist.outcome, s.assist.suggestions = web.RerunOf, clipRunes(displaytext.Sanitize(web.Outcome), maxOutcomeRunes), loadSuggestions(web.Suggestions)
		s.settle.verdict = loadSettleVerdict(web.SettleVerdict)
		s.origin.fork = web.Fork
		s.rewind = loadedRewind(web.Rewind)
		s.memory.rewound = rereadOwed(s.rewind)
		s.unseenEnd, s.resume.interruptedAt, s.asks.reasked, s.peers.tagged = web.UnseenEnd, web.InterruptedAt, web.Reasked, web.Tagged
		s.effort, s.contextSize = web.Effort, cmp.Or(web.ContextSize, "default")
		if web.Context != nil && web.Context.Limit > 0 && web.Context.Used >= 0 {
			usage := agentapi.Context(*web.Context)
			s.usage.context = &usage
		}
		s.directories = web.Directories
		s.agent, s.style, s.skills.choice = web.Agent, web.OutputStyle, web.Skills
		if web.Budget != nil {
			s.budget.limit = *web.Budget
		}
		s.budget.handoff = web.Handoff
		s.memory.notes = loadMemoryNotes(web.MemoryNotes)
		s.subagents.labels, s.subagents.modes = loadSubagentLabels(web.SubagentLabels), loadSubagentModes(web.SubagentModes)
		s.peers.outbox, s.family.endOwed = keptSent(slices.Clone(web.SentMessages)), web.EndOwed
		if s.family.endOwed && s.base == StateInterrupted {
			// It is the end of the cut turn (savedEndOwed), which comes only if
			// this start does not continue it (loadThreadLocked).
			s.family.endOwed, s.family.turnRan = false, true
		}
		if web.NativePaths != nil {
			s.files.nativePaths, s.files.nativePathsAt = web.NativePaths.Paths, web.NativePaths.At
		}
		// An unknown stage loads as active, as an unknown turn state is ignored.
		if web.Stage == StageSettled || web.Stage == StageArchived {
			s.stage, s.settle.at, s.archivedAt = web.Stage, web.SettledAt, web.ArchivedAt
			if web.SettledBy == settledByAuto || web.SettledBy == settledByMerged || web.SettledBy == settledByReviewed {
				s.settle.by = web.SettledBy
			}
		}
		if !web.UpdatedAt.IsZero() {
			s.updatedAt = web.UpdatedAt
		}
		s.ownerAt = web.OwnerAt
		s.loadListMetadata(web)
		if s.stage == StageActive {
			// Nothing is sent again without the owner seeing it: the queue
			// waits, paused, until they resume or clear it. What waited to
			// start keeps its place in the line, and what a Ship queued goes on:
			// the owner's click asked for it.
			s.queue.prompts = loadedQueue(web.Queue, s.shipping())
			s.queue.paused = slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !q.Waits }) && !s.shipQueued()
			for i := range s.queue.prompts {
				if s.queue.prompts[i].Waits {
					s.queue.prompts[i].stopMark = s.stop.seq // no Stop held it
				}
			}
			s.limit.startAfter = web.StartAfter
			// The first message still waits: its words are the title until a
			// model gives one.
			s.titles.fallback = s.title != "" && len(s.turn.timings) == 0 && len(s.queue.prompts) > 0 && s.queue.prompts[0].Waits
			s.sends.unconfirmed = loadedSentPrompt(web)
		}
		if web.RequestID != "" {
			sub := Submission{RequestID: web.RequestID, Status: web.RequestStatus, Error: web.RequestError, Time: web.UpdatedAt}
			if len(web.CommandResult) > 0 {
				s.loadSaved("command_result", web.CommandResult, &sub.CommandResult)
			}
			s.sends.submissions = []Submission{sub}
			s.sends.last = &sub
		}
		for _, q := range s.queue.prompts {
			// It is still to be sent, whatever was saved of its request: one
			// given to a turn that uam's end cut was accepted then (savedQueue).
			s.sends.forgetLocked(q.RequestID)
		}
	}
	if s.updatedAt.IsZero() {
		s.updatedAt = s.createdAt
	}
	if s.ownerAt.IsZero() { // of a version that did not keep it
		s.ownerAt = s.updatedAt
	}
	return s
}
