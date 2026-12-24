package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// gitLabRequest is a merge request as GitLab names it, in a list or by its
// number. A list has no pipeline, and its row can be hours old, but for
// UpdatedAt when it was sorted by that.
type gitLabRequest struct {
	IID          int64              `json:"iid"`
	WebURL       string             `json:"web_url"`
	State        string             `json:"state"`
	SHA          string             `json:"sha"`
	Draft        bool               `json:"draft"`
	Source       int64              `json:"source_project_id"`
	Target       int64              `json:"target_project_id"`
	SourceBranch string             `json:"source_branch"`
	TargetBranch string             `json:"target_branch"`
	Merge        string             `json:"merge_commit_sha"`
	Squash       string             `json:"squash_commit_sha"`
	Status       string             `json:"detailed_merge_status"`
	Check        string             `json:"merge_status"`
	Conflicts    bool               `json:"has_conflicts"`
	Pipeline     *codehost.Pipeline `json:"head_pipeline"`
	ofHead       bool               // Pipeline is (gitLabPipelineOf)
	UpdatedAt    time.Time          `json:"updated_at"`
	Notes        int                `json:"user_notes_count"`
}

// request is mr as the review loop and a Ship know it.
func (mr gitLabRequest) request(gate codehost.Repo) *reviewRequest {
	// "locked" is one that GitLab merges at this moment.
	is := mr.State
	if is != requestMerged && is != requestClosed {
		is = requestOpen
	}
	return &reviewRequest{number: strconv.FormatInt(mr.IID, 10), ref: fmt.Sprintf("merge request !%d", mr.IID), url: gate.SafeURL(mr.WebURL), head: mr.SHA, landed: cmp.Or(mr.Merge, mr.Squash), repo: gate.Arg(), draft: mr.Draft, base: mr.TargetBranch, state: is, on: gate}
}

func readGitLabRequest(ctx context.Context, gate codehost.Repo, number string) (gitLabRequest, error) {
	var mr gitLabRequest
	err := gate.Get(ctx, gate.Endpoint()+"/merge_requests/"+number, &mr, codehost.Ask{})
	if err == nil {
		gate.Shown()
	}
	if err == nil && mr.Pipeline != nil {
		mr.ofHead, err = gitLabPipelineOf(ctx, gate, mr.Pipeline, mr.SHA)
	}
	return mr, err
}

// readGitLabReview reads the open request of branch, checked out in dir, with
// its comments, for the loop or for ship. nil for none, or for one that is as
// the loop knows it.
func (m *Manager) readGitLabReview(ctx context.Context, id, dir, branch string, ship *store.WebShip) (*reviewRequest, *shipState, error) {
	gate, err := m.gitLabFound(ctx, dir)
	if err != nil {
		return nil, nil, err
	}
	if ship == nil {
		req, err := m.readGitLabReviewed(ctx, gate, id, dir, branch)
		return req, nil, err
	}
	if ship.Number != "" {
		mr, req, err := readGitLabRequestOf(ctx, gate, ship.Number)
		if err != nil || req.state == requestOpen && req.base == ship.Base {
			view := mr.ship()
			return req, &view, err
		}
		// Merged, closed or aimed elsewhere, and there can be another.
	}
	reqs, err := gitLabRequests(ctx, gate, requestOpen, branch, false)
	req := pickRequest(reqs, ship.Base)
	if err != nil || req == nil {
		return nil, nil, err
	}
	mr, req, err := readGitLabRequestOf(ctx, gate, req.number)
	if err != nil || req.state != requestOpen {
		return nil, nil, err
	}
	view := mr.ship()
	return req, &view, nil
}

// readGitLabRequestOf reads the request number and its comments. These are read
// each time: GitLab can give a request the same date after a thread of it was
// opened again or resolved.
func readGitLabRequestOf(ctx context.Context, gate codehost.Repo, number string) (gitLabRequest, *reviewRequest, error) {
	mr, err := readGitLabRequest(ctx, gate, number)
	req := mr.request(gate)
	if err == nil && mr.Notes > 0 {
		err = readGitLabNotes(ctx, gate, req)
	}
	return mr, req, err
}

