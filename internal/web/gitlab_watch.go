package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// When uam asks GitLab about a Thread. It asks only for a Thread that is on a
// screen or that something automatic works for, and then once when the Thread is
// opened, after a push, at the end of a turn that pushed and on Refresh; between
// these as gitLabWatch says. One answer about the pipelines of a project is for
// all of its Threads. See docs/guide/git-and-gitlab.md "When UAM asks GitLab".
const (
	// gitLabOpenedAgain is how long after a read opening the Thread makes none.
	gitLabOpenedAgain = time.Minute
	// gitLabWatchDay is how long uam follows what does not change.
	gitLabWatchDay = 24 * time.Hour
	// gitLabShipWaits is how long a Ship waits for a person: an approval can take
	// a weekend and a holiday.
	gitLabShipWaits = 7 * 24 * time.Hour
	// gitLabTick is how often the monitor looks which reads are due. It asks
	// nothing by that.
	gitLabTick = 10 * time.Second
	// gitLabNoSignIn is what a gitLabWatch follows that waits for a sign-in, and
	// gitLabUnlisted what its project's shared answer did not have.
	gitLabNoSignIn = "sign-in"
	gitLabUnlisted = "unlisted"
	// gitLabStarting is how long after a start of uam the first reads are spread.
	gitLabStarting = 2 * time.Minute
)

var (
	// gitLabRunning are the times between the reads of what moves, the last of
	// them for all that follow.
	gitLabRunning = []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute}
	// gitLabAfterPush are the times after a push of the reads while GitLab has no
	// pipeline for it, and gitLabAfterEnd that of the one read after the end,
	// which sees a job that somebody started again.
	gitLabAfterPush = []time.Duration{5 * time.Second, time.Minute, 5 * time.Minute}
	gitLabAfterEnd  = 5 * time.Minute
	// gitLabThreads is how often a request that "merge when green" waits for is
	// read while review threads of it are open.
	gitLabThreads = 15 * time.Minute
)

// gitLabEnded reports whether nothing changes a pipeline of this status until
// somebody does something: it has ended, or waits for a person or a date.
func gitLabEnded(status string) bool {
	return slices.Contains([]string{"success", "failed", "canceled", "skipped", "manual", "scheduled"}, status)
}

// gitLabWatch is when something on GitLab is read next.
type gitLabWatch struct {
	// what is followed: another starts the times anew. found is what the last
	// read found of it, for the first time at since.
	what, found string
	since       time.Time
	reads       int       // since it began to move
	next        time.Time // zero when it is not read again
	over        bool      // it had ended at the last read
	stopped     bool      // it did not change for gitLabWatchDay
}

func (w *gitLabWatch) after(d time.Duration, now time.Time) { w.next = now.Add(gitLabSpread(d)) }

func (w *gitLabWatch) due(now time.Time) bool { return !w.next.IsZero() && !w.next.After(now) }

// looked starts another day, because somebody looks at it.
func (w *gitLabWatch) looked(now time.Time) {
	if w.stopped {
		*w = gitLabWatch{}
	}
	w.since = now
}

// moves plans the next read of what moves, after one at now.
func (w *gitLabWatch) moves(what, found string, now time.Time) {
	if w.what != what || w.over {
		*w = gitLabWatch{what: what, found: found, since: now}
	}
	if w.found != found {
		w.found, w.since = found, now
	}
	w.after(gitLabRunning[min(w.reads, len(gitLabRunning)-1)], now)
	w.reads++
	if now.Sub(w.since) >= gitLabWatchDay {
		w.next, w.stopped = time.Time{}, true
	}
}

// ended plans the one read after the end, which a read at now found. at is when
// it ended, which counts for what was not seen to move. A look before that read
// is due does not take its place.
func (w *gitLabWatch) ended(what string, at, now time.Time) {
	seen := w.what == what
	if seen && w.over {
		if w.due(now) {
			w.next = time.Time{}
		}
		return
	}
	*w = gitLabWatch{what: what, since: now, over: true}
	if seen {
		at = now
	}
	if at.Add(gitLabAfterEnd).After(now) {
		w.after(at.Add(gitLabAfterEnd).Sub(now), now)
	}
}

