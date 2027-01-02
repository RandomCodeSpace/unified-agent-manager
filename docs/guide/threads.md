---
id: guide/threads
kind: guide
summary: Projects, Threads, titles, waiting to start, sidebar ordering, Search, Home, read state, states, settle/archive/delete, unsaved work, and history.
status: current
topics: [projects, threads, sidebar, search, home, unread, settle, archive, history, since-you-left]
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

A **Project** is one folder on the Linux machine. A **Thread** is one
conversation with Copilot in a Project. This page tells how to add Projects,
start and find Threads, and put them away when the work is done.

To start work:

1. Choose **New thread** (the plus button, or Alt+N).
2. Look at the name of the Project at the top. To change it, select another one
   below the message box. For a new folder, choose **Add a project…** there.
3. Write your message and press Enter.

## Projects

To add a Project, choose **New thread → Add a project…**.

1. Select the folder. An arrow opens a folder, and a part of the path goes back
   to it. **New folder** makes one. **Hidden folders** also lists folders whose
   name starts with a dot.
2. Write in the path field to find a folder: letters filter the list, and a
   complete path opens with Enter or **Open**.
3. Give the Project a name, or leave **Name** empty for the name of the folder.
4. Choose **Add project**.

If UAM already has the folder, the list says **is a project**, and UAM shows the
Threads of that Project. What you wrote stays there until you add the Project,
also when you open another page.

**Change a Project.** On Home, open **All projects** (or **Search**) and choose
**Settings** beside the Project to open **Edit project**. On a phone, **Project
settings…** in the menu of one of its Threads does the same. The page has the name, the
icon, the branch link, the branch
prefix, the output style, the skills and the folder access. Beside them are the
routines, the previous sessions and **Remove project**. UAM saves each change at
once. **Undo** below the field takes it back. If UAM cannot save a value, the
value stays in its field, with the reason. A new name does not rename the folder.

