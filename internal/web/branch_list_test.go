package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func (h *shipHost) list() Worktrees {
	h.t.Helper()
	w := h.ts.do(http.MethodGet, "/api/worktrees", "", withCookie(h.ts))
	var list Worktrees
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &list) != nil {
		h.t.Fatalf("list = %d %s", w.Code, w.Body)
	}
	return list
}

func (h *shipHost) clean() CleanResult {
	h.t.Helper()
	w := h.ts.do(http.MethodPost, "/api/worktrees/clean", "{}", withCookie(h.ts))
	var out CleanResult
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil {
		h.t.Fatalf("clean = %d %s", w.Code, w.Body)
	}
	return out
}

// removeBranch is the owner's click on a branch of the list; it returns the
// refusal, "" for none.
func (h *shipHost) removeBranch(b KeptBranch) (int, string) {
	h.t.Helper()
	body, err := json.Marshal(map[string]string{"project_id": b.ProjectID, "branch": b.Branch, "tip": b.Tip})
	noErr(h.t, err)
	w := h.ts.do(http.MethodPost, "/api/worktrees/branch/remove", string(body), withCookie(h.ts))
	return w.Code, w.Body.String()
}

// away settles h's Thread and waits for what that removes.
func (h *shipHost) away() {
	h.t.Helper()
	if _, err := h.m.Settle(h.id); err != nil {
		h.t.Fatal(err)
	}
	h.removals()
}

// awayUnasked is away while the host answers nothing, so uam does not hear of
// the last push.
func (h *shipHost) awayUnasked() {
	h.t.Helper()
	repo := repoOf(h.t.Context(), h.repo)
	heard := h.m.hostSaid(repo, h.branch)
	h.away()
	h.m.mu.Lock()
	defer h.m.mu.Unlock()
	h.m.worktrees.asked[repo+"\n"+h.branch] = *heard
}

// The list says of each branch of finished work why it is still here, in a few
// words, and how many commits are on no other branch.
func TestListSaysWhyABranchStays(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		setup   func(t *testing.T, h *shipHost)
		kept    string
		commits int
		held    bool // no Delete, which git would always refuse
	}{
		"never pushed": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			commitFile(t, h.wt, "more.txt", "more\n")
			h.away()
		}, kept: "not merged", commits: 2},
		"the host was not asked": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			h.away()
			gitIn(t, h.repo, "push", "-q", "origin", h.branch)
		}, kept: "not merged. UAM has not asked the Git host about its last commit yet"},
		"a new push since the host was asked": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.m.fetchMerged(true)
			h.push("more.txt", "more\n")
			h.awayUnasked()
		}, kept: "not merged. UAM has not asked the Git host about its last commit yet"},
		"the host knows no request": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.away()
			h.m.fetchMerged(true)
		}, kept: "not merged"},
		"commits that a question does not find": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			commitFile(t, h.wt, "lost.txt", "lost\n")
			gitIn(t, h.wt, "reset", "-q", "--hard", "HEAD~1")
			h.away()
			gitIn(t, h.repo, "push", "-q", "origin", h.branch+":main")
		}, kept: "it had commits that are on no branch now"},
		"in a rebase": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			commitFile(t, h.wt, "more.txt", "more\n")
			h.away()
			gitIn(t, h.repo, "switch", "-q", h.branch)
			gitIn(t, h.repo, "-c", "sequence.editor=sed -i 1s/pick/edit/", "rebase", "-q", "-i", "HEAD~2")
		}, kept: "a rebase or a bisect in a worktree goes back to it", commits: 2, held: true},
		"in a bisect": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			commitFile(t, h.wt, "more.txt", "more\n")
			h.away()
			gitIn(t, h.repo, "switch", "-q", h.branch)
			gitIn(t, h.repo, "bisect", "start", "HEAD", "HEAD~2")
		}, kept: "a rebase or a bisect in a worktree goes back to it", commits: 2, held: true},
		"an open request": {setup: func(t *testing.T, h *shipHost) {
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) { h.state = "opened" })
			h.away()
		}, kept: "is open"},
		"new commits after the merge": {setup: func(t *testing.T, h *shipHost) {
			mergedOnHost(t, h)
			commitFile(t, h.wt, "late.txt", "late\n")
			h.away()
		}, kept: "moved after the merge: 1 new commit", commits: 1},
		"a branch request": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			h.away()
			noErr(t, h.m.store.Update(func(cfg *store.Config) error {
				cfg.WebForks = map[string]store.WebFork{mustUUID(t): {Provider: "fake", Workdir: h.repo, Place: &store.WebPlace{Mode: placeWorktree, Branch: h.branch}}}
				return nil
			}))
		}, kept: "a branch request waits for it", commits: 1},
		"the Project's folder is on it": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			h.away()
			gitIn(t, h.repo, "switch", "-q", h.branch)
		}, kept: "it is checked out in a folder that UAM does not remove", commits: 1},
		"merged since the last clean-up": {setup: func(t *testing.T, h *shipHost) {
			commitFile(t, h.wt, "work.txt", "work\n")
			h.away()
			gitIn(t, h.repo, "push", "-q", "origin", h.branch+":main")
		}, kept: keptMerged},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newShipHost(t, true)
			tc.setup(t, h)
			list := h.list()
			i := slices.IndexFunc(list.Branches, func(b KeptBranch) bool { return b.Branch == h.branch })
			if i < 0 {
				t.Fatalf("not listed: %+v", list)
			}
			b := list.Branches[i]
			if !strings.HasSuffix(b.Kept, tc.kept) || b.Commits != tc.commits || b.TaskID != h.id || b.Stage != StageSettled || b.ProjectID == "" {
				t.Fatalf("listed as %+v", b)
			}
			if (b.URL != "") != (name == "an open request") {
				t.Fatalf("request = %q", b.URL)
			}
			if tc.held && len(b.Unavailable) == 0 {
				t.Fatalf("offered for deletion: %+v", b)
			}
			// What the list does not offer is refused, whatever is sent.
			if len(b.Unavailable) > 0 {
				if code, said := h.removeBranch(b); code != http.StatusConflict || !branchExists(t, h.repo, h.branch) {
					t.Fatalf("remove = %d %s", code, said)
				}
			}
		})
	}
}

