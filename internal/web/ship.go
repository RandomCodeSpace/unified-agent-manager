package web

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// Ship (docs/guide/git-and-gitlab.md "Ship") takes one Thread's work to a
// merged pull or merge request on the owner's one click. The agent gets one
// message: commit, push, open the request. Then the failed-pipeline loop
// (ci_loop.go) and the review loop (review_loop.go) follow the request for
// this Thread, whatever Settings says, and fixed steps do the rest: bring the
// branch up to date with its base, merge, fetch the base, settle. A conflict,
// and a branch that is out of step with the host's copy, go to the agent as a
// round, within maxCIRounds. uam never approves, never resolves a discussion
// and never force-pushes. Settings › ship offers it; turned off, it ends the
// Ships that run.
//
// The state is kept with the Thread (store.WebShip), so a restart goes on
// with it. The owner's Stop, a reached budget and a message whose outcome is
// not known hold it, as they hold every round (idleBlockedLocked).
//
// To follow a Ship, read:
//   - ship_start.go: the click, and why one is refused
//   - ship_step.go: what comes next, by the state of the request
//   - codehost/state.go: that state, as GitHub or GitLab has it
//   - ship_git.go: the branch here goes to the request's
//   - ship_rules.go: the permission requests that the click answers
//   - ship_review.go: the review by a second model
//
// What needs no Thread is in the folder ship: the commands that the click allows,
// how the branch stands to the request, the diff and the messages.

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
// reason of a fixing Ship whose round sent review comments; one that asks for
// a push, about changed files, or about what the second model found, has
// shipCommits, shipFiles or shipReview. A Ship in checks whose review still
// runs has shipReview too.
const (
	shipApproval    = "approval"
	shipDraft       = "draft"
	shipDiscussions = "discussions"
	shipPolicy      = "policy"
	shipCommits     = "commits"
	shipFiles       = "files"
	shipReview      = "review"
	// shipRefused is the reason of a merging Ship whose merge the host
	// refused, until it is tried again.
	shipRefused = "refused"
)

const (
	// shipGrace is how long a new head may have no checks, only the first ones
	// on GitHub, or a rule that blocks it, before that counts; how long the host
	// has to update a branch it was asked to; and how long until a refused merge
	// is tried again.
	shipGrace = 2 * time.Minute
	// shipMergeTries bounds the merges of one head, and shipMergeWait is how
	// long the host may take over one it accepted.
	shipMergeTries = 2
	shipMergeWait  = 30 * time.Minute
	// maxShipUpdates bounds how often one click has the host bring the branch up
	// to date with its base: each update runs every check again.
	maxShipUpdates = 20
	// shipOpenWait is how long after its turn the host may take to list the
	// request the agent opened, and how long a busy GitLab may take to start a
	// pipeline for a new head. To be told too early costs the owner more than
	// the wait.
	shipOpenWait = 3 * time.Minute
	// shipReadTries is how many reads in a row may fail before the owner is
	// told, and shipHoldMax the longest wait between them.
	shipReadTries = 5
	shipHoldMax   = 15 * time.Minute
	// A Ship that waits for a person is read every shipRest, and every
	// shipLongRest once it has waited for shipRested.
	shipRest     = 2 * time.Minute
	shipLongRest = 10 * time.Minute
	shipRested   = time.Hour
	// maxShipDropped bounds how many messages of earlier stopped Ships are known.
	maxShipDropped = 8
)

// threadShip is the owner's Ship of a Thread's work.
type threadShip struct {
	current *store.WebShip // nil without one
	click   *shipClick     // being saved; nil for none
	// asks is the Ship whose message is on its way to the queue; nil for
	// none. Nothing acts on it before the agent has that (idleBlockedLocked).
	asks *store.WebShip
	// dropped are the request IDs of the last messages that stopped Ships had
	// queued or on their way: none of them is sent any more (shipStopped).
	dropped []string
	// readAt is when its request was last read, errs counts the reads that
	// failed in a row, and holdUntil is when the next one may go after a
	// failure.
	readAt, holdUntil time.Time
	errs              int
	// readNext has the request read at the next pass, readForOwner as the
	// owner's own question, and watch plans the reads of one on GitLab
	// (gitlab_requests.go).
	readNext, readForOwner bool
	watch                  gitLabWatch
	// review is the last review of the request (ship_review.go), and
	// reviewRun the one that runs now, nil when none does.
	review    *store.WebShipReview
	reviewRun *shipReviewRun
}

