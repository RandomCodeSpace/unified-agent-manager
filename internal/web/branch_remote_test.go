package web

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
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
		writeProgram(t, hook, "#!/bin/sh\nexit 1\n")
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
		// says is why it stays, as Settings has it; "" when it is not to go.
		says string
		// undo takes away what holds the branch, which then goes: nothing else
		// held it.
		undo func(t *testing.T, h *shipHost)
	}{
		"the switch is off": {setup: func(t *testing.T, h *shipHost) {
			keepRemote(t, h, true)
		}, undo: func(t *testing.T, h *shipHost) { keepRemote(t, h, false) }},
		"moved after the merge": {setup: func(t *testing.T, h *shipHost) {
			h.set(func(h *shipHost) {
				h.onHost(h.branch, func(dir string) { commitFile(t, dir, "after.txt", "after\n") })
			})
		}, says: "its last commit changed"},
		"an open request merges into it": {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.onTop = true }) }, says: "20 merges into it",
			undo: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.onTop = false }) }},
		"origin refuses": {setup: func(t *testing.T, h *shipHost) {
			gitIn(t, h.bare, "config", "receive.denyDeletes", "true")
		}, says: "denying ref deletion", undo: func(t *testing.T, h *shipHost) { gitIn(t, h.bare, "config", "receive.denyDeletes", "false") }},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				h.freeze(t)
				mergedOnHost(t, h)
				tc.setup(t, h)
				h.putAway()
				h.m.deleteRemoteBranches()
				if branchExists(t, h.repo, h.branch) || !h.onRemote(h.branch) || !h.tracked(h.branch) || countOf(h.m, "remote_removed") != 0 {
					t.Fatalf("branch here %v, on origin %v, tracked %v", branchExists(t, h.repo, h.branch), h.onRemote(h.branch), h.tracked(h.branch))
				}
				if why := h.list().Remote.Refused; len(why) > 0 != (tc.says != "") || tc.says != "" && !strings.Contains(why[0].Reason, tc.says) {
					t.Fatalf("said in Settings = %+v", why)
				}
				if tc.undo != nil {
					tc.undo(t, h)
				}
				h.m.retryRemoteBranches(0)
				h.passes(remoteWait)
				if h.onRemote(h.branch) != (tc.undo == nil) {
					t.Fatalf("later: on origin %v, still to do %+v", h.onRemote(h.branch), h.remotes())
				}
			})
		})
	}
}

func keepRemote(t *testing.T, h *shipHost, on bool) {
	t.Helper()
	if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_remote_branches": on}}); err != nil {
		t.Fatal(err)
	}
}