// A worktree of a finished Thread says why it stays, one of an active Thread
// says nothing, and neither branch is listed a second time.
func TestListSaysWhyAWorktreeStays(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	writeRepoFile(t, h.wt, "draft.txt", "draft\n")
	entry := func() WorktreeEntry {
		t.Helper()
		list := h.list()
		if len(list.Worktrees) != 1 || len(list.Branches) != 0 {
			t.Fatalf("list = %+v", list)
		}
		return list.Worktrees[0]
	}
	if e := entry(); e.Kept != "" {
		t.Fatalf("active Thread: %+v", e)
	}
	if _, err := h.m.Settle(h.id); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the host to be asked", func() bool { return h.m.hostSaid(repoOf(t.Context(), h.repo), h.branch) != nil })
	if e := entry(); e.Kept != "1 file not committed" {
		t.Fatalf("with a file = %q", e.Kept)
	}
	if code, said := h.removeBranch(KeptBranch{ProjectID: entry().ProjectID, Branch: h.branch, Tip: gitOutput(t, h.wt, "rev-parse", "HEAD")}); code != http.StatusConflict || !strings.Contains(said, "Remove the worktree first") {
		t.Fatalf("remove = %d %s", code, said)
	}
	// An ignored file would be lost with the folder too.
	noErr(t, os.Rename(filepath.Join(h.wt, "draft.txt"), filepath.Join(h.wt, "keep.local")))
	noErr(t, os.WriteFile(filepath.Join(h.repo, ".git", "info", "exclude"), []byte("*.local\n"), 0o600))
	if e := entry(); e.Kept != "1 ignored file would be lost" {
		t.Fatalf("with an ignored file = %q", e.Kept)
	}
	noErr(t, os.Remove(filepath.Join(h.wt, "keep.local")))
	gitIn(t, h.wt, "switch", "-q", "--detach")
	if e := entry(); e.Kept != "its worktree is on another branch" {
		t.Fatalf("off its branch = %q", e.Kept)
	}
}

