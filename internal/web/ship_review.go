package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// The review of a Ship (Settings › ship_review): a model other than the
// thread's reads what the request changes. It is one Utility call, so it has no
// tools and no folder, counts in the day's limit and is in the Utility log. It
// gets the diff as text and answers with the real faults in it.
//
// One rule decides (shipReviewStep): only a verdict on the exact commit counts.
// A new commit, or another base, is read again. The faults go to the agent as a
// round of the Ship, and once the thread is idle again the same or the new
// commit is read again, with the agent's reply as the author's answer. So the
// reviewer says if a fault is still there, and uam never reads the reply. After
// maxShipReviews reads the owner decides.
//
// It runs beside the checks; only the merge waits for it, at most
// shipReviewTimeout for each. A review that failed is made again, and when there
// is none as the merge is due, the owner decides (shipAsksUnreviewed). Where the
// settings or the files leave nothing to do, the merge goes on and the notice
// after it says so.

// The states of a review (store.WebShipReview); all but the first two say why
// there is no verdict.
const (
	reviewClean   = "clean"
	reviewFaults  = "faults"
	reviewUnseen  = "unseen"
	reviewNoModel = "no_model"
	reviewOff     = "off"
	reviewLimit   = "limit"
	reviewPaused  = "paused"
	reviewTime    = "time"
	reviewFailed  = "failed"
)

// reviewMissed tells the owner why there is no verdict.
var reviewMissed = map[string]string{
	reviewUnseen:  "UAM left out all the changed files", // and names them
	reviewNoModel: "no model is there for it",
	reviewOff:     "Background AI is off",
	reviewLimit:   "the daily limit of Background AI was reached",
	reviewPaused:  "it is paused until tomorrow after wrong answers",
	reviewTime:    "it took too long",
	reviewFailed:  "it failed",
}

// reviewNeedsYou are the states that the owner does not expect: a merge asks
// first. The others hold for each Ship until a setting changes, or for these
// files, and to ask each time would tell nothing new.
var reviewNeedsYou = []string{reviewLimit, reviewPaused, reviewTime, reviewFailed}

// reviewSkipped is the state of a review Background AI did not make.
var reviewSkipped = map[skipReason]string{skippedOff: reviewOff, skippedLimit: reviewLimit, skippedInvalid: reviewPaused}

const (
	purposeShipReview = "ship-review"
	// maxShipReviews bounds the reviews of one Ship: the first, and one after
	// each round (maxCIRounds).
	maxShipReviews = 1 + maxCIRounds
	// shipReviewEffort is more than the lowest that other Utility calls use:
	// without it a model reports what it would drop after a second look.
	shipReviewEffort  = "medium"
	shipReviewTimeout = 5 * time.Minute
	// shipFetchPause is the wait before a fetch that failed is made again, once.
	shipFetchPause = 2 * time.Second
)

var (
	errReviewUnseen = errors.New("no changed file could be read")
	errReviewStale  = newError(http.StatusConflict, "the thread changed since you were asked, so nothing was accepted or started; look at it again")
)

// shipReviewRun is a review that runs: the commit head on its way into base,
// the faults that the last one found, and what the author answered.
type shipReviewRun struct {
	head, base string
	earlier    []string
	answer     string
	stop       context.CancelFunc
}

func cloneShipReview(r *store.WebShipReview) *store.WebShipReview {
	if r == nil {
		return nil
	}
	c := *r
	c.Faults, c.Left = slices.Clone(r.Faults), slices.Clone(r.Left)
	return &c
}

// endReview stops the review that runs, if one does. The last verdict
// stays. The caller holds mu.
func (ship *threadShip) endReview() {
	if ship.reviewRun != nil {
		ship.reviewRun.stop()
		ship.reviewRun = nil
	}
}

// endShipReviewsLocked ends every review that runs, as the owner turned the
// setting off, and has the Ships go on. The caller holds mu.
func (m *Manager) endShipReviewsLocked() {
	for _, s := range m.sessions {
		s.ship.endReview()
		m.askShipLocked(s)
	}
}

// unreviewedMark starts what the owner accepts instead of a commit's faults: that
// it is merged without a review. So a question about a missing review never
// accepts faults that a later one found.
const unreviewedMark = "unreviewed:"

