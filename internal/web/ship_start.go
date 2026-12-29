package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// Ship starts a Ship of the Thread id: merge is false to open the request
// only. When a request into the base is open already and has all of the
// branch's work, the agent is not asked for anything. A click on a Ship that
// needs the owner starts it anew, and accepts the commits of others it told
// about.
func (m *Manager) Ship(ctx context.Context, id string, merge bool) (SessionSummary, error) {
	return m.shipAccepting(ctx, id, merge, "")
}

// shipAccepting is Ship that also accepts the faults a review found in the
// commit accept, "" for none, when it merges.
func (m *Manager) shipAccepting(ctx context.Context, id string, merge bool, accept string) (SessionSummary, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	w, err := m.shipWorkOf(s)
	if err != nil {
		return SessionSummary{}, err
	}
	if err := m.readShipRepository(ctx, w); err != nil {
		return SessionSummary{}, err
	}
	ship := &store.WebShip{StartedAt: m.now(), Merge: merge, Repo: shipRepo(ctx, w.origin), Branch: w.branch, Base: w.base, State: shipOpening, StateAt: m.now()}
	if merge {
		ship.AcceptedReview = accept
	}
	if err := m.findShipRequest(ctx, w, ship); err != nil {
		return SessionSummary{}, err
	}
	if ship.State == shipOpening {
		if ship.Prompt, err = newUUID(); err != nil {
			return SessionSummary{}, err
		}
		err = m.shipByMessage(s, ship, w.origin.GitHub())
	} else {
		err = m.shipByClick(s, ship)
	}
	if err != nil {
		return SessionSummary{}, err
	}
	m.ciForget(w.dir)
	m.count("ships")
	m.logThread(id, "ship started", "branch", w.branch, "base", w.base, "merge", merge, "asked", ship.Prompt != "")
	m.wakeShips()
	return m.Summary(id)
}

// shipWork is the work of a Thread that a click on Ship is for, as the reads
// before the start find it.
type shipWork struct {
	s                 *webSession
	dir, branch, base string
	// working is set while a turn runs. unsure is set while the outcome of the
	// last message is not known: a message to the agent settles that.
	working, unsure bool
	repo            *gitRepo
	git             *ship.Git
	// origin is the repository to ship to.
	origin codehost.Repo
}

// shipWorkOf reads what a Ship of s takes on, and refuses a Thread that cannot
// ship.
func (m *Manager) shipWorkOf(s *webSession) (*shipWork, error) {
	m.mu.Lock()
	err := s.readOnlyLocked()
	if err == nil && !m.settings.Ship {
		err = errShipOff
	}
	w := &shipWork{s: s, base: m.shipBaseLocked(s), branch: s.folder.branch, dir: s.workdir, working: busy(s.state()), unsure: errors.Is(m.uamSendGuardLocked(s), errUncertainSend)}
	m.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if w.base == "" {
		return nil, newError(http.StatusConflict, "this thread has no branch of its own to ship")
	}
	return w, ship.CheckNames(w.branch, w.base)
}

// readShipRepository opens the repository of w's folder. It refuses one that is on
// another branch, whose origin uam cannot name, or that has no base there.
func (m *Manager) readShipRepository(ctx context.Context, w *shipWork) error {
	repo, reason, err := openRepo(ctx, w.dir)
	if err != nil {
		return err
	}
	if repo == nil {
		return newError(http.StatusConflict, "%s", reason)
	}
	w.repo, w.git = repo, m.shipGit(ctx, repo)
	if head := w.git.Branch(); w.git.Err() == nil && head != w.branch {
		return newError(http.StatusConflict, "this folder is not on %s any more; try again", w.branch)
	}
	if w.origin, err = m.host.Repo(ctx, w.dir); err != nil {
		return newError(http.StatusConflict, "%s", err)
	}
	if err := ship.CheckNames(w.origin.Host + "/" + w.origin.Path); err != nil {
		return err
	}
	if !w.git.HasBase(w.base) && w.git.Err() == nil {
		return newError(http.StatusConflict, "origin has no branch %s to merge into; push it first", w.base)
	}
	return nil
}

// findShipRequest moves ship to its checks when a request into the base is
// open already and has all of w's work: then the agent is asked for nothing. It
// refuses a Thread whose work is merged, or that has none.
func (m *Manager) findShipRequest(ctx context.Context, w *shipWork, ship *store.WebShip) error {
	entries, truncated, err := w.repo.status(ctx)
	if err != nil {
		return err
	}
	git, saved := w.git, !truncated && len(entries) == 0 && !w.working
	if saved && !git.HasWork(w.base) {
		return newError(http.StatusConflict, "this thread has no work to ship yet")
	}
	req, err := w.origin.Request(ctx, w.branch, w.base, false)
	if err != nil {
		return m.whyNotShipped(w.s, ship, newError(http.StatusConflict, "nothing was started, because the requests on %s could not be read: %s", w.origin.Host, shortError(err)))
	}
	if saved && req == nil {
		// Merged on the host a moment ago, before the sweep settles the Thread.
		if done, err := w.origin.Request(ctx, w.branch, w.base, true); err == nil && done != nil && done.Base == w.base && done.Head == git.Head() {
			return m.whyNotShipped(w.s, ship, newError(http.StatusConflict, "%s has this work, and it is merged", done.Ref))
		}
	}
	if saved && !w.unsure && req != nil && req.Base == w.base {
		// On a second click the owner can accept a rebased head. It
		// need not descend from the old head. Follow checks it again.
		old := m.shipOf(w.s.id)
		if git.InCommit(req.Head) || old != nil && old.Repo == ship.Repo && old.TheirHead == req.Head && old.UpdateOf == git.Head() {
			ship.State = shipChecks
		}
	}
	if err := git.Err(); err != nil {
		return m.whyNotShipped(w.s, ship, newError(http.StatusBadGateway, "nothing was started: %s", shortError(err)))
	}
	return nil
}

