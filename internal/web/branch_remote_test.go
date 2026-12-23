package web

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// onRemote reports whether branch is on the host, and tracked whether the
// Project's repository still has its remote-tracking ref.
func (h *shipHost) onRemote(branch string) bool { return branchExists(h.t, h.bare, branch) }

func (h *shipHost) tracked(branch string) bool {
	h.t.Helper()
	return gitOutput(h.t, h.repo, "for-each-ref", "refs/remotes/origin/"+branch) != ""
}

// remotes are the branches uam still has to delete on origin.
func (h *shipHost) remotes() []store.WebRemoteBranch {
	h.t.Helper()
	cfg, err := h.m.store.Load()
	noErr(h.t, err)
	return cfg.WebRemoteBranches
}

// A Thread put away whose request is merged takes its branch on origin too,
// and the remote-tracking ref of that branch alone.
func TestMergedBranchGoesOnOriginToo(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		gitIn(t, h.repo, "push", "-q", "origin", "main:refs/heads/uam/of-a-colleague")
		gitIn(t, h.repo, "fetch", "-q", "origin")
		gitIn(t, h.bare, "branch", "-D", "uam/of-a-colleague") // a stale ref that is not uam's to prune
		// A hook would run the repository's code with nobody there.
		hook := filepath.Join(h.repo, ".git", "hooks", "pre-push")
		mergedOnHost(t, h)
		noErr(t, os.MkdirAll(filepath.Dir(hook), 0o700))
		noErr(t, os.WriteFile(hook, []byte("#!/bin/sh\nexit 1\n"), 0o700))
		if _, err := h.m.Settle(h.id); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "the branch on origin to go", func() bool { return countOf(h.m, "remote_removed") == 1 })
		if h.onRemote(h.branch) || h.tracked(h.branch) || branchExists(t, h.repo, h.branch) {
			t.Fatalf("on origin %v, tracked %v", h.onRemote(h.branch), h.tracked(h.branch))
		}
		if !h.onRemote("main") || !h.tracked("uam/of-a-colleague") {
			t.Fatal("took more than the branch of the Thread")
		}
		waitUntil(t, "nothing left to do", func() bool { return len(h.remotes()) == 0 })
	})
}

// Every case in which the branch on origin stays, though the one here went as
// merged, and what uam still has to do then.
func TestBranchStaysOnOrigin(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		setup func(t *testing.T, h *shipHost)
		// later is set when uam looks at it again.
		later bool
	}{
		"the switch is off": {setup: func(t *testing.T, h *shipHost) {
			if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_remote_branches": true}}); err != nil {
				t.Fatal(err)
			}
		}},
		"moved after the merge": {setup: func(t *testing.T, h *shipHost) {
			h.set(func(h *shipHost) {
				h.onHost(h.branch, func(dir string) { commitFile(t, dir, "after.txt", "after\n") })
			})
		}},
		"an open request merges into it": {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.onTop = true }) }, later: true},
		"origin refuses": {setup: func(t *testing.T, h *shipHost) {
			gitIn(t, h.bare, "config", "receive.denyDeletes", "true")
		}, later: true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				h.freeze(t)
				mergedOnHost(t, h)
				tc.setup(t, h)
				h.m.settleMerged()
				waitUntil(t, "removal logged", func() bool { return len(h.m.removedLog()) == 1 })
				h.m.deleteRemoteBranches()
				waitUntil(t, "the deletion in flight", h.idleRemotes)
				if branchExists(t, h.repo, h.branch) || !h.onRemote(h.branch) || !h.tracked(h.branch) || countOf(h.m, "remote_removed") != 0 {
					t.Fatalf("branch here %v, on origin %v, tracked %v", branchExists(t, h.repo, h.branch), h.onRemote(h.branch), h.tracked(h.branch))
				}
				if left := h.remotes(); len(left) > 0 != tc.later {
					t.Fatalf("still to do = %+v", left)
				}
			})
		})
	}
}

// idleRemotes reports that no deletion on origin runs.
func (h *shipHost) idleRemotes() bool {
	if !h.m.worktrees.remotes.TryLock() {
		return false
	}
	h.m.worktrees.remotes.Unlock()
	return true
}

