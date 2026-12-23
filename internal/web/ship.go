package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Ship (docs/guide/git-and-gitlab.md "Ship") takes one Thread's work to a
// merged pull or merge request on the owner's one click. The agent gets one
// message: commit, push, open the request. Then the failed-pipeline loop
// (ci_loop.go) and the review loop (review_loop.go) follow the request for
// this Thread, whatever Settings says, and fixed steps do the rest: bring the
// branch up to date with its base, merge, fetch the base, settle. A conflict,
// and a branch that is out of step with the host's copy, go to the agent as a
// round, within maxCIRounds. uam never approves, never resolves a discussion
// and never force-pushes. Settings › ship offers it; a running Ship goes on
// when that is turned off.
//
// The state is kept with the Thread (store.WebShip), so a restart goes on
// with it. The owner's Stop and a reached budget hold it, as they hold every
// round (idleBlockedLocked).

// The states of a Ship.
const (
	shipOpening  = "opening"
	shipChecks   = "checks"
	shipFixing   = "fixing"
	shipConflict = "conflict"
	shipWaiting  = "waiting"
	shipReady    = "ready" // the owner chose not to merge
	shipMerging  = "merging"
	shipMerged   = "merged"
	shipNeedsYou = "needs_you"
)

// What a waiting Ship waits for on the host. shipDiscussions is also the
// reason of a fixing Ship whose round sent review comments.
const (
	shipApproval    = "approval"
	shipDraft       = "draft"
	shipDiscussions = "discussions"
	shipPolicy      = "policy"
)

const (
	// shipGrace is how long a new head may have no checks, or a rule that
	// blocks it, before that counts; how long the host has to update a branch
	// it was asked to; and how long until a refused merge is tried again.
	shipGrace = 2 * time.Minute
	// shipMergeTries bounds the merges of one head, and shipMergeWait is how
	// long the host may take over one it accepted.
	shipMergeTries = 2
	shipMergeWait  = 30 * time.Minute
	// shipOpenWait is how long after its turn the host may take to list the
	// request the agent opened.
	shipOpenWait = 30 * time.Second
	// shipReadTries is how many reads in a row may fail before the owner is
	// told.
	shipReadTries = 5
)

// ShipView is a Thread's Ship as a browser shows it.
type ShipView struct {
	// State is opening, checks, fixing, conflict, waiting, ready, merging,
	// merged or needs_you; Reason says what a waiting one (approval, draft,
	// discussions or policy) or one that needs the owner waits for.
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
	// Round of Of is the round a fixing or conflict Ship is in.
	Round int `json:"round,omitempty"`
	Of    int `json:"of,omitempty"`
	// Held is "stopped" or "budget" while the owner's Stop or the Thread's
	// budget holds the Ship.
	Held string `json:"held,omitempty"`
	// Ref ("merge request !5") and URL name the request once it is open.
	Ref   string `json:"ref,omitempty"`
	URL   string `json:"url,omitempty"`
	Base  string `json:"base"`
	Merge bool   `json:"merge,omitempty"`
}

func cloneShip(s *store.WebShip) *store.WebShip {
	if s == nil {
		return nil
	}
	c := *s
	c.Updated = slices.Clone(s.Updated)
	return &c
}

// shipping reports whether a Ship of s still runs. The caller holds mu.
func (s *webSession) shipping() bool { return s.ship != nil && s.ship.State != shipMerged }

// shipQueued reports whether s's queue holds its running Ship's message alone.
func (s *webSession) shipQueued() bool {
	return s.shipping() && len(s.queue) == 1 && s.queue[0].RequestID == s.ship.Prompt
}

// shipViewLocked is s's Ship for its summary. The caller holds mu.
func (s *webSession) shipViewLocked() ShipView {
	w := s.ship
	if w == nil {
		return ShipView{}
	}
	v := ShipView{State: w.State, Reason: w.Reason, Ref: w.Ref, URL: w.URL, Base: w.Base, Merge: w.Merge}
	if w.State == shipNeedsYou && busy(s.state()) {
		// A turn of the owner's works on it.
		v.State, v.Reason = shipFixing, ""
	} else if (w.State == shipFixing || w.State == shipConflict) && s.ciLoop != nil {
		v.Round, v.Of = s.ciLoop.Rounds, maxCIRounds
	}
	switch {
	case !s.shipping():
	case s.budget.Reached:
		v.Held = "budget"
	case s.state() == StateCancelled || s.ownerStop != 0:
		v.Held = "stopped"
	}
	return v
}

// needsYou reports whether v waits for the owner.
func (v ShipView) needsYou() bool { return v.State == shipNeedsYou && v.Held == "" }

