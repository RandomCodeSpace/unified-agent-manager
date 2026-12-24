package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// shipPlace is where a Ship's request is: the Thread's folder and the
// repository on origin.
type shipPlace struct {
	dir  string
	repo codehost.Repo
	// read is the state of the request when it was read just now (Repo.Review).
	read *codehost.State
}

// shipHolds are the reasons a waiting Ship shows for what holds its request.
var shipHolds = map[codehost.Hold]string{
	codehost.HoldDraft:       shipDraft,
	codehost.HoldApproval:    shipApproval,
	codehost.HoldDiscussions: shipDiscussions,
	codehost.HoldPolicy:      shipPolicy,
}

// shipStep takes the Ship of the idle Thread id one step on. req is its open
// request with its reviews, nil when the branch has none. Each step is
// remembered with the head it was taken for, so none is taken twice.
func (m *Manager) shipStep(ctx context.Context, id string, was *store.WebShip, at shipPlace, req *codehost.Request) error {
	if req == nil {
		return m.shipWithoutRequest(ctx, id, was, at)
	}
	var v codehost.State
	var err error
	if at.read != nil {
		v = *at.read
	} else if v, err = at.repo.State(ctx, req.Number); err != nil {
		return err
	}
	if !m.updateShip(id, was, func(w *store.WebShip) {
		w.Number, w.Ref, w.URL = req.Number, req.Ref, req.URL
		if w.Head != v.Head {
			w.Head, w.HeadAt, w.MergeTries = v.Head, m.now(), 0
			if w.State == shipMerging { // that merge was of the head before
				w.State, w.Reason = shipChecks, ""
			}
		}
	}) {
		return nil
	}
	if v.State != codehost.Open {
		m.shipEnded(ctx, id, was, at, v)
		return nil
	}
	if v.Base != was.Base {
		m.shipNeedsYou(id, was, fmt.Sprintf("%s goes into %s, not into %s", was.Ref, v.Base, was.Base))
		return nil
	}
	if at.repo.GitHub() && v.Head != req.Head {
		return nil // pushed to between the two reads
	}
	req.Head = v.Head // GitLab's list can name an older one for hours
	stale, ok, err := m.shipFollow(ctx, id, was, at)
	if err != nil || !ok {
		return err
	}
	m.updateShip(id, was, func(w *store.WebShip) { w.TheirHead, w.Theirs = "", 0 })
	if m.queueReviewRound(id, was.Branch, req) {
		return nil
	}
	moving := v.Hold == codehost.HoldConflict || v.Hold == codehost.HoldBehind && was.Merge || v.Checks == codehost.ChecksFailed
	reviewing, held := m.shipReviewStep(id, was, at, stale, moving)
	if held {
		return nil
	}
	next := ship.Next(ship.Look{Now: m.now(), Ship: *was, Request: req, State: v, GitHub: at.repo.GitHub(), Reviewing: reviewing != ""})
	switch next.Do {
	case ship.Wait:
	case ship.WaitChecks:
		m.shipTo(id, was, shipChecks, reviewing)
	case ship.WaitHold:
		m.shipTo(id, was, shipWaiting, shipHolds[next.Hold])
	case ship.NeedsYou:
		m.shipNeedsYou(id, was, next.Why)
	case ship.MergeBase:
		m.shipRound(id, was, shipRound{key: next.Key, state: shipConflict, why: next.Why, stuck: next.Stuck, text: next.Text + stale})
	case ship.Update:
		m.shipBringUpToDate(ctx, id, was, req)
	case ship.FixChecks:
		return m.shipFix(ctx, id, was, at, v)
	case ship.Ready:
		m.shipIsReady(id, was)
	case ship.Merge:
		if was.State != shipMerging {
			if asked, err := m.shipAskFiles(ctx, id, was, at, stale); asked || err != nil {
				return err
			}
		}
		if m.shipAsksUnreviewed(id, was) {
			return nil
		}
		return m.shipMerge(ctx, id, was, at, req)
	}
	return nil
}

// shipWithoutRequest is shipStep for a branch with no open request: it was
// merged or closed on the host, or the agent opened none.
func (m *Manager) shipWithoutRequest(ctx context.Context, id string, ship *store.WebShip, at shipPlace) error {
	number := ship.Number
	if number == "" {
		// Opened and merged before uam read it once.
		head, err := gitText(ctx, at.dir, "rev-parse", "HEAD")
		if err != nil {
			return err
		}
		req, err := at.repo.Request(ctx, ship.Branch, ship.Base, true)
		if err != nil {
			return err
		}
		if req == nil || req.Head != strings.TrimSpace(head) || req.Base != ship.Base {
			if !m.turnJustEnded(id) {
				m.shipNeedsYou(id, ship, "no request was opened; the last reply says why")
			}
			return nil
		}
		number = req.Number
		m.updateShip(id, ship, func(w *store.WebShip) { w.Number, w.Ref, w.URL = req.Number, req.Ref, req.URL })
	}
	v, err := at.repo.State(ctx, number)
	if err == nil && v.State != codehost.Open {
		m.shipEnded(ctx, id, ship, at, v)
	}
	return err
}

