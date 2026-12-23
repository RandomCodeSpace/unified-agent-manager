---
id: guide/agents-and-automation
kind: guide
summary: Agent tools in UAM: spawned Threads, inter-thread messages, subagents, charts, forms, cards, published pages, and routines.
status: current
topics: [agents, subagents, messages, charts, forms, cards, publish, routines, pipelines]
covers:
  - internal/web/create_task.go
  - internal/web/handoff.go
  - internal/web/messages.go
  - internal/web/charts/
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

Copilot can split work, start other work and repeat work. Ask for it in your own
words. This table helps you to choose.

| You want | Ask for |
|---|---|
| Parts of one task at the same time | [[#Subagents]], for example "Use subagents to check each package". |
| Separate work with its own conversation, branch and budget | [[#Threads started by an agent|A new Thread]]. |
| Two Threads that talk to each other | [[#Messages between Threads]]. |
| The same work each day, or after an event | [[#Routines|A routine]]. |
| A reaction to a failed pipeline or a review | [[#Failed pipelines]]. |
| A picture of data, a form or a web page | [[#Charts]], [[#Forms]], [[#Published pages]]. |

All of this can cost credits. See [[guide/usage-and-budgets#Budget]].

## Reading UAM

Ask an agent what another Thread changed, what you decided before, or how much
of its budget is left. It can read the Threads, the routines and the pipeline
state of its Project.

**An agent can search conversations and read user prompts and replies** of its
Project. In a Thread in Allow all that you started, the main agent and its
subagents can read all Projects. Think of this before you write private data in
a Thread.

UAM warns an agent when it edits a file that another active Thread also edits.
The record can be incomplete, so a match is a hint and not a proof.

## Acting through UAM

Ask the main agent to add a Project by its folder. In Safe and Assisted, UAM asks
you first, and the folder must be under the home folder. In Allow all, the main
agent of a Thread you started can add any folder without a question.

Subagents have read-only access through the UAM tool. A Thread's main
agent can rename its own Thread, add or tighten its budget, pin or
unpin its own charts and end a message link. Only you can raise or remove
the budget. In Allow all, the main agent of a Thread you started can request a specific increase before it reaches the
limit. You decide on the card.

Ask the main agent of a Thread you started to create, change, pause, start
or delete a [[#Routines|routine]] of its Project. In Allow all it does so
without a card, unless the Thread has a budget: routine runs spend outside
it. In Safe and Assisted, one card shows the schedule, mode, model and first
message. A routine it creates or changes never gets a higher mode than the
Thread.

An agent can settle or archive Threads it started. If unsaved Git work
blocks that action, inspect the changes yourself before deciding what to
keep. See [[guide/threads#Settle, archive, and delete]].

## Threads started by an agent

Name the Project, the task and, if it matters, the branch to start from. For
example: "Start a new Thread in the docs Project to check links on the release
branch. Report back here when it finishes."

Ask for a Thread when you want a separate conversation. Delegating,
working in parallel and changing another Project do not imply a new Thread.
Subagents work inside the current Thread and count against its budget.
They report missing resources to the main agent. A child Thread can ask
its parent for help, but it cannot start a Thread or delegate further.

In **Allow all**, the main agent in a Thread you started can make changes
across Projects directly. It also starts Threads without a launch card:
"Make a Thread for each of these four" starts all four, and the agent can
start one itself when work needs its own conversation. A budget always
requires your approval to start a Thread outside it. See
[[guide/approvals-and-safety#Launch confirmations]].

In **Safe** and **Assisted**, you review every requested launch. On **Start a new
thread**, check the Project, the folder, the model, the mode and the first
message. Then choose **Start thread**. **Use subagents instead** keeps the work
here.

What to know about a child Thread:

- **Folder.** In the Project of its creator, it normally gets a new worktree and
  branch. It commits there. The creator merges when you agree. In another
  Project, it works in that Project's own folder, unless the agent asks for a
  worktree.
- **Permissions.** It starts in Safe, or in Allow all if its creator is in Allow
  all. If the creator then leaves Allow all, the child goes back to Safe and stays
  there. A child whose mode you set yourself keeps it.
- **Spending.** It has no budget. Set one in the child. If the creator has a
  budget, UAM asks you before the child starts.
- **Model.** It uses the model and effort of its creator, unless the agent names
  others.
- **Number.** One creator can have five active children. A finished child counts
  until you settle, archive or delete it.
- **Limits.** A child cannot start Threads or subagents. It can ask its creator
  for help.

The creator gets a note about questions of the child and about its result. By
default, the note waits for the creator's next step. If the agent asked for it,
the result starts a new turn. Open the child's entry in the conversation to
follow it or to answer it.

**Settings → Threads → Conversation → Report child Threads' checks and merge
conflicts** adds failed checks, conflicting files and a merge order to that note.
It changes no branch. It is off by default.

## Messages between Threads

Threads can send each other messages.

1. Turn on **Settings → Features → Thread messaging**. It is off by default.
2. Reopen the conversations that are to use it.
3. Tell the agent which Thread to write to.

A Thread and the child it started are linked at once. For other pairs, UAM asks
you at the first message. Choose **Allow**. If one of the Threads works without
you, choose **Link and allow**.

A pair can send six messages, replies included. Then UAM asks you again. You can
change this number (even, 2 to 40), end the pair with **Unlink** or block it with
**Deny** in **Linked threads**.

**Each Thread pays for its own work.** A message that starts a turn gets the last
reply of that turn by itself. If no reply comes, look at **Linked threads** and at
the queue and the budget of the other Thread. Settling or archiving a Thread ends
its links.

## Subagents

Subagents work inside the Thread, at the same time, and use its budget. You can
talk to the main agent while they work.

- Open **Agents** in the work column to see each one: its task, its steps, its
  permissions and its result.
- **Stop** on a subagent ends only that one.
- To change its task, tell the main agent.

When a subagent finishes, the main agent can start a new turn. So a Thread can
work again after its reply.

## Background tasks

Commands can run on after the turn, for example a server. The work column lists
them. Select one to see its output. Copilot does not keep the output for ever, so
save what you need.

The square stops a command. **Stop requested** means that it still runs. If
Copilot refuses to stop it, **it may still be running even after UAM stops
counting it**. End it on the machine.

## Charts

Ask for a chart and say what to compare, for example "Show commits per day for
the last month". **Chart tools** shows the numbers as a **Table** or as **Data**
that you can copy.

**Pin to project** keeps the chart with the Project, up to 12 of them. Open them
with **Pinned charts** in the Thread's menu. A pinned chart does not change by
itself. Unpinning deletes its numbers.

An older chart can have a command. **Pinning approves that command** for
**Refresh**. Read it first. Refresh runs it in the Project folder without a model.

## Forms

When the agent needs several decisions, it can ask them in one form. Each field
has a tab above the message box. **Answer** sends all fields. **Decline** tells
the agent that you do not answer. Do not type passwords in a form. UAM removes
the form when you stop the turn or UAM restarts.

## Cards (uam_surface)

An agent can show a card with a state or with buttons. **A button sends a message
to the agent, which can start work and cost credits.** What you type stays on the
card until you press a button. If the card changed before your press, UAM sends
nothing: read the new values. A Thread can have eight cards.

## Published pages

Ask the agent to publish an HTML file, or a folder with an `index.html`, from the
Thread's folder. The page opens in the conversation. **Published pages** in the
Thread's menu lists all of them.

- UAM keeps a copy, so the page stays when the files are gone. A new page with
  the same title becomes a new version.
- A Thread keeps 20 pages with 10 versions each. A page can have 500 files and
  25 MiB. Deleting the Thread deletes its pages.
- A page can use the colours of UAM: `--uam-bg`, `--uam-surface`, `--uam-ink`,
  `--uam-muted`, `--uam-border`, `--uam-accent`, `--uam-success`,
  `--uam-warning` and `--uam-error`.

**Check the whole folder for private files first.** UAM leaves out `.git`,
`node_modules`, `.env` files and links, but it takes all other files. Keep the
address of a page private.

A page works in the same closed frame as a
[[guide/conversation#File previews|file preview]]: ask for one page with all its
files and relative paths. To let pages reach other hosts, see
[[guide/settings#Server|Trusted domains]]. **Do not trust a page because UAM shows
it.** A link in it can send data to any host.

## Routines

A routine starts a Thread with the same message at set times.

1. Choose **New thread → New routine**.
2. Choose the Project, a name, the message, the time and the model.
3. Check the mode, the folder and the limits. Choose **Create routine**.
4. Choose **Run now** in the list to try it.

**All routines** in the same menu lists them. The menu of a routine has **Pause**,
**Edit**, **History** and **Delete**.

A good first routine looks for flaky tests every weekday and reports new
failures. Daily, weekday and
weekly schedules use the **server's local time**. Hourly intervals range
from 1 to 24 hours. On a day when the clock skips the time, the run starts
at the change; when the time comes twice, it starts at the first one.

Choose **Once, on a date** for work that starts one time, such as tonight
at 02:00, or on Monday morning when the quota is new. The time must be in
the future. After it the routine stays in the list as done, for example
"Ran 24 Dec, 02:00" with the result, and doesn't run again. **Edit** it with
a new date or time to set it again.

**New routines default to Allow all.** UAM approves eligible requests
without you. Choose **Safe** if you want to review them. Waiting for your
answer still uses the run's time allowance.

**Autopilot** lets a run continue turn after turn. It is off by default and costs
more. A routine can use it also when Autopilot is off in Settings.

**Runs in** decides the folder.

- **Project folder** uses the branch and the local changes that are there.
- **New worktree** gives each run its own branch and
  [[guide/git-and-gitlab#Worktree setup|prepares it]]. When ten earlier
  worktrees are still there, UAM skips the run. Settle old Threads to free them.
- In **No Project**, each run gets an empty folder.

| Limit | Default |
|---|---|
| **Daily run limit** | 24 |
| **Stop a run after** | 30 minutes, with the time that a run waits for you |
| **Budget for each run** | None |

UAM skips a run while the Thread of the last run still works. Each try to start a
Thread counts for the daily limit, also **Run now** and a try that fails. Skipped runs
do not count. **History** shows the last 100 runs with their Threads. To stop a run,
stop its Thread. **Pause** only stops new runs.

After downtime UAM catches up once for missed scheduled runs. A one-time
routine still runs up to 12 hours after its time. Later it shows as
**Missed**, and you can use **Run now**. An interrupted
run is marked failed and isn't replayed. Deleting a routine removes its
history but leaves its Threads. Removing a Project removes its routines.

### Event routines

A routine can also start when something happens in the repository.

1. Turn on **Settings → Features → Event triggers for routines**. It is off by
   default.
2. In the routine, choose the event under **When**: an issue gets a label, a pull
   or merge request opens, or a pipeline fails on the default branch.

UAM needs `gh` for GitHub, or access to GitLab, and an `origin` that names the
repository. It looks every five minutes and starts one run for each new event.
Events from before you made or resumed the routine do not count. Many events at
once can push older ones out. An event waits while the last run works. **If UAM skips
its run because of a limit, the event does not come again.**

UAM leaves out requests from forks. It counts a label only from a person with
triage rights on GitHub or the Reporter role on GitLab. **Use Safe for public
repositories.** Anybody can write the title of an issue.

## Failed pipelines

UAM can give a failed pipeline back to the Thread that pushed the branch.

**Settings → Threads → Pipelines & reviews** has separate switches for
failures, reviews and merges. All start off.
Enabling **Send failed pipelines back to the Thread** can start a paid
turn that edits files, commits and pushes a fix. The agent is asked to
stop if the branch didn't cause the failure. **Show log** reveals the
excerpts sent to it.

- **GitHub:** UAM reads the runs of the pushed commit, on a branch that is not
  the default one, and waits until they end.
- **GitLab:** UAM uses the
  [[guide/git-and-gitlab#GitLab links and pipelines|pipeline]] of commits that
  the Thread made. It leaves out failures of the runner.

Failures and review comments share a limit of **two automatic rounds before your
next message**. No round starts while the Thread works, has waiting messages or
reached its budget. **Stop** ends a round and holds the next ones until you write.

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
