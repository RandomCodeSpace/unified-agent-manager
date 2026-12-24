package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Settle, Archive and Delete remove a Thread's worktree and keep its branch;
// git refuses a worktree with changes, which then stays until the owner
// removes it in Settings → Worktrees, or its work is merged and nothing is
// left there to lose. Using the Thread again recreates it from the branch. A
// branch uam made goes too once its work is proven merged (branch_sweep.go);
// using the Thread again starts the branch from where that work is. A deleted
// Thread also loses it when git takes it as fully merged (deleteMergedBranch).
const (
	// removedLogFile keeps the last worktrees removed on settling.
	removedLogFile = "web-worktrees-removed.json"
	maxRemovedLog  = 20
	// A worktree's size is measured in the background, at most this often,
	// reading at most sizeEntries entries for at most sizeTime.
	sizeTTL     = 10 * time.Minute
	sizeEntries = 1 << 20
	sizeTime    = 30 * time.Second
	// lowDiskShare is the share of free space below which uam warns.
	lowDiskShare        = 0.10
	codeWorktreeUnsaved = "worktree_unsaved"
)

// DiskInfo is the filesystem holding the folder new worktrees go in. Low is
// set below lowDiskShare free.
type DiskInfo struct {
	FreeBytes  uint64 `json:"free_bytes"`
	TotalBytes uint64 `json:"total_bytes"`
	Low        bool   `json:"low"`
}

