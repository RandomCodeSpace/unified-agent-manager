package web

import (
	"cmp"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	// A worktree's size is measured in the background, at most this often,
	// reading at most sizeEntries entries for at most sizeTime.
	sizeTTL     = 10 * time.Minute
	sizeEntries = 1 << 20
	sizeTime    = 30 * time.Second
	// lowDiskShare is the share of free space below which uam warns.
	lowDiskShare = 0.10
)

// DiskInfo is the filesystem holding the folder new worktrees go in. Low is
// set below lowDiskShare free.
type DiskInfo struct {
	FreeBytes  uint64 `json:"free_bytes"`
	TotalBytes uint64 `json:"total_bytes"`
	Low        bool   `json:"low"`
}

type worktreeSize struct {
	bytes   int64
	partial bool
	at      time.Time
}

// diskInfo reads the filesystem holding dir, or its nearest existing
// parent; nil when it cannot.
func diskInfo(dir string) *DiskInfo {
	for {
		if space, err := statDisk(dir); err == nil {
			return space
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return nil
		}
		dir = parent
	}
}

// statDisk is the filesystem holding dir itself; nil when it has no size.
func statDisk(dir string) (*DiskInfo, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return nil, err
	}
	bsize := uint64(st.Bsize) // #nosec G115 -- a block size is never negative; its type differs per platform
	total, free := st.Blocks*bsize, st.Bavail*bsize
	if total == 0 {
		return nil, nil
	}
	return &DiskInfo{FreeBytes: free, TotalBytes: total, Low: float64(free) < lowDiskShare*float64(total)}, nil
}

// Disk is the filesystem holding the home folder, for /api/meta.
// shortcut: worktrees go beside each repository, which may be on another disk; per-project disks if that matters.
func (m *Manager) Disk() *DiskInfo {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	return diskInfo(home)
}

// withSizesLocked gives list the sizes that are known, biggest first, and has
// the unknown and the old ones measured.
func (m *Manager) withSizesLocked(list Worktrees) Worktrees {
	list.Worktrees = slices.Clone(list.Worktrees)
	var stale []string
	for i := range list.Worktrees {
		e := &list.Worktrees[i]
		size, ok := m.worktrees.sizes[e.Path]
		if ok {
			e.SizeBytes, e.SizePartial = &size.bytes, size.partial
		}
		if !ok || time.Since(size.at) > sizeTTL {
			stale = append(stale, e.Path)
		}
	}
	m.measureLocked(stale)
	slices.SortStableFunc(list.Worktrees, func(a, b WorktreeEntry) int {
		var x, y int64
		if a.SizeBytes != nil {
			x = *a.SizeBytes
		}
		if b.SizeBytes != nil {
			y = *b.SizeBytes
		}
		return cmp.Or(cmp.Compare(y, x), strings.Compare(a.Path, b.Path))
	})
	return list
}

// measureLocked queues paths for the background size walk.
func (m *Manager) measureLocked(paths []string) {
	for _, p := range paths {
		if !slices.Contains(m.worktrees.queue, p) {
			m.worktrees.queue = append(m.worktrees.queue, p)
		}
	}
	if m.worktrees.measuring || len(m.worktrees.queue) == 0 || m.closed {
		return
	}
	m.worktrees.measuring = true
	m.wg.Add(1)
	go func() {
		defer log.Recover("worktree measure", &m.mu)
		defer m.wg.Done()
		for {
			m.mu.Lock()
			if len(m.worktrees.queue) == 0 || m.ctx.Err() != nil {
				m.worktrees.measuring = false
				m.mu.Unlock()
				return
			}
			p := m.worktrees.queue[0]
			m.worktrees.queue = m.worktrees.queue[1:]
			m.mu.Unlock()
			bytes, partial := measureDir(m.ctx, p)
			m.mu.Lock()
			if m.worktrees.sizes == nil {
				m.worktrees.sizes = map[string]worktreeSize{}
			}
			// The Threads' summaries carry the size for their branch chips.
			users := m.worktreeThreadsLocked()[p]
			befores := make([]SessionSummary, len(users))
			for i, s := range users {
				befores[i] = m.summaryLocked(s)
			}
			m.worktrees.sizes[p] = worktreeSize{bytes: bytes, partial: partial, at: time.Now()}
			for i, s := range users {
				m.changedLocked(s, befores[i])
			}
			m.mu.Unlock()
		}
	}()
}

// kickWorktreeSizeLocked measures the worktree of s again once its size is
// older than sizeTTL, as a turn of s ended.
func (m *Manager) kickWorktreeSizeLocked(s *webSession) {
	if s.folder.place == nil || s.folder.place.Worktree == "" {
		return
	}
	if size, ok := m.worktrees.sizes[s.folder.place.Worktree]; !ok || time.Since(size.at) > sizeTTL {
		m.measureLocked([]string{s.folder.place.Worktree})
	}
}

// measureOnce measures the worktree at path, which may be about to go, when its
// size is not known: the log of removals says what it freed. It can take a
// while, so the caller does not hold worktrees.ops.
func (m *Manager) measureOnce(path string) {
	m.mu.Lock()
	_, known := m.worktrees.sizes[path]
	m.mu.Unlock()
	if known || !isDir(path) {
		return
	}
	bytes, partial := measureDir(m.ctx, path)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.worktrees.sizes == nil {
		m.worktrees.sizes = map[string]worktreeSize{}
	}
	m.worktrees.sizes[path] = worktreeSize{bytes: bytes, partial: partial, at: time.Now()}
}

// measureDir adds up the regular files under dir, links not followed, and
// says whether it stopped early.
func measureDir(ctx context.Context, dir string) (int64, bool) {
	deadline := time.Now().Add(sizeTime)
	var total int64
	entries := 0
	stopped := errors.New("stopped")
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // unreadable parts are left out
		}
		if entries++; entries > sizeEntries || ctx.Err() != nil || entries%1024 == 0 && time.Now().After(deadline) {
			return stopped
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total, errors.Is(err, stopped)
}