// gitLabFound is the project on a GitLab that the origin of dir names, as GitLab names
// it, unless its host has no credentials now.
func (m *Manager) gitLabFound(ctx context.Context, dir string) (codehost.Repo, error) {
	repo, ok := m.gitLabRepo(ctx, dir)
	if !ok {
		return repo, errors.New("no GitLab origin")
	}
	return repo.FindSignedIn(ctx)
}

// planShip plans the next read of the request of the Thread id's Ship on GitLab
// after one that found v. What waits for a person is read as what runs. When
// nothing changed for gitLabWatchDay it is read each hour, and after
// gitLabShipWaits the owner is told.
func (m *Manager) planShip(id string, v *shipState) {
	ship := m.shipOf(id)
	if ship == nil {
		return
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return
	}
	found := ship.Reason
	if v != nil {
		found += fmt.Sprint(v.checks, v.hold, v.pipeline.ID, v.pipeline.Status, v.late, v.dated, v.notes)
	}
	// Each step of the Ship starts the times anew.
	what := fmt.Sprint(ship.StartedAt.UnixNano(), ship.Number, ship.Head, ship.State, ship.Updates)
	w, now := &s.ship.watch, m.now()
	first := w.since.IsZero() && !ship.StateAt.IsZero()
	if w.stopped { // and somebody asked for this read: another week
		*w = gitLabWatch{}
	}
	w.moves(what, found, now)
	if first { // the wait of before a restart counts
		w.since = ship.StateAt
	}
	quiet := now.Sub(w.since)
	if w.stopped = quiet >= gitLabShipWaits; w.stopped {
		w.next = time.Time{}
	} else if quiet >= gitLabWatchDay {
		w.after(time.Hour, now)
	}
	stopped := w.stopped
	m.mu.Unlock()
	if stopped {
		m.shipNeedsYou(id, ship, shipQuiet)
	}
}

// shipQuiet is why uam does not read a Ship on GitLab any more. A restart goes by
// it, too (stayQuiet).
const shipQuiet = "nothing changed for 7 days, so UAM does not ask GitLab any more. Ship again"

// stayQuiet has a Ship that was not read any more before a restart stay so.
func (s *webSession) stayQuiet() {
	if s.shipping() && s.ship.current.Reason == shipQuiet {
		s.ship.watch = gitLabWatch{since: s.ship.current.StateAt, stopped: true}
	}
}

// nextGitLabRead is when the next Ship or merge request is due (reviewThreads),
// zero for none.
func (m *Manager) nextGitLabRead() (next time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		at := s.loops.gitLabReviewed.next
		if s.shipping() {
			at = s.ship.watch.next
		}
		if !at.IsZero() && at.After(m.now()) && (next.IsZero() || at.Before(next)) {
			next = at
		}
	}
	return next
}

// refreshRequest has the request of the Thread id read again, as its owner
// asked for it: a Ship goes at once and waits only for what GitLab itself said.
func (m *Manager) refreshRequest(id string) {
	m.host.RetryRefused()
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil {
		s.loops.gitLabReviewed, s.ship.holdUntil, s.ship.readForOwner = gitLabReviewed{}, time.Time{}, true
		m.askShipLocked(s)
	}
}

// gitLabReviewed is the open merge request of a Thread's branch as the review
// loop read it last.
type gitLabReviewed struct {
	// gitLabWatch is when it is read again without a new date.
	gitLabWatch
	branch string
	iid    int64     // 0 for none
	dated  time.Time // its last change, as GitLab has it
	// pipeline is the Thread's then (gitLabMonitor.noted), and asked is until when
	// all requests of the branch are known.
	pipeline string
	asked    time.Time
	told     bool // that nothing changes
}

