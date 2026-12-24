package web

import (
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// Who settled a Task when the owner did not: the quiet-Task sweep, the
// merged-work sweep, or, in records written before it was removed, the done
// check's sweep.
const (
	settledByAuto     = "auto"
	settledByMerged   = "merged"
	settledByReviewed = "reviewed"
)

// autoSettleAfter is how long an active Task stays quiet before the hourly
// sweep settles it; a var for tests. Quiet is measured from updated_at, the
// Task's last activity.
var autoSettleAfter = 7 * 24 * time.Hour

// autoSettle settles every active Task quiet for autoSettleAfter that could
// be settled by hand and waits for nothing (unattendedLocked). Reopen
// restarts its week. The settle is not activity, so updated_at keeps the
// Task's last message.
//
// A Task with unsaved work, by Settle's rule (putAwayWork), or whose own
// worktree is not on its branch (strayed), stays active: each due Task's
// work is read first. So does one being shipped (ship.go), which may wait
// for an approval.
func (m *Manager) autoSettle() {
	m.mu.Lock()
	var due []*webSession
	for _, s := range m.sessions {
		if m.autoSettleableLocked(s) {
			due = append(due, s)
		}
	}
	m.mu.Unlock()
	saved := make(map[*webSession]bool, len(due))
	for _, s := range due {
		if p, _, _ := m.putAwayWork(m.ctx, s); p == nil && m.strayed(m.ctx, s) == nil {
			saved[s] = true
		}
	}
	m.sweepSettle(settledByAuto, func(s *webSession) bool {
		return saved[s] && m.autoSettleableLocked(s)
	})
}

// settleMerged fetches what was merged on the host (fetchMerged) and settles
// the Threads whose work landed (settleLanded).
func (m *Manager) settleMerged() {
	m.fetchMerged(false)
	m.settleLanded()
}

// landCandidate is an active Thread nothing waits on (unattendedLocked), in a
// worktree on a branch uam made for it.
type landCandidate struct {
	s                     *webSession
	id, dir, path, branch string
	// updated are the heads the host replaced for its Ship.
	updated []string
}

func (m *Manager) landCandidates() []landCandidate {
	m.mu.Lock()
	defer m.mu.Unlock()
	var due []landCandidate
	for _, s := range m.sessions {
		p := m.projects[s.projectID]
		if p != nil && s.folder.place != nil && s.folder.place.Worktree != "" && !s.folder.place.Existing && m.unattendedLocked(s) {
			c := landCandidate{s: s, id: s.id, dir: p.Dir, path: s.folder.place.Worktree, branch: s.folder.place.Branch}
			if s.ship.current != nil {
				c.updated = slices.Clone(s.ship.current.Updated)
			}
			due = append(due, c)
		}
	}
	return due
}

// fetchMerged asks the host about the requests of the branches uam made that
// were pushed, so a merge made there is seen (askHosts): those of active
// Threads nothing waits on, and those that finished or deleted Threads left.
// It asks about at most maxHostAsks of them, each only when the answer can be
// new (askDue); on the owner's click (now) about maxOwnerAsks.
func (m *Manager) fetchMerged(now bool) {
	landing := map[string]bool{}
	for _, c := range m.landCandidates() {
		landing[c.branch] = true
	}
	var asks []hostAsk
	for _, repo := range m.projectRepos(m.ctx) {
		branches, _, _ := m.uamBranches(m.ctx, repo.gitRepo)
		for _, b := range branches {
			m.mu.Lock()
			skip := !b.pushed || !landing[b.name] && m.branchBusyLocked(b.name)
			m.mu.Unlock()
			if !skip && b.made && m.hostSaid(repo.common, b.name).askDue(b.tip, landing[b.name], now, m.now()) {
				asks = append(asks, hostAsk{repo: repo.common, dir: repo.top, branch: b.name, tip: b.tip})
			}
		}
	}
	if now {
		m.askHosts(m.ctx, m.oldestAsks(asks, maxOwnerAsks))
		return
	}
	// Each repository's are together.
	ctx := codehost.ByItself(m.ctx)
	var changed []hostAsk
	for len(asks) > 0 {
		n := len(asks)
		if i := slices.IndexFunc(asks, func(a hostAsk) bool { return a.repo != asks[0].repo }); i > 0 {
			n = i
		}
		changed = append(changed, m.gitLabMerged(ctx, asks[:n])...)
		asks = asks[n:]
	}
	m.askHosts(ctx, m.oldestAsks(changed, maxHostAsks))
}

// settleLanded settles every active Thread nothing waits on (unattendedLocked)
// whose own worktree holds work that is merged (branchProof), without waiting
// for its quiet week. Settling removes the worktree and, on the same proof made
// again, the branch uam made for the Thread (kickWorktreeRemoveLocked).
// It runs in the hourly sweep and after a Ship merged, off every request path,
// and reads the refs on disk and what the host last said (fetchMerged):
// nothing is fetched, and a Project whose default branch is not known is left
// alone.
func (m *Manager) settleLanded() {
	m.worktrees.settling.Lock()
	defer m.worktrees.settling.Unlock()
	due := m.landCandidates()
	if len(due) == 0 {
		return
	}
	defaults := map[string]string{}
	repos := map[string]string{}
	proven := map[*webSession]bool{}
	var kept []string
	for _, c := range due {
		repo, ok := repos[c.dir]
		if !ok {
			repo = repoOf(m.ctx, c.dir)
			repos[c.dir] = repo
		}
		if repo == "" || !m.madeBranch(repo, c.branch) {
			continue
		}
		def, ok := defaults[c.dir]
		if !ok {
			def = readDefaultBranch(m.ctx, c.dir)
			defaults[c.dir] = def
		}
		if def == "" || def == c.branch {
			continue
		}
		m.mu.Lock()
		prepared := m.preparedAtLocked(c.path, nil)
		m.mu.Unlock()
		proof := branchProof(m.ctx, c.path, true, prepared, c.branch, def, m.hostSaid(repo, c.branch), c.updated...)
		if proof.tip != "" {
			proven[c.s] = true
		} else if proof.unproven {
			kept = append(kept, c.id)
		}
	}
	m.mu.Lock()
	if m.worktrees.unproven == nil {
		m.worktrees.unproven = map[string]bool{}
	}
	// Each Thread counts once per run of uam, not once an hour.
	kept = slices.DeleteFunc(kept, func(id string) bool { return m.worktrees.unproven[id] })
	for _, id := range kept {
		m.worktrees.unproven[id] = true
	}
	m.mu.Unlock()
	m.countN("merged_kept", len(kept))
	if len(proven) > 0 {
		m.sweepSettle(settledByMerged, func(s *webSession) bool { return proven[s] && m.unattendedLocked(s) })
	}
}

// sweepSettle settles, as by, every Task settleable reports, then writes
// them once.
func (m *Manager) sweepSettle(by string, settleable func(*webSession) bool) {
	m.mu.Lock()
	var due []*webSession
	for _, s := range m.sessions {
		if settleable(s) {
			due = append(due, s)
		}
	}
	m.mu.Unlock()
	settled := false
	for _, s := range due {
		settled = m.settleOne(s, by, settleable) || settled
	}
	if !settled {
		return
	}
	if err := m.flush(); err != nil {
		log.Warn("persist settled web tasks failed", "by", by, "error", err)
	}
}

// settleOne settles s as by when settleable still holds. A Task whose op is
// held (a prompt, open or stage change) is left for the next sweep.
func (m *Manager) settleOne(s *webSession, by string, settleable func(*webSession) bool) bool {
	if !s.op.TryLock() {
		return false
	}
	defer s.op.Unlock()
	m.mu.Lock()
	if m.closed || !settleable(s) {
		m.mu.Unlock()
		return false
	}
	conv, err := m.restageLocked(s, StageSettled, by)
	m.mu.Unlock()
	if err != nil {
		return false
	}
	m.logThread(s.id, "thread stage changed", "stage", stageName(StageSettled), "by", by)
	m.endCalls(s.id)
	m.count("settle_" + by)
	if conv != nil {
		m.closeConversation(conv)
	}
	return true
}

// autoSettleableLocked reports whether the quiet-Task sweep may settle s now.
func (m *Manager) autoSettleableLocked(s *webSession) bool {
	return m.now().Sub(s.updatedAt) >= autoSettleAfter && !s.shipping() && m.unattendedLocked(s)
}

// unattendedLocked reports whether s is an active Task a sweep may settle:
// Settle would allow it and nothing waits on it, no turn, answer, queue,
// rewind, unseen failure or open page. No sweep settles a pinned Task.
func (m *Manager) unattendedLocked(s *webSession) bool {
	if s.removed || s.pinned || s.stage != StageActive || s.opening != nil {
		return false
	}
	if s.runsOrWaitsLocked() || s.asks.summary() != nil || s.rewindHoldLocked() != nil || failedOrInterrupted(s.state()) && s.unseenEnd {
		return false
	}
	return !m.watchedLocked(s.id)
}
