---
id: guide/agents-and-automation
kind: guide
summary: Agent tools in UAM: spawned Threads, inter-thread messages, subagents, charts, forms, published pages, and routines.
status: current
topics: [agents, subagents, messages, charts, forms, publish, routines, pipelines]
covers:
  - internal/web/child_card.go
  - internal/web/child_notes.go
  - internal/web/create_task.go
  - internal/web/host_calls.go
  - internal/web/handoff.go
  - internal/web/messages.go
  - internal/web/charts/
  - internal/web/artifacts.go
  - internal/web/artifact_bundle.go
  - internal/web/bundle_process.go
  - internal/web/whole_page.go
  - internal/web/routines/
  - internal/web/autopilot_start.go
  - internal/web/routine_core.go
  - internal/web/ci_loop.go
  - internal/web/codehost/actions.go
  - internal/web/review_loop.go
  - internal/web/codehost/events.go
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
Project. In a Thread in Allow all, the main agent and its subagents can read all
Projects. The Threads of routines and of automatic investigations cannot. Think of this
before you write private data in a Thread.

UAM warns an agent when it edits a file that another active Thread also edits.
The record can be incomplete, so a match is a hint and not a proof.

## Acting through UAM

Ask the main agent to add a Project by its folder. In Safe and Assisted, UAM asks
you first, and the folder must be under the home folder. In Allow all, the main
agent can add any folder without a question. The Threads of routines and of automatic
investigations cannot add one.

The main agent can also change these things in UAM. Subagents can only read.

- **Its own Thread:** the name. It can add a budget or make it smaller. Only you can
  raise or remove one. In Allow all, it can ask you for more before the
  limit, but not in the Thread of a routine or of an automatic investigation. You decide
  on its question.
