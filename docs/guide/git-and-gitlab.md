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

UAM works in the Git repository of your Project. This page tells how to give a
Thread its own branch or worktree, how to review and revert what it changed,
and how to connect GitLab.

- To keep Threads apart, choose **New worktree** before the first message. See
  [[#Branches and worktrees]].
- To see what a Thread changed, open **Changes** in its menu. See [[#Changes]].
- To start work from an issue, see [[#Threads from open issues]].

## Branches and worktrees

Choose where the Thread works before you send its first message. The choice is
below the message box.

| Choice | What happens |
|---|---|
| **Project folder** | The Thread works in the folder as it is. All Threads there share files, local changes and the branch. |
| **New branch**, in the branch menu | UAM makes a branch in the same folder. Your uncommitted work goes with it. |
| **New worktree** | The Thread gets its own copy of the repository. Use this for work in parallel. |

You can also select an existing branch. If you change the branch of the shared
folder later, it changes for **every Thread there**. First let their work
finish, and commit or stash changed files. A Thread in its own worktree keeps
its branch.

**The base of a new worktree.** **Local** starts from the commit on this
machine. **Remote** gets origin's newest commit first. If that fails, your
message stays in the message box: correct the Git access or choose **Local**.
Uncommitted changes of the Project folder do not come along.

**An existing branch.** To commit to a branch that exists, select it instead of
making a new one. No other checkout may use it. UAM does not delete a branch
that you selected.

**Names and locations.** UAM names new branches from the Thread name or
first message. For example, “Add dark mode” can become
`uam/add-dark-mode`. Key words name it without a model call. For a message
in another alphabet, the [[guide/usage-and-budgets#Background AI|Utility
model]] suggests an English name. A new branch has no upstream yet. To publish it from
its checkout, verify the current branch and run `git push -u origin HEAD`.
**Settings → Threads → Projects & worktrees → Branch prefix** changes the
default `uam/` for future branches. **Edit project → Branch prefix**
overrides it for one Project. Renaming a Thread leaves its branch alone.

Worktrees are in `<repository>/.worktrees/`, unless `worktreePathTemplate` in
your Copilot user settings names another place. **Settings → Threads →
Projects & worktrees** lists them with their size and unsaved work.

**Branching the conversation.** [[guide/conversation#Branch from here]] in a
worktree makes a second worktree from the **current commit**, with the
uncommitted files. This is so also when you branch from an older reply. Changes
in submodules can stop the copy. Save them first.

### Cleanup and recovery

UAM removes a Thread's worktree after you settle, archive or delete the Thread.
It keeps the worktree when another active Thread uses it, or when it has
changed files, new files, ignored files such as `.env`, or another branch than
the Thread's. An unchanged file from [[#Worktree setup]] does not count.

**Ignored content under these names can disappear without a warning** when the
worktree goes away.

`node_modules`, `dist`, `build`, `bin`, `target`, `.venv`, `venv`,
`__pycache__`, `.cache`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`,
`.tox`, `.gradle`, `.next`, `.turbo`, `coverage`, `test-results`,
`playwright-report`, `.DS_Store`.

You can also choose **Remove** in Settings. If the worktree has changes, UAM
asks first. **Your confirmation deletes them.** When **Remove** is not
available, look for a Thread or a Terminal command that runs there, a Git lock
or another branch. If commits are on no branch, run `git branch <name>` in the
worktree first.

Manual settlement normally leaves the branch. Deleting the Thread can
also delete its UAM-created branch if Git considers it merged into its
upstream or, without one, the repository's HEAD. **That upstream may be
the feature branch itself.** UAM can also clean up branches after their
work lands on the default branch, including after manual settlement.
It recognizes recorded branches and the legacy `uam/` namespace.

To continue a Thread whose worktree is gone, reopen it and send a message. UAM
makes the worktree again from the branch. If UAM removed the merged branch, it
starts from origin's default branch. If the branch is gone for another reason,
restore it yourself first.

## Worktree setup

A new worktree has no ignored files and no installed packages. UAM can prepare
it, so that the agent can build and test at once. This applies to each new or
restored worktree, also of child Threads and routines.

**Copy ignored files.** Add a file `.worktreeinclude` to the Project folder. It
has the syntax of `.gitignore`. UAM copies each ignored file that matches, such
as `.env`. It never copies a tracked file or a link that leads out of the
Project. If more than 500 files or 100 MB match, UAM copies none. A note in the
Thread tells what UAM did not copy.

**Run a setup command.** Open **Settings → Threads → Projects & worktrees →
Worktree setup** and choose **Set** beside a Project. Enter one command, such
as `npm ci`. Only you can set it: UAM does not read it from the repository, and
an agent cannot change it.

**Set a command only for a Project you trust.** It runs as your user without
approval in every permission mode, and it can run scripts of the branch.

- The command runs once, after the copy and before the first message goes to
  the agent. Your messages wait. It can run for ten minutes.
- If it fails, the message still goes. You and the agent see the exit code and
  the end of the output.
- **Stop** ends the command and pauses the queue. **Resume** then sends the
  messages without a second run.
- If UAM stops during the command, resume the queue or send a message after the
  restart. The command then runs again.
- Threads that share a worktree share its setup. The others wait for it too.
  **Stop** in the Thread that started it ends it for all.

**Ports.** Each worktree gets ten ports between 20000 and 29999 until it is
removed. The agent knows them, and the setup command gets the first one as
`UAM_PORT_BASE`. UAM does not reserve them: another program can take one.

**Cleanup.** Files that UAM copied or that the command made do not keep the
worktree on disk while they are unchanged. UAM remembers up to 500 such files
and 100 MB. Add files of your own only after the command ends. UAM cannot tell
them from its output before that.

## Changes

**Changes** shows the files that this Thread changed, also those of its
subagents and those it committed. Open it from the Thread's menu or the work
column.

1. Select a file to see its changed lines. **Committed** and **Not committed**
   filter the list.
2. Select lines to comment on them. **Send N comments to the thread** sends all
   comments as one message.
3. Mark a file **Viewed**. The mark goes away when the file changes again.

A turn's **View changes** shows only what that turn did. Comments and marks stay
in this browser until you send them.

**The list can be incomplete, and a file can also have changes of other people
or Threads.** Files marked **Session tracking** can come from shell commands and
are read-only here. Look also at **Also changed in this folder** and at
`git status` before you trust the list.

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

If Git features are not available, open the warning. It tells the reason. In a
folder without a repository, **Set up git here** makes one. The
[[guide/conversation#Finish evidence|evidence]] of a turn works without Git.

## Project web link

The Thread's menu has two links to the web.

- **Open project on the web** opens the repository. The same link is beside the
  Project in **Search**.
- **Open fix-login on the web** opens the branch, here `fix-login`. If the
  branch is not on origin, the entry says so and opens the default branch.

UAM finds both addresses from `origin`. For another host, open **Edit project →
Branch link** and enter an address with `{branch}` once, such as
`https://git.example.org/team/app/-/tree/{branch}`. Do not put a password in it.
Clear the field to have no branch link.

## GitLab authentication and settings

UAM reads merge requests, pipelines and issues from GitLab with your account.

1. Open **Settings → Accounts → GitLab**. Choose **Add host**.
2. Enter the host. Choose how UAM signs in, or keep **Auto**.
3. Choose **Save hosts**, then **Check access**.

**Auto** tries a saved token, then `GITLAB_TOKEN` or `GL_TOKEN` of the service,
then Git Credential Manager, then `glab`. UAM uses the two variables only for
`GITLAB_HOST` (`gitlab.com` if it is not set) and for hosts you added here. If
your hosts need different tokens, choose a source for each.

**Check access** tests the first host of the list. It shows the account, the
rights of the token and its end date. It does not test a Project.

## GitLab links and pipelines

When `origin` is on GitLab, the work column shows the Thread's merge request
and pipeline. Open the pipeline to see its jobs, read the **Log** of a failed
job, or choose **Investigate** to start a Thread that looks for the cause.
Check the commit before you act: the pipeline can belong to a commit that the
Thread did not make. **No pipeline** tells why none shows.

Two switches in **Settings → Threads → Pipelines & reviews** act on a failure
by themselves. Both are off by default and cost credits.

- **Investigate failed GitLab pipelines** starts a Thread that investigates. It
  does not start one when only the runner failed.
- **Send failed pipelines back to the Thread** sends the failed jobs to the
  Thread that pushed. See [[guide/agents-and-automation#Failed pipelines]].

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

The first step of Spec Kit or OpenSpec can start from a GitLab issue. See
[[guide/spec-tools#From a GitLab issue]].

UAM runs `glab` for this and for open issues. Each call has a limit of 20
seconds and 1 MiB. `glab` gets `GITLAB_TOKEN` or `GL_TOKEN` only for the hosts
named in [[#GitLab authentication and settings]].