// shipBaseLocked is the branch a Ship of s merges into, "" when s cannot
// ship: the switch is off, it is not active, has no branch of its own, or its
// branch is merged by the Thread that started it. The caller holds mu.
func (m *Manager) shipBaseLocked(s *webSession) string {
	p := m.projects[s.projectID]
	if !m.settings.Ship || p == nil || s.stage != StageActive || s.branch == "" || s.branch == p.DefaultBranch {
		return ""
	}
	if branch, _ := m.mergesIntoCreatorLocked(s); branch != "" {
		return ""
	}
	base := p.DefaultBranch
	if s.place != nil && !s.place.Existing && s.place.Base != "" {
		base = strings.TrimPrefix(s.place.Base, "origin/")
	}
	if base == s.branch {
		return ""
	}
	return base
}

var errShipOff = newError(http.StatusConflict, "Turn on Ship under Settings › Threads › Pipelines & reviews first")

// Ship starts a Ship of the Thread id: merge is false to open the request
// only. When a request into the base is open already and has all of the
// branch's work, the agent is not asked for anything.
func (m *Manager) Ship(ctx context.Context, id string, merge bool) (SessionSummary, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	if err = s.readOnlyLocked(); err == nil && !m.settings.Ship {
		err = errShipOff
	}
	base, branch, dir, working := m.shipBaseLocked(s), s.branch, s.workdir, busy(s.state())
	m.mu.Unlock()
	if err != nil {
		return SessionSummary{}, err
	}
	if base == "" {
		return SessionSummary{}, newError(http.StatusConflict, "this thread has no branch of its own to ship")
	}
	repo, reason, err := openRepo(ctx, dir)
	if err != nil {
		return SessionSummary{}, err
	}
	if repo == nil {
		return SessionSummary{}, newError(http.StatusConflict, "%s", reason)
	}
	git := gitAnswer(ctx, repo)
	if head, _ := git("symbolic-ref", "--quiet", "--short", "HEAD"); head != branch {
		return SessionSummary{}, newError(http.StatusConflict, "this folder is not on %s any more; try again", branch)
	}
	remote, _ := git("remote", "get-url", "origin")
	host, _, ok := parseRemote(remote)
	if !ok {
		return SessionSummary{}, newError(http.StatusConflict, "%s", errNoHost)
	}
	if !refExists(ctx, repo, "refs/remotes/origin/"+base+"^{commit}") {
		return SessionSummary{}, newError(http.StatusConflict, "origin has no branch %s to merge into; push it first", base)
	}
	ship := &store.WebShip{StartedAt: m.now(), Merge: merge, Branch: branch, Base: base, State: shipOpening}
	entries, truncated, err := repo.status(ctx)
	if saved := err == nil && !truncated && len(entries) == 0; saved && !working {
		if n, code := git("rev-list", "--count", "refs/remotes/origin/"+base+"..HEAD"); code == 0 && n == "0" {
			return SessionSummary{}, newError(http.StatusConflict, "this thread has no work to ship yet")
		}
		head, _ := git("rev-parse", "HEAD")
		if req, err := m.findRequest(ctx, dir, branch, false); err == nil && req != nil && req.head == head && req.base == base {
			ship.State = shipChecks
		}
	}
	if ship.State == shipOpening {
		if ship.Prompt, err = newUUID(); err != nil {
			return SessionSummary{}, err
		}
	}

	m.mu.Lock()
	if s.shipping() {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "this thread is being shipped already")
	}
	if ship.Prompt == "" && s.budget.Reached {
		m.mu.Unlock()
		return SessionSummary{}, errBudgetReached
	}
	before := m.summaryLocked(s)
	last, loop, review := s.ship, s.ciLoop, cloneReviewLoop(s.review)
	// The click starts anew: what an earlier round gave up on is tried again.
	s.ship, s.ciLoop, s.shipErrs = ship, nil, 0
	if s.review != nil {
		s.review.MergeTried = ""
	}
	if ship.Prompt == "" {
		// The owner's click lifts their Stop, as their message would.
		m.releaseStopLocked(s)
		if s.state() == StateCancelled {
			s.setBase(StateCompleted, "")
		}
	}
	m.persistLocked(s)
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.ciForget(dir)
	if ship.Prompt != "" {
		request := "merge request"
		if host == "github.com" {
			request = "pull request"
		}
		sub, err := m.Submit(id, PromptRequest{Text: shipPrompt(request, branch, base, merge), RequestID: ship.Prompt, Mode: ModeQueue})
		if err == nil && sub.Status != SubmissionAccepted && sub.Status != SubmissionQueued && sub.Status != SubmissionUncertain {
			err = newError(http.StatusConflict, "the thread did not take the message: %s", sub.Error)
		}
		if err != nil {
			m.mu.Lock()
			defer m.mu.Unlock()
			if s.ship == ship {
				before := m.summaryLocked(s)
				s.ship, s.ciLoop, s.review = last, loop, review
				m.persistLocked(s)
				m.changedLocked(s, before)
			}
			return SessionSummary{}, err
		}
	}
	m.count("ships")
	log.Info("ship started", "session", id, "branch", branch, "base", base, "merge", merge, "asked", ship.Prompt != "")
	m.wakeShips()
	return m.Summary(id)
}

