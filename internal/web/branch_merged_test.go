package web

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// mergedOnHost is a Thread whose branch is pushed and whose request was
// squash-merged on the host. The default branch then changed the same file,
// so the refs alone no longer prove the merge.
func mergedOnHost(t *testing.T, h *shipHost) {
	t.Helper()
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) {
		h.merge()
		h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "work, changed again\n") })
	})
}

// proofOf is what uam knows about the branch of h's Thread now.
func (h *shipHost) proofOf() mergeProof {
	h.t.Helper()
	return branchProof(h.t.Context(), h.wt, true, nil, h.branch, "main", h.m.hostSaid(repoOf(h.t.Context(), h.repo), h.branch))
}

// The result of a driver is a choice about the files. The history can
// still prove that a merge took place.
func TestMergeProofWithADriver(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, false)
	noErr(t, os.Remove(filepath.Join(h.wt, "work.txt")))
	gitIn(t, h.repo, "config", "merge.local.driver", "true")
	writeRepoFile(t, h.repo, ".git/info/attributes", "README.md merge=local\n")
	commitFile(t, h.wt, "README.md", "thread\n")
	commitFile(t, h.repo, "README.md", "project\n")
	gitIn(t, h.repo, "push", "-q", "origin", "main")
	if p := h.proofOf(); p.tip != "" {
		t.Fatalf("before the merge = %+v", p)
	}
	gitIn(t, h.repo, "merge", "-q", "--no-edit", h.branch)
	gitIn(t, h.repo, "push", "-q", "origin", "main")
	if p := h.proofOf(); p.tip != h.local() {
		t.Fatalf("after the merge = %+v", p)
	}
	// Another path can still be proven by its content after a squash.
	commitFile(t, h.wt, "extra.txt", "more\n")
	squashInto(t, h.repo, h.branch)
	gitIn(t, h.repo, "push", "-q", "origin", "main")
	if p := h.proofOf(); p.tip != h.local() {
		t.Fatalf("after the squash = %+v", p)
	}
	git, err := lookGit()
	noErr(t, err)
	read := gitAnswer(t.Context(), &gitRepo{git: git, top: h.repo})
	if changesIn(func(args ...string) (string, int) {
		if args[0] == "config" {
			return "", 128
		}
		return read(args...)
	}, h.local(), "main") {
		t.Fatal("proved a squash without reading the merge settings")
	}
	gitIn(t, h.repo, "config", "merge.format=local.driver", "true")
	if changesIn(read, h.local(), "main") {
		t.Fatal("used a driver name that git -c cannot set")
	}
}

