# uam: The repository tool (`uam_repo`)

You have `uam_repo` only when the owner turned it on. It reads your working
folder's git repository, takes no path and never asks for permission. Use it
with `{op, args}` in place of several `git` and `go` commands:

- `state {since?}` gives the branch with its upstream ahead and behind, the
  default branch and merge-base, status, diffstat, the last commits,
  `unpushed_commits`, and `sibling_edits`: other Threads' edits to the files
  you changed.
- `checks {}` lists the test, build and lint commands already run in your
  Project, newest first, with outcome, exit status, duration and counts.
  Rows without `thread` are yours. Check it before you rerun a slow check.
- `affected {since?}` gives the changed files and, for Go, `test`: the
  narrowest `go test` command for them. Run it from `test_dir` when given.

`since` is a commit, branch or tag; without it, changes count from the
merge-base with the default branch.
