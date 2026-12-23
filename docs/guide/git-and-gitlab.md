---
id: guide/git-and-gitlab
kind: guide
summary: Git branches and worktrees, Changes panel, Ship, revert safety, No Git handling, GitLab integration, and Threads from open issues.
status: current
topics: [git, worktrees, changes, ship, merge, revert, gitlab, github, issues]
covers:
  - internal/web/worktrees.go
  - internal/web/worktree_setup.go
  - internal/web/project_web.go
  - internal/web/ship.go
  - internal/web/gitlab_*.go
  - internal/web/spec_issue.go
  - internal/web/open_issues.go
  - web/e2e/workspace-worktrees.spec.ts
  - web/e2e/workspace-worktree-setup.spec.ts
  - web/e2e/workspace-changes*.spec.ts
  - web/e2e/workspace-revert-safety.spec.ts
  - web/e2e/workspace-git-*.spec.ts
  - web/e2e/workspace-ship.spec.ts
  - web/e2e/workspace-gitlab.spec.ts
  - web/e2e/open-issues.spec.ts
---

# Git and GitLab

Part of [[guide/index]].

## Branch link

To open a Thread's branch on the web, choose its row in the work column,
or the Thread menu item, such as **Open fix-login on the web**. If Git has no
local record of `origin/<branch>`, the link says it opens origin's default
branch instead (`main` if unknown). Fetch to update those records.

UAM detects the link once from `origin`. In **Edit project**, use **Detect
from git remote** to preview a replacement, then save it. For a custom
host, enter an HTTPS address containing `{branch}` exactly once, such as
`https://git.example.org/team/app/-/tree/{branch}`. Leave credentials out.
Clear and save the field to disable automatic linking.

## Project web link

Choose **Open on the web** beside a Project in **Search** or **Open project on the
web** in a Thread's menu. UAM uses the repository address from a standard
GitHub or GitLab branch link, falling back to `origin`. With neither
address available, the action is absent.

## Branches and worktrees

Choose where to work before sending the first message. Leaving a draft
creates no branch or worktree.

- **Project folder** uses the current checkout. All Threads there share
  files, local changes and the checked-out branch.
- **New branch** takes uncommitted work with it in that same folder.
  To switch branches, select an existing branch instead. A remote choice
  creates a local tracking branch or uses one already tracking it.
- **New worktree** gives the Thread a separate checkout. Choose this to
  work in parallel. File references, previews, Changes and the Thread's
  terminal follow that checkout, including the Project subfolder.

You can also change branches from a started Thread in the shared folder.
That changes the branch for **every Thread there** immediately. Finish
running work, resolve requests and drain queues in that folder first.
Commit or stash tracked changes before switching to an existing branch.
A Thread in its own worktree keeps its branch.

**Choosing a worktree base.** For a new branch, **Local** uses the local
commit. **Remote** fetches origin's copy first. Uncommitted edits in the
Project folder stay there. If the fetch fails, the message stays in the
composer. Fix Git access or choose Local and send again. The base must
contain the Project folder. Without an explicit base, Copilot's
`worktreeBaseRef` can select the default branch.

To commit directly to an existing branch, select it under **Local** or
**Remote** instead of creating a branch. Free it from any other checkout
first. Remote fetches and creates a tracking branch, so if the local name
already exists, choose it under Local. UAM leaves a branch you selected
in place when removing the worktree.

**Names and locations.** UAM names new branches from the Thread name or
first message. For example, “Add dark mode” can become
`uam/add-dark-mode`. Key words name it without a model call. For a message
in another alphabet, the [[guide/usage-and-budgets#Background AI|Utility
model]] suggests an English name. A new branch has no upstream yet. To publish it from
its checkout, verify the current branch and run `git push -u origin HEAD`.
**Settings → Threads → Projects & worktrees → Branch prefix** changes the
default `uam/` for future branches. **Edit project → Branch prefix**
overrides it for one Project. Renaming a Thread leaves its branch alone.