// "Clean up merged" asks the host at once, also about what it asked a moment
// ago, takes what is merged, of active Threads too, and counts what stays.
func TestCleanMerged(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.freeze(t)
	h.push("work.txt", "work\n")
	gitIn(t, h.repo, "branch", "uam/unfinished", "main")
	h.m.recordBranch(repoOf(t.Context(), h.repo), "uam/unfinished")
	gitIn(t, h.repo, "switch", "-q", "uam/unfinished")
	commitFile(t, h.repo, "unfinished.txt", "unfinished\n")
	gitIn(t, h.repo, "switch", "-q", "main")
	if got := h.clean(); got != (CleanResult{Stay: 1}) {
		t.Fatalf("nothing merged = %+v", got)
	}
	h.set(func(h *shipHost) {
		h.merge()
		h.onHost("main", func(dir string) { commitFile(t, dir, "work.txt", "changed again\n") })
	})
	if got := h.clean(); got != (CleanResult{Worktrees: 1, Branches: 1, Stay: 1, Remote: 1}) {
		t.Fatalf("merged = %+v", got)
	}
	if !worktreeGone(h.wt) || branchExists(t, h.repo, h.branch) || !branchExists(t, h.repo, "uam/unfinished") || summaryOf(t, h.m, h.id).Stage != StageSettled {
		t.Fatalf("worktree gone %v, branch %v", worktreeGone(h.wt), branchExists(t, h.repo, h.branch))
	}
	waitUntil(t, "the branch on origin to go", func() bool { return !h.onRemote(h.branch) && len(h.remotes()) == 0 })
	// One that went before the count was read is in it too.
	if n := h.m.retryRemoteBranches(0); n != 1 {
		t.Fatalf("deleted on origin meanwhile: counted %d", n)
	}
}

// One branch that is not merged goes on the owner's word, at the commit they
// saw. Its copy on origin stays, and its Thread can be used again.
func TestRemoveOneBranch(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	commitFile(t, h.wt, "work.txt", "work\n")
	gitIn(t, h.wt, "push", "-q", "origin", h.branch)
	if code, said := h.removeBranch(KeptBranch{ProjectID: summaryOf(t, h.m, h.id).ProjectID, Branch: h.branch, Tip: gitOutput(t, h.wt, "rev-parse", "HEAD")}); code != http.StatusConflict {
		t.Fatalf("of an active Thread = %d %s", code, said)
	}
	h.away()
	b := h.list().Branches[0]
	if !b.Pushed || b.Commits != 0 {
		t.Fatalf("listed as %+v", b)
	}
	for name, tc := range map[string]struct {
		change func(b *KeptBranch)
		code   int
	}{
		"another commit":        {func(b *KeptBranch) { b.Tip = gitOutput(t, h.repo, "rev-parse", "main") }, http.StatusConflict},
		"not one of uam's":      {func(b *KeptBranch) { b.Branch = "main" }, http.StatusNotFound},
		"an unknown Project":    {func(b *KeptBranch) { b.ProjectID = mustUUID(t) }, http.StatusNotFound},
		"no branch of a Thread": {func(b *KeptBranch) { b.Branch = "" }, http.StatusNotFound},
	} {
		other := b
		tc.change(&other)
		if code, said := h.removeBranch(other); code != tc.code || !branchExists(t, h.repo, h.branch) {
			t.Fatalf("%s = %d %s", name, code, said)
		}
	}
	if code, said := h.removeBranch(b); code != http.StatusNoContent || branchExists(t, h.repo, h.branch) || !h.onRemote(h.branch) {
		t.Fatalf("remove = %d %s, on origin %v", code, said, h.onRemote(h.branch))
	}
	if list := h.list(); len(list.Branches) != 0 {
		t.Fatalf("still listed: %+v", list.Branches)
	}
	if _, err := h.m.Reopen(h.id); err != nil {
		t.Fatal(err)
	}
	if _, err := h.m.Submit(h.id, PromptRequest{Text: "again", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil {
		t.Fatal(err)
	}
	if worktreeGone(h.wt) {
		t.Fatal("the Thread has no worktree")
	}
}

// A page that waits for the sizes gets the last list with them, and reads no
// branch again for it.
func TestListForTheSizesReadsNothingAgain(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	sized := func() Worktrees {
		t.Helper()
		w := h.ts.do(http.MethodGet, "/api/worktrees?sizes=1", "", withCookie(h.ts))
		var list Worktrees
		if err := json.Unmarshal(w.Body.Bytes(), &list); w.Code != http.StatusOK || err != nil || len(list.Worktrees) != 1 {
			t.Fatalf("list = %d %v %s", w.Code, err, w.Body)
		}
		return list
	}
	before := sized().Worktrees[0] // none was read yet, so this one is
	writeRepoFile(t, h.wt, "more.txt", "more\n")
	waitUntil(t, "the size", func() bool { return sized().Worktrees[0].SizeBytes != nil })
	if got := sized().Worktrees[0]; got.Uncommitted != before.Uncommitted || before.Uncommitted != 1 {
		t.Fatalf("read again: %+v, before %+v", got, before)
	}
	if got := h.list().Worktrees[0]; got.Uncommitted != 2 || got.SizeBytes == nil {
		t.Fatalf("a full read = %+v", got)
	}
}