// putAway settles h's Thread and removes what is merged, with nothing that
// runs on behind the test.
func (h *shipHost) putAway() {
	h.t.Helper()
	setSession(h.m, h.id, func(s *webSession) { s.stage = StageSettled })
	h.m.fetchMerged(false)
	h.m.removeLandedBranches()
	if !worktreeGone(h.wt) {
		h.t.Fatal("the worktree of merged work stayed")
	}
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
	mine := store.WebRemoteBranch{Branch: h.branch, Head: tip}
	check("a branch that is here again", mine, remoteStays)
	gitIn(t, h.repo, "worktree", "remove", "--force", h.wt)
	gitIn(t, h.repo, "branch", "-D", h.branch)
	check("nothing merged it", mine, remoteWaits)
	h.set(func(h *shipHost) { h.state = "opened" })
	check("its request is open", mine, remoteWaits)
	h.set(func(h *shipHost) { h.second, h.hidden = true, true })
	check("another request is open, which the list of all leaves out", mine, remoteWaits)
	h.set(func(h *shipHost) { h.second, h.hidden, h.state = false, false, "merged" })
	h.set(func(h *shipHost) { h.merge(); h.forked = true })
	check("a fork, whose requests are in the other repository", mine, remoteRefused)
	h.set(func(h *shipHost) { h.forked = false })
	check("another commit is known", store.WebRemoteBranch{Branch: h.branch, Head: h.rev("main")}, remoteRefused)
	check("no commit is known", store.WebRemoteBranch{Branch: h.branch}, remoteRefused)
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
	main := h.rev("main")
	gitIn(t, h.bare, "update-ref", "--no-deref", "HEAD", main)
	check("the default branch is not known", mine, remoteRefused)
	gitIn(t, h.bare, "symbolic-ref", "HEAD", "refs/heads/main")
	if got, err := h.m.deleteRemoteBranch(t.Context(), store.WebRemoteBranch{Repo: t.TempDir(), Branch: h.branch, Head: tip}); got != remoteStays {
		t.Fatalf("a repository that is gone = %s (%v)", got, err)
	}
	// The host deleted it: only the remote-tracking ref is left.
	gitIn(t, h.bare, "branch", "-D", h.branch)
	if got, err := h.m.deleteRemoteBranch(t.Context(), store.WebRemoteBranch{Repo: common, Branch: h.branch, Head: tip}); got != remoteGone || err != nil || h.tracked(h.branch) {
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
	h.putAway()
	ssh := gitOutput(t, h.repo, "config", "core.sshCommand")
	gitIn(t, h.repo, "config", "core.sshCommand", "false")
	h.m.deleteRemoteBranches()
	if left := h.remotes(); len(left) != 1 || left[0].Tries != 1 || left[0].Refused != "" {
		t.Fatalf("after the first try = %+v", left)
	}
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
	gitIn(t, h.repo, "config", "core.sshCommand", ssh)
	h.later(remoteKeep / 2)
	h.m.deleteRemoteBranches()
	if left := h.remotes(); len(left) != 1 || !strings.Contains(left[0].Refused, "did not answer") || !h.onRemote(h.branch) {
		t.Fatalf("given up = %+v, on origin %v", left, h.onRemote(h.branch))
	}
	if got := h.m.CleanMerged(); got.Remote != 1 {
		t.Fatalf("the owner's clean-up = %+v", got)
	}
	waitUntil(t, "the branch on origin to go", func() bool { return !h.onRemote(h.branch) })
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
	tip := h.rev(h.branch)
	waitUntil(t, "the branch here to go", func() bool { return !branchExists(t, h.repo, h.branch) && len(h.remotes()) == 1 })
	if left := h.remotes(); left[0].Head != tip {
		t.Fatalf("still to do = %+v, want commit %s", left, tip)
	}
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

// A tracking ref can be the last copy. The remote may have changed since
// the push, even when git branch -d still takes the branch as merged.
func TestDeletedThreadNeedsItsUpstream(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"gone", "moved", "offline", "same"} {
		t.Run(state, func(t *testing.T) {
			h := newShipHost(t, false)
			h.push("work.txt", "work\n")
			tip := h.head()
			_, err := h.m.Archive(h.id)
			noErr(t, err)
			h.removals()
			switch state {
			case "gone":
				gitIn(t, h.bare, "branch", "-D", h.branch)
			case "moved":
				gitIn(t, h.bare, "update-ref", "refs/heads/"+h.branch, "main")
			case "offline":
				gitIn(t, h.repo, "config", "core.sshCommand", "false")
			}
			// Run Delete's background work to completion before looking.
			put := threadPutAway{place: placeOf(h.m, h.id), dir: h.repo, deleted: true}
			setSession(h.m, h.id, func(s *webSession) { s.removed = true })
			h.m.removeThreadWorktree(put)
			h.m.deleteRemoteBranches()
			if state == "same" {
				if branchExists(t, h.repo, h.branch) || !h.onRemote(h.branch) {
					t.Fatal("only the copy here should go")
				}
				return
			}
			if !branchExists(t, h.repo, h.branch) || !h.tracked(h.branch) || gitOutput(t, h.repo, "rev-parse", h.branch) != tip {
				t.Fatal("lost the branch or its tracking ref")
			}
		})
	}
}

// A deletion already waiting for a merge can find the branch gone on
// origin. The tracking ref goes only when its own commit is merged.
func TestTrackingRefNeedsAMerge(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, false)
	h.push("work.txt", "work\n")
	r := h.goneHere()
	gitIn(t, h.bare, "branch", "-D", h.branch)
	if got, _ := h.m.deleteRemoteBranch(t.Context(), r); got != remoteGone || !h.tracked(h.branch) {
		t.Fatalf("unmerged = %s, tracked %v", got, h.tracked(h.branch))
	}
	gitIn(t, h.bare, "update-ref", "refs/heads/main", r.Head)
	// A fetch can also have left a different commit in the tracking ref.
	tracking := "refs/remotes/origin/" + h.branch
	gitIn(t, h.repo, "update-ref", tracking, "feature")
	if got, _ := h.m.deleteRemoteBranch(t.Context(), r); got != remoteGone || !h.tracked(h.branch) {
		t.Fatalf("changed = %s, tracked %v", got, h.tracked(h.branch))
	}
	gitIn(t, h.repo, "update-ref", tracking, r.Head)
	// Another git has the ref: uam tries again later.
	lock := filepath.Join(h.repo, ".git", tracking+".lock")
	noErr(t, os.WriteFile(lock, nil, 0o600))
	if got, err := h.m.deleteRemoteBranch(t.Context(), r); got != remoteFails || err == nil || !h.tracked(h.branch) {
		t.Fatalf("locked = %s, %v, tracked %v", got, err, h.tracked(h.branch))
	}
	noErr(t, os.Remove(lock))
	if got, err := h.m.deleteRemoteBranch(t.Context(), r); got != remoteGone || err != nil || h.tracked(h.branch) {
		t.Fatalf("merged = %s, %v, tracked %v", got, err, h.tracked(h.branch))
	}
}