// faultsToAccept is the commit whose faults s's Ship needs the owner for, with
// unreviewedMark when it needs them for the missing review, or "". Ship accepts
// it when it is given the same. The caller holds mu.
func (s *webSession) faultsToAccept() string {
	if w := s.ship.current; s.shipping() && w.State == shipNeedsYou && strings.TrimPrefix(w.FaultyHead, unreviewedMark) == w.Head {
		return w.FaultyHead
	}
	return ""
}

// acceptsFaults reports whether a new Ship may accept the faults of its
// AcceptedReview: s's Ship tells of them now, or accepted them before. The caller
// holds mu.
func (s *webSession) acceptsFaults(ship *store.WebShip) bool {
	return s.shipping() && s.ship.current.Base == ship.Base && (ship.AcceptedReview == s.faultsToAccept() || ship.AcceptedReview == s.ship.current.AcceptedReview)
}

// shipReviewStep takes the review of the Ship, whose newest commit is here, one
// step on. reviewing is shipReview while the commit is read. held is true when
// the Ship has to wait for the agent or the owner. moving is true when the
// commit is about to be replaced, so that reading it would be a waste.
func (m *Manager) shipReviewStep(id string, ship *store.WebShip, at shipPlace, stale string, moving bool) (reviewing string, held bool) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || m.closed || !s.shipping() || !s.ship.current.StartedAt.Equal(ship.StartedAt) || m.idleBlockedLocked(s) != "" || s.retry.pending != nil || s.resume.interrupted != nil {
		m.mu.Unlock()
		return "", true
	}
	if run := s.ship.reviewRun; run != nil && run.head == ship.Head && run.base == ship.Base {
		m.mu.Unlock()
		return shipReview, false
	}
	s.ship.endReview() // of an older commit
	r := s.ship.review
	if r == nil {
		r = &store.WebShipReview{}
	}
	here := r.Head == ship.Head && r.Base == ship.Base
	open := here && len(r.Faults) > 0
	// A read that gave no verdict is made again after a new click, and for a
	// known fault or a merge when it can end better at once.
	again := r.Sent || reviewMissed[r.State] != "" && ship.Reviews == 0 || (open || ship.Merge) && (r.State == reviewTime || r.State == reviewFailed)
	read := m.settings.ShipReview && (!here || again)
	left := m.settings.ShipReview && ship.Reviews < maxShipReviews
	switch {
	case ship.AcceptedReview == ship.Head, !open && ship.AcceptedReview == unreviewedMark+ship.Head,
		!read && !open, read && moving,
		here && !open && !left: // shipAsksUnreviewed asks when the merge is due
		m.mu.Unlock()
		return "", false
	case read && left:
		m.startShipReviewLocked(s, at.dir)
		m.mu.Unlock()
		return shipReview, false
	case r.State == reviewFaults && !read && left && m.ciBlockedLocked(s) == "":
		round := shipFaultsRound(r, stale)
		m.mu.Unlock()
		m.shipRound(id, ship, round)
		return "", true
	}
	m.mu.Unlock()
	m.shipFaultsNeedYou(id, ship, open)
	return "", true
}

// endUnreviewed ends the question of shipAsksUnreviewed: w moves on, or needs the
// owner for something else.
func endUnreviewed(w *store.WebShip) {
	if strings.HasPrefix(w.FaultyHead, unreviewedMark) {
		w.FaultyHead = ""
	}
}

// shipAsksUnreviewed has the owner decide about the merge that is due now, when
// the newest commit has no review for a reason of reviewNeedsYou and the owner
// did not accept that. It reports whether the merge has to wait.
func (m *Manager) shipAsksUnreviewed(id string, ship *store.WebShip) bool {
	m.mu.Lock()
	why := ""
	due := ship.MergeTries < shipMergeTries
	if s := m.sessions[id]; s != nil && due && m.settings.ShipReview && ship.AcceptedReview != unreviewedMark+ship.Head {
		if r := s.ship.review; r != nil && r.Head == ship.Head && r.Base == ship.Base && len(r.Faults) == 0 && slices.Contains(reviewNeedsYou, r.State) {
			why = reviewMissed[r.State]
		}
	}
	m.mu.Unlock()
	if why == "" {
		return false
	}
	m.updateShip(id, ship, func(w *store.WebShip) {
		w.State, w.FaultyHead = shipNeedsYou, unreviewedMark+w.Head
		w.Reason = "the review by a second model was not done: " + why + "; ship again to merge without it"
	})
	return true
}

