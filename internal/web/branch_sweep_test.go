package web

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// removals waits until the removals started so far are done.
func (h *shipHost) removals() {
	h.t.Helper()
	waitUntil(h.t, "the removals in flight", func() bool {
		return worktreeGone(h.wt)
	})
	h.m.worktrees.ops.Lock()
	h.m.worktrees.ops.Unlock() //nolint:staticcheck // only waits for the removal in flight
}

// To settle by hand a Thread whose request is merged takes its worktree and
// its branch in the same step, after one question to the host, and not one for
// a branch that was never pushed.
func TestSettleByHandTakesAMergedBranch(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		mergedOnHost(t, h)
		if _, err := h.m.Settle(h.id); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "removal logged", func() bool { return len(h.m.removedLog()) == 1 })
		if r := h.m.removedLog()[0]; !r.BranchRemoved || r.TaskID != h.id || branchExists(t, h.repo, h.branch) || countOf(h.m, "merged_removed") != 1 {
			t.Fatalf("removed = %+v, branch %v", r, branchExists(t, h.repo, h.branch))
		}
		if sum := summaryOf(t, h.m, h.id); sum.SettledBy != "" {
			t.Fatalf("settled by %q", sum.SettledBy)
		}
	})
	t.Run("never pushed", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, true)
		commitFile(t, h.wt, "work.txt", "work\n")
		if _, err := h.m.Settle(h.id); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "removal logged", func() bool { return len(h.m.removedLog()) == 1 })
		if h.m.removedLog()[0].BranchRemoved || !branchExists(t, h.repo, h.branch) || h.ran("pr list") != 0 {
			t.Fatalf("removed = %+v, asked %d times", h.m.removedLog(), h.ran("pr list"))
		}
	})
}

// A merge made after the Thread was put away, or deleted, is seen by the
// hourly sweep. That nothing merged the branch is asked once in some hours.
func TestSweepAsksAboutFinishedThreads(t *testing.T) {
	t.Parallel()
	for name, away := range map[string]func(h *shipHost) error{
		"settled":  func(h *shipHost) error { _, err := h.m.Settle(h.id); return err },
		"archived": func(h *shipHost) error { _, err := h.m.Archive(h.id); return err },
		"deleted": func(h *shipHost) error {
			if _, err := h.m.Archive(h.id); err != nil {
				return err
			}
			return h.m.Delete(h.id)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newShipHost(t, true)
			h.start0(t)
			commitFile(t, h.wt, "work.txt", "work\n")
			// Without an upstream: git branch -d would take that for a merge.
			gitIn(t, h.wt, "push", "-q", "origin", h.branch)
			noErr(t, away(h))
			h.removals()
			sweep := func() int {
				before := h.ran("pr list")
				h.m.settleMerged()
				h.m.removeLandedBranches()
				return h.ran("pr list") - before
			}
			h.later(hostAskAgain)
			if n := sweep(); n != 1 || !branchExists(t, h.repo, h.branch) {
				t.Fatalf("asked %d times, branch %v", n, branchExists(t, h.repo, h.branch))
			}
			if n := sweep(); n != 0 {
				t.Fatalf("asked %d times again at once", n)
			}
			h.set(func(h *shipHost) {
				h.merge()
				h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "changed again\n") })
			})
			h.later(hostAskAgain)
			if n := sweep(); n != 1 || branchExists(t, h.repo, h.branch) {
				t.Fatalf("asked %d times, branch %v", n, branchExists(t, h.repo, h.branch))
			}
		})
	}
}

// start0 fixes uam's clock, so only later moves it.
func (h *shipHost) start0(t *testing.T) {
	t.Helper()
	h.now.Store(new(time.Now()))
}