// The host can bring a branch up to date and merge that. The tracking ref then
// has the commits from before, and goes with the branch all the same, also when
// the host deleted the branch itself.
func TestBranchThatTheHostUpdatedGoes(t *testing.T) {
	t.Parallel()
	for name, deleted := range map[string]bool{"still on origin": false, "deleted by the host": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				h.freeze(t)
				h.push("work.txt", "work\n")
				h.set(func(h *shipHost) {
					h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
					h.update()
					h.merge()
				})
				if deleted {
					gitIn(t, h.bare, "branch", "-D", h.branch)
				}
				h.putAway()
				h.m.deleteRemoteBranches()
				if branchExists(t, h.repo, h.branch) || h.onRemote(h.branch) || h.tracked(h.branch) || len(h.remotes()) != 0 {
					t.Fatalf("here %v, on origin %v, tracked %v, still to do %+v", branchExists(t, h.repo, h.branch), h.onRemote(h.branch), h.tracked(h.branch), h.remotes())
				}
			})
		})
	}
}

// A name can be in use again after a restart, even at a commit already
// on main. The Thread's old record is only for the first branch.
func TestRemoteNameIsUsedAgain(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, false)
	mergedOnHost(t, h)
	h.putAway()
	h.m.deleteRemoteBranches()
	if h.onRemote(h.branch) || len(h.remotes()) != 0 {
		t.Fatal("the first branch stayed")
	}
	st := h.m.store
	noErr(t, h.m.Shutdown(t.Context()))
	gitIn(t, h.host, "push", "-q", "origin", "main:refs/heads/"+h.branch)
	gitIn(t, h.repo, "fetch", "-q", "origin")
	h.start(st, agenttest.NewProvider("fake", allCaps))
	h.m.findRemotes()
	h.m.deleteRemoteBranches()
	if !h.onRemote(h.branch) || !h.tracked(h.branch) || len(h.remotes()) != 0 {
		t.Fatal("took the new branch for a copy of the first")
	}
}