// shipPrompt asks the agent to open the request. The Thread's place note
// (placeInstructionsLocked) and git rules say how.
func shipPrompt(request, branch, base string, merge bool) string {
	then := "uam watches its checks and merges it once they pass, so do not merge it yourself"
	if !merge {
		then = "uam watches its checks; do not merge it"
	}
	return fmt.Sprintf("Ship this work. Commit everything that belongs to it, and nothing else. Push it with `%s`, never with force. Open a %s into %s unless one is open. Follow the git rules and the uam place note. Then stop: %s. If you cannot finish, say why in one line.",
		shipPush(branch), request, base, then)
}

// shipPush is the push a Ship asks for: it names the branch, as shipAllows
// wants, because a shell can stand in another repository.
func shipPush(branch string) string { return "git push -u origin " + branch }

// StopShip ends the Thread's Ship. What the agent or the host does already
// goes on; nothing more is started for it.
func (m *Manager) StopShip(id string) (SessionSummary, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.ship != nil {
		before := m.summaryLocked(s)
		m.dropShipLocked(s)
		m.changedLocked(s, before)
	}
	return m.summaryLocked(s), nil
}

// dropShipLocked forgets s's Ship, with the messages it still has queued.
// The caller holds mu and publishes the change.
func (m *Manager) dropShipLocked(s *webSession) {
	if s.shipping() {
		n := len(s.queue)
		s.queue = slices.DeleteFunc(s.queue, func(q QueuedPrompt) bool {
			return q.RequestID == s.ship.Prompt || strings.HasPrefix(q.RequestID, ciRequestPrefix)
		})
		if len(s.queue) != n {
			s.queueChanged = true
			s.queuePaused = s.queuePaused && len(s.queue) > 0
		}
	}
	s.ship = nil
	m.persistLocked(s)
}

// wakeShips has githubLoop read the running Ships now.
func (m *Manager) wakeShips() {
	select {
	case m.review.wake <- struct{}{}:
	default:
	}
}

// shipPass reads the request of each idle Thread with a running Ship.
func (m *Manager) shipPass(ctx context.Context) {
	m.reviewThreads(ctx, (*webSession).shipping)
}

// shipMoves reports whether s's Ship waits for no person, so it is worth a
// read every minute; reviewPass reads the others. The caller holds mu.
func (s *webSession) shipMoves() bool {
	return s.shipping() && !slices.Contains([]string{shipWaiting, shipReady, shipNeedsYou}, s.ship.State)
}

// shipOf is a copy of the running Ship of the Thread id, or nil.
func (m *Manager) shipOf(id string) *store.WebShip {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil && s.shipping() {
		return cloneShip(s.ship)
	}
	return nil
}

// updateShip changes the Ship was is a copy of, and was with it, while it
// still runs and its Thread may be acted on. It reports whether it did.
func (m *Manager) updateShip(id string, was *store.WebShip, change func(*store.WebShip)) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.StartedAt.Equal(was.StartedAt) || idleBlockedLocked(s) != "" {
		return false
	}
	before, old := m.summaryLocked(s), cloneShip(s.ship)
	change(s.ship)
	*was = *cloneShip(s.ship)
	if !reflect.DeepEqual(old, s.ship) {
		m.persistLocked(s)
		m.changedLocked(s, before)
	}
	return true
}

func (m *Manager) shipTo(id string, ship *store.WebShip, state, reason string) {
	m.updateShip(id, ship, func(w *store.WebShip) { w.State, w.Reason = state, reason })
}

func (m *Manager) shipNeedsYou(id string, ship *store.WebShip, reason string) {
	m.shipTo(id, ship, shipNeedsYou, clipRunes(displaytext.Sanitize(reason), maxDetailRunes))
}

// shipRead counts the reads that failed in a row; at shipReadTries the owner
// is told why nothing moves.
func (m *Manager) shipRead(id string, ship *store.WebShip, err error) {
	m.mu.Lock()
	s := m.sessions[id]
	failed := 0
	if s != nil {
		if s.shipErrs++; err == nil {
			s.shipErrs = 0
		}
		failed = s.shipErrs
	}
	m.mu.Unlock()
	if err == nil {
		return
	}
	log.Debug("ship: request not read", "session", id, "error", err)
	if failed >= shipReadTries {
		m.shipNeedsYou(id, ship, "the request could not be read: "+shortError(err))
	}
}

// shipPlace is where a Ship's request is: the Thread's folder and the
// repository on origin.
type shipPlace struct {
	dir, repo string
	github    bool
}

// shipState is a Ship's request as its host has it.
type shipState struct {
	state      string // open, merged or closed
	head, base string
	// checks is "" (none), running, passed or failed; failed names those.
	checks string
	failed []string
	// hold is what else keeps it from merging: conflict, behind, checking,
	// or a reason a waiting Ship shows; "" for nothing.
	hold string
	// pipeline is the head's failed GitLab pipeline.
	pipeline gitLabPipelineResponse
}

const (
	checksRunning = "running"
	checksPassed  = "passed"
	checksFailed  = "failed"
	holdConflict  = "conflict"
	holdBehind    = "behind"
	holdChecking  = "checking"
)