// readGitLabReviewed is the open request of branch when something changed since
// the loop read it for the Thread id: it has a new date in the list, which is
// one for all the Threads of a project, or uam merges it and its pipeline
// changed, or GitLab checks it. Else nil. A Thread where nothing happened for gitLabWatchDay asks nothing.
func (m *Manager) readGitLabReviewed(ctx context.Context, gate codehost.Repo, id, dir, branch string) (*reviewRequest, error) {
	now := m.now()
	m.gitlab.mu.Lock()
	pipeline, start := m.gitlab.noted[id], m.gitLabStart(now)
	var opened time.Time
	if f := m.gitlab.follow[id]; f != nil {
		opened = f.opened
	}
	m.gitlab.mu.Unlock()
	_, pushed := gitLabPushed(ctx, dir, branch)
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return nil, nil
	}
	if s.loops.gitLabReviewed.branch != branch {
		s.loops.gitLabReviewed = gitLabReviewed{branch: branch, gitLabWatch: gitLabWatch{next: start}}
	}
	happened := slices.MaxFunc([]time.Time{opened, s.updatedAt, pushed, s.loops.gitLabReviewed.dated}, time.Time.Compare)
	quiet, told := now.Sub(happened) >= gitLabWatchDay, s.loops.gitLabReviewed.told
	s.loops.gitLabReviewed.told = quiet
	last := s.loops.gitLabReviewed
	m.mu.Unlock()
	if quiet {
		if last.iid != 0 && !told {
			m.noteGitLab(id, fmt.Sprintf("uam-gitlab-mr-%d", last.iid), fmt.Sprintf("Nothing changed on merge request !%d for 24 hours. UAM asks GitLab about it again when you open this thread or push.", last.iid))
		}
		return nil, nil
	}
	if (last.asked.IsZero() || last.what == "error") && !last.due(now) {
		return nil, nil
	}
	next := last
	next.pipeline = pipeline
	req, err := next.read(ctx, gate, m.Settings().MergeWhenGreen, now)
	if err != nil {
		if codehost.Temporary(err) || errors.Is(err, codehost.ErrNoCredentials) {
			return nil, err // it is asked again at the next pass
		}
		next = last
		next.gitLabWatch = gitLabWatch{what: "error", next: now.Add(time.Hour)}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.loops.gitLabReviewed == last {
		s.loops.gitLabReviewed = next
	}
	return req, err
}

// read brings r up to date at now, and returns its request when that changed.
// merges is set when uam merges it once it can be.
func (r *gitLabReviewed) read(ctx context.Context, gate codehost.Repo, merges bool, now time.Time) (*reviewRequest, error) {
	last := *r
	due := last.due(now)
	open, from, err := gitLabOpenRequests(ctx, gate)
	if err != nil {
		return nil, err
	}
	r.asked = later(last.asked, now.Add(-routineEventPoll)) // the list can be that old
	if i := slices.IndexFunc(open, func(mr gitLabRequest) bool { return mr.SourceBranch == r.branch && mr.Source == mr.Target }); i >= 0 {
		due = due || open[i].IID != last.iid || open[i].UpdatedAt.After(last.dated)
		r.iid, r.dated = open[i].IID, open[i].UpdatedAt
	} else if from.IsZero() {
		r.iid = 0
	} else if gate.Since(last.asked).Before(from) {
		// More requests are open than the list has.
		reqs, err := gitLabRequests(ctx, gate, requestOpen, r.branch, false)
		if err != nil {
			return nil, err
		}
		r.iid, r.asked, due = 0, now, true
		if len(reqs) > 0 {
			r.iid, _ = strconv.ParseInt(reqs[0].number, 10, 64)
		}
	}
	if r.iid == 0 {
		r.gitLabWatch = gitLabWatch{}
		return nil, nil
	}
	if !due && (!merges || r.pipeline == last.pipeline) {
		return nil, nil
	}
	mr, req, err := readGitLabRequestOf(ctx, gate, strconv.FormatInt(r.iid, 10))
	if err != nil {
		return nil, err
	}
	r.dated = later(r.dated, mr.UpdatedAt)
	p, found := mr.Pipeline, mr.Status
	if p != nil {
		found += gitLabMark(p.SHA, p)
	}
	switch {
	case req.state != requestOpen:
		r.iid, r.gitLabWatch = 0, gitLabWatch{}
		return nil, nil
	case merges && mr.settles():
		r.moves("settles", found, now)
	case merges && req.unresolved > 0:
		// GitLab gives the request no new date when a thread of it is resolved.
		r.gitLabWatch = gitLabWatch{what: "threads"}
		r.after(gitLabThreads, now)
	case last.over && last.due(now) && r.dated.Equal(last.dated):
		r.gitLabWatch = gitLabWatch{}
	default:
		// A change within a minute of the last one can leave the date as it is.
		r.gitLabWatch = gitLabWatch{over: true}
		r.after(gitLabAfterEnd, now)
	}
	req.green = mr.Status == "mergeable" && mr.ofHead && p.Status == "success"
	return req, nil
}

