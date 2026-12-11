---
id: guide/threads
kind: guide
summary: Projects, Threads, titles, sidebar ordering, states, settle/archive/delete, unsaved work, and history.
status: current
topics: [projects, threads, sidebar, settle, archive, history, since-you-left]
covers:
  - internal/web/git_pending.go
  - internal/web/settle_suggestion.go
  - web/e2e/nav-sidebar.spec.ts
  - web/e2e/nav-projects.spec.ts
  - web/e2e/shell-stage.spec.ts
  - web/e2e/shell-settle-suggestion.spec.ts
  - web/e2e/transcript-history.spec.ts
---

# Projects and Threads

Part of [[guide/index]].

## Projects

Add a directory on the Linux host as a Project. **Add
project** opens a two-step dialog, Choose folder then Review project. The
folder picker opens at your home, or at a folder you pick from **Recent
folders**, and lists the folders there, with git repositories and
symbolic links marked; type a path in **Folder path** and press **Open**
(or Enter) to jump to it. Click a segment of the path at the top or **Up**
to go back, double-click a folder or its arrow to open it, and turn on
**Show hidden** for dot-folders. **New folder** adds a row where you type
a name; Enter creates the folder and selects it. **Continue** takes the
selected folder, or the one being shown, to the review step, where you
name the Project and press **Add project**. With the keyboard: arrows
move, Enter opens, Backspace goes up, typing jumps to a name, and
Ctrl+Enter (Cmd+Enter on a Mac) continues with the folder. A folder with more than 1,000 folders lists
the first 1,000; there **Filter folders** (and typing a name the list does
not show) asks the server, which searches every folder in it. A directory
has one Project; adding it again points you to the existing one. "Edit
project" (the gear beside the Project in the sidebar's filter list) renames
it, sets its **Branch link**, **Branch prefix**, **Output style**, and **Skills**, and offers "Previous sessions" and "Remove
project". Editing a Project changes only its record in UAM. Web sessions from before Projects existed are placed in
a Project for their directory, named after it, when the service starts.
Each Project has a badge of two characters on a colour: the first letter or
digit of its name and the last one (`CG` for config), then a random remaining
letter if that pair is taken (`P` for a name without
ASCII letters or digits), different from every other Project's, on a colour
no other Project uses while one is left. UAM picks it when you add the
Project and keeps it when you rename it; Projects from before badges
existed get one when the service starts.

**No Project** is always there, listed first: pick it for work that needs
no repository. Each new Thread in it, and each routine run, gets a new
empty folder of its own in the `scratch` folder beside UAM's config file
(mode 0700, kept across reboots), and has no branch or worktree choices.
UAM does not offer Git setup in No Project because its root is shared.
Run again, a branch from a turn, and a Thread one of its Threads starts
work in the same folder; once that folder is deleted, Run again is
refused. Delete the folder and, within about a minute, its Threads are deleted
from UAM too, unless one is still running or waiting for you (it goes once
it is done). That holds only for Threads made since the `scratch` folder
itself was made: if it is deleted, or made again, older Threads whose
folders are gone stay listed until you delete them. Deleting a Thread there
deletes its folder as well, once no other Thread, or branch still being
made, works in it. While Run again or a child Thread is opening in that
folder, wait for it to open before deleting its source. Settling or
archiving keeps the folder. Git never looks above
UAM's config folder from these folders, so a repository holding that
folder is never theirs. No Project cannot be renamed or removed, takes no
imported conversation, and its folder cannot be added as a Project; Edit
project sets only its output style and skills.

## Threads

