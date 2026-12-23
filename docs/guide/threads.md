---
id: guide/threads
kind: guide
summary: Projects, Threads, titles, waiting to start, sidebar ordering, Home, read state, states, settle/archive/delete, unsaved work, and history.
status: current
topics: [projects, threads, sidebar, home, unread, settle, archive, history, since-you-left]
covers:
  - internal/web/git_pending.go
  - internal/web/notify.go
  - internal/web/project_image.go
  - internal/web/settle_suggestion.go
  - internal/web/thread_limit.go
  - web/e2e/act-thread-limit.spec.ts
  - web/e2e/nav-home.spec.ts
  - web/e2e/nav-sidebar.spec.ts
  - web/e2e/nav-projects.spec.ts
  - web/e2e/shell-stage.spec.ts
  - web/e2e/shell-settle-suggestion.spec.ts
  - web/e2e/transcript-history.spec.ts
---

# Projects and Threads

Part of [[guide/index]].

## Projects

A Project points to one directory on the Linux host. Open **New thread** with the
plus button and choose **Add project**. Browse, enter an absolute **Folder path**, or use **New folder** to
create one. Turn on **Show hidden** for dot-folders. If only the first
1,000 folders appear, **Filter folders** searches the full directory.
Choose **Continue**, review the path, name the Project and add it.
Selecting a directory already in UAM takes you to its Project.

UAM uses an icon from the Project folder when it finds one. Put
`.uam/icon.svg` or `.uam/icon.png` in the Project to give it priority.
UAM also checks common names such as `favicon.ico`, `favicon.svg`,
`icon.png` and `logo.svg` in the root and in folders such as `public/`,
`static/` and `assets/`. Each file can be up to 512 KiB. In **Search**,
open **Edit project** to see which file UAM selected.

UAM checks when it adds or loads the Project and when it generates or
rechecks a Thread title. After you add, replace or remove an icon, use
**Regenerate title** on a Thread in the Project to refresh it. The icon
can change even if the title stays the same. Removing the last icon
restores the saved badge.

If UAM finds no icon when you add the Project, the optional AI suggestion
uses only the Project name. Clear the checkbox to skip that call.
**Regenerate** in **Edit project** also checks for a file first. If it
finds none, it asks the decision model for an emoji. If the model cannot
choose, UAM picks one locally.

**Choose icon** lets you pick a symbol, emoji or colour. A symbol or emoji
you pick overrides the file until you select the option to use the
Project icon again. **Save** applies your choice.

**Project settings…** in a Thread's menu opens the same dialog for that
Thread's Project. You can also use **Edit project** to change the Project
name, branch link, branch prefix, output style or skills. Renaming leaves the
directory in place. This is also where you can import a previous session
or remove the Project.

**No Project** gives each new Thread or routine run a private scratch
folder that survives restarts. UAM does not show where the folder is.
Use it for work that needs no repository.
Run again, branches of that conversation and Threads it starts share the
original folder. You can set an output style and skills, but cannot
import sessions, set up Git through UAM or remove No Project.

**Save scratch files elsewhere before deleting.** Settling or archiving
keeps them. Deleting the last Thread using a scratch folder deletes the
folder too. Wait for any child Thread or rerun to open before deleting
its source. Deleting a scratch folder yourself can also remove its
Threads from UAM within about a minute, once they stop working or waiting
for you. If the scratch root itself was lost or recreated, older records
may remain. Run again cannot recover a missing folder.

## Threads