// ShipView is a Thread's Ship as a browser shows it.
type ShipView struct {
	// State is opening, checks, fixing, conflict, waiting, ready, merging,
	// merged or needs_you; Reason says what a waiting one (approval, draft,
	// discussions or policy) or one that needs the owner waits for, what a
	// fixing one works on (discussions, commits, files or review; the checks
	// without one), that one in checks is reviewed (review), or that a merging
	// one was refused.
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
	// Round of Of is the round a fixing or conflict Ship is in.
	Round int `json:"round,omitempty"`
	Of    int `json:"of,omitempty"`
	// Held is "stopped", "budget" or "queue" while the owner's Stop, the
	// Thread's budget or its paused queue holds the Ship.
	Held string `json:"held,omitempty"`
	// Ref ("merge request !5") and URL name the request once it is open.
	Ref   string `json:"ref,omitempty"`
	URL   string `json:"url,omitempty"`
	Base  string `json:"base"`
	Merge bool   `json:"merge,omitempty"`
	// Theirs counts the commits on the request that are not the Thread's,
	// while the Ship waits for the owner to accept them with a new click.
	Theirs int `json:"theirs,omitempty"`
	// AcceptReview names the commit whose faults the Ship needs the owner for: a
	// new click with it accepts them. With Unreviewed it needs the owner because
	// the review was not done, and the click merges without one.
	AcceptReview string `json:"accept_review,omitempty"`
	Unreviewed   bool   `json:"unreviewed,omitempty"`
}

func cloneShip(s *store.WebShip) *store.WebShip {
	if s == nil {
		return nil
	}
	c := *s
	c.Updated, c.Files = slices.Clone(s.Updated), slices.Clone(s.Files)
	return &c
}

// shipping reports whether a Ship of s still runs. The caller holds mu.
func (s *webSession) shipping() bool {
	return s.ship.current != nil && s.ship.current.State != shipMerged
}

// ships reports whether the request reqID is of s's running Ship: its message
// or a round. The caller holds mu.
func (s *webSession) ships(reqID string) bool {
	return s.shipping() && (reqID == s.ship.current.Prompt || strings.HasPrefix(reqID, ciRequestPrefix))
}

// shipStopped reports whether reqID is a message of a Ship that the owner
// stopped: it does not go to the agent. The caller holds mu.
func (s *webSession) shipStopped(reqID string) bool {
	return slices.Contains(s.ship.dropped, reqID)
}

// shipQueued reports whether s's queue holds nothing but its running Ship's.
func (s *webSession) shipQueued() bool {
	return s.shipping() && !slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !s.ships(q.RequestID) })
}

// setShipLocked moves s's Ship to state. The caller holds mu and saves it.
func (m *Manager) setShipLocked(s *webSession, state, reason string) {
	if state == shipMerged {
		s.ship.endReview()
		s.ship.review = nil
	}
	endUnreviewed(s.ship.current)
	if s.ship.current.State != state || s.ship.current.Reason != reason {
		s.ship.current.State, s.ship.current.Reason, s.ship.current.StateAt = state, reason, m.now()
		m.logShipLocked(s)
	}
}