// readShip reads the request number at at's host.
func (m *Manager) readShip(ctx context.Context, at shipPlace, number string) (shipState, error) {
	if at.github {
		return m.readGitHubShip(ctx, at, number)
	}
	gate, err := m.gitLabGate(ctx, at.dir)
	if err != nil {
		return shipState{}, err
	}
	return readGitLabShip(ctx, gate, number)
}

func (m *Manager) readGitHubShip(ctx context.Context, at shipPlace, number string) (shipState, error) {
	out, err := m.runGH(ctx, at.dir, "pr", "view", number, "--repo", at.repo, "--json", "state,headRefOid,baseRefName,isDraft,mergeStateStatus,reviewDecision,statusCheckRollup")
	if err != nil {
		return shipState{}, err
	}
	// A check run has a status and a conclusion, a commit status a state.
	type check struct {
		Name       string    `json:"name"`
		Workflow   string    `json:"workflowName"`
		StartedAt  time.Time `json:"startedAt"`
		Status     string    `json:"status"`
		Conclusion string    `json:"conclusion"`
		Context    string    `json:"context"`
		State      string    `json:"state"`
	}
	var view struct {
		State  string  `json:"state"`
		Head   string  `json:"headRefOid"`
		Base   string  `json:"baseRefName"`
		Draft  bool    `json:"isDraft"`
		Merge  string  `json:"mergeStateStatus"`
		Review string  `json:"reviewDecision"`
		Checks []check `json:"statusCheckRollup"`
	}
	if err := json.Unmarshal([]byte(out), &view); err != nil {
		return shipState{}, fmt.Errorf("gh pr view: %w", err)
	}
	v := shipState{state: strings.ToLower(view.State), head: view.Head, base: view.Base}
	// A check that ran again counts by its latest run.
	latest := map[string]check{}
	for _, c := range view.Checks {
		name := c.Workflow + "\n" + cmp.Or(c.Name, c.Context)
		if old, ok := latest[name]; !ok || c.StartedAt.After(old.StartedAt) {
			latest[name] = c
		}
	}
	for _, c := range latest {
		switch result := cmp.Or(c.Conclusion, c.State); {
		case result == "" || result == "PENDING" || result == "EXPECTED":
			v.checks = checksRunning
		case result != "SUCCESS" && result != "NEUTRAL" && result != "SKIPPED":
			v.failed = append(v.failed, clipRunes(displaytext.Sanitize(cmp.Or(c.Name, c.Context)), 80))
		}
	}
	slices.Sort(v.failed)
	switch {
	case v.checks != "" || len(latest) == 0:
	case len(v.failed) > 0:
		v.checks = checksFailed
	default:
		v.checks = checksPassed
	}
	switch {
	case view.Merge == "DIRTY":
		v.hold = holdConflict
	case view.Merge == "BEHIND":
		v.hold = holdBehind
	case view.Draft:
		v.hold = shipDraft
	case view.Review == "CHANGES_REQUESTED":
		v.hold = shipDiscussions
	case view.Review == "REVIEW_REQUIRED":
		v.hold = shipApproval
	case view.Merge == "BLOCKED":
		v.hold = shipPolicy
	case view.Merge != "CLEAN" && view.Merge != "HAS_HOOKS":
		v.hold = holdChecking
	}
	return v, nil
}

func readGitLabShip(ctx context.Context, gate glabGate, number string) (shipState, error) {
	var view struct {
		State     string                  `json:"state"`
		SHA       string                  `json:"sha"`
		Base      string                  `json:"target_branch"`
		Status    string                  `json:"detailed_merge_status"`
		Conflicts bool                    `json:"has_conflicts"`
		Pipeline  *gitLabPipelineResponse `json:"head_pipeline"`
	}
	if _, err := gitLabGetJSON(ctx, gate, gitLabProject(gate)+"/merge_requests/"+number, &view); err != nil {
		return shipState{}, err
	}
	v := shipState{state: view.State, head: view.SHA, base: view.Base}
	if v.state != "merged" && v.state != "closed" {
		v.state = "open" // or locked, while it merges
	}
	if p := view.Pipeline; p != nil {
		v.pipeline = *p
		switch p.Status {
		case "success":
			v.checks = checksPassed
		case "failed", "canceled", "skipped", "manual":
			v.checks = checksFailed
			v.failed = []string{fmt.Sprintf("pipeline #%d %s", p.ID, map[string]string{"manual": "waits for a manual job"}[p.Status])}
			if p.Status != "manual" {
				v.failed[0] += p.Status
			}
		default:
			v.checks = checksRunning
		}
	}
	switch view.Status {
	case "mergeable":
	case "conflict":
		v.hold = holdConflict
	case "need_rebase":
		v.hold = holdBehind
	case "draft_status":
		v.hold = shipDraft
	case "not_approved", "approvals_syncing":
		v.hold = shipApproval
	case "discussions_not_resolved", "requested_changes":
		v.hold = shipDiscussions
	case "", "checking", "unchecked", "preparing", "ci_still_running":
		v.hold = holdChecking
	default:
		v.hold = shipPolicy
	}
	if view.Conflicts {
		v.hold = holdConflict
	}
	return v, nil
}

