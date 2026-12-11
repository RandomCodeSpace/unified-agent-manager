---
id: guide/agents-and-automation
kind: guide
summary: Agent tools in UAM: spawned Threads, inter-thread messages, subagents, charts, forms, cards, published pages, and routines.
status: current
topics: [agents, subagents, messages, charts, forms, cards, publish, routines, pipelines]
covers:
  - internal/web/create_task.go
  - internal/web/uam_repo.go
  - internal/web/handoff.go
  - internal/web/messages.go
  - internal/web/charts.go
  - internal/web/chart_pins.go
  - internal/web/form.go
  - internal/web/artifacts.go
  - internal/web/artifact_bundle.go
  - internal/web/routines.go
  - internal/web/ci_loop.go
  - internal/web/review_loop.go
  - internal/web/routine_events.go
  - web/e2e/act-subagents.spec.ts
  - web/e2e/act-thread-*.spec.ts
  - web/e2e/composer-routines.spec.ts
---

# Agents and automation

Part of [[guide/index]].

Topics on this page:
- **Orchestration**: [[#Reading uam]], [[#Acting through uam]], [[#Repository tool]], [[#Threads started by an agent]], [[#Messages between Threads]], [[#Subagents]], [[#Background tasks]]
- **Interactive outputs**: [[#Charts]], [[#Forms]], [[#Cards (uam_surface)]], [[#Published pages]]
- **Scheduled work**: [[#Routines]]

## Reading uam

Every Thread has the `uam` tool with six read operations:
`sense`, `projects`, `tasks`, `task`, `changes` and `who_touched`.
Reads are limited to its Project unless the Thread is in Allow all; a Thread it
started with `uam_create_task` is readable in any Project. `tasks`
accepts a Project ID or exact name and optional stage and state filters.
Results carry compact summaries and outcomes, framed as data; a Thread row
has `settled_by` `"auto"`, `"merged"` or `"reviewed"` when the Thread settled itself. They
contain no transcript bodies. Lists return at most 50 rows and 16 KiB;
the agent follows `next` by passing it as `args.cursor` while `more` is
positive. `who_touched` lists, first, the Threads whose edit-tool records
name the path (`basis` `"edit tool"`, `last_edit`), then those whose
session tracking (the provider's record of the conversation's changed
files, shell writes included, as last read) lists it (`basis`
`"session tracking"`, `listed_at`). Neither proves who wrote a file. It
includes settled and archived Threads, and marks results partial when
history has not been read. `changes` lists the Thread's files in the
Changes panel's task scope: its edit-tool files and its session-tracked
files, those marked `session_tracked`, compared with how they were when
the Thread started. Settled or archived Threads cannot call the
tool. Calls fold into the turn's activity like other tool calls.

## Acting through uam

The `uam` tool also takes the owner's actions an
agent may take, through the same Manager calls and checks as the routes:
`rename` and `set_budget` on its own Thread (a budget it may add or
tighten, never raise or remove), `pin_chart` and `unpin_chart` on its own
`uam_chart` charts (the agent's pin is always a snapshot), and `settle` and
`archive` on the Threads it started, refused with unsaved work of their
own (only the owner can force past that). Running a routine stays the
owner's, because a run uses the routine's daily limit.
`uam_ops_routes_test.go` fails when an owner write route has neither an
agent op nor a listed reason to stay the owner's.

## Repository tool

**Settings → MCP servers → Give agents the repository tool** is off unless
you turn it on. On, Threads opened or reopened afterwards get `uam_repo`; off
again, an open Thread's calls to it are refused. It is a
read-only tool that answers in one call what an agent otherwise asks `git`
and `go` for over several model calls. It takes no path: it reads the
Thread's working folder and nothing else. It has three operations:

- `state {since?}`: the branch with its upstream and how far ahead or behind
  it is, origin's default branch and the merge-base with it, the status and
  the diffstat of the working folder, the last 8 commits, the commits no
  remote has, and the edits other Threads of the Project made to the files
  this one changed (their edit-tool records, as `who_touched` reads them).
- `checks {}`: the test, build, lint, vet and type-check commands this Thread
  and the Project's other Threads ran, newest first, at most 20, each with
  its outcome, exit status, duration and counts. This is the evidence UAM
  keeps in memory per Thread, so a Thread whose record UAM has not read
  since it started adds nothing.
- `affected {since?}`: the changed files, the Go packages they are in, and
  the narrowest `go test` command: the packages with tests that depend on a
  changed package, a test's own imports included. A changed `go.mod` or
  `go.sum` counts as every package; past 20 packages the command is
  `go test ./...`. Only `.go` files map to packages. Other languages get the
  changed files and no command.

`since` is a commit, branch or tag. Without it, changes are read from the
merge-base with origin's default branch, or from HEAD when the repository
has none; uncommitted and untracked files always count.

A UAM tool's calls skip Copilot's permission prompts, so the tool runs
nothing of the project's: only read-only `git` commands, with hooks and
external diff programs off, and `go list -mod=readonly`, which reads source
without building or running it and gets 20 seconds. `go list` runs with the
service's environment but never downloads (`GOPROXY=off`), always with the
service's own Go (`GOTOOLCHAIN=local`) and without `GOFLAGS`: while a module
the project needs is missing from the module cache, or its `go.mod` asks for
a newer Go, `affected` may name fewer packages, or no command and the reason. The `git`
commands are the ones UAM already runs to show Changes, so a clean filter
or other program set in the repository's own git configuration runs as it
does there. Every result stays under 7 KB, shortening its lists to fit,
so it is never saved to a file. The tool's description adds about 250
tokens to every request.

## Threads started by an agent

The agent can call `uam_create_task` to
start a new Thread. The tool, the system instruction, the `uam` skill and
uam's scope refusals all tell the agent to do this only when you
explicitly ask for a new Thread: delegate, parallelize, split the work or
use agents mean Copilot subagents (the `task` tool) inside the Thread, and
for work outside its folder it tells you rather than starting a Thread.
Subagents are told to do their work themselves and not start Threads.
uam does not read your words for this; it enforces it in two ways. Only
the main agent may call `uam_create_task` (and `uam_send`): a subagent's
call, or one uam cannot attribute to the main agent (the preToolUse hook
did not allow the main agent's call of that tool with that call ID), is
refused before it runs, before any earlier result of that call ID is
reused. Every other uam host tool gets the calling subagent's ID with the
call. And every
call, in every mode (Safe, Assisted, Allow all, autopilot), waits on a
**Start a new thread** card on the calling Thread naming the Project by
name and folder (the home folder as `~`, so Projects of the same name
differ, and that it is not the caller's), the new Thread's mode (Allow all
said outright when it is taken from the caller), its model and the start
of its first message: **Use subagents instead**, the first choice and the
one staged, refuses it and tells the agent to do the work in its Thread
with the task tool; **Start thread** starts it (on the card of a Thread with a budget it reads **Start thread
outside this thread's budget**, see [[guide/usage-and-budgets#Budget]]); and Stop, a rewind or closing the Thread withdraws the card and
starts nothing. A routine's run never has the
tool; if one did, it would wait on the same card. The agent gives the Project's ID or exact name, or a `path`,
and the first message (up to 16 KiB, with no control characters
other than newlines and tabs), and optionally a name (up to 120
characters), a model and an effort (only models the owner left enabled in
Settings, which the `uam` read tool's `models` op lists with their efforts
and cost tier). The Thread starts on a new branch in its own git worktree
of the Project (from an optional `base` branch or commit) unless the call
passes `worktree: false` or the Project is outside git. Without `base`,
a calling Thread on its own branch in the same Project gives that branch:
the new Thread is told to commit, not to push, open a pull or merge
request or merge (and uam refuses `git push`, `gh pr create` and
`glab mr create` for it), and its end notes tell the caller to run
`git merge <its branch>` in its own folder, so the work leaves once,
with the caller's branch.
A name several Projects share is refused with
their IDs. A `path` (absolute, `~/...`, or relative to the calling Thread's
folder) inside a Project's folder starts the Thread in the Project with the
deepest such folder; a subfolder is named in the first message
("Work in the subfolder ... of your folder" in a worktree, else "Work in
the folder ..."). A path in no Project must be inside the
service's home folder, and is never added unasked: the call puts an
**Add a project** question on the calling Thread (Add project or Cancel),
which says it adds the Project only and that the launch is asked next,
and waits for the owner. Add project makes a missing folder (0750) and adds
it as a Project, then the **Start a new thread** card asks about the
Thread; Cancel, Stop, a rewind or closing the
Thread adds nothing. A
model is checked as for New thread; without one, the Thread gets the model
New thread would pick from the Thread defaults in Settings, and effort and
context size stay at their defaults; when that default model is hidden in
Settings or not offered, the card and the result say so and name the model
used instead. The new Thread starts in yolo mode
when the calling Thread is in yolo, otherwise in safe mode. It follows
the calling Thread out of yolo: when you set that Thread to Safe or
Assisted, the Threads it started that still have the Allow all they took
from it go to Safe, one still being created included, also when the
calling Thread is back in Allow all before it is listed, and one a restart
finds still marked under a calling Thread that left. A started Thread
whose mode you set yourself keeps it, and returning the calling Thread to
Allow all gives nothing back. A calling Thread with a budget needs your
exception on the card, and one at its budget is refused (see Budget). The
call waits up to 15 seconds for the Thread to be created and
sent the message, then returns the new Thread's ID. If the create fails in
that time, the call fails with the reason. If the conversation is still
opening, the call says so, and the Thread appears in the sidebar once it
opens. If creation fails later, the creator receives a note with the reason. The Thread
runs on its own. Each time its turn ends (completed, failed, stopped,
including at its spending limit; a stop by the owner says so), or it is
settled or archived, the Thread
that started it gets a `uam thread:` note: its name and ID, how it ended,
the files it changed when known, and its last reply cut to 600 bytes; a
cut reply names the `uam` tool's `history` op, which reads the started
Thread in any Project. When the started Thread waits for the owner on a
question or permission request (not one yolo mode allows), the note says
what it asks, cut to 300 bytes; when the owner answers (a question uam
itself asks there, such as a form, counts too), the question and the answer
or decision become a line, `"question" → answer`, of the Thread's one
answers note. A started Thread has at most three notes waiting: the newest
question it still waits on (it goes once that question is answered), the
answers note with every answer not delivered yet (at most 8 KiB: past that
the oldest lines go and the note says how many), and one end note (a newer
one replaces it). At most 15 notes wait for a Thread, the three of each of
the five Threads it may have active; only notes of Threads settled or
archived before delivery can push one out, and then a waiting note goes
first, then an answers note of a Thread whose end note waits (that end
note then says how many answers were left out), then an end note that
wakes nothing, then any end note: the owner's answers outlast other
Threads' end notes. Notes an
older version saved, one for each question, are merged into this shape
when uam starts. The agent gets the notes with its next tool call, or as its next turn starts
when it is idle. A call with `wake: true` (stored with the started Thread)
also starts that turn: when an end note of the started Thread waits and the
Thread that started it is not running, or once its running turn ends, uam
queues a prompt there from uam (not the owner), behind the owner's queued
prompts, that the note comes with; it is dropped if an earlier turn took
the note first. Question and answer notes never wake it, and neither does a
started Thread you stopped: its "stopped by the owner" note waits for the
creator's next tool call or turn, and replaces an end note of that Thread
that had not woken the creator yet. A completed, failed, settled or archived
Thread still wakes it.
When **Report child Threads' checks and merge conflicts** (`handoff_evidence`,
off by default, in Settings → Threads → Conversation) is on, each end note
also carries a short, capped block marked as data rather than instructions:
the child's outcome line, its failed and unverified checks (and any unverified
claims in its final reply), how many commits its branch is ahead of the
creator's branch, and—for a child on its own worktree branch—a read-only
`git merge-tree --write-tree --name-only` check showing either `clean` or the
conflicting files (leaving every work tree untouched). When several ended
children of the same creator have unmerged branches, the block adds a
suggested merge order, clean merges first and fewest changed files first. If
either branch is unknown, the folder is not a git repository, or git is older
than 2.38, the note reports `merge check unavailable` and still wakes the
creator. While the switch is off, end notes are unchanged.
The creator's conversation shows one card for each Thread it started, after
the turn that started it, updated in place: the Thread's name (it opens the
Thread), its state (Working, Waiting for you, or how it ended: Completed,
Stopped by you, Stopped, Failed, Interrupted, Settled, Archived), the
question it waits on with **Answer** (it opens the Thread), "N questions
answered", "Last turn …" while it works or waits, "N files changed", and
"N events". The events are a timeline with clock times: Started by this
Thread, each question with "you answered …", each turn end, "You sent it a
message", the time between events from five minutes up, and the question
that waits. Above seven events it shows the first and the last six behind
"Show all"; uam keeps the first and the newest 19 events of a Thread and
the cards of the last 10 Threads. The events are open while the Thread
waits for you and folded otherwise; they fold again when the Thread ends,
also if you had unfolded them. "Show all" moves the keyboard focus to the
first event it reveals. The state is the Thread's own while this instance
lists it: Settled or Archived by its stage (archiving a settled Thread
shows on the card; the creator gets no second note), else its state, so it
is Working again when a message from its creator, a command or a wake
starts a turn in it, and Waiting for you while any question waits;
otherwise it comes from the events. A turn ends on the card only when one
ran: a message the Thread did not take (the provider refused to reopen its
conversation, the send failed) leaves no end, no "You sent it a message"
and no note. A count of changed files that arrives after the turn's end
updates that end while it is the card's newest event. A question that ended unanswered (the turn was stopped, the
conversation closed) shows "expired" and no longer counts as waiting. On a
browser that does not keep the reading position when content above it
changes height (iPhone and iPad), a card above the view changes, its name
included, when it scrolls into view. The notes themselves are for the agent
and are not drawn as lines while the Thread's card is on the page; a Thread
started before this version, one past the 10 kept cards, or one whose starting
call is not in the loaded part of the conversation has no card and keeps its notes
as one-line uam notices linking the Thread (an end note without its reply).
The turn uam starts shows as a caption, "UAM woke this Thread: <Thread>
finished" (or "was settled", "was archived"; "a thread it started was not
created" when the start failed) with its time, not as your
message, and has no Edit; it names every Thread whose note the turn
delivered, also one that ended while the turn was starting, and a branch
made through a wake turn keeps the caption. A wake turn from before this
version still shows its prompt. Pending notes survive restart. A child interrupted by restart leaves one end note. A creator with a wake note can resume after startup, behind any owner prompts held in its paused queue. A creator the owner stopped is not woken, and a turn that is being stopped there does not take its notes: they are kept and come with the owner's next message. A creator stopped at a limit (a routine's time limit, a spending limit, autopilot's credit limit), by a remote command or by an MCP server is not woken either. One whose turn ended as Stopped with no such reason, as after a second stall, is woken. Settled and archived creators receive no further notes. The new Thread's header opens its trail with
the Thread that started it (a link back to it), and
the API lists that Thread as `spawned_by`, which survives restarts. A Thread
started this way does not get the tool itself. An agent can start a new
Thread only while fewer than 5 Threads it started are Active: settling,
archiving or deleting one frees its place, and a call past the limit is
refused without a card. The limit is on what an agent starts: the owner
reopening or unarchiving one is the owner's choice and is not refused.
Only an Active Thread can call the tool.

## Messages between Threads

**Messages between Threads** (off by default; Settings → Conversation →
Threads can message each other): a Thread gets the `uam_send` tool
(`{id, message, reply_to?}`, a message up to 16 KiB with no control
characters other than newlines and tabs) when its conversation opens with
the switch on; a call while it is off is refused. The call returns at once.
The message waits in the other Thread's queue, behind the owner's prompts,
and starts a turn there with a `[uam] Message from thread ...` line naming the sender,
then the message with each line quoted after `> ` so it cannot pass for
that line; when that turn completes, its last main-agent reply goes back the same way
into the sender's queue (`[uam] Reply from thread ...`). A turn a reply
starts is not answered again. Both turns' user messages show who sent them.
If the receiver is waiting for a background subagent, the reply waits for
its result. Starting a separate prompt interrupts that pending reply.
New peer messages wait in the queue. A requested reply can join the running
turn when the owner's Send default is steer, the receiver is working, no
owner prompts are queued and no foreground shell is running. A paused
queue or a reached budget holds delivery. The owner's Send now on a queued peer
entry (`POST /api/sessions/{id}/queue/{request_id}/steer`, 204; 409 with
no running turn) does the same. A steered reply is answered at once. A
steered message cannot take the turn's final reply, which belongs to
someone else: its `[uam] Message <id> ... steered into your current turn`
line asks the agent to answer with `uam_send` `reply_to: <message id>`
before the turn ends. It shows as working ("steered into a running turn;
waiting for a uam_send reply"); the first `reply_to` sends the reply,
without a hold or limit check since the message reserved it, and a turn
or conversation that ends first stops it ("the turn ended without a
uam_send reply").
The owner decides per pair of Threads: the first message of a pair is held
until the owner allows or denies it (on either Thread, which shows it as
needing the owner), and a pair where either Thread runs unattended (Allow all,
Assisted, autopilot, or an unknown mode) must be linked when allowed; a
Thread that turns unattended later gets nothing from an unlinked pair. Every
message and reply is checked again as its turn is about to start, under the
same lock as the owner's decisions: the switch must be on, the pair allowed,
both Threads active, and linked if either is unattended; a Deny, Reset,
mode change or switch-off that came first stops it (it fails with the
reason, nothing is sent), one after finds it sent. One allowance covers 6
deliveries, a message and its reply each counting one, unless the owner
picks another even number from 2 to 40 on Allow (`limit` beside `link`)
or changes it while the pair is allowed (`POST
/api/message-pairs/{id}/limit {limit}`); the next message past it is held
for the owner to allow more. A message counts against the allowance
it was sent under: one an earlier allowance covered gives nothing back to
the next when it ends without a reply. The `uam` tool's `tasks` rows show
each pair's last message, its status and reason. Turning the switch on
reaches an open conversation only after it reopens. The receiving
Thread's spending limit, not the sender's, applies to the turn a message
starts; the pair's approval is the control on moving work between
Threads. Choose **Unlink** in either Thread's Linked threads reader to end
its allowance. Either Thread's main agent can also call `uam` op `unlink`
with the other Thread's ID. If that Thread's message started the agent's
current turn, its final reply still goes back under the original allowance.
Other held messages, queued deliveries and outstanding replies end with a
reason. Both transcripts keep their turns. The next message needs fresh
approval, and Allow applies to the message shown on the card.
**Ended** shows outcomes across restarts within the pair's 20 most recent
messages. Once newer messages displace the ended exchange, its row disappears.
Reset forgets an ended pair. At the 32-pair limit, starting a new pair
forgets the least recently updated ended pair. If a pair is allowed again,
settling or archiving either Thread removes the pair and its ended history.
Deny holds until the owner resets the pair. Settling or archiving either Thread ends an active
allowance and keeps denials and ended pairs. Deleting a Thread drops its pairs. A
message of that pair still held, queued or being answered then ends as
not delivered, with the reason (`"<Thread>" was settled` or archived), and
no agent is sent anything: both Threads show it as "Message to <Thread> ·
Not delivered: ..." ("from" on the receiver), each keeping its newest 20
across restarts, and the `uam` tool's `tasks` rows show it as the pair's
last message until a new message between the two Threads replaces it. A
message whose turn is stopped or fails, or that the owner removes from the
queue, gets no reply and no turn saying so; its status shows on the pair.
Messages and replies use the receiving Thread's current model settings and
never set its last submission. A restart keeps held messages and the
owner's decisions; a message that was queued or being answered is marked
interrupted and never sent again. uam keeps at most 32 pairs and the
newest 20 messages of each, and refuses a send when the other Thread is not
active, is at its spending limit, has a full queue, already runs or queues
3 of the sender's messages, or 32 messages wait across uam.

## Subagents

Subagents run in the background. UAM starts each one that way, whatever
mode the agent asked for, so the agent's turn does not wait for it: the
agent goes on with other work, or says what is running and ends its turn.
The Thread reads Working while a subagent runs, and it takes your next
message in that time: the agent answers it in a turn of its own, and the
subagents go on. When a subagent finishes, Copilot wakes the agent with the
result and the agent replies in a new turn that no message of yours
started; a subagent that finishes while a turn runs is read in that turn.
A subagent you stop wakes nobody: with nothing else running, the Thread
reads Finished.
An agent that asks to wait for a running subagent gets what the subagent
has so far and a note that it will be woken, since Copilot delivers no
message to an agent that waits that way. Only the Thread's own agent is
treated so: what a subagent starts or waits for is left as it asked.
Another Thread that started this one, or that waits for its answer to a
message, hears from it when its subagents have ended, not at the end of the
turn that started them. A queued message is sent when the turn ends, while
the subagents still run.

When the agent delegates work to a subagent, the reply that
started it gets a chip on its turn line ("3 subagents · 1.2M tokens · 2
done · 1 running") that opens the reply's subagents as one-line rows: state,
name, duration and tokens, a failed one with its error under it. A new
subagent gets a short name of up to 4 words from its prompt by one Utility call
(`subagent-label` in the Utility log; the first 2 KB of the prompt, kept in
memory only); the row shows it with the agent's own name after it, saved
with the Thread (`subagent_labels`). Without a Utility model, past the
day's limit, or with an answer that is not 1–4 words of letters, digits,
hyphens, apostrophes, and the underscores and dots of code names
(`uam_send`, `.env`) in sentence case (32 characters at most), the
agent's own name stays. A subagent
that another subagent spawned sits indented under it. While subagents run,
the same rows sit at the foot of the conversation with the total tokens.
Tokens are what Copilot reports for the subagent, shown as K, M or B; while it runs the count grows, and when it ends Copilot's
total replaces it. Clicking a row opens the subagent in the conversation
pane, in the Thread's place, read like a Thread: what it was asked (and by
whom), its replies and tool calls, live while it runs, and at the end its
result as returned to the Thread (or its error). The header shows the trail
"Thread › spawning subagents › subagent", every level a link (the Thread one
scrolls back to where it was spawned), its type (Copilot's agent name, such
as explore, task or general-purpose, when reported) and time, and Stop while
it runs; its colour follows the subagent's state. The strip above the
message box keeps the Thread's subagents, as in the Thread: its list
switches to another one; the Thread's todo list is not shown there. The message box stays,
read-only: subagents take no messages, its model and effort show the
subagent's own, locked, and Tools shows its tokens, tool calls, time and
runs. Its address is the Thread's with `&agent=<id>` (`#task=<id>&agent=<id>`),
so a reload or a shared link opens it; Back, Esc or ← return to the Thread.
The strip's subagents button lists the subagents
grouped by the message that started their reply, with filters by state. It
opens with focus on the first row, and the arrow keys move between rows. A
row there opens a reader beside the list with the subagent's state, time,
tokens and its whole result or error; where the window is too narrow for it
to sit beside the list, it replaces the list inside the sheet, with a Back
button. **Open as conversation** shows it in the conversation pane. Esc (or
Back) closes the reader and returns to the row. A
running subagent waiting on you reads "Needs permission: <tool>" or "Needs
answer" instead of its current step. The
list holds the newest 200 subagents; when Copilot's record has older ones,
the count reads "200+" and the list ends with "Show older subagents", which
loads the next 100 from the record. Nothing older is read until you click.
Prose and paths wrap to fit; wide tables and code blocks
scroll within their own regions. Subagent output never
appears in the Thread's own conversation. Its model and effort are shown
when Copilot reports them; they are not guessed from the parent Thread. The
API lists its kind as `type` (from Copilot's `subagent.started`
`agentName`, else `agentType`), left out when Copilot reports none.
A finished subagent's line is the first line of its own result, as
Copilot reported it; nothing rewrites it. A subagent is "Idle" when it has finished and the main
agent may still resume it. The web interface sends no messages to a
subagent.

## Background tasks

A chip in the composer's toolbar counts the Thread's
running provider shells, "1 shell" ("1" on a phone; once none runs, it shows its glyph alone while
the finished ones stay listed); click it to see each shell's status and command
and to stop one. **Output** on a row opens what that command has printed in
the command output panel: the first 8 KB at once, **Load more** for the
next or **Jump to latest** to skip to the newest 8 KB (the panel then says
earlier output was skipped), and once you have caught up with a running
command, what it prints next (read every two seconds while the panel is
open). A finished command
stays readable while the CLI keeps its output; when it does not, the panel
says so in one line. A shell the agent holds attached has no **Output**:
the CLI keeps no output to read for it.
Stopping one shell does not stop the foreground turn.
Stop requested means the provider accepted cancellation; the list waits for
a reported terminal state. Unknown or read-only tasks cannot be stopped.
A shell Copilot refused to stop keeps its row, says so, and is no longer
counted as running (see Stop turn).
When the list cannot be read, UAM reads it again every 15 seconds; until
it can, a UAM restart waits for the Thread as for a running task.
A running subagent's Stop sits in its peek and its transcript.

## Charts

Ask a Thread a data question ("chart commits per day this
month") and its agent can answer with a chart through the `uam_chart`
tool: a line or bar chart of up to 500 rows and 4 series, drawn in your
browser with Apache ECharts. The agent passes the rows; the tool takes no
command, in any mode. The agent computes the rows with its own shell tool,
where the permission policy, the git guard and the scope checks apply,
and gets back only a summary. The chart shows as a card in the
conversation with **Table** (the rows), **Copy CSV** and **Pin to
project**, and a footer saying where the rows came from and when. The rows are
kept with the Thread, so the card survives a reload and a restart, and goes
when the Thread is deleted. A chart fills the width of the conversation and
keeps its text at the same size at any width. Each series has a fixed
colour: several series take blue, orange, green and purple in order, and a
chart of one series takes the colour its name picks, so the same measure
keeps its colour across charts and refreshes. When a chart's card cannot
be read, it says "Could not load this chart" with the reason and a
**Retry** that reads that chart again.
**Table** uses the same full-width sorting and filtering controls. **Chart**
returns to the drawing; table filters do not change the chart. Only the selected
view is mounted. Heatmaps with a single series of Cartesian category/value
tuples or calendar date/value pairs also offer Table. Advanced charts using one
explicit, column-oriented dataset with scalar rows expose that source as a table.
Other or ambiguous specifications retain **Data**, the saved JSON, and advanced
charts keep **Copy JSON**. Switching views uses the already fetched chart data.
The tool tells the agent to explain the result without repeating a Markdown
table, but UAM does not remove model-written tables from the transcript.
A chart pins as a snapshot of its rows and never refreshes. Only a chart
an earlier uam drew from a command still has one: **Pin to project** then
shows the command a refresh will run, and your pin is your approval of it.
The agent's `pin_chart` always pins a snapshot, and so does any pin stored
before uam recorded who pinned it: those keep their last rows and never run
their command. To get Refresh back on such a pin, first check that its
chart still exists in its Thread: unpinning deletes the pin's saved rows,
so if the Thread or its chart is gone, keep the snapshot. Otherwise unpin
it, reload the chart in its Thread so it offers **Pin to project** again,
and pin it. A Project keeps up to 12 pinned charts.
Once it has any, the Thread header shows **Charts** with their count (on a
phone, in the thread's actions menu); it opens a panel beside the
conversation with each chart's latest value, a small chart (click it for
a larger one), when it was refreshed, **Refresh** and unpin (×).
On a chart you pinned with a command, Refresh runs it again in the Project
folder and redraws, with no agent and no model call; it works at most once
a minute per chart. Other pins show **Snapshot** instead of Refresh. Opening the panel runs nothing. A failed refresh keeps
the last rows and shows why.
Conversation charts have one **Chart tools** button in the header. Tap,
click or hover to open Table/Data, Copy, Pin, and available zoom/reset controls.
Range handles live in this menu too, with the selected category/date endpoints;
saved chart sliders no longer add a control bar beneath the drawing.
Full charts support zooming and panning. Hold Ctrl while scrolling to zoom,
or use the zoom buttons in Chart tools. Plain scrolling moves the conversation;
tables and chart data pass scrolling to it at their edges. Series can be toggled
through the legend. Small pinned previews keep their compact view.
A chart of plain axes (lines, bars, scatter) is laid out by its card, whatever
margins the agent wrote: the title takes a band at the top, the legend one row
above or below that pages when it is long (two entries a page on a phone), and
the plot fills the rest with its labels and axis names inside it, so nothing
falls off the card at any width. Charts with two grids, a side legend or a
drawing of their own keep the layout they were given.
For other chart families, `uam_chart` accepts `kind: "echarts"` with an
`options` JSON object. This supports pie/donut, scatter, radar, heatmap, candlestick,
boxplot, tree, treemap, sunburst, Sankey, graph, chord, funnel, gauge,
parallel, pictorial bar, theme river, effect scatter and lines, alongside
line and bar. These charts offer **Data** to inspect the saved specification and
**Copy JSON** to copy it. Pinning and refresh work as above.
The same saved specification, data and viewport size produce the same
initial drawing: animation and random layouts are disabled. Interactions
change the view, not the saved data. Options are bounded JSON, with no
executable callbacks, external assets, custom series or geographic maps.
Repeated pictorial symbols need an explicit integer `symbolRepeat` from
0 to 1000; automatic repetition is unavailable. `splitNumber` uses the
same limit. Sankey `layoutIterations` defaults to 32 and accepts 0 to 128.

## Forms

When an agent needs several answers at once, or wants you to
pick what happens next, it can show a form through the `uam_form` tool:
a title, an optional plain-text note, up to 8 fields (a line or a text
box, one or several of a few options, a checkbox) and 1 to 4 buttons. A
form with no fields is a row of buttons. It appears as a card in the
conversation, like a question with several parts, and the agent waits
until you answer: the button you press and every field go back to it in
one answer, and Dismiss tells it you closed the form without answering.
A required field left empty says so under itself when you press a button.
Everything on the form is plain text: uam shows no Markdown, links or
images from it. uam checks the form before showing it (counts, lengths,
kinds, names and options) and refuses one that does not fit, telling the
agent why. Stop, a rewind or a restart withdraws a waiting form, as it
does a question. Once answered, the conversation shows the form's title
with the button and the values you chose.

## Cards (uam_surface)

An agent can draw a live card in the
conversation, such as a build board or a review queue, through the
`uam_surface` tool, and keep updating it while it works. The tool takes
A2UI v1.0 messages (`createSurface`, `updateComponents`,
`updateDataModel`, `deleteSurface`) over uam's catalog
`urn:uam:catalog:v1`: the 18 A2UI basic components (text, icons, layout,
tabs, a dialog, buttons and inputs, images, video and audio) plus a status
and a progress bar, drawn with uam's own components. It returns at once;
the agent does not wait. uam checks every call (components, properties,
bindings, references, sizes: 32 KiB a call, 200 components, 2,000 shown
components and 64 KiB of data 32 levels deep a card, 8 cards a Thread,
deleted ones included) and refuses one that does not fit, telling
the agent where and why. A deleted card's id is not reused in its Thread. Images, video and audio are files in the
Thread's folder, served by the raw file route, never web addresses. What
you type into a card's inputs stays on the card; pressing one of its
buttons queues a one-line message to the agent, `[uam_surface action]`
and the action as JSON with the button's text and the card's title,
which the conversation shows as a short chip. Once the Thread takes the
press, uam writes the values it sent from the card's inputs back into the
card's data model at their paths, without a new card version, so the card
still shows them after a reload and the next press is taken as it is; a
card the agent changed meanwhile keeps the agent's values.
Cards are kept in uam's store beside `sessions.json`, never in the
project: one `surfaces.json` in the Thread's upload folder, owner-only and
written atomically, so they survive a restart and go when the Thread is
deleted. uam checks the file as it checks a call whenever it reads it, and
refuses one it cannot read or that fails a check (logged, the file kept
as it is). A card the agent deleted shows
as a short "removed by the agent" line. `GET
/api/sessions/{id}/surface?call={call}` returns the card a call created
(`deleted: true` once the agent removed it; 404 for a call that only
updated one), the `surface` event says which card changed, and `POST
/api/sessions/{id}/surface/action` with `{surface_id, name,
source_component_id, context, base_path, request_id, version}` sends a
press (202). `version` is the card version the page shows and is
required; if the card has changed since, the press is refused with 409
(`the card changed; review it and press again`) and nothing is queued,
so the button text and title in the message are always the ones the
owner saw. A repeated `request_id` queues nothing new while the Thread
still remembers it: the guard covers the Thread's last 64 prompts. A
press is refused unless that card has a Button with that action, and the
context only fills the keys the action names.

## Published pages

`uam_publish` publishes a folder with `index.html` at
its top, or one file, of the Thread's folder as a page you open from uam.
uam copies an immutable snapshot of it into the Thread's own data beside
its charts, leaving out `.git`, `node_modules`, `.env` files, symbolic
links, hard-linked and special files, at most 500 files and folders, 32
deep, and 25 MiB; a path inside an excluded folder or through a link is
refused. Publishing again with the same title
(or the id the agent was given) adds a version; an artifact keeps its last
10 versions and a Thread at most 20 artifacts. The call shows a card in the
conversation with the title, its version, **Open** (the page in the file
preview), **Open version N** when a newer one exists and **Versions**.
Once the Thread has any, the Thread header shows **Pages** with their count
(on a phone, in the thread's actions menu); it opens a panel beside the
conversation listing each page's versions, newest first, to open in the
preview or a new tab, or delete (one version, or the page). A version's
page is served from its snapshot only: the key in its address opens that
version's files and nothing else. `/api/sessions/<id>/artifacts/<artifact>/`
always opens the latest version, `…/v/<n>/` that version; a deleted
version's number is never reused. Pages run in the same opaque-origin
sandbox as the file preview (see [[guide/conversation#File previews]]), and load scripts, styles,
images and fonts only from uam itself, never from other hosts. Because
that origin is opaque, a publish bundles each HTML file's module scripts
(`src` or inline, with their relative JavaScript, TypeScript, JSX, JSON and
CSS imports) into one classic `<name>.uam-bundle.js` (and
`.uam-bundle.css`) beside it with esbuild, and rewrites the page to load
it; a linked style sheet that names fonts gets a copy with them inlined
as `data:` URLs (up to 2 MiB each). Relative URLs in a style sheet resolve
from its own folder. A bundle holds only the snapshot's own
files: imports of packages, of files outside the folder, of other file
types and with a computed path (`import('./' + name + '.js')`) leave that
page as it was, and the tool result names it and why.
The original files stay in the snapshot, the page as
`<name>.uam-original.html`; bundles count toward its caps, and bundling
reads at most 16 MiB and stops after 20 s. `fetch` of its own files,
`localStorage` and root-relative `/` paths still do not work. A branch
copies its source's pages. The
pages go when the Thread is deleted.

## Routines

Recurring work in a Project, such as "every weekday at
09:00, check the dependencies for updates" or "every 6 hours, run the
flaky tests and report failures". **Routines** (the clock) in the
sidebar header and on the collapsed rail opens every Project's routines,
each Project's under its name with its own **New routine**, `#routines`
in the URL (`#routines=all` works too); pressing it again closes the
view. The header's Project filter narrows the list to one Project,
`#routines=<project id>`; the clock beside a Project in the sidebar's
Project filter and Edit project → Routines open that filtered view. The
view covers the Thread pane like Settings, and a `#routines` link opened
while the page is open shows it. With no routines yet it says what a
routine is and offers New routine, which asks for the Project when there
are several. `GET /api/routines` lists every Project's routines, oldest
first. Each routine has a name, the first message its runs send, a
model (New thread's model unless you choose one), a schedule, a mode,
two limits and an optional budget. A schedule is every day at a time, every weekday
(Monday to Friday) at a time, every 1 to 24 hours, or once a week on a
day at a time, in the local time of the host the service runs on; with
**Event triggers for routines** on, it can be a repository event instead
(see [[#Event routines]]). Nobody
watches a run, so a new routine is **Allow all**: every permission
request is allowed. **Safe** makes each permission request wait for you,
and the Thread shows as Needs permission. The form explains the chosen
mode and, for Allow all, that the agent acts without asking while nobody
is watching. **Autopilot** is a switch of its own beside the mode, off
for a new routine: off, a run is one turn and ends when the agent first
stops; on, the run's Thread turns autopilot on (as `/autopilot on` does)
before its first message, so it keeps working until the agent calls
`task_complete` or the time limit stops it, and the form says "High
risk" with what that means. Autopilot is each routine's own choice,
with either mode, and does not depend on Settings → Conversation →
Autopilot, which is about your own Threads: a routine with Autopilot on
runs with it while that setting is off. A run whose autopilot cannot be
turned on is recorded as Failed with the reason and sends no message: it
never runs as one ordinary turn instead. Its Thread stays, linked from
the run. After a run, a message you send in its Thread is yours: with
the setting off it leaves autopilot first. A routine keeps the mode and
the Autopilot choice it was saved with, through an edit too, and each
card shows both. The API takes `mode` (`safe` or `yolo`) and
`autopilot`; a create that leaves them out is Allow all without
autopilot, and an edit that leaves one out keeps it. **Runs in** is
New thread's place choice, for every
run: **Project folder** (the run works in the Project folder, on the
branch it is on then; a routine saved before the choice existed runs
there) or **New worktree** (each run gets its own new worktree and
branch (with the branch prefix), named from the run's Thread, started from the source
branch chosen beside it, or without one as a new Thread's worktree is,
and removed when its Thread settles like any Thread's worktree). The
Project folder's other choices, a new branch there or a switch to
another branch, are not offered: a run nobody watches never switches the
folder the Project's other Threads share. In a Project where no worktree
can be made (no Git, no commit yet, see
[[guide/git-and-gitlab#Branches and worktrees]]) the choice is not shown
and a run works in the Project folder. In No Project
([[guide/threads#Projects]]) each run gets a new folder of its own, and a
worktree place is refused. A run whose worktree cannot be made (the
source branch is gone, or the folder is no longer a repository) is
recorded as Failed with the reason and starts no Thread; it never moves
to the Project folder. While 10 worktrees of a routine's earlier runs are
still on disk, settled Threads' leftover ones included, a firing or Run
now is skipped with a reason that says so: settle those Threads, or
remove the worktrees in Settings → Projects & worktrees. UAM removes
nothing to make room. Each card says where its routine runs. The API
takes `place` (`{"mode": "current"}`, or `{"mode": "worktree", "base":
"<branch>"}` with `base` optional) and lists it only for a worktree.
**Daily run limit** (1 to 100, default 24) counts every run
that started, or tried to start, a Thread since local midnight, Run now
included; a firing past it is skipped. **Stop a run after** (1 to 720
minutes, default 30) cancels the turn still running then, a turn waiting
for your answer included; Stop also turns autopilot off, so an autopilot
run that never finishes ends there as Stopped at the time limit. Its Thread
then reads "Stopped: time limit" in its header and status line, and
"Stopped at the routine's time limit (N min)" in the sidebar and as its
state's detail (`state_detail`), not "You stopped it", which only a Stop
of yours shows. **Budget for each run** (AI credits; empty is no limit)
starts every run's Thread with that budget, as if you had set it in
Tools → Usage before its first message: at it the Thread wraps up with a
handoff and takes no more messages. Each card names the budget. The API
takes `budget` (`{"credits", "quota_percent"}`, as a Thread's) and lists
it when set: an edit changes the limits it gives, keeps one it leaves out
and removes one given as zero, and the form sends the credits only when
you changed them, so a quota limit set through the API stays. A run with a
quota limit is checked against a reading of the account made within the
last minute, read again when the cached one is older or stale: a run the
account is already past sends no first message and is recorded as Failed,
and a run whose quota cannot be read does not start, with that as its
reason. Each run starts a normal Thread in the Project,
named "<routine name> · <date and time>", with the routine's prompt as
its first message, followed by a `[uam]` line with the previous run's
outcome (its time, how it ended and why, and its Thread's outcome line,
quoted) once the routine has one. It shows in the sidebar and Needs you like any Thread,
begins with "Started by a routine.", and the API lists the routine as
`routine_id`. Like a Thread started by an agent, it does not get
`uam_create_task`. A firing is skipped, with the reason "still running",
while the previous run's Thread is still working, also on a follow-up you
sent it. Each card shows the schedule, the next run, the last run's
outcome with a link to its Thread, and Run now, Pause or Resume, Edit and
Delete (asked first; the run history goes, the Threads stay). Run now fires
at once under the same rules, paused or not, and leaves the next
scheduled run where it was. History lists the newest 100 runs: when,
what fired it (the schedule, Run now, or a firing missed while uam was
stopped), the Thread, and the outcome: Running (Needs permission or Needs answer
while its Thread waits for you), Finished, Failed with the reason, Cancelled (stopped in
the Thread), Stopped at the time limit, or Skipped and why. Routines are
kept in `sessions.json`; the next run survives a restart. Firings missed
while the service was down run once when it starts, not once each, and
a run the stop interrupted is recorded as failed ("service restarted"):
its Thread fails and sends the usual failure notification. That run is not
run again, and the next scheduled run fires on time. Pausing clears the
next run; resuming, or changing the schedule, sets it from then. Removing
the Project removes its routines.

### Event routines

With **Event triggers for routines** on (Settings → Accounts → GitHub
Copilot → Pipelines and reviews, off by default), the routine form's
**When** also offers **When an issue gets a label** (with its **Label**
field), **When a pull request or merge request opens** and **When a
pipeline fails on the default branch**, under the hint "Checked every 5
minutes with gh or glab for this Project's repository." The Project
folder's `origin` determines the host and repository. UAM reads github.com
with `gh` pinned to that repository (`gh
issue list --label`, `gh pr list`, `gh run list --branch <default>
--status failure`). It reads other hosts through the GitLab client that
glab's credentials feed (open issues with the label, open merge
requests, failed pipelines on the default branch), at most 50 a read.
A pull or merge request from a fork is not an event: anyone can open
one, while a branch in the repository needs write access. A failed
GitHub run counts only when a push, a schedule or a manual start began
it, never a pull request or comment run. A label counts only when the
person who added it last has triage access or more on GitHub (Reporter
or more on GitLab); one added otherwise, an issue template's included,
is taken as seen and starts nothing, and a check that fails starts
nothing and is tried again on the next read. Anyone can still write the
issue's title, so on a public repository **Safe** is the safer mode for
such a routine.
Each enabled event routine is read once when it is created, edited to
another event or resumed, which takes what is there as seen and starts
nothing, then every 5 minutes. A new event starts one run, the oldest
first; others wait for the next reads, and none starts while the
routine's previous run is still running. The daily run limit, time
limit, budget and worktree cap apply as for the clock; a firing they
skip still counts its event as seen. The events seen (the newest 500, never dropping one still
listed) are kept with the routine in `sessions.json`, so a restart starts
nothing again. The run's first message adds a `[uam]` line naming the
event (for example "issue #12" with its address), its title quoted as
data. History names the event, linked, where a clock run says "On
schedule", and the card says "checked every 5 minutes". The API takes
the schedule as `{"kind": "issue_label", "label": "bug"}`, `{"kind":
"request_opened"}` or `{"kind": "pipeline_failed"}`, lists the run's
trigger as `event` with `event` (`ref`, `title`, `url`), and refuses an
event schedule while the switch is off. Off, the choices are hidden, a
stored event routine reads nothing and starts nothing, its card says it
is off, and turning the switch on again starts from the events there
then. Run now still runs it once, without an event.

## Failed pipelines

With **Send failed pipelines back to the Thread** on (Settings →
Accounts → GitHub Copilot → Pipelines and reviews, off by default), a
Thread whose pushed branch fails its pipeline gets the failure back as a
new turn that UAM sends by itself: the failed jobs' names and the end of
their logs (at most 3 jobs, about 6 KB each, credentials and control
characters removed), quoted as data with the instruction to find the
cause, fix it and push the fix to the branch, or to say so and stop when
the branch is not the cause. UAM checks GitHub Actions on `origin` every
minute for the commit the branch's upstream points at (`gh run list
--branch <b> --commit <sha>`, then `gh run view --json jobs` and `gh run
view --log-failed`), once every run of that commit has finished, on
github.com only, and only when the Thread's HEAD is that commit (the
Thread pushed it) and the branch is not origin's default branch (main
when origin does not name one); a commit with no runs is asked about
again only every 10 minutes; GitLab pipelines come from the pipeline monitor
([[guide/git-and-gitlab#GitLab links and pipelines]]), which already
reads them: only the pipeline of a commit UAM made for the Thread is sent,
not one of a branch HEAD the monitor follows, and not one that failed only
on its runners.
Each failed pipeline is sent once, kept with the Thread across a restart.
UAM sends at most 2 rounds before your next message, which starts the
count again, and none while the Thread is working, waiting, stopped by
you (until your next message), settled or archived, at its budget, or
has your messages queued. A Project folder shared by several Threads
sends its failures to the one most recently active. Stop cancels a round
like any turn. The round shows in the conversation as a process note,
not as your message: "Pipeline #4182 failed on uam/fix-drain · test-race
· UAM sent the failing log back (1 of 2) · Show log", where Show log
reveals what was sent. The API lists the round on the turn's timing as
`ci` (`pipeline`, `url`, `branch`, `jobs`, `round`, `of`), and the
setting as `ci_fix_loop`. Off, nothing is read with `gh` and nothing is
sent.

## Review comments and merging

Two more switches sit beside it, both off by default. Each Thread is
read every 2 minutes, once per folder, while it is idle: not working,
waiting, stopped by you, settled or archived, at its budget, or holding
your queued messages. A branch with no open pull or merge request is not
read again for 10 minutes. GitHub is read with `gh` (`gh pr list
--repo <owner/name> --head <branch>`, the review threads and latest
reviews through `gh api graphql`, `gh pr view --json mergeStateStatus`),
every call pinned to origin's repository; GitLab through the GitLab
client that glab's credentials feed (the merge request of the source
branch, its discussions, the signed-in user, the commenters' project
access). Only a request from the repository itself counts: a fork's pull
or merge request with the same branch name is never read or merged.

- **Send review comments back to the Thread** sends the comments of
  unresolved review threads that UAM has not sent before as a new turn,
  each with its author, file and line, quoted as data, at most 20 a
  round, about 1.5 KB each and 16 KB in all; the rest go in a later
  round. Only comments of people with write access count: on GitHub an
  owner, member or collaborator whose role on the repository is write,
  maintain or admin, on GitLab a member with Developer access or more
  (when that cannot be read, the round waits). Anyone else's comments,
  read-only members and bots without that access among them, are never
  sent; on a public repository anyone can comment. A writer's Request
  changes review is sent too, its summary like a comment. Your own
  comments (the account gh or glab reads as) and resolved threads are
  left out. Review rounds count with the failed-pipeline rounds: at most
  2 before your next message. Sent comments are
  kept with the Thread across a restart, so none is sent twice. The
  round shows as a process note: "pull request #12 · 2 new review
  comments · UAM sent them back · Show comments".
- **Merge when green** squash-merges the request once it is mergeable
  with every required check passed (GitHub's `CLEAN` merge state;
  GitLab's `mergeable` status with a successful head pipeline), no review
  thread is unresolved, no writer's latest review requests changes,
  it is not a draft, it merges into origin's default branch, and the
  Thread is idle with the request's head checked out. It runs `gh pr
  merge <n> --repo <owner/name> --squash --match-head-commit <sha>` or
  `glab mr merge <iid> --repo <host/path> --squash --sha <sha> --auto-merge --yes`,
  never forced, never as an admin, never past a branch rule, and once per head commit, kept across a restart. The
  conversation gets a note line, "uam merged pull request #12 (squash,
  <sha>): its checks passed and no review thread was open.", or why it did
  not merge. If UAM cannot read every page of discussions and latest reviews,
  it defers merging until a later check.

gh and glab run without a shell, with a timeout and bounded output. Where
no session bus runs, they run with `DBUS_SESSION_BUS_ADDRESS=disabled:`
so their keyring lookup cannot leave a `dbus-daemon` behind on every run.
The API lists the settings as `review_feedback` and `merge_when_green`,
and a review round's turn timing as `ci` with `ref` and `comments`.
