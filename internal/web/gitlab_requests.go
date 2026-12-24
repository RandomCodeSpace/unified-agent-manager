package web

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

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
func (m *Manager) planShip(id string, v *codehost.State) {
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
		found += fmt.Sprint(v.Checks, v.Hold, v.Pipeline.ID, v.Pipeline.Status, v.Late, v.Dated, v.Notes)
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
// changed, or GitLab checks it. Else nil. A Thread where nothing happened for
// gitLabWatchDay asks nothing.
func (m *Manager) readGitLabReviewed(ctx context.Context, id, dir, branch string) (*codehost.Request, error) {
	gate, err := m.gitLabFound(ctx, dir)
	if err != nil {
		return nil, err
	}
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
func (r *gitLabReviewed) read(ctx context.Context, gate codehost.Repo, merges bool, now time.Time) (*codehost.Request, error) {
	last := *r
	due := last.due(now)
	open, err := gate.OpenRequests(ctx, routineEventPoll)
	if err != nil {
		return nil, err
	}
	r.asked = later(last.asked, now.Add(-routineEventPoll)) // the list can be that old
	if iid, changed := open.Of(r.branch); iid != 0 {
		due = due || iid != last.iid || changed.After(last.dated)
		r.iid, r.dated = iid, changed
	} else if open.All {
		r.iid = 0
	} else if gate.Since(last.asked).Before(open.Oldest) {
		// More requests are open than the list has.
		if iid, err = open.Alone(ctx, r.branch); err != nil {
			return nil, err
		}
		r.iid, r.asked, due = iid, now, true
	}
	if r.iid == 0 {
		r.gitLabWatch = gitLabWatch{}
		return nil, nil
	}
	if !due && (!merges || r.pipeline == last.pipeline) {
		return nil, nil
	}
	req, state, err := gate.ReviewAt(ctx, strconv.FormatInt(r.iid, 10))
	if err != nil {
		return nil, err
	}
	r.dated = later(r.dated, state.Dated)
	switch {
	case req.State != codehost.Open:
		r.iid, r.gitLabWatch = 0, gitLabWatch{}
		return nil, nil
	case merges && state.Settles:
		r.moves("settles", state.Mark, now)
	case merges && req.Unresolved > 0:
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
	return req, nil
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
	changed, from, err := gate.ChangedRequests(ctx, from)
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

// branchMade is when branch was made here, zero when git does not know it.
func branchMade(ctx context.Context, dir, branch string) time.Time {
	out, _ := gitText(ctx, dir, "log", "-g", "--date=unix", "--format=%gd", "refs/heads/"+branch, "--")
	lines := strings.Fields(out)
	if len(lines) == 0 {
		return time.Time{}
	}
	return reflogTime(lines[len(lines)-1])
}