// shipStep takes the Ship of the idle Thread id one step on. req is its open
// request with its reviews, nil when the branch has none. Each step is
// remembered with the head it was taken for, so none is taken twice.
func (m *Manager) shipStep(ctx context.Context, id string, ship *store.WebShip, at shipPlace, req *reviewRequest) error {
	if req == nil {
		return m.shipWithoutRequest(ctx, id, ship, at)
	}
	v, err := m.readShip(ctx, at, req.number)
	if err != nil {
		return err
	}
	if !m.updateShip(id, ship, func(w *store.WebShip) {
		w.Number, w.Ref, w.URL = req.number, req.ref, req.url
		if w.Head != v.head {
			w.Head, w.HeadAt, w.MergeTries = v.head, m.now(), 0
		}
	}) {
		return nil
	}
	if v.state != "open" {
		m.shipEnded(ctx, id, ship, at, v)
		return nil
	}
	if v.base != ship.Base {
		m.shipNeedsYou(id, ship, fmt.Sprintf("%s goes into %s, not into %s", ship.Ref, v.base, ship.Base))
		return nil
	}
	if v.head != req.head {
		return nil // pushed to between the two reads
	}
	stale, ok, err := m.shipFollow(ctx, id, ship, at)
	if err != nil || !ok {
		return err
	}
	if m.queueReviewRound(id, ship.Branch, req) {
		return nil
	}
	fresh := m.now().Sub(ship.HeadAt) < shipGrace
	switch {
	case v.hold == holdConflict:
		m.shipRound(id, ship, "conflict:"+v.head, "conflicts with "+ship.Base, "the conflict with "+ship.Base+" is still there",
			mergeBasePrompt(ship.Base, "It conflicts with "+ship.Base+".")+stale)
	case v.hold == holdBehind && ship.Merge:
		m.shipBringUpToDate(ctx, id, ship, at, req, stale)
	case v.checks == checksRunning || v.hold == holdChecking && v.checks != checksFailed:
		m.shipTo(id, ship, shipChecks, "")
	case v.checks == checksFailed:
		return m.shipFix(ctx, id, ship, at, v)
	case fresh && (v.hold == shipPolicy || v.checks == "" && (v.hold == "" || v.hold == holdBehind)):
		m.shipTo(id, ship, shipChecks, "")
	case v.hold != "" && v.hold != holdBehind:
		m.shipTo(id, ship, shipWaiting, v.hold)
	case req.unresolved > 0:
		m.shipTo(id, ship, shipWaiting, shipDiscussions)
	case !ship.Merge:
		m.shipTo(id, ship, shipReady, "")
	default:
		return m.shipMerge(ctx, id, ship, at, req)
	}
	return nil
}

// shipWithoutRequest is shipStep for a branch with no open request: it was
// merged or closed on the host, or the agent opened none.
func (m *Manager) shipWithoutRequest(ctx context.Context, id string, ship *store.WebShip, at shipPlace) error {
	number := ship.Number
	if number == "" {
		// Opened and merged before uam read it once.
		head, err := glabGit(ctx, at.dir, "rev-parse", "HEAD")
		if err != nil {
			return err
		}
		req, err := m.findRequest(ctx, at.dir, ship.Branch, true)
		if err != nil {
			return err
		}
		if req == nil || req.head != strings.TrimSpace(head) || req.base != ship.Base {
			m.mu.Lock()
			s := m.sessions[id]
			early := s != nil && m.now().Sub(s.updatedAt) < shipOpenWait
			m.mu.Unlock()
			if !early {
				m.shipNeedsYou(id, ship, "no request was opened; the last reply says why")
			}
			return nil
		}
		number = req.number
		m.updateShip(id, ship, func(w *store.WebShip) { w.Number, w.Ref, w.URL = req.number, req.ref, req.url })
	}
	v, err := m.readShip(ctx, at, number)
	if err == nil && v.state != "open" {
		m.shipEnded(ctx, id, ship, at, v)
	}
	return err
}

