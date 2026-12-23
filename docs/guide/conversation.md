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
---

# The conversation

Part of [[guide/index]].

## Conversation

A turn starts with your prompt and ends in one line, such as
`28m · 2 files +52 −3 ›`: the time the turn took and, when it changed
files, how many and their lines. Select the files to open the turn's
changes. Select the rest of the line to open the turn's details: what the
agent tried, which permissions you granted or denied, what failed, the
time and token split, the test result, the todos, the claims, side
questions, subagents and links. Open a tool call there for its input, output and
result. The line also says when a claim is contradicted, and when the
turn stopped, was interrupted or failed. A failure is said once, on that
line, with what to do. Point at the line, focus it or touch it for
**Copy message** and the turn's menu. A turn with no reply says
**No reply**.

While a turn runs, its last row is the live line: what runs now, the
command or file, and its clock, for example `Running tests go test
./internal/attach 12s`, or **Thinking** while the model works. Select it
to see the steps so far. The work column shows todos, subagents and
commands.

An answered question is one line: the question, then your answer.
Select it to see the full question and its options.

The composer and conversation show the UAM logo for `UAM` and `uam` in
prose. Move the caret inside the name or select text to see what you typed.
Sending, copying and searching keep the original spelling. Code, links and
file paths stay literal.

UAM tools show the logo and their action while they run. Open the turn's
details to inspect a finished call. Its result, such as a published page,
stays in the conversation.