**Icon.** UAM uses an icon file from the folder, for example
`.uam/icon.svg`, `favicon.ico` or `logo.svg`, of at most 512 KiB. `.uam/`
goes first, then the usual folders such as `public`, then the other files in
Git, but not those of tests. Without a file, UAM can ask the
[[guide/copilot#Decision model|Decision model]] for an icon. It sends only the
Project name. Clear the check box when you add the Project to skip that call.
In **Edit project**, choose the icon beside the name to set your own icon and
colour. **Pick one for me** looks for the file again, for example after you
changed it. **Use the project’s icon file** goes back to the file.

**No Project** is for work without a repository. Each new Thread or routine
run gets an empty folder of its own. Threads that come from it, such as
**Run again**, a branch or a child Thread, use the same folder. You cannot
import sessions, set up Git or remove No Project.

**Save files from a No Project folder before you delete its Threads.** UAM
keeps the folder when you settle or archive a Thread. It deletes the folder
with the last Thread that uses it. If you delete the folder yourself, its
Threads can disappear from UAM within a minute, and UAM cannot restore it.

## Threads

**New thread** opens a page with the message box in the Project of the Thread that
is open. The Projects are below the message box. Select another one, or press
Alt+1 to Alt+9 for the first nine: your text goes with you. With more than ten
Projects, the page shows the last eight that you used and a search field.

Before you send, you can choose the model, the effort, the context size and the
mode. **Default agent** opens the [[guide/copilot#Agent|agent]], the style of the
answers, the skills and the [[guide/usage-and-budgets#Budget|budget]]. In a
repository, you can also choose [[guide/git-and-gitlab#Branches and worktrees|where the work runs]].
Threads in the same folder see each other's changes.

Your first message creates the Thread. Until you send it, UAM keeps the text
of the draft in this browser, but not the files. When you leave the page, the draft
stands at the top of the list, with **Draft** below its first words. Press it to go on.
The cross in its row discards it, and **Undo** brings it back. **New thread** always
starts empty, so a Project can have more than one draft. `@` finds files of the
Project. The menus of `/` and `$` open after the first message. As a first
message, only `/plan` works: it starts the Thread with a plan. UAM refuses
other commands that it knows and keeps your draft.
If the Thread opens but sending fails, correct the reported problem and
resend the message from the composer.

The page can also list the repository's open issues, so that you can
[[guide/git-and-gitlab#Threads from open issues|start a Thread from each]].

Set the first choices in **Settings → New threads**. Until you do, a new Thread
starts on **Fusion**, with which Copilot chooses the models itself. It has the default
effort and context size, in **Safe**. If the chosen model is not available, look at the
model that UAM shows before you send.

## Threads that wait to start

Many Threads at once compete for memory, for processor time and for the rate limit
of your account. To limit them, turn on **Settings → Conversation → Limit the
threads that work at the same time** and choose a number from 1 to 20. It is off by
default and starts with 4.

When that many Threads work, the next turns wait: your messages, queued messages,
routines and work that an agent starts. The Thread shows **Waiting to start** and
starts by itself. What you typed goes first, then the oldest.

- **Start now** beside the waiting message starts it at once, above the limit.
- A Thread that waits for your answer or for another Thread gives its place away. It
  goes on at once when the answer comes. So more Threads than the limit can work for
  a while. UAM never stops work that has begun.
- Subagents, background commands and commands such as `/compact` do not count. The
  [[guide/git-and-gitlab#Worktree setup|setup of a new worktree]] counts.
- UAM passes over a Thread that is stopped or over its budget, or whose queue is
  paused. If the account is signed out, **Sign in** is there in place of **Start now**.

**Start a Thread after another one.** Below the message box of a new Thread, open
**Start now** and choose a Thread under **When this thread has finished**. The list
has the Threads of the Project whose work has not ended. The new Thread starts when that one has ended
its turn and has no queued message and no background work. If that one fails, or if
you stop, archive or delete it, the new one keeps waiting and says so. Choose **Start
now**, or continue the other Thread. If you remove the waiting message, your next one
does not wait for the other Thread.

**A restart of UAM** keeps the waiting Threads and their order. While a
[[guide/running-the-service#Restart UAM|restart when idle]] is planned, they start
after it. Turns that UAM
[[guide/running-the-service#Resume interrupted turns|resumes]] wait with them.

## Names and titles

UAM makes a title from the first message and can replace it later. To give a
Thread your own name, press F2 or choose **Rename**. If you clear the name, the
title returns. The Copilot CLI shows the same name. Branch names do not change.

**Suggest a title**, at the end of the name while you rename, does not save what
you typed. It checks if the title still fits. UAM makes a short summary
of the Thread without a model. The Decision model compares the title with it.
If the title does not fit, the Utility model writes a new one, also in place of
a name you typed. While
[[guide/usage-and-budgets#Background AI|Background AI]] is off or paused, UAM
refuses and tells why.

**Settings → Background AI → Retitle threads as they change**
does this check after every third reply. It is off by default. It does not
touch Threads that you renamed, pinned or settled.

## Sidebar

The sidebar and Home list active Threads in the order of your last action,
newest first. The Thread has two lines. Its title and time are on the first
line. The second line tells you what it is doing.

After a restart, UAM can show the last known model, usage and change counts
without opening each conversation. It keeps these details only for active
Threads. A new report replaces the saved values.

| On the second line you see | Meaning |
|---|---|
| An orange point with a question, a command or **Ship stuck** | The Thread waits for you. |
| A teal point with a step, such as **Thinking** or **Running tests** | It works. The bar and **3 of 8** show how many todos are done. |
| **Retrying** | The turn failed. UAM [[guide/conversation#Failure recovery|tries again]] by itself. |
| A red point with a cause | It ended with an error. |
| A green point with the changed files or a short result | It finished, and you did not read it. |
| The Project, also with a word such as **stopped**, **can settle** or **starts after** another Thread | It is at rest. See also [[#Threads that wait to start]]. |

A Thread in a group has one short line. Its mark has the same colors, and a Thread that
finished has a check in a circle. Two checks mean that it can settle.

The line above an open Thread shows where it belongs: the Thread that started it, its
Project and its name. Select a part to open it; the Project opens Home with only its
Threads. The line of a subagent works in the same way. A long line has **…**, which opens
a list of the parts between.

A strong title needs you or is unread. Point at a Thread to see the full title, the
Project, the branch and the changed files.

- **Home**, the first word above the list, opens [[#Home]]. Beside it, **9 need
  you** and **4 working** count the Threads of all Projects. Select one to see only
  these Threads, also on Home, and select it again to see all. This ends a Project
  filter. Alt+J and Alt+K go to the next and the previous Thread that needs you.
- **Keep the order.** The rows do not move while the pointer or the focus is in
  the list, and for 10 seconds after. Only their states change.
- **Groups.** A Thread, its forks and the Threads they start share a group,
  even in different Projects. A message does not add its sender to a group.
  A subagent stays in its Thread. Select the group heading to hide or show
  its Threads. The counts follow the filter. Opening a member from search
  shows the group again. A group is one card with a short row for each Thread. A
  second line comes only when a Thread needs you or failed.
- **Change a group.** **⋯** in the heading has **Edit group…** and **Ungroup**. The
  window **Edit group** changes the name and adds or removes Threads. In the menu of a
  Thread, **Group** moves it to another group, to a new one, or out of its group. This
  never stops or deletes a Thread. UAM takes the topic of the original Thread as the
  name. Clear the name to use the current topic again. This uses no AI credits.
- **Pin.** Pin a Thread to bring it and its group to the top. UAM does not
  settle a pinned Thread by itself. Settling or archiving removes the pin.
- **3 can settle**, above **Settled**, counts the Threads that you can put away.
  Select it to see only these. See [[#Settle suggestion]].
- **Settled** shows the settled Threads, the newest first.
- **Keyboard.** The arrow keys move in the list and Enter opens a Thread.
  Ctrl+B (Cmd+B on a Mac) hides or shows the sidebar.
- **Provider marks.** A Thread ends with the marks of the 2 model providers
  that used the most AI credits. Every Claude model counts as Claude. **+N**
  names the others.

## Search

Type in the search field above the list. The list then has the full width and shows
only what fits. The first row is marked: Enter opens it, the up and down arrows choose
another one, and Esc goes back.

- **Projects** by name or folder. Select one to see only its Threads. Its routines and
  its settings are beside it.
- **Threads** by name, title, Project or branch, also settled and archived ones.
- **In conversations**, from three characters, finds words in the conversations. Use at
  most eight words. All of them must be in the Thread. It shows up to 30 Threads. Select
  one to open the Thread at the turn that has the words.
- **Settings** has up to five settings. Select one to open its page at that setting.

## Home

Home has the list of Threads at the left, as beside a Thread, and the news at the right. On
a phone it has only the list. The UAM logo at the top left of a Thread opens Home there.
Its number is how many Threads need you.

From the top, the news has:

- **What do you want to do?** starts a new Thread in the Project below it.
- **Needs you:** the whole question or the command, with the answer beside it.
  **Allow once** is blue only when UAM found nothing risky in the command. A risky one
  names the risk. **Review** and **Answer** open the Thread at a request that is too long,
  that needs an answer in words, or that a child Thread on a card asks.
- **Working:** the step and the bar of the todos.
- **Finished since you left:** the start of the last reply, the changed lines and
  **Settle**. **Mark 3 as read** moves them to **Before that**.
- **Next routines:** the next three runs.

A Thread that you answered stays in the list until you move the pointer away. A request
that came a moment ago ignores the first press, so that you do not answer something you
did not read.

When you answer in a Thread and more Threads wait, a line above the message box names the
next one, in the order of the list. Press it to open that Thread. The line goes away when
you type or scroll.

A strong title at rest is unread: its last turn ended while you did not look. Turns that you stopped or ended with **Deny** are not unread, and
neither are child Threads whose parent still works or reported after them. A turn that a
time or credit limit stopped is unread.

**All projects**, above the title, has all Projects with the number of Threads that need
you. Select one to see only its Threads. The sidebar and new Threads then use this
Project too. Beside each Project are its routines, its page on the web and its settings.

**Next routines** has the next three runs. Open a row to see the routine, or select **All
routines** to see all of them.

In a narrow window and on a phone, the Projects, **Mark as read** and **Routines** are in
the menu at the end of the line above the list.

## States shown for each session

| State | What to do |
|---|---|
| Starting, Working or Compacting | Follow the turn. Compaction makes room in the conversation. |
| Waiting to start | Nothing, or choose **Start now**. The waiting message tells what it waits for. See [[#Threads that wait to start]]. |
| Needs answer or Needs permission | Open the request and respond. |
| Finished | Review the reply and check for background work. |
| Stopped | Check the reason. You, Copilot or a routine limit may have stopped the turn. |
| Retrying | Nothing. UAM [[guide/conversation#Failure recovery|tries again]] by itself. To go on at once, send a message. |
| Error | Read the failure and check what ran before retrying. |
| Interrupted | UAM stopped mid-turn. Check for partial work before continuing. See [[guide/running-the-service#Resume interrupted turns|automatic recovery]]. |
| Idle or closed | Send a message to continue. An imported session starts closed. |

## Since you left

A Thread is unread when its turn ends while no visible page shows it. Open it
to mark it as read in every browser and on your phone. A hidden tab, or a tab
where another page or the search covers the Thread, marks nothing.

**Since you left** sums up what happened in a Thread while you were away from
this browser. **Jump to where you stopped** goes to the first new item.

## Stop turn

**Stop turn** ends the current turn and its shell commands. Between turns,
**Stop thread** ends running subagents and background commands. Both also stop
the child Threads that run.

**A stop does not undo work.** Changed files stay changed. A detached command
can continue. Read the notice, and end such a command on the machine if
necessary.

- The queue pauses. A message that was on its way goes back to the front.
  Messages you sent into the running turn that did not arrive are dropped, with
  a notice. See [[guide/conversation#Paused queue]].
- You can also stop a Thread that still starts. UAM ends the start and does not
  send the message: it stays in the box, or in the paused queue of a new Thread.
- The Thread stays stopped, also after a restart of UAM. Results of child
  Threads and messages of other Threads wait.
- To continue, send a message, answer or approve a request, or resume the
  queue.

## Close session

**Close conversation…** disconnects the Thread from Copilot and keeps
everything. The next message opens it again. It is on the page **Agent and MCP servers**,
which **…** below the message box opens, or the last line of **Work** on a phone.

## Settle, archive, and delete

Put a Thread away when you are done with it. First let its work finish, or
stop it. Answer its requests, and send or clear waiting messages. Then use the
Thread's menu. While work is open, **Settle** tells there what it waits for.

| Action | Result | To undo |
|---|---|---|
| **Settle** | Closes the conversation and moves the Thread to **Settled**. | Send a message, or **Reopen** |
| **Archive** | Moves the Thread to **Settings → Archived threads**. | **Unarchive** |
| **Delete** | Removes an archived Thread for good, with its attachments and tool images. Copilot keeps its own record. | No |

Without unsaved work, both act at once. **Undo** then stands in the place of the
row for at least 8 seconds, and the rows below do not move while the pointer is over
the list. For the Thread that you have open, it stands above the message field.

When the Thread ships, both ask first, because they end the Ship. There is no
**Undo** after that: **Reopen** and **Unarchive** do not start the Ship again.

A Thread that you reopen or unarchive does not start to work. It comes back
without Autopilot.

**Review unsaved work before confirming.** UAM warns you when work can get
lost. **Open Changes** shows it. **Settle anyway** and **Archive anyway** do
not commit or push anything. When UAM cannot read all the changes, it asks too,
and says so.

| Folder | What UAM checks |
|---|---|
| Shared Project folder | Files attributed to this Thread that still differ from HEAD, including new untracked files. Other files and unpushed commits are excluded. |
| Thread's own worktree | All tracked changes and commits on no remote, provided a remote exists for the commit check. Untracked files alone can keep the folder on disk without triggering this warning. |

UAM can remove the worktree of a Thread that you put away. Read
[[guide/git-and-gitlab#Cleanup and recovery]] first if you keep ignored files
there. If the worktree is on another branch or detached, return it to the
Thread's branch first.

**Remove project** in **Edit project** removes the Project with its archived
Threads, uploads and routines from UAM. Archive every Thread and remove the
Project's worktrees first: the page says how many Threads are not archived, and
shows them. The folder and the Copilot conversations stay.

**Automatic settlement.** Every hour UAM checks for Threads quiet for
seven days. It skips pinned or open Threads, running or waiting work,
unresolved rewinds, unseen failures and unsaved work detected above.
Reopening restarts the seven days.

A Thread on a new worktree branch of UAM can settle earlier, when its work is
merged. UAM asks GitHub or GitLab for the request of a branch that was pushed, and looks
at the default branch of origin. It then removes the worktree and
[[guide/git-and-gitlab#Cleanup and recovery|the merged branch]].

A stash on the branch, changes that are not committed, or a history that is not clear can
stop this. A Thread that UAM ships does not settle by itself. **Pin** a Thread to keep it.

## Settle suggestion

UAM can suggest which finished Threads you can settle. A suggestion never settles a
Thread.

1. On [[#Home]], select **3 can settle** above **Settled**. Each Thread shows why.
2. Select **Settle** for each one that you want to put away.

If a Thread has work that is saved nowhere else, UAM asks first and names the files.

The [[guide/copilot#Decision model|Decision model]] looks once at each finished turn:
the last exchange, the open work and the todos. UAM does this every 15 minutes. A
Thread with unsaved work waits until you save that work. A new turn or a rewind removes
the suggestion.

- Change the interval or turn this off with **Settings → Conversation → Suggest
  settling**. The automatic settlement above stays.
- To check all finished Threads now, right-click or long-press the UAM logo and choose
  **Suggest auto settle**. For one Thread, also one that was checked, open its menu
  **⋯** and choose **Check for settling → Check now**. You see there what the last
  check said.
- These calls count for the [[guide/usage-and-budgets#Background AI|daily limit]].

Choose **Stop suggesting** in the same place to keep a Thread out of the settle check.

## Archived

**Settings → Archived threads** lists your archived Threads. Open one to read
it. Its menu exports it, runs it again, unarchives it or deletes it. **Search**
finds archived Threads too.

## Previous sessions

You can continue a conversation that you started with the Copilot CLI.

1. Close the CLI session in the terminal.
2. Open **Edit project → Previous sessions**. UAM lists up to 100 recent
   sessions that started in exactly this folder.
3. Choose **Import**. This sends nothing to Copilot.
4. Check the mode before you send. The Thread has the mode of your new Threads,
   and the model of the session if it is available.

## Another program using the session

Do not use one conversation in UAM and in a terminal at the same time. If
another program has it open, your message waits in the queue. Close the other
program, then resume the queue. UAM cannot stop a second program that opens the
conversation during a turn.

## Older history

Scroll up to load older messages. If Copilot's record cannot be read, UAM shows
the recent part with a warning. **Show full message** opens a shortened one.

This browser keeps a copy of older pages. UAM deletes the copy of a Thread that
you did not open for 14 days. Signing out deletes all copies.
