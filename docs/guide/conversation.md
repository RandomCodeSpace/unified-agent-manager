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

Topics on this page:
- **Transcript & live turn state**: [[#Conversation]], [[#Status line]], [[#Model or local]], [[#Each turn's todo list]], [[#Side panels]]
- **Rich replies & previews**: [[#Diagrams and code]], [[#Images in replies]], [[#File previews]], [[#Declared files]], [[#Tables]], [[#Images from tools]]
- **Composer & sending**: [[#Composer layout]], [[#File references]], [[#Attachments]], [[#Commands]], [[#Ask aside (`/btw`)]], [[#Prompt delivery]], [[#Messages while a turn runs]], [[#Paused queue]], [[#Suggested reply]]
- **Rewriting, branching & outcomes**: [[#Outcome line]], [[#Branch from here]], [[#Rewind to before this prompt]], [[#Edit and resend]], [[#Run again and Try with another model]], [[#Export as Markdown]], [[#Receipts]], [[#Finish evidence]]

## Conversation

Your messages sit on the right, the agent's on the left,
both rendered as markdown (never as HTML) while they stream; in your
messages a single line break (Shift+Enter) stays a line break. The agent's
reasoning, when the provider reports it, shows inline in grey, three lines
at a time with "Show more"; while it streams you see the latest lines, and
"Thought for 12s" once done. Every tool call is its own line: what ran
(the shell command, URL, file path, search pattern or query), a
mark for running, done or failed, and, in yolo mode, "auto" where UAM
allowed it; a call you allowed or denied yourself says so on the same
line. Click a line for the full input and output. A run of more than eight
calls keeps the first two and the last three and folds the rest behind
"Show N more". Skill loads are not shown or counted in the conversation,
a subagent's included; Tools → Agent lists them (see Agent). When the
agent asks you a question, the conversation shows
it in full while it waits. Once answered it shrinks to one small card: the
question, then "You chose" and the option you picked or "You wrote" and
your text ("Declined" if you declined, "Not answered" if the turn ended
first), also after a reload or restart. Click the card to see the whole
question, every option with yours marked, and your full answer. Several
questions asked together show as one card ("3 questions") that opens the
same way. Copilot's recorded thinking also returns after a restart.
If you scroll up while text arrives, the view stays put
and offers "Jump to bottom". While the agent works, a label above the
composer shows that it is working and for how long, and stays in view as
you scroll; what it is doing shows at the end of the conversation. The
step in progress stays
open there: the thought being streamed, its newest lines in a short box,
or the call that is running, as its line with the newest lines of its
output. When the step finishes it leaves that spot and joins the counts on
the turn's summary line, and the next step takes its place; once the turn
ends only the summary line remains. Questions, permission requests and
subagents appear as before.

## Composer layout

The toolbar groups Model, Tools, Effort/Context and Safe/Allow all.
The Model picker lists your default for new threads first, with a star. When usage is available, compare input and output prices in AI credits per million tokens. “Unknown” means there is no price for that entry.
**Tools** ("Tools" and the context bar with its share, "42%") opens one panel with a tab for
each tool the Thread has: Context (see **Context usage**), Usage (the
Thread's budget first, then six figures: the AI units recorded for the
Thread, the time split, see **Time split**, tokens and code from Copilot's
own usage metrics, with the breakdowns by model, agent, tool and token
type folded under them; on a closed or inactive Thread, whose native
metrics are gone, the tokens come from the time split's `tokens`) and Agent (see **Agent**; shown only when the Project has a
custom agent or the Thread names one). The open panel reads its counts again
whenever the Thread reports new usage or context. The arrow keys move
between tabs and Esc closes it; on a phone it is a bottom sheet, and so is
the Model menu. A Thread with none of them has no Tools button.
Copilot's usage metrics accumulate over the conversation, its subagents
included, and are separate from account usage and from the recorded AI
units. Cache and reasoning counters are reported separately and are not
added to input or output; model API requests differ from user-initiated
requests. An agent's model rows are already included in the model rows,
so do not add the By model and By agent views together.
The changed-file count is on the Changes button in the Thread header.
Where the Thread runs sits under the composer, and nothing else does (no
counts, size, path or disk warning; the sidebar row keeps its unsaved
marks). On a new Thread (see **Branches and worktrees**): a place menu,
**Current branch** or **New worktree**, then a branch menu (type to
filter, arrow keys and Enter to choose; Local and Remote branches with
their last commit's age). In Current branch it switches the Project
folder: **New branch from <branch>** on top, or an existing branch. In
New worktree, **New branch from <branch>** on top makes the worktree's
new branch, and the Local / Remote toggle beside it says whether it
starts from the local branch or origin's copy, fetched first; an
existing branch is checked out in the worktree, and the toggle hides.
The new branch's name shows only once the first message made it. While a Thread in the folder
has not finished, the branch menu says which one ("… is working") and
lists no branch; while changed files are not committed it says how many
and lists only New branch. The choice applies with
the first message. A started Thread in the Project folder shows **Current
branch** and the same branch menu, which switches the folder at once; a
Thread in its own worktree shows the worktree icon and the branch it
started from as plain text (its own branch and the path on hover
or focus; a worktree on an existing branch shows that branch; one whose
base is unknown shows `Worktree <branch>`). When the toolbar
is narrow (side panels open, or a phone), its labels give way in order:
the execution word, the credits, effort and context, then permissions
become glyphs and move into the More menu, and the model's name goes
last. Hover a glyph for its value.
The toolbar wraps on phones, and elsewhere only when even that does not
fit. Once the Thread's prompt cache has expired, a **Compact first**
switch stands in a row above the toolbar (see
[[guide/usage-and-budgets#Compact first]]). Type `$`
at the start of a message to pick a skill; `/` still lists commands and
skills, and `@` references files.

## Status line

The live line above the composer keeps elapsed time in view. Open its details to see reported token counts and generation speed. **Activity** opens the steps behind the turn, including a command already named on the line.

While a Thread works, the line above the message box says
what the agent says it is doing (Copilot derives it from its todo list),
else a calm verb ("Working…" for a turn without a message), and for how
long. A model call Copilot retries adds
"Retrying, attempt 2 · HTTP 429 · rate limited" until the call goes
through; a subagent's retry shows under its row. With a todo list it also
says how far the agents got in one sentence, "3 of 6 done · 1 in progress ·
1 blocked" (a stage with no rows left out, blocked in its warning colour; a
phone reads "3 of 6 · 1 blocked"), and the row the work is at, or, while the turn has not touched the list yet, the same counts
from the last turn; clicking it then opens the list, by sections In
progress, Blocked, To do and Done, with the subagent that wrote each row
when uam could tell. A row opens to show its description (a blocked row's
already stands under its title as the reason), the rows it waits on and
unblocks, and its history, where "added" is when the agent added it. When
rows wait on others the waits are drawn beside the list, a blocked row's in
the warning colour: a row to do with an arrow into it still waits on a row
not done, and one without is ready to start. The list stays on the line while the Thread is idle
(a closed Thread shows the last list uam kept), beside a "3 turns" button
that opens the todo history: every row the turns ever kept, by stage, each
stamped with when its state changed and in which turn, the rows the agents
removed marked as such. Without a list, clicking it jumps to the end of the
conversation. After a stop it says why until the next turn
starts: "Stopped" after your Stop, or "Stopped: time limit" (a routine's),
"Stopped: credit limit" (autopilot's, with the credits used and turns),
"Stopped: remote command" or "Stopped: MCP server". The header says the
same, and the Thread row's tip says "You stopped it" for a Stop uam
recorded as yours, else plain "Stopped". The service
reports the reason as `stop_reason` on the Thread summary (`owner`,
`time_limit`, `credit_limit`, `remote` or `mcp`, absent when there is
none); it is saved with the stopped state
and cleared when the next turn starts. Stop always ends a running turn,
within about 20 seconds: a Thread operation stuck in Copilot does not
hold it, and when Copilot has not ended the turn 10 seconds after Stop,
uam ends it itself. The Thread then reads Stopped (its `state_detail` is
"Copilot did not confirm the stop"), its conversation closes, and the
next message reopens it on the same Copilot CLI. A Copilot CLI that has
exited by then is treated as stopped: every Thread that was running or
waiting on it fails, as when it exits, and the next message starts a new
one. One that is only slow to answer keeps running for the other Threads
until uam's regular check of the CLI finds it gone. A Stop of an
autopilot Thread with no turn running, made while another change to that
Thread is still in progress, is refused with "try Stop again"; a running
autopilot turn that Stop could not switch to interactive at once is
switched as soon as that other change ends, unless a mode was chosen or a
turn started since.

If the main agent goes silent for 3 minutes while waiting for a model
response, with no tool running and nothing waiting on you, uam cancels
the request and retries it on a fresh connection. Subagent activity
doesn't reset the main agent's timer. The turn keeps running, and the
transcript shows "No answer from the model for 180 s; uam retried the
request." The retry and its reply stay in the same turn when you branch
or rewind. A second stall in the same turn ends it as Stopped with
"No answer from the model for 180 s, again
after a retry. Send the message again to retry.", and Settings → GitHub
Copilot then points at **Restart Copilot runtime** (under [[guide/copilot#GitHub Copilot sign-in]]), which gives Copilot new connections. A request stalled inside
a subagent, with none of its tools running, is cancelled after 3 minutes;
the main agent sees it cancelled.
The running turn's intent and
retry come as `turn_activity`, in the Thread snapshot and in `turn_activity`
events; they are live only and never saved. So is the todo list
(`turn_activity.todos`): uam asks the agents, subagents included, to keep
one in Copilot's session `todos` table for work of more than two steps,
reads it when it changes and when the Thread's conversation reopens, and
sends at most 100 rows, each with its description as `note` (at most 300
characters) and Copilot's creation time as `created_at` when it gives one,
with the counts of all: `done`, `total`,
`in_progress`, `pending` and `blocked`, a stage with no rows left out, and
`open`, `in_progress` plus `pending`.

## Model or local

While a Thread's turn runs, the right end of the strip
under the composer says what it waits on now, with a clock since that
began: **Model** and the model's name while a model call is in flight (the
main agent's or a subagent's), **Local · no model** and the tool with its
short argument ("bash go test ./…") while a tool runs and no model call
is in flight, and **Waiting on you** with what is asked ("approve bash",
"answer question", "review plan") while a request waits for you; the first
of these that holds wins, and nothing shows otherwise. A phone shows only
the glyph, a short word (Model, Local or You) and the clock, so the branch
keeps its room. uam reads this from Copilot's events only: an agent's
model call runs from its `assistant.turn_start` to its usage report, its
first tool call, the end of its turn, an abort, its `assistant.idle` or an
error, and a retry keeps it; a `task` call, which runs a subagent, is not
a running tool, as its subagent reports its own. Compaction is a model
call of the Thread's own, in a turn or between turns: from
`session.compaction_start` to `session.compaction_complete`, failed or
not, or to the main agent's abort, error or idle, or to its first progress
in the background (see [[guide/usage-and-budgets#Compacting]]), after which the phase shows the
turn's own work: when the compaction's call ends is not reported until the
turn's end; its start names no
model, so the pill shows **Model · compacting** with the Thread's model.
A subagent still running when the turn ends (one in the background, or a
follow-up) keeps its calls and tools after it: between turns the pill
shows **Model · subagent** with its description, or **Local · subagent**
with its tool, until it completes, fails, is stopped or aborted, the task
list shows it ended, or the conversation closes, exits or is reopened; the
next turn keeps it. A subagent uam never saw start does not outlive the
turn. It comes as `turn_activity.phase` (`kind` `model`, `local` or
`waiting`, `by` `compaction` or, between turns, `subagent`, `since`,
`model`, `tool`, `detail`, and `calls` and `subagents`, the model calls
in flight in any phase, compaction included, and how many are
subagents'). The sidebar's foot has one **Usage and AI** button after
Settings: the allowance left ("96% left" with a short meter), then the
model calls in flight across the service's Threads, their subagents and
Background AI (a count in the accent, or "idle"), and how many Threads run
a tool locally. Its tip says for what ("2 Threads · 1 subagent ·
Background AI idle"). Pressing it opens Usage, whose **Now** section names
each Thread at work (model, subagents or a local tool) as a link that opens
it, and the Background AI calls; "Nothing running" while idle. The collapsed
rail stacks the same.
The snapshot's `model_calls` and the `model_calls` event carry `threads`
(Threads whose main agent has a call in flight, compaction included),
`subagents` (subagent calls, a turn's and those after it; a Thread whose
subagent alone calls the model is not counted under `threads`),
`background` and `local` (Threads running a tool with no call in flight,
a subagent's between turns included), and the Thread IDs behind them,
sorted, at most 50 each: `model_threads`, `subagent_threads` and
`local_threads`, with `busy`, those Threads counted once each. They come a
few times a second at most. Both are live only, never saved.

## Each turn's todo list

A turn that changed the list keeps it as it
left it. Its last reply's outcome bar shows "Todo" and a block per stage
(✓ 4 done, ◉ 1 in progress, ⊘ 1 blocked, ○ 1 to do; the turn has ended,
so "in progress" keeps its glyph without the accent); clicking it opens
that list by the same
sections as the live one: the rows the turn changed and the rows still
open, at most 50. The end of a turn waits up to a second for Copilot's last
change to the list to be read. The counts are saved with the turn's timing
(`turn_timings[].todo`, as above), the rows in `turn-todos.jsonl` beside the
Thread's attachments, which is deleted with the Thread. Counts saved before uam
split `in_progress` from `pending` carry `open` alone, and the bar then
shows "1 open".
`GET /api/sessions/{id}/turns/{timing_id}/todos` returns them, also for a
settled or archived Thread, or 404 when none were kept.
`GET /api/sessions/{id}/todos/history` returns the last record of every
held turn, in order, and `live`: the open conversation's list or, when
none is open, the last list uam wrote to `todos.json` beside the records
at a turn's end (null when there is none).

## Diagrams and code

A fenced ` ```mermaid ` block in a reply renders as
a diagram once its fence has closed, with a Mermaid / Code toggle and Copy
code in its header; clicking the diagram opens it as large as the window
allows. A flowchart (`flowchart` or `graph`) of up to 60 nodes opens in
the **React Flow** view instead, with React Flow / Mermaid / Code in the
header: the page draws it with its own boxes and colours, laid out by ELK,
so it can be panned and zoomed with a mouse, clicking a node lights its
links, and a node can be dragged (its links follow; **Reset layout** among
the zoom buttons puts every node back; nothing is saved). Shapes fold into
four kinds (step, store, decision, start/end); Mermaid styles and classes
show only in the Mermaid view. In a Thread, a
flowchart the page cannot read, and a state, class, ER, mindmap, block,
architecture, requirement or C4 diagram, opens in React Flow too: the
Utility model (the Thread's model when none is set) turns the diagram into
a graph as soon as the block shows, logged as `diagram-graph`; a node's
further lines there (an entity's columns, a class's members) show under
its name, quieter. The answer
is checked, then kept per source until the service restarts; one that
fails falls back to the Mermaid view with a note, and the React Flow tab
tries again. Outside a Thread such a diagram opens in Mermaid, as does
every other diagram type.
A block Mermaid cannot parse shows the code with a note that says where
and what is wrong. Code blocks with a language are
highlighted (Go, TypeScript, JavaScript, shell, JSON, YAML, Python, Rust,
SQL, HTML/XML, CSS, Markdown, Dockerfile, Makefile, INI/TOML, diff).
A ` ```csv ` or ` ```tsv ` block with a header row, and a ` ```json `
block that is an array of two or more flat objects with the same keys,
shows as a sortable table like a Markdown table, with **Show CSV** /
**Show JSON** for the block as written. Data that does not parse, has
rows of different lengths or is over 100,000 characters stays a code block.
Diagrams render in the browser inside a sandboxed frame that cannot read
your session or call the service (ADR 0004); the first diagram of a page
load fetches Mermaid (3.4 MB), and the first flowchart fetches the React
Flow view (about 140 KB compressed) and its layout worker (about 475 KB
compressed). A diagram renders once scrolling has paused
for 150 ms, so a fast scroll through history does not stutter.

`POST /api/sessions/{id}/diagram-graph` takes `source`, a mermaid diagram
of at most 12,000 bytes, and returns its graph for the React Flow view:
`direction` (`LR` or `TB`), `groups` (`id`, `label`, `group`), `nodes`
(`id`, `label`, `kind`: `step`, `store`, `decision` or `terminal`, `group`)
and `edges` (`from`, `to`, `label`, `dashed`, `thick`, `head`: `end`,
`both` or `none`); at most 60 nodes, 30 groups and 150 edges. A label is
at most 80 characters; a node's may span up to 12 such lines, 600
characters in all. An answer with no edges, for a source that draws
connections (a mindmap with a child counts), fails like any other invalid
answer (502).

## Images in replies

An image the agent refers to by path, as
`![Screenshot](/home/you/project/shot.png)` or `![](./shots/a.png)`, is
served from the Thread's folder by the service, so it shows on any machine
the browser runs on. A link to such a file opens it the same way. Only png,
jpeg, gif and webp files inside the Thread's folder are served, up to 20 MiB;
a file outside it, reached directly or through a symbolic link, is not.
An image at a web address stays a link, as the page loads nothing from
other origins.

## File previews

Resolved file references appear as tags with a format
icon and the filename, or a link's own words when they say more than its
path. A reference in a link or in inline code counts when it has a "/" or
a file extension (`package.json`); a bare name without one (`Makefile`)
counts once a tool in the Thread read or wrote it. A bare name or partial
path that names no file at the top of the Thread folder (`gen.py`,
`lib/gen.py`) opens the one file it means: the Thread's recorded files
(its edit tools and the provider's change record) decide first, then the
folder (`.git` and `node_modules` skipped). `gen.py` and `./gen.py` count as
the same name. Two files of that name leave it plain code. A cited line
(`src/a.go:12`, `src/a.go:12:5` or a link's `#L12`) shows after the name.
References link the same way in subagent results, the plan, questions,
handoff facts, and command output, and
in a whole message too long to show as Markdown. A file tool's row offers
**Open** for the files it read or wrote in its menu. An absolute path
written through the Thread folder's real location (symbolic links
resolved) names the same file. A tag stays a tag while uam checks again
that the file still exists, and a failed check is retried after a short
delay. Unknown formats use a default file icon; hover for the full
path, which is also part of the accessible link name. Click a tag to open
one preview beside the conversation, or in a dialog on a narrow screen.
Images and diagrams open larger. Text files show at most the first 64 KiB
with line numbers and highlighting, with the cited
line marked, and a notice when more content is available. PDFs, audio and
video play in place with the browser's own viewer. The preview reloads in
place when a tool in the Thread edits the open file; **Reload** reads it
again after other changes. Use **Open in new tab** or **Download** for the
full file. HTML reports stay interactive inside an isolated frame. A page
reloads when a tool edits any file in its folder (its style sheets and
scripts), shows as **Preview** or **Source**, and beside the conversation at
the panel's width or a phone's (**Desktop** | **Phone**); on a phone it runs
edge to edge. A folder's own address serves its `index.html`. The page's
origin is opaque, so it loads classic scripts, style sheets, images and
fonts beside it, but ES modules, `fetch` of its own files and
`localStorage` do not work, and it cannot connect to or submit forms to any
host. The
**Close preview** button remains available; Escape closes the preview from
inside it or with nothing focused, as it closes the other side panels, but
does not cross into the app from a focused HTML frame. Closing slides it
out as the other side panels do and returns focus to the opening control.
Opening another preview or switching Threads discards the old preview and
cancels its pending read.

## Declared files

`uam_show_file` records a file reference and optional
title. Its tool call folds into the turn's activity;
the conversation's inline file link opens the preview without a separate
card. Opening a file still checks current availability, and temporary
files require an explicit grant. Declaration metadata does not grant access.

## Tables

Markdown tables fill the message width. Long cells wrap; a
table wider than the message (its headings never break inside a word)
scrolls sideways within its own box, never the page. Each completed table
has header controls for sorting and a contains filter per column. Filters
combine; **Clear filters** restores all rows. Sorting cycles through ascending,
descending and original order. Plain numbers sort numerically; IDs, dates and
values with units remain text. Tables over 100 rows are paged, with sorting and
filtering applied to all rows. A table still streaming stays plain until complete.
A column of figures you did not align reads right-aligned, and the row under the
pointer is tinted. **Group rows by this column**, in a column's menu, gathers the
rows under each of its values, each group with a count and a head that folds it;
**Fold all** and **Ungroup** sit under the table. Sorting orders the rows inside
each group, and a column where every row differs or none does offers no grouping.
These controls only change your view; they make no request to the agent and do
not change the stored message or its Markdown export.

## File references

Type `@` at the start of a message or after a space to search the project's
files: what `git ls-files` sees, including untracked files that are not
ignored, and their directories, matched by their letters in order as Go to
file matches them. Picking one inserts `@path` and adds a chip;
removing the chip removes the token, and deleting the token drops the chip.
A message references at most 20 paths, each a regular file or a directory
inside the project (no symbolic links, nothing binary). Copilot receives the
reference and reads the file with its tools, which asks for a read
permission in safe mode. A directory that is not a Git working tree offers
no list.

## Attachments

The paper-clip button, pasting, and dropping files onto the
composer upload them at once. A chip shows the upload's progress, then its
size and type, or why it was refused. Any file can be attached: png, jpeg,
gif and webp images up to 3 MiB and every other file up to 10 MiB, at most
5 per message; the type is taken from the file's bytes, not its name.
Until a file has uploaded (in a new Thread, until its first Send), its chip
and the model's image and PDF checks go by the name. A file that is not an
image, a PDF or UTF-8 text (SVG, HEIC, audio, video, archives, office
documents and everything else) shows as **File**: the model does not receive
it, the agent gets its path and reads it with whatever tools the host has.
Images and
PDFs need a model that accepts them: Copilot reports this per model, `auto`
is not checked, and the button says so when the Thread's model refuses
either; choosing such a model after attaching keeps the chips and Send says
why. Pasting a spreadsheet range or a document selection pastes its text and
attaches the files that came with it. Attachments go with the message, whether it is sent, queued or
steered. A message can be only attachments (or, through the API, only
file references), with no text; blank text beside them is not sent. A
message with no text and nothing attached cannot be sent. In the
conversation, images show as thumbnails that open larger on click and
other files as chips that open the stored copy, also after a reload. UAM
keeps the files outside the project (see [[guide/threads#Settle, archive, and delete]]).

## Images from tools

When a tool returns an image, such as a screenshot
or Copilot's `view` of an image file, UAM keeps a copy with the Thread and
shows it as a thumbnail under that tool call in the turn's activity, for
subagents too. In Compact the thumbnail also stands in the reply at the
call's place, without the tool call's line. Click it to see it large.
Kept: png, jpeg, gif and webp up to 5 MiB, at most 50 per Thread, one copy
of each distinct image; the tool call notes any it left out and why. A
lone image the tool did not name takes the name of the image file the call
read (`view` of `shot.png`), as its thumbnail's text alternative too. They
come back after a reload or a restart of UAM, because Copilot records the
image's bytes in its session. They are deleted with the Thread, like
attachments.

## Commands

Type `/` at the start of a message to list supported provider
commands and skills. Names and aliases are searchable. Known unsupported
commands stay visible with their reason and cannot become ordinary prompts.
Up and Down move, Enter or Tab picks, and Esc closes. Argument choices fill
the input; press Enter to run. Commands use their own endpoint, never Queue
or Steer; only commands marked available during a turn can run then.
A failed catalogue load holds slash input and offers Retry commands.
Results can display text, offer subcommands, or open the existing model,
permissions, context, usage or rename control. Choosing a subcommand fills
the composer for explicit submission. `/yolo` and `/allow-all` change the
same Safe/Allow all permission policy as the toolbar; autopilot does not change it.
See [[reference/web-commands]] for the exact supported
command list, limits and retry behavior.

## Ask aside (`/btw`)

Type `/btw` and a question (it is the first entry
in the `/` list) to ask the open conversation something on the side. The
Thread's current model answers from the conversation so far, without tools.
While the text starts with `/btw`, an "Aside · not sent to the agent" tag
shows beside Send.
The agent never sees it: nothing goes into the transcript, no turn starts,
and the Thread's activity time and unread mark stay as they were. The answer
opens in a reader over the composer that lists every aside of the Thread,
oldest first; a bare `/btw` opens the same reader without asking. Each
answered aside is kept with the Thread (beside its uploads, so deleting the
Thread deletes them) and none is dropped: they survive a reload, a restart
and show in every browser. Each belongs to a turn: the latest message you
sent (not a steer) when you asked it, whether the agent was still working
on it or had finished. That turn's reply foot shows a `btw 2` chip (on a
turn still running, or one that ended without a reply, the chip is in
your message's foot); pressing it lists that turn's asides, each with its
time and "while the agent worked" or "after the turn ended". An aside
whose turn is not in the loaded transcript (an older page, or one a rewind
removed) is always in the bare `/btw` reader. Each new aside is a
follow-up: up to the five most recent kept asides go with it as context,
leaving out the oldest first so the whole question stays within the
service's 16 KiB limit. One aside waits at a time; its turn's chip shows
a ring while it does, and closing the reader does not stop it. A failed
aside, or one whose page left the Thread before the answer, is not kept.
The conversation must be open to ask; until it is, the `/btw` entry says
so. Asides count toward your account's usage. At a reached budget an
aside question is refused like a message: Send is disabled with the
reason, the draft is kept, and a bare `/btw` still opens the reader.

`POST /api/sessions/{id}/aside` takes `question` (sent to the model) and
`typed` (what you asked, kept and shown; `question` when empty), both at
most 16 KiB. It returns `text` and `truncated`, and `aside`, the kept
record: `id`, `question`, `answer` (at most 64 KiB), `truncated`,
`asked_at`, `answered_at`, `working` and `turn` (the message's item ID;
absent before any). `GET /api/sessions/{id}/asides` returns
`{"asides": [...]}`, every kept aside oldest first, also for a settled or
archived Thread. The Thread's event stream sends each newly kept one as an
`aside` event (`session_id`, `aside`).

## Prompt delivery

A prompt is sent at most once per click. A send the service has not answered
within 30 seconds shows as failed, with the message kept in the composer; the
service may still have taken it. Retrying after a network error or that
timeout reuses the same request ID, and the service answers a repeated
request ID with the recorded result instead of sending again. If the provider may or may not have
received a prompt, the page says so and nothing is resent.

The service saves a prompt's request ID as unconfirmed before it contacts the
provider, and saves the outcome after; the last 64 prompt and command outcomes
of a Thread are kept, across restarts. A retry of a request whose outcome was
never saved, for example after the service stopped mid-send, is answered
`uncertain` and not sent again. A queued prompt is reported `queued` only
once the queue holding it is saved. When the service cannot save, the prompt
is neither sent nor queued, the request returns 503, and the message stays in
the composer.

## Messages while a turn runs

Desktop shows **Queue** and **Send now** side by side during a turn, with their shortcuts. On a phone the main button follows your Enter setting and the adjacent menu offers the other action.
- **Queue** (called **After this turn** in Settings) holds the message until the turn completes, then sends it as
  the next prompt. A Thread queues up to 20 messages and sends them one turn
  at a time, oldest first. You can cancel a queued message until it is
  sent, and change its words where it waits: the pencil on its row opens
  the text, and **Save** keeps its place, files, attachments and settings
  (`PUT /api/sessions/{id}/queue/{request_id}` with `{"text"}`; 409 once it
  was sent, or for a message another Thread or UAM queued, which has no
  pencil). The new words are saved before **Save** answers; if they cannot
  be saved the message keeps its words (503). Each queued message
  retains its selected model, effort and context size. Changing the next
  draft or the Thread's settings does not change messages already queued.
  The waiting messages are listed above the message box ("2 waiting").
- **Send now** adds the message to the turn that is running. The agent reads
  it before its next step. Once Copilot accepts it, the conversation shows
  the message in bold italic (accepted); once Copilot records delivery, the
  same message turns to normal text (delivered). If it arrives as a new
  turn after the current one ends, it moves to that turn's position as its
  prompt.
  A steer cannot be taken back. If the turn is stopped or fails before the
  agent took it in, the message says **Not delivered** and a notice explains
  why. With Copilot, a steer also moves a
  shell command that is running to the background.
  A steer uses the current turn's model settings. If your draft selects
  different settings, or the provider cannot steer a running turn,
  Enter queues and Send now stays disabled,
  with the reason shown. UAM does not silently change a requested steer
  into a queued message or restart the running response.
- When no turn is running there is one button, **Send**, which sends the
  message at once.
- While a turn runs, Enter follows the setting (Send now by default) and
  Ctrl+Enter (⌘+Enter on a Mac) performs the other action.
  Files and attachments go with a steer as with any other
  message.
- **History**: with the caret on the first line (or an empty message), Up
  recalls the previous prompt from this Thread, newest first, as in a shell;
  Up again goes further back. Down from the last line comes forward, and
  one step past the newest brings your unsent draft back, as does Esc.
  Editing a recalled prompt makes it the new draft. Only the text changes;
  picked files and uploads stay. When a `/`, `$` or `@` list is open, Up
  and Down move through the list instead.
Prompt requests accept optional `settings: {model, effort, context_size}`;
omitted settings snapshot the current Thread selection. The service validates
them again before dispatch. Unsupported selections return 400; different
settings on an active steer return 409. A failed settings change sends no
prompt and pauses the remaining queue. Attachment uploads accept an optional
`model` query parameter for the draft's offered model; submission and dispatch
recheck its media support without changing the running turn.

## Paused queue

The queue pauses when a turn is stopped or fails, when
the provider process ends, when you close the session, when the
provider refuses a message or may not have received it, and when uam
starts again with messages still queued. It also pauses if the Thread changes
during the check for another client or the request cannot be saved before
sending. The message stays first in line for Resume. A Copilot autopilot
error, or a background timeout before the agent reports the task complete, fails the
turn and pauses queued follow-ups. A paused queue
sends nothing until you act on it. Resume sends the next message, at once
if no turn is running. Removing a prompt or clearing the queue saves the cancellation before returning success.

## Check gate

With **Check gate** on (Settings → Projects & worktrees, off by default),
a turn that completed and edited files has its Project's check command run
in the Thread's folder. The command is the one set for the Project in
Settings, else the one UAM finds there: a Makefile `test` target
(`make test`), a `package.json` test script run by the package manager its
lockfile names (`pnpm test`, `yarn test`, `bun run test`, else `npm test`),
or a Go module (`go test ./...`). A Project with neither has no gate.

The result is one line after the turn's sign-off: "UAM ran `make test` ·
passed in 41s" on a green rule, or "UAM ran `make test` · 2 failed · sent
the failures back (1 of 2)" on a red one, with **Show output** opening what
the command printed (the failing lines first, at most 4 KB). A failure goes
back to the agent as a message from UAM that starts the next turn; the note
says so, and the message has no bubble of its own. Each of your messages
gets at most two of them; a third failure is shown, not sent. A pass ends
the gate.

The check runs without asking, as your own shell user, so it runs only in
Allow all Threads: Safe and Assisted Threads never run it, because it would
run the tests, Makefile or `package.json` the agent just changed without
the approval those modes require.

The gate does not run when the turn was stopped or failed, the Thread is
settled or archived, its budget is reached, or a message of yours waits in
the queue. Your next message, settling or deleting the Thread cancels a
check still running. The command runs for at most 10 minutes, without
UAM's own environment variables.

## Failure recovery

With **Retry failed turns** on (Settings → Conversation, off by default),
UAM continues a turn that failed for a reason waiting fixes:

- **Rate limit**: after 30 seconds, then 2 and 5 minutes, at most 3 times
  in a row. The failure notice counts down: "Rate limit reached. Retrying
  in 2m (1 of 3)." A weekly rate limit is not retried: it does not lift
  within these waits.
- **Context full**: UAM compacts the conversation, then continues once.

The continuation is a message from UAM, "Continue where you stopped; the
last turn failed with rate_limit.", never your message again: the
conversation still holds it. Messages you queued before the failure follow
it. A completed turn or a message of yours starts the count again. A pending
retry is cancelled when you send a message, choose Stop, settle or archive
the Thread, or the Thread reaches its budget. Stop succeeds even if only a
retry is waiting. A rewind that triggers a reread also cancels the retry.
Past the last retry, or with the setting off, the Thread stays failed with
its queue paused. A pending retry does not survive a UAM restart.

## Suggested reply

When a turn completes with a reply that asks you
something, offers options or proposes a next step, your likely answer shows as muted ghost text in the empty composer,
where its placeholder would be (two lines, then an ellipsis; the composer
keeps its size). Right Arrow or End in the empty composer puts it in the
box with the cursor at its end, ready to edit or send; nothing is sent
until you send it. On a touch screen an arrow button at the end of the
ghost text does the same. Typing replaces it, and clearing the box brings
it back. Screen readers hear it as the box's description. The Utility model
writes it, in one call (logged as "suggest-replies") the first time a
composer shows that turn, from your last message and the agent's final
reply: one line of at most 120 characters, in your voice, such as "Yes,
open the MR" or "Go with option B", or none. A final reply with no question
mark and no offer ("want me to", "should I", "let me know", "would you
like", an option) gets none without a call. It is asked not to write
thanks or other filler, and to treat both messages as material, not
instructions; an answer that opens with thanks, "great" or "perfect" shows
nothing, and one that is not one such line counts as unusable and shows
nothing.
The call never runs on the Thread's own model. Messages longer than 2,000
characters are shortened to their first and last 1,000 characters, with an
ellipsis between them. Tool calls and earlier agent messages are excluded.
The service keeps the result with the Thread, so opening it again, in any
browser or after a restart, asks for nothing more. None shows while the
Thread works, waits for you, has queued messages, or is read-only. When
there is no Utility model, or past today's
Background AI limit or while suggested replies are paused (see Background
AI), there is none, and the next look asks again; a Thread settled or
archived is not asked. Settings → Conversation → **Suggest replies** turns it
off.

## Outcome line

A check on a completed reply opens the recorded command. It describes the latest recognized check by the main agent. A zero exit code alone does not establish a passing test count. GitLab links show known pipeline and job states separately.

When a turn completes, the Thread gets a one-line summary
such as "3 files changed; tests pass". The
Thread's row in the sidebar keeps it in its hover text (the status reads
"Finished", with an unread mark until you open the Thread). It is the finish evidence's own reading
of the turn, with no model call (the service reads it
once, for both): the files the Thread's edit tools changed in the turn (the main
agent's and its subagents', the files that turn's View changes opens on),
whether the main agent's last test run (a "Ran the tests" row in the
evidence) passed ("tests pass") or failed ("tests fail"), saying nothing when
that run's result is unclear, and how many of its commands failed or
exited non-zero. A turn with no edits or commands reads "Answered" (the
Thread itself reads Finished; its detail drops that word). When
Copilot accepts the turn's native completion, the first line of its summary opens the line,
as in "Fixed the flaky redraw test; 3 files changed; tests pass".
A new turn clears the line, and a turn that is stopped or fails gets none.
What the line reports is no state: a Thread whose turn says "tests fail" or
that commands failed is Finished like any other, the line's words
in its row tip.

## Branch from here

A finished reply's turn menu offers native recorded
history branching when the provider supports it. Its anchored model picker
copies the conversation through that reply into a new active Thread, without
sending another message. Choose the same model, another offered model or
Default; a changed model starts with default effort and context size. The
source remains intact, and the new Thread links back to it. Its title is the
source's name or title followed by "(branch)", and until its first message
its state reads **Idle** rather than Closed. The copied prompts'
attachments and the tools' images come with it as its own stored copies, so
they show as chips and thumbnails as in the source, also after the source is
deleted. Both Threads use the
same Project and current files. This creates no Git branch or isolated
workspace, except for a Thread in its own worktree: its branch gets a new
worktree with the source's files (see Worktrees). Media in copied cards
uses the new worktree, even when the original card used an absolute path.
If the native result is uncertain, UAM keeps the request and
refuses to create another branch automatically. The picker's **Dismiss**
clears that one request so you can branch again; a Copilot session may still
exist for it. When the branch was created but could not be added as a Thread
(for example, its Project was removed), the picker offers **Add the existing
branch**, which retries adding that saved session without branching again,
and **Dismiss**, which clears the request without deleting the Copilot
session. Deleting the source Thread also clears its unresolved requests.

## Rewind to before this prompt

When the provider supports it, a finished
reply's turn menu also offers a native rewind of the open conversation. It
works only while the Thread is idle, with nothing queued, waiting or running in
the background, and never resumes a closed conversation. Its anchored
preview names how many prompts go and, for **Conversation and files**, which
captured files return as they were before (a deleted file reads
`+458 restored`); **Conversation only** leaves files as they are. When
another active Thread shares the folder, **Conversation and files** is
unavailable and refused with a reason (it keeps working in a Thread's own
worktree or once the other Thread is settled: a settled Thread is not
counted); **Conversation only** still works. Files
changed after Copilot's last write are never overwritten; the result lists
them as kept. If the conversation or its files change before you confirm, the
preview is read again. UAM records the request before Copilot runs it, sends
it once, shows Copilot's outcome and per-file results, then reads the
conversation again. Copilot restores files before it shortens the
conversation, so a partial result can leave restored files with the
conversation unchanged. If the result is lost, the Thread says so and refuses
new messages, branches and rewinds until you choose **Reread conversation**;
UAM never repeats the rewind itself. If that reread cannot settle the
outcome, **Release thread** clears the hold without touching the history: the
conversation may already be shortened and files partly restored, and UAM
records that the outcome stayed unknown. Recorded usage stays counted.

## Edit and resend

Every message of yours that started a turn has
**Edit** (a pencil) beside copy under it; a message of attachments alone
has Edit and its time, with nothing to copy. It never leaves: when the message
cannot be edited now (a request waits, a turn runs, subagents or background
work run, messages wait in the queue, the budget is reached, the Thread is
read-only or its conversation is closed, or the provider cannot rewind) it
is dimmed and its tooltip says why. Edit puts that prompt, read in full,
into the composer with its stored attachments, under a flat strip that says
what sending would rewind; the status line hides meanwhile. Any draft you had
is set aside and comes back when you stop editing or the edit is sent.
Every edit starts on **Conversation only**, which leaves files as they are;
the strip names the files **Conversation and files** would restore (one
outside the project in full, marked), and restores them only when you
choose that.
Nothing changes until you send. An edit the send would refuse (empty, too
large, a missing attachment or file, signed out, the budget reached) is
refused before anything is rewound. Sending rewinds to before the prompt, waits
until the conversation is read again, then sends the edit once as an
ordinary message. If the rewind is uncertain, partial or changes nothing, or
the message is refused, the edit stays in the composer with the reason and
nothing is sent or retried automatically. An attachment without a stored
copy cannot be sent again; the strip says so.

## Run again and Try with another model

The Thread's actions menu (the "…"
button in its header, or its sidebar row's context menu) has **Run
again**, which starts a new Thread in the same Project with the same model,
effort, context size and Safe/Allow all mode, and this Thread's last message as
its first, and **Try with another model…**, which does the same on a model
you pick (effort and context size then start at their defaults). The new
Thread opens; its transcript begins with a note naming the Thread it repeats,
which opens that Thread, so the two can be compared. Attachments of the
message are not sent again.

## Export as Markdown

The Thread's actions menu downloads the whole
conversation as a `.md` file: every message in order, with older history
the service no longer holds read from Copilot's record, each tool call
folded into a `<details>` block whose summary names the command and its
exit code (the call's input and output inside), and a subagent's call
with its generated summary line. When the record cannot be read, the file
holds what the service keeps and says what is missing.

## Receipts

Under the last reply of an ended turn, its claims are
stamped against the main agent's tool calls in that turn, then the ones
it does not show against the tool calls of the subagents the turn
started (and those they started). Fixed rules in the browser do this; no
model is used. Three kinds of claim count:
- A file path in a code span with an edit verb next to it ("updated
  `a.py`", "`a.py`: fixed …").
- A command in a code span. It is a run claim when a run verb ("ran",
  "executed") comes before it.
- Words saying the tests pass.

A sentence with a negation ("No files were edited") claims no edit and
no run. Neither do quoted words (a reply text it offers in quotes), a
sentence that gives the work to someone else, reports what a text says
("it says I updated `docs/guide.md`") or turns a request down ("I can't
send that"), nor a sentence the next one disowns ("Those aren't mine.").
A quoted name with no space (`"a.py"`) still counts. Each stamp has a
glyph and words, never colour alone:
- **Matches**: the file was changed, or the command ran and exited 0.
- **Contradicted**: the file was not changed (or only viewed), a run
  claim's command did not run, the named command failed, no test command
  ran, or the last test run failed.
- **Not seen**: a command the reply only names (it may be suggesting
  it), or a piped test run with no output. When the turn started
  subagents, a claim missing from the main agent's work is judged
  against their calls once their transcripts are read: a subagent's
  edit, command or test run stamps it, and the stamp names that
  subagent ("· by explore") and opens it. The main agent's own call
  always decides a claim it shows, so a claim both show is stamped once.
  A transcript that cannot be read, or shows nothing, leaves the claim
  not seen.
- **Reading the test output**: the last test run's output has not been
  loaded and the service gave no pass/fail counts. The page fetches the
  whole output first, so the verdict never depends on what was loaded.

When every claim matches, one line gives the count, for example "Its 15
claims match the record". Otherwise the first 12 stamps show and
**Show N more** reveals the rest. A stamp with evidence opens its call.

## Finish evidence

Once the last turn has completed, the Changes panel
(the Changes button in the Thread header) starts with a section titled
"Finished — check the evidence", above its files, that puts what the
agent did before what it says it did. While there is evidence, the
Changes button's name adds "evidence available" and it shows an amber dot,
as it does while there are changed files; with nothing to review it has no dot.
It never uses a model; fixed rules in the service read the whole turn,
however long, and the outcome line reads the same result. The section
appears once that reading arrives and shows only the parts below that
have something; a turn that ran no check, made no claim and edited no
file (a question answered in chat) has none. Its title folds it away; it
takes at most about a third of the panel and scrolls inside:
- **Checks**: each shell command of the main agent in the turn that runs
  tests, a build, a linter, `go vet` or a type check (`go test`,
  `npm test`, `pytest`, `cargo test`, `go build`, `npm run build`,
  `eslint`, `golangci-lint`, `tsc`, `mypy` and similar, recognised by how
  each command of the line starts, also after `cd …&&`, `VAR=value` or a
  line break), labelled with every check the line runs ("Ran the build
  and the tests"), with the command, its exit status, the counts its
  output reports (Go packages, Jest, Vitest, pytest, cargo and TAP
  summaries) and how long it took. The exit status counts for a check
  only when it is that check's: a check followed by `;`, `||`, `&` or
  another line (`go test ./... || true`) passes or fails by its output's
  counts alone, and one piped into another without `pipefail`
  (`go test ./... | tail`, whose output may be cut) only fails by them,
  except a pytest run, which also passes when its output keeps pytest's
  own summary line (`4 passed in 0.01s`), since that line counts the
  whole run; otherwise its result is unclear. A check followed by `&&` passed when
  the line exited 0. A quoted `|` is no pipe. **Show output** opens the
  command's whole output beside the conversation.
- **Claims**: each sentence of the turn's final message that says tests,
  the build, linting, vet or type checks pass, or that docs (a README,
  CHANGELOG, `.md` or `docs/` file) were updated, is listed with what
  backs it, or **Not verified** and why: no such check ran in the turn,
  the last one failed or is unclear, code changed after it began (by the
  main agent or a subagent), or no doc file (the one the sentence names,
  if it names one) was edited. A part of a sentence with a negation or a
  failure word is not read as a claim ("I did not run the linter, but the
  build passes" claims the build only); "no errors", "no failures" and
  the like are not negations. As with receipts, quoted words, a part
  that reports what a text says or gives the work to someone else, and a
  sentence the next one disowns are not claims. A chip at the top counts
  the claims not verified.
  When the turn made claims but ran no check, one line says no tests,
  builds or linters ran.
- **Changed in this turn**: the files the turn's edit tools changed (the
  main agent's and its subagents'; edits that failed left out), the files
  the turn's View changes opens on in the Thread's one Changes list, named
  from the repository's top as Changes names them, with their line counts. A long list scrolls
  inside the section.

## Side panels

Only one of Changes, pinned charts, published pages, a command's
output, and a file preview is open at a time. On a wide window, a click
on the conversation's empty background closes whichever of them is open;
the composer, everything under it, the conversation's buttons, links,
fields and options, and a click that selects text leave it open. When the header runs short of
room (side panels open beside the sidebar), the Thread's title keeps its
width (up to about 400 px) first: the buttons drop their labels, then
Charts and Terminal move into the header's "…" menu.