// shipFollow brings the branch here to the request's head when only the host
// has moved it: uam had it updated, or someone pushed on top. It moves a
// clean checkout only. stale is what a round's message adds when files here
// kept it from moving. ok is false when nothing more is to be done now.
func (m *Manager) shipFollow(ctx context.Context, id string, ship *store.WebShip, at shipPlace) (stale string, ok bool, err error) {
	repo, _, err := openRepo(ctx, at.dir)
	if err != nil || repo == nil {
		return "", false, cmp.Or(err, errors.New("the thread's folder is in no repository"))
	}
	git := gitAnswer(ctx, repo)
	local, _ := git("rev-parse", "HEAD")
	if local == ship.Head {
		return "", true, nil
	}
	// The commits only: origin/<branch> stays what this checkout has seen,
	// which is what git push --force-with-lease goes by.
	if _, err := runGitWrite(ctx, repo.top, nil, "fetch", "--no-tags", "--refmap=", "origin", "refs/heads/"+ship.Branch); err != nil {
		return "", false, err
	}
	if !refExists(ctx, repo, ship.Head+"^{commit}") {
		return "", false, nil // the branch moved again; the next read has its new head
	}
	if _, code := git("merge-base", "--is-ancestor", local, ship.Head); code != 0 && !slices.Contains(ship.Updated, local) {
		m.shipRound(id, ship, "push:"+local+":"+ship.Head, "is behind this branch", "this branch and "+ship.Ref+" do not have the same commits",
			fmt.Sprintf("%s does not have the commits of this branch. If origin/%s has commits you do not, fetch and merge them.", upperFirst(ship.Ref), ship.Branch))
		return "", false, nil
	}
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", false, nil // another Thread works in this repository
	}
	defer end()
	if entries, truncated, err := repo.status(ctx); err != nil || truncated || len(entries) > 0 {
		return fmt.Sprintf(" First bring this checkout to origin/%s, which uam had updated, without losing files that are not committed.", ship.Branch), true, nil
	}
	if now, _ := git("rev-parse", "HEAD"); now != local {
		return "", false, nil
	}
	// --keep refuses rather than lose a file; every commit left behind is one
	// the host had and updated.
	if _, err := runGitWrite(ctx, repo.top, nil, "reset", "--keep", ship.Head); err != nil {
		return "", false, err
	}
	_, err = runGitWrite(ctx, repo.top, nil, "update-ref", "refs/remotes/origin/"+ship.Branch, ship.Head)
	return "", err == nil, err
}

// shipBringUpToDate has the host bring the request's branch up to date with
// its base: a rebase on GitLab; on GitHub a merge of the base, because a
// rebase there drops the commits' signatures and GitHub signs its merge. A
// host that did not do it leaves it to the agent.
func (m *Manager) shipBringUpToDate(ctx context.Context, id string, ship *store.WebShip, at shipPlace, req *reviewRequest, stale string) {
	if slices.Contains(ship.Updated, ship.Head) {
		if m.now().Sub(ship.UpdatedAt) >= shipGrace {
			m.shipRound(id, ship, "behind:"+ship.Head, "is behind "+ship.Base, ship.Ref+" is still behind "+ship.Base,
				mergeBasePrompt(ship.Base, "It is behind "+ship.Base+" and the host could not update it.")+stale)
		}
		return
	}
	if !m.updateShip(id, ship, func(w *store.WebShip) {
		w.State, w.Reason = shipChecks, ""
		w.Updated, w.UpdatedAt = append(w.Updated, w.Head), m.now()
		w.Updated = w.Updated[max(0, len(w.Updated)-store.MaxShipUpdated):]
	}) {
		return
	}
	var err error
	if at.github {
		_, err = m.runGH(ctx, at.dir, "api", "--method", "PUT", "repos/"+at.repo+"/pulls/"+req.number+"/update-branch", "-f", "expected_head_sha="+ship.Head)
	} else {
		_, err = m.runGlab(ctx, at.dir, req.glabEnv, "mr", "rebase", req.number, "--repo", req.repo)
	}
	log.Info("ship: branch updated from its base", "session", id, "request", req.ref, "error", err)
	m.count("ship_updates")
}

func mergeBasePrompt(base, why string) string {
	return fmt.Sprintf("%s Fetch origin and merge origin/%s into this branch: a merge, not a rebase. Keep what both sides meant, run the checks it touches, then commit.", why, base)
}

// shipRound sends the agent one message about what keeps the request from
// merging, once for each key and within maxCIRounds. Past that the owner is
// told stuck. why is the round's caption.
func (m *Manager) shipRound(id string, ship *store.WebShip, key, why, stuck, text string) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.StartedAt.Equal(ship.StartedAt) || idleBlockedLocked(s) != "" {
		m.mu.Unlock()
		return
	}
	if !ciSentLocked(s, key) && m.ciBlockedLocked(s) == "" {
		m.queueRoundLocked(s, key, "ship_rounds", func(round int) (string, store.TurnCI, string, string) {
			return fmt.Sprintf("[uam] %s cannot merge yet. uam sent this turn by itself, not the owner: round %d of %d it sends before the owner's next message. %s Push with `%s`, never with force. If you cannot solve it, say why and stop.", upperFirst(ship.Ref), round, maxCIRounds, text, shipPush(ship.Branch)),
				store.TurnCI{Ref: ship.Ref, URL: ship.URL, Branch: ship.Branch, Round: round, Of: maxCIRounds, Why: why}, shipConflict, ""
		})
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	m.shipNeedsYou(id, ship, stuck)
}

