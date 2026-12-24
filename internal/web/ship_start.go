package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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
	ship := &store.WebShip{StartedAt: m.now(), Merge: merge, Repo: m.shipRepo(ctx, w.dir, w.remote, w.path), Branch: w.branch, Base: w.base, State: shipOpening, StateAt: m.now()}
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
		err = m.shipByMessage(s, ship, w.host == "github.com")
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
	git             *shipGit
	// remote is the address of origin, host and path its parts.
	remote, host, path string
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
	return w, shipNames(w.branch, w.base)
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
	if head, _ := w.git.maybe("symbolic-ref", "--quiet", "--short", "HEAD"); w.git.err == nil && head != w.branch {
		return newError(http.StatusConflict, "this folder is not on %s any more; try again", w.branch)
	}
	w.remote, _ = glabGit(ctx, w.dir, "remote", "get-url", "origin")
	var ok bool
	if w.host, w.path, ok = parseRemote(w.remote); !ok {
		return newError(http.StatusConflict, "%s", errNoHost)
	}
	if err := shipNames(w.host + "/" + w.path); err != nil {
		return err
	}
	if !w.git.has("refs/remotes/origin/"+w.base) && w.git.err == nil {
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
	if saved && git.out("rev-list", "--count", "refs/remotes/origin/"+w.base+"..HEAD") == "0" {
		return newError(http.StatusConflict, "this thread has no work to ship yet")
	}
	req, err := m.findRequest(ctx, w.dir, w.branch, w.base, false)
	if err != nil {
		return m.whyNotShipped(w.s, ship, newError(http.StatusConflict, "nothing was started, because the requests on %s could not be read: %s", w.host, shortError(err)))
	}
	if saved && req == nil {
		// Merged on the host a moment ago, before the sweep settles the Thread.
		if done, err := m.findRequest(ctx, w.dir, w.branch, w.base, true); err == nil && done != nil && done.base == w.base && done.head == git.out("rev-parse", "HEAD") {
			return m.whyNotShipped(w.s, ship, newError(http.StatusConflict, "%s has this work, and it is merged", done.ref))
		}
	}
	if saved && !w.unsure && req != nil && req.base == w.base && git.has(req.head) && git.ask("merge-base", "--is-ancestor", "HEAD", req.head) {
		ship.State = shipChecks
	}
	if git.err != nil {
		return m.whyNotShipped(w.s, ship, newError(http.StatusBadGateway, "nothing was started: %s", shortError(git.err)))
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
	if old := s.ship.current; s.shipping() {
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
	sub, err := m.Submit(s.id, PromptRequest{Text: shipPrompt(github, ship.Repo, ship.Branch, ship.Base, ship.Merge, issue), RequestID: ship.Prompt, Mode: ModeQueue})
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

// shipName is a name that a shell reads as it is written, wherever it stands
// in a command.
var shipName = regexp.MustCompile(`^[A-Za-z0-9._/@+][A-Za-z0-9._/@+#-]*$`)

// shipNames refuses the first of names, a branch or a repository, that the
// message to the agent could not name in a command.
func shipNames(names ...string) error {
	for _, name := range names {
		if !shipName.MatchString(name) {
			return newError(http.StatusConflict, "“%s” has characters uam does not put into a command; only letters, digits and . _ / @ + # - can be shipped", clipRunes(displaytext.Sanitize(name), maxNameRunes))
		}
	}
	return nil
}

// shipRepo names origin's repository for --repo, which has path on its host.
// Without it gh, and glab too, open a fork's request in the repository it was
// forked from.
func (m *Manager) shipRepo(ctx context.Context, dir, remote, path string) string {
	if gate, ok := m.glab.originOf(ctx, dir, remote); ok {
		gate, _ = m.glab.withWeb(ctx, gate)
		return gate.repoArg()
	}
	return path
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

// shipPrompt asks the agent to open the request. The Thread's place note
// (placeInstructionsLocked) and git rules say how. The number of an issue of
// another project would name one of this repository, so the agent gets the whole
// name again.
func shipPrompt(github bool, repo, branch, base string, merge bool, issue store.WebIssue) string {
	// The repository and both branches by name, as shipLimits wants them.
	request, text, create := "merge request", "--description", "glab mr create --repo "+repo+" --target-branch "+base+" --source-branch "+branch+" --yes"
	if github {
		request, text, create = "pull request", "--body", "gh pr create --repo "+repo+" --base "+base+" --head "+branch
	}
	then := "uam watches its checks and merges it once they pass, so do not merge it yourself"
	if !merge {
		then = "uam watches its checks; do not merge it"
	}
	about := ""
	if issue.Project != "" {
		about = fmt.Sprintf(" This work is for the issue `%s#%d` of another project: write it so, never as `#%[2]d`.", issue.Project, issue.IID)
	}
	return fmt.Sprintf("Ship this work. Commit everything that belongs to it, and nothing else. Push it with `%s`, never with force. Open a %s into %s with `%s`, `--title` and `%s`, unless one is open.%s Follow the git rules and the uam place note. Then stop: %s. If you cannot finish, say why in one line.",
		shipPush(branch), request, base, create, text, about, then)
}

// shipPush is the push a Ship asks for: it names the branch, as shipLimits
// wants.
func shipPush(branch string) string { return "git push -u origin " + branch }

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