// The setting can leave the copy on origin until a later sweep.
func TestRemoteCleanupAfterTurningItOn(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	keepRemote(t, h, true)
	h.putAway()
	h.m.findRemotes()
	if branchExists(t, h.repo, h.branch) || len(h.remotes()) != 0 {
		t.Fatalf("branch here %v, still to do %+v", branchExists(t, h.repo, h.branch), h.remotes())
	}
	st := h.m.store
	noErr(t, h.m.Shutdown(t.Context()))
	h.start(st, agenttest.NewProvider("fake", allCaps))
	keepRemote(t, h, false)
	h.m.findRemotes()
	h.m.findRemotes() // once
	if left := h.remotes(); len(left) != 1 || left[0].Head != h.rev(h.branch) {
		t.Fatalf("still to do = %+v", left)
	}
	h.m.deleteRemoteBranches()
	if h.onRemote(h.branch) || h.tracked(h.branch) {
		t.Fatal("the branch is still on origin")
	}
}

// Turning cleanup on does not give it a new commit to delete.
func TestRemoteChangedWhileKept(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	keepRemote(t, h, true)
	h.putAway()
	gitIn(t, h.host, "push", "-q", "origin", "+main:refs/heads/"+h.branch)
	gitIn(t, h.repo, "fetch", "-q", "origin")
	keepRemote(t, h, false)
	h.m.findRemotes()
	h.m.deleteRemoteBranches()
	if !h.onRemote(h.branch) || !h.tracked(h.branch) || len(h.remotes()) != 0 {
		t.Fatal("used the new commit for cleanup")
	}
}

// A uam/ branch that this uam did not make stays, here and on origin, however
// it came here and though its work is merged: a colleague's uam makes such names
// too. Its Thread is in another repository, or there is none. The owner can
// still delete it here by name.
func TestColleaguesBranchStays(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) {
		for _, name := range []string{"uam/checked-out", "uam/fetched", "uam/plain", "uam/own"} {
			gitIn(t, h.host, "switch", "-q", "-C", name, "origin/main")
			commitFile(t, h.host, filepath.Base(name)+".txt", "theirs\n")
			gitIn(t, h.host, "push", "-q", "origin", name)
			gitIn(t, h.host, "push", "-q", "origin", "HEAD:main")
			gitIn(t, h.host, "fetch", "-q", "origin")
		}
	})
	gitIn(t, h.repo, "fetch", "-q", "origin")
	gitIn(t, h.repo, "branch", "uam/checked-out", "origin/uam/checked-out")
	gitIn(t, h.repo, "fetch", "-q", "origin", "uam/fetched") // as gh pr checkout does
	gitIn(t, h.repo, "branch", "uam/fetched", "FETCH_HEAD")
	gitIn(t, h.repo, "branch", "uam/plain", h.rev("uam/plain"))
	// A Thread of another repository has a branch of the same name.
	other := worktreeRepo(t)
	sum, err := h.m.Create(CreateRequest{ProjectID: addProject(t, h.m, other), Provider: "fake"})
	noErr(t, err)
	setSession(h.m, sum.ID, func(s *webSession) {
		s.folder.place, s.stage = &store.WebPlace{Mode: placeWorktree, Branch: "uam/plain"}, StageSettled
	})
	// One in the same state that uam did make: only that tells them apart.
	gitIn(t, h.repo, "branch", "uam/own", "main")
	gitIn(t, h.repo, "fetch", "-q", "origin", "uam/own:uam/own")
	h.m.recordBranch(repoOf(t.Context(), h.repo), "uam/own")
	h.m.removeLandedBranches()
	h.m.findRemotes()
	h.m.deleteRemoteBranches()
	if branchExists(t, h.repo, "uam/own") || h.onRemote("uam/own") {
		t.Fatalf("uam's own: here %v, on origin %v", branchExists(t, h.repo, "uam/own"), h.onRemote("uam/own"))
	}
	list := h.list()
	for _, name := range []string{"uam/checked-out", "uam/fetched", "uam/plain"} {
		if !branchExists(t, h.repo, name) || !h.onRemote(name) {
			t.Errorf("%s: here %v, on origin %v", name, branchExists(t, h.repo, name), h.onRemote(name))
		}
		i := slices.IndexFunc(list.Branches, func(b KeptBranch) bool { return b.Branch == name })
		if i < 0 || list.Branches[i].Kept != keptUnknown || len(list.Branches[i].Unavailable) > 0 {
			t.Fatalf("%s listed in %+v", name, list.Branches)
		}
		if code, said := h.removeBranch(list.Branches[i]); code != http.StatusNoContent || branchExists(t, h.repo, name) || !h.onRemote(name) {
			t.Fatalf("remove %s = %d %s", name, code, said)
		}
	}
	if len(h.remotes()) != 0 {
		t.Fatalf("still to do = %+v", h.remotes())
	}
}