Choose **New thread**, then search by Project name or path. Alt+N opens
the same list or starts a draft directly if No Project is your only
Project.
Alt+1 through Alt+9 select from the first nine results. Choose the
model, effort, context size, mode and, for a repository,
[[guide/git-and-gitlab#Branches and worktrees|where to work]]. Other
Threads in the same folder can see your changes.

Sending the first message creates the Thread and its Copilot conversation.
Until then, leaving or reloading keeps the text for the next draft in that
Project. Reattach any files. Use `@` to reference Project files before
sending. The `/` command and `$` skill menus open after the first message.
A first message of `/plan` followed by a task starts the Thread in Plan
with that task. UAM refuses the other commands it knows, such as
`/allow-all` or `/model`, until the Thread has started and keeps the
draft. Other text that starts with `/`, such as a path, is sent as the
message.
If the Thread opens but sending fails, correct the reported problem and
resend the message from the composer.

The page can also list the repository's open issues, so that you can
[[guide/git-and-gitlab#Threads from open issues|start a Thread from each]].

Set defaults in **Settings → Threads → New threads**. The initial choices
are automatic model selection, default effort and context, and Safe mode.
If the saved model is unavailable, check the replacement model and its
defaults before sending.

## Threads that wait to start

Threads that work at the same time compete for memory, processor time and
the provider's rate limit. Turn on **Settings → Threads → Conversation →
Threads that work at the same time** and choose a number from 1 to 20. It
is off by default and starts with 4.

While that many Threads work, further turns wait: the first message of a
new Thread, your message to a quiet Thread, a queued message, a routine
and work that an agent starts. The Thread shows **Waiting to start** and
begins by itself when there is room. What you typed goes first, then the
oldest. **Start now** beside the waiting message starts it at once, above
the limit. A command, such as `/compact`, does not wait.

A Thread that waits for your answer, or for a Thread it started or wrote
to, leaves its place to another one. It goes on at once when the answer
comes, so more Threads than the limit can work for a while. UAM never
stops work that has begun. Subagents and background commands do not count,
but the [[guide/git-and-gitlab#Worktree setup|setup of a new worktree]] does.
A Thread that is stopped, over its budget or signed out, or whose queue is
paused, is skipped. For one that is signed out, **Sign in** takes the place
of **Start now**.

To start a Thread after another one, choose **Start now → After** below
the composer of the new Thread. UAM lists the Threads of the same Project
that have not finished. The new Thread begins once the other one has ended
its turn, with nothing queued and no background work. If the other Thread
fails or you stop, archive or delete it, the new one keeps waiting and
says so. Choose **Start now**, or continue the other Thread. If you remove
the waiting message, your next one no longer waits for the other Thread.

A restart of UAM keeps the waiting Threads and their order. While a
[[guide/running-the-service#Restart UAM|planned restart]] is pending, no
waiting Thread starts by itself: the restart comes when the running turns
have ended, and the waiting ones go on after it. With
[[guide/running-the-service#Resume interrupted turns]] on, the turns it
cut wait with them.

## Names and titles

UAM titles a Thread from the first message or attachment. An automatic
title can replace it later. Press F2 on a Thread or choose **Rename** to
give it a name of your own. Clear the name to reveal the title again.
While the Thread's conversation is open, Copilot takes the name the
Thread shows, as it takes a generated title, so the terminal CLI lists
the same name. Renaming leaves Git branch names alone.

**Regenerate title** builds a summary of the Thread without a model
call. The summary holds your first and last three messages, the agent's
latest reply, the todo titles, the changed file names and the latest
compaction summary. The Decision model reads it and says whether the title
still fits. If it does, the title stays. If not, the Utility model writes a
new title from the summary. Without a Decision model, or when it fails,
the Utility model writes the title directly. A new title can replace even a name you typed,
and a rename made meanwhile wins. Wait for any title already in progress.
While Background AI is off or paused, UAM refuses and says why.

Turn on **Settings → Models & AI → Background AI → Retitle Threads as they
change** to run the same check after every third turn that ends with a
reply. It is off by default. The check skips Threads you renamed, pinned
or settled, and it pauses with Background AI or the Thread's budget. When a
check fails, the title stays.

## Sidebar

The sidebar groups active Threads under the Thread that started them,
even across Projects. The most recent activity in a group sets its position.
Select a parent's title to open it or its chevron to hide or show its
children. A collapsed group reports how many children are working or need
you. Open a child to reveal it in the list. Left on a child focuses its
parent. Left on an expanded parent collapses it and Right expands it.

A child stays visible on its own if its parent is settled, archived or
gone. A settled child moves to **Settled**. Linking two Threads for
messages does not group them. Subagents stay in the conversation.

Each Thread is one line with its Project's badge, its title and one state
at the right. **Answer** and **Permission** mean that it needs yours, and
**Error**, **Stopped** and **Interrupted** say how it ended. **Retrying**
means that a turn failed and UAM tries again by itself. A ring means that
it works. A finished Thread shows only the time of its last activity: work,
messages and a new title are activity, a change of mode, effort or model is
not.
A semibold title asks for you or is unread, and a muted one is read. Hover a
row for the full title, the Project, the state in full, the branch and the
files the Thread changed. The Project's name also follows the title when its
badge is the default one or looks like another Project's, if there is room.
While the pointer or focus is in the list,
and for 10 seconds after, the rows keep their order and only their states
change. **Pinned** stays at the top, even when
you filter by Project. The collapsed sidebar's **All threads** picker
shows running Threads first below the pins.

Open **Search** and choose a Project to filter the list and search results.
A matching child keeps its parent visible for context. Type in the same
box to search within that Project. The
browser remembers the filter and preselects the Project for a new Thread.
Choose **All projects** to clear the filter. Home follows the filter and
says how many Threads in other Projects need you. Use Ctrl+B (Cmd+B on Mac)
to toggle the sidebar. Move between Threads with the arrow keys and
open one with Enter.

- **Needs you** lists outstanding questions and permissions. Alt+J and
  Alt+K move to the next or previous Thread needing attention.
- **Search** finds Threads by name, title, Project or branch, including
  archived Threads. From three characters, **In conversations** also
  searches Copilot's index. Use a short query of up to eight words.
  All words must match, and the last can be a prefix. Results are
  limited to 30 Threads and leave out those already found by name.
- Right-click or long-press a Thread for actions. **Pin** moves the group
  to **Pinned** and prevents automatic settlement of the pinned Thread. Settling
  or archiving clears the pin. Reopening leaves it unpinned.
- Open **Settled** for the ten most recently settled Threads, then
  **Show all** for the rest. See [[#Archived]] for archived work.
- With **Settings → Threads → Conversation → Show provider icons on
  Threads** on, a row ends its title with the marks of the 2 model
  providers whose models used the most AI units. All Claude models share
  one Claude mark. Requests order providers with equal or no AI units.
  **+N** counts the rest, including models UAM cannot match to a provider.
  Hover or tap **+N**, or move to it with Right from the row, to list them
  with their AI units. A Thread with no usage yet shows no marks. The
  switch is off by default.

The file count belongs to this Thread. Check
[[guide/git-and-gitlab#Changes]] for other edits in the same folder.

## Home

Home answers two questions: what needs you, and what is ready.

**Needs you** lists the Threads that ask a question or a permission, hold
a message, or stopped with an error you have not seen.

**Ready for you** lists the Threads whose last turn ended while you did
not look, newest first. Read it in the morning to see what the night's
work did. Each row shows the title, the Project, how the turn ended, the
files the Thread changed, and the time. It also shows failed tests, and
the state of the GitLab merge request when UAM has read it. Open a row to
read the Thread, or choose **Mark all as read** to clear the list. A long
list shows the first rows and **Show all**.

A turn that you stopped, or ended with **Deny**, is not listed. A turn
that a time or credit limit stopped is. A child Thread has no row while
its parent works, or when its parent ended a turn after it: the parent
reports for it. **Mark all as read** marks those children too.

## States shown for each session

| State | What to do |
|---|---|
| Starting, Working or Compacting | Follow the turn. Compaction makes room in the conversation. |
| Waiting to start | Nothing, or choose **Start now**. The row's tip and the waiting message say what it waits for. See [[#Threads that wait to start]]. |
| Needs answer or Needs permission (**Answer** or **Permission** in the sidebar) | Open the request and respond. |
| Finished | Review the reply and check for background work. |
| Stopped | Check the reason. You, Copilot or a routine limit may have stopped the turn. |
| Error | Read the failure and check what ran before retrying. |
| Interrupted | UAM stopped mid-turn. Check for partial work before continuing. See [[guide/running-the-service#Resume interrupted turns|automatic recovery]]. |
| Idle or closed | Send a message to continue. An imported session starts closed. |

## Since you left

The service keeps what you have read, so every browser and phone shows
the same unread marks. A Thread is unread when its turn ends while no
visible page shows it. Opening it in a visible page marks it as read
everywhere. A hidden tab, or one that shows Settings, marks nothing.
Threads that finished before the update to this version count as read.

**Since you left** is local to each browser. It summarizes activity while
you were away, including commands, tests, edits, requests and how the
turn ended.
**Jump to where you stopped** opens the first unseen item. Dismissing the
summary clears it until there's new activity while you're away.

## Stop turn

**Stop turn** asks Copilot to cancel the turn and stop attached shells.
Between turns, use **Stop thread** for running subagents and background
shells. Both also
stop running child Threads and prevent children still opening from
starting work. A detached shell can survive. Check the notice and end
it from a terminal if necessary. Changes already made remain on disk.

You can also stop while the Thread starts, for example when Copilot is slow
to open it. UAM ends that start and does not send the message. A message you
just typed stays in the box of the page that sent it. The first message of a
new Thread waits in the paused queue.

Stopping pauses the queue. A prompt leaving the queue goes back to the
front if stopped before delivery. Undelivered instructions sent as
steers are dropped with a notice. Check [[guide/conversation#Paused queue]]
before resuming.

A stopped Thread stays stopped across restarts. Child results wait and
messages from other Threads queue. Once stopping finishes, you can start
work again by sending a message or prompting command, answering or
approving a request, following up with a subagent or resuming the queue.
Denying a request or changing a setting leaves the stop in effect.

## Close session

Choose **Close conversation** to disconnect from Copilot while keeping
the Thread and its record. The next message reopens that conversation.

## Settle, archive, and delete

To put away an active Thread, finish or stop running work, including
subagents and background tasks. Wait for a compaction to finish. Resolve
pending requests and send or clear queued messages. Then use the Thread
menu.

- **Settle** closes the conversation and keeps the Thread read-only in
  **Settled**. **Reopen** makes it active again.
- **Archive** puts away an active or settled Thread. **Unarchive**
  restores it as Finished. Neither restoring action starts a turn.
  Send a message to continue the same conversation. A reopened or
  unarchived Thread continues without Autopilot, even if it was on.
  Choose Autopilot again to turn it back on.
- **Delete** permanently removes an archived Thread from UAM, including
  its stored attachments and tool images. Copilot keeps its own record.
  Check the [[#Projects|scratch folder warning]] first.
- **Remove project** requires every Thread to be archived and all its
  UAM worktrees removed from disk. It removes the Project, archived
  Threads, uploads and routines from UAM. The Project directory and
  Copilot conversations remain.

**Review unsaved work before confirming.** Use **Open Changes** if
prompted. What triggers the warning depends on where the Thread ran.

| Folder | What UAM checks |
|---|---|
| Shared Project folder | Files attributed to this Thread that still differ from HEAD, including new untracked files. Other files and unpushed commits are excluded. |
| Thread's own worktree | All tracked changes and commits on no remote, provided a remote exists for the commit check. Untracked files alone can keep the folder on disk without triggering this warning. |

If the worktree is on another branch or detached, return it to the
Thread's branch first. **Settle anyway** and **Archive anyway** do not
commit or push anything. A clean checkout can be removed even if its
branch stays. Review [[guide/git-and-gitlab#Branches and worktrees]]
for ignored files, branch cleanup and restoration.

**Automatic settlement.** Every hour UAM checks for Threads quiet for
seven days. It skips pinned or open Threads, running or waiting work,
unresolved rewinds, unseen failures and unsaved work detected above.
Reopening restarts the seven days.

A Thread on a new UAM worktree branch can settle sooner if its work
landed on origin's default branch. UAM uses local Git records, and fetches the
base branch only after [[guide/git-and-gitlab#Ship|the host said]] that the
Thread's request was merged. A merge still counts even if later reverted. A squash or
rebase can count when merging would add nothing. A stash on the branch,
uncommitted changes or uncertain history can prevent cleanup. UAM can
remove both the worktree and merged local branch. Pin the Thread to
keep it active.

## Settle suggestion

**Can settle** is a recommendation. Open the list to review suggested
Threads and settle them individually. UAM asks a model to assess the
last completed exchange, outstanding work and todo counts. A Thread with
unsaved work is not assessed until the work is saved, and unsaved work
hides a suggestion. A new turn or rewind clears it.

Under **Settings → Threads → Conversation → Suggest settling**, change the
interval (default 15 minutes) or disable suggestions. This leaves
automatic settlement in effect. Right-click or long-press the UAM logo and
choose **Suggest auto settle** to check outstanding turns now. **Check if
it can settle** on a Thread requests a fresh assessment even for a checked
turn. Calls count toward [[guide/usage-and-budgets#Background AI]] limits.

Choose **Never suggest settling** in a Thread's menu to keep it out of the
settle check. Choose **Suggest settling** to check it again.

## Archived

Open **Settings → Threads → Archived** to read, export, run again,
unarchive or permanently delete a Thread. Use Search to find it from
the sidebar. Unarchive before sending more messages to it.

## Previous sessions

In **Edit project → Previous sessions**, import a Copilot conversation
started in that exact directory. UAM lists up to 100 recent sessions
reported by Copilot that aren't already Threads. Import requires Copilot
support for history and in-use checks. It sends nothing. Check the mode
before continuing. UAM uses your new-Thread mode and keeps the previous
model when available.

## Another program using the session

Close any terminal session using the same conversation before importing
or sending. UAM checks imported and terminal-linked sessions before
writing. If another program holds one, a queued message waits. Close the
other client, then resume the queue. The check cannot prevent a second
client from opening mid-turn and writing to the same conversation.

## Older history

Scroll up in a Thread or subagent to load older messages from Copilot.
Reading a closed conversation sends no prompt. If the record cannot be
read or paged, UAM may show only recent history with a warning. Use
**Show full message** for shortened messages or expand long tool output.

This browser caches older pages as space permits. Cleanup removes pages
for Threads unused for 14 days. Signing out clears the cache. Deleting
a Thread removes its cached pages.

## Loading indicators

Check which step is in progress. A subagent or shell marked **Running**
can still be working after the main turn finishes.