// A worktree that stayed for its changes goes with its branch once they are
// gone and the work is merged; one that somebody deleted by hand is taken off
// git's list, and its branch goes.
func TestSweepTakesTheWorktreesThatStayed(t *testing.T) {
	t.Parallel()
	settledDirty := func(t *testing.T) *shipHost {
		h := newShipHost(t, true)
		mergedOnHost(t, h)
		writeRepoFile(t, h.wt, "draft.txt", "draft\n")
		if _, err := h.m.Settle(h.id); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "the host to be asked", func() bool { return h.m.hostSaid(repoOf(t.Context(), h.repo), h.branch) != nil })
		h.m.worktrees.ops.Lock()
		h.m.worktrees.ops.Unlock() //nolint:staticcheck // only waits for the removal in flight
		h.m.removeLandedBranches()
		if worktreeGone(h.wt) || !branchExists(t, h.repo, h.branch) {
			t.Fatal("took a worktree with a file not committed")
		}
		return h
	}
	t.Run("clean again", func(t *testing.T) {
		t.Parallel()
		h := settledDirty(t)
		noErr(t, os.Remove(filepath.Join(h.wt, "draft.txt")))
		h.m.removeLandedBranches()
		log := h.m.removedLog()
		if !worktreeGone(h.wt) || branchExists(t, h.repo, h.branch) || len(log) != 1 || !log[0].BranchRemoved || log[0].TaskID != h.id {
			t.Fatalf("worktree gone %v, branch %v, removed %+v", worktreeGone(h.wt), branchExists(t, h.repo, h.branch), log)
		}
	})
	t.Run("deleted by hand", func(t *testing.T) {
		t.Parallel()
		h := settledDirty(t)
		aside := h.wt + ".aside"
		noErr(t, os.Rename(filepath.Dir(h.wt), filepath.Dir(h.wt)+".aside"))
		h.m.removeLandedBranches()
		if !branchExists(t, h.repo, h.branch) {
			t.Fatal("took a branch whose worktree is on a disk that is not there")
		}
		noErr(t, os.Rename(filepath.Dir(h.wt)+".aside", filepath.Dir(h.wt)))
		noErr(t, os.Rename(h.wt, aside))
		h.m.removeLandedBranches()
		if branchExists(t, h.repo, h.branch) {
			t.Fatal("kept a merged branch whose worktree was deleted by hand")
		}
	})
	// A Terminal command that runs there keeps the worktree.
	t.Run("in use", func(t *testing.T) {
		t.Parallel()
		h := settledDirty(t)
		noErr(t, os.Remove(filepath.Join(h.wt, "draft.txt")))
		release, err := core{h.m}.HoldFolder(func() (string, error) { return h.wt, nil })
		noErr(t, err)
		defer release()
		h.m.removeLandedBranches()
		if worktreeGone(h.wt) || !branchExists(t, h.repo, h.branch) {
			t.Fatal("took a worktree a command runs in")
		}
	})
}

// A branch that a Thread or a branch request still needs stays, whatever was
// merged, and so does one checked out in the Project's own folder.
func TestSweepKeepsBranchesInUse(t *testing.T) {
	t.Parallel()
	for name, use := range map[string]func(t *testing.T, h *shipHost){
		"another Thread chose it": func(t *testing.T, h *shipHost) {
			setSession(h.m, h.id, func(s *webSession) { s.place.Existing = true })
		},
		"a branch request": func(t *testing.T, h *shipHost) {
			noErr(t, h.m.store.Update(func(cfg *store.Config) error {
				cfg.WebForks = map[string]store.WebFork{mustUUID(t): {Provider: "fake", Workdir: h.repo, Place: &store.WebPlace{Mode: placeWorktree, Branch: h.branch}}}
				return nil
			}))
		},
		"the Project's folder is on it": func(t *testing.T, h *shipHost) { gitIn(t, h.repo, "switch", "-q", h.branch) },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newShipHost(t, true)
			commitFile(t, h.wt, "work.txt", "work\n")
			gitIn(t, h.wt, "push", "-q", "origin", h.branch)
			if _, err := h.m.Settle(h.id); err != nil {
				t.Fatal(err)
			}
			h.removals()
			h.set(func(h *shipHost) { h.merge() })
			use(t, h)
			h.m.askHosts(t.Context(), []hostAsk{{repo: repoOf(t.Context(), h.repo), dir: h.repo, branch: h.branch, tip: gitOutput(t, h.repo, "rev-parse", h.branch)}})
			h.m.removeLandedBranches()
			if !branchExists(t, h.repo, h.branch) {
				t.Fatal("the branch went")
			}
		})
	}
}
