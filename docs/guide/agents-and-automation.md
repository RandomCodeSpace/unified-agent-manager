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

Ask for **subagents** to split work inside a Thread. Ask for a **new
Thread** when you want a separate conversation, workspace or budget.
Use [[#Messages between Threads]] to involve a Thread that already has
the context you need, or [[#Routines]] to repeat a task without sending
the prompt yourself.

## Reading UAM

You can ask an agent to find a previous decision, check what another
Thread changed, or identify work that might overlap. It can also check
its budget and queue, available models, the Project's routines and a
cached GitLab pipeline.

**An agent can search conversations and read user prompts and replies**
within its Project. In an Allow all Thread you started, both the main
agent and its subagents can read other Projects through UAM. Subagents
can inspect Thread history, changes and search results. They cannot use
the tool to change a Thread, its settings or its budget. The main agent
can read its children in any mode. Consider that scope when
choosing where to discuss sensitive work.

History can be incomplete and long messages can be shortened. For a
detail lost in compaction, ask the agent to search this Thread for a
specific phrase. For file changes, UAM uses edit records and session
tracking, including settled and archived Threads. In a Thread you started,
the main agent and its subagents in Allow all get warnings about edits by active
Threads in other Projects. A match helps locate related work but doesn't
prove who wrote a change.

## Acting through UAM

Ask the main agent to add a Project by folder, with an optional name.
UAM creates a missing folder and registers the Project without starting
another Thread. In Safe and Assisted, **Add a project** asks you first
and the folder must be under the service user's home folder. In Allow all
the main agent in a Thread you started can also register folders outside
home and skips this confirmation.

Subagents have read-only access through the UAM tool. A Thread's main
agent can rename its own Thread, add or tighten its budget, pin or
unpin its own charts and end a message link. Only you can raise or remove
the budget or start a routine manually. In Allow all, the main agent of a
Thread you started can request a specific increase before it reaches the
limit. You decide on the card.

An agent can settle or archive Threads it started. If unsaved Git work
blocks that action, inspect the changes yourself before deciding what to
keep. See [[guide/threads#Settle, archive, and delete]].

## Repository tool

The repository tool is off by default. Settings no longer shows its switch,
so a saved choice stays as it is. When it is on, open or reopen the Thread.
Ask for a branch comparison, recent check results or tests affected by a
change.

The tool reads the Thread's repository without asking for each command.
It doesn't run the suggested tests. As with **Changes**, Git configuration
can invoke programs such as clean filters. Use it in repositories you
trust.

- Specify a commit, branch or tag to compare against. Otherwise UAM uses
  the common ancestor with the remote default branch, falling back to
  `HEAD`. Local edits and untracked files count too.
- Recent checks can come from other Threads in the Project. Only results
  UAM has already read are available. Confirm that a passing check covered
  the revision you care about.
- Test suggestions cover Go packages and their dependents. Missing local
  modules or a newer required Go version can leave gaps. For other
  languages, expect a file list.

## Threads started by an agent

Name the Project or folder, the task, and any required base branch. For
example, “Start a new Thread in the docs Project to check links on the
release branch. Report back here when it finishes.”

Only ask for a Thread when you want a separate conversation. Delegating,
working in parallel and changing another Project do not imply a new Thread.
Subagents work inside the current Thread and count against its budget.
They report missing resources to the main agent. A child Thread can ask
its parent for help, but it cannot start a Thread or delegate further.

In **Allow all**, the main agent in a Thread you started can make changes
across Projects directly. A standalone command such as "Start thread" or
"Start a new thread in docs" can skip one launch card. A longer request,
a different destination or a request relayed by another agent still needs
your confirmation. A budget always requires your approval to start a
Thread outside it. See [[guide/approvals-and-safety#Launch confirmations]].

In **Safe** and **Assisted**, you review every requested launch. When a
folder belongs to no Project, **Add a project** asks separately to register
it under the service user's home folder. Declining the subsequent launch
leaves that Project in place.

On **Start a new thread**, check the Project path, working folder, model,
permission mode and opening message. Choose **Use subagents instead** to
keep the work here, or **Start thread** to run it independently. A launch
into another Project offers **Decline** in place of subagents. Rejecting
the card does not request subagents. Stop,
rewind or close the conversation to withdraw a pending request.

Keep these details in mind even when launches are automatic.

- **Files.** A child in the creator's Git Project normally gets a new
  worktree and branch. A child in another Project works in that Project's
  own folder, so the change lands where that Project is used, unless the agent
  asks for a worktree. When
  the creator has its own UAM branch in that Project and you give no base,
  the child's branch starts there. The child commits on its own branch
  for the creator to merge back when you authorize integration. The child
  does not push or open a separate request.
  Asking for the Project folder, or working outside Git, can put both
  Threads in the same files. A Thread started from **No Project** in the
  same workspace shares its creator's folder.
- **Permissions.** A child starts in Safe unless it inherits Allow all.
  Moving its creator out of Allow all returns inheriting children to Safe.
  Switching back doesn't restore their access. A child whose mode you set
  yourself keeps that choice.
- **Spending.** A child starts without a budget. If the creator has a
  budget, the launch needs your explicit exception for this one Thread.
  At the limit, it can't launch one. Set a separate
  [[guide/usage-and-budgets#Budget|budget]] on the child as needed.

A child runs on its creator's model and effort unless the agent names
others. A child the agent puts on the creator's own model with no effort
keeps the creator's effort too. When you hide the creator's model in
Settings, the child uses the **New threads** default and the tool reports
the change. Threads you start yourself keep the **New threads** default.

Open the child's entry in the creator's conversation to follow progress
or answer a question. The child runs independently. The creator gets
notes about questions, your answers and how work ended. By default notes
wait for its next tool call or turn. If the agent requested a wake-up,
completion can start a new turn behind your queued prompts. Questions
alone and work you stopped don't trigger that wake-up. Pending notes
survive a restart.

For integration, enable **Settings → Threads → Conversation → Report child
Threads' checks and merge conflicts**. The report can flag failed or
unverified checks, conflicting files and a suggested merge order. The
preview leaves the branches untouched. An unavailable check tells you
nothing about whether the branches will merge cleanly.

One creator can have five active children, including launches in progress.
A finished child still occupies a slot until settled, archived or deleted.
Subagents, children, routine runs and automatic GitLab investigations
cannot add Projects or launch Threads. A subagent reports missing resources
to the main agent. A child Thread cannot start subagents or request a new
message allowance. It can reply to other Threads but can initiate a
message only to its linked parent. Without a link, it reports missing
resources in its final reply. The parent checks the request against
your objective and decides whether to do the work, delegate or decline.
A message or child report never changes permissions or spending limits.

## Messages between Threads

Turn on **Settings → Features → Thread messaging** and
reopen the sending conversation. Starting a Thread links it to its
creator, including when the launch is automatic. Either can send the first
message without another approval, even in Assisted, Allow all or Autopilot. Choose **Linked
threads** and **Deny** in either Thread to block messages until you reset
the pair.

In the conversation, **Message from** and **Reply from** show the sending
Thread. Expand the entry to read the full text or select the sender's name
to open that Thread. **Reply to** expands the response to a message that
started a turn. When another Thread joins your turn, your answer stays
visible.

For other pairs, review the first message in either Thread. If either
Thread runs unattended, choose **Link and allow**. Switching into an
unattended mode later blocks delivery on an unlinked allowance.

The default allowance covers six deliveries. Each message and each reply
uses one. Choose an even limit from 2 to 40 or change it later. Further
messages wait for approval.

**Each receiving Thread spends its own budget.** Messages and replies
follow your **Enter while a thread is running** setting. **Send now** lets
them join a running turn. **After this turn** queues them. A message also waits if
you have prompts queued, a foreground shell command is running or the
provider cannot steer the turn.

- A message that starts a turn gets its final reply automatically.
  Work left with subagents can delay the answer. Starting another prompt
  can interrupt it. A reply does not trigger another automatic reply.
- A message that joins a running turn needs a separate answer before the
  turn ends. You can also choose **Send now** for a queued message.
- If no reply arrives, check **Linked threads** for the outcome. A stopped
  or failed turn or a message removed from the queue gets no automatic
  reply. Check the recipient's queue and budget before sending again.
- **Unlink** ends the allowance and cancels outstanding deliveries.
  An agent that unlinks while answering a message can still return that
  turn's final reply. The transcripts remain. A new exchange needs approval.

Settling or archiving either Thread ends an active allowance. Denials and
previously unlinked pairs remain. **Reset** forgets an ended pair. Deleting
a Thread removes its pairs. Check **Ended** promptly if an outcome matters,
since only the latest 20 messages per pair are kept there.

## Subagents

Ask the agent to delegate independent parts of a task. Subagents work in
the background and share the Thread's budget. You can keep talking to
the main agent while they work. **After this turn** waits for the current
turn to end, even if subagents are still running.

Open **Agents and commands** or the subagents for a reply to inspect the
assignment, tool calls, permissions, result or failure. Its current step
has the same words in the work column, in that list and at the end of its
transcript, such as **Reading app.go**. Use **Show older
subagents** for earlier work. An idle subagent can be resumed by the
main agent. To change its assignment, ask the main agent in the Thread.

A subagent finishing after a reply can start a new turn without a message
from you. That's why a Thread can still say **Working** after a reply.
Use **Stop** on the individual subagent to cancel just that work.
A subagent you stop doesn't wake the main agent with a result.

## Background tasks

Open the Thread's command list to check background shells. **Output**
shows what a command printed. **Load more** continues in order and
**Jump to latest** skips ahead. Attached shells may have no separate
output. Save anything you need while Copilot still retains it.

Stopping one shell leaves the foreground turn running. **Stop requested**
means cancellation is pending. Wait for a final status. If the state is
unknown, refresh before trying again. If Copilot refuses to stop a shell,
**it may still be running even after UAM stops counting it**. Check the
host and end the process from a terminal if necessary.

## Charts

Ask for a chart and say what you want to compare, for example, “Show
commits per day for the last month.” Any commands used to gather the
data follow the Thread's permission rules. Open **Chart tools** to inspect
the rows in **Table** or the saved specification in **Data**. Copy CSV or
JSON where available.

**Pin to project** saves a snapshot under **Charts**. A Project holds up
to 12 pins. Opening Charts runs nothing. Ask for a new chart to update a
snapshot. Unpinning deletes its saved rows, so keep or export the snapshot
if the source Thread is gone.

Older charts may offer a command when you pin them. **Pinning approves
that command** for **Refresh** in the Project folder. Review it first.
Refresh runs without a model call, at most once a minute. A failed refresh
leaves the previous rows intact. Agent-created pins always stay snapshots.

## Forms

Ask for a form when several decisions belong together. The agent asks
them in one question and waits. Each field gets a tab above the message
box, in the order of the names the agent gave them. **Answer** sends every
field's value to the agent.
Keep secrets out of these fields.
**Decline** tells the agent you won't answer, and **Cancel** dismisses the
form. Stop, rewind or a service restart withdraws a pending form.

## Cards (uam_surface)

An agent can update a card with CI results or let you choose a next step.
Follow the agent's own work in [[guide/conversation#Each turn's todo list|Todo]].
Typing alone leaves input on the card. Pressing a button queues a message
for the agent and can start work that spends credits. Submitted values can
persist across reloads.

If the card changed before your press arrived, nothing was queued. Review
the new values before pressing again. A Thread can have up to eight
cards, including ones the agent removed. Deleting the Thread removes its
stored cards.

## Published pages

Ask the agent to publish a file or a folder containing `index.html` from
the Thread's directory. For a page generated in a temporary folder outside
that directory, have the agent copy just the finished HTML or site into the
Thread's directory first.

Published HTML opens inline as you scroll to it. Short pages fit their
content. Longer pages scroll inside the preview. The chevron hides or shows
the page. Hiding it discards unsaved input. Select the title for a larger
preview. The top right shows the saved version. Select the history icon
beside it to see other versions. Each message keeps its own version.

Both previews follow UAM's light or dark theme. Pages can use the CSS
variables `--uam-bg`, `--uam-surface`, `--uam-ink`, `--uam-muted`,
`--uam-border`, `--uam-accent`, `--uam-success`, `--uam-warning` and
`--uam-error`. A page's own styles take precedence. Downloads and source
views keep the saved HTML.

UAM stores a snapshot with the Thread. It survives a restart and removal of
the original files. A temporary file preview alone doesn't save a snapshot.
Publish again with the same title to add a version.

**Check the whole folder for sensitive material first.** The snapshot
excludes Git metadata, `node_modules`, `.env` files and links, but other
source files can be included even if the page never displays them. Keep
the version's access URL private. A snapshot can hold up to 500 files and
folders and 25 MiB.

If a page works locally but fails here, ask for a self-contained build
with relative paths and local assets. By default, the
[[guide/conversation#File previews|preview sandbox]] blocks external scripts
and images, `localStorage` and fetch requests; add hosts under
[[guide/settings#Server|Settings › UAM and access › Trusted domains]] to let
published pages load from and send data to them. The sandbox does not make
a page safe to trust: a link or a window it opens can carry data to any
host, and in its own tab it can look like any site. Paths starting with
`/` point outside the snapshot. Check the result for scripts that couldn't be bundled.

A Thread keeps up to 20 pages and the latest 10 versions of each.
Save important versions elsewhere before replacing or deleting them.
Branching a Thread copies its pages. Delete one version or a whole page
in **Pages**. Deleting the Thread removes its pages.

## Routines

Open **New thread** with the plus button. Choose **All routines** to
manage existing routines or **New routine** to create one. Choose a
Project and give the routine a name, first message, model and schedule. For example, ask it to investigate
flaky tests every weekday and report any new failures. Daily, weekday and
weekly schedules use the **server's local time**. Hourly intervals range
from 1 to 24 hours.

**New routines default to Allow all.** UAM approves eligible requests
without you. Choose **Safe** if you want to review them. Waiting for your
answer still uses the run's time allowance.

**Autopilot** is a separate high-risk choice, off by default. It can keep
starting turns until the agent declares completion or a limit stops it.
A routine can use it even when Autopilot is disabled for your own Threads.
If UAM can't enable it, the run fails before sending its prompt.

Choose where each run works under **Runs in**.

- **Project folder** uses whatever branch is checked out at run time and
  shares local edits with anyone working there.
- **New worktree** gives each run a separate branch and
  [[guide/git-and-gitlab#Worktree setup|sets it up]]. The setup counts
  toward the run's time limit. If creation fails,
  the run fails without switching to the shared folder. At ten previous
  worktrees still on disk, further worktree runs are skipped. Review and
  settle old Threads or check **Settings → Threads → Projects &
  worktrees** for leftovers.
- In **No Project**, each run gets a fresh folder.

Set **Daily run limit** (default 24) and **Stop a run after** (default
30 minutes). Attempts to start a Thread count toward the daily limit,
including **Run now**. **Budget for each run** limits credits separately
for every run. Leaving it blank gives no credit cap.

**Routines** has one card per Project with a row per routine. The row shows
when it runs next, how the last run went and the model and mode. Select it
to open the full prompt, the limits, where it works and its history. The
row's menu has **Pause** or **Resume**, **Edit**, **History** and **Delete**.

Use **Run now** to try the prompt, even while paused. It leaves the next
scheduled time alone. Each run starts a Thread and gets the previous
outcome when available. Stop a running job in its Thread. **Pause** suspends
scheduling.

**History** shows the last 100 attempts, each with **Open thread** while its
Thread exists. UAM skips a run while the
previous Thread is busy, including on a follow-up you sent. Skips don't
count toward the daily limit, which resets at midnight on the server.

After downtime UAM catches up once for missed scheduled runs. An interrupted
run is marked failed and isn't replayed. Deleting a routine removes its
history but leaves its Threads. Removing a Project removes its routines.

### Event routines

Enable **Settings → Features → Event triggers
for routines**. Under **When**, choose an issue label, an opened pull or
merge request, or a failed default-branch pipeline. Check that the Project's
`origin` points at the intended repository and that the host can read it
through `gh` or GitLab credentials.

The first check records existing events without starting work. UAM then
checks every five minutes, taking the oldest new event it found first.
A burst of events can push older ones out of the results. Resuming also
starts from what's present. Skipped events can count as seen.
**Run now** runs the prompt without an event.

Fork requests are excluded. GitHub pipeline failures count for pushes,
schedules and manual runs. Labels require at least GitHub triage or GitLab
Reporter access from the person applying them. **Use Safe for public
repositories** where anyone can supply an issue title.

## Failed pipelines

**Settings → Accounts → GitHub Copilot → Pipelines and reviews** has
separate switches for failures, reviews and merges. All start off.
Enabling **Send failed pipelines back to the Thread** can start a paid
turn that edits files, commits and pushes a fix. The agent is asked to
stop if the branch didn't cause the failure. **Show log** reveals the
excerpts sent to it.

For GitHub Actions, UAM checks up to 20 runs for the pushed commit on
a non-default branch with that commit checked out. It waits for the runs
it finds to finish. For GitLab it uses
[[guide/git-and-gitlab#GitLab links and pipelines|the pipeline monitor]]
for commits UAM made for the Thread, excluding runner-only failures.
In a shared folder check the most recently active Thread.

Failures and review comments share a limit of **two automatic rounds
before your next message**. UAM remembers deliveries across restarts.
An active turn, queued messages or a reached budget block new rounds.
Background shells and subagents alone don't block them.
**Stop** cancels a round and holds further ones until you send a message.

## Review comments and merging

**Send review comments back to the Thread** asks the agent to address new
unresolved feedback, push justified changes and explain disagreements.
Use **Show comments** to check what it received. It considers reviewers
with write access, including requests for changes, and skips the signed-in
account's own comments. Large reviews can take multiple rounds.

**Merge when green** authorizes a squash merge without another prompt.
It applies to same-repository requests into the default branch. The
Thread must have the reviewed commit checked out. UAM skips drafts and
unresolved discussions. On GitHub it checks for a clean merge state and
outstanding requests for changes from writers. On GitLab it relies on
GitLab's merge status and a successful pipeline for that commit.

Each Thread remembers the last commit it tried to merge. A different
Thread or a change back to an earlier commit can trigger another attempt.
Check the conversation for the result and the hosting service
for final status, especially if auto-merge or a merge queue is involved.
