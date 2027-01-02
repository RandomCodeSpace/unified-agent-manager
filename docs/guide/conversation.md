---
id: guide/conversation
kind: guide
summary: Composer, replies, diagrams, file previews, attachments, commands, /btw, queueing, branch, rewind, edit, export, and receipts.
status: current
topics: [conversation, composer, btw, queue, rewind, edit, receipts, evidence]
covers:
  - internal/web/assist.go
  - web/e2e/transcript-*.spec.ts
  - web/e2e/composer-*.spec.ts
  - web/e2e/workspace-rewind.spec.ts
  - web/e2e/panel-tabs.spec.ts
---

# The conversation

Part of [[guide/index]].

This page tells how to write to Copilot, follow its work and check the result.

- Write a message and press **Enter**. **Shift+Enter** makes a new line.
- To add context, type `@` for a file of the Project or for a Thread, or drop a file on the
  message box.
- To change direction while Copilot works, just write. See
  [[#Messages while a turn runs]].
- To go back, use [[#Rewind to before this prompt]] or [[#Edit and resend]]. To
  try something else and keep this conversation, use [[#Branch from here]].
- Before you trust a result, read [[#Finish evidence]].

## Conversation

The conversation shows your messages and what the agent says to you. One message of
yours can start more than one **turn**: a subagent that finishes, a Thread that has news
or UAM can wake the agent again. All that follows your message ends with one line, such
as `28m · 2 files +52 −3 · 2 subagents ›`. It shows how long the agent worked, what it
changed, and how many subagents and other Threads took part.

- Select the files to see the changes.
- Select the rest of the line for the details of all these turns, in their order: why
  each one began, each command with its output, the permissions, what failed, the tests,
  the todos and the subagents.
- The line also tells if the last turn failed or stopped, and what to do. An earlier turn
  that failed or stopped keeps a short line at its place, but not if UAM tried it again
  and that went well.
- **Copy message** is always on the line. Point at the line for the turn's menu. In the
  details, each turn has its own.
- A turn that a routine or another Thread started, with no message of yours before it,
  has its own line.

While a turn runs, the **live line** is the top edge of the message field. It shows what
happens now and what it is for, for example **Running tests** and the todo that the agent
works on, with the time. At its end, the bar and **3 of 8** show how many todos are done:
select them to open [[#Each turn's todo list|the list]]. The line stays there while you
scroll. Select it to see the steps so far at the end of the conversation.

**Short remarks go into the details.** While it works, the agent says things such as "I
look at the tests now". When the turn ends, its short remarks before the last text go
into the details. The last text of each turn stays, and so does a text that is long, that
has a list, a table, code, a picture or a link, or that names a file to look at, such as a
page, a PDF or a sheet. Only a short "I wait for the results" goes there too, when the
subagents that the agent waited for are done.

**Long messages** show two lines. **Show more** opens the rest, and **Show less** closes it.

**Messages from agents** are grey and start with the name of the Thread or subagent. Select the name
to go to the sender. Renaming a sender updates earlier messages. If the source is
gone, the saved name stays without a link. These messages have no edit or
rewind controls.

The details of the turn show the ends of subagents, Threads the agent started,
and events such as a restart. Search and links open the details when needed.

You can scroll up while Copilot writes. The round button with an arrow, above the
message field, goes to the newest message and follows the reply again. A very long reply shows only its start until it is complete. **Show full
message** opens a shortened one.

From four messages on, a wide window with a mouse shows **your messages** as thin marks at
the right edge. Point at one to read it, and click to go there. With the keyboard, Tab to
the marks, use the arrow keys and press Enter.

## Composer layout

The row under the text has the same buttons in each Thread. Each button has one
subject.

| Button | What you do there |
|---|---|
| **Attach**, the paper clip | Add files. |
| **The model**, such as **GPT-6 Luna Low** | Choose who works and how hard: the [[guide/copilot#Models|model]], its [[guide/copilot#Effort|effort]] and, if the model has a choice, the [[guide/copilot#Context size|context size]]. At the foot of the same menu, choose what the agent may do: the [[guide/approvals-and-safety|permission]] and, if it is on in Settings, **Autopilot**. |
| **The ring**, such as **42%** | See how full the context is. It opens [[#Thread details]] beside it. |
| **…** | Open [[#Thread details]] too. It is there until the ring has figures. |

At the right are the branch, **Stop** while a turn runs, and Send.

While the agent waits for you, the message box shows
[[guide/approvals-and-safety#Approvals and questions|its request]], and the row has the
answers instead: **⋯**, **Attach** and **Stop** at the left, then no, and yes at the
place of Send. Beside a permission or a plan, **⋯** also opens the two pages and the model
menu with the permissions. A question has only what answers it. The other buttons come back
after the answer.

- **The shield on the logo is the permission.** Green and empty is **Safe**, blue with a
  check mark is **Assisted**, orange with **!** is **Allow all**. A round orange mark beside
  it is **Autopilot**. Point at the button to read it in words.
- The ring changes its colour from 80%.
- The menu stays open, so you can set all of it in one visit. Type some letters to find a
  model.
- Before Copilot reports the context, there is no ring. An
  [[guide/copilot#Agent|agent of your own]] shows its name in the place of **…**.
- **On a phone or in a narrow window**, **…** goes first: its page is also the last line of
  the work column. Then go the branch, the effort and a part of the model's name. The logo
  and its marks stay. While a turn runs and you type on a very small phone, the ring comes
  back after you send.
- **To continue a settled Thread, write to it.** Send opens it again with your message. If
  UAM cannot give the message to the agent, the Thread stays settled. Your text stays in the
  box with the reason, and Send tries again. Reading the Thread or typing a draft does not
  open it. **Reopen** opens it without a message, for a command or to change the model.
- An archived Thread is read-only until you **Unarchive** it. In a narrow row, one button
  shows its model, permission and branch, as in a settled one.

A message can have 256 KiB. On the first line, Up brings back earlier messages,
without their files. Escape returns to your draft. UAM keeps the draft of a
Thread, with uploaded files, when you reload the page. When you leave the Thread, its row
in the list shows **Draft** and the start of the text. A pencil marks the draft while
the row has a state to show, and in a group. You can type while a Thread
still loads. Send waits until it has loaded.

## Work column

The column at the right of the conversation shows the Thread's **Todos**,
**Agents**, **Threads**, **Commands**, **Scheduled**, **Spec**, **Changes**,
**Your computer** (commands on [[guide/my-computer|your computer]]), and its checks
and links. A section is there only when it has something.

- Select an item to open it in its place.
- **Threads** has the Threads that this one started, with their state. If one asks
  you something, its question is there with **Answer**.
- **Commands** has the commands that run in the background. Select a command to open
  it in its place: **Show the output** opens it in **Terminal**, and **Stop** stops a
  running command after a question.
- The last line is **Asides**, if the Thread has some.

While the panel is open, the column is its tab **Work**. See [[#Side panels]].

The panel button in the header closes and opens the column. In a window that is too narrow
for it, the button **Work column** is at the same place and opens it at the right, over a
part of the conversation. On a phone it fills the screen.

A line above the message box tells why a turn stopped by itself, and when Autopilot
paused.

If Copilot does not confirm a stop, UAM can close the conversation. Look for work
that still runs before you send another message. See
[[guide/threads#Stop turn]].

## Thread details

The ring below the message box opens **Thread details**, a window with tabs. `/context`
opens it too. While a question waits, it is in the **…** menu at the left of the row.
Escape closes it.

| Tab | What is there |
|---|---|
| **Context** | [[guide/usage-and-budgets#Context usage|How full the context is]], and its parts. |
| **Usage** | The [[guide/usage-and-budgets#Budget|budget]], the credits, the tokens and the time. |
| **Agent** | The agent, the style, the skills, the folders and **Close conversation…**. |
| **MCP servers** | [[guide/copilot#MCP servers|The servers of this Thread]], with their switches. |

## Pages of the work column

Select a name with an arrow, such as **Agents**, **Commands** or **Todos**, to see all of
it. The list opens in the same column, and the conversation stays. The arrow at the top
and Escape go back. If the column was closed, it closes again.

- The counts at the top, such as **2 running**, show only these. Press again to see all.
- The items stand below the message that they belong to. Select the message to go there.
- **Agents**: select an agent to see the first lines of its result or error, its model,
  its effort and the permission that it worked with. **Open the conversation** shows all
  of it in the middle, and the list stays beside it. The magnifier searches the agents.
- **Commands**: select a command to read all of it, to copy it or to stop it. **Show the
  output** opens it in **Terminal**.

## Model or local

The live line tells what the turn waits for.

- **Thinking**: the model works.
- **Reading**, **Editing**, **Searching** or **Running**: a tool works on your
  machine, and no model call runs.
- **Waiting on you**: a request needs you.
- **In the background: 2 subagents**: the agent ended its turn, and its subagents
  still work. The line stays above the message field until the last one ends.

**4 working** above the list in the [[guide/threads#Sidebar|sidebar]] counts all Threads
that work now. Select it to see only these Threads.

## Each turn's todo list

Copilot plans longer work with a todo list. **Todos** in the work column shows
the current one. **N done** is at the top and opens the finished ones, with their
times. Then come the items in work, with a teal dot, and then the open and the
blocked items. A blocked item says why it waits. Select an
item to see what it waits for, what then comes, when it changed and the agent that
wrote it. The names of other items lead to them. UAM adds
an item for each subagent. If the subagent fails or is stopped, its item is
blocked and tells the reason.

Select the word **Todos** or **Earlier turns** to see the items of all turns, also those
that the agent took off. Each item is there once, below the message that added it.

## Diagrams and code

Ask for a fenced Mermaid diagram to explore a flow. Its card has up to three views.
**Live** is a flowchart that you can move and zoom, if it has at most 60 steps.
**Picture** is a drawing, and **Text** is the source. A button shows the diagram as
large as the window. A diagram takes its colors from the look of the page. No diagram
uses a model. If drawing fails, the card shows the text and the reason. Copy them and
ask for a correction.

A reply shows raw HTML as text. For an interactive page, ask the agent to save
an HTML file or to [[guide/agents-and-automation#Published pages|publish it]].

Replies show math between `$$` pairs, `\(` and `\)`, or `\[` and `\]`. A
single `$` stays text.

## Images in replies

UAM shows PNG, JPEG, GIF and WebP images of up to 20 MiB from the Thread's
folder. It loads HTTPS images by itself only from UAM and from the Project's
GitLab host. **Load image** contacts another host. HTTP images stay links.

## File previews

A file has its icon and its name. Point at it to see its path. Select a file in a
reply or in a step to open it. The step's **…** menu has **Open** too.
`src/app.go:42` opens at that line. A folder opens as a list. If more than one file
has the name, UAM offers them.

In plain text, a path with a folder and a known file extension is a link if that file
is there.

When a Thread's worktree is gone, or does not have the file, UAM takes the same file
of the Project's folder, also for an image in a reply. The preview then says so. The
absolute path of a file in another Project opens that file.

From these two folders UAM opens only the one file. A page then does not have its
style sheets, scripts and images. UAM does not open files of `.git`, files with
credentials such as `.env`, or files of the worktrees of other Threads.

A preview shows the file as it is now, also from an old reply. It has the first
64 KiB. **Open in new tab** and **Download** in the **…** menu give the whole file.
Markdown and HTML have a **Preview** and a **Source**.

**Open an HTML file only if you trust who wrote it.** It has no access to
your UAM sign-in. A script in a page from the Thread's folder can share the
[[guide/running-the-service#File links|file link]] in its address, which over
HTTP opens files in that folder for up to 12 hours without a sign-in.
The sandbox does not keep its content private: the
address of an image, script or link can carry data to any host. In its own tab,
a page can also look like another site or like UAM's sign-in page. Never enter
the access token there.

The preview blocks `fetch`, browser storage and ES modules. Scripts, style sheets
and pictures of other hosts load. UAM sends the page together with the style sheets,
scripts, pictures and fonts that it names in the Thread's folder, up to 16 MiB, and
the scripts of the page can read them. `.git`, `node_modules` and `.env` files stay
out. To let a page use `fetch` with a host, add the host under
[[guide/settings#Server|Trusted domains]].

## Declared files

An agent can show you a file with a name. Select it to open it. UAM checks the
access when you open it. The link does not keep a copy of the file.

## Tables

Select a column's header to sort, filter or group a table. **Clear filters** and
**Ungroup** bring back the first view. This changes nothing in the reply and
sends nothing. Fenced CSV, TSV and JSON rows of up to 100,000 characters also
open as tables.

## File references

Type `@` and a part of the name to refer to a file or a folder of the Git
checkout, also a new one that Git does not ignore. You can add 20 of them.
Copilot gets the path and reads the file itself. In Safe, you may need to
approve that. To send a copy instead, attach the file.

## Tag a Thread

Type `@` and a part of its name to tag a Thread. The list shows the active Threads
above the files: those of the same group first. The name is marked in the message
box. In the conversation it is a link that opens the Thread.

A tag tells the agent exactly which Thread you mean. It also lets the agent
[[guide/agents-and-automation#Messages between Threads|write to that Thread]].

## Attachments

Use the paper clip, paste, or drop files on the page.

| Limit | Value |
|---|---|
| Files in one message | 5 |
| One image (PNG, JPEG, GIF, WebP) | 3 MiB |
| One other file | 10 MiB |
| Pasted text that becomes the file `pasted-text.txt` | more than 8 KiB |

- UAM makes a larger PNG, JPEG or WebP smaller before it sends it. Point at the
  name of the file to see what was done.
- **Keep as text** puts a pasted file back into the message.
- For images and PDFs, choose a model that reads them. If Send is blocked,
  change the model or remove the file.
- Copilot gets larger text files, archives, office files and audio as a path.
  What it can read depends on the tools of the machine.
- UAM keeps sent files until you delete the Thread. It deletes files that you
  did not send after 24 hours. Send then names the file: attach it again.
- An upload goes on while you look at another Thread. The files of a new Thread
  stay in the page until you send its first message. After a reload, the file
  says that it was not kept: attach it again.

## Images from tools

UAM keeps the images that a tool returns, such as screenshots, up to 5 MiB
each. The main agent and each subagent have 500 MiB. The call tells when an
image was left out. Deleting the Thread deletes them.

## Commands

Type `/` for commands and skills, or `$` for skills alone. Choose with the
arrow keys and Enter. A command that cannot run says why. Commands do not wait
in the queue, and only some of them run during a turn.
[[reference/web-commands]] explains the useful ones.

## Ask aside (`/btw`)

Ask a question without disturbing the work: `/btw What does that error mean?`
The current model answers from the conversation, without tools. The agent never
sees the question or the answer. While you write it, the message box says **Ask aside**
and has **Cancel**. Escape cancels too. A question that you cancel, or leave when you
open another Thread, stays above the message box: **Put it back** gives it back to you.

The answer comes on the page **Asides** in the work column, which has all questions by
message, the newest first. `/btw` alone opens it too, and the **btw** mark below a reply
opens it at the asides of that message. Ask one question at a time.
Copilot reports no usage for them, so the Thread's
[[guide/usage-and-budgets#Budget|budget]] does not count them.

Select text in a reply to ask aside about that part. The small bar at the text also
has **Quote**, which puts it in your message, and **Copy**. A draft in the message
box stays: it comes back after the question.

## Prompt delivery

If a message seems to fail after a network error, its text stays in the message
box. Send it again: UAM recognizes the same request and does it only once.

If UAM says that the delivery is **uncertain**, it does not send again by itself.
Look at the conversation and at the files before you write the request again.

## Messages while a turn runs

You can write while Copilot works. Choose when the agent gets the message.

- **Send now** gives it to the running turn, for example "Stop editing the
  tests". You cannot take it back. If the turn ends first, the message can start
  a new turn. If a stop or a failure drops it, it shows **Not delivered** and goes
  to the front of the queue. It does so too when Copilot or UAM ends first, with a
  note if it may have arrived.
- **After this turn** puts it into the queue, which takes up to 20 messages. They
  go one at a time, from the top of the list. Each keeps its model, effort, context
  size and files.

The line above the message box shows the first waiting message and the count, such
as **2 waiting**. Select the count to open the queue. You can edit the text of a
message or cancel it there. **Send now** gives a waiting message to the running
turn. It is off when the message has another model, effort or context size, and
its tooltip says so. With a limit of working Threads, the line also tells
[[guide/threads#Threads that wait to start|why the message waits]].

**Settings → Conversation → Enter while a thread is running** sets
what Enter and Send do. The default is **Send now**. Ctrl+Enter (Cmd+Enter on a
Mac) does the other. The arrow beside Send opens a menu with both.

## Paused queue

UAM pauses the queue after a stop, a **Deny** that ends the turn, a failure, a
closed conversation or a problem with saving or sending a message. After a restart of
UAM, the queue is paused only when the turn is
[[guide/running-the-service#Resume interrupted turns|not continued]].

1. Look at what already ran, and at the first waiting message.
2. Correct the problem with the account, the model or the session. Remove the
   messages that you do not want.
3. Choose **Resume**. This can send the next message at once.

If you sent with [[guide/usage-and-budgets#Compact first]] and stopped during
compaction, look for your message in the paused queue before retyping it.

## Check gate

The check gate runs your Project's tests after a turn that changed files, and
sends the failures back to the agent. It works only in Threads in **Allow all**.

1. Turn on **Settings → Features → Check gate**. It is off by default.
2. Open **Settings → Projects and worktrees → Check command of each project** (or
   select **Check commands** below the switch) and look at the commands. UAM
   suggests a test target of a Makefile, a test script of a package, or
   `go test ./...`. Without a command there is no check.

**Use it only for Projects you trust.** The check runs as your user without
approval, also scripts that the agent just changed.

A check can run for ten minutes. Its result is a step in the details of the turn: open
the step to read a part of its output. When the check still fails and UAM does not send it
back again, the conversation says so. A failure can start a turn that costs credits, at
most twice for each message you send. Then it waits for you. UAM runs no check when the
turn failed or stopped, when a message waits, or when the budget is reached. A new
message ends a running check.

## Failure recovery

First read the failure and look at what the turn already changed. **Resend last
prompt** puts the last message back into the message box. Nothing is sent until
you do it.

**UAM continues some turns by itself.** This is on by default. To turn it off, use
**Settings → Conversation → Retry failed turns**. UAM asks the agent to
continue. It never sends a message again that the agent has. Messages that wait in
the queue follow. The queue waits for you when it was paused before that turn, or
when one of its messages may have arrived: the failed turn gave it back, and then
UAM restarted or the conversation closed.

| The turn failed because of | What UAM does |
|---|---|
| A rate limit, and Copilot tells when it ends | Waits until then, and up to 30 seconds more, so that Threads do not all start together. It does not wait more than 24 hours. |
| A rate limit without a time | Waits 30 seconds, then two minutes, then five minutes. It does not do this for a weekly limit. |
| A full context | Compacts the conversation and continues once. |

After three failures one after the other, UAM stops.

While UAM waits, the Thread shows **Retrying**, and the line of the last turn shows
the time of the next try.

- To continue at once, send a message.
- **Stop**, a new message, settling, archiving and a reached budget end the wait. A
  restart of UAM does not end it.
- The Thread does not count as one that needs you and sends no notification. Its
  creator, or the routine that started it, waits too. The time limit of a routine
  still applies.
- With a limit of working Threads, the try can also
  [[guide/threads#Threads that wait to start|wait for a place]]. **Start now** starts
  it above the limit.

When UAM gives up, the Thread shows **Error**, you get the notification, and the
queue stays paused. UAM gives up after the last try, when you are signed out, when
compacting fails, or when the agent possibly has the retry already.

**Fusion for a rate limit.** With Fusion, Copilot chooses the models itself. With **Settings → Conversation → Offer
Fusion when a model is rate-limited**, Copilot asks you if Fusion may finish the
request. It is off by default. The question is **Fusion fallback**. The cost
on Fusion can be different. This is a preview feature of Copilot. Open Threads get
it when they reopen.

If the model does not answer for three minutes and nothing else runs, UAM asks
again once in the same turn. When the answer has begun, and after that second
request, UAM waits 15 minutes: some models send nothing while they write a big file.
After a second silence, it stops the turn. A subagent also gets 15 minutes. Then UAM
stops it and tells the main agent. If the main agent waits, UAM starts a new turn for this.

## Suggested reply

UAM can suggest your next message in the empty message box. Press Right Arrow,
or tap the arrow, to take it. Nothing is sent. The Utility model writes it, which
costs credits. Turn it off with **Settings → Conversation → Suggest replies**.

## Outcome line

**Finished** means only that the turn ended. The tests can still have failed.
Read the tests and the failed commands in the details of the turn's line.

## Branch from here

Continue from an earlier reply in a new Thread. The first Thread does not change.

1. Open the menu of a finished reply. Choose **Branch from here**. The message box asks,
   and names the reply that the new Thread starts after.
2. Select a model, then **Branch thread**. **Cancel** or Escape changes nothing.
3. Write in the new Thread. It waits for your first message.

**The files are those of now, not of that reply.** Both Threads normally use the
same folder. If the first Thread has its own worktree, the new one gets another.

If UAM does not know whether the branch was made, choose **Add the existing
branch**. **Dismiss** lets you start again. A Copilot session can remain.

## Rewind to before this prompt

A rewind removes a message and everything after it. The Thread must be idle,
with an empty queue. Choose it in the menu of the reply.

In the conversation, a red line shows where it is cut, and all that goes away is pale. The
message box asks, and its red button says how much goes away, for example **Rewind 1
message and 3 files**. Nothing changes until you press it. **Cancel** or Escape leaves all
as it is, and the text that you wrote before is still in the message box.

- **Conversation and files** also takes the files back. The list says for each file if it
  goes back, comes back, or is new and goes away. A file that somebody changed after
  Copilot stays. You cannot choose it when another active Thread uses the folder.
- **Conversation only** does not change files.

**UAM can restore files before the conversation changes.** Look at the result of
each file if a rewind stops in the middle. When UAM does not know the result, it
blocks the Thread. Choose **Reread conversation**. If that fails, **Release
thread** removes the block. Then check the conversation and the files yourself.
Credits that you spent stay spent.

## Edit and resend

**Edit** on a message that started a turn puts it back into the message box.
Change it and send. UAM first rewinds to before that message, then sends the new
one. The button says how much goes away, for example **Rewind 1 message, then send**.
**Conversation only** is the default. You can also restore the files, as in
[[#Rewind to before this prompt]]. **Cancel** or Escape brings back your draft. If you
changed the text, the change is there when you edit the message again.

If sending fails after the rewind, the conversation is already shorter. Read the
reason before you try again.

## Run again

**Run again** in the Thread's menu starts a new Thread in the same folder with
your last message, but without its attachments and without the conversation.
**With the same model** sends at once. **With another model…** asks for the
model first, and says how many files of your last message do not go along.

## Export as Markdown

**Export as Markdown** in the Thread's menu saves the whole conversation, with the
commands and their output. **Look for passwords and private data in the file before
you share it.**

## Receipts

When a turn ends, UAM compares what the reply says about edits, commands and tests
with what the agent and its subagents did in this turn. It also uses the result of a
child Thread that reported in this turn.

- **1 claim contradicted**, in red in the turn's line, means that the record shows
  something else. Open the details to see the claim and the call.
- **2 claims have no record in this turn**, in the details, means that UAM did not
  find them. They can be about earlier work.

**No mark does not mean that the reply is correct.** For example, UAM gives no mark
when it cannot read all calls of a subagent, as in a very long Thread.

## Finish evidence

UAM collects what a turn did, so that you can compare it with the reply. Select
the checks in the work column, or the checks button at the foot of **Changes**.
Without Git, open **Evidence** from the Thread's menu.

- **Tests, builds, linters and type checks** with their results. **Show output**
  opens the command. **Unclear** means that UAM cannot see the result, for
  example because of a pipe.
- **Not verified** marks a claim whose check is missing, failed or ran before a
  later edit.
- **Changed in this turn** lists the edits of the agent and its subagents. Look
  in [[guide/git-and-gitlab#Changes]] for files that shell commands changed.

## Side panels

The panel at the right has four tabs that are always there. Drag the line beside
the panel to change its width. A double click resets it. The button with the two
arrows shows the panel in the full width, and Escape brings the Thread back.

- **Work** is the [[#Work column]]. It has the number of finished todos, such as
  **3/8**. The panel button in the header goes to **Work** and back to the last tab.
- **Changes** has [[guide/git-and-gitlab#Changes|the changed files]].
- **Files** has the files of the Thread's folder and its published pages. An open
  file or page has its name at the top. Select the name to go to another open one.
  The arrow before it goes back to the list. **Files** keeps up to five open: a sixth
  replaces the one that you did not look at for the longest time.
- **Terminal** has your [[guide/approvals-and-safety#Terminal|terminal]] and the
  outputs of commands. Select the name at the top to go to another output. A teal dot
  on the tab says that your command runs.

Each tab stays where you left it until you load the page again. **X** at the right
end closes the panel, and the work column is at its place again. A page behind another
tab makes no sound. It goes on when you come back to it. A narrow window has no tabs
and shows the last one.

On a phone, Back closes the panel first. The next Back leaves the Thread.
Back also closes an open menu and the list of files in Changes, and it goes from a
page of Settings to the list.
