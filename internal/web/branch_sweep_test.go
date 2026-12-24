package web

import (
	"context"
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
			h.freeze(t)
			commitFile(t, h.wt, "work.txt", "work\n")
			// Without an upstream: git branch -d would take that for a merge.
			gitIn(t, h.wt, "push", "-q", "origin", h.branch)
			noErr(t, away(h))
			h.removals()
			sweep := func() int {
				list := "pr list --repo o/r --head " + h.branch + " --state all"
				before := h.ran(list)
				h.m.settleMerged()
				h.m.removeLandedBranches()
				return h.ran(list) - before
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

// freeze fixes uam's clock, so only later moves it.
func (h *shipHost) freeze(t *testing.T) {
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
			setSession(h.m, h.id, func(s *webSession) { s.folder.place.Existing = true })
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

// A deleted Thread, a removed worktree and a dismissed branch request leave
// the branch that another Thread chose or a branch request waits for, and
// every branch while the requests cannot be read.
func TestRemovalsKeepABranchThatIsNeeded(t *testing.T) {
	t.Parallel()
	chosen := func(t *testing.T, h *shipHost) {
		sum, err := h.m.Create(CreateRequest{ProjectID: summaryOf(t, h.m, h.id).ProjectID, Provider: "fake"})
		noErr(t, err)
		setSession(h.m, sum.ID, func(s *webSession) {
			s.folder.place, s.stage = &store.WebPlace{Mode: placeWorktree, Branch: h.branch, Existing: true}, StageSettled
		})
	}
	waits := func(t *testing.T, h *shipHost) {
		noErr(t, h.m.store.Update(func(cfg *store.Config) error {
			cfg.WebForks = map[string]store.WebFork{mustUUID(t): {Provider: "fake", Workdir: h.repo, Place: &store.WebPlace{Mode: placeWorktree, Branch: h.branch}}}
			return nil
		}))
	}
	unread := func(t *testing.T, h *shipHost) {
		path := h.m.store.Path()
		state, err := os.ReadFile(path)
		noErr(t, err)
		noErr(t, os.Remove(path))
		noErr(t, os.Mkdir(path, 0o700))
		t.Cleanup(func() { // before the Manager stops and saves
			noErr(t, os.Remove(path))
			noErr(t, os.WriteFile(path, state, 0o600))
		})
	}
	for name, need := range map[string]func(*testing.T, *shipHost){"another Thread chose it": chosen, "a branch request": waits, "the requests cannot be read": unread, "nothing": func(*testing.T, *shipHost) {}} {
		for how, remove := range map[string]func(t *testing.T, h *shipHost){
			"the Thread is deleted": func(t *testing.T, h *shipHost) {
				if _, err := h.m.Archive(h.id); err != nil {
					t.Fatal(err)
				}
				h.removals()
				need(t, h)
				gitIn(t, h.repo, "merge", "-q", h.branch) // git branch -d takes it
				// What Delete runs, called here so that it is over when the test looks.
				put := threadPutAway{place: placeOf(h.m, h.id), dir: h.repo, deleted: true}
				setSession(h.m, h.id, func(s *webSession) { s.removed = true })
				h.m.removeThreadWorktree(put)
			},
			"a worktree of no Thread is removed": func(t *testing.T, h *shipHost) {
				gitIn(t, h.repo, "merge", "-q", h.branch)
				need(t, h)
				setSession(h.m, h.id, func(s *webSession) { s.folder.place, s.workdir = nil, h.repo })
				noErr(t, h.m.RemoveWorktree(t.Context(), h.wt, false))
			},
			"a branch request is dismissed": func(t *testing.T, h *shipHost) {
				setSession(h.m, h.id, func(s *webSession) { s.folder.place = nil })
				need(t, h)
				h.m.mu.Lock()
				h.m.kickForkWorktreesRemoveLocked([]store.WebFork{{Workdir: h.repo, Start: h.branch, Place: &store.WebPlace{Mode: placeWorktree, Branch: h.branch, Worktree: h.wt}}})
				h.m.mu.Unlock()
				h.removals()
			},
		} {
			t.Run(name+", "+how, func(t *testing.T) {
				t.Parallel()
				h := newShipHost(t, true)
				commitFile(t, h.wt, "work.txt", "work\n")
				remove(t, h)
				if !worktreeGone(h.wt) || branchExists(t, h.repo, h.branch) != (name != "nothing") {
					t.Fatalf("worktree gone %v, branch %v", worktreeGone(h.wt), branchExists(t, h.repo, h.branch))
				}
			})
		}
	}
}

// What happened between the sweep's proof and the removal counts: the proof is
// made again once nothing else can change the worktree.
func TestProofIsMadeAgainBeforeTheRemoval(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	h.m.fetchMerged(false)
	h.m.worktrees.ops.Lock()
	h.m.settleLanded()
	if got := summaryOf(t, h.m, h.id); got.Stage != StageSettled {
		h.m.worktrees.ops.Unlock()
		t.Fatalf("not settled: %+v", got.Stage)
	}
	// The files are as they were, and the commit is only in a reflog.
	commitFile(t, h.wt, "lost.txt", "lost\n")
	gitIn(t, h.wt, "reset", "-q", "--hard", "HEAD~1")
	h.m.worktrees.ops.Unlock()
	h.removals()
	if !branchExists(t, h.repo, h.branch) {
		t.Fatal("deleted the branch with the last trace of a commit")
	}
}

// A branch goes at the commit that was checked and at no other, not while a
// rebase or a bisect goes back to it, and with its settings.
func TestDeleteBranchAtTheCheckedCommit(t *testing.T) {
	t.Parallel()
	dir := worktreeRepo(t)
	repo, _, err := openRepo(t.Context(), dir)
	noErr(t, err)
	gitIn(t, dir, "switch", "-q", "-c", "topic")
	for _, name := range []string{"a.txt", "b.txt", "c.txt"} {
		commitFile(t, dir, name, name)
	}
	gitIn(t, dir, "branch", "stacked", "topic~1")
	gitIn(t, dir, "config", "branch.topic.remote", "origin")
	tip := branchTip(t.Context(), repo, "topic")
	refused := func(what, branch, tip string) {
		t.Helper()
		if err := deleteBranch(t.Context(), repo, branch, tip); err == nil || !branchExists(t, dir, branch) {
			t.Fatalf("%s: %v", what, err)
		}
	}
	refused("checked out", "topic", tip)
	refused("moved", "stacked", tip)
	refused("not read", "stacked", "")
	gitIn(t, dir, "bisect", "start", "-q", "HEAD", "HEAD~2")
	refused("in a bisect", "topic", tip)
	gitIn(t, dir, "bisect", "reset")
	wt := filepath.Join(t.TempDir(), "wt")
	gitIn(t, dir, "switch", "-q", "main")
	gitIn(t, dir, "worktree", "add", "-q", wt, "topic")
	gitIn(t, wt, "-c", "sequence.editor=sed -i 1s/pick/edit/", "-c", "rebase.updateRefs=true", "rebase", "-q", "-i", "topic~2")
	refused("in a rebase", "topic", tip)
	refused("moved by a rebase", "stacked", branchTip(t.Context(), repo, "stacked"))
	gitIn(t, wt, "rebase", "--abort")
	gitIn(t, dir, "worktree", "remove", "--force", wt)
	noErr(t, deleteBranch(t.Context(), repo, "topic", tip))
	if branchExists(t, dir, "topic") || gitOutput(t, dir, "config", "--default", "", "--get", "branch.topic.remote") != "" {
		t.Fatal("the branch or its settings stayed")
	}
}

// A Thread's place can change while its worktree is removed.
func TestRemovalReadsThePlaceOnce(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	if _, err := h.m.Settle(h.id); err != nil {
		t.Fatal(err)
	}
	for !worktreeGone(h.wt) {
		setSession(h.m, h.id, func(s *webSession) { s.folder.place.PortBase++ })
	}
	h.removals()
}

// A Thread that never committed has landed nothing: its branch stays while a
// copy of it is on origin, also once its worktree is gone.
func TestAPushedBranchWithoutCommitsStays(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	noErr(t, os.Remove(filepath.Join(h.wt, "work.txt")))
	gitIn(t, h.wt, "push", "-q", "-u", "origin", h.branch)
	h.away()
	h.m.removeLandedBranches()
	h.m.findRemotes()
	h.m.deleteRemoteBranches()
	if !h.onRemote(h.branch) || !branchExists(t, h.repo, h.branch) {
		t.Fatalf("on origin %v, here %v", h.onRemote(h.branch), branchExists(t, h.repo, h.branch))
	}
	gitIn(t, h.repo, "push", "-q", "origin", "--delete", h.branch)
	gitIn(t, h.repo, "config", "--unset", "branch."+h.branch+".merge")
	h.m.removeLandedBranches()
	if branchExists(t, h.repo, h.branch) {
		t.Fatal("an empty branch that is only here stayed")
	}
}

// The hourly clean-up runs beside the loop, one at a time: a host that does not
// answer keeps the service from nothing else.
func TestCleanUpRunsBesideTheLoop(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	asked, answer := make(chan struct{}, 10), make(chan struct{})
	h.m.useGH(t, func(_ context.Context, _ string, args ...string) (string, error) {
		asked <- struct{}{}
		<-answer
		return h.gh(args)
	})
	h.m.kickFinishedWork()
	<-asked
	h.m.kickFinishedWork()
	h.m.sweepMinute()
	if len(asked) != 0 {
		t.Fatal("two clean-ups at a time")
	}
	close(answer)
	waitUntil(t, "the merged work to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) && !h.onRemote(h.branch) })
}

// The worktree of a Thread that another Project has its folder in stays when the
// Thread is put away.
func TestAWorktreeWithAProjectInItStays(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	p, err := h.m.AddProject(h.wt, "Inside")
	noErr(t, err)
	put := threadPutAway{place: placeOf(h.m, h.id), dir: h.repo}
	setSession(h.m, h.id, func(s *webSession) { s.stage = StageSettled })
	h.m.askAbout(t.Context(), h.repo, h.branch)
	h.m.removeThreadWorktree(put)
	if worktreeGone(h.wt) || !branchExists(t, h.repo, h.branch) {
		t.Fatal("took the folder of a Project")
	}
	noErr(t, h.m.RemoveProject(p.ID))
	h.m.removeThreadWorktree(put)
	if !worktreeGone(h.wt) || branchExists(t, h.repo, h.branch) {
		t.Fatal("the worktree stayed for another reason")
	}
}