// shipFix has the failed checks sent to the agent. What no round can fix, or
// a round left failed, is the owner's.
func (m *Manager) shipFix(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v shipState) error {
	var sent bool
	var err error
	if at.github {
		sent, err = m.gitHubFailedRuns(ctx, id, at.dir, at.repo, ship.Branch, v.head)
		if errors.Is(err, errRunsGoing) {
			m.shipTo(id, ship, shipChecks, "")
			return nil
		}
	} else if v.pipeline.Status == "failed" {
		sent, err = m.sendGitLabShipFailure(ctx, id, ship, at, &v)
	}
	if err != nil || sent {
		return err
	}
	reason := strings.Join(v.failed[:min(len(v.failed), maxCIJobs)], ", ")
	m.mu.Lock()
	used := m.sessions[id] != nil && m.ciBlockedLocked(m.sessions[id]) == "rounds used"
	m.mu.Unlock()
	if used {
		reason = fmt.Sprintf("still failing after %d rounds: %s", maxCIRounds, reason)
	} else {
		reason = "failed: " + reason
	}
	m.shipNeedsYou(id, ship, reason)
	return nil
}

// sendGitLabShipFailure sends the request's own failed pipeline back, which
// may be a merge request pipeline the monitor does not follow, and names its
// failed jobs in v.
func (m *Manager) sendGitLabShipFailure(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v *shipState) (bool, error) {
	gate, err := m.gitLabGate(ctx, at.dir)
	if err != nil {
		return false, err
	}
	m.gitlab.work.Lock()
	defer m.gitlab.work.Unlock()
	if err := m.gitLabBackoff(gate.Host); err != nil {
		return false, err
	}
	p := v.pipeline
	snapshot, err := readGitLabPipelineAt(ctx, gate, p.SHA, p.Ref, p.ProjectID, p.ID)
	m.gitLabRememberBackoff(gate.Host, err)
	if err != nil {
		return false, err
	}
	var failed []string
	for _, job := range snapshot.Jobs {
		if job.Status == "failed" && !job.AllowFailure {
			failed = append(failed, clipRunes(job.Name, 80))
		}
	}
	if len(failed) > 0 {
		v.failed = failed
	}
	return m.sendGitLabFailure(ctx, id, gate, GitLabPipelineState{
		Commit: &GitLabCommit{SHA: v.head, Branch: ship.Branch}, Pipeline: snapshot.Pipeline, Jobs: snapshot.Jobs, projectID: snapshot.ProjectID,
	}), nil
}

// shipMerge squash-merges the request, pinned to the head read, at most
// shipMergeTries times for one head.
func (m *Manager) shipMerge(ctx context.Context, id string, ship *store.WebShip, at shipPlace, req *reviewRequest) error {
	since := m.now().Sub(ship.MergeAt)
	switch {
	case ship.State == shipMerging && since < shipMergeWait:
		return nil // the host has it, in a merge train perhaps
	case ship.MergeTries >= shipMergeTries:
		if ship.State != shipNeedsYou {
			m.shipNeedsYou(id, ship, "the host did not finish the merge")
		}
		return nil
	case ship.State != shipMerging && ship.MergeTries > 0 && since < shipGrace:
		return nil // refused, and tried again soon
	}
	if !m.updateShip(id, ship, func(w *store.WebShip) {
		w.State, w.Reason = shipMerging, ""
		w.MergeTries++
		w.MergeAt = m.now()
	}) {
		return nil
	}
	mergeErr := m.mergeRequest(ctx, at.dir, at.github, req)
	log.Info("ship: merge", "session", id, "request", req.ref, "error", mergeErr)
	v, err := m.readShip(ctx, at, req.number)
	switch {
	case err == nil && v.state != "open":
		m.shipEnded(ctx, id, ship, at, v)
		return nil
	case mergeErr != nil && ship.MergeTries >= shipMergeTries:
		m.shipNeedsYou(id, ship, "the merge was refused: "+shortError(mergeErr))
	case mergeErr != nil:
		m.shipTo(id, ship, shipChecks, "")
	}
	return err
}

