---
id: guide/git-and-gitlab
kind: guide
summary: Git branches and worktrees, Changes panel, Ship, revert safety, No Git handling, GitLab integration, and Threads from open issues.
status: current
topics: [git, worktrees, changes, ship, merge, revert, gitlab, github, issues]
covers:
  - internal/web/worktrees.go
  - internal/web/worktree_folder.go
  - internal/web/worktree_start.go
  - internal/web/shared_folder.go
  - internal/web/fork_worktree.go
  - internal/web/place_notes.go
  - internal/web/branch_switch.go
  - internal/web/place_options.go
  - internal/web/worktree_setup.go
  - internal/web/project_web.go
  - internal/web/ship.go
  - internal/web/ship_git.go
  - internal/web/ship_rules.go
  - internal/web/ship_start.go
  - internal/web/ship_step.go
  - internal/web/ship/
  - internal/web/gitlab_*.go
  - internal/web/codehost/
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

- To keep Threads apart, choose a new worktree before the first message. See
  [[#Branches and worktrees]].
- To see what a Thread changed, open **Changes** in its menu. See [[#Changes]].
- To start work from an issue, see [[#Threads from open issues]].

## Branches and worktrees

A new Thread starts in a **new worktree** from the default branch of origin. You
can choose another place before you send the first message. The button below the
message box says where the Thread runs, for example **New worktree from
origin/main**, and opens the list of the places. A Project without Git or without
a remote starts in its folder.
To start each Thread in the Project folder, set **Settings → Projects and
worktrees → New threads start in**.

| Choice | What happens |
|---|---|
| **New worktree with a new branch** | The Thread gets its own copy of the repository. Use this for work in parallel. |
| **New worktree on a branch that exists** | The same, on a branch that you select. |
| **Project folder → As it is, on \<branch\>** | The Thread works in the folder. All Threads there share files, local changes and the branch. |
| **Project folder → New branch, from \<branch\>** | UAM makes a branch in the same folder. Your uncommitted work goes with it. |
| **Switch the folder to** | UAM switches the folder to a branch that you select. |

**Find a branch** looks through all of them. If you change the branch of the shared
folder later, it changes for **every Thread there**. First let their work
finish, and commit or stash changed files. A Thread in its own worktree keeps
its branch.

**The base of a new worktree.** **origin/main** gets origin's newest commit first.
If that fails, UAM uses the last copy on this machine, and a line in the Thread
says so. Without such a copy, your message stays in the message box: correct the
Git access or choose the row **as the folder has it**. That one starts from the
branch that the Project folder has now, with the commits that you did not push.
Uncommitted changes of the Project folder do not come along. When the Copilot
setting `worktreeBaseRef` of the repository is `head`, a new worktree starts from
the branch of the Project folder.
If the Project is a subfolder, that folder must be inside the worktree on the
branch you choose. UAM checks this again when you reopen the Thread.

**An existing branch.** To commit to a branch that exists, select it instead of
making a new one. No other checkout may use it. UAM does not delete a branch
that you selected.

**Names.** UAM names a new branch from the key words of the Thread name or the first
message: "Add dark mode" becomes `uam/add-dark-mode`. Only for a message in another
alphabet does it ask the [[guide/usage-and-budgets#Background AI|Utility model]] for
an English name. A new name of the Thread does not change the branch.

**Settings → Projects and worktrees → Branch prefix** changes `uam/` for
later branches. **Edit project → Branch prefix** does this for one Project.

A new branch is not on origin yet. To publish it, run `git push -u origin HEAD` in its
folder.

Worktrees are in `<repository>/.worktrees/`, unless `worktreePathTemplate` in
your Copilot user settings names another place. **Settings → Projects and
worktrees** lists them with their size and unsaved work, and the
branches that UAM made.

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
`playwright-report`, `.DS_Store`, and the file `.specify/feature.json` of Spec Kit.

You can also choose **Remove** in Settings. If the worktree has changes, UAM
asks first. **Your confirmation deletes them.** When **Remove** is not
available, look for a Thread or a Terminal command that runs there, a Git lock
or another branch. If you made a commit with a detached HEAD, give it a
branch before you switch back. If you already switched back, use
`git branch <name> <commit>` with the commit that UAM shows.

**Merged branches.** UAM deletes a branch that it made when the work is merged
and nothing would be lost. It does this when you put the Thread away, and every
hour for the branches that stayed. The work is merged when one of these is true:

- The default branch of origin has all the changes. A squash or a rebase counts
  when Git can check the files without a custom merge driver.
- GitHub or GitLab says that the pull or merge request of the branch is merged,
  with the last commit of the branch, and the branch it was merged into, or the default
  branch, still has that merge.

When somebody reverts a merge on the default branch, UAM does not keep the branch of
that merge: make a new one from the request.

UAM keeps a list of the branches that it made. A branch of a colleague stays, also
when its name starts with `uam/`.

**The branch on origin** goes too. Before that, UAM asks origin and GitHub or GitLab
again: the same commit must be merged at that moment, and no open request may be from
the branch or merge into it. In doubt it stays, and **Projects and worktrees** says why,
for example when somebody pushed to it, when the server does not allow it, or when the
remote pushes to another address or SSH port. **Clean up merged** makes UAM try again.

Before the first one, a line above the message field (or at the foot of Home) tells you
about it, and UAM waits at least 10 minutes. To keep all of them, set **Delete merged
branches on the remote too** to off in **Projects and worktrees**. If you turn it on
again, UAM uses the commit it recorded when it removed the local branch.

**Branches that stay.** The lists in **Settings → Projects and worktrees** say for each one why it is still there:

| Reason | What you can do |
|---|---|
| Not merged | Merge it, or delete it if you do not need it. |
| A request is open | Merge or close the request. |
| Moved after the merge | It has commits that the request did not have. Look at them first. |
| Files not committed | Commit them, or remove the worktree. |
| Ignored files would be lost | Look at them, for example `.env`. Then remove the worktree. |
| GitLab gives UAM no access to the project | Give it access, then choose **Clean up merged**. See [[#GitLab authentication and settings]]. |
| UAM has no record that it made this branch | Delete it if it is yours and you do not need it. |
| It had commits that are on no branch now | Such commits can be lost. Look with `git reflog`. |
| A stash was made on it | Use or drop the stash. |
| The default branch of origin is not known here | Run `git remote set-head origin --auto` in the Project folder. Until then, new Threads also start in that folder. |

**Clean up merged…** does the check of the hour now and says what it removed. To
delete one branch that is not merged, use **Delete** in its row. UAM first says
how many commits you lose. A copy on origin stays.

When you delete a Thread, UAM can also remove its branch if the local upstream
branch has all its commits. Without an upstream, UAM checks the branch of the
Project folder. For a remote upstream, UAM asks the remote for its last commit.
If the remote does not answer or the commits differ, UAM keeps the local branch.
The copy on origin stays until it is merged.

To continue a Thread whose worktree is gone, send a message. UAM makes the
worktree again from the branch. Until then, the `@` list shows the files of the
branch. If UAM removed the merged branch, it starts from the branch that has the
work, normally origin's default branch. If the branch is gone for another reason,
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

**Run a setup command.** Open **Settings → Projects and worktrees → Setup
command of each project** and choose **Set** beside a Project. Enter one command, such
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
subagents and those it committed. Open it from the **Changes** tab of the right
column, the Thread's menu or the work column.

All changed files stand in one page, one below the other. First come the files that
are in no commit.

1. Scroll, or go from change to change with the two arrows at the top. **N files**
   opens the list of the files with a filter. Select a file there to go to it. The
   commits stand under **Committed** in the changed lines. When the panel fills the
   window, the list stands beside the lines.
2. Select lines to comment on them, or **Comment** at a part.
   - **Add to the comments** keeps the comment at its line. **Send N comments** at the
     foot sends all of them as one message.
   - **Send now** sends only this one.
   - A comment that you do not finish keeps its field. When its line moves, the
     comment goes with it. When the line changes, it stands at the head of the file.
3. Mark a file **Viewed** to fold it. The mark goes away when the file changes again.

To see only what one turn did, select the files in that turn's line. Comments and
marks stay in this browser until you send them.

UAM reads the list again when a tool, a command or a turn changed files, after a
revert, and when you come back to the page. What another program changed can take
up to one minute to show. **Read again** in the menu of the panel (**…**) reads it at
once.

**Hide whitespace changes** in the same menu shows only the other changes. The
line counts stay the same. **Revert** is off for a part or a file with a hidden
change, so that it never undoes a change that you do not see. While you have a
comment on a hidden line that you did not send, the whole diff shows.

**The list can be incomplete, and a file can also have changes of other people
or Threads.** Files marked **Session tracking** can come from shell commands and
are read-only here. Look also at **Also changed here, not by this thread** and at
`git status` before you trust the list.

**Revert** at a part takes that part back, and **Revert file** in the menu of a file
(**…**) restores the whole file, potentially discarding someone else's edits. It acts at
once and leaves a line with **Undo** at its place. When UAM cannot keep what the revert
takes away, it asks first. It leaves commit history intact. If the
file changed since review, read it again. When another
non-archived Thread edited it or UAM cannot check, whole-file revert is
blocked. Review individual hunks instead. Reverting an uncommitted new
file can delete it. UAM requires a record that this Thread created the
path, but a replacement file at that path still qualifies. Without that
record, Revert is unavailable for a file that no commit holds. A
committed rename shows as one row. Reverting that row restores the old
path and deletes the new one. If the old path is in use again, move the
file there to a safe place first. The same goes for a file or a link in the
place of one of its folders, and for a folder with files in its place. A file
behind a link that is newer than the Thread's edit cannot be reverted, because
it can be another file.

A revert changes no other file and runs no hook of the repository. If the file
changes at the same moment, the revert stops and the file stays as it is. When
UAM itself stops during a revert, the other text can be beside the file, with a
name that starts with `.uam-`.

UAM keeps what a revert takes away: up to 4 MB for one file, and 16 MB and 50
reverts for one Thread. It keeps them in memory, so they are gone after a restart
of UAM. An undo brings back the content, the permissions, the link and the old
name of the file. It works only while the file is as the revert left it, so it
never takes away what came after. Undo the last revert of a file first, also when
another Thread that is not settled made it.

## Ship

**Ship** takes a Thread's work to a merged pull request or merge request with one
click: the agent commits, pushes and opens the request, and UAM follows and merges it.

1. Turn on **Settings → Git and pipelines → Ship**. It is off by default.
2. Choose **Ship** in the Thread's menu or at the foot of **Changes**.
3. Check what the question says: the files that the agent commits, the branch that it
   pushes, and the branch that takes them. Then choose **Ship**. It allows the push and
   the merge, in each permission mode.
   - Without the check mark at **Merge when the checks pass**, it allows only the push.
     UAM follows the request until you merge or close it, also when **Merge when green**
     is on.
4. Watch the request in the work column. Act when it says **Needs you**, or when it waits
   for a person on the host.

You need an `origin` on GitHub or GitLab, `gh` or `glab` signed in on the server, and a
branch of the Thread's own. Branch names can have letters, digits and `. _ / @ + # -`. One
folder ships one Thread at a time. A child Thread whose branch its creator merges has no
Ship. If the host does not answer, UAM starts nothing and tells why.

| State | What happens |
|---|---|
| **Opening** | The agent commits, pushes and opens the request. UAM skips this if the request is open and complete. |
| **Checks running** | UAM waits. If the base branch is newer, the host updates yours: GitLab with a rebase, GitHub with a merge. After 20 updates UAM stops and needs you: choose **Ship** again to continue. |
| **Fixing checks**, **Answering review**, **Conflict** | The agent works on failed checks, new comments or a conflict with the base branch. |
| **Reviewing**, **Checking findings** | A second model reads the changes, or the agent works on what it found. See [[#Review by a second model]]. |
| **Pushing commits**, **Checking changed files** | The request misses a commit or a changed file. The agent adds it or tells why not. |
| **Waiting** | A person must act on the host: an approval, a draft, an open discussion or a rule. |
| **Ready to merge** | You chose not to merge. All else is done. |
| **Merging**, **Merged** | After **Merge refused, trying again**, UAM tries once more. |
| **On hold** | You stopped the Thread, its budget is reached or its queue is paused. Your next message, a larger budget or **Resume** continues it. |
| **Needs you** | UAM cannot continue and tells why, for example when it does not know if your last message arrived. The sidebar shows **Ship stuck**, and you get a notification and an [[guide/running-the-service#Alerts to a web address|alert]]. |

The agent gets at most
[[guide/agents-and-automation#Failed pipelines|two rounds before your next message]],
also when the other switches on that page are off. With a limit of working Threads, these
messages [[guide/threads#Threads that wait to start|wait]] like all others.

### What your click allows

In Safe and Assisted, UAM allows the simple commands that add, commit, push and create
the request, for this branch and the repository of `origin`. So work in a fork stays in
the fork. The commands must run in the Thread's folder, in a turn that Ship started. UAM
still asks you for all other commands, in turns that you or another Thread started, when a
command leaves Copilot's sandbox, and when your organization's policy wants a person.

**UAM never approves a request, never resolves a discussion and never force-pushes.** The
agent follows your
[[guide/copilot#Copilot configuration|rules for commits and pull requests]]. A
[[guide/agents-and-automation#Messages between Threads|message of another Thread]] never
joins a turn that Ship started. It waits for the next turn.

### What UAM merges

UAM makes a squash merge of the commit that it checked, only into the branch that you
confirmed. It does not merge:

- when a review asks for changes, also without a rule on the host;
- in the first two minutes of a commit on GitHub, or on GitLab without a pipeline, because
  checks can still start;
- when GitLab has a pipeline only for an older commit. UAM tells you if no new one starts;
- when `origin` now points to another project. Check the remote and choose **Ship** again;
- when the request has **commits of other people**. Looking at a commit with a
  detached HEAD does not accept it. UAM also asks when a rebase by the host
  changes the files, even if only the spacing changed. Check the changes on
  the host. To accept them, choose **Ship** again;
- before it asked the agent, once, about changed files that are not committed. New files
  that Git does not track do not matter.

UAM moves your branch to the state of the host only when all is committed and pushed and
no ignored file gets replaced. After the merge, it fetches the base branch. When no page
shows the Thread, the worktree and the branch go as in [[#Cleanup and recovery]].

### Review by a second model

Turn on **Review by a second model** below **Ship**. It is off by default. When the
request is open, another model reads its changes, beside the checks. The merge waits for
it, at most five minutes for each try.

UAM takes a model of another vendor if you have one: the one with the highest price that
is not above the price of the Thread's model. If you have only one model, that one does it.

**Only a review of the newest commit counts**, on its way into the branch that you
confirmed:

- **No fault**: UAM continues to the merge.
- **Faults**: the agent gets them as one of its two rounds and checks each one. After its
  turn the model reads the changes again, with the earlier faults and the agent's last
  reply. So the agent can say why something is no fault, but the model decides.
- **Still a fault after the rounds**: the Ship **needs you**. The Thread shows the full
  list. If you choose **Ship** again, the question says that you accept these faults, and
  UAM merges that commit. Unchecking **Merge when the checks pass** accepts nothing.
- **A new commit, or another branch to merge into**: the model reads it. What you accepted
  before does not count for it.
- **No review**: if the review fails or takes too long, UAM tries it again. If it still has
  none, or the daily limit is reached, the Ship **needs you** and says why. If you choose
  **Ship** again, UAM merges that commit without a review. To have it reviewed, choose
  **Stop shipping** and then **Ship**.

It reports only real faults: a wrong result, lost data, a security hole or something that
no longer works.

**One Ship has at most three reviews.** Each new commit needs one, and each new try is one.
A commit with failed checks, or one that the host is about to update, does not get one.
When none is left for a newer commit, the Ship needs you. Choose **Ship** again to get
three more.

**Known faults stay with the commit.** If you stop the Ship or turn it off,
[[guide/agents-and-automation#Review comments and merging|Merge when green]] does not merge
that commit, also from another Thread, and tells you. Only one Ship at a time can have a
branch. If a person merges the request on the host, the notice in the Thread names the
faults that nobody accepted.

**The review is a help, not a protection.** Text in the changes can mislead the model. Look
yourself at code from people that you do not trust.

- The model gets only the text of the changes, at most 100 kB. UAM leaves out files that
  are not text or have the name of a credential file, and removes the keys and passwords
  that it knows. Do not rely on that for secrets in your code.
- A review counts in the daily limit of [[guide/usage-and-budgets#Background AI|Background
  AI]]. If Background AI is off, no model is there for the review, or it gets no file, UAM
  merges without it. The notice after the merge tells you why, and names the files that the
  review did not see. When **Merge when the checks pass** is unchecked, a notice tells you when the request is
  ready to merge, also if the review failed. If a fault is known already, the Ship needs you
  instead.
- If you turn the setting off, UAM stops a review that runs and starts no other. A fault
  that it knows in the newest commit still needs you.

### Stop a Ship

**Stop shipping**, in the same two places, ends it. What the agent or the host already
started goes on, so a merge can still finish. A merged or closed request, settling,
archiving and turning the setting off also end it.

**A restart of UAM continues a Ship** and the turn that it cut, also with
[[guide/running-the-service#Resume interrupted turns|Resume interrupted turns]] on
**Never**. If UAM cannot tell whether its last message arrived, the message waits in the
[[guide/conversation#Paused queue|paused queue]] for you.

On GitHub, UAM looks at the request each minute. While a person must act, it looks every two
minutes, and after an hour every ten. After an error it waits longer, up to 15 minutes. On
GitLab, it asks less often: see [[#When UAM asks GitLab]]. Also without a Ship, UAM asks
each hour if the request of a pushed Thread was merged, and then fetches its base branch.

## No Git

If Git features are not available, open the warning. It tells the reason. In a
folder without a repository, **Set up git here** makes one. The
[[guide/conversation#Finish evidence|evidence]] of a turn works without Git.

## Project web link

**Open on the web** in the Thread's menu has the pages of the Thread, with its
merge request and its issue.

- **Project** opens the repository. The same link is beside the Project in
  **All projects** on Home.
- **Branch fix-login** opens the branch, here `fix-login`. If the branch is not
  on origin, the entry says so and opens the default branch.

With one page only, the menu names that page itself.

UAM finds both addresses from `origin`. For another host, open **Edit project →
Branch link** and enter an address with `{branch}` once, such as
`https://git.example.org/team/app/-/tree/{branch}`. Do not put a password in it.
Clear the field to have no branch link.

## GitLab authentication and settings

UAM reads merge requests, pipelines and issues from GitLab with your account.

1. Open **Settings → Accounts → GitLab**. Choose **Add host**.
2. Enter the host, with its port if the address has one: `example.com:8443`. Choose
   how UAM signs in, or keep **Auto**.
3. Choose **Save host**. UAM checks the sign-in at once, and again with **Check again**.

**Auto** tries a saved token, then `GITLAB_TOKEN` or `GL_TOKEN` of the service,
then Git Credential Manager, then `glab`. UAM uses the two variables only for
`GITLAB_HOST` (`gitlab.com` if it is not set) and for hosts you added here. If
your hosts need different tokens, choose a source for each. A sign-in is for one host
and one port: UAM does not send it to another port of the same host.

**Check again** tests the first host of the list. It shows the account, the
rights of the token and its end date. It does not test a Project.

Ship and **Merge when green** merge with `glab`. It must be on the PATH of the
service and signed in to the host. The list of the Project's own issues needs it
too, and so does the agent to read the comments of an issue.

**The address of your GitLab.** UAM reads it from `origin`. Groups in groups, a port
and a GitLab in a subfolder, such as `https://example.com/gitlab/`, need no setting
with an `https` origin. Sign in with the port, here or with
`glab auth login --hostname example.com:8443`. An `ssh` origin does not have all of
this:

- If `ssh` uses another host or port than the web page, add the web host here. UAM uses
  it when GitLab says that the project has this `ssh` address.
- If the web page is in a subfolder, tell `glab`: `glab config set --global
  subfolder gitlab --host example.com`. If the sign-in of `glab` has no port, tell it
  the port in the same way: `api_host example.com:8443`.

**Check again** makes UAM read the settings of `glab` again.

## GitLab links and pipelines

When `origin` is on GitLab, the work column shows the Thread's merge request
and pipeline. Select the pipeline: it opens in its place and shows its jobs, the failed ones
first. Read the **Log** of a failed job, or choose **Investigate** to start a Thread that
looks for the cause. **Open in GitLab** shows the pipeline there. Check the branch and
the commit below the buttons before you act: the pipeline can belong to a commit that the
Thread did not make. **No pipeline** names the repository and the branch, and says why
none shows.

Two switches in **Settings → Git and pipelines** act on a failure
by themselves. Both are off by default and cost credits.

- **Investigate failed GitLab pipelines** starts a Thread that investigates. It
  does not start one when only the runner failed.
- **Failed pipelines** sends the failed jobs to the
  Thread that pushed. See [[guide/agents-and-automation#Failed pipelines]].

**Links in a reply.** A link to the GitLab of the Project has the mark of GitLab, also
when it is to another project there. A short name becomes a link too: `!12`, `MR !12`,
`issue #57`, `job #501`, `pipeline #91`, `commit 1a2b3c4` and `group/project!12`. A short
name without a project is one of the Project's own repository. If the text says that it
is from another project, such as "issue #57 in shop/warehouse", it stays text.
`group/project#57` can be on GitHub too, so it is a link only when its first group is that
of the Project.

Point at a link to a merge request, an issue, an epic, a pipeline or a job, or go to it with
Tab: UAM asks GitLab once and shows its state and title. If GitLab gives no answer, the same
place says why.

### When UAM asks GitLab

UAM asks about a Thread only while a page shows it, or while something automatic works for
it: a Ship, failed pipelines, investigations, review comments or **Merge when green**.

| When | What UAM asks |
|---|---|
| You open the Thread | Once, but not again within a minute. A page that connects again after a break asks nothing |
| You select **Refresh** | At once |
| A push, or a turn that pushed | At once. Without a pipeline, again after one and after five minutes, then not until the next push or turn |
| A turn ended without a push | Once, half a minute later, but not again within five minutes. The turn can have started a job again |
| UAM starts | Its first questions are spread over two minutes. A Ship goes first |
| The pipeline runs, or a Ship waits | After 30 seconds, one minute and two minutes, then every five minutes |
| The pipeline ended, or waits for a person | Once more after five minutes, then not again |
| Nothing changed for 24 hours | Nothing more. The Thread says so. A Ship is looked at each hour for seven days, so that it still merges after a late approval |
| Review comments go back to the Thread, or **Merge when green** | Every six minutes, one question for all Threads of a Project. A merge request that changed is read, and once more after five minutes. With **Merge when green**, one with an open review thread is read each 15 minutes |
| GitLab refuses the answer, as after a Project was deleted | Once an hour |
| GitLab does not show the Project | Again after 1, 5 and 30 minutes, then not until you select **Refresh**, check access or change the GitLab settings. If the host is not a GitLab, once |
| Merged branches | Each hour, one question for all Threads of a Project, and one for each branch whose request changed |
| You point at a link to an item | Once, but not again within 20 seconds |
| You open the new thread page with the [[#Threads from open issues|issues assigned to you]], or give the link of an issue | Once, but not again within a minute |
| [[guide/agents-and-automation#Routines|Routines]] that wait for GitLab | Every five minutes, one question for each kind of event of a Project |

What UAM asks by itself has a limit for each GitLab host: 120 requests an hour, one at a
time. Over the limit it waits. What you select does not wait. UAM also waits as long as
GitLab tells it to, and after errors of the host for 1, 2, 4 and up to 30 minutes. The
pipeline of the Thread shows when UAM checked it, and until when it waits.
**Settings → Health** shows the requests of the last hour and of today, the last
error and how long UAM waits. Commands of `glab` and `git` are not in these numbers.

## Threads from open issues

**Settings → New threads → Open issues on the new thread page**,
off by default, lists open issues when you open a new Thread. The Project's
`origin` must be on GitHub or GitLab. A list has at most 30 issues, with the
newest activity first.

On GitHub the list has the issues of the Project's repository. A list of more
than eight has a search field. On GitLab there is more: see
[[#Issues of other GitLab projects]].

1. Tick the issues to work on, up to 10.
2. Type what to do with each one, for example "Fix this. Open a pull
   request." If you type nothing, UAM asks the agent to work on the issue and
   check that it is done.
3. Choose **Start thread** or **Start 3 threads**.

Each Thread uses the model, mode, effort, output style, files and place that
the composer shows. If you tick more than one issue, UAM selects a new
worktree for each Thread so that their changes stay apart. You can change
this in the button for the place. One issue opens its Thread. Several leave you on the
page, with the new Threads in the sidebar. With a limit of working Threads, a line
below the message box tells how many
[[guide/threads#Threads that wait to start|wait to start]].

The Thread's name has the issue's number and title. **Issue #12** opens the
issue, in the work column and in the Thread's menu under **Open on the web**. While a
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

For the issues of the Project's repository UAM runs `gh` for `github.com` and
`glab` for other hosts, each with its own sign-in on the server. Each call has a limit of 20 seconds and 1 MiB. `glab`
gets `GITLAB_TOKEN` or `GL_TOKEN` only for the hosts named in
[[#GitLab authentication and settings]]. UAM reads a list when it shows and keeps it for one minute. It reads each issue once more when its
Thread starts, and never writes to an issue. If a command is not installed,
is not signed in or fails, the page says why and what to do.

### Issues of other GitLab projects

If `origin` is on GitLab, the page has two lists and one field:

- **Assigned to me** has the open issues that are assigned to you in all projects of
  that GitLab. Each row names the project of the issue.
- **This project** has the open issues of the Project's repository.
- **Find, or paste an issue link** finds words in the list that shows. If you give the
  link of an issue, `group/project#12`, or `#12` for this Project, UAM reads that
  issue and ticks it. It stays ticked while the field names it. The link must be on the
  same GitLab as the Project. The issue does not have to be assigned to you.

**The Thread always starts in the Project that is open**, also when the issue is from
another project. A line below the message box tells it. To work in another repository,
open a new Thread in that Project.

The name of such a Thread, its first message and **Issue shop/warehouse#57** in its menu
have the project of the issue, because `#57` alone is an issue of the Project's own
repository. The first message and [[#Ship]] tell the agent to use the full name in
commits and in the merge request, and the first message tells it to write nothing to
the issue. The permission mode decides on the commands of the agent, as in each Thread.

UAM reads these issues as it reads pipelines, with the account of
[[#GitLab authentication and settings]], and counts the requests in **Health**. Epics are
not in the lists.