// A branch from before uam recorded the uam/ ones is its own while a Thread of
// this repository says so, also when that Thread is deleted now.
func TestBranchFromBeforeTheRecordIsUams(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	common := repoOf(t.Context(), h.repo)
	h.m.forgetBranch(common, h.branch)
	if cfg, err := h.m.store.Load(); err != nil || cfg.WebBranches != nil {
		t.Fatalf("records = %v, %v", cfg.WebBranches, err)
	}
	mergedOnHost(t, h)
	if _, err := h.m.Archive(h.id); err != nil {
		t.Fatal(err)
	}
	h.removals()
	if branchExists(t, h.repo, h.branch) {
		t.Fatal("the branch of a Thread stayed")
	}

	h = newShipHost(t, true)
	common = repoOf(t.Context(), h.repo)
	commitFile(t, h.wt, "work.txt", "work\n")
	if _, err := h.m.Archive(h.id); err != nil {
		t.Fatal(err)
	}
	h.removals()
	h.m.forgetBranch(common, h.branch)
	noErr(t, h.m.Delete(h.id))
	waitUntil(t, "the record", func() bool { return h.m.recordedAnywhere(h.branch) })
	gitIn(t, h.repo, "push", "-q", "origin", h.branch+":main")
	h.m.removeLandedBranches()
	if branchExists(t, h.repo, h.branch) {
		t.Fatal("the branch of a deleted Thread stayed")
	}
}

// The switch counts for the next branch of a round that runs.
func TestRemoteDeletionStopsWhenTurnedOff(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	tip := h.rev(h.branch)
	gitIn(t, h.repo, "worktree", "remove", "--force", h.wt)
	gitIn(t, h.repo, "branch", "-D", h.branch)
	gitIn(t, h.bare, "branch", "uam/second", h.branch)
	h.m.madeMu.Lock()
	for _, name := range []string{h.branch, "uam/second"} {
		h.m.remotes = append(h.m.remotes, store.WebRemoteBranch{Repo: repoOf(t.Context(), h.repo), Branch: name, Head: tip, At: h.clock()})
	}
	h.m.madeMu.Unlock()
	asked, second := 0, false
	h.m.useGH(t, func(_ context.Context, _ string, args ...string) (string, error) {
		second = second || slices.Contains(args, "uam/second")
		if asked++; asked == 1 {
			if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_remote_branches": true}}); err != nil {
				t.Error(err)
			}
		}
		return h.gh(args)
	})
	h.m.deleteRemoteBranches()
	if !h.onRemote(h.branch) || !h.onRemote("uam/second") || asked == 0 || second {
		t.Fatalf("on origin %v and %v, asked %d times", h.onRemote(h.branch), h.onRemote("uam/second"), asked)
	}
}

// goneHere takes the Thread's worktree and branch away here, as a clean-up
// does, and is what that leaves to delete on origin.
func (h *shipHost) goneHere() store.WebRemoteBranch {
	h.t.Helper()
	tip := gitOutput(h.t, h.repo, "rev-parse", h.branch)
	gitIn(h.t, h.repo, "worktree", "remove", "--force", h.wt)
	gitIn(h.t, h.repo, "branch", "-D", h.branch)
	return store.WebRemoteBranch{Repo: repoOf(h.t.Context(), h.repo), Branch: h.branch, Head: tip}
}