// The host's word that a request from the branch was merged is a proof where
// the refs give none, and only for the commit that was merged.
func TestHostProvesAMerge(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		setup func(t *testing.T, h *shipHost)
		// kept is why the branch stays, "" when it goes.
		kept string
	}{
		"squash merge, then the same file changed": {setup: mergedOnHost},
		"one more commit on the host": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) {
				h.onHost(h.branch, func(dir string) { commitFile(t, dir, "review.txt", "theirs\n") })
				h.merge()
				h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "changed again\n") })
			})
		}},
		"rebased on the host": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) {
				h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
				h.onHost(h.branch, func(dir string) { gitIn(t, dir, "rebase", "-q", "origin/main") })
				h.merge()
				h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "changed again\n") })
			})
		}},
		"amended, rebased and squashed before the push": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "first try\n")
			writeRepoFile(t, h.wt, "work.txt", "work\n")
			gitIn(t, h.wt, "commit", "-q", "-a", "--amend", "-m", "work")
			commitFile(t, h.wt, "more.txt", "more\n")
			h.set(func(h *shipHost) {
				h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
			})
			gitIn(t, h.wt, "fetch", "-q", "origin")
			gitIn(t, h.wt, "rebase", "-q", "origin/main")
			gitIn(t, h.wt, "reset", "-q", "--soft", "origin/main")
			gitIn(t, h.wt, "commit", "-q", "-m", "work in one")
			h.push("last.txt", "last\n")
			h.set(func(h *shipHost) {
				h.merge()
				h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "changed again\n") })
			})
		}},
		"commits after the merge": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			commitFile(t, h.wt, "after.txt", "after\n")
		}, kept: "moved after the merge: 1 new commit"},
		"another request of the branch is open": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.second = true })
		}, kept: " is open"},
		"another request is open and not read yet": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.second, h.unread = true, true })
		}, kept: " is open"},
		"an ignored file": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			noErr(t, os.WriteFile(filepath.Join(h.repo, ".git", "info", "exclude"), []byte("*.local\n"), 0o600))
			writeRepoFile(t, h.wt, "notes.local", "only here\n")
		}, kept: "1 ignored file would be lost"},
		"the request is from a fork": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.fork = true })
		}, kept: "not merged"},
		"the request was closed": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.state = "closed" })
		}, kept: "not merged"},
		"the host does not answer": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("offline") })
		}, kept: "the Git host did not answer"},
		// The branch was reset before the merge, and the commit is nowhere else.
		"a commit reset away": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "lost.txt", "lost\n")
			gitIn(t, h.wt, "reset", "-q", "--hard", "HEAD~1")
			mergedOnHost(t, h)
		}, kept: "it had commits that are on no branch now"},
		// The rebased commit was dropped afterwards: that its first version was
		// replaced by it does not make it safe.
		"a rebased commit reset away": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			commitFile(t, h.wt, "lost.txt", "lost\n")
			h.set(func(h *shipHost) {
				h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
			})
			gitIn(t, h.wt, "fetch", "-q", "origin")
			gitIn(t, h.wt, "rebase", "-q", "origin/main")
			gitIn(t, h.wt, "reset", "-q", "--hard", "HEAD~1")
			h.push("last.txt", "last\n")
			h.set(func(h *shipHost) { h.merge() })
		}, kept: "it had commits that are on no branch now"},
		"a commit on a detached HEAD": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			gitIn(t, h.wt, "switch", "-q", "--detach")
			commitFile(t, h.wt, "side.txt", "side\n")
			gitIn(t, h.wt, "switch", "-q", h.branch)
		}, kept: "it had commits that are on no branch now"},
		"a detached commit that another branch has": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			gitIn(t, h.wt, "switch", "-q", "--detach", "feature")
			gitIn(t, h.wt, "switch", "-q", h.branch)
		}},
		"a submodule on another commit, which status does not show": {setup: func(t *testing.T, h *shipHost) {
			lib := filepath.Join(h.wt, "lib")
			gitIn(t, h.repo, "init", "-q", lib)
			writeGitIdentity(t, lib)
			commitFile(t, lib, "lib.txt", "one\n")
			gitIn(t, h.wt, "-c", "advice.addEmbeddedRepo=false", "add", "lib")
			gitIn(t, h.repo, "config", "diff.ignoreSubmodules", "all")
			mergedOnHost(t, h)
			commitFile(t, lib, "lib.txt", "two\n")
		}, kept: "1 file not committed"},
		"a file not committed": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			writeRepoFile(t, h.wt, "draft.txt", "draft\n")
		}, kept: "1 file not committed"},
		"a stash": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			writeRepoFile(t, h.wt, "work.txt", "stashed\n")
			gitIn(t, h.wt, "stash", "-q")
		}, kept: "a stash was made on it"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				noErr(t, os.Remove(filepath.Join(h.wt, "work.txt"))) // each case makes its own work
				tc.setup(t, h)
				h.m.fetchMerged(false)
				proof := h.proofOf()
				if tc.kept != "" {
					if proof.tip != "" || !strings.Contains(proof.kept, tc.kept) {
						t.Fatalf("proof = %+v, want kept: %q", proof, tc.kept)
					}
					h.m.settleLanded()
					if got := summaryOf(t, h.m, h.id); got.Stage != StageActive || worktreeGone(h.wt) {
						t.Fatalf("settled: %+v", got.Stage)
					}
					return
				}
				if tip := gitOutput(t, h.repo, "rev-parse", h.branch); proof.tip != tip || proof.head != h.head() || proof.into != "" || proof.kept != "" {
					t.Fatalf("proof = %+v, want %s merged as %s", proof, tip, h.head())
				}
				h.m.settleLanded()
				waitUntil(t, "the worktree and branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) })
			})
		})
	}
}