"New thread" (the button at the top of the sidebar, or Alt+N) opens a list of
your Projects to pick from: type to search by name or directory, use the
arrow keys and Enter, click one, or press Alt+1 to Alt+9 for the first
nine. The Project the sidebar is filtered to starts highlighted, otherwise
the one you worked in last; with a single Project the button skips the list.
Picking one opens a new, empty Thread pane on the defaults for new threads
from Settings and puts the cursor in the composer. The Thread
itself, and its Copilot conversation, is created only when you send the
first message: until then nothing appears in the sidebar, and leaving the
pane (another Thread, Settings, a reload) discards it, keeping what you typed
for the next New thread in that Project (attachments are not kept). The
pickers in the composer's toolbar change the model, effort, context size
and mode the Thread starts with; `@` lists the Project's files, while `/`
commands and `$` skills are available after the first message. If the Thread
is created but the message cannot be sent, the Thread opens with the message
back in its composer and the reason above it. Until the defaults are set
in Settings, a Thread starts with `auto`, default effort, default context
size and safe mode. A default model the provider no longer offers is
replaced by `auto` (or the first model), with default effort and context
size, so New thread does not fail on a stale default. A provider that is not installed or
not compatible is reported with the reason. The Thread runs in the Project's
directory.

## Names and titles

