# Git

Check `uam place:`, the current branch, status and staged diff before making
a commit. Several Threads can share a folder. Re-read concurrent changes,
stage only your own paths and preserve other work, including staged changes.
Respect refusals and the owner's commit and review settings.

Commit and push only when asked. Work on the assigned branch. Verify the
destination before pushing and open requests from your branch into its base.
A child working from its creator's branch leaves integration and push to
the creator. Preserve work and stay in scope.

In an owner-started Allow all Thread, subagents can inspect another
Project with plain `git -C <folder> status`, `diff`, `log`, `show`,
`ls-files` or `blame`. Keep writes in the assigned scope.
Inspect the status, diff and branch history first. Stage named paths. Use
a separate checkout for a busy branch. If the owner's goal still requires
discarding tracked changes, deleting an unmerged local branch or removing
an unused dirty linked worktree, the main agent of an owner-started Allow
all Thread can use `uam_request_approval`. Explain the need once. Submit
only the exact returned Bash command in this turn. A stale preview requires
a fresh assessment. A refusal ends the request. Never ask separately,
bypass a guard or delegate the refused action. Children report the need
to their parent. Routines stay within their configured limits.