- **The [[#Routines|routines]] of its Project**, not in an automated run: create,
  change, pause, start and delete them. In Allow all this needs no question, except where
  [[guide/approvals-and-safety#Launch confirmations|a new Thread needs one]], for
  example when the Thread has a budget, because the runs spend outside it. To pause or
  delete never needs one there. In Safe and Assisted, one question shows the time, the mode,
  the model and the message. A routine never gets a higher mode than the Thread that
  writes it.
- **The Threads that it started:** settle and archive them. If unsaved Git work blocks
  this, look at the changes yourself. See
  [[guide/threads#Settle, archive, and delete]].

## Threads started by an agent

Ask for a Thread when you want separate work with its own conversation. Name the
Project, the task and, if it matters, the branch to start from. For example: "Start a
new Thread in the docs Project to check links on the release branch. Report back here
when it finishes."

If you say "delegate" or "in parallel", or if the work is in another Project, the agent
does not start a Thread for this reason. It uses [[#Subagents]] or works there itself.

In **Allow all**, the main agent of a Thread starts Threads without a
question. "Make a Thread for each of these four" starts all four. The agent can also start
one by itself when work needs its own conversation.
[[guide/approvals-and-safety#Launch confirmations]] tells when UAM still asks.

In **Safe** and **Assisted**, you review every requested launch. On **Start a new
thread**, check the Project, the folder, the model, the mode and the first
message. Then choose **Start thread**. **Use subagents instead** keeps the work
here.

What to know about a child Thread:

- **Folder.** In the Project of its creator, it normally gets a new worktree and
  branch. It starts from the branch of its creator, or from the default branch of
  origin when the creator works in the Project folder and has no commits of its own
  there. It commits there. The creator merges when you agree. In another
  Project, it works in that Project's own folder, unless the agent asks for a
  worktree.
- **Permissions.** It starts in Safe, or in Allow all if its creator is in Allow
  all. If the creator then leaves Allow all, the child goes back to Safe and stays
  there. A child whose mode you set yourself keeps it.
- **Spending.** It has no budget. Set one in the child. If the creator has a
  budget, UAM asks you before the child starts.
- **Model.** It uses the model and effort of its creator, unless the agent names
  others.
- **Number.** There is no limit. Each Thread spends, so a large number can cost much.
  You can [[guide/threads#Threads that wait to start|limit how many work at the same time]].
- **Rights.** A child can do what a Thread that you started can do. It can also start
  Threads and change routines.
- **Group.** All Threads that come from one Thread are in one group, also the children of
  a child.
- **Subagents and Threads.** A child starts them only when you, or its task, ask for them.
- **Questions.** Its question to its creator is in its last reply.

The creator gets a note about questions of the child and about its result. By
default, the note waits for the creator's next step. If the agent asked for it,
the result starts a new turn. A child that waits for an answer of its creator is not
finished: UAM sends no note until it is.

**Threads** in the work column has each child with its state. Select it to open the child.
If the child asks you something, its question is there with **Answer**. The end of a child
is in the details of the turn: its name, how it ended and the first words of its last
reply. Select the name to open the child. Select the rest of the line to read the reply.

The note also has failed checks, conflicting files and a merge order, from a check that
changes no branch.

## Messages between Threads

Main agents can ask each other questions across Projects. **Settings → Features →
Thread messaging** is on by default. You can turn it off there. If you turn it on
again, an open conversation gets the tool the next time it opens.

Tag the Thread: type `@` and its name in your message, and say what to ask. **An agent can
start a message only to a Thread that you tagged in its conversation, or that it started
itself.** UAM refuses all others, also from a started Thread to the Thread that started it. A
tag holds for the whole conversation. An answer needs no tag.

UAM does not ask you about each message, and the permissions of the two Threads do not
matter: your tag is the permission. The other Thread works with its own permissions. Thus
an agent in **Safe** can ask a Thread in **Allow all** to do work that you do not approve
step by step. Tag such a Thread only if you want that.

What to know:

- **The answer always comes back.** The last reply of the turn that a message started is
  the answer.
- **No answer.** If the other Thread is stopped, fails or reaches its budget, the
  sender gets a note that says so.
- **In Allow all, the other Thread does what the message asks** and does not ask you to
  approve it. It can also start Threads for it. What needs you in Allow all still needs you.
- **Now or later.** If the other Thread works, the agent chooses: the message joins the
  running turn, or it waits for a turn of its own. Say which one you want. If the agent
  does not choose, your setting for messages during a turn decides.
- **A message gives no authority.** The agent reads that it comes from another agent and
  not from you.
- **Limits.** Only main agents send. A Thread that you stopped, or that is at its budget,
  cannot send. No agent can write to a settled Thread: only your message opens it again.
- **Each Thread pays for its own work.** UAM does not limit how many messages two Threads
  send each other, also in Allow all: if the agents go on, only a
  [[guide/usage-and-budgets#Budget|budget]] or **Stop** ends it.

Incoming messages and replies appear in the conversation, and so does each answer that
the agent gives to another Thread. What the agent thought is in the details of the turn. Select
the name at the start of a message to open the sender. The name follows the current name when
you rename the Thread. A message that waits is above the message box. You can cancel it there.

An agent can also stop a Thread that it started, for example when you change the plan. The
Threads below that one stop too. The stopped Thread says which Thread did it, and the next
message starts it again. Only you can stop any other Thread.

## Subagents

Subagents work inside the Thread, at the same time, and use its budget. The agent starts
them only when you ask for them. You can talk to the main agent while they work.

- Open **Agents** in the work column to see each one: the first lines of its result, its
  model, its effort and its permission. **Open the conversation** shows all of it.
- **Stop** on a subagent ends only that one. No new work starts: UAM tells the main agent with
  your next message, or with its next step if it works. The details of the turn show this note.
  If the stop fails, a red line below the head of the subagent says why.
- To change its task, tell the main agent. Its message appears in the subagent's
  conversation. **Waits for its next step** means the subagent has yet to read it.
- A running subagent can send a finding or question to its main agent. Select
  the name at its start to open the sender. The main agent receives the report
  at its next tool call or prompt. The report alone does not start a turn.

When a subagent finishes, the main agent can start a new turn. So a Thread can
work again after its reply.

The turn's line in the conversation gives the number of subagents. Where the main agent
gets the result, the details show one line: the name of the subagent, **finished**,
**failed** or **stopped**, the first words of the result, and how long it worked. Select
the name to open the subagent's view. Select the rest of the line to read the result. If
more than one ended at the same time, the line gives their number and opens to one line
for each. There is no line for a result that the main agent waited for.

## Background tasks

Commands can run on after the turn, for example a server. **Commands** in the work
column lists them. Select one to see its output. Copilot does not keep the output for ever, so
save what you need.

Open a command and choose **Stop** (or **Stop…** in **Terminal**) to end it.
**Requested** or **Stop requested** means that it still runs. If
Copilot refuses to stop it, **it may still be running even after UAM stops
counting it**. End it on the machine.

## Charts

Ask for a chart and say what to compare, for example "Show commits per day for
the last month". **Chart tools** shows the numbers as a **Table** or as **Data**
that you can copy.

A chart takes its colors from the look of the page. A color in a chart option
changes to the nearest color of the look and keeps its meaning: red for a fault,
green for success.

## Forms

When the agent needs several decisions, it can ask them in one form. The form takes
the place of the message box. Each agent question needs an answer by default.
You can skip a field marked **Optional**. **Answer** becomes available when
all required answers are valid.
**Decline** tells the agent that you do not answer. **Cancel** in **⋯** closes the form
of a server without an answer. Do not type passwords in a form. UAM removes the form
when you stop the turn or UAM restarts.

## Published pages

Ask the agent to publish an HTML file, or a folder with an `index.html`, from the
Thread's folder. The conversation shows the start of the page as a picture. Choose
**Open**, or select the picture, to read and use the page in the panel. An older
version, and a file that is not HTML, is one row with **Open**.

In the panel, **version** has the other versions, and the **…** menu has **Read again**,
**Download**, **Source**, **Phone width** and **Delete this version**. The work column
has the newest five pages of the Thread below **Published pages**, which opens
[[guide/conversation#Side panels|Files]] with all pages and versions.

- UAM keeps a copy, so the page stays when the files are gone. A new page with
  the same title becomes a new version.
- A Thread keeps 20 pages with 10 versions each. A page can have 500 files and
  25 MiB. Deleting the Thread deletes its pages.
- A page can use the colours of UAM, which follow its look and its theme: `--uam-bg`,
  `--uam-surface`, `--uam-ink`, `--uam-muted`, `--uam-border`, `--uam-accent`,
  `--uam-success`, `--uam-warning` and `--uam-error`.

**Check the whole folder for private files first.** UAM leaves out `.git`,
`node_modules`, `.env` files and links, but it takes all other files. Keep the
address of a page private.

A page works in the same closed frame as a
[[guide/conversation#File previews|file preview]]: ask for one page with all its
files and relative paths. UAM sends the page together with the style sheets, scripts,
pictures and fonts that its HTML and CSS name, up to 16 MiB, so it opens whole behind a
sign-in proxy. A file that only a script asks for, a video, or a file above this limit
can be missing there. UAM leaves a style sheet or a script as it is if it needs too much
memory or time to read, and tells the agent. To let pages reach other hosts, see
[[guide/settings#Server|Trusted domains]]. **Do not trust a page because UAM shows
it.** A link in it can send data to any host.

## Routines

A routine starts a Thread with the same message at set times.

1. Choose **New thread**. Below the message box, open **Start now** and choose **On a
   schedule: new routine…**.
2. Enter the message. If you leave **Name** empty, UAM uses the first words.
3. Check the Project and folder. Open the model menu for the model, permissions
   and **Autopilot**. Set the time and limits. Choose **Create routine**.
4. Choose **Run now** in the list to try it.

**All routines** on [[guide/threads#Home|Home]] opens all routines: failures first,
paused routines last. Filter by Project to start a new routine there. If you close the
form, **New routine** with the same filter brings back the draft until you reload.

Open a row to change the routine or see its runs. UAM saves a field when you
leave it and a choice when you make it. **Undo** reverses the last change.
Use the switch to pause or resume. The row menu also has **Run now**, **Edit**,
**History** and **Delete**. After **Delete**, choose **Undo** before the row
goes away or you leave the page. If deleting fails, the row comes back with the reason.

A good first routine looks for flaky tests every weekday and reports new failures. You
can also ask the agent of a Thread to [[#Acting through UAM|make a routine]].

**When** has these times. They use the **local time of the server**.

- **Every day**, **Every weekday**, **Every few hours** (1 to 24) or **Once a week**.
  When the clock changes and skips the time, the run starts at the change. When the time
  comes two times, the run starts at the first one.
- **Once, on a date** is for work that starts one time, such as tonight at 02:00, or
  Monday morning when the quota is new. The time must be in the future. After the run,
  the routine stays in the list with its result, for example "Ran 24 Dec, 02:00". It
  does not run again until you **Edit** it and give a new time.

**New routines default to Allow all.** UAM approves eligible requests
without you. Choose **Safe** if you want to review them. Waiting for your
answer still uses the run's time allowance.

**Autopilot** lets a run continue turn after turn. It is off by default and costs
more. A routine can use it also when Autopilot is off in Settings.

**Subagents** lets a run start [[#Subagents|subagents]] when the message asks for them.
It is off in a new routine, because each subagent costs more while nobody watches.
The switch counts until the run ends, also for what you write during the run. You can
change it while a run works. After the run, its agent can use subagents when you ask
for them, as in any other Thread.

**My computer** and **My browser** let a run use [[guide/my-computer|your own computer]] and
[[guide/my-browser|the browser on it]]. **High risk:** a run works while nobody watches, and
a command on your list runs without a question, also in Safe. Both are off in each routine
until you turn them on. The form shows a switch only while its feature is on in
**Settings → Features**. Agents cannot turn them on.

These two also count until the run ends. If you turn one off during a run, UAM ends the
command or the connection at once. If you turn one on, the next run has it. After the run,
its Thread is like any other when its conversation opens again. The
[[guide/my-browser#Browser on the server|browser on the server]] needs no switch.

Choose the folder beside the model.

- **Project folder** has the branch and the local changes that are there.
- **New worktree from …** gives each run its own branch, from the default branch of origin
  or from the Project folder's branch, and
  [[guide/git-and-gitlab#Worktree setup|prepares it]]. You cannot select another
  branch. When ten earlier
  worktrees are still there, UAM skips the run. Settle old Threads to free them.
- In **No Project**, each run gets an empty folder.

| Limit | Default |
|---|---|
| **Runs a day** | 24 |
| **Minutes for a run** | 30 minutes, with the time that a run waits for you |
| **AI credits for a run** | None |

UAM skips a run while the Thread of the last run still works. Each try to start a
Thread counts for the daily limit, also **Run now** and a try that fails. Skipped runs
do not count. **History** shows the last 100 runs with their Threads. To stop a run,
stop its Thread. **Pause** only stops new runs.

If UAM was off at the time of a run, it does the run once at the next start. For
**Once, on a date**, it does this up to 12 hours late. Later than that, the routine
shows **Missed**: use **Run now**. A run that a stop of UAM interrupts counts as failed
and does not start again. If you delete a routine, its Threads stay, but its history
goes. If you remove a Project, its routines go too.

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

Turn on **Settings → Git and pipelines → Failed pipelines**. It is off by default. UAM then sends the failed jobs to the Thread. This starts
a turn that costs credits, and the agent can edit files, commit and push. It stops if its
branch did not cause the failure. Select the step in the conversation to read the log that UAM sent.

The Thread of an automatic investigation never has [[guide/my-computer|your computer]] or
[[guide/my-browser|your browser]].

To follow one request up to its merge, use [[guide/git-and-gitlab#Ship|Ship]].

- **GitHub:** UAM reads the runs of the pushed commit, on a branch that is not
  the default one, and waits until they end.
- **GitLab:** UAM uses the
  [[guide/git-and-gitlab#GitLab links and pipelines|pipeline]] of commits that
  the Thread made. It leaves out failures of the runner.

Failures and review comments share a limit of **two automatic rounds before your
next message**. No round starts while the Thread works, has waiting messages or
reached its budget. **Stop** ends a round and holds the next ones until you write.

## Review comments and merging

**Settings → Git and pipelines → Review comments** asks the agent to address new
unresolved feedback, push justified changes and explain disagreements.
Select the step in the conversation to read the comments that UAM sent. It considers reviewers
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
