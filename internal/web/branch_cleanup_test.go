package web

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// branchesOf lists the local branches of repo.
func branchesOf(t *testing.T, repo string) []string {
	t.Helper()
	return strings.Fields(gitOutput(t, repo, "branch", "--format=%(refname:short)"))
}

// Deleting a Thread takes the branch uam made for it when git reads the
// branch as fully merged (git branch -d), whether its worktree goes now or
// went when it settled. A branch with commits found nowhere else stays.
func TestDeleteRemovesAMergedThreadBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	empty, project := worktreeThread(t, ts, repo, "")
	another := func() SessionSummary {
		sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}})
		noErr(t, err)
		return sum
	}
	unmerged, merged := another(), another()
	commitFile(t, unmerged.Workdir, "unmerged.txt", "u\n")
	commitFile(t, merged.Workdir, "merged.txt", "m\n")
	// Settling takes the worktree and keeps the branch; then its work lands.
	_, err := ts.m.Settle(merged.ID)
	noErr(t, err)
	waitUntil(t, "settled worktree removed", func() bool { return worktreeGone(merged.Worktree.Path) })
	if !slices.Contains(branchesOf(t, repo), merged.Worktree.Branch) {
		t.Fatal("settling removed the branch")
	}
	gitIn(t, repo, "merge", "-q", "--no-edit", merged.Worktree.Branch)

	for _, sum := range []SessionSummary{empty, unmerged, merged} {
		_, err := ts.m.Archive(sum.ID)
		noErr(t, err)
		noErr(t, ts.m.Delete(sum.ID))
	}
	waitUntil(t, "merged branches removed", func() bool {
		left := branchesOf(t, repo)
		return !slices.Contains(left, empty.Worktree.Branch) && !slices.Contains(left, merged.Worktree.Branch)
	})
	waitUntil(t, "unmerged worktree removed", func() bool { return worktreeGone(unmerged.Worktree.Path) })
	// The removal holds ops until it has dealt with the branch.
	ts.m.worktrees.ops.Lock()
	ts.m.worktrees.ops.Unlock() //nolint:staticcheck // only waits for the removal in flight
	if left := branchesOf(t, repo); !slices.Contains(left, unmerged.Worktree.Branch) || !slices.Contains(left, "feature") {
		t.Fatalf("branches left = %v, want %s and feature kept", left, unmerged.Worktree.Branch)
	}
	if got := gitOutput(t, repo, "log", "-1", "--format=%s", unmerged.Worktree.Branch); got == "" {
		t.Fatal("the unmerged commit is gone")
	}
}

// Removing a worktree no Thread has takes the branch uam made for it when
// git reads it as merged, and keeps it otherwise.
func TestRemovingAnOrphanWorktreeTakesItsMergedBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	addProject(t, ts.m, repo)
	// Left by Threads since deleted. One is only known by its name: a colleague
	// can have made it, so its folder goes on the owner's word and it stays.
	root := t.TempDir()
	for _, name := range []string{"merged", "unmerged", "unknown"} {
		gitIn(t, repo, "worktree", "add", "-q", "-b", "uam/"+name, filepath.Join(root, name))
		if name != "unknown" {
			ts.m.recordBranch(repoOf(t.Context(), repo), "uam/"+name)
		}
	}
	commitFile(t, filepath.Join(root, "unmerged"), "work.txt", "work\n")
	list, err := ts.m.ListWorktrees(t.Context())
	noErr(t, err)
	if len(list.Worktrees) != 3 {
		t.Fatalf("worktrees = %+v", list.Worktrees)
	}
	for _, e := range list.Worktrees {
		if e.TaskID != "" || e.Unavailable != nil {
			t.Fatalf("listed = %+v", e)
		}
		noErr(t, ts.m.RemoveWorktree(t.Context(), e.Path, false))
		if !worktreeGone(e.Path) {
			t.Fatalf("%s not removed", e.Path)
		}
	}
	if left := branchesOf(t, repo); slices.Contains(left, "uam/merged") || !slices.Contains(left, "uam/unmerged") || !slices.Contains(left, "uam/unknown") {
		t.Fatalf("branches left = %v, want uam/unmerged and uam/unknown kept and uam/merged gone", left)
	}
}