// A request merged into another branch than the default one proves the merge,
// and the Thread, used again, starts from that branch: it has the work.
func TestReopenAfterAMergeIntoAnotherBranch(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		gitIn(t, h.repo, "push", "-q", "origin", "main:refs/heads/release")
		h.set(func(h *shipHost) { h.base = "release" })
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.merge() })
		h.m.settleMerged()
		waitUntil(t, "the worktree and branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) })
		if _, err := h.m.Reopen(h.id); err != nil {
			t.Fatal(err)
		}
		mustSubmit(t, h.m, h.id, "again", mustUUID(t), ModeSend, SubmissionAccepted)
		if got, want := gitOutput(t, h.wt, "rev-parse", "HEAD"), h.rev("release"); got != want {
			t.Fatalf("started again at %s, want release at %s", got, want)
		}
		h.m.mu.Lock()
		place := *h.m.sessions[h.id].folder.place
		h.m.mu.Unlock()
		if place.BranchRemoved || place.MergedInto != "" {
			t.Fatalf("place = %+v", place)
		}
	})
}

// The branch a request was merged into can be gone itself. After a stack of
// requests the default branch has the work then; when that branch was given up,
// the work is on no other branch and stays, here and on the host.
func TestMergedIntoABranchThatIsGone(t *testing.T) {
	t.Parallel()
	for name, landed := range map[string]bool{"the default branch has the work": true, "it was given up": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				gitIn(t, h.repo, "push", "-q", "origin", "main:refs/heads/stack")
				h.set(func(h *shipHost) { h.base = "stack" })
				h.push("work.txt", "work\n")
				h.set(func(h *shipHost) {
					h.merge()
					if landed {
						h.onHost("main", func(dir string) { squashInto(t, dir, "origin/stack") })
					}
				})
				gitIn(t, h.bare, "branch", "-D", "stack")
				h.m.fetchMerged(false)
				proof := h.proofOf()
				if landed != (proof.tip != "") || proof.into != "" || !landed && !strings.Contains(proof.kept, "merged into stack, which does not have the work on the remote now, and main does not have it") {
					t.Fatalf("proof = %+v", proof)
				}
				// The agent's own deletion, and the one of a branch that uam deleted here.
				if _, deny := h.yolo().delete(t, "git push origin --delete "+h.branch); landed != (deny == "") || !landed && !strings.Contains(deny, "merged into stack, which does not have the work") {
					t.Fatalf("refusal = %q", deny)
				}
				want := map[bool]remoteResult{true: remoteGone, false: remoteWaits}[landed]
				if got, err := h.m.deleteRemoteBranch(t.Context(), h.goneHere()); got != want || h.onRemote(h.branch) == landed {
					t.Fatalf("on the host = %s, %v", got, err)
				}
			})
		})
	}
}

