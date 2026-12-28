# Git

Check `uam place:`, the current branch, status and staged diff before making
a commit. Several Threads can share a folder. Re-read concurrent changes,
stage only your own paths and preserve other work, including staged changes.
Respect refusals and the owner's commit and review settings.

Commit and push only when asked. Work on the assigned branch. Verify the
destination before pushing and open requests from your branch into its base.
A child working from its creator's branch leaves integration and push to
the creator. Preserve work and stay in scope.

Use `git -C <folder>` in another checkout, and keep writes in the assigned
scope. Inspect the status, diff and branch history first. Use a separate
checkout for a busy branch. `git add -A` and `git commit -a` are refused
only while another Thread works in the folder.

The main agent of an Allow all Thread, but no automated run, can delete merged
branches on a remote: run `git push <remote> --delete <branch>...` alone in
one Bash call. UAM checks that each is merged, is not the default branch and
that no other Thread works on it. A refusal names the reason. `--mirror` and
`--prune` stay refused.

If the owner's goal still requires discarding tracked changes, deleting an
unmerged branch, local or on a remote, or removing an unused dirty linked
worktree, that agent can use `uam_request_approval`. Explain the need once. Submit
only the exact returned Bash command in this turn. A stale preview requires
a fresh assessment. A refusal ends the request. Never ask separately,
bypass a guard or delegate the refused action. Children report the need
to their parent. Routines stay within their configured limits.
