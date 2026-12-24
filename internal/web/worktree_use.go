package web

import (
	"slices"
)

// worktreeThreadsLocked maps each worktree path to the Threads in it: the
// one made for it and those Run again made there, active ones first, then
// the newest.
func (m *Manager) worktreeThreadsLocked() map[string][]*webSession {
	out := map[string][]*webSession{}
	for _, s := range m.sessions {
		if !s.removed && s.folder.place != nil && s.folder.place.Worktree != "" {
			out[s.folder.place.Worktree] = append(out[s.folder.place.Worktree], s)
		}
	}
	for _, users := range out {
		slices.SortFunc(users, func(a, b *webSession) int {
			if x, y := a.stage == StageActive, b.stage == StageActive; x != y {
				if x {
					return -1
				}
				return 1
			}
			return b.createdAt.Compare(a.createdAt)
		})
	}
	return out
}

// worktreeInUseLocked says whether a Thread is active, or being made, in
// the worktree at path, or a Terminal command runs in it. real is path without
// links (worktreeReservedLocked).
func (m *Manager) worktreeInUseLocked(path, real string) bool {
	users := m.worktreeThreadsLocked()[path]
	return len(users) > 0 && users[0].stage == StageActive || m.worktreeReservedLocked(path, real)
}

// worktreeReservedLocked says whether a Thread is being made in the worktree
// at path or a Terminal command runs in it. real is resolvedPath(path), which
// the caller reads before it takes mu: a slow disk would stop every Thread.
func (m *Manager) worktreeReservedLocked(path, real string) bool {
	if m.worktrees.keep[path] > 0 {
		return true
	}
	for dir := range m.worktrees.held {
		if withinDir(real, dir) {
			return true
		}
	}
	return false
}

// HoldFolder keeps the worktree that the folder claim names is in from being
// removed until release runs. claim runs without mu, while no worktree is
// being removed or made again: it checks the folder, and its error holds
// nothing.
func (c core) HoldFolder(claim func() (string, error)) (release func(), err error) {
	m := c.m
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	dir, err := claim()
	if err != nil {
		return nil, err
	}
	dir = resolvedPath(dir)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.worktrees.held == nil {
		m.worktrees.held = map[string]int{}
	}
	m.worktrees.held[dir]++
	m.sharedSetupLocked(dir)
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.worktrees.held[dir]--; m.worktrees.held[dir] == 0 {
			delete(m.worktrees.held, dir)
		}
	}, nil
}

// holdWorktreeLocked keeps the worktree at path from removal until release
// runs, without mu. The caller holds mu.
func (m *Manager) holdWorktreeLocked(path string) (release func()) {
	if m.worktrees.keep == nil {
		m.worktrees.keep = map[string]int{}
	}
	m.worktrees.keep[path]++
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.worktrees.keep[path]--; m.worktrees.keep[path] <= 0 {
			delete(m.worktrees.keep, path)
		}
	}
}