// deleteRemoteBranch says for each doubt what to do with the branch.
func TestDeleteRemoteBranchRules(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	tip := h.rev("refs/heads/" + h.branch)
	common := repoOf(t.Context(), h.repo)
	check := func(what string, r store.WebRemoteBranch, want remoteResult) {
		t.Helper()
		r.Repo = common
		if got, err := h.m.deleteRemoteBranch(t.Context(), r); got != want {
			t.Fatalf("%s = %s (%v), want %s", what, got, err, want)
		}
		if !h.onRemote("main") || !h.onRemote(h.branch) {
			t.Fatalf("%s: a branch went", what)
		}
	}
	mine := store.WebRemoteBranch{Branch: h.branch}
	check("a branch that is here again", mine, remoteStays)
	gitIn(t, h.repo, "worktree", "remove", "--force", h.wt)
	gitIn(t, h.repo, "branch", "-D", h.branch)
	check("nothing merged it", mine, remoteWaits)
	h.set(func(h *shipHost) { h.state = "opened" })
	check("its request is open", store.WebRemoteBranch{Branch: h.branch, Head: tip}, remoteWaits)
	h.set(func(h *shipHost) { h.state = "merged" })
	h.set(func(h *shipHost) { h.fail["pr list --repo o/r --base"] = errors.New("offline") })
	check("the host does not say what merges into it", mine, remoteFails)
	h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("offline") })
	check("the host does not answer", mine, remoteFails)
	h.set(func(h *shipHost) { clear(h.fail) })
	ssh := gitOutput(t, h.repo, "config", "core.sshCommand")
	gitIn(t, h.repo, "config", "core.sshCommand", "false")
	check("origin does not answer", mine, remoteFails)
	gitIn(t, h.repo, "config", "core.sshCommand", ssh)
	gitIn(t, h.repo, "branch", "-m", "main", "trunk") // main is only on origin now
	check("the default branch", store.WebRemoteBranch{Branch: "main", Head: h.rev("main")}, remoteStays)
	gitIn(t, h.repo, "symbolic-ref", "-d", "refs/remotes/origin/HEAD")
	check("the default branch is not known", mine, remoteStays)
	gitIn(t, h.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	// The host deleted it: only the remote-tracking ref is left.
	h.set(func(h *shipHost) { h.tip = tip })
	gitIn(t, h.bare, "branch", "-D", h.branch)
	if got, err := h.m.deleteRemoteBranch(t.Context(), store.WebRemoteBranch{Repo: common, Branch: h.branch}); got != remoteGone || err != nil || h.tracked(h.branch) {
		t.Fatalf("a branch the host deleted = %s, %v, tracked %v", got, err, h.tracked(h.branch))
	}
}

// A deletion that fails is tried again after an hour, then after longer, also
// by a uam started since, and given up in the end; no answer is ever shown.
func TestRemoteDeletionIsTriedAgain(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.freeze(t)
	mergedOnHost(t, h)
	gitIn(t, h.bare, "config", "receive.denyDeletes", "true")
	h.m.settleMerged()
	h.m.removeLandedBranches()
	h.m.deleteRemoteBranches()
	waitUntil(t, "the first try", func() bool { left := h.remotes(); return len(left) == 1 && left[0].Tries == 1 })
	tries := func() int {
		t.Helper()
		h.m.deleteRemoteBranches()
		left := h.remotes()
		if len(left) != 1 {
			t.Fatalf("still to do = %+v", left)
		}
		return left[0].Tries
	}
	if n := tries(); n != 1 {
		t.Fatalf("tried again at once: %d", n)
	}
	h.later(time.Hour)
	if n := tries(); n != 2 {
		t.Fatalf("after an hour: %d tries", n)
	}
	// Another uam on the same store goes on with it.
	st := h.m.store
	noErr(t, h.m.Shutdown(t.Context()))
	h.start(st, agenttest.NewProvider("fake", allCaps))
	h.later(2 * time.Hour)
	if n := tries(); n != 3 {
		t.Fatalf("after a restart: %d tries", n)
	}
	for n := 3; n < remoteTries; n++ {
		h.later(time.Hour << n)
		if got := tries(); got != n+1 {
			t.Fatalf("try %d counted as %d", n+1, got)
		}
	}
	h.later(time.Hour << remoteTries)
	h.m.deleteRemoteBranches()
	if left := h.remotes(); len(left) != 0 || !h.onRemote(h.branch) {
		t.Fatalf("still to do = %+v, on origin %v", left, h.onRemote(h.branch))
	}
}