// shipViewLocked is s's Ship for its summary. The caller holds mu.
func (s *webSession) shipViewLocked() ShipView {
	w := s.ship.current
	if w == nil {
		return ShipView{}
	}
	v := ShipView{State: w.State, Reason: w.Reason, Ref: w.Ref, URL: w.URL, Base: w.Base, Merge: w.Merge}
	inLine := len(s.queue.prompts) > 0 && s.queue.prompts[0].Waits
	if w.State == shipNeedsYou && (busy(s.state()) || s.retry.pending != nil || inLine) {
		// A turn of the owner's works on it or waits to start, or uam tries
		// one again.
		v.State, v.Reason = shipFixing, ""
	} else if (w.State == shipFixing || w.State == shipConflict) && s.loops.ci != nil {
		v.Round, v.Of = s.loops.ci.Rounds, maxCIRounds
	}
	if v.State == shipNeedsYou {
		v.Theirs, v.AcceptReview = w.Theirs, s.faultsToAccept()
		v.Unreviewed = strings.HasPrefix(v.AcceptReview, unreviewedMark)
	}
	switch {
	case !s.shipping():
	case s.budget.limit.Reached:
		v.Held = "budget"
	case s.state() == StateCancelled || s.stop.ownerSeq != 0:
		v.Held = "stopped"
	case s.queue.paused && len(s.queue.prompts) > 0 && !inLine:
		v.Held = "queue"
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
	if !m.settings.Ship || p == nil || s.stage != StageActive || s.folder.branch == "" || s.folder.branch == p.DefaultBranch {
		return ""
	}
	if branch, _ := m.mergesIntoCreatorLocked(s); branch != "" {
		return ""
	}
	base := p.DefaultBranch
	if s.folder.place != nil && !s.folder.place.Existing && s.folder.place.Base != "" {
		base = strings.TrimPrefix(s.folder.place.Base, "origin/")
	}
	if base == s.folder.branch {
		return ""
	}
	return base
}

var errShipOff = newError(http.StatusConflict, "Turn on Ship under Settings › Threads › Pipelines & reviews first")

// runningShip is s's Ship while it runs or its click is saved, or nil. The
// caller holds mu.
func (s *webSession) runningShip() *store.WebShip {
	switch {
	case s.ship.click != nil:
		return s.ship.click.ship
	case s.shipping():
		return s.ship.current
	}
	return nil
}

// StopShip ends the Thread's Ship. What the agent or the host does already
// goes on; nothing more is started for it. It is saved before it is reported:
// a restart would go on with the Ship. When the save fails it stays stopped
// all the same, as a Ship put back could merge what the owner just stopped. The
// answer says what is missing, and the next save that works makes it last.
func (m *Manager) StopShip(id string) (SessionSummary, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	m.dropShipClickLocked(s)
	if s.ship.current != nil {
		before := m.summaryLocked(s)
		m.dropShipLocked(s)
		m.changedLocked(s, before)
	}
	m.mu.Unlock()
	if err := m.saveState(); err != nil {
		return SessionSummary{}, newError(http.StatusServiceUnavailable, "it is stopped for now, but uam could not save that, so a restart can start it again: %s", shortError(err))
	}
	return m.Summary(id)
}

// errShipStopped refuses a Ship's message the owner's Stop shipping overtook.
var errShipStopped = newError(http.StatusConflict, "you stopped shipping before the message was sent, so it was not sent")

// dropShipClickLocked forgets a click on Ship that is being saved: it is not
// made (makeShipClick). The caller holds mu.
func (m *Manager) dropShipClickLocked(s *webSession) {
	if s.ship.click != nil {
		s.ship.click = nil
		m.persistLocked(s)
	}
}

// dropShipLocked forgets s's Ship, with the messages it still has queued or
// on their way (ship.dropped). The caller holds mu and publishes the change.
func (m *Manager) dropShipLocked(s *webSession) {
	s.ship.endReview()
	if s.shipping() {
		m.logThread(s.id, "ship stopped", "state", s.ship.current.State)
		s.ship.dropped = s.ship.dropped[max(0, len(s.ship.dropped)-maxShipDropped):]
		if s.ship.current.Prompt != "" { // none for a request that was open already
			s.ship.dropped = append(s.ship.dropped, s.ship.current.Prompt)
		}
		if q := s.queue.sending; q != nil && s.ships(q.RequestID) {
			s.ship.dropped = append(s.ship.dropped, q.RequestID)
		}
		n, leads := len(s.queue.prompts), len(s.queue.prompts) > 0 && s.ships(s.queue.prompts[0].RequestID)
		s.queue.prompts = slices.DeleteFunc(s.queue.prompts, func(q QueuedPrompt) bool { return s.ships(q.RequestID) })
		if len(s.queue.prompts) != n {
			s.queue.changed = true
			s.queue.paused = s.queue.paused && len(s.queue.prompts) > 0
		}
		if leads {
			m.forgetStartLocked(s)
		}
	}
	s.ship.current = nil
	for _, ix := range s.asks.all {
		if ix.State == agentapi.InteractionPending && ix.judged() {
			m.decideAgainLocked(s, ix)
		}
	}
	m.persistLocked(s)
}

// endShipsLocked ends every running Ship, as Stop shipping does: the owner
// turned the switch off. The caller holds mu and publishes the changes.
func (m *Manager) endShipsLocked() {
	for _, s := range m.sessions {
		m.dropShipClickLocked(s)
		if s.shipping() {
			m.dropShipLocked(s)
		}
	}
}

// wakeShips has githubLoop read the running Ships now.
func (m *Manager) wakeShips() {
	select {
	case m.review.wake <- struct{}{}:
	default:
	}
}

// askShipLocked has the Ship of s read now: the owner clicked, or its turn
// ended. The caller holds mu.
func (m *Manager) askShipLocked(s *webSession) {
	if s != nil && s.shipping() {
		s.ship.readNext = true
		m.wakeShips()
	}
}

// shipPass reads the requests that are due between two passes of githubLoop.
func (m *Manager) shipPass(ctx context.Context) { m.reviewThreads(ctx, false) }

// due reports whether the request of the running Ship is read now: when
// readNext says so and no failed read holds it, and as often as a Ship that
// waits for a person needs. One that moves is due at every pass, and one on
// GitLab as watch plans it. The caller holds mu.
func (ship *threadShip) due(now time.Time) bool {
	switch {
	case now.Before(ship.holdUntil):
		return false
	case ship.readNext:
		return true
	case !ship.watch.since.IsZero():
		return ship.watch.due(now)
	case !slices.Contains([]string{shipWaiting, shipReady, shipNeedsYou}, ship.current.State):
		return true
	case now.Sub(ship.current.StateAt) >= shipRested:
		return now.Sub(ship.readAt) >= shipLongRest
	}
	return now.Sub(ship.readAt) >= shipRest
}

// shipOf is a copy of the running Ship of the Thread id, or nil.
func (m *Manager) shipOf(id string) *store.WebShip {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil && s.shipping() {
		return cloneShip(s.ship.current)
	}
	return nil
}

// updateShip changes the Ship was is a copy of, and was with it, while it
// still runs and its Thread may be acted on. It reports whether it did.
func (m *Manager) updateShip(id string, was *store.WebShip, change func(*store.WebShip)) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.current.StartedAt.Equal(was.StartedAt) || m.idleBlockedLocked(s) != "" {
		return false
	}
	before, old := m.summaryLocked(s), cloneShip(s.ship.current)
	change(s.ship.current)
	if s.ship.current.State != old.State || s.ship.current.Reason != old.Reason {
		s.ship.current.StateAt = m.now()
		m.logShipLocked(s)
	}
	*was = *cloneShip(s.ship.current)
	if !reflect.DeepEqual(old, s.ship.current) {
		m.persistLocked(s)
		m.changedLocked(s, before)
	}
	return true
}