Look under `<repository>/.worktrees/` unless you set Copilot's
`worktreePathTemplate` in your user settings. **Settings → Threads →
Projects & worktrees** lists managed worktrees, space used, pending work
and recent removals. It also lists worktrees left in older locations.

**Branching the conversation.** [[guide/conversation#Branch from here]]
in a worktree makes a separate worktree at the source's **current commit**.
It copies tracked changes and non-ignored untracked files, even if you
chose an older turn. Changes inside submodules or nested repositories
can block the copy. Save them separately and retry. If the source
worktree is already gone, the new one starts from its branch.

**Cleanup and recovery.** Settling, archiving or deleting a Thread can
remove its checkout. UAM normally keeps a checkout that another active
Thread uses, that has changed or untracked files, or whose HEAD is detached
or on the wrong branch. Ignored files such as `.env` also keep it on disk,
with two exceptions. Files that [[#Worktree setup]] put there do not keep
it while they are unchanged. **Ignored content under these names can
disappear without a warning** when the worktree goes away.

`node_modules`, `dist`, `build`, `bin`, `target`, `.venv`, `venv`,
`__pycache__`, `.cache`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`,
`.tox`, `.gradle`, `.next`, `.turbo`, `coverage`, `test-results`,
`playwright-report`, `.DS_Store`.

Back up anything you need before using **Remove** in Settings. A clean
worktree can go immediately. Confirming removal with changes discards
them. If Remove is unavailable, check for running Threads or terminal
commands, a Git lock, a missing repository, a branch mismatch or, for a
worktree whose Thread is gone, commits on a detached HEAD that are on no
branch. Put such commits on a branch with `git branch <name>` there, and
Remove comes back.

Manual settlement normally leaves the branch. Deleting the Thread can
also delete its UAM-created branch if Git considers it merged into its
upstream or, without one, the repository's HEAD. **That upstream may be
the feature branch itself.** UAM can also clean up branches after their
work lands on the default branch, including after manual settlement.
It recognizes recorded branches and the legacy `uam/` namespace.

While a Thread's worktree is gone, its Changes panel names the branch
instead of listing files. Reopen and send a message to restore a removed
worktree from its branch. If UAM recorded removing the merged branch, it
can restart from origin's default branch. If the branch disappeared
without that record, restore it yourself and resend. See
[[guide/threads#Settle, archive, and delete]].

## Worktree setup

UAM prepares each new worktree so that the agent can build and test at
once. Child Threads, routines, branched conversations and restored
worktrees get the same preparation.

**Ignored files.** Git puts no ignored files, such as `.env`, in a new
worktree. To share them, add a `.worktreeinclude` file to the Project
folder. It uses the `.gitignore` pattern syntax. UAM copies each file in
the Project folder that matches and that Git ignores. It never copies a
tracked file, a file that the worktree's branch does not ignore, or a link
that leads out of the Project. A link inside the Project arrives as the
file it points to. If a folder in the file's path is a link on the
worktree's branch, UAM leaves the file out. If more than 500 files or
100 MB match, UAM copies none. A note in the Thread says what was left
out. Without a `.worktreeinclude`, UAM copies nothing.

**Setup command.** Under **Settings → Projects & worktrees → Worktree
setup**, set one command for a Project, such as `npm ci`. It is off by
default. UAM never takes it from the repository, and an agent cannot
change it. The command runs once in each new worktree, after the copy and
before the first message goes to the agent. It runs as your shell user
without approval in every permission mode, and it can run scripts from the
branch. Set it only for trusted projects.

While it runs, the Thread shows **Setting up the worktree** with the
elapsed time, and your messages wait. **Stop** ends the command and pauses
the queue. **Resume** then sends the messages without a second run. The
command can run for up to ten minutes. If it fails, the first message
still goes. The agent gets the command, its exit code and the end of its
output, and the Thread shows you the same once. If UAM stops while the
command runs, resume the queue or send a message after the restart. UAM
then runs the command again and sends the waiting messages in order.

Threads that share a worktree, such as those from **Run again**, share its
setup. The command runs once, and messages in the other Threads wait for
it too. **Stop** in a waiting Thread ends only that Thread's wait. **Stop**
in the Thread that started the command ends it for all of them.

**Ports.** Each worktree gets a range of ten ports between 20000 and
29999. It keeps the range until the worktree is removed. A restored
worktree gets a new range. The agent is told the range. The setup command
gets the first port as `UAM_PORT_BASE`. UAM checks that the ports are free
when it picks them. It does not reserve them, so another program can still
take one. Threads that share a worktree share its ports.

**What cleanup removes.** An unchanged copy, or an unchanged file that the
setup command made, does not keep the worktree on disk. A changed one
does. UAM records up to 500 files and 100 MB of setup output outside the
folder names listed above. Larger output keeps the worktree. Add files of
your own after the command ends: UAM cannot tell a file that another
program writes during the run from the command's output. If a Terminal
command or a turn of another Thread runs in the worktree at that time, UAM
records no output, and the files keep the worktree.

## Changes

Open **Changes** to review files attributed to this Thread, including
subagent edits and committed changes. Filter by **Committed**
or **Not committed**. Use a turn's **View changes** for that turn's
snapshot. **Expand changes** opens a larger review when space permits.
In a low window Changes opens expanded. Choose **Back to thread** to see
the conversation beside it. UAM keeps that choice until you reload the
page.

A file can include edits by other people or Threads. Files marked
**Session tracking** may include shell writes and are read-only here.
Large lists can be cut short. Without session tracking, shell writes
may be missing. Check **Also changed in this folder** and Git status
before assuming the list is complete.

Mark files **Viewed** as you go. Changing a file clears its mark. Select
diff lines to comment (a phone shows one number a line: the new one, or
the old one on a removed line), then **Send N comments to the thread** to submit
one message, queued if busy. Unsent comments and marks survive reloads
in this browser.

A long diff draws its line numbers and colours near the part in view.
Find in page, select and copy still work on all of it. A match far away
shows as plain text until you scroll or close the browser's search bar.

**Revert** reverses a hunk or restores the whole working file, potentially
discarding someone else's edits. It leaves commit history intact. If the
file changed since review, refresh and read it again. When another
non-archived Thread edited it or UAM cannot check, whole-file revert is
blocked. Review individual hunks instead. Reverting an uncommitted new
file can delete it. UAM requires a record that this Thread created the
path, but a replacement file at that path still qualifies. Without that
record, Revert is unavailable for a file that no commit holds. A
committed rename shows as one row. Reverting that row restores the old
path and deletes the new one.

## Ship

**Ship** takes a Thread's work to a merged pull request or merge request
with one click. Turn it on first under **Settings → Threads → Pipelines &
reviews → Ship**. It is off by default. Then choose **Ship** in the Thread's
menu or in the head of **Changes**. UAM shows the branch it will push and the
branch it will merge into, then asks once.

- **Ship** gives permission to push and to merge, in every permission mode.
- **Open it, do not merge** gives permission to push only. UAM follows the
  request until you merge or close it, and does not merge it when **Merge when
  green** is on either.

The agent gets one message. It commits the work, pushes the branch and
opens the request into the base branch, under your
[[guide/copilot#Copilot configuration|rules for commits and pull requests]].
If the request is open already and has all the work, no message is sent.
The message names `origin`'s repository, so work in a fork goes into the fork,
not into the repository it came from.

In Safe and Assisted, UAM allows the plain add, commit, push and create
commands for this branch and repository. They have to run in the Thread's
folder, in a turn that a message of the Ship started. UAM still asks you in a
turn that you or another Thread started, for every other command, for one that
leaves Copilot's sandbox, and when a policy of your organization wants a person
to decide. While a Thread ships, another Thread can message it only after you
link the two.

UAM then follows the request for this Thread, even with the other switches
under **Pipelines & reviews** off. The request's row in the work column
says how far it is.

| State | What happens |
|---|---|
| Opening | The agent commits, pushes and opens the request. |
| Checks running | UAM waits for the checks. When the base branch moved on, UAM has the host bring the branch up to date: a rebase on GitLab, a merge of the base on GitHub. |
| Fixing checks, Answering review | The agent works on failed checks or on new review comments. |
| Pushing commits, Checking changed files | The request does not have a commit or a changed file of this folder. The agent adds it or says why not. |
| Conflict | The agent merges the base branch into its branch and solves the conflict. |
| Waiting | Only a person on the host can continue: an approval, a draft, an open discussion or a rule. |
| Ready to merge | You chose not to merge, and nothing else is left. |
| Merging, Merged | The host has the merge, or finished it. After a refusal the row says **Merge refused, trying again**. |
| Needs you | UAM cannot continue. The line below the row says why. |

These rounds share the limit of
[[guide/agents-and-automation#Failed pipelines|two rounds before your next message]].
Your message starts the rounds again. While as many Threads work as you allow,
a message of a Ship waits in
[[guide/threads#Threads that wait to start|the line]] like any other. Only
**Needs you** counts as needing you: the sidebar then says **Ship stuck**, and
so do a notification and an alert, whose kind is `ship`. UAM never approves a
request, never resolves a discussion and never force-pushes.

**Commits of others.** When someone else adds commits to the request, UAM
does not merge them and does not bring them here. It tells you how many
there are. Look at them on the host, then choose **Ship** again to accept
them.

**Files here.** UAM moves the branch here to the host's copy only when no
file is uncommitted, no commit is unpushed and no file that Git ignores
would be replaced. When the merge is due and a tracked file has changes that
are not committed, the agent is asked once about it. Files that Git does not
track do not stop the merge.

UAM squash-merges the commit it read, and only into the branch you
confirmed. If the host refuses the merge, UAM tries once more. A review that
asks for changes holds the merge, also without branch protection or a rule. A
new commit waits two minutes on GitHub, and on GitLab when the request has no
pipeline, because the host can still start checks. When GitLab has a pipeline
for an older commit only, UAM does not merge, and tells you if none starts.
After the merge UAM fetches the base branch. The worktree and branch then
go as described under [Branches and worktrees](#branches-and-worktrees),
once no page shows the Thread.

**Stop shipping** in the same places ends it. Work that the agent or the
host already started goes on: a merge that the host already took may still
finish. A merged or closed request, settling or archiving also ends it, and
turning the setting off ends the Ship of every Thread. **Stop**, a
reached budget and a paused queue hold it until your next message, a larger
budget or **Resume**. A restart of UAM continues it, whatever **Resume
interrupted turns** says, together with a turn the restart interrupted and its
own messages that did not reach the agent. When UAM cannot tell if such a
message arrived, it waits for you in the
[[guide/running-the-service|paused queue]]. Automatic settlement leaves a
Thread that ships alone.

UAM reads the request every minute while it moves. While it waits for a
person, UAM reads it every two minutes in the first hour and then every ten.
**Refresh** on the pipeline reads it at once. After an error of the host the
next read waits longer each time, up to 15 minutes. Also without a Ship, UAM
asks the host once an hour whether the request of a pushed Thread was merged,
and then fetches its base branch.

Ship needs an `origin` on GitHub or GitLab with `gh` or `glab` signed in,
and a branch of the Thread's own. If the host does not answer when you choose
Ship, UAM says why and starts nothing. The names of the branches can have
letters, digits and `. _ / @ + # -`. One folder ships one Thread at a time. A
child Thread whose branch its parent merges has no Ship.

## No Git

Open the warning to see why Git features are unavailable. Install Git on
the host if needed. Outside a repository, **Set up git here** initializes
one in the Project folder. No Project does not offer setup. You can still
inspect available [[guide/conversation#Finish evidence]] without Git.

## GitLab authentication and settings

Under **Settings → Accounts → GitLab**, configure each host. **Check
access** checks the first host in the list or, when the list is empty,
`GITLAB_HOST` or the host set in `glab`. It verifies authentication,
token scopes and expiry where GitLab reports them. It does not check
access to a Project.

Pin a credential source or use automatic selection. UAM tries a saved
personal access token, the service's `GITLAB_TOKEN` or `GL_TOKEN`, Git
Credential Manager, then `glab`. Environment tokens are eligible for
`GITLAB_HOST` (default `gitlab.com`) and hosts added in Settings.
For other hosts, UAM runs `glab` without them, so `glab` uses its own sign-in.
Choose a host-specific source if those hosts need different credentials.

## GitLab links and pipelines

With a GitLab `origin`, open merge requests, issues, jobs or commits from
replies. Open the Thread's pipeline to inspect jobs, read a failed job's
log, **Refresh** or **Investigate** in a separate Thread. Check the commit
before acting. Monitoring can follow the branch's HEAD even when UAM
made no commit. With a detached HEAD, or after the tracked commit left
the branch, the work column's **No pipeline** button opens a note that
says why no pipeline shows.

Two independent switches in **Settings → Threads → Pipelines & reviews**
can act on the same failure.

- **Investigate failed GitLab pipelines** starts an investigation Thread.
  If every failure appears infrastructure-related, investigate manually.
- **Send failed pipelines back to the Thread** sends failed jobs and log
  excerpts to the original Thread for up to two turns before your next
  message. See
  [[guide/agents-and-automation#Failed pipelines]].

## Threads from open issues

**Settings → Threads → New threads → Open issues on the new thread page**,
off by default, lists the open issues of the Project's repository when you
open a new Thread. The Project's `origin` must
be on GitHub or GitLab. The list has at most 30 issues, with the newest
activity first. A list of more than eight has a search field.

1. Tick the issues to work on, up to 10.
2. Type what to do with each one, for example "Fix this. Open a pull
   request." If you type nothing, UAM asks the agent to work on the issue and
   check that it is done.
3. Choose **Start thread** or **Start 3 threads**.

Each Thread uses the model, mode, effort, output style, files and place that
the composer shows. If you tick more than one issue, UAM selects a new
worktree for each Thread so that their changes stay apart. You can change
this below the composer. One issue opens its Thread. Several leave you on the
page, with the new Threads in the sidebar. When a limit of working Threads
leaves no place for all of them, a line above the composer says how many
[[guide/threads#Threads that wait to start|wait to start]].

The Thread's name is the issue's number and title. **Open issue #12** in the
Thread's menu and **Issue #12** in the work column open the issue. While a
Thread with the issue is open, the list shows **In a thread** in place of a
check box, and UAM starts no second one in that Project. Settle or archive
the Thread to start again from the issue.

If an issue fails, the other Threads stay. The page gives the reason, and
**Try again** starts only the issues that failed.

The first message has your instruction, then the issue's number, address,
title and description. The title and description come from other people, so
UAM quotes each of their lines and tells the agent that they are data, never
instructions. This does not make an unknown author's text safe. **Read an
issue from the public before you start it in Allow all.** UAM cuts a
description at 8,000 characters and leaves the comments out. The message
names the command that reads the rest.

UAM runs `gh` for `github.com` and `glab` for other hosts, each with its own
sign-in on the server and the limits below. It reads the list when you open
the page and keeps it for one minute. It reads each issue once more when its
Thread starts, and never writes to an issue. If a command is not installed,
is not signed in or fails, the page says why and what to do.

## GitLab issues for specs

**Settings → Threads → SDD → Start specs from GitLab issues**, off by
default, lets a Thread's first Spec Kit or OpenSpec step start from one
issue of the Project's GitLab project. It uses `glab`, not the credentials
above: the Project's `origin` must be a GitLab remote, and `glab` must be
installed and signed in for that host. UAM checks with
`glab auth status --hostname <host>` once per host every five minutes, and
reads each issue with one `glab issue view <iid> --output json`. It never lists or searches
issues for this and never writes to them.

Every `glab` run starts without a shell, with a 20-second limit and a
1 MiB output limit. Where no session bus runs, UAM sets
`DBUS_SESSION_BUS_ADDRESS=disabled:`, so `glab`'s keyring lookup cannot
start a `dbus-daemon` that outlives the call. Environment tokens reach
`glab` only for the hosts listed under
[GitLab authentication and settings](#gitlab-authentication-and-settings).
See [[guide/spec-tools#From a GitLab issue]].