// WorktreeEntry is one folder <worktrees folder>/<project>/uam-… and the
// Thread it was made for, if one still has it.
type WorktreeEntry struct {
	Path      string `json:"path"`
	Branch    string `json:"branch,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
	TaskID    string `json:"task_id,omitempty"`
	Thread    string `json:"thread,omitempty"`
	Stage     string `json:"stage,omitempty"`
	// SizeBytes is omitted until measured; SizePartial says the walk
	// stopped early, so the size is at least that.
	SizeBytes   *int64 `json:"size_bytes,omitempty"`
	SizePartial bool   `json:"size_partial,omitempty"`
	// Uncommitted counts the files a removal loses: changed ones, untracked
	// ones, and ignored ones outside regenerable folders. Unpushed counts
	// commits on no remote.
	Uncommitted int `json:"uncommitted"`
	Unpushed    int `json:"unpushed"`
	// Unavailable holds optionRemove while RemoveWorktree would refuse
	// whatever the owner confirms: its Thread is working, it is not on its
	// Thread's branch, it has commits on no branch, git has it locked, or it
	// is no longer a git worktree.
	Unavailable []string `json:"unavailable,omitempty"`
	// Kept says why the clean-up leaves it, when no active Thread has it and
	// its branch is one uam made; URL is the open request it waits for.
	Kept string `json:"kept,omitempty"`
	URL  string `json:"url,omitempty"`
}

// RemovedWorktree is a worktree removed on its own when its Thread settled,
// was archived or deleted. BranchRemoved says its branch was deleted with
// it, its work proven merged.
type RemovedWorktree struct {
	Path          string    `json:"path"`
	Branch        string    `json:"branch"`
	BranchRemoved bool      `json:"branch_removed,omitempty"`
	ProjectID     string    `json:"project_id,omitempty"`
	TaskID        string    `json:"task_id,omitempty"`
	Thread        string    `json:"thread,omitempty"`
	SizeBytes     int64     `json:"size_bytes,omitempty"`
	At            time.Time `json:"at"`
}

// Worktrees answers GET /api/worktrees, biggest first. Root is the folder
// new worktrees go in, DefaultRoot the one used without a setting; the list
// covers every folder worktrees went in. Branches are the ones uam made that
// are in no worktree of the list.
type Worktrees struct {
	Root        string            `json:"root"`
	DefaultRoot string            `json:"default_root,omitempty"`
	Disk        *DiskInfo         `json:"disk,omitempty"`
	Worktrees   []WorktreeEntry   `json:"worktrees"`
	Branches    []KeptBranch      `json:"branches,omitempty"`
	Remote      RemoteBranches    `json:"remote,omitzero"`
	Removed     []RemovedWorktree `json:"removed"`
}

type worktreeSize struct {
	bytes   int64
	partial bool
	at      time.Time
}

// worktreeState is the Manager's worktree bookkeeping: ops serialises
// removing and recreating, sweeping the hourly clean-up (kickFinishedWork),
// settling its settling, and remotes the deletions on origin; logging guards
// the log of removals and its file, and is never taken while holding mu; the
// rest is under mu.
type worktreeState struct {
	ops       sync.Mutex
	sweeping  sync.Mutex
	settling  sync.Mutex
	remotes   sync.Mutex
	logging   sync.Mutex
	sizes     map[string]worktreeSize
	queue     []string
	measuring bool
	removed   []RemovedWorktree
	loaded    bool
	// unreadable is set when the removed log could not be read: the file is
	// kept as it is, not overwritten with only this run's removals.
	unreadable bool
	// keep counts the Threads being made in each worktree (Run again);
	// removal on settling leaves those.
	keep map[string]int
	// held counts the Terminal's commands by the folder they run in, its path
	// without links. It can be below a worktree (HoldFolder).
	held map[string]int
	// ports holds the first port of every range a worktree has
	// (freePortsLocked).
	ports map[int]bool
	// unproven holds the Threads already counted as kept for want of a proof.
	unproven map[string]bool
	// asked is what the host last said about each branch, by repository and
	// name (askHosts).
	asked map[string]hostAnswer
	// askTime replaces hostAskTime (tests).
	askTime time.Duration
	// last is the last list that was read, without its sizes.
	last *Worktrees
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

// SizedWorktrees is the last list with the sizes measured since, for a page
// that only waits for those: it reads no branch again.
func (m *Manager) SizedWorktrees(ctx context.Context) (Worktrees, error) {
	m.mu.Lock()
	last := m.worktrees.last
	if last == nil {
		m.mu.Unlock()
		return m.ListWorktrees(ctx)
	}
	defer m.mu.Unlock()
	return m.withSizesLocked(*last), nil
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

// ListWorktrees lists the worktree folders in every worktrees folder
// (worktreeRoots) with the Thread each belongs to, what is not saved in it
// and its size, measuring unknown or old sizes in the background.
func (m *Manager) ListWorktrees(ctx context.Context) (Worktrees, error) {
	// Root names where new worktrees go: the Copilot CLI's place for them.
	root, _ := m.copilotWorktreeSettings("")
	out := Worktrees{Root: cmp.Or(root, "<repository>/.worktrees/<branch>"), Disk: m.Disk(), Worktrees: []WorktreeEntry{}, Remote: m.remoteBranches(), Removed: m.removedLog()}
	dirs := m.allWorktreeDirs(ctx)
	for _, dir := range dirs {
		out.Worktrees = append(out.Worktrees, WorktreeEntry{Path: dir})
	}
	// A worktree recreated since it was removed on settling is listed once,
	// as it is now.
	out.Removed = slices.DeleteFunc(out.Removed, func(r RemovedWorktree) bool {
		return slices.ContainsFunc(out.Worktrees, func(e WorktreeEntry) bool { return e.Path == r.Path })
	})
	prepared := make([]map[store.WebPreparedFile]bool, len(out.Worktrees))
	m.mu.Lock()
	for i, e := range out.Worktrees {
		prepared[i] = m.preparedAtLocked(e.Path, nil)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for i := range out.Worktrees {
		e := &out.Worktrees[i]
		wg.Go(func() { e.Branch, e.Uncommitted, e.Unpushed = worktreePending(ctx, e.Path, prepared[i]) })
	}
	m.mu.Lock()
	threads := m.worktreeThreadsLocked()
	branches := make([]string, len(out.Worktrees))
	// Path only: the goroutines above are writing the entries' other fields.
	for i := range out.Worktrees {
		if users := threads[out.Worktrees[i].Path]; len(users) > 0 && users[0].folder.place != nil {
			branches[i] = users[0].folder.place.Branch
		}
	}
	m.mu.Unlock()
	held, real := make([]bool, len(out.Worktrees)), make([]string, len(out.Worktrees))
	for i := range out.Worktrees {
		path := out.Worktrees[i].Path
		wg.Go(func() { held[i], real[i] = worktreeHeld(ctx, path, branches[i]), resolvedPath(path) })
	}
	var stays map[string]stay
	wg.Go(func() { stays, out.Branches = m.branchStays(ctx, removableFolders(dirs)) })
	wg.Wait()
	m.mu.Lock()
	defer m.mu.Unlock()
	threads = m.worktreeThreadsLocked()
	for i := range out.Worktrees {
		e := &out.Worktrees[i]
		users := threads[e.Path]
		if len(users) > 0 {
			s := users[0]
			e.TaskID, e.ProjectID, e.Stage = s.id, s.projectID, stageName(s.stage)
			e.Thread = clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)
		}
		if held[i] || m.worktreeReservedLocked(e.Path, real[i]) || slices.ContainsFunc(users, func(s *webSession) bool { return s.settleableLocked() != nil }) {
			e.Unavailable = []string{optionRemove}
		}
		e.finishedStay(stays[e.Path])
	}
	m.worktrees.last = &out
	return m.withSizesLocked(out), nil
}

// allWorktreeDirs are the worktrees uam made that are on disk: the
// Threads' own, those git lists for a Project's repository on a branch uam
// made (madeBranch), and the uam-… folders in the worktrees folders earlier versions
// used.
//
// A folder holding a Project or the folder of a Thread not in its own
// worktree is never one, whatever its branch: a Project may itself be a
// linked worktree on a branch uam made. Each worktree is listed once, by the
// path its Thread knows it by: git lists resolved paths, a Thread keeps the
// one it was made with.
func (m *Manager) allWorktreeDirs(ctx context.Context) []string {
	var paths, dirs []string
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && s.folder.place != nil && s.folder.place.Worktree != "" {
			paths = append(paths, s.folder.place.Worktree)
		}
	}
	for _, p := range m.projects {
		if !p.Scratch { // No Project's root is in no repository
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	kept := m.homeDirs()
	for _, root := range m.worktreeRoots() {
		paths = append(paths, worktreeDirs(root)...)
	}
	for _, dir := range dirs {
		paths = append(paths, m.uamWorktrees(ctx, dir)...)
	}
	var out []string
	seen := map[string]bool{}
	for _, path := range paths {
		real := resolvedPath(path)
		info, err := lstatInParent(path)
		if seen[real] || err != nil || !info.IsDir() || slices.ContainsFunc(kept, func(dir string) bool { return withinDir(real, dir) }) {
			continue
		}
		seen[real] = true
		out = append(out, path)
	}
	slices.Sort(out)
	return out
}

// homeDirs are the folders of the Projects and of the Threads that have no
// worktree of their own, resolved: no worktree that holds one is removed.
func (m *Manager) homeDirs() []string {
	var dirs []string
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && (s.folder.place == nil || s.folder.place.Worktree == "") {
			dirs = append(dirs, s.workdir)
		}
	}
	for _, p := range m.projects {
		if !p.Scratch {
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	for i, dir := range dirs {
		dirs[i] = resolvedPath(dir)
	}
	return dirs
}

// uamWorktrees are the linked worktrees git lists for the repository
// holding dir that are on a branch uam made (madeBranch) or on one with a uam/
// name, as versions before the record made them; the main worktree is the
// Project's own folder and never one of them. The list shows them all: only
// the owner's click takes one on a branch uam does not know.
func (m *Manager) uamWorktrees(ctx context.Context, dir string) []string {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return nil
	}
	raw, code, _, err := runGit(ctx, repo.git, dir, maxStatusBytes, "worktree", "list", "--porcelain", "-z")
	if err != nil || code != 0 {
		return nil
	}
	var out []string
	path, n := "", 0
	for field := range strings.SplitSeq(string(raw), "\x00") {
		if p, ok := strings.CutPrefix(field, "worktree "); ok {
			path, n = p, n+1
		} else if branch, ok := strings.CutPrefix(field, "branch refs/heads/"); ok && n > 1 && (strings.HasPrefix(branch, legacyBranchPrefix) || m.madeBranch(repo.common, branch)) {
			out = append(out, path)
		}
	}
	return out
}

// worktreeDirs are the folders uam-… two levels under root, links left out:
// the names uam gives worktrees (makeWorktree), so a folder the owner chose
// for worktrees lists none of its other folders.
func worktreeDirs(root string) []string {
	var out []string
	projects, _ := os.ReadDir(root)
	for _, p := range projects {
		if !p.IsDir() {
			continue
		}
		trees, _ := os.ReadDir(filepath.Join(root, p.Name()))
		for _, t := range trees {
			if t.IsDir() && strings.HasPrefix(t.Name(), worktreeFolderPrefix) {
				out = append(out, filepath.Join(root, p.Name(), t.Name()))
			}
		}
	}
	return out
}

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

// worktreePending reads the branch of the worktree at dir, its files a
// removal would lose (changed, untracked, and ignored ones to keep, which
// those in prepared are not) and its commits on no remote.
func worktreePending(ctx context.Context, dir string, prepared map[store.WebPreparedFile]bool) (branch string, uncommitted, unpushed int) {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return "", 0, 0
	}
	branch, _ = readBranch(ctx, dir)
	if entries, _, err := repo.status(ctx); err == nil {
		uncommitted = len(entries)
	}
	if n, err := ignoredToKeep(ctx, repo.git, repo.top, prepared); err == nil {
		uncommitted += n
	}
	// Without a remote there is nowhere to push (readGitPending).
	if remotes, code, _, err := runGit(ctx, repo.git, repo.top, 64<<10, "remote"); err != nil || code != 0 || len(strings.Fields(string(remotes))) == 0 {
		return branch, uncommitted, 0
	}
	if out, code, _, err := runGit(ctx, repo.git, repo.top, 64, "rev-list", "--count", "HEAD", "--not", "--remotes"); err == nil && code == 0 {
		unpushed, _ = strconv.Atoi(strings.TrimSpace(string(out)))
	}
	return branch, uncommitted, unpushed
}

// worktreeHeld reports what keeps the folder at path, the worktree of a
// Thread on branch ("" for none), from being removed whatever the owner
// confirms: git no longer reads it as a worktree (its repository moved or
// was deleted), git has it locked, or its commits would go with it
// (commitsAtRisk).
func worktreeHeld(ctx context.Context, path, branch string) bool {
	repo, _, err := openRepo(ctx, path)
	if err != nil {
		return false // git could not tell: Remove says why if it fails
	}
	// A folder inside a repository that is no worktree of its own reads as that repository.
	if repo == nil || realPath(repo.top) != realPath(path) {
		return true
	}
	lock, code, _, err := runGit(ctx, repo.git, path, 4096, "rev-parse", "--path-format=absolute", "--git-path", "locked")
	if err == nil && code == 0 {
		if _, err := os.Lstat(strings.TrimSpace(string(lock))); err == nil {
			return true
		}
	}
	return commitsAtRisk(ctx, path, branch) != nil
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

// regenerable names the folders whose ignored content an install, a build or
// a test run makes again. An ignored file anywhere else may be the only copy.
var regenerable = map[string]bool{
	"node_modules": true, "dist": true, "build": true, "bin": true, "target": true,
	".venv": true, "venv": true, "__pycache__": true,
	".cache": true, ".pytest_cache": true, ".mypy_cache": true, ".ruff_cache": true, ".tox": true,
	".gradle": true, ".next": true, ".turbo": true,
	"coverage": true, "test-results": true, "playwright-report": true, ".DS_Store": true,
}

// specKitPointer is the ignored file with the feature a checkout is at. Spec
// Kit writes it again with each feature, and no commit can have it.
const specKitPointer = "/.specify/feature.json"

// ignoredToKeep counts the ignored paths in the worktree at dir that are
// outside regenerable folders and hold more than prepared files, as the
// preparation of the worktree left them (preparedSet): git removes a worktree
// holding them without a word. An ignored folder counts once, and a list too
// long to read as one more.
func ignoredToKeep(ctx context.Context, git, dir string, prepared map[store.WebPreparedFile]bool) (int, error) {
	paths, cut, err := ignoredPaths(ctx, git, dir)
	if err != nil {
		return 0, err
	}
	n := len(paths)
	if cut {
		n++
	}
	if n == 0 || len(prepared) == 0 {
		return n, nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return n, nil // what cannot be read is kept
	}
	defer func() { _ = root.Close() }()
	for _, path := range paths {
		if eachFile(root, path, func(name string) bool {
			hash, _ := fileHash(root, name)
			return prepared[store.WebPreparedFile{Path: name, Hash: hash}]
		}) {
			n--
		}
	}
	return n, nil
}

// ignoredPaths lists the ignored paths in the worktree at dir outside
// regenerable folders and specKitPointer, a folder ending with a slash; cut is set when the list
// was too long to read.
func ignoredPaths(ctx context.Context, git, dir string) (paths []string, cut bool, err error) {
	out, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes+1, "status", "--porcelain=v1", "-z", "--ignored=matching")
	if err != nil {
		return nil, false, err
	}
	if code != 0 {
		return nil, false, newError(http.StatusBadGateway, "git status failed: %s", gitMessage(stderr))
	}
	for field := range strings.SplitSeq(string(out), "\x00") {
		if path, ok := strings.CutPrefix(field, "!! "); ok && !strings.HasSuffix("/"+path, specKitPointer) && !slices.ContainsFunc(strings.Split(strings.TrimSuffix(path, "/"), "/"), func(part string) bool { return regenerable[part] }) {
			paths = append(paths, path)
		}
	}
	return paths, len(out) > maxStatusBytes, nil
}

// offBranch refuses removing or putting away the worktree at path, made for
// a Thread on branch, while its HEAD is not on that branch: commits made on
// a detached HEAD are on no branch and go with the worktree, and reopening
// would bring back the branch without the work made on another. nil when
// HEAD is on branch, the folder is gone, or path or branch is empty (not a
// Thread's worktree). A git failure refuses too.
func offBranch(ctx context.Context, path, branch string) error {
	if path == "" || branch == "" {
		return nil
	}
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	git, err := lookGit()
	if err != nil {
		return err
	}
	out, code, stderr, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "HEAD")
	if err != nil {
		return err
	}
	head := strings.TrimSpace(string(out))
	switch {
	case code == 0 && head == "refs/heads/"+branch:
		return nil
	case code == 0:
		return newError(http.StatusConflict, "This thread's worktree is on %s, not on its branch %s. Switch it back to %s first.", clipRunes(displaytext.Sanitize(strings.TrimPrefix(head, "refs/heads/")), maxNameRunes), branch, branch)
	case code == 1: // --quiet: HEAD is not a symbolic ref
		return newError(http.StatusConflict, "This thread's worktree is on a detached HEAD, not on its branch %s: commits made there are on no branch and would be lost with the worktree. Put them on a branch or switch back to %s first.", branch, branch)
	}
	return newError(http.StatusConflict, "git could not tell which branch this thread's worktree is on: %s", gitMessage(stderr))
}

// commitsAtRisk refuses removing the worktree at path while that would lose
// commits: a Thread's, on branch, that is not on it (offBranch), and one of no
// Thread, branch "", whose detached HEAD is on no branch or tag.
func commitsAtRisk(ctx context.Context, path, branch string) error {
	if branch != "" {
		return offBranch(ctx, path, branch)
	}
	git, err := lookGit()
	if err != nil {
		return err
	}
	_, code, stderr, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "HEAD")
	if err != nil {
		return err
	}
	if code == 0 {
		return nil // on a branch, which stays
	}
	var refs []byte
	if code == 1 { // --quiet: HEAD is not a symbolic ref
		if refs, code, stderr, err = runGit(ctx, git, path, 4096, "for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes", "refs/tags"); err != nil {
			return err
		}
	}
	switch {
	case code != 0:
		return newError(http.StatusConflict, "git could not tell whether this worktree has commits on no branch: %s", gitMessage(stderr))
	case len(refs) == 0:
		return newError(http.StatusConflict, "This worktree is on a detached HEAD with commits that are on no branch and would be lost with it. Put them on a branch first.")
	}
	return nil
}

// removeWorktree removes the worktree at path and keeps its branch. It refuses
// one whose commits would go with it (commitsAtRisk); branch is "" for a
// worktree of no Thread. Without force git refuses one with changed or
// untracked files, and this one with ignored files to keep, those not in
// prepared.
func removeWorktree(ctx context.Context, path, branch string, force bool, prepared map[store.WebPreparedFile]bool) error {
	git, err := lookGit()
	if err != nil {
		return err
	}
	common, code, stderr, err := runGit(ctx, git, path, 4096, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return err
	}
	if code != 0 {
		return newError(http.StatusConflict, "%s is not a git worktree: %s", path, gitMessage(stderr))
	}
	if err := commitsAtRisk(ctx, path, branch); err != nil {
		return err
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	} else if n, err := ignoredToKeep(ctx, git, path, prepared); err != nil {
		return err
	} else if n > 0 {
		return newError(http.StatusConflict, "%d ignored %s would be lost", n, plural(n, "file or folder", "files or folders"))
	}
	if _, err := runGitWrite(ctx, strings.TrimSpace(string(common)), nil, append(args, path)...); err != nil {
		return gitFailed("Could not remove the worktree", err)
	}
	return nil
}

// kickWorktreeRemoveLocked removes s's worktree in the background, as its
// Thread settled, was archived or deleted. One with changes, or not on the
// Thread's branch (offBranch), is kept. The branch goes with it when its work
// is proven merged, by the refs on disk or one question to the host
// (askAbout), which the sweep that settles a Thread has asked already. A
// deleted Thread can never use its branch again, so that one also goes when git
// takes it as fully merged (removeThreadBranch).
func (m *Manager) kickWorktreeRemoveLocked(s *webSession) {
	if m.closed || s.folder.place == nil || s.folder.place.Worktree == "" {
		return
	}
	put := threadPutAway{place: *s.folder.clonedPlace(), deleted: s.removed}
	if !put.deleted {
		put.place.PortBase = 0 // the Thread has its ports, and can have others by then
	}
	if p := m.projects[s.projectID]; p != nil && !put.place.Existing {
		put.dir = p.Dir
	}
	if s.ship.current != nil {
		put.updated = slices.Clone(s.ship.current.Updated)
	}
	put.log = RemovedWorktree{ProjectID: s.projectID, TaskID: s.id, Thread: clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)}
	asked := s.stage == StageSettled && s.settle.by == settledByMerged
	m.wg.Add(1)
	go func() {
		defer log.Recover("worktree remove", &m.mu)
		defer m.wg.Done()
		defer m.deleteRemoteBranches()
		if put.dir != "" {
			if put.deleted && strings.HasPrefix(put.place.Branch, legacyBranchPrefix) && ownBranch(&put.place) != "" {
				// The last Thread that says so is gone (madeBranch).
				m.recordBranch(repoOf(m.ctx, put.dir), put.place.Branch)
			}
			if !asked {
				m.askAbout(m.ctx, put.dir, put.place.Branch) // before the lock: it can take a while
			}
		}
		if m.removeThreadWorktree(put) || put.dir == "" {
			return
		}
		// Settling removed the worktree earlier; the branch is all that is left.
		m.removeLandedBranch(put.dir, put.place.Branch)
	}()
}

// threadPutAway is what removeThreadWorktree needs of a Thread put away, as it
// was then.
type threadPutAway struct {
	place store.WebPlace
	// dir is its Project's folder, "" when its branch is not uam's to take.
	dir     string
	deleted bool
	// updated are the heads the host replaced for its Ship.
	updated []string
	// log says whose worktree it was, for the log of removals.
	log RemovedWorktree
}

// removeThreadWorktree removes the worktree of a Thread put away, and the
// branch with it when that is proven merged now. It reports whether the folder
// was there.
func (m *Manager) removeThreadWorktree(put threadPutAway) bool {
	path, branch := put.place.Worktree, put.place.Branch
	m.measureOnce(path)
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	if info, err := lstatInParent(path); err != nil || !info.IsDir() {
		if !errors.Is(err, fs.ErrNotExist) {
			m.logThread(put.log.TaskID, "worktree and branch kept", "reason", "its folder cannot be read")
			return true
		}
		m.mu.Lock()
		m.forgetWorktreeLocked(path, put.place.PortBase) // it may have been removed by hand
		m.mu.Unlock()
		return put.deleted && m.removeThreadBranch(put.dir, path, branch)
	}
	var repo *gitRepo
	if put.dir != "" {
		repo, _, _ = openRepo(m.ctx, put.dir)
	}
	proof := mergeProof{kept: "UAM did not make it, or its project is gone"}
	if repo != nil && m.madeBranch(repo.common, branch) {
		// Read while the worktree is there: its HEAD's reflog goes with it.
		// What the sweep read before can be old: a commit made since then
		// would go too.
		m.mu.Lock()
		prepared := m.preparedAtLocked(path, &put.place)
		m.mu.Unlock()
		proof = branchProof(m.ctx, path, true, prepared, branch, readDefaultBranch(m.ctx, put.dir), m.hostSaid(repo.common, branch), put.updated...)
	}
	removed, ok := m.takeWorktree(path, branch, &put.place)
	if !ok {
		return true
	}
	removed.ProjectID, removed.TaskID, removed.Thread = put.log.ProjectID, put.log.TaskID, put.log.Thread
	m.logThread(removed.TaskID, "worktree removed", "path", path, "reason", "the thread is put away")
	removed.BranchRemoved = proof.tip != "" && m.takeMergedBranch(repo, branch, proof) ||
		put.deleted && m.removeThreadBranch(put.dir, path, branch)
	if !removed.BranchRemoved {
		m.logThread(put.log.TaskID, "branch kept", "branch", branch, "reason", cmp.Or(proof.kept, "it is needed, or git refused"))
	}
	m.logRemoved(removed)
	return true
}

// lstatInParent is os.Lstat of path, which cannot name a place outside its
// parent folder.
func lstatInParent(path string) (fs.FileInfo, error) {
	parent, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	defer func() { _ = parent.Close() }()
	return parent.Lstat(filepath.Base(path))
}

// removeThreadBranch deletes branch, which uam made for a Thread now deleted,
// in the repository of the Project in dir, once the Thread's worktree at
// path is gone and no other Thread has it (deleteMergedBranch), and says
// whether it did.
func (m *Manager) removeThreadBranch(dir, path, branch string) bool {
	m.mu.Lock()
	shared := len(m.worktreeThreadsLocked()[path]) > 0 || m.worktrees.keep[path] > 0
	m.mu.Unlock()
	common := repoOf(m.ctx, dir)
	if shared || common == "" {
		return false
	}
	// A folder deleted by hand is still registered until pruned, and holds the branch.
	_, _ = runGitWrite(m.ctx, common, nil, "worktree", "prune")
	return m.deleteMergedBranch(m.ctx, common, branch)
}

// deleteMergedBranch deletes branch in the repository whose common git
// directory is common, when uam made it (madeBranch), nothing needs it
// (branchNeeded) and git itself takes it as fully merged (git branch -d: in its
// upstream, else in the repository's HEAD), drops its record and says whether
// it did. git refuses one with commits found nowhere else, and one checked out
// in a worktree: both stay. A copy on origin goes only once that commit is
// proven merged there (leaveRemote): the upstream that has it can be that copy
// itself. The caller holds worktrees.ops.
func (m *Manager) deleteMergedBranch(ctx context.Context, common, branch string) bool {
	if !m.madeBranch(common, branch) || m.branchNeeded(branch) {
		return false
	}
	git, err := lookGit()
	if err != nil {
		return false
	}
	repo := &gitRepo{git: git, top: common, common: common} // the refs need no checkout
	tip := branchTip(ctx, repo, branch)
	moves, _ := branchMoves(gitAnswer(ctx, repo), branch)
	if _, err := runGitWrite(ctx, common, nil, "branch", "-d", branch); err != nil {
		log.Info("branch kept: git does not take it as merged", "branch", branch)
		return false
	}
	m.forgetBranch(common, branch)
	m.count("merged_removed")
	log.Info("merged branch removed", "branch", branch)
	if held, _ := reflogCommits(moves, false); movedSince(held, tip) {
		m.leaveRemote(repo, branch, tip)
	}
	return true
}

// headBranch is the branch checked out in the worktree at path, "" for none
// or when git cannot tell. Unlike readBranch it waits as long as ctx does.
func headBranch(ctx context.Context, path string) string {
	git, err := lookGit()
	if err != nil {
		return ""
	}
	out, code, _, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || code != 0 {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// markBranchRemoved records on the Threads of the repository repo (a common
// git directory) whose place is branch that uam deleted it
// (store.WebPlace.BranchRemoved), and the branch its work was merged into when
// that is not the default one.
func (m *Manager) markBranchRemoved(repo, branch, into string) {
	m.mu.Lock()
	var dirs []string
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && !s.removed && s.folder.place != nil && s.folder.place.Branch == branch && !s.folder.place.Existing {
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	same := map[string]bool{}
	for _, dir := range dirs {
		same[dir] = repoOf(m.ctx, dir) == repo
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && same[p.Dir] && !s.removed && s.folder.place != nil && s.folder.place.Branch == branch && !s.folder.place.Existing {
			before := m.summaryLocked(s)
			s.folder.place.BranchRemoved, s.folder.place.MergedInto = true, into
			m.changedLocked(s, before)
		}
	}
}

// kickForkWorktreesRemoveLocked removes in the background the worktrees and
// branches made for branch requests that were dismissed or lost their
// source. One a Thread uses, with changes, or not on its branch (offBranch)
// is kept, and so is a branch with commits since the fork's start.
func (m *Manager) kickForkWorktreesRemoveLocked(forks []store.WebFork) {
	for _, fork := range forks {
		if m.closed || fork.Place == nil || fork.Place.Worktree == "" {
			continue
		}
		path, branch, dir, start, prepared := fork.Place.Worktree, fork.Place.Branch, fork.Workdir, fork.Start, preparedSet(fork.Place)
		m.wg.Add(1)
		go func() {
			defer log.Recover("branch request worktree remove", &m.mu)
			defer m.wg.Done()
			m.worktrees.ops.Lock()
			defer m.worktrees.ops.Unlock()
			if info, err := os.Lstat(path); err != nil || !info.IsDir() {
				return
			}
			m.mu.Lock()
			inUse := m.worktrees.keep[path] > 0 || len(m.worktreeThreadsLocked()[path]) > 0
			m.mu.Unlock()
			if inUse {
				return
			}
			if err := removeWorktree(m.ctx, path, branch, false, prepared); err != nil {
				log.Info("branch request worktree kept", "path", path, "error", err)
				return
			}
			log.Info("branch request worktree removed", "path", path)
			m.mu.Lock()
			m.forgetWorktreeLocked(path, fork.Place.PortBase)
			m.mu.Unlock()
			repo, _, err := openRepo(m.ctx, dir)
			if err != nil || repo == nil || m.branchNeeded(branch) {
				return
			}
			tip := branchTip(m.ctx, repo, branch)
			if ahead := commitsSince(m.ctx, dir, start, tip); ahead != "0" {
				log.Info("branch request branch kept: it has commits since the fork or they could not be counted", "branch", branch, "commits", ahead)
				return
			}
			if err := m.deleteMadeBranch(m.ctx, repo, branch, tip); err != nil {
				log.Warn("branch request branch not removed", "branch", branch, "error", err)
			}
		}()
	}
}

// commitsSince counts the commits on branch since start in the repository
// at dir, or says why it could not.
func commitsSince(ctx context.Context, dir, start, branch string) string {
	git, err := lookGit()
	if err != nil || start == "" {
		return "unknown"
	}
	out, code, stderr, err := runGit(ctx, git, dir, 4096, "rev-list", "--count", "--end-of-options", start+".."+branch)
	if err != nil {
		return "unknown: " + shortError(err)
	}
	if code != 0 {
		return "unknown: " + gitMessage(stderr)
	}
	return strings.TrimSpace(string(out))
}

// errNoWorktree marks an open that failed because the Thread's worktree
// could not be brought back.
var errNoWorktree = errors.New("could not restore this thread's worktree")

// restoreWorktree recreates the worktree of a Thread that goes on from its
// branch when it was removed, before its conversation opens there, or says
// why it could not (errNoWorktree). The caller holds s.op, and keeps the
// worktree of a Thread that is not active yet (holdWorktreeLocked).
func (m *Manager) restoreWorktree(ctx context.Context, s *webSession) error {
	m.mu.Lock()
	var path, branch, dir string
	existing := false
	place, project, workdir := s.folder.clonedPlace(), s.projectID, s.workdir
	if place != nil && place.Worktree != "" {
		path, branch, existing = place.Worktree, place.Branch, place.Existing
		if p := m.projects[project]; p != nil {
			dir = p.Dir
		}
	}
	m.mu.Unlock()
	if path == "" || dir == "" {
		return nil
	}
	// A sweep already removing the branch records that fact under ops.
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	m.mu.Lock()
	removed, into := false, ""
	if s.folder.place != nil {
		removed, into = s.folder.place.BranchRemoved, s.folder.place.MergedInto
	}
	m.mu.Unlock()
	made, err := m.recreateWorktree(ctx, dir, path, branch, existing, removed, into)
	if err != nil {
		log.Warn("web thread worktree not recreated", "thread", s.id, "path", path, "error", err)
		return fmt.Errorf("%w: %w", errNoWorktree, err)
	}
	if made {
		m.logThread(s.id, "worktree made again", "path", path, "branch", branch)
		// A new checkout: what the first one was given went with it.
		m.prepareWorktree(ctx, Project{ID: project, Dir: dir}, workdir, place)
		m.mu.Lock()
		s.folder.place.CopyNote = place.CopyNote
		m.persistLocked(s)
		m.mu.Unlock()
	}
	if removed {
		// The branch exists again; a later loss is no longer uam's doing.
		m.mu.Lock()
		if s.folder.place != nil && s.folder.place.BranchRemoved {
			before := m.summaryLocked(s)
			s.folder.place.BranchRemoved, s.folder.place.MergedInto = false, ""
			m.changedLocked(s, before)
		}
		m.mu.Unlock()
	}
	return nil
}

// uamRemovedBranch says whether the newest logged removal of the worktree at
// path took branch with it (removeMergedBranch).
// shortcut: the log keeps maxRemovedLog removals, so a branch removed before
// those reads as not removed by uam; record it on the Thread if that bites.
func (m *Manager) uamRemovedBranch(path, branch string) bool {
	for _, r := range m.removedLog() {
		if r.Path == path && r.Branch == branch {
			return r.BranchRemoved
		}
	}
	return false
}

// worktreeBase is the ref the removed worktree at path is made again from:
// its branch. A branch uam removed once its work was merged (uamRemovedBranch)
// is made again from the branch that holds that work (mergedStart). One gone any
// other way is not, nor an existing branch the owner chose: a new branch would
// stand in for work that may not be merged.
func (m *Manager) worktreeBase(ctx context.Context, repo *gitRepo, path, branch string, existing, removed bool, into string) (string, error) {
	base := "refs/heads/" + branch
	switch {
	case refExists(ctx, repo, base):
		return base, nil
	case existing:
		return "", newError(http.StatusConflict, "the branch %s is gone, so its worktree cannot be recreated", clipRunes(displaytext.Sanitize(branch), maxDetailRunes))
	case !removed && !m.uamRemovedBranch(path, branch):
		return "", newError(http.StatusConflict, "branch %s is gone, and uam has no record of removing it. Create it again (git branch %s <commit>) to use this thread.", branch, branch)
	}
	if start := mergedStart(ctx, repo, into); start != "" {
		return start, nil
	}
	return base, nil // git says what is missing
}

// recreateWorktree adds the worktree at path back on branch, in the
// repository holding dir, when it was removed, and says whether it did. A
// branch that is gone is made again when worktreeBase has what it held. The
// caller holds worktrees.ops.
func (m *Manager) recreateWorktree(ctx context.Context, dir, path, branch string, existing, removed bool, into string) (made bool, err error) {
	if _, err := lstatInParent(path); !errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	repo, reason, err := openRepo(ctx, dir)
	if err != nil {
		return false, err
	}
	if repo == nil {
		return false, newError(http.StatusConflict, "%s", reason)
	}
	// A folder deleted by hand is still registered until pruned.
	_, _ = runGitWrite(ctx, repo.top, nil, "worktree", "prune")
	base, err := m.worktreeBase(ctx, repo, path, branch, existing, removed, into)
	if err != nil {
		return false, err
	}
	args := []string{"worktree", "add", path, branch}
	branched := base != "refs/heads/"+branch
	if branched {
		args = []string{"worktree", "add", "--no-track", "-b", branch, path, base}
	}
	if _, err := runGitWrite(ctx, repo.top, nil, args...); err != nil {
		return false, gitFailed("Could not recreate the worktree", err)
	}
	if branched {
		m.recordBranch(repo.common, branch)
	}
	return true, nil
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

// mergedStart is where a branch uam removed as merged starts again: origin's
// copy of the branch it was merged into, else of the default branch; "" when
// neither is known.
func mergedStart(ctx context.Context, repo *gitRepo, into string) string {
	for _, branch := range []string{into, readDefaultBranch(ctx, repo.top)} {
		if start := "refs/remotes/origin/" + branch; branch != "" && refExists(ctx, repo, start+"^{commit}") {
			return start
		}
	}
	return ""
}

// keepWorktree recreates the worktree of place, in the repository of project,
// when it was removed, and keeps it from removal on settling until release
// runs, as a Thread is made there to work in workdir. It refuses one whose
// setup command runs.
func (m *Manager) keepWorktree(ctx context.Context, project Project, workdir string, place *store.WebPlace) (release func(), err error) {
	path := place.Worktree
	m.mu.Lock()
	if slices.ContainsFunc(m.worktreeThreadsLocked()[path], func(s *webSession) bool { return s.folder.setup != nil }) {
		m.mu.Unlock()
		return nil, errSettingUp
	}
	release = m.holdWorktreeLocked(path)
	m.mu.Unlock()
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	made, err := m.recreateWorktree(ctx, project.Dir, path, place.Branch, place.Existing, place.BranchRemoved, place.MergedInto)
	if err != nil {
		release()
		return nil, err
	}
	if made {
		log.Info("worktree made again", "project", project.ID, "path", path, "branch", place.Branch)
		m.prepareWorktree(ctx, project, workdir, place)
	}
	return release, nil
}

// RemoveWorktree removes a listed worktree on the owner's word. One with
// changes needs force; one whose commits would go with it (commitsAtRisk) is
// refused also then, and so is one whose Thread is working; the open
// conversation of its Thread is closed first, and its next use recreates
// the worktree from the branch.
func (m *Manager) RemoveWorktree(ctx context.Context, path string, force bool) error {
	if !slices.Contains(m.allWorktreeDirs(ctx), path) {
		return newError(http.StatusNotFound, "worktree not found")
	}
	real := resolvedPath(path)
	m.mu.Lock()
	users := slices.Clone(m.worktreeThreadsLocked()[path])
	var branch string
	if len(users) > 0 && users[0].folder.place != nil {
		branch = users[0].folder.place.Branch
	}
	m.mu.Unlock()
	// Held in ID order, so two removals cannot wait on each other.
	slices.SortFunc(users, func(a, b *webSession) int { return strings.Compare(a.id, b.id) })
	for _, s := range users {
		s.op.Lock()
		defer s.op.Unlock()
	}
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	m.mu.Lock()
	// A rerun may have joined while we waited for the original users.
	current := m.worktreeThreadsLocked()[path]
	if m.worktreeReservedLocked(path, real) || slices.ContainsFunc(current, func(s *webSession) bool { return !slices.Contains(users, s) }) {
		m.mu.Unlock()
		return newError(http.StatusConflict, "the worktree is in use. Try again when it is free.")
	}
	for _, s := range users {
		if err := s.settleableLocked(); err != nil {
			m.mu.Unlock()
			return newError(http.StatusConflict, "“%s” is working in this worktree. Wait for it to finish.", clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title, "The thread")), maxNameRunes))
		}
	}
	var convs []agentapi.Conversation
	for _, s := range users {
		if s.conv != nil {
			before := m.summaryLocked(s)
			convs = append(convs, m.suspendLocked(s, false, "the owner removes the worktree"))
			m.changedLocked(s, before)
		}
	}
	prepared := m.preparedAtLocked(path, nil)
	m.mu.Unlock()
	for _, conv := range convs {
		if conv != nil {
			m.closeConversation(conv)
		}
	}
	// Before the files, also with force: the owner's word on those does not
	// cover commits that are on no branch.
	if err := commitsAtRisk(ctx, path, branch); err != nil {
		return err
	}
	var common, left string
	if !force {
		if _, uncommitted, _ := worktreePending(ctx, path, prepared); uncommitted > 0 {
			return &Error{Status: http.StatusConflict, Code: codeWorktreeUnsaved, Refs: []string{strconv.Itoa(uncommitted)},
				Message: strconv.Itoa(uncommitted) + " " + plural(uncommitted, "file is", "files are") + " not committed and would be lost."}
		}
		// A worktree no Thread has leaves a branch nothing will use again.
		if len(users) == 0 {
			common, left = repoOf(ctx, path), headBranch(ctx, path)
		}
	}
	if err := removeWorktree(ctx, path, branch, force, prepared); err != nil {
		return err
	}
	if common != "" && left != "" {
		m.deleteMergedBranch(ctx, common, left)
	}
	m.mu.Lock()
	m.forgetWorktreeLocked(path, 0)
	m.mu.Unlock()
	log.Info("web worktree removed by the owner", "path", path)
	return nil
}

// removedLog is the worktrees removed on settling, newest first; empty, never
// nil, so the list serves [] rather than null.
func (m *Manager) removedLog() []RemovedWorktree {
	m.worktrees.logging.Lock()
	defer m.worktrees.logging.Unlock()
	m.loadRemovedLocked()
	return append([]RemovedWorktree{}, m.worktrees.removed...)
}

func (m *Manager) removedLogPath() string {
	return filepath.Join(filepath.Dir(m.store.Path()), removedLogFile)
}

// loadRemovedLocked reads the log of removals once. The caller holds
// worktrees.logging.
func (m *Manager) loadRemovedLocked() {
	if m.worktrees.loaded {
		return
	}
	m.worktrees.loaded = true
	data, err := os.ReadFile(m.removedLogPath())
	var list []RemovedWorktree
	if err == nil {
		err = json.Unmarshal(data, &list)
	}
	switch {
	case err == nil:
		m.worktrees.removed = list[:min(len(list), maxRemovedLog)]
	case !errors.Is(err, fs.ErrNotExist):
		m.worktrees.unreadable = true
		log.Warn("read the removed worktrees failed; the file is kept as it is", "error", err)
	}
	if m.worktrees.removed == nil {
		m.worktrees.removed = []RemovedWorktree{}
	}
}

// logRemoved records a removal on settling, keeping the newest
// maxRemovedLog.
func (m *Manager) logRemoved(r RemovedWorktree) {
	m.worktrees.logging.Lock()
	defer m.worktrees.logging.Unlock()
	m.loadRemovedLocked()
	list := append([]RemovedWorktree{r}, m.worktrees.removed...)
	m.worktrees.removed = list[:min(len(list), maxRemovedLog)]
	if m.worktrees.unreadable {
		return
	}
	data, err := json.Marshal(m.worktrees.removed)
	if err == nil {
		err = atomicfile.Write(m.removedLogPath(), ".worktrees-*", data)
	}
	if err != nil {
		log.Warn("save the removed worktrees failed", "error", err)
	}
}

func (s *Server) handleWorktrees(w http.ResponseWriter, r *http.Request) {
	read := s.m.ListWorktrees
	if r.URL.Query().Has("sizes") {
		read = s.m.SizedWorktrees
	}
	list, err := read(r.Context())
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleRemoveWorktree(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.m.RemoveWorktree(r.Context(), body.Path, body.Force); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