// nothing plans the next read of a commit pushed at at, after one at now that
// found nothing.
func (w *gitLabWatch) nothing(at, now time.Time) {
	*w = gitLabWatch{since: now}
	for _, d := range gitLabAfterPush {
		if at.Add(d).After(now) {
			w.after(at.Add(d).Sub(now), now)
			return
		}
	}
}

// fails plans the next read after one at now that GitLab refused, as of a
// project the account cannot see: that stays so until somebody changes it.
func (w *gitLabWatch) fails(now time.Time) {
	if w.what != "error" {
		*w = gitLabWatch{what: "error", since: now}
	}
	w.after(time.Hour, now)
	if now.Sub(w.since) >= gitLabWatchDay {
		w.next = time.Time{}
	}
}

// gitLabFollow is what uam knows of the pipeline of one Thread's commit.
type gitLabFollow struct {
	gitLabWatch
	// key is the commit, its branch and origin's copy of that, which was pushed
	// at at. pushed is false as long as the commit is not on origin.
	key    string
	at     time.Time
	pushed bool
	// want: the next read is of all that the page shows, the pipeline with its
	// jobs and the merge requests. One that failed is still wanted.
	want bool
	// whole is when all of that was read last, seen when the pipeline was last
	// looked at, and opened when somebody last looked at the Thread.
	whole, seen, opened time.Time
	// project is what the Threads of one project share a read by.
	project string
}

// project tells gate's project from every other one.
func (g glabGate) project() string { return g.glabHost() + "\n" + g.base + "\n" + g.Path }

// gitLabHeld reports whether err is of a request that GitLab or uam's own limit
// for it (gitlab_budget.go) holds back.
func gitLabHeld(err error) bool {
	var waits *gitLabWaits
	var refused *gitLabAPIError
	return errors.As(err, &waits) || errors.As(err, &refused) && refused.StatusCode == http.StatusTooManyRequests
}

// gitLabPushed is origin's commit of branch as the refs on disk have it, and
// when it came there; "" when it was never pushed.
func gitLabPushed(ctx context.Context, dir, branch string) (sha string, at time.Time) {
	ref := "refs/remotes/origin/" + branch
	out, _ := glabGit(ctx, dir, "rev-parse", "--verify", "--quiet", ref)
	if sha = strings.TrimSpace(out); sha == "" {
		return "", at
	}
	// Only the reflog has the time.
	out, _ = glabGit(ctx, dir, "log", "-g", "-1", "--date=unix", "--format=%gd", ref, "--")
	return sha, reflogTime(strings.TrimSpace(out))
}