After a turn ends, expand **Progress update** to read earlier prose
updates. The final answer stays visible. Open the details for tool results,
launch decisions and any reasoning the provider shared. Linked Threads
have separate expandable [[guide/agents-and-automation#Messages between Threads|message entries]].

Scroll up without interrupting the agent. **Jump to bottom** resumes
following the reply. Go to another Thread and come back: the
conversation is where you left it, until you reload the page. A Thread
left at its end opens at its end. A subagent's view keeps its place in
the same way.

A streaming reply grows a few times a second, so a
remote display repaints less. **Show full message** opens long messages
and **Copy message** copies the original text. On your own message, point
at it or focus it for **Edit** and **Copy**; on a touch screen, press and
hold it. A reply still arriving
shows only its start once it passes 64 KB, so the page keeps up; when
it ends it shows whole, unless it is too long to keep. See
[[guide/threads#Older history]] for earlier turns.

To change direction while work runs, see [[#Messages while a turn runs]].
To explore an alternative while keeping this conversation intact, use
[[#Branch from here]]. Before relying on a result, check
[[#Finish evidence]].

## Composer layout

Enter sends when idle. Shift+Enter adds a line. Prompt text can be up to
256 KiB. On the first line, press Up to recall earlier prompts. Down past
the newest prompt or Escape returns to your draft. Editing recalled text
makes it your draft. Review the selected files and uploads separately,
since recalling a prompt changes only the text.

The row under the text has the same buttons in every Thread. Each one
has one subject:

- **Attach** adds files.
- **The model** says who works and how hard, for example **GPT-6 Luna
  Low**. Its menu lists the models. Under the list are the effort and,
  where the model has a choice, the context size. Without an effort word
  the model uses its default. An unknown price means UAM has no price
  for that model.
- **The shield** says what the agent may do: **Safe**, **Assisted** or
  **Allow all**. Its menu also has the **Autopilot** switch when
  Autopilot is on in Settings. **Allow all** and **Autopilot** show in
  the attention colour. See [[guide/approvals-and-safety]].
- **The ring** says how full the context is, for example **42%**. It
  changes colour from 80%. It opens the **Tools** panel on **Context**.
  The panel also has **Usage**, **Agent** and the other tabs the Thread
  has. Before the first context report, **…** opens the same panel. A
  custom agent shows its name beside the ring.

At the right are the branch, **Stop** while a turn runs, and Send. When
the row is short, the branch goes first, then the effort word. Then the
model's name becomes shorter. On a phone, Safe is the shield alone, and
Autopilot beside **Allow all** is an arrows sign. While a turn runs and
you type on a very small phone, the ring waits until you send.

A settled or archived Thread is read-only: its row shows the state and
**Reopen** or **Unarchive** first. In a narrow row, the model, the effort,
the permission and the branch are behind one button.

Model and agent usage can describe the same requests, so avoid adding
those totals together. See [[guide/usage-and-budgets]].

In a new Thread, also choose
[[guide/git-and-gitlab#Branches and worktrees|where the work runs]].
In an existing Thread, a draft and uploaded files can survive a reload.
Before the first send, only the new draft's text is kept.

You can type as soon as you choose a Thread. The text goes to that
Thread, after the draft it holds, also while the Thread still loads. Send
waits until it has loaded.

## Work column

The work column sits at the right of the conversation on a wide screen.
It shows the Thread's **Todos**, **Agents** and **Changes**, then the
checks and links: the finished turn's checks, the merge request,
pipeline, issue, published pages, pinned charts, the spec feature and
linked threads. A section shows only when it has something. Without any
of them, the conversation takes the full width.

- Select a todo to read it in the list with its detail. Done items and
  the lists of earlier turns are folded. See
  [[#Each turn's todo list]].
- Select an agent to open it, or a background command to see its
  output. The square on a running command stops it, after a question.
  Select **Agents** to see every agent and command. Stop a subagent from
  its view or from that list.
- Select **Changes** to open the first changed file, or a file to open
  its change.

Use the panel button in the header to close or open the column. The
browser keeps your choice. With the column closed, on a narrow screen or
on a phone, the line above the composer counts the same things, such as
**Todos 3 of 6**. Select a count to open the column at that section.

The line above the composer also says why a turn stopped when you did not
stop it, that Autopilot paused, that a model call is retried, and that
background work ended. When a model call breaks off in the middle of a
reply and is retried, the retried reply takes the place of the part you
already saw.
A screen reader hears these too. It also hears, once each, when a turn
starts or finishes, and what the agent asks, such as **Needs answer:
Which export format should payouts use?** What was on the page when it
opened is not announced.
After a stop, read the reason before retrying. A time or credit limit
may still apply. The current step and the turn's time are at the end of
the running turn.

If Copilot doesn't confirm a stop, UAM can close the conversation and
mark it stopped. Check for continuing work before sending another prompt.
See [[guide/threads#Stop turn]].

## Model or local

The live line at the end of a running turn says what the turn waits on.
**Thinking** means a model call is in flight. A line that starts with
**Reading**, **Editing**, **Searching** or **Running** means a tool is
running with no model call in flight.
**Waiting on you** means a request needs attention. A model call
and local work can overlap. The **AI** and **Local** counts on the
[[guide/usage-and-budgets|Usage]] button cover all Threads. Select the
live line to see individual steps.

## Each turn's todo list

Find the current list in the **Todos** section of the work column. The
item the work is at comes first, then the open and blocked items. A
blocked item says why. Open **N done** for the finished items. Select an
item to see what it waits on, its history and the agent that wrote it.
UAM adds an item for each subagent: in progress while it works, done when
it finishes, blocked with the reason when it fails or is stopped.

Open **Earlier turns** to see what each turn had on its list. A row has
the first words of the turn's prompt, or its time, and a count such as
**2 of 6**. Select a row to unfold the todos as that turn left them. One
turn is open at a time, and it stays open until you reload the page.
Select the turn's title to go to the turn in the conversation.

UAM keeps the todos that a turn added or changed. When the list held
others too, or when UAM cannot tell because they were removed, the turn
says **Changed in this turn**. The last turn is among the earlier turns
when it changed only a part of the current list.

A turn's details have the same count, such as **Todos 2 of 6**. Select it
to open the work column with that turn unfolded. On a narrow screen or a
phone, the column opens as a sheet. When the current list is the one that
the turn left, you see that list.

Open **History** at the end of **Earlier turns** to trace changes and
removed items.

## Diagrams and code

Ask for a fenced Mermaid diagram to explore a flow. A flowchart opens as
a **Diagram** whose nodes you can move; **Reset layout** undoes those
moves. Mermaid draws every other type, such as class, ER, C4, block and
mindmap diagrams, as a **Static** picture. No diagram uses a model. If
drawing fails, use the **Source** and any parse error to request a
correction.
A diagram seen before takes its height at once, so the text under it
stays in place.

Copy a code block to get its text. Raw HTML in replies stays inert. For
an interactive HTML report, ask the agent to save it as a file.

Replies typeset math written between `$$` pairs, `\(` and `\)`, or `\[`
and `\]`. A single `$` stays text, so prices read as written. Copy a
selected formula to get its LaTeX source.

## Images in replies

Open a linked image to inspect the file on the host. UAM serves PNG,
JPEG, GIF and WebP images up to 20 MiB inside the Thread's folder.
HTTPS images from UAM and the Project's GitLab host can load automatically.
For other HTTPS hosts, choosing **Load image** contacts that host.
HTTP images stay links. See also [[#Images from tools]].

## File previews

Open a file reference in a reply. For a file tool, open the row's **…**
menu, or right-click or long-press the row, and choose **Open** with the
file name, such as **Open app.go**. The menu lists up to five files.
A reference such as `src/app.go:42` highlights the cited line. If a short
name is ambiguous, ask for the full path relative to the Thread's folder.
Open a folder to browse its files.

Previews read the current file, even from an older reply. Text previews
show the first 64 KiB. Use **Open in new tab** or **Download** for the
full file. A tool edit can refresh the preview automatically. Use
**Reload** after other changes.

Switch between rendered Markdown or HTML and **Source**. In a side panel,
choose **Fit panel** or **Phone** for HTML. The isolated HTML preview can load nearby
images, styles and classic scripts. ES modules, `fetch`, browser storage,
outbound connections and form submissions can fail or be blocked. Use a
self-contained report if the preview needs those features, or add hosts under
[[guide/settings#Server|Settings › UAM and access › Trusted domains]] to allow
outbound connections from opened HTML files to those domains.

**Open an HTML file only if you trust who wrote it.** It has no access to
your UAM sign-in. The sandbox does not keep its content private: the
address of an image, script or link can carry data to any host. In its own tab, a page can also look like another site or like UAM's
sign-in page. Never enter the access token there.

## Declared files

An agent can offer a named file with `uam_show_file`. Open its link to
preview it. UAM checks access when you open it. Temporary files still
need an explicit grant, and the link cannot recover a deleted file.

## Tables

Sort or filter a table, or choose **Group rows by this column** to compare
groups. Sorting can also change the order of groups. **Clear filters** and
**Ungroup** restore the view. These actions leave the reply unchanged
and send nothing to the agent.

Fenced CSV and TSV with headers and JSON arrays of rows can also open as
tables. Switch back to the original data to copy it. Irregular input or
blocks over 100,000 characters stay as code.

## File references

Type `@` at the start of a message or after a space to find files and
directories in the Git checkout, including non-ignored untracked files.
Outside a Git working tree there's no picker. Choose up to 20 paths in
the Thread's folder. The picker skips symbolic links. A binary file can
appear in suggestions but be refused when you send.

Remove the selected file or delete its `@path` to drop the reference.
Copilot receives a path and uses tools to read it. In Safe mode you may
need to approve the read. To send a separate copy, attach the file.

## Attachments

Use the paper clip, paste or drop files. Check the uploads before
sending, especially when pasting from a document that also supplies
images. A paste over 8 KiB becomes `pasted-text.txt`. Choose **Keep as
text** to put it back in the composer.

- Send up to **five files per message**, with or without text. Each PNG,
  JPEG, GIF or WebP image can be up to **3 MiB**. Other files can be up
  to **10 MiB** each. UAM checks the contents on upload.
- For images and PDFs, choose a model that accepts them. UAM cannot
  precheck `auto`. If Send is blocked, switch models or remove the
  incompatible attachment.
- UAM normally passes text files over 8 KiB and other files such as archives,
  office documents and audio as paths. Reading them depends on
  the tools installed on the host.

Attachments travel with queued messages and steers. Open the stored copy
from the transcript. UAM keeps sent files outside the Project until the
Thread is deleted. Unused uploads expire after 24 hours. If a saved
draft still shows one, Send marks it expired and names the file. Remove
it and attach the file again.

## Images from tools

Open a screenshot or other tool image from the call that returned it.
UAM keeps distinct PNG, JPEG, GIF and WebP images up to 5 MiB each,
with a 500 MiB allowance for the main agent and another for each subagent.
Check the call for omitted images and the reason. Save any copies you
need before deleting the Thread.

## Commands

Start a message with `/` to search commands and skills, or `$` for skills
alone. Use the arrows and Enter or Tab to choose, then review arguments
before submitting. If the list fails to load, choose **Retry commands**.
Unsupported commands show a reason. Commands cannot be queued or sent as
steers. Only commands marked available during a turn can run then.

`/yolo` and `/allow-all` change the same permission policy as the toolbar.
Autopilot leaves that policy in place. See [[guide/approvals-and-safety]].

## Ask aside (`/btw`)

In an open conversation, try `/btw What does that error mean?` while
the agent works. The current model answers from the conversation without
tools. Your question and answer stay outside the agent's transcript.
They start no turn and leave activity and unread status alone.

Enter `/btw` by itself to read saved answers, including those from turns
removed by rewind. A turn's **btw** action filters to that turn. Saved
asides are visible across browsers and survive restarts until you delete
the Thread.

Ask one question at a time. Follow-ups can include the last five asides
within a 16 KiB question limit. Closing the reader leaves a pending
question running. Copilot reports no usage for asides, so **Tools →
Usage** and an **AI credits** budget leave them out. At the Thread's
budget limit you can still read saved answers.

## Prompt delivery

After 30 seconds without a response, a send can appear to fail even if
the service accepted it. The text stays in the composer. Retry the same
request after a network error so UAM can recognize it. The last 64 prompt
and command results per Thread survive restarts.

If delivery is **uncertain**, UAM won't automatically send again. Check
the conversation and any files or external actions before starting a
fresh request. If UAM couldn't save the request in the first place,
nothing was sent or queued. Fix the storage problem and retry.

## Messages while a turn runs

Choose whether the agent needs your message before its next step or
after its current assignment.

- **Send now** steers the running turn. For example, send “Stop editing
  the tests” immediately. Copilot can move a running shell into the
  background. An accepted steer cannot be withdrawn. Check for delivery.
  If the turn ends first, the message may start a new turn or show
  **Not delivered** after a failure or stop.
- **After this turn** queues a separate prompt for the next turn. Up to
  20 messages run one at a time, oldest first. Each keeps its model,
  effort, context size, files and attachments. One line above the
  composer shows the first waiting message and the count, for example
  **2 waiting**. Select the count to open the queue. Edit the text of
  your own waiting prompt and choose **Save** to keep its place, or
  cancel it before dispatch. With a limit of working Threads, the line
  also says [[guide/threads#Threads that wait to start|why the message waits]].

In **Settings → Threads → Conversation**, choose **Send now** (default) or
**After this turn** for Enter. Ctrl+Enter (Cmd+Enter on Mac) takes the
other action. Send does what Enter does. When you have typed a message,
the arrow beside Send opens a menu with both actions and their keys.
Steering requires support from the provider and the running turn's model
settings. If the first attempt fails, check the draft and choose **After
this turn** to queue it.

## Paused queue

A stop, failure, closed conversation, problem saving or delivering a
message, or a service restart whose
[[guide/running-the-service#Resume interrupted turns|turn is not continued]]
can pause the queue. Review what already ran and
check the first waiting prompt. Fix any account, model or session conflict.
Remove unwanted prompts or clear the queue. **Resume** can send the next
prompt immediately if idle.

If you sent with [[guide/usage-and-budgets#Compact first]] and stopped during
compaction, look for your message in the paused queue before retyping it.

## Check gate

Enable **Settings → Features → Check gate** only for trusted
projects. It is off by default. In **Allow all**, UAM can run the Project's
check as your shell user without approval, including scripts the agent
just changed. Safe and Assisted skip it.

Set the Project's command or let UAM look for a Makefile test target,
a package test script using the lockfile's package manager, then a Go
module for `go test ./...`. With no command, there's no check.

After a completed turn that edited files, the check can run for up to
ten minutes in the Thread folder. Open **Show output** for an excerpt.
Failure can start another turn with the errors, up to twice per message
you send. A third failure stays for review. A queued prompt, reached
budget or stopped or failed turn prevents the check. Sending a message
or settling the Thread cancels a running check.

## Failure recovery

Read the failure and inspect partial work first. **Resend last prompt**
puts the prompt and available attachments back in the composer for review.

**Settings → Threads → Conversation → Retry failed turns** is on by
default. After a rate limit or a full context, UAM asks the agent to
continue before queued follow-ups. It never sends your message again.

- **Rate limit.** UAM waits until the limit lifts when Copilot reports the
  time, plus up to 30 seconds so that Threads do not return together. It
  does not wait for a reset more than 24 hours away. Without a reported
  time it waits 30 seconds, then two minutes, then five minutes, and it
  does not retry a weekly limit. After three failures in a row it stops.
- **Full context.** UAM compacts the conversation and continues once.

While it waits, the Thread is **Retrying** instead of **Error**, and the last
turn's line shows when the next try is due. With a limit of working Threads, a
due try can [[guide/threads#Threads that wait to start|wait for a place]], and
the line says why. To go on at once, send a message; when no place is free,
choose **Start now**.

The Thread does not alert you, count under **Needs you** or offer **Resend
last prompt** while it waits. A parent Thread or a routine's run waits with
it. The wait survives a restart of UAM. Stop, a new message, settlement,
archiving or reaching the budget ends it. The time limit of a routine comes
first: UAM sends no retry after it.

When a retry cannot be sent, UAM waits again while tries are left. It gives
up when none is left, when you are signed out, when the compaction fails or
when the agent may already have the retry. Then the Thread shows **Error**,
UAM alerts you, and the queue stays paused.

**Settings → Threads → Conversation → Offer Fusion when a model is
rate-limited** is off by default. When it is on and a model hits its rate
limit during a turn, Copilot offers to finish that request on Fusion. UAM
shows the offer as a **Fusion fallback** question and waits for your
answer. Usage and cost on Fusion may differ. The switch uses a Copilot
preview feature and applies to conversations opened or reopened after the
change.

Separately, after three minutes of model silence with no tool running or
request waiting on you, UAM retries the main agent's request once within
the turn. A second stall stops the turn. A stalled subagent can be
cancelled independently.

## Suggested reply

When the agent offers a next step, a suggestion can appear in an empty
composer. Press Right Arrow or End, or tap the suggestion's arrow, to
insert it. Review it before sending. Typing starts your own response.

Suggestions use the Utility model and your Background AI allowance.
Disable **Suggest replies** under **Settings → Threads → Conversation**.

## Outcome line

**Finished** means the turn ended. Tests may still have failed. Check
the outcome for file edits, test results and failed commands. Open a
check to read the command and output. A zero exit code alone gives no
test count. Check any GitLab pipeline separately.

## Branch from here

Choose **Branch from here** on a finished reply and select a model to
continue from that point in a new Thread. The source stays intact. The
copy includes the conversation through that reply and its stored media.
It waits for your first message. Changing models resets effort and
context size to defaults.

**Files reflect the current workspace**, even for an older reply. Both
Threads normally share that folder. A source in its own worktree gets
a separate checkout for the branch. See
[[guide/git-and-gitlab#Branches and worktrees]].

If creation is uncertain, UAM holds the request. **Add the existing
branch** recovers an already-created conversation without forking again.
**Dismiss** clears the request and lets you try again. A Copilot session
may still exist.

## Rewind to before this prompt

Use the finished reply's menu while the conversation is open and idle.
Resolve requests, background work and queued prompts first. Review how
many prompts you'll lose, including the selected prompt.

- **Conversation only** removes that history and keeps files unchanged.
- **Conversation and files** also restores captured files listed in the
  preview. Check paths outside the Project. Files edited after Copilot's
  last write are kept. If another active Thread shares the folder or UAM
  can't verify that it's unshared, choose conversation only or resolve
  the conflict first.

A rewind leaves recorded usage counted. **Files can be restored before
history changes.** Inspect each file result after a partial rewind. If
the outcome is lost, new messages, branches and rewinds are blocked.
Choose **Reread conversation** to reconcile without repeating the rewind.
If that fails, **Release thread** clears the hold while leaving the result
unknown. Verify history and files yourself before continuing.

## Edit and resend

Choose **Edit** on a prompt that started a turn. If unavailable, check
the reason. Your draft is set aside while you edit the original text and
stored attachments. Cancel to restore the draft without changing history.

Sending rewinds to before that prompt, then submits the replacement once.
**Conversation only** is the default. Choose file restoration explicitly
if needed. Missing attachments or an invalid prompt can block submission
before rewind. If rewind is incomplete or the replacement fails, read
the reason and check history before retrying. The original conversation
may already be shortened.

## Run again and Try with another model

In the Thread menu, **Run again** immediately sends your last message
text in a new Thread with the same settings and working folder, including
an existing worktree. **Try with another model** resets effort and context
size when the model changes. Neither carries over attachments or the
earlier exchange. Use [[#Branch from here]] to keep that context.

## Export as Markdown

Choose **Export as Markdown** from the Thread menu to download messages
and tool calls. Check for missing history if Copilot's record was
unavailable. Review commands, inputs and output for sensitive information
before sharing.

## Receipts

When a turn ends, the service compares recognized claims about edits,
commands and tests with the turn's recorded calls, including available
subagent records. The same rules judge the [[#Finish evidence]]. A result
note from a Thread the agent started also counts when the note reached
this turn: a claim that the started Thread's last reply makes has a
record. A note from an earlier turn does not count. The turn's end line
says **1 claim contradicted** in red. Open the details to see each
contradiction and inspect its call, subagent or reason. Expand **claims
have no record in this turn** there for unsupported statements. They may
describe earlier work. When a subagent of the turn has calls that UAM can
no longer read, as in a very long Thread, a claim without a record gets no
mark. Silence alone does not verify a reply.

## Finish evidence

Select the finished turn's checks in the work column, or open **Changes**
and unfold **Evidence**. The line itself says the check result.

- Review recognized tests, builds, lint and type checks, including who
  ran them. **Show output** opens the command record. A pipeline or
  later command can hide a check's exit status and leave it unclear.
- For claims marked **Not verified**, check whether a run was missing,
  failed, was inconclusive or preceded a later edit. For documentation
  claims, look for an edit to the named file.
- Compare **Changed in this turn** with the requested scope. These are
  recorded edits by the agent and subagents. The outcome line's file
  count also includes files that shell commands changed, once Copilot's
  session tracking lists them, as the turn's change count does. Inspect
  [[guide/git-and-gitlab#Changes]] for changes made through shell commands.

## Side panels

On a wide screen, Changes, a file, a preview, a command's output, pinned
charts, published pages and the spec panel open at the right, in the
work column's place, at about half of the pane. Close the panel to bring
the column back. In Changes the file list is on top and the selected
change is under it.

To save a width for a panel, drag its divider or focus the divider and
use the arrow keys. The conversation keeps at least 380 pixels. Double-
click the divider or press Enter to reset it. Choose **Widen details**
for more room, then **Restore details width** to return. On a smaller
screen, the panel opens over the conversation.

Opening one panel replaces the previous one. If Escape leaves an
interactive preview open, use **Close preview**. The Thread menu also
opens Changes, the branch, the merge request, pinned charts, published
pages and the spec, so they stay one click away with the column closed.
On a phone, the menu also holds Terminal.

On a phone or a touch screen, Back (the browser's button or the edge
swipe) closes the top sheet or the sidebar first. The next Back leaves
the Thread.