// settles reports whether GitLab itself still changes what a merge of mr needs,
// without a new date for it: it checks mr, or runs a pipeline of another commit
// than the head, whose own one the Thread follows.
func (mr gitLabRequest) settles() bool {
	if p := mr.Pipeline; p != nil && !p.Ended() {
		return p.SHA != mr.SHA
	}
	return slices.Contains([]string{"checking", "unchecked", "preparing", "ci_still_running", "approvals_syncing"}, mr.Status)
}

// gitLabOpenRequests are the open merge requests of gate's project, the last
// changed first. One answer is for all who ask within some minutes. When there
// are more than one page, those that changed before from are left out.
func gitLabOpenRequests(ctx context.Context, gate codehost.Repo) (mrs []gitLabRequest, from time.Time, err error) {
	err = gate.Get(ctx, gate.Endpoint()+"/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page="+strconv.Itoa(gitLabPageSize), &mrs, codehost.Ask{Keep: routineEventPoll, Refused: true})
	if len(mrs) >= gitLabPageSize {
		from = mrs[len(mrs)-1].UpdatedAt
	}
	return mrs, from, err
}

// gitLabMerged are those of asks, all of one project on GitLab, that the host
// has to be asked about: a request of the branch changed since its last answer.
// One question for the project tells that, and the last answer about the others
// stays. Asked are also a branch of a fork, one whose last question failed, one
// that got a commit since, and one that is older than what the list has.
func (m *Manager) gitLabMerged(ctx context.Context, asks []hostAsk) []hostAsk {
	gate, err := m.gitLabFound(ctx, asks[0].dir)
	if err != nil || gate.ID == 0 || gate.ForkOf != 0 {
		return asks
	}
	now := m.now()
	from, answers := now, make([]hostAnswer, len(asks))
	for i, a := range asks {
		answers[i] = hostAnswer{tip: a.tip}
		if said := m.hostSaid(a.repo, a.branch); said == nil {
			answers[i].at = branchMade(ctx, a.dir, a.branch)
		} else if !said.failed && said.tip == a.tip {
			answers[i] = *said
		}
		if at := answers[i].at; !at.IsZero() && at.Before(from) {
			from = at
		}
	}
	changed, from, err := gitLabChangedRequests(ctx, gate, from)
	if err != nil {
		return asks
	}
	var left []hostAsk
	for i, a := range asks {
		since := gate.Since(answers[i].at)
		if answers[i].at.IsZero() || since.Before(from) || changed[a.branch].After(since) {
			left = append(left, a)
			continue
		}
		answers[i].at = now
		m.rememberHost(a, answers[i])
	}
	return left
}

// gitLabChangedRequests are the branches of gate's project whose merge requests
// changed after since, each with its last change. When there are more than
// gitLabRequestPages of them, those that changed before from are left out.
func gitLabChangedRequests(ctx context.Context, gate codehost.Repo, since time.Time) (changed map[string]time.Time, from time.Time, err error) {
	changed = make(map[string]time.Time)
	query := gate.Endpoint() + "/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=" + strconv.Itoa(gitLabPageSize) + "&updated_after=" + url.QueryEscape(gate.Since(since).UTC().Format(time.RFC3339)) + "&page="
	for page := 1; page <= gitLabRequestPages; page++ {
		var mrs []gitLabRequest
		if err := gate.Get(ctx, query+strconv.Itoa(page), &mrs, codehost.Ask{}); err != nil {
			return nil, from, err
		}
		for _, mr := range mrs {
			if mr.Source == mr.Target {
				changed[mr.SourceBranch] = later(changed[mr.SourceBranch], mr.UpdatedAt)
			}
		}
		if len(mrs) < gitLabPageSize {
			return changed, time.Time{}, nil
		}
		from = mrs[len(mrs)-1].UpdatedAt
	}
	return changed, from, nil
}

// gitLabPageSize is the longest page that GitLab gives.
const gitLabPageSize = 100

// gitLabRequestPages is how long the list of a project's changed requests may be.
const gitLabRequestPages = 3

// branchMade is when branch was made here, zero when git does not know it.
func branchMade(ctx context.Context, dir, branch string) time.Time {
	out, _ := gitText(ctx, dir, "log", "-g", "--date=unix", "--format=%gd", "refs/heads/"+branch, "--")
	lines := strings.Fields(out)
	if len(lines) == 0 {
		return time.Time{}
	}
	return reflogTime(lines[len(lines)-1])
}