The name is optional. Without one, the Thread takes
its first message as its title the moment it is sent: the text on one
line, cut at a word to 60 characters with an ellipsis; a command keeps its
`/name`; a message of only images or files takes the first one's name.
A model then titles the Thread from its first message a few seconds later
(see **Utility model** in [[guide/settings#Models & AI]]), and that title replaces it; a first
message of only images or files is titled from its images, or once the
agent replied. A Thread that still has no title when a turn ends takes
its first message, else the first line of the agent's reply. A branch
(fork) starts with its source's name or title followed by "(branch)". The provider's own title
for the conversation also replaces it. "New thread" shows only while a
Thread has no title at all, and "Waiting for a title…" only while a title
is being made or waits for the reply and there is nothing else to show
(`title_pending` on the summary).
Clearing a name shows the title again.
Rename from the Thread's row menu (hover "…" or right-click), the header
menu, F2 on a row, or a double-click on the name; the name is edited in
place. Renaming a Thread does not rename the conversation at the provider.
Regenerate title in the same menus asks the Utility model again from the
first message and the agent's last reply (`POST /api/sessions/{id}/title`),
read from the provider's record when the Thread is not open or viewed;
the new title replaces the title and any typed name, unless you rename the
Thread meanwhile. It waits while a title is being made (409), and a Thread
with no model to title it or no text to title from is refused (422).

## Sidebar

All unsettled Threads across every Project share one flat list
without group headings. Each row's status line says whether it needs
an answer or a permission, finished unread, is running, or is idle. Threads are listed by
latest activity, newest first, whatever their state. A collapsible
"Settled" section sits at the foot of the sidebar, under the Thread list,
which scrolls on its own; archived Threads are listed in Settings →
Archived. Open, its rows scroll on their own within 40% of the screen
height, so the Thread list always keeps the rest. Settled lists the newest
settled first: the newest ten, then **Show all**.

Pinning: **Pin**, the first item of a Thread's menu (the row's right-click
or long-press menu and the Thread header's ⋯ menu), moves an active Thread
into a "Pinned N" section at the top of the list, above a divider and the
rest of the list; the item reads **Unpin** on a pinned Thread. Pinned rows
are the normal rows, sorted by latest activity, with no extra mark. The
section shows only while a pinned, unsettled Thread is in the Project
filter's view. Pinning is not activity, so the Thread keeps its last
activity time. A pinned Thread never settles itself, after 7 quiet days or
once its work has merged; settling or archiving it unpins it, and Reopen or Unarchive does not pin it
again.

"Opened since" is tracked per browser: a Thread you never opened in this
browser counts as unread once it changes after your first visit. The open
Thread is read only while you can see it. Updates that arrive in a
background tab or behind Settings or Routines count as read as soon as
you return to the Thread. Marks of deleted Threads are dropped.
The header keeps its buttons in one row of icons, each named in its tip:
Search, the Project filter, Routines, Add project and New thread. After
the Needs you count, a muted "N can settle" with the rows' double tick
counts the Threads the settle check marked (see [[#Settle suggestion]]);
it opens their list, each name opening its Thread and each with Settle,
and it is gone at zero. A phone shows the tick and the number.
A row starts with its Thread title and the time of its last change. The second line shows the Project badge, the Project name in muted text, the
Thread's branch where it is not its Project folder's, the files this Thread
changed, and a short status with an icon. The files are a pen glyph with
the count from the Thread's own changes (`diff.files` on the summary),
left out at zero; screen readers hear "4 files changed by this thread".
It is the Thread's own count, never the folder's git counts.
A Thread a Routine started has a small violet repeat glyph before its
title, and its tip says "Started by a routine".
The folder's unsaved git work (changed tracked files not committed,
untracked files left out, and commits on no remote; a repository without
a remote counts no unpushed commits) is read once per repository along with the Projects'
branches (when a turn ends, after Commit, Pull and Set up git, and when a
page loads), and after Push; the summary carries it as
`git_pending {uncommitted, unpushed}`. The status is one of "Needs answer", "Needs permission", "Starting",
"Working", "Finished", "Error", "Interrupted", "Stopped", or "Idle";
the header uses the same words. While a request shows where it is answered
(its card, or the composer for one question), the header leaves the label out
and the strip's live line reads "Waiting on you" with how long, so the state
is said once beside the request. "Needs you" is only
the count of Threads that want you.
Needs answer, Needs permission and Interrupted are amber; Working/Starting blue; Compacting violet;
Finished green (an unread one teal, with an eye); Error red; inactive states gray.
On a row only Needs answer and Needs permission are a filled label; Working
and Finished are plain words beside their coloured icon.
The branch is shown only when the Thread is off the branch its Project
folder is on (a Thread in its own worktree shows the worktree's branch);
a folder on no named branch compares origin's default branch instead.
Hovering the row shows the full title,
the Project, the full request or outcome, the branch, and `+N −M` line
counts when known. Hovering an
active row that can settle shows Settle. On touch, a tap anywhere on a row
opens the Thread; Settle is in the long-press menu and the Thread header
menu. Settling a Thread while the Settled section is closed flashes its
header.
- **Alt+J / Alt+K** open the next / previous Thread needing attention, wrapping
  round. They do nothing in the terminal, and in a text field where the
  keys type a character (Option+J on a Mac).
- **Needs you** opens the list of pending requests from the sidebar or its collapsed rail. The logo controls only the sidebar width.
  The Needs you entry, tab title, installed app badge and narrow drawer button
  carry the count while requests are pending. The tab
  title reads "UAM" on the home screen, "UAM - <Thread name>" while a Thread
  is open ("UAM - New thread" for a new Thread or one still waiting for a
  title), and "UAM - Settings"
  or "UAM - Routines" for those views; the count comes
  first, as in "(9) UAM - Fix redraw". The sign-in screen reads "UAM",
  also when a session ends while a view is open.

A Settled row shows the Project badge and title, faded until hovered or
selected; its tooltip adds the Project name and directory and when the
Thread was created and settled. A Thread the service settled says "Settled automatically after 7 quiet days" or
"Settled after you reviewed it".
A settled or archived Thread opens read-only. The Search icon opens a search
dialog over the page; picking a result opens that Thread and closes the
dialog, and the search starts empty each time it opens. Search matches Thread names and
titles, Project names and branches within the chosen Project filter,
archived Threads included. From 3 characters it also searches what was
said: an **In conversations** group lists the Threads whose prompts or
replies hold every word (the last also as a prefix), best first, with the
matching passage. `GET /api/search?q=` reads the Copilot CLI's own full-text
index (`session-store.db` in the Copilot home, kept up to date by the CLI)
read-only; uam builds no index and runs nothing between searches. One search
runs at a time, for at most 2 seconds, and returns at most 30 Threads. Tool
output is not in that index, so it is not searched.
Right-click a row, press Shift+F10 or the Menu key, or long-press on touch
for Pin (Unpin on a pinned Thread), Rename, Close conversation (while one is open), Run again, Try with
another model…, Export as Markdown, Settle (or Reopen for a settled Thread)
and Archive. Delete is offered only for archived Threads, in Settings →
Archived.
Arrow keys move between rows,
Enter opens a Thread and F2 renames it; when a rename ends, or a row you
settle with Right and Enter leaves, focus stays in the list. There are no Project headings: the
filter below shows one Project's Threads.
- **Filter**: the badge button beside Search shows the chosen Project's
  badge, or a stacked-layers icon for all Projects. It opens a list with a
  search box, "All projects" and every Project; choosing one shows only that
  Project's Threads, shelves included, and New thread starts on it. The choice
  is kept per browser. The gear at the right of each Project opens "Edit
  project", with its name, branch link, branch prefix, output style, skills, "Routines", "Previous sessions" and "Remove
  project". What new Threads start with is in Settings → Threads → New threads, for
  every Project.
- **Resize the sidebar** by dragging its edge or focusing the divider and pressing the arrow keys. Shift makes a larger step. Double-click or press Enter to reset to 384px. The width is saved in this browser.
- **Collapse the sidebar** with the UAM mark beside Search in the sidebar
  header or Ctrl+B (⌘+B on a Mac). It shrinks to an icon
  rail and the conversation takes the width. The rail keeps, top to bottom,
  the UAM mark (shows the sidebar again), Needs you,
  the Project filter, Routines, Add project, New thread, and at the foot
  Settings, Usage, AI and the connection dot; each opens exactly what the sidebar's
  own button opens. Toggling it keeps the selected Thread and its URL.
  The choice is kept per browser. On a narrow window the sidebar is a
  drawer that the button and the shortcut open and close; there is no rail.
  Its first rows are ready in the closed drawer once the page has loaded,
  so the first opening shows them at once and the rest a moment later;
  from then on the drawer keeps its list and scroll position while
  closed, so it opens at once. The drawer itself takes focus as it
  opens (Tab reaches its controls); Esc closes it every time and gives focus
  back to the button that opened it.
- With no Projects or Threads, choose **Open a project** or **Start without a project** if a scratch folder is available.
- Home has a Project filter when multiple Projects exist. It shows
  **Needs you**, the active Threads waiting for you,
  and **Budgets**, the active Threads with a budget and what they
  have spent of it; latest update first, click one to open it. With nothing
  waiting it says "Nothing needs you." Settings → This browser →
  Theme picks Light, Dark or Match system (the default, which follows the
  OS as it changes); the choice is kept per browser.

## States shown for each session

| State | Meaning |
|---|---|
| working | The provider is running a turn |
| awaiting permission / awaiting answer | The provider is waiting for you |
| completed | The last turn finished |
| cancelled | The last turn was stopped: with Stop turn, at a routine's time limit, or by Copilot (autopilot's credit limit, a remote command or an MCP server); `stop_reason` says which |
| failed | The provider reported an error, or its process or event stream ended; the detail says which |
| interrupted | UAM stopped while a turn was running; the turn was not resumed or resent |
| closed | The conversation was closed from the web interface, or the Thread was imported and has not been sent a message yet |

## Since you left

When you open a Thread that changed since you last had it
on screen in this browser, a line under the header says how long ago that
was and what happened since, counted by the service over everything the
Thread did in between (not only the part of the conversation on screen):
whether the agent finished (or the turn failed or was stopped), whether it
ran the tests and how many other commands, how many files it changed, and
whether it asked you something, for example "Since you left (42 min): the
agent finished, ran the tests, and changed 3 files." What happens while
you watch is not counted. **Jump to where you stopped** scrolls to the
first thing you have not seen (once the page has stopped moving, so a
scroll on a phone is never fought) and closes the line; × closes it too.
It does not come back until the Thread changes again while you are away.
The last look is kept per browser: the moment you last had the Thread on
screen, marked while it is open and again as you leave it, hide the page
or close it. A visit to Settings or Routines is not leaving: the Thread
comes back as you left it, without the line.

## Stop turn

**Stop turn** cancels the running turn. Copilot ends the shells the agent holds in the background with it, whichever turn started them; a shell started detached keeps running. Between turns, **Stop thread** stops running subagents and background shells. Both also stop running child Threads and prevent children still opening from sending their first prompt.
Once you have stopped a Thread, it stays stopped until you act on it again: send it a message, run a command in it that prompts the agent, approve or answer a request in it, send a follow-up to one of its subagents, or resume its paused queue. A Deny, a declined or cancelled request, a refused command and a command that only reads, shows a menu or changes a setting leave it stopped, and so does anything you answer or resume while the stopped turn is still ending. The Stop is saved with the Thread, so a restart keeps it, and does not bring back one you lifted.
A message, a command or a queued prompt that was on its way when you pressed Stop is not sent: the reply says you stopped the Thread first, and a prompt that had left the queue goes back to its front. If the provider already had it, the turn it starts is stopped.
Stopping a Thread that another Thread started does not wake that Thread; its note comes with that Thread's next turn.
A turn Copilot starts by itself in a stopped Thread (a background shell or a subagent it tracks finished) is stopped at once, with a notice in the conversation. Only that turn is stopped, never a turn you start after it; if it ended before UAM could stop it, the notice says that instead. A message from another Thread waits in the paused queue, and none joins the turn that is ending. A started Thread's note does not wake a stopped Thread: it is kept and comes with your next message. A wake that was already queued when you stopped waits in the paused queue.
When Copilot refuses to stop a shell and still lists it as running (seen with a shell started detached, once a turn was stopped while it ran), UAM says so and stops counting the shell as running work. It stays listed, without **Stop**, and keeps running until it ends; end it from a terminal if you need to.
A tool call that was open when its turn was stopped shows as stopped. Budget and routine limits apply to the Thread that reached the limit. The conversation stays open. A
queue pauses instead of moving on, and steers the agent had not taken in
yet are dropped, each with a notice.

## Close session

**Close session** disconnects UAM from the provider conversation and keeps
the record. Sending another prompt reopens the same conversation.

## Settle, archive, and delete

When a Thread is done, settle it from its
row menu (hover "…" or right-click) or the header menu. A settled
Thread is read-only and its conversation is closed; reopen it to continue,
and your next message picks up the same conversation. Archive a Thread, settled
or not, to put it away. **Unarchive** restores the same Thread as Finished,
keeps its conversation and starts no turn. Only
an archived Thread can be deleted, and a Project can be removed only once
every Thread in it is archived and none of the worktrees uam made for it
is still on disk (remove those under Settings → Projects & worktrees
first: without the Project nothing would list them). Deleting or removing never deletes the
provider's copy of the conversation and never touches the directory. It does
delete the files you attached to the Thread's prompts and the images its
tools returned, which UAM keeps in
`~/.config/uam/web-attachments/` (or `$UAM_CONFIG_DIR/web-attachments/`).
An attachment you upload but never send is deleted after 24 hours.

| Action | Allowed on | Also needs | Result |
|---|---|---|---|
| Settle | an active Thread | no turn running, nothing waiting for you, an empty queue, no subagent or background task still running | Read-only; the conversation is closed |
| Reopen | a settled Thread | – | Active again; the next message reopens the same conversation |
| Archive | an active or settled Thread | for an active Thread, the same as Settle | Put away, read-only until unarchived |
| Unarchive | an archived Thread | – | Finished and active again; the next message continues the same conversation |
| Delete Thread | an archived Thread | – | The Thread is removed from UAM |
| Remove Project | any Project | every Thread in it archived, or no Threads, and no worktree of it left on disk | The Project, its archived Threads, its routines and the prompts saved for it are removed from UAM |

A settled or archived Thread takes no messages, queue actions, model, effort,
context-size or mode changes. You can still rename a settled Thread. Stop a
running turn, answer what waits for you, and send or clear the queue before
you settle or archive.

Settle and Archive ask first when the Thread has unsaved git work of its
own. In a folder Threads share, that is the files the Thread changed that
still differ from `HEAD`, new untracked files included: the files
Copilot's record of the conversation lists, where it keeps one (the
**This thread** scope, shell writes included), and those its edit tools
touched. Other files changed in that folder, by other Threads or by you,
do not count, and neither do commits on no remote, which belong to no
one Thread. A Thread in its own worktree owns all the work there: any
changed tracked file or commit on no remote counts, as the sidebar's
counts show. The service reads the work at the request and refuses with
409 `unsaved_work`, its counts (`git_pending`: the Thread's own files as
`uncommitted`, and, in its own worktree, `unpushed`) and the first three
of those files (`refs`), unless the request body is `{"force": true}`. A
closed conversation is not reopened for it: the files of the last read
of Copilot's record (read again as each turn ends), saved with the
Thread, stand in, else only the edit-tool files. For a Thread in its own worktree whose counts already
show unsaved work, the row's hover button and the menu item read
"Settle…" and the confirmation opens at once without that request; for
any other Thread the request goes first and a refusal opens the
confirmation. Archive asks once: `GET /api/sessions/{id}/archive` is its
dry run, answering with the same 409 `unsaved_work` an unforced Archive
would meet now, or 204, and moving nothing; the popover opens as "Archive
this thread?" or "Archive with unsaved work?" with the files. A refusal
that still comes (work made since the dry run) fills that same popover in
place, so it never asks in a second one. Either way it hangs
under the sidebar row or the control that asked, read as it was
activated (centred only on a phone), and shows the counts, the first three files and how many more,
**Open Changes** (the Thread's Changes), Cancel and
**Settle anyway** or **Archive anyway**. A clean Thread settles at once.
A Thread whose own worktree is not on its branch (a detached `HEAD` or
another branch, see [[guide/git-and-gitlab#Branches and worktrees]]) is refused first, with a
plain 409 that says where the worktree is and to switch it back; the
notice shows it. `{"force": true}` settles or archives it anyway and its
worktree is kept.
Each confirmation says how to undo it: Reopen for Settle, Unarchive for
Archive; Delete says it cannot be undone.

A Thread with no activity for 7 days settles itself. The check runs every
hour and skips a pinned Thread, any Thread that Settle would refuse, that has an unanswered
request, an unreconciled rewind or an unseen failure, that a page has
open, or that has unsaved git work of its own by Settle's rule or its
own worktree off its branch, read
again before each check; for a Thread in its own worktree, that row's tip
says "Quiet N days; stays active until this work is saved". This settle
doesn't count as activity, so the Thread keeps its last activity time. Its record says `settled_by: "auto"`; Reopen clears that and
starts the 7 days again. Threads the removed done-check settle moved keep
`settled_by: "reviewed"`.

A Thread in its own worktree whose work has landed on the Project's
default branch settles without waiting the 7 days (`settled_by:
"merged"`), and its worktree and the branch uam made for it are removed; Settings
→ Projects & worktrees lists the removal. The same hourly check does this,
under the same rule for what it skips. It reads only the refs already on
disk and fetches nothing: the default branch is origin's
(`refs/remotes/origin/HEAD`), as of the last fetch anyone made, and a
Project without one is left alone. The proof is one of two. Either the
branch's commit is in the default branch's history (a merge or a
fast-forward). Or, for a squash or a rebase, the branch differs from where
it left the default branch, and merging it into the default branch
(`git merge-tree`, nothing is checked out) is clean and changes nothing,
so the default branch already holds every change the branch made. Work
that never landed, commits made after the merge, and changes the default
branch reverted or changed again in the same lines do not pass; a
reverted merge still passes, as the default branch's history keeps its
commits. Everything is kept, and the Thread stays active, when the branch
never got a commit of its own, the worktree is on another branch or has a
changed or untracked file (ignored ones aside), a stash was made on the
branch, or git fails or cannot tell. Only the local branch uam made for
the Thread (one it recorded, or a legacy `uam/…` one; see
[[guide/git-and-gitlab#Branches and worktrees]]) is removed, with `git branch -D` after the worktree is
gone and only while it is still at the proven commit; git refuses one
checked out in another worktree, which then stays. Settling by hand keeps
the branch as before.

A Thread whose conversation is not open, such as a settled, archived or
closed Thread, or any Thread after the service restarts, still shows its whole
conversation. UAM reads it from Copilot's record without opening it: it
sends nothing and changes nothing, and Copilot records nothing. The
conversation appears after a moment; when it cannot be read, the Thread
says why and stays as it was. UAM keeps a conversation read this way in
memory for up to 10 idle minutes, with a total memory budget that can evict
older views sooner. Large histories show their newest retained part and a
truncation note.

## Settle suggestion

UAM can suggest that a Thread is ready to settle. It only suggests: nothing
is settled because of it, and Settle still asks first about unsaved work.

The settle check runs every 15 minutes (Settings → Conversation, under
**Suggest settling**: 5, 15, 30 or 60), once a minute after UAM starts,
and on demand. For each quiet Thread whose last completed turn has not been
checked, UAM asks the provider's decision model one question: how did the
turn leave the work you asked for? The model picks one of four endings:
done (everything asked for is finished and nothing is left for you to
answer, choose, approve or decide; telling you the work can be settled, or
an optional cleanup note, still counts as done), asks, unfinished, or
failed. It reads three messages: the agent's reply before your last
request, that request, and the turn's final reply (the start of your
request and the end of each reply, up to 4,000 characters or 5,000 UTF-8
bytes each, whichever comes first), plus the
todo counts and how the turn ended. A Thread whose transcript is not in
memory (after a restart) is read from its record without opening the
conversation. The suggestion needs "done" with a probability of at least
0.7 and no other ending as likely; a reply that offers more work counts as
asking.

What UAM already knows is never asked: a turn that failed or was stopped, a
turn with no reply, a question or permission request that waits, queued
messages, a running subagent or background task, an unreconciled rewind, a
settled or archived Thread. Work that outlives the turn is judged once it
ends. Unsaved git work is Settle's rule, not the model's: the turn is still
judged, but the suggestion stays hidden while the Thread has changed files
of its own not committed yet (in its own worktree, any uncommitted or
unpushed work there) and shows by itself once that work is saved. Files the
Thread changed and committed do not hide it.

A turn is checked once: without a new turn the check asks nothing again.
The verdict is kept with the Thread (`settle_verdict` in `sessions.json`,
with when it was made), so a reload or a restart asks nothing; a new turn or
a rewind clears it. A refused, tied or unusable answer still checks the
turn and shows nothing. A call that failed, or one never made (Background
AI paused, no decision model: Copilot signed out, or a Copilot CLI without
the decision API), leaves the turn unchecked; the check stops there and the
next one tries again. Each call counts against the Background AI daily
limit and is logged as "Settle suggestion" (`decision-settle`, see
[[guide/usage-and-budgets#Background AI]]).

Two ways to check now. Right-click (or long-press) the UAM logo for
**Suggest auto settle**: it runs the check over every Thread not checked
yet, and a line under the logo says how many it checks. A Thread's
right-click menu has **Check if it can settle**, which forces a fresh check
of that finished Thread even when its turn was checked already, at one call;
its second line shows the last result ("Last: asks you something · 2h
ago"). A Thread's summary carries the last check as `settle_check {choice,
at}`.

A suggested Thread's row says "Can settle", with a double tick, where it
said "Finished"; an unread one keeps its eye. The row's tip adds "Can
settle:" and the reason, and the open Thread's header state says the same.
Hover over the row or focus it with the keyboard to reveal **Settle** in green. A single check marks the usual action. A double check means UAM suggests settling this Thread.
Press Right to focus the action and Enter to settle the Thread.

Settings → Conversation → **Suggest settling** turns it off
(`{"suggest_settle": false}`); it is on by default. The interval under it is
`settle_check_minutes` (`null` for the default, 15). A Thread's summary
carries the suggestion's line as `settle_suggestion`.

## Archived

Settings → Threads → **Archived** lists archived Threads across every Project, newest archived first: the Project
badge, the Thread title, the Project name and how long ago it was archived.
Past eight Threads a filter box narrows them by Thread, Project, folder or
branch. Clicking a row opens the Thread, read-only; its **⋯** menu holds the
Thread menu's actions (Run again, Export as Markdown, Delete behind its
confirmation). The sidebar has no Archived shelf; its search still finds
archived Threads.

## Previous sessions

Each Project can list the Copilot sessions started
in exactly its directory outside the web interface, for example with
`copilot` in a terminal: newest first, at
most 100, with their title and date, leaving out the ones that are already
Threads. A session appears once it has a first message. Importing one makes
it a Thread with its whole conversation; nothing is sent. The Thread keeps the
session's model when Copilot still offers it, otherwise it takes the
defaults for new threads from Settings, and it takes their mode. It starts closed: your
next message opens the session. Import is offered when the installed
Copilot CLI supports both history reading and in-use detection.

## Another program using the session

A session that another program has
open, such as a terminal `copilot --resume`, is
marked in use and cannot be imported. Before every message, command, steer,
and queued message of an imported or terminal-linked
Thread, UAM checks that no other program has the session open, and refuses while one does; a queued
message then waits and the queue pauses. The check is not a lock: a
program that opens the session after it, for example during the turn, is
not caught, and both then write to the same session without an error.
While UAM has a session open, `copilot --resume` in a terminal warns that
it is in use. Deleting a Thread leaves Copilot's conversation and any saved
legacy terminal record intact. UAM no longer probes old terminal hosts or
shows a terminal-host badge.

## Older history

Scrolling up in a Thread, or in an open subagent, keeps
loading until its first recorded message, even when the service keeps only
the newest part in memory. Older pages are read from Copilot's record on
demand. The first such read of a long Thread can take a second or two; later
pages come from the service's cache. On an iPhone or iPad a loaded page
appears once scrolling stops, so the view never moves under your finger. These pages never change, so this
browser also keeps the ones you have read in its own storage (IndexedDB),
and reading them again, even after a reload or a service restart, needs no
request. That cache holds at most 64 MiB (less when the browser gives this
site little space) and 16 MiB per Thread, drops the least recently read Threads
first, and drops a Thread not read here for 14 days. Signing out, or losing
the sign-in, clears it; deleting a Thread removes that Thread's pages. Newer
messages and item details always come from the service. Long tool output
and thinking shortened in the transcript show whole when expanded or
copied. A message too long to keep whole shows its start and "Show full
message", which reads the whole text and shows it as plain text; copying
it copies the whole text either way. "Earlier history was truncated"
appears only when the record itself is gone or the provider cannot page
it.

## Loading indicators

During a turn a quiet ring turns only at the Thread's
state and at the step in progress; running subagents and background shells
show a still dot and say "Running". Request loading and busy buttons share
the same ring. Labels and skeleton bars stay still.
Brief request waits keep the existing 300ms delay. Motion → Match system
makes the ring static when the OS requests reduced motion.