// turnJustEnded reports whether the host may still have to take in what the last
// turn of the Thread id pushed or opened there.
func (m *Manager) turnJustEnded(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	return s != nil && m.now().Sub(s.updatedAt) < ship.OpenWait
}

// shipBringUpToDate has the host bring the request's branch up to date with
// its base.
func (m *Manager) shipBringUpToDate(ctx context.Context, id string, ship *store.WebShip, req *codehost.Request) {
	if !m.updateShip(id, ship, func(w *store.WebShip) {
		w.State, w.Reason, w.UpdateOf, w.UpdatedAt = shipChecks, "", w.Head, m.now()
		w.Updates++
	}) {
		return
	}
	err := req.Update(ctx, ship.Head)
	m.logThread(id, "ship: branch updated from its base", "merge_request", req.Ref, "error", err)
	if err == nil {
		m.shipUpdated(id, ship)
		m.count("ship_updates")
	}
}

// shipUpdated remembers that the host updated ship.UpdateOf, whose commits
// then count as in the branch when the worktree is cleaned up (landed).
func (m *Manager) shipUpdated(id string, ship *store.WebShip) {
	m.updateShip(id, ship, func(w *store.WebShip) {
		if !slices.Contains(w.Updated, w.UpdateOf) {
			w.Updated = append(w.Updated, w.UpdateOf)
			w.Updated = w.Updated[max(0, len(w.Updated)-store.MaxShipUpdated):]
		}
	})
}

// shipRound is one message about what keeps the request from merging.
type shipRound struct {
	// key is what the round is remembered by, "" when sent does.
	key string
	// state and reason are the Ship's while the agent works on it, why the
	// turn's caption, and stuck what the owner is told when no round may go.
	state, reason, why, stuck string
	// text asks for the solution; data, quoted, follows it.
	text, data string
	// sent, when set, notes that the round is on its way. mu is held.
	sent func(*webSession)
}

// shipRound sends the agent r, once for each key and within maxCIRounds. Past
// that the owner is told.
func (m *Manager) shipRound(id string, was *store.WebShip, r shipRound) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.current.StartedAt.Equal(was.StartedAt) || m.idleBlockedLocked(s) != "" {
		m.mu.Unlock()
		return
	}
	if !ciSentLocked(s, r.key) && m.ciBlockedLocked(s) == "" {
		m.queueRoundLocked(s, r.key, "ship_rounds", func(round int) (string, store.TurnCI, string, string) {
			if r.sent != nil {
				r.sent(s)
			}
			text := ship.RoundPrompt(upperFirst(was.Ref), was.Branch, round, maxCIRounds, r.text, r.data)
			return text, store.TurnCI{Ref: was.Ref, URL: was.URL, Branch: was.Branch, Round: round, Of: maxCIRounds, Why: r.why}, r.state, r.reason
		})
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	m.shipNeedsYou(id, was, r.stuck)
}

// shipAskFiles asks the agent, once for each file, about changed files that
// are not committed when the merge is due. It reports whether that holds the
// merge now; files git does not track do not. A list too long to read does:
// the files past its end would not be named.
func (m *Manager) shipAskFiles(ctx context.Context, id string, was *store.WebShip, at shipPlace, stale string) (bool, error) {
	repo, _, err := openRepo(ctx, at.dir)
	if err != nil || repo == nil {
		return false, cmp.Or(err, errNoShipRepo)
	}
	entries, truncated, err := repo.statusWith(ctx, "no")
	if err != nil {
		return false, err
	}
	if truncated {
		m.shipNeedsYou(id, was, "too many changed files here are not committed")
		return true, nil
	}
	var files []string
	for _, e := range entries {
		files = append(files, e.path)
	}
	slices.Sort(files)
	if !slices.ContainsFunc(files, func(f string) bool { return !slices.Contains(was.Files, f) }) {
		return false, nil
	}
	names := ship.FileNames(files)
	m.shipRound(id, was, shipRound{
		key: "files:" + strings.Join(files, "\x00"), state: shipFixing, reason: shipFiles, why: "does not have every changed file",
		stuck: fmt.Sprintf("%d changed %s not in the request: %s", len(files), feature.Plural(len(files), "file is", "files are"), strings.Join(names[:min(len(names), 3)], ", ")),
		text:  "These changed files are not in the request. Commit those that belong to it. For each of the others, say why it does not." + stale,
		data:  strings.Join(names, "\n"),
		sent:  func(s *webSession) { s.ship.current.Files = append(s.ship.current.Files, files...) },
	})
	return true, nil
}