// reflogTime is the time in a reflog entry's name with --date=unix, such as
// "main@{1766480000}".
func reflogTime(entry string) time.Time {
	_, stamp, _ := strings.Cut(entry, "@{")
	unix, err := strconv.ParseInt(strings.TrimSuffix(stamp, "}"), 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.Unix(unix, 0)
}

// gitLabStart is when something is read first that is not new: now, or later
// while uam starts, so that not all of it is asked in the same second. The
// caller holds gitlab.mu.
func (m *Manager) gitLabStart(now time.Time) time.Time {
	if now.Sub(m.gitlab.start) < gitLabStarting {
		return now.Add(rand.N(gitLabStarting)) // #nosec G404 -- no secret
	}
	return now
}

// followGitLab changes what uam knows of the commit key of gate's project for
// the Thread id, and returns it. A commit or push it did not see before is read
// soon after the push; one that was pushed long ago, or not at all, only when
// the Thread is opened.
func (m *Manager) followGitLab(ctx context.Context, id, key string, gate glabGate, state GitLabPipelineState, change func(*gitLabFollow)) gitLabFollow {
	sha, at := gitLabPushed(ctx, gate.Dir, state.Commit.Branch)
	if sha != "" && sha != state.Commit.SHA {
		if _, err := glabGit(ctx, gate.Dir, "merge-base", "--is-ancestor", state.Commit.SHA, sha); err != nil {
			sha = ""
		}
	}
	key = gitLabStateCacheKey(key, state) + "\n" + sha
	now := m.now()
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	f := m.gitlab.follow[id]
	if f == nil || f.key != key {
		if sha != "" && at.IsZero() { // this repository keeps no reflog
			if at = now; f == nil {
				at = state.Commit.CreatedAt
			}
		}
		next := &gitLabFollow{key: key, at: at, pushed: sha != ""}
		if f != nil {
			next.opened = f.opened
		}
		if f = next; at.After(m.gitlab.start) {
			f.next = at.Add(gitLabAfterPush[0])
		} else if now.Sub(at) < gitLabWatchDay {
			f.next = m.gitLabStart(now)
		}
		if sha == "" {
			f.next = time.Time{}
		}
		if m.gitlab.follow == nil {
			m.gitlab.follow = make(map[string]*gitLabFollow)
		}
		m.gitlab.follow[id] = f
	}
	f.project = gate.project()
	change(f)
	return *f
}

// planGitLab plans the next read of the Thread id's pipeline after one that
// found state, or failed with err; whole is one of all that the page shows.
func (m *Manager) planGitLab(ctx context.Context, id, key string, gate glabGate, state GitLabPipelineState, whole bool, err error) {
	now, until, owner, stopped := m.now(), gate.client().waits(gate), !isByItself(ctx), false
	m.followGitLab(ctx, id, key, gate, state, func(f *gitLabFollow) {
		if owner {
			f.looked(now)
			f.opened = now
		}
		if whole {
			f.want = err != nil
		}
		before := f.stopped
		switch {
		case errors.Is(err, errGitLabNoCredentials):
			if f.gitLabWatch = (gitLabWatch{what: gitLabNoSignIn}); !owner {
				m.glab.rememberNoAuth(gate.glabHost(), now)
			}
		case err != nil && !until.IsZero():
			f.next = until
		case err != nil:
			f.fails(now)
		default:
			if f.seen = state.began; whole {
				f.whole = now
			}
			f.pipeline(state.Pipeline, f.at, now)
		}
		stopped = f.stopped && !before
	})
	if stopped {
		m.noteGitLab(id, fmt.Sprintf("uam-gitlab-%d", state.Pipeline.ID), fmt.Sprintf("Pipeline #%d did not change for 24 hours. UAM asks GitLab about it again when you open this thread, push, or select Refresh.", state.Pipeline.ID))
	}
}

// pipeline plans the next read of a commit pushed at at after one found p.
func (w *gitLabWatch) pipeline(p *GitLabPipeline, at, now time.Time) {
	switch {
	case p == nil:
		w.nothing(at, now)
	case gitLabEnded(p.Status):
		end, err := time.Parse(time.RFC3339, p.UpdatedAt)
		if err != nil {
			end = now
		}
		w.ended(strconv.FormatInt(p.ID, 10), end, now)
	default:
		w.moves(strconv.FormatInt(p.ID, 10), p.Status, now)
	}
}

// gitLabDue is a Thread whose pipeline is followed.
type gitLabDue struct {
	id, key string
	rec     store.WebGitLabCommit
	gate    glabGate
	state   GitLabPipelineState // the last one, with the present commit
	follow  gitLabFollow
	// shown: it is on a screen. asked: a page opened it or a turn of it ended since
	// the last pass, and opened: it was a page.
	shown, asked, opened bool
}

// gitLabLookAtLocked has the monitor look at the Thread id now: a page opened it, or
// a turn of it ended. The caller holds mu.
func (m *Manager) gitLabLookAtLocked(id string, opened bool) {
	if m.gitlab.asked == nil {
		m.gitlab.asked = make(map[string]bool)
	}
	m.gitlab.asked[id] = m.gitlab.asked[id] || opened
	select {
	case m.gitlab.wake <- struct{}{}:
	default:
	}
}

// gitLabForget has changed settings for GitLab apply at once: what was refused
// is asked again.
func (m *Manager) gitLabForget() {
	m.glab.forget()
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	for _, f := range m.gitlab.follow {
		if f.want || f.what == "error" {
			f.next = m.now()
		}
	}
}

// gitLabPass makes the reads of pipelines that are due. With all it looks at
// every Thread that is followed for a new commit or push, which asks git only;
// else at those where something happened, and at the projects of which something
// is due.
func (m *Manager) gitLabPass(ctx context.Context, all bool) {
	now, due := m.now(), make(map[string]bool)
	var threads []gitLabDue
	m.mu.Lock()
	asked, st := m.gitlab.asked, m.settings
	m.gitlab.asked = nil
	m.gitlab.mu.Lock()
	maps.DeleteFunc(m.gitlab.follow, func(id string, _ *gitLabFollow) bool { return m.sessions[id] == nil })
	for id, s := range m.sessions {
		t := gitLabDue{id: id, shown: m.onScreenLocked(id)}
		// The loops act for a Thread in work; an investigation starts for one that
		// is put away too.
		if s.removed || !t.shown && !st.GitLabAutoInvestigate && (s.stage != StageActive || !st.CIFixLoop && !st.MergeWhenGreen) {
			continue
		}
		t.opened, t.asked = asked[id]
		if f := m.gitlab.follow[id]; f != nil {
			if host, _, _ := strings.Cut(f.project, "\n"); f.what == gitLabNoSignIn && !m.glab.noAuthActive(host, now) {
				f.next = now
			}
			t.follow = *f
			due[f.project] = due[f.project] || f.due(now)
		}
		threads = append(threads, t)
	}
	m.gitlab.mu.Unlock()
	m.mu.Unlock()
	projects := make(map[string][]gitLabDue)
	for _, t := range threads {
		if (all || t.asked || due[t.follow.project]) && ctx.Err() == nil && m.gitLabSelected(ctx, &t, st) {
			projects[t.follow.project] = append(projects[t.follow.project], t)
		}
	}
	for _, project := range slices.Sorted(maps.Keys(projects)) {
		if ctx.Err() == nil {
			m.readGitLabProjectThreads(byItself(ctx), projects[project])
		}
	}
}

// gitLabSelected fills t with the commit that is followed and what is known of
// it, and reports whether there is one.
func (m *Manager) gitLabSelected(ctx context.Context, t *gitLabDue, st Settings) bool {
	var err error
	t.key, t.rec, t.gate, t.state, err = m.gitLabSelection(ctx, t.id)
	head := t.state.head
	if err != nil || t.key == "" || head && !t.shown && !st.MergeWhenGreen {
		return false // only uam's own commits are acted on
	}
	if cached, found := m.cachedGitLabState(t.key, t.state); found {
		cached.head = head
		t.state = cached
	}
	// A failed pipeline can have waited for the turn to end.
	p := t.state.Pipeline
	sends := t.asked && st.CIFixLoop && !head && p != nil && p.Status == "failed" && m.ciWanted(t.id, ciPipelineKey(t.gate, p.ID))
	now, until := m.now(), t.gate.client().waits(t.gate)
	t.follow = m.followGitLab(ctx, t.id, t.key, t.gate, t.state, func(f *gitLabFollow) {
		if t.opened {
			f.looked(now)
			f.opened = now
		}
		if t.asked && !t.opened && f.pushed && f.next.IsZero() && !f.seen.IsZero() {
			// The turn can have started a job again or opened a merge request, which
			// starts a pipeline without a push.
			f.next = later(now.Add(gitLabRunning[0]), f.seen.Add(gitLabAfterEnd))
		}
		first := f.whole.IsZero() && !f.want
		if sends || t.shown && (first || t.opened && now.Sub(f.whole) >= gitLabOpenedAgain) {
			f.want, f.next = true, cmp.Or(until, now)
		}
	})
	return true
}

// gitLabMark tells one state of a commit's pipeline from another.
func gitLabMark(sha string, p *GitLabPipeline) string {
	if p == nil {
		return sha
	}
	return fmt.Sprintf("%s %d %s", sha, p.ID, p.Status)
}

// readGitLabProjectThreads makes the reads that are due of threads, all those of
// one project. What a page wants is read for its Thread. All others share one
// question when one of them is due: for the pipelines that changed since they
// were last looked at.
func (m *Manager) readGitLabProjectThreads(ctx context.Context, threads []gitLabDue) {
	now := m.now()
	var rest []gitLabDue
	if !slices.ContainsFunc(threads, func(t gitLabDue) bool { return t.follow.due(now) }) {
		return
	}
	gate, lost := m.gitLabAt(ctx, threads[0].gate)
	since, share := now, false
	for _, t := range threads {
		due := t.follow.due(now)
		t.gate = m.glab.known(t.gate)
		switch {
		case !t.follow.want && t.follow.what != gitLabUnlisted:
			rest, share = append(rest, t), share || due
			if seen := cmp.Or(t.follow.seen, t.follow.at); due && seen.Before(since) {
				since = seen
			}
		case !due:
		case t.follow.want:
			_, _ = m.gitLabState(ctx, t.id, true)
		default:
			project, err := gitLabOwn{}, lost
			if err == nil {
				project, err = readGitLabOrigin(ctx, gate)
			}
			m.gitLabMoved(ctx, t, gitLabMoves{project: project}, now, err)
		}
	}
	if !share {
		return
	}
	moves, err := gitLabMoves{}, lost
	if err == nil {
		moves, err = readGitLabMoves(ctx, gate, since)
	}
	for _, t := range rest {
		m.gitLabMoved(ctx, t, moves, now, err)
	}
}

// keepGitLabState keeps state, read from began on, for the pages that ask for it.
// It reports false when a read that began later is there.
func (m *Manager) keepGitLabState(key string, state GitLabPipelineState) bool {
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	if m.gitlab.cache == nil {
		m.gitlab.cache = make(map[string]GitLabPipelineState)
	}
	key = gitLabStateCacheKey(key, state)
	if m.gitlab.cache[key].began.After(state.began) {
		return false
	}
	m.gitlab.cache[key] = state
	return true
}

// gitLabMoved takes the answer about t's project, asked at now, or the error err
// that all of its Threads got. The jobs are read when somebody looks or uam acts
// on the pipeline: it failed, and the Thread or an investigation has to hear why.
func (m *Manager) gitLabMoved(ctx context.Context, t gitLabDue, moves gitLabMoves, now time.Time, err error) {
	state, old := t.state, t.state.Pipeline
	var p *gitLabPipelineResponse
	if err == nil {
		p = moves.newest(t.rec.SHA, state.Commit.Branch)
		first, due := t.follow.seen.IsZero(), t.follow.due(now)
		if p == nil && !due && (!moves.all || first || t.follow.seen.Before(moves.since)) {
			// The answer does not say it. It is asked alone when it is due.
			if first {
				m.followGitLab(ctx, t.id, t.key, t.gate, state, func(f *gitLabFollow) { f.what = gitLabUnlisted })
			}
			return
		}
		last := t.follow.at.Add(gitLabAfterEnd)
		if p == nil && due && (!moves.all || old == nil && !now.Before(last) && t.follow.seen.Before(last)) {
			// It changed among too many others, or before the push was seen here,
			// which is asked once.
			p, err = gitLabNewest(ctx, t.gate, moves.project, t.rec.SHA, state.Commit.Branch)
		}
	}
	news := p != nil && (old == nil || p.ID > old.ID || p.ID == old.ID && p.Status != old.Status)
	if news && (t.shown || p.Status == "failed" && !state.head) {
		_, _ = m.gitLabState(ctx, t.id, true)
		return
	}
	if gitLabHeld(err) {
		m.planGitLab(ctx, t.id, t.key, t.gate, state, false, err)
		return
	}
	state.began, state.CheckedAt, state.Error = now, &now, ""
	if err != nil {
		t.gate.client().forgetProject(t.gate)
		state.Error = err.Error()
	} else if news {
		p.WebURL = gitLabSafeURL(t.gate, p.WebURL)
		state.Pipeline, state.Jobs, state.projectID = &p.GitLabPipeline, nil, p.ProjectID
	}
	if !m.keepGitLabState(t.key, state) {
		return // somebody selected Refresh in the meantime
	}
	m.planGitLab(ctx, t.id, t.key, t.gate, state, false, err)
	if news || state.Error != t.state.Error {
		m.noteGitLabState(t.id, state)
	}
}

// noteGitLab says text in the Thread id, once for each item.
func (m *Manager) noteGitLab(id, item, text string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil && !s.removed {
		before := m.summaryLocked(s)
		m.upsertItemLocked(s, agentapi.Item{ID: item, Kind: agentapi.ItemNotice, Text: text, Time: m.now()}, true)
		m.changedLocked(s, before)
	}
}