// The host is asked again only while its answer can change: a merge stays
// merged, that nothing merged a finished Thread's branch holds for some hours,
// and a new commit is a new question.
func TestHostIsAskedOnlyWhenTheAnswerCanChange(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)
	for name, tc := range map[string]struct {
		said        *hostAnswer
		active, now bool
		want        bool
	}{
		"never asked":                   {nil, false, false, true},
		"another commit":                {&hostAnswer{tip: "b", head: "b", at: at}, false, false, true},
		"merged":                        {&hostAnswer{tip: "a", head: "a", at: at.Add(-99 * time.Hour)}, true, true, false},
		"not merged, just now":          {&hostAnswer{tip: "a", at: at.Add(-time.Hour)}, false, false, false},
		"not merged, some hours ago":    {&hostAnswer{tip: "a", at: at.Add(-hostAskAgain)}, false, false, true},
		"not merged, the owner asks":    {&hostAnswer{tip: "a", at: at.Add(-time.Hour)}, false, true, true},
		"not merged, the Thread active": {&hostAnswer{tip: "a", at: at.Add(-time.Hour)}, true, false, true},
		"a request is open":             {&hostAnswer{tip: "a", open: "pull request #1", at: at.Add(-time.Hour)}, false, false, true},
		"the last question failed":      {&hostAnswer{tip: "a", failed: true, at: at.Add(-time.Hour)}, false, false, true},
	} {
		if got := tc.said.askDue("a", tc.active, tc.now, at); got != tc.want {
			t.Errorf("%s: due = %v", name, got)
		}
	}

	h := newShipHost(t, true)
	common := repoOf(t.Context(), h.repo)
	h.m.worktrees.asked = map[string]hostAnswer{common + "\nold": {at: at}, common + "\nnew": {at: at.Add(time.Hour)}}
	got := h.m.oldestAsks([]hostAsk{{repo: common, branch: "new"}, {repo: common, branch: "old"}, {repo: common, branch: "never"}}, 2)
	if len(got) != 2 || got[0].branch != "never" || got[1].branch != "old" {
		t.Fatalf("asks = %+v", got)
	}
	// After one failure the others of that repository are not asked.
	h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("offline") })
	asks := make([]hostAsk, 3*hostAsksAtOnce)
	for i := range asks {
		asks[i] = hostAsk{repo: common, dir: h.repo, branch: "b", tip: "a"}
	}
	h.m.askHosts(t.Context(), asks)
	if n := h.ran("pr list"); n < 1 || n >= len(asks) {
		t.Fatalf("asked %d times of %d", n, len(asks))
	}
	if a := h.m.hostSaid(common, "b"); a == nil || !a.failed {
		t.Fatalf("answer = %+v", a)
	}
	// A host that does not answer at all is not asked for another repository.
	for i := range asks {
		asks[i].repo = fmt.Sprintf("repository %d", i)
	}
	asked := h.ran("pr list")
	h.m.askHosts(t.Context(), asks)
	if n := h.ran("pr list") - asked; n != len(asks) {
		t.Fatalf("after quick failures asked %d times of %d", n, len(asks))
	}
	var silent atomic.Int32
	h.m.useGH(t, func(ctx context.Context, _ string, _ ...string) (string, error) {
		silent.Add(1)
		<-ctx.Done()
		return "", ctx.Err()
	})
	h.m.worktrees.askTime = 200 * time.Millisecond
	h.m.askHosts(t.Context(), asks)
	if n := silent.Load(); n < 1 || n > hostAsksAtOnce {
		t.Fatalf("asked a silent host %d times", n)
	}
}

// A merged request whose commit or base branch cannot be fetched proves
// nothing now, and neither does a folder git cannot read.
func TestUnreadableMergeIsNoProof(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) {
		h.onHost(h.branch, func(dir string) { commitFile(t, dir, "review.txt", "theirs\n") })
		h.merge()
	})
	common, tip := repoOf(t.Context(), h.repo), gitOutput(t, h.repo, "rev-parse", h.branch)
	ask := []hostAsk{{repo: common, dir: h.wt, branch: h.branch, tip: tip}}
	ssh := gitOutput(t, h.repo, "config", "core.sshCommand")
	gitIn(t, h.repo, "config", "core.sshCommand", "false")
	h.m.askHosts(t.Context(), ask) // the merged commit is not here
	if a := h.m.hostSaid(common, h.branch); !a.failed || a.head != "" {
		t.Fatalf("without the merged commit = %+v", a)
	}
	gitIn(t, h.repo, "config", "core.sshCommand", ssh)
	gitIn(t, h.repo, "fetch", "-q", "origin", h.branch)
	gitIn(t, h.repo, "config", "core.sshCommand", "false")
	h.m.askHosts(t.Context(), ask) // the base is not
	if a := h.m.hostSaid(common, h.branch); !a.failed || a.head != "" {
		t.Fatalf("without the base = %+v", a)
	}
	if p := branchProof(t.Context(), t.TempDir(), false, nil, h.branch, "main", nil); p.tip != "" || p.kept == "" {
		t.Fatalf("outside a repository = %+v", p)
	}
	if p := branchProof(t.Context(), h.repo, false, nil, "uam/none", "main", nil); p.tip != "" || p.kept == "" {
		t.Fatalf("a branch that is gone = %+v", p)
	}
	h.m.askAbout(context.Background(), t.TempDir(), h.branch)
	h.m.askAbout(context.Background(), h.repo, "feature")
	if h.m.hostSaid(common, "feature") != nil {
		t.Fatal("asked about a branch uam did not make")
	}
	if validCommit("--upload-pack=x") || validCommit(strings.Repeat("g", 40)) || !validCommit(tip) {
		t.Fatal("validCommit")
	}
}
