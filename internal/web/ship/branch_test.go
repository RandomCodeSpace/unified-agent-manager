package ship

import (
	"fmt"
	"strings"
	"testing"
)

// request is the request of r's branch, as the host has it now.
func (r *repository) request() Request {
	r.t.Helper()
	return Request{Branch: "work", Base: "main", Head: strings.Fields(run(r.t, r.here, "ls-remote", "origin", "refs/heads/work"))[0]}
}

// updated is r's request after main moved on and the host brought the branch up to
// date with it: a rebase, or with merge a merge of main.
func (r *repository) updated(merge bool, more ...func(dir string)) Request {
	r.t.Helper()
	before := r.request().Head
	r.onHost("main", func(dir string) { commit(r.t, dir, "other.txt", "other\n") })
	r.onHost("work", func(dir string) {
		if merge {
			run(r.t, dir, "merge", "-q", "--no-ff", "-m", "update", "origin/main")
		} else {
			run(r.t, dir, "rebase", "-q", "origin/main")
		}
		for _, change := range more {
			change(dir)
		}
	})
	req := r.request()
	req.UpdateOf = before
	return req
}

func TestFollow(t *testing.T) {
	t.Parallel()
	theirs := func(t *testing.T) func(string) {
		return func(dir string) { commit(t, dir, "theirs.txt", "theirs\n") }
	}
	amended := func(t *testing.T) func(string) {
		return func(dir string) {
			write(t, dir, "theirs.txt", "theirs\n")
			run(t, dir, "add", "theirs.txt")
			run(t, dir, "commit", "-q", "--amend", "--no-edit")
		}
	}
	for name, tc := range map[string]struct {
		request func(t *testing.T, r *repository) Request
		want    Standing
	}{
		"the same commit": {func(t *testing.T, r *repository) Request { return r.request() }, Standing{Relation: Same}},
		"a head that origin does not have any more": {func(t *testing.T, r *repository) Request {
			req := r.request()
			req.Head = strings.Repeat("a", 40)
			return req
		}, Standing{Relation: Moved}},
		"commits of others": {func(t *testing.T, r *repository) Request {
			r.onHost("work", func(dir string) { theirs(t)(dir); commit(t, dir, "two.txt", "two\n") })
			return r.request()
		}, Standing{Relation: Foreign, Commits: 2}},
		"commits of others that the owner accepted": {func(t *testing.T, r *repository) Request {
			r.onHost("work", theirs(t))
			req := r.request()
			req.Accepted = req.Head
			return req
		}, Standing{Relation: Behind}},
		"one more than the owner accepted": {func(t *testing.T, r *repository) Request {
			accepted := r.onHost("work", theirs(t))
			r.onHost("work", func(dir string) { commit(t, dir, "two.txt", "two\n") })
			req := r.request()
			req.Accepted = accepted
			return req
		}, Standing{Relation: Foreign, Commits: 1}},
		"a commit that is not pushed": {func(t *testing.T, r *repository) Request {
			commit(t, r.here, "more.txt", "more\n")
			return r.request()
		}, Standing{Relation: Unpushed}},
		"an amended commit": {func(t *testing.T, r *repository) Request {
			run(t, r.here, "commit", "-q", "--amend", "-m", "better said")
			return r.request()
		}, Standing{Relation: Unpushed}},
		"a push that the request does not have yet": {func(t *testing.T, r *repository) Request {
			req := r.request()
			commit(t, r.here, "more.txt", "more\n")
			run(t, r.here, "push", "-q", "origin", "work")
			return req
		}, Standing{Relation: Unpushed, OnOrigin: true}},
		"a rebase by the host": {func(t *testing.T, r *repository) Request { return r.updated(false) },
			Standing{Relation: Behind, Updated: true}},
		"a merge by the host": {func(t *testing.T, r *repository) Request { return r.updated(true) },
			Standing{Relation: Behind}},
		"a commit on top of a rebase": {func(t *testing.T, r *repository) Request { return r.updated(false, theirs(t)) },
			Standing{Relation: Foreign, Commits: 1}},
		"a commit on top of a merge": {func(t *testing.T, r *repository) Request { return r.updated(true, theirs(t)) },
			Standing{Relation: Foreign, Commits: 1}},
		"a merge by the host with more in it": {func(t *testing.T, r *repository) Request { return r.updated(true, amended(t)) },
			Standing{Relation: Foreign, Commits: 1}},
		"a rebase that left a commit out": {func(t *testing.T, r *repository) Request {
			commit(t, r.here, "second.txt", "second\n")
			run(t, r.here, "push", "-q", "origin", "work")
			return r.updated(false, func(dir string) { run(t, dir, "reset", "-q", "--hard", "HEAD~1") })
		}, Standing{Relation: Dropped, Commits: 1}},
		// GitLab's rebase drops a merge, and with it what only the merge holds.
		"a rebase that left the work of a merge out": {func(t *testing.T, r *repository) Request {
			r.onHost("main", func(dir string) { commit(t, dir, "first.txt", "first\n") })
			run(t, r.here, "fetch", "-q", "origin")
			run(t, r.here, "merge", "-q", "--no-ff", "--no-commit", "origin/main")
			commit(t, r.here, "solved.txt", "only in the merge\n")
			run(t, r.here, "push", "-q", "origin", "work")
			return r.updated(false)
		}, Standing{Relation: Dropped, Commits: 1}},
		"a rebase after a plain merge of the base": {func(t *testing.T, r *repository) Request {
			return mergedThenRebased(t, r)
		}, Standing{Relation: Behind, Updated: true}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := newRepository(t)
			req := tc.request(t, r)
			tc.want.Here = run(t, r.here, "rev-parse", "HEAD")
			seen := run(t, r.here, "rev-parse", "refs/remotes/origin/work")
			git := r.git()
			got, err := git.Follow(req)
			if err != nil || git.Err() != nil || got != tc.want {
				t.Errorf("Follow = %+v, %v; want %+v", got, err, tc.want)
			}
			if now := run(t, r.here, "rev-parse", "HEAD"); now != tc.want.Here || run(t, r.here, "rev-parse", "refs/remotes/origin/work") != seen {
				t.Error("moved the branch, or what git push --force-with-lease goes by")
			}
		})
	}
}