// The branch of a deleted Thread went here before its request was merged: it
// goes on origin once the host says so.
func TestDeletedThreadsBranchGoesOnOriginOnceMerged(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.freeze(t)
	h.push("work.txt", "work\n") // with its upstream, which git branch -d looks at
	h.set(func(h *shipHost) { h.state = "opened" })
	if _, err := h.m.Archive(h.id); err != nil {
		t.Fatal(err)
	}
	h.removals()
	noErr(t, h.m.Delete(h.id))
	waitUntil(t, "the branch here to go", func() bool { return !branchExists(t, h.repo, h.branch) && len(h.remotes()) == 1 })
	h.m.deleteRemoteBranches()
	if !h.onRemote(h.branch) {
		t.Fatal("deleted the branch of an open request")
	}
	h.set(func(h *shipHost) { h.merge() })
	h.later(remoteWait)
	h.m.deleteRemoteBranches()
	if h.onRemote(h.branch) || h.tracked(h.branch) || len(h.remotes()) != 0 {
		t.Fatalf("on origin %v, still to do %+v", h.onRemote(h.branch), h.remotes())
	}

	// One that nothing merges for a long time is left alone.
	h.m.madeMu.Lock()
	h.m.remotes = []store.WebRemoteBranch{{Repo: repoOf(t.Context(), h.repo), Branch: "uam/old", At: h.clock().Add(-remoteKeep - time.Hour)}}
	h.m.madeMu.Unlock()
	h.set(func(h *shipHost) { h.state = "opened" })
	h.m.deleteRemoteBranches()
	if left := h.remotes(); len(left) != 0 {
		t.Fatalf("still to do = %+v", left)
	}
}

// The copies that earlier versions left on origin go too: a Thread says that
// uam deleted its branch as merged.
func TestFindsTheBranchesEarlierVersionsLeft(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	keep := func(on bool) {
		if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_remote_branches": on}}); err != nil {
			t.Fatal(err)
		}
	}
	keep(true)
	h.m.settleMerged()
	h.m.removeLandedBranches()
	h.m.findRemotes()
	if branchExists(t, h.repo, h.branch) || len(h.remotes()) != 0 {
		t.Fatalf("branch here %v, still to do %+v", branchExists(t, h.repo, h.branch), h.remotes())
	}
	keep(false)
	h.m.findRemotes()
	h.m.findRemotes() // once
	if left := h.remotes(); len(left) != 1 || left[0].Head != "" {
		t.Fatalf("still to do = %+v", left)
	}
	h.m.deleteRemoteBranches()
	if h.onRemote(h.branch) || h.tracked(h.branch) {
		t.Fatal("the branch is still on origin")
	}
}

// A branch of a colleague's uam that somebody checked out here is not taken on
// origin, though its name starts with uam/.
func TestColleaguesBranchStaysOnOrigin(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) {
		gitIn(t, h.host, "switch", "-q", "-c", "uam/theirs", "origin/main")
		commitFile(t, h.host, "theirs.txt", "theirs\n")
		gitIn(t, h.host, "push", "-q", "origin", "uam/theirs")
		gitIn(t, h.host, "push", "-q", "origin", "HEAD:main")
	})
	gitIn(t, h.repo, "fetch", "-q", "origin")
	gitIn(t, h.repo, "branch", "uam/theirs", "origin/uam/theirs")
	gitIn(t, h.repo, "branch", "uam/ours", "origin/main")
	repo, _, err := openRepo(t.Context(), h.repo)
	noErr(t, err)
	if h.m.madeHere(repo, "uam/theirs") || !h.m.madeHere(repo, "uam/ours") {
		t.Fatal("madeHere")
	}
	h.m.removeLandedBranches()
	if branchExists(t, h.repo, "uam/theirs") || len(h.remotes()) != 0 {
		t.Fatalf("branch here %v, still to do %+v", branchExists(t, h.repo, "uam/theirs"), h.remotes())
	}
	if s := remoteFails.String() + remoteWaits.String(); !strings.Contains(s, "failed") {
		t.Fatal(s)
	}
}