// whyNotShipped is the reason that ship did not start after err. A Thread put
// away during the reads can have taken its folder along: then that is the
// reason, not what git says of it.
func (m *Manager) whyNotShipped(s *webSession, ship *store.WebShip, err error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return cmp.Or(m.shipStartLocked(s, ship), err)
}

// takeOverShipLocked refuses ship when it may not start in s now. Else ship
// goes on with what the owner accepted for the one it replaces. The caller
// holds mu.
func (m *Manager) takeOverShipLocked(s *webSession, ship *store.WebShip) error {
	if err := m.shipStartLocked(s, ship); err != nil {
		return err
	}
	if old := s.ship.current; s.shipping() && old.Repo == ship.Repo {
		ship.Updated, ship.UpdateOf, ship.Accepted = old.Updated, old.UpdateOf, cmp.Or(old.TheirHead, old.Accepted)
		if ship.Merge && old.Base == ship.Base {
			ship.AcceptedReview = cmp.Or(ship.AcceptedReview, old.AcceptedReview)
		}
	}
	return nil
}

// shipByClick starts ship without a message: its request has all of the work.
func (m *Manager) shipByClick(s *webSession, ship *store.WebShip) error {
	m.mu.Lock()
	if err := m.takeOverShipLocked(s, ship); err != nil {
		m.mu.Unlock()
		return err
	}
	click := &shipClick{ship: ship, stop: s.stop.seq}
	s.ship.click = click
	m.persistLocked(s)
	m.mu.Unlock()
	return m.saveShipClick(s, click)
}