// shipEnded ends the Ship of a request that is merged or closed. After a
// merge the base is fetched and the merged-work sweep runs, which settles the
// Thread and removes its worktree and branch on its own proof.
func (m *Manager) shipEnded(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v shipState) {
	merged := v.state == "merged"
	text := fmt.Sprintf("uam stopped shipping: %s was closed.", ship.Ref)
	if merged {
		text = fmt.Sprintf("%s is merged into %s.", upperFirst(ship.Ref), v.base)
		if err := fetchBranch(ctx, at.dir, v.base); err != nil {
			log.Warn("ship: the merged branch was not fetched", "session", id, "error", err)
		}
		m.count("ships_merged")
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.StartedAt.Equal(ship.StartedAt) {
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	if merged {
		s.ship.State, s.ship.Reason = shipMerged, ""
		m.persistLocked(s)
	} else {
		m.dropShipLocked(s)
	}
	m.upsertItemLocked(s, agentapi.Item{ID: "uam-ship-" + strconv.FormatInt(ship.StartedAt.UnixNano(), 36), Kind: agentapi.ItemNotice, Text: text, Time: m.now()}, true)
	m.changedLocked(s, before)
	m.mu.Unlock()
	log.Info("ship ended", "session", id, "request", ship.Ref, "state", v.state)
	if merged {
		m.settleLanded()
	}
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// fetchBranch fetches origin's branch, and nothing else, into dir's
// repository.
func fetchBranch(ctx context.Context, dir, branch string) error {
	_, err := runGitWrite(ctx, dir, nil, "fetch", "--no-tags", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	return err
}

// shipAllowsLocked reports whether the owner's Ship click already allowed the
// request ix, whatever s's mode. The caller holds mu.
func (m *Manager) shipAllowsLocked(s *webSession, ix *interaction) bool {
	return s.shipping() && ix.Kind == agentapi.InteractionPermission && shipAllows(ix.Command, s.ship.Branch, s.ship.Base)
}

// shipAllows reports whether command does nothing but commit, push branch to
// origin by name and without force, and open its request into base. Text the shell
// computes, a redirect, a variable, another program or an option not listed
// here makes it false, and the owner is asked as usual.
func shipAllows(command, branch, base string) bool {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil || len(f.Stmts) == 0 {
		return false
	}
	for _, st := range f.Stmts {
		if !shipStatement(st, branch, base) {
			return false
		}
	}
	return true
}

func shipStatement(st *syntax.Stmt, branch, base string) bool {
	if st == nil || st.Background || st.Coprocess || st.Negated || len(st.Redirs) > 0 {
		return false
	}
	switch c := st.Cmd.(type) {
	case *syntax.BinaryCmd:
		return c.Op == syntax.AndStmt && shipStatement(c.X, branch, base) && shipStatement(c.Y, branch, base)
	case *syntax.CallExpr:
		words := make([]string, len(c.Args))
		for i, w := range c.Args {
			word, ok := literalWord(w)
			if !ok {
				return false
			}
			words[i] = word
		}
		return len(c.Assigns) == 0 && len(words) >= 2 && shipCall(words, branch, base)
	}
	return false
}

func shipCall(words []string, branch, base string) bool {
	args := words[2:]
	switch words[0] + " " + words[1] {
	case "git add":
		return true
	case "git commit":
		// Its message, and nothing that reads another file or commit.
		_, ok := onlyFlags(args, map[string]func(string) bool{"-m": anyValue, "--message": anyValue, "-am": anyValue}, "-a", "--all", "-s", "--signoff", "-S", "--gpg-sign", "-q", "--quiet")
		return ok
	case "git push":
		rest, ok := onlyFlags(args, nil, "-u", "--set-upstream", "-q", "--quiet")
		return ok && len(rest) == 2 && rest[0] == "origin" && slices.Contains([]string{branch, "HEAD:" + branch, "HEAD:refs/heads/" + branch, branch + ":" + branch}, rest[1])
	}
	if len(args) == 0 || args[0] != "create" {
		return false
	}
	is := func(want string) func(string) bool { return func(v string) bool { return v == want } }
	local := func(v string) bool { return filepath.IsLocal(v) }
	var flags map[string]func(string) bool
	var bare []string
	switch words[0] + " " + words[1] {
	case "gh pr":
		flags = map[string]func(string) bool{"--title": anyValue, "-t": anyValue, "--body": anyValue, "-b": anyValue, "--body-file": local, "-F": local, "--base": is(base), "-B": is(base), "--head": is(branch), "-H": is(branch)}
		bare = []string{"--fill", "-f", "--fill-first", "--fill-verbose"}
	case "glab mr":
		flags = map[string]func(string) bool{"--title": anyValue, "-t": anyValue, "--description": anyValue, "-d": anyValue, "--target-branch": is(base), "-b": is(base), "--source-branch": is(branch), "-s": is(branch)}
		bare = []string{"--fill", "-f", "--yes", "-y", "--no-editor", "--squash-before-merge", "--remove-source-branch"}
	default:
		return false
	}
	rest, ok := onlyFlags(args[1:], flags, bare...)
	return ok && len(rest) == 0
}

func anyValue(string) bool { return true }

// onlyFlags splits args into the options and the rest, and reports whether
// every option is a listed one: values' take a value it accepts, as the next
// word or after "=", bare ones none.
func onlyFlags(args []string, values map[string]func(string) bool, bare ...string) (rest []string, ok bool) {
	for i := 0; i < len(args); i++ {
		name, value, inline := strings.Cut(args[i], "=")
		accept := values[name]
		switch {
		case !strings.HasPrefix(args[i], "-"):
			rest = append(rest, args[i])
		case slices.Contains(bare, args[i]):
		case accept == nil:
			return nil, false
		case !inline:
			if i++; i >= len(args) || !accept(args[i]) {
				return nil, false
			}
		case !accept(value):
			return nil, false
		}
	}
	return rest, true
}

// The handlers.

func (s *Server) handleShip(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Merge bool `json:"merge"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.Ship(r.Context(), r.PathValue("id"), body.Merge))
}