// shipFaultsRound asks the agent to solve what the review r found.
func shipFaultsRound(r *store.WebShipReview, stale string) shipRound {
	data := slices.Clone(r.Faults)
	if len(r.Left) > 0 {
		data = append(data, "Not seen by the review: "+strings.Join(r.Left, ", "))
	}
	return shipRound{
		state: shipFixing, reason: shipReview, why: fmt.Sprintf("has %d %s of a review", len(r.Faults), feature.Plural(len(r.Faults), "finding", "findings")),
		stuck: "the review found: " + strings.Join(r.Faults, " "),
		text:  "Another model read the changes and reports the faults below. It saw the diff only and can be wrong, so check each one in the code. Solve the real ones and commit. For each of the others, say in your last reply why it is no fault. That model then reads the changes and your last reply." + stale,
		data:  strings.Join(data, "\n"),
		sent:  func(s *webSession) { s.ship.review.Sent = true },
	}
}

// shipFaultsNeedYou has the owner decide: about the faults of the newest
// commit, which a notice in the Thread lists in full, or, when none is known,
// about a commit that was not read.
func (m *Manager) shipFaultsNeedYou(id string, ship *store.WebShip, faults bool) {
	if !faults {
		m.shipNeedsYou(id, ship, fmt.Sprintf("the review read this request %d times, but not its newest commit; ship again to go on", ship.Reviews))
		return
	}
	m.updateShip(id, ship, func(w *store.WebShip) {
		s := m.sessions[id]
		found := "the review found: "
		if why := reviewMissed[s.ship.review.State]; why != "" {
			found = "the last review was not done: " + why + ". The one before found: "
		}
		w.State, w.Reason = shipNeedsYou, clipRunes(displaytext.Sanitize(found+strings.Join(s.ship.review.Faults, " ")), maxDetailRunes)
		if w.FaultyHead != w.Head {
			w.FaultyHead = w.Head
			m.noteShipLocked(s, "-review-"+w.Head, upperFirst(found)+faultList(s.ship.review))
		}
	})
}

func faultList(r *store.WebShipReview) string { return "\n\n- " + strings.Join(r.Faults, "\n- ") }

// errFaultsOpen is why "merge when green" leaves a request alone.
var errFaultsOpen = errors.New("a review by a second model found faults in it that nobody accepted. Ship the thread to decide, or merge it on the host")

// shipHoldsMergeLocked reports why no other than a Ship may merge req, of repo's
// branch: a Ship of that branch or of that request runs, in whatever folder and
// however its origin is written, or a review found faults in this commit on its
// way into this base. The caller holds mu.
func (m *Manager) shipHoldsMergeLocked(repo, branch string, req *codehost.Request) (ships, faults bool) {
	for _, s := range m.sessions {
		w, r := s.runningShip(), s.ship.review
		ships = ships || w != nil && w.Branch == branch && (w.Repo == repo || w.URL != "" && w.URL == req.URL)
		faults = faults || r != nil && r.Head == req.Head && r.Base == req.Base && len(r.Faults) > 0
	}
	return ships, faults
}

// startShipReviewLocked has the newest commit of s's Ship, whose folder is dir,
// reviewed in the background. The caller holds mu.
func (m *Manager) startShipReviewLocked(s *webSession, dir string) {
	ctx, stop := context.WithTimeout(m.ctx, shipReviewTimeout)
	run := &shipReviewRun{head: s.ship.current.Head, base: s.ship.current.Base, stop: stop}
	if r := s.ship.review; r != nil && r.Base == run.base && len(r.Faults) > 0 {
		run.earlier, run.answer = slices.Clone(r.Faults), feature.RedactDiff(assistInput(lastReplyText(s.items.all)))
	}
	s.ship.reviewRun = run
	s.ship.current.Reviews++
	m.persistLocked(s)
	m.wg.Add(1)
	go func() {
		defer log.Recover("ship review", &m.mu)
		defer m.wg.Done()
		defer stop()
		var faults, left []string
		err := errors.New("the review ended early")
		func() {
			// A panic is logged before its end is noted: that takes mu, and the
			// panic may have left it held, which ends the process.
			defer log.Recover("ship review", &m.mu)
			faults, left, err = m.readShipChanges(ctx, s, dir, run)
		}()
		m.shipReviewed(ctx, s, run, faults, left, err)
	}()
}