func mergedThenRebased(t *testing.T, r *repository) Request {
	t.Helper()
	r.onHost("main", func(dir string) { commit(t, dir, "first.txt", "first\n") })
	run(t, r.here, "fetch", "-q", "origin")
	run(t, r.here, "merge", "-q", "--no-ff", "-m", "merge the base", "origin/main")
	run(t, r.here, "push", "-q", "origin", "work")
	return r.updated(false)
}

// A command that gave no answer says nothing about the branch.
func TestFollowWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		merge  bool
		broken string
		skip   int
	}{
		{false, "rev-parse HEAD", 0}, {false, "rev-parse --verify", 0}, {false, "rev-parse --verify", 1},
		{false, "merge-base", 0}, {false, "merge-base", 1}, {false, "merge-base", 2}, {false, "merge-tree", 0},
		{false, "reflog", 0}, {false, "rev-list", 0}, {false, "rev-list", 1}, {false, "cherry", 0}, {false, "cherry", 1},
		{true, "rev-parse --verify", 1}, {true, "merge-base", 1}, {true, "merge-base", 2}, {true, "merge-tree", 0}, {true, "cherry", 0},
	} {
		t.Run(fmt.Sprintf("%v/%s %d", tc.merge, tc.broken, tc.skip), func(t *testing.T) {
			t.Parallel()
			r := newRepository(t)
			var req Request
			if tc.merge {
				req = r.updated(true)
			} else {
				req = mergedThenRebased(t, r)
			}
			r.broken, r.skip = tc.broken, tc.skip
			git := r.git()
			if got, err := git.Follow(req); err == nil || git.Err() == nil {
				t.Errorf("Follow = %+v, asked %q", got, r.asked)
			}
		})
	}
	for _, branch := range []string{"work", "main"} {
		r := newRepository(t)
		r.onHost("work", func(dir string) { commit(t, dir, "theirs.txt", "theirs\n") })
		req := r.request()
		if branch == "work" {
			req.Branch = "gone"
		} else {
			req.Base = "gone"
		}
		if got, err := r.git().Follow(req); err == nil {
			t.Errorf("without origin's %s: Follow = %+v", branch, got)
		}
	}
}

func TestOverwrites(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		there, added string
		want         bool
	}{
		"nothing there":         {"", "data", false},
		"the same file":         {"data", "data", true},
		"a file for its folder": {"data", "data/new.txt", true},
		"another file":          {"else", "data", false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := newRepository(t)
			from := run(t, r.here, "rev-parse", "HEAD")
			to := commit(t, r.here, tc.added, "added\n")
			run(t, r.here, "reset", "-q", "--hard", from)
			if tc.there != "" {
				write(t, r.here, ".git/info/exclude", "/"+tc.there+"\n")
				write(t, r.here, tc.there, "only here\n")
			}
			git := r.git()
			if got := git.Overwrites(r.here, from, to); got != tc.want || git.Err() != nil {
				t.Errorf("Overwrites = %v, %v", got, git.Err())
			}
			if git.Overwrites(r.here, from, from) {
				t.Error("no change overwrites a file")
			}
			if !git.Overwrites(r.here, from, "nothing") || git.Err() == nil || !r.ran("diff --no-renames") {
				t.Errorf("without an answer it can move: %v", git.Err())
			}
		})
	}
	// A file past the end of a list that is too long would not be seen.
	long := NewGit(func(limit int, _ ...string) ([]byte, int, string, error) {
		return []byte(strings.Repeat("\x00", limit)), 0, "", nil
	}, nil)
	if !long.Overwrites(t.TempDir(), "a", "b") {
		t.Error("a list that is cut lets it move")
	}
}