// A branch that was proven merged when it went here is proven again, on the
// remote itself, before it goes there.
func TestRemoteBranchIsProvenAgainAtItsDeletion(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		setup func(t *testing.T, h *shipHost)
		want  remoteResult
		says  string
	}{
		"merged, and still so": {setup: mergedOnHost, want: remoteGone},
		"in the default branch, with no request": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			gitIn(t, h.bare, "update-ref", "refs/heads/main", h.branch)
			h.set(func(h *shipHost) { h.state = "" })
		}, want: remoteGone},
		"the branch it was merged into is gone": {setup: func(t *testing.T, h *shipHost) {
			gitIn(t, h.repo, "push", "-q", "origin", "main:refs/heads/release")
			h.set(func(h *shipHost) { h.base = "release" })
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) { h.merge() })
			gitIn(t, h.repo, "fetch", "-q", "origin")
			gitIn(t, h.bare, "branch", "-D", "release")
		}, want: remoteWaits, says: "merged into release"},
		"the default branch was pushed back": {setup: func(t *testing.T, h *shipHost) {
			before := h.rev("main")
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) { h.merge() })
			gitIn(t, h.repo, "fetch", "-q", "origin")
			gitIn(t, h.bare, "update-ref", "refs/heads/main", before)
		}, want: remoteWaits, says: "merged into main"},
		"pushed back, with no request": {setup: func(t *testing.T, h *shipHost) {
			before := h.rev("main")
			h.push("work.txt", "work\n")
			gitIn(t, h.bare, "update-ref", "refs/heads/main", h.branch)
			gitIn(t, h.repo, "fetch", "-q", "origin")
			gitIn(t, h.bare, "update-ref", "refs/heads/main", before)
			h.set(func(h *shipHost) { h.state = "" })
		}, want: remoteWaits, says: "main does not have its last commit"},
		"another default branch, which does not have it": {setup: func(t *testing.T, h *shipHost) {
			gitIn(t, h.bare, "branch", "next", "main")
			h.push("work.txt", "work\n")
			gitIn(t, h.bare, "update-ref", "refs/heads/main", h.branch)
			gitIn(t, h.bare, "symbolic-ref", "HEAD", "refs/heads/next")
			h.set(func(h *shipHost) { h.state = "" })
		}, want: remoteWaits, says: "next does not have its last commit"},
		"a commit since then": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.onHost(h.branch, func(dir string) { commitFile(t, dir, "after.txt", "after\n") })
		}, want: remoteRefused, says: "its last commit changed"},
		// Somebody else took the name for work of their own, which is merged too.
		"the name is a colleague's now": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) {
				h.onHost(h.branch, func(dir string) {
					gitIn(t, dir, "reset", "-q", "--hard", "origin/main")
					commitFile(t, dir, "theirs.txt", "theirs\n")
				})
				h.merge()
			})
		}, want: remoteRefused, says: "its last commit changed"},
		"the push goes to another repository": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			gitIn(t, h.repo, "remote", "set-url", "--push", "origin", "git@github.com:me/copy.git")
		}, want: remoteRefused, says: "pushes to another"},
		"the push goes to two repositories": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			gitIn(t, h.repo, "remote", "set-url", "--push", "origin", gitOutput(t, h.repo, "remote", "get-url", "origin"))
			gitIn(t, h.repo, "remote", "set-url", "--add", "--push", "origin", "git@github.com:me/copy.git")
		}, want: remoteRefused, says: "pushes to another"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				tc.setup(t, h)
				got, err := h.m.deleteRemoteBranch(t.Context(), h.goneHere())
				if got != tc.want || h.onRemote(h.branch) == (tc.want == remoteGone) || tc.says != "" && (err == nil || !strings.Contains(err.Error(), tc.says)) {
					t.Fatalf("%s (%v), on the host %v", got, err, h.onRemote(h.branch))
				}
			})
		})
	}
}