// shipByMessage starts ship and asks the agent to open its request. When the
// Thread does not take the message, the Ship and the loops of before are back.
func (m *Manager) shipByMessage(s *webSession, ship *store.WebShip, github bool) error {
	m.mu.Lock()
	if err := m.takeOverShipLocked(s, ship); err != nil {
		m.mu.Unlock()
		return err
	}
	before := m.summaryLocked(s)
	last, loop, review, issue := s.ship.current, s.loops.ci, cloneReviewLoop(s.loops.review), s.origin.issue
	s.startShipLocked(ship)
	s.ship.asks = ship
	m.persistLocked(s)
	m.changedLocked(s, before)
	m.mu.Unlock()
	sub, err := m.Submit(s.id, PromptRequest{Text: shipPrompt(github, ship, issue), RequestID: ship.Prompt, Mode: ModeQueue})
	if err == nil && sub.Status != SubmissionAccepted && sub.Status != SubmissionQueued && sub.Status != SubmissionUncertain {
		err = newError(http.StatusConflict, "the thread did not take the message: %s", sub.Error)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.ship.asks == ship {
		s.ship.asks = nil
	}
	if err == nil {
		return nil
	}
	// A message a stopping service cut off is decided at the next start.
	cut := m.closed && s.sends.message != nil && s.sends.message.RequestID == ship.Prompt
	if s.ship.current == ship && !cut {
		before := m.summaryLocked(s)
		m.dropShipLocked(s)
		s.ship.current, s.loops.ci, s.loops.review = last, loop, review
		m.persistLocked(s)
		m.changedLocked(s, before)
	}
	return err
}

// startShipLocked makes ship s's Ship. It starts anew: what an earlier round
// gave up on is tried again. The caller holds mu and publishes the change.
func (s *webSession) startShipLocked(ship *store.WebShip) {
	s.ship.endReview()
	s.ship.current, s.loops.ci = ship, nil
	s.ship.errs, s.ship.holdUntil = 0, time.Time{}
	s.ship.readNext, s.ship.readForOwner, s.ship.watch = true, true, gitLabWatch{}
	if s.loops.review != nil {
		s.loops.review.MergeTried = ""
	}
}

// shipClick is a click on Ship that needs no message, while it is saved. Only
// the save knows of it (record): the Ship, and what waits for the Thread, could
// act on a click that is then taken back.
type shipClick struct {
	ship *store.WebShip
	// stop is the Thread's stop.seq at the click, which lifts the owner's Stop,
	// as their message would, but no newer one.
	stop uint64
}

// record changes web, s's record, to what it is once c is made. The caller
// holds mu.
func (c *shipClick) record(s *webSession, web *store.WebState) {
	web.Ship, web.CILoop = cloneShip(c.ship), nil
	if web.Review != nil {
		web.Review.MergeTried = ""
	}
	if s.stop.seq != c.stop {
		return
	}
	web.OwnerStop = new(uint64)
	if s.state() == StateCancelled {
		web.Turn, web.Detail = StateCompleted, ""
	}
}

// saveShipClick saves c, which s has, and then makes it. One that is refused
// after all is off the disk before the answer: a restart does not make it.
func (m *Manager) saveShipClick(s *webSession, c *shipClick) error {
	saved := m.saveState()
	err := m.makeShipClick(s, c, saved)
	if err == nil {
		return nil
	}
	if again := m.saveState(); again != nil && saved == nil {
		return newError(http.StatusServiceUnavailable, "nothing was started, but uam could not save that, so a restart can start it: %s", shortError(again))
	}
	return err
}

// makeShipClick makes c, which s has, once its save ended with err.
func (m *Manager) makeShipClick(s *webSession, c *shipClick, err error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	made := s.ship.click == c
	if made {
		s.ship.click = nil
	}
	switch {
	case err != nil:
		err = newError(http.StatusServiceUnavailable, "nothing was started: uam could not save it: %s", shortError(err))
	case !made:
		err = cmp.Or[error](m.shipStartLocked(s, c.ship), errShipClickStopped)
	case !m.closed: // else the next start goes on with what is saved
		err = m.shipStartLocked(s, c.ship)
	}
	// With err the record can have it, by a later save.
	m.persistLocked(s)
	if err != nil {
		return err
	}
	before := m.summaryLocked(s)
	s.startShipLocked(c.ship)
	if s.stop.seq == c.stop {
		m.releaseStopLocked(s)
		if s.state() == StateCancelled {
			s.setBase(StateCompleted, "")
		}
	}
	m.changedLocked(s, before)
	return nil
}

// shipRepo names origin's repository for --repo.
// Without it gh, and glab too, open a fork's request in the repository it was
// forked from.
func shipRepo(ctx context.Context, origin codehost.Repo) string {
	origin, _ = origin.Find(ctx)
	return shipName(origin)
}

func shipName(origin codehost.Repo) string {
	if origin.GitHub() {
		return origin.Path
	}
	return origin.Arg()
}

// shipElsewhere reports whether origin is another project than that of ship. A
// GitLab that does not answer, as right after a start of uam, does not say so:
// until then the project can have another name (codehost.Repo.Find).
func shipElsewhere(ctx context.Context, origin codehost.Repo, ship *store.WebShip) bool {
	if shipName(origin) == ship.Repo {
		return false
	}
	found, err := origin.Find(ctx)
	return err == nil && shipName(found) != ship.Repo
}

// shipStartLocked reports why ship may not start in s now, after the slow
// reads, or nil. The caller holds mu.
func (m *Manager) shipStartLocked(s *webSession, ship *store.WebShip) error {
	switch err := s.readOnlyLocked(); {
	case s.removed:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return errShuttingDown
	case err != nil:
		return err
	case !m.settings.Ship:
		return errShipOff
	case s.rewindHoldLocked() != nil:
		return s.rewindHoldLocked()
	case s.ship.click != nil || s.shipping() && s.ship.current.State != shipNeedsYou:
		return newError(http.StatusConflict, "this thread is being shipped already")
	case ship.Prompt == "" && s.budget.limit.Reached:
		return errBudgetReached
	case ship.AcceptedReview != "" && !s.acceptsFaults(ship):
		return errReviewStale
	}
	for _, o := range m.sessions {
		w, where := o.runningShip(), "in this folder"
		if o == s || o.removed || w == nil {
			continue
		}
		if o.workdir != s.workdir {
			if w.Repo != ship.Repo || w.Branch != ship.Branch {
				continue
			}
			where = "on this branch"
		}
		return newError(http.StatusConflict, "“%s” %s is being shipped; stop that first", clipRunes(displaytext.Sanitize(firstNonEmpty(o.name, o.title, "A thread")), maxNameRunes), where)
	}
	return nil
}

// shipPrompt asks the agent to open the request of w. issue is the one that the
// Thread started from; the message names it only when it is of another project.
func shipPrompt(github bool, w *store.WebShip, issue store.WebIssue) string {
	other := ""
	if issue.Project != "" {
		other = fmt.Sprintf("%s#%d", issue.Project, issue.IID)
	}
	return shipLimits(w).OpenPrompt(github, w.Merge, other)
}

// errShipClickStopped refuses a click on Ship that Stop shipping overtook.
var errShipClickStopped = newError(http.StatusConflict, "you stopped shipping before it was started")

func (s *Server) handleShip(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Merge bool `json:"merge"`
		// AcceptReview is ShipView's, as the question showed it.
		AcceptReview string `json:"accept_review"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.shipAccepting(r.Context(), r.PathValue("id"), body.Merge, body.AcceptReview))
}
