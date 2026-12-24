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
		log.Warn("saved part of a web session not read", "session", s.id, "part", key, "error", err)
	}
}

func sessionFromRecord(rec store.SessionRecord) *webSession {
	s := newSession(rec.ID, rec.Agent, rec.Name, rec.Workdir, rec.ProviderSessionID, rec.CreatedAt)
	s.updatedAt = rec.LastSeenAt
	if rec.Mode == store.ModeYolo || rec.Mode == store.ModeAssisted {
		s.mode = rec.Mode
	}
	if web := rec.Web; web != nil {
		s.turnTimings = store.CloneTurnTimings(web.TurnTimings)
		if len(s.turnTimings) > maxTurnTimings {
			s.turnTimings = s.turnTimings[len(s.turnTimings)-maxTurnTimings:]
		}
		for i := range s.turnTimings {
			if s.turnTimings[i].State == StateWorking {
				s.turnTimings[i].State = "unknown"
			}
		}
		s.loadSaved("command_submissions", web.CommandSubmissions, &s.commandSubmissions)
		s.commandLedger = string(web.CommandSubmissions)
		if knownStates[web.Turn] {
			s.base = web.Turn
		}
		s.detail, s.stopCode = web.Detail, web.StopReason
		switch {
		case web.OwnerStop != nil:
			s.ownerStop = *web.OwnerStop
		case s.base == StateCancelled && s.stopCode == stopOwner:
			// Saved before the field existed: the state is all there is.
			s.ownerStop = 1
		}
		s.stopSeq = s.ownerStop
		if web.FailureKind != "" && s.base == StateFailed {
			s.failKind = agentapi.ErrorKindOf(web.FailureKind)
		}
		s.gateRounds, s.retries = max(0, web.GateRounds), max(0, web.Retries)
		if s.retry = loadedRetry(web.Retry, s.base, s.failKind); s.retry != nil {
			s.retries = s.retry.Attempt - 1
			s.turnRan = true // the failed turn has not ended (childEndLocked)
		}
		s.projectID, s.model, s.title = web.ProjectID, web.Model, cleanTitle(web.Title)
		s.terminalID = web.TerminalSession
		s.imported = web.Imported
		s.nativeChanges = web.NativeChanges
		s.createReq = web.CreateRequest
		s.spawnedBy, s.wakeCreator = web.SpawnedBy, web.WakeCreator
		s.autoInvestigation = web.AutoInvestigation
		s.modeInherited = web.ModeInherited && s.spawnedBy != "" && s.mode == store.ModeYolo
		s.executionMode, s.leaveAutopilot = web.ExecutionMode, web.LeaveAutopilot
		s.steeredPeers = slices.Clone(web.SteeredPeers[max(0, len(web.SteeredPeers)-maxItems):])
		s.childNotes = loadChildNotes(web.ChildNotes)
		s.ciLoop = cloneCILoop(web.CILoop)
		s.review = cloneReviewLoop(web.Review)
		s.ship, s.shipReview = cloneShip(web.Ship), cloneShipReview(web.ShipReview)
		s.stayQuiet()
		s.childThreads = cloneChildThreads(web.ChildThreads[max(0, len(web.ChildThreads)-maxChildThreads):])
		s.routineID, s.pinned, s.noSettle = web.RoutineID, web.Pinned, web.NoSettleSuggestion
		s.issue = loadIssue(web.Issue)
		s.rerunOf, s.outcome, s.suggestions = web.RerunOf, clipRunes(displaytext.Sanitize(web.Outcome), maxOutcomeRunes), loadSuggestions(web.Suggestions)
		s.settleVerdict = loadSettleVerdict(web.SettleVerdict)
		s.fork = web.Fork
		s.rewind = loadedRewind(web.Rewind)
		s.unseenEnd, s.interruptedAt, s.reasked, s.peerLed = web.UnseenEnd, web.InterruptedAt, web.Reasked, web.PeerLed
		s.effort, s.contextSize = web.Effort, cmp.Or(web.ContextSize, "default")
		if web.Context != nil && web.Context.Limit > 0 && web.Context.Used >= 0 {
			usage := agentapi.Context(*web.Context)
			s.context = &usage
		}
		s.directories = web.Directories
		s.agent, s.style, s.skillChoice = web.Agent, web.OutputStyle, web.Skills
		if web.Budget != nil {
			s.budget = *web.Budget
		}
		s.handoff = web.Handoff
		s.memoryNotes = loadMemoryNotes(web.MemoryNotes)
		s.subagentLabels = loadSubagentLabels(web.SubagentLabels)
		s.outbox, s.endOwed = keptSent(slices.Clone(web.SentMessages)), web.EndOwed
		if web.NativePaths != nil {
			s.nativePaths, s.nativePathsAt = web.NativePaths.Paths, web.NativePaths.At
		}
		// An unknown stage loads as active, as an unknown turn state is ignored.
		if web.Stage == StageSettled || web.Stage == StageArchived {
			s.stage, s.settledAt, s.archivedAt = web.Stage, web.SettledAt, web.ArchivedAt
			if web.SettledBy == settledByAuto || web.SettledBy == settledByMerged || web.SettledBy == settledByReviewed {
				s.settledBy = web.SettledBy
			}
		}
		if !web.UpdatedAt.IsZero() {
			s.updatedAt = web.UpdatedAt
		}
		if s.stage == StageActive {
			// Nothing is sent again without the owner seeing it: the queue
			// waits, paused, until they resume or clear it. What waited to
			// start keeps its place in the line, and what a Ship queued goes on:
			// the owner's click asked for it.
			s.queue = loadedQueue(web.Queue, s.shipping())
			s.queuePaused = slices.ContainsFunc(s.queue, func(q QueuedPrompt) bool { return !q.Waits }) && !s.shipQueued()
			for i := range s.queue {
				if s.queue[i].Waits {
					s.queue[i].stopMark = s.stopSeq // no Stop held it
				}
			}
			s.startAfter = web.StartAfter
			// The first message still waits: its words are the title until a
			// model gives one.
			s.titleFallback = s.title != "" && len(s.turnTimings) == 0 && len(s.queue) > 0 && s.queue[0].Waits
			s.unconfirmed = loadedSentPrompt(web)
		}
		if web.RequestID != "" {
			sub := Submission{RequestID: web.RequestID, Status: web.RequestStatus, Error: web.RequestError, Time: web.UpdatedAt}
			if len(web.CommandResult) > 0 {
				s.loadSaved("command_result", web.CommandResult, &sub.CommandResult)
			}
			s.submissions = []Submission{sub}
			s.last = &sub
		}
		for _, q := range s.queue {
			// It is still to be sent, whatever was saved of its request: one
			// given to a turn that uam's end cut was accepted then (savedQueue).
			s.forgetRequestLocked(q.RequestID)
		}
	}
	if s.updatedAt.IsZero() {
		s.updatedAt = s.createdAt
	}
	return s
}