// shipFix has the failed checks sent to the agent. What no round can fix, or
// a round left failed, is the owner's.
func (m *Manager) shipFix(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v codehost.State) error {
	var sent bool
	var err error
	if at.repo.GitHub() {
		sent, err = m.gitHubFailedRuns(ctx, id, at.repo, ship.Branch, v.Head)
		if errors.Is(err, errRunsGoing) {
			m.shipTo(id, ship, shipChecks, "")
			return nil
		}
	} else if v.Pipeline.Status == "failed" {
		sent, err = m.sendGitLabShipFailure(ctx, id, ship, at, &v)
	}
	if err != nil || sent {
		return err
	}
	reason := strings.Join(v.Failed[:min(len(v.Failed), maxCIJobs)], ", ")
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
// failed jobs in v. It reports whether nothing more is to be done now.
func (m *Manager) sendGitLabShipFailure(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v *codehost.State) (bool, error) {
	gate, err := m.gitLabFound(ctx, at.dir)
	if err != nil {
		return false, err
	}
	m.gitlab.work.Lock()
	defer m.gitlab.work.Unlock()
	p := v.Pipeline
	snapshot, err := gate.PipelineAt(ctx, p.SHA, p.Ref, p.ProjectID, p.ID)
	if err != nil {
		return false, err
	}
	var failed []string
	for _, job := range snapshot.Jobs {
		if job.Status == "failed" && !job.AllowFailure {
			failed = append(failed, ciName(job.Name))
		}
	}
	if len(failed) > 0 {
		v.Failed = failed
	}
	state := GitLabPipelineState{
		Commit: &GitLabCommit{SHA: v.Head, Branch: ship.Branch}, Pipeline: snapshot.Pipeline, Jobs: snapshot.Jobs, projectID: snapshot.ProjectID,
	}
	if v.OfResult {
		state.into = ship.Base
	}
	return m.sendGitLabFailure(ctx, id, gate, state), nil
}

// shipMerge squash-merges the request, pinned to the head read, at most
// ship.MergeTries times for one head.
func (m *Manager) shipMerge(ctx context.Context, id string, was *store.WebShip, at shipPlace, req *codehost.Request) error {
	accepted := was.State == shipMerging && was.Reason == ""
	switch ship.MergeNow(was.MergeTries, m.now().Sub(was.MergeAt), accepted) {
	case ship.Wait:
		return nil
	case ship.NeedsYou:
		if was.State != shipNeedsYou {
			m.shipNeedsYou(id, was, "the host did not finish the merge")
		}
		return nil
	}
	if asks, err := at.repo.AsksChanges(ctx, req.Number); err != nil {
		return err
	} else if asks {
		m.shipTo(id, was, shipWaiting, shipDiscussions)
		return nil
	}
	if !m.updateShip(id, was, func(w *store.WebShip) {
		w.State, w.Reason = shipMerging, ""
		w.MergeTries++
		w.MergeAt = m.now()
	}) {
		return nil
	}
	mergeErr := req.Merge(ctx)
	m.logThread(id, "ship: merge", "merge_request", req.Ref, "error", mergeErr)
	v, err := at.repo.State(ctx, req.Number)
	switch {
	case err == nil && v.State != codehost.Open:
		m.shipEnded(ctx, id, was, at, v)
		return nil
	case mergeErr != nil && was.MergeTries >= ship.MergeTries:
		m.shipNeedsYou(id, was, "the merge was refused: "+shortError(mergeErr))
	case mergeErr != nil:
		m.shipTo(id, was, shipMerging, shipRefused)
	}
	return err
}

// shipEnded ends the Ship of a request that is merged or closed. After a
// merge the base is fetched and the merged-work sweep runs, which settles the
// Thread and removes its worktree and branch on its own proof.
func (m *Manager) shipEnded(ctx context.Context, id string, ship *store.WebShip, at shipPlace, v codehost.State) {
	merged := v.State == codehost.Merged
	text := fmt.Sprintf("uam stopped shipping: %s was closed.", ship.Ref)
	if merged {
		text = fmt.Sprintf("%s is merged into %s.", upperFirst(ship.Ref), v.Base)
		if err := fetchBranch(ctx, at.dir, v.Base); err != nil {
			log.Warn("ship: the merged branch was not fetched", "thread", id, "error", err)
		}
		m.count("ships_merged")
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || !s.shipping() || !s.ship.current.StartedAt.Equal(ship.StartedAt) {
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	// With the worktree goes what reads the request, so its last state is this.
	if ship.Number != "" && ship.Number == strconv.FormatInt(s.folder.mergeRequest.IID, 10) {
		s.folder.mergeRequest.State = v.State
	}
	if merged {
		m.noteShipLocked(s, "", text+m.shipReviewNoteLocked(s, v.Head, v.Base))
		m.setShipLocked(s, shipMerged, "")
		m.persistLocked(s)
	} else {
		m.noteShipLocked(s, "", text)
		m.dropShipLocked(s)
	}
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.logThread(id, "ship ended", "merge_request", ship.Ref, "state", v.State)
	if merged {
		m.askAbout(ctx, at.dir, ship.Branch)
		m.settleLanded()
	}
}

// noteShipLocked puts text about s's Ship into the Thread, once for each about.
// The caller holds mu.
func (m *Manager) noteShipLocked(s *webSession, about, text string) {
	m.upsertItemLocked(s, agentapi.Item{ID: "uam-ship-" + strconv.FormatInt(s.ship.current.StartedAt.UnixNano(), 36) + about, Kind: agentapi.ItemNotice, Text: text, Time: m.now()}, true)
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