// readShipChanges is reviewShip in the repository of dir, against the base as
// the host has it now: what an older copy here lacks, others merged, and it is
// no change of the request.
func (m *Manager) readShipChanges(ctx context.Context, s *webSession, dir string, run *shipReviewRun) (faults, left []string, err error) {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return nil, nil, cmp.Or(err, errNoShipRepo)
	}
	git := m.shipGit(ctx, repo)
	base, err := git.FetchCommit(run.base)
	if err != nil { // the network, perhaps
		select {
		case <-ctx.Done():
		case <-time.After(shipFetchPause):
			base, err = git.FetchCommit(run.base)
		}
	}
	if err != nil {
		return nil, nil, err
	}
	return m.reviewShip(ctx, s, git, base, run)
}

// reviewShip has a second model review what run.head changes against the commit
// base for the Thread s. left are the changed files it did not see.
func (m *Manager) reviewShip(ctx context.Context, s *webSession, git *ship.Git, base string, run *shipReviewRun) (faults, left []string, err error) {
	diff, err := git.Diff(base, run.head)
	switch {
	case err != nil:
		return nil, nil, err
	case diff.Text == "" && len(diff.Left) > 0:
		return nil, diff.Left, errReviewUnseen
	case diff.Text == "":
		return nil, nil, nil
	}
	left = diff.Left
	m.mu.Lock()
	runner, model, err := m.shipReviewerLocked(s)
	call := UtilityCall{Purpose: purposeShipReview, Provider: model.Provider, Model: model.Model, TaskID: s.id, ProjectID: s.projectID}
	m.mu.Unlock()
	if err != nil {
		return nil, left, err
	}
	defer m.titles.Done()
	req := agentapi.UtilityRequest{Model: model.Model, Purpose: purposeShipReview, System: ship.ReviewSystem, Prompt: diff.Prompt(run.earlier, run.answer), Effort: shipReviewEffort, Timeout: shipReviewTimeout, ResponseSchema: ship.ReviewSchema}
	_, err = m.runUtilityChecked(ctx, call, req.System+req.Prompt, func(ctx context.Context, usage func(agentapi.UtilityUsage)) (string, error) {
		req.OnUsage = usage
		reply, err := runner.RunUtility(ctx, req)
		if err == nil {
			faults, err = diff.Faults(reply)
		}
		return reply, err
	}, func(call *UtilityCall, _ string, err error) {
		if errors.Is(err, ship.ErrAnswer) {
			call.Valid, call.Reason = new(false), "invalid_answer"
		} else if err == nil {
			call.Valid, call.Answer = new(true), fmt.Sprintf("%d %s, %d %s left out", len(faults), feature.Plural(len(faults), "fault", "faults"), len(left), feature.Plural(len(left), "file", "files"))
		}
	})
	return faults, left, err
}

// shipReviewed notes how run ended, unless it was stopped or the service stops:
// then the commit is read again. Without a verdict the earlier faults stay.
func (m *Manager) shipReviewed(ctx context.Context, s *webSession, run *shipReviewRun, faults, left []string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.ship.reviewRun != run || m.closed {
		return
	}
	s.ship.reviewRun = nil
	r := &store.WebShipReview{Head: run.head, Base: run.base, Faults: faults, Left: ship.FileNames(left)}
	if err != nil {
		r.Faults = run.earlier
	}
	var skipped skipReason
	switch {
	case err == nil && len(faults) == 0:
		r.State = reviewClean
	case err == nil:
		r.State = reviewFaults
	case errors.Is(err, errReviewUnseen):
		r.State = reviewUnseen
	case errors.Is(err, errUtilityUnavailable):
		r.State = reviewNoModel
	case errors.As(err, &skipped):
		r.State = reviewSkipped[skipped]
	case ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded):
		r.State = reviewTime
	default:
		r.State = reviewFailed
	}
	s.ship.review = r
	m.persistLocked(s)
	m.logThread(s.id, "ship: reviewed", "state", r.State, "faults", len(faults), "left out", len(left), "error", err)
	m.askShipLocked(s)
}

