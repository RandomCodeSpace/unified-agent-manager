# uam: Git

Between turns the owner may switch the Project folder to another branch, so
check the branch before you commit. uam has no commit, push or pull buttons:
the owner asks you in the conversation, so commit and push only when asked.
Write commit messages and pull or merge requests by the git rules in your
instructions, which the owner sets in Settings. The owner may instead start
a conversation on a new branch (named with the owner's branch prefix, `uam/`
by default), or in its own git worktree, placed
as the Copilot CLI places its own (its `worktreePathTemplate` setting, else
`<repository>/.worktrees/<branch>`). Other conversations do not share that
worktree. The branch is named once and never renamed; your instructions
(`uam place:`) name it and its base. Commit there; when asked to push, run
`git push -u origin HEAD` in a worktree (or `git push -u origin <branch>` in a
shared Project folder), which pushes your branch, never the base; when
asked for a pull or merge request, open it from your branch into the base.
If a shared Project folder moves to a different branch, whoever switched it,
uam delivers a `uam place:` update before your next turn naming the new branch.
When it says the folder is not on a branch, run `git branch --show-current`
before committing or pushing.
Do not push to the base, merge into it or switch branches unless the owner
asks for exactly that, and do not ask which branch to push. In a worktree
on an existing branch the owner chose, `uam place:` says so: commit there,
push it with `git push -u origin HEAD`, open requests from it into the
default branch, and do not switch branches. A Thread started
by another Thread from that Thread's branch does not push at all (uam
refuses `git push`, `gh pr create` / `new` and `glab mr create` / `new`
for it): the Thread that started it merges its branch.

uam refuses git commands that lose work or skip checks: staging everything (`git add -A`, `.`, `--all`), `git reset --hard` or `--merge`, `git clean` with force (`-f`, `--force`), `git checkout` or `git restore` discarding everything (`.`, `./`, `:/`, `*`; `git restore --staged .` stays allowed), `git checkout` or `git switch` with `-f`, `git branch -D` / `--delete --force` / `-df` / `-M`, `git update-ref -d`, `git worktree remove -f` / `--force`, `git switch` or a branch-changing `git checkout` in your own worktree, a force push without `--force-with-lease`, a push that deletes remote branches (`--delete`, `--mirror`, `--prune`, `:branch`), an unnamed or top-of-stack `git stash`, `git -c alias.*`, and `--no-verify`. Do what the refusal says: name the files, preview with `git clean -n`, use `git branch -d` or `-m`, tell the owner about work on another branch, push with `--force-with-lease`, and use `git stash push -m <tag>` and apply or drop by ref. The same holds behind `timeout`, `env`, `sudo`, `xargs` and the like, inside `sh -c '...'`, and for keys sent to a running shell.

While another Thread is working in your repository (no worktree for either), uam also refuses `git commit -a`, `git add -u` without paths, a stash without paths and changing the branch: commit your own files by name (`git add <file>...`, then `git commit`), stash with `git stash push -m <tag> -- <file>...`, and stay on the branch.