func (m *Manager) shipTo(id string, ship *store.WebShip, state, reason string) {
	m.updateShip(id, ship, func(w *store.WebShip) {
		w.State, w.Reason = state, reason
		endUnreviewed(w)
	})
}

func (m *Manager) shipNeedsYou(id string, ship *store.WebShip, reason string) {
	m.shipTo(id, ship, shipNeedsYou, clipRunes(displaytext.Sanitize(reason), maxDetailRunes))
}

// shipUnsureLocked tells the owner why the Ship of the idle s stands still:
// nobody knows what was done in s last (blockedUnsure), and a merge could go
// past it. It waits shipOpenWait first, as the conversation can still show the
// message, and not at all for the check of a start, which ends by itself. The
// caller holds mu.
func (m *Manager) shipUnsureLocked(s *webSession) {
	if !s.shipping() || s.ship.current.State == shipNeedsYou || s.sends.unconfirmed != nil || m.now().Sub(s.updatedAt) < shipOpenWait {
		return
	}
	why := m.uamSendGuardLocked(s)
	reason := why.Error()
	if errors.Is(why, errUncertainSend) {
		reason = "it is not known whether the last message arrived; your next message continues it"
	}
	before := m.summaryLocked(s)
	m.setShipLocked(s, shipNeedsYou, reason)
	m.persistLocked(s)
	m.changedLocked(s, before)
}

// shipRead notes a read of the request at the time at. One that failed holds
// the next for 1, 2, 4 and so on up to shipHoldMax, or for as long as the
// host said; after shipReadTries in a row the owner is told why nothing moves,
// and what GitLab refuses is then read each hour.
func (m *Manager) shipRead(id string, ship *store.WebShip, at time.Time, err error) {
	m.mu.Lock()
	s := m.sessions[id]
	failed := 0
	var waits *codehost.WaitError
	if s != nil && errors.As(err, &waits) {
		s.ship.holdUntil = waits.Until // not asked, so nothing failed
		m.mu.Unlock()
		return
	}
	if s != nil {
		s.ship.readAt = at
		if err == nil {
			s.ship.readNext = false
			s.ship.errs, s.ship.holdUntil = 0, time.Time{}
		} else {
			hold := min(time.Minute<<min(s.ship.errs, 8), shipHoldMax)
			var refused *codehost.Error
			if errors.As(err, &refused) && refused.RetryAfter > 0 {
				hold = refused.RetryAfter
			}
			s.ship.errs++
			if s.ship.errs >= shipReadTries && refused != nil && !codehost.Temporary(err) {
				hold = time.Hour
			}
			s.ship.holdUntil = at.Add(hold)
		}
		failed = s.ship.errs
	}
	m.mu.Unlock()
	if err == nil {
		return
	}
	log.Debug("ship: request not read", "thread", id, "error", err)
	if failed >= shipReadTries {
		m.shipNeedsYou(id, ship, "the request could not be read: "+shortError(err))
	}
}