// shipReviewNoteLocked is what a notice says about the review of head, the
// commit that is or can be merged into base: why there is no verdict, or what
// the review did not see, and the faults that nobody accepted. The caller holds
// mu.
func (m *Manager) shipReviewNoteLocked(s *webSession, head, base string) (note string) {
	r := cmp.Or(s.ship.review, &store.WebShipReview{})
	here := r.Head == head && r.Base == base
	names := strings.Join(r.Left[:min(len(r.Left), 3)], ", ")
	if len(r.Left) > 3 {
		names += " and others"
	}
	why := reviewMissed[r.State]
	switch {
	case !here || s.ship.reviewRun != nil:
		why = "the request was merged first"
	case r.State == reviewUnseen:
		why += ", " + names
	}
	switch {
	case !m.settings.ShipReview:
	case why != "":
		note = " The review by a second model was not done: " + why + "."
	case names != "":
		note = " The review did not see " + names + "."
	}
	switch {
	case len(r.Faults) == 0 || r.Base != base || s.ship.current.AcceptedReview == r.Head:
	case here:
		note += " The review by a second model found faults that nobody accepted:" + faultList(r)
	case m.settings.ShipReview:
		note += " The review of an older commit found faults that nobody accepted:" + faultList(r)
	}
	return note
}

// shipIsReady has a Ship that only opens the request wait for a person's merge,
// and tells them what the review leaves open.
func (m *Manager) shipIsReady(id string, ship *store.WebShip) {
	m.updateShip(id, ship, func(w *store.WebShip) {
		s := m.sessions[id]
		if note := m.shipReviewNoteLocked(s, w.Head, w.Base); note != "" && w.State != shipReady {
			m.noteShipLocked(s, "-ready-"+w.Head, upperFirst(w.Ref)+" is ready to merge."+note)
		}
		w.State, w.Reason = shipReady, ""
	})
}

// shipReviewerLocked claims the model that reviews s's work, as
// startUtilityLocked does: one of another vendor than the model that did the
// work, else another model, else that one. Of several it is the dearest that
// costs no more than that model, so about as able; when all cost more or its
// price is not known, the cheapest. A model the owner hid is not used, nor a
// provider without Background AI. The caller holds mu.
func (m *Manager) shipReviewerLocked(s *webSession) (agentapi.UtilityRunner, UtilityModel, error) {
	type candidate struct {
		UtilityModel
		other, fit int
		price      float64
	}
	author := cmp.Or(s.turn.model, s.model)
	limit, _, _ := tokenPrice(m.modelLocked(s.provider, author).Prices)
	brand := modelBrand(author)
	var all []candidate
	for _, name := range m.order {
		if _, ok := m.providers[name].(agentapi.UtilityRunner); !ok || !m.infos[name].Capabilities.HostTools || m.settings.TitleModel[name] == store.WebTitleModelNone {
			continue
		}
		for _, mo := range m.infos[name].Models {
			own := mo.ID == author
			if mo.ID == "auto" || !own && slices.Contains(m.settings.HiddenModels[name], mo.ID) || !m.configurationModelKeyPresentLocked(mo.ID) || !m.runsLocked(name, mo.ID) {
				continue
			}
			c := candidate{UtilityModel: UtilityModel{Provider: name, Model: mo.ID}, other: 1}
			if b := modelBrand(mo.ID); own {
				c.other = 2
			} else if b != "" && b != brand {
				c.other = 0
			}
			switch price, _, ok := tokenPrice(mo.Prices); {
			case !ok:
				c.fit = 2
			case price > limit:
				c.fit, c.price = 1, price
			default:
				c.price = -price
			}
			all = append(all, c)
		}
	}
	switch {
	case m.closed:
		return nil, UtilityModel{}, errShuttingDown
	case len(all) == 0:
		return nil, UtilityModel{}, errUtilityUnavailable
	}
	best := slices.MinFunc(all, func(a, b candidate) int {
		return cmp.Or(cmp.Compare(a.other, b.other), cmp.Compare(a.fit, b.fit), cmp.Compare(a.price, b.price), cmp.Compare(a.Model, b.Model))
	})
	m.titles.Add(1)
	return m.providers[best.Provider].(agentapi.UtilityRunner), best.UtilityModel, nil
}

// lastReplyText is the text of the main agent's last reply in items, after
// the owner's last message; "" when there is none.
func lastReplyText(items []agentapi.Item) string {
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		switch {
		case it.AgentID != "":
		case it.Kind == agentapi.ItemUser:
			return ""
		case it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "":
			return it.Text
		}
	}
	return ""
}
