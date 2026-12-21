---
id: guide/approvals-and-safety
kind: guide
summary: Approvals, questions, Allow all, Assisted, Autopilot, execution modes, git guard, and docked Terminal.
status: current
topics: [approvals, safety, allow-all, assisted, autopilot, git-guard, terminal]
covers:
  - internal/adapter/copilot/sandbox.go
  - internal/adapter/copilot/git_rules.go
  - internal/web/command_runner.go
  - web/e2e/act-permissions.spec.ts
  - web/e2e/act-autopilot-setting.spec.ts
  - web/e2e/workspace-terminal.spec.ts
---

# Approvals and safety

Part of [[guide/index]].

## Approvals and questions

New Threads start in **Safe** unless you change the default in Settings →
New threads. In Safe, UAM leaves permission requests for you. Copilot
can run some actions without requesting permission. UAM and provider
rules can also refuse an action before you see a card.

Open the Thread marked as needing input. Choose **Show** if the request
is out of view. Review the command, path, proposed changes or URL and
any reason the agent supplied. Choose **Allow once** or **Deny**.
When Copilot offers **Allow for this session**, read its scope first.
It can cover later actions without another prompt.

A pending request can wait while you disconnect. The first answer from
any tab wins. If automatic approval fails, UAM reports it and retries
once if the request still qualifies. You can answer a pending request
yourself.

For a question, check the preselected recommendation before pressing
Enter or **Answer**. You can select an option, tick multiple choices
when offered, or type your own answer. Typing replaces your selection
and selecting replaces your text. Double-clicking an option confirms it,
as **Answer** does. **Decline** dismisses the question.
Your previous draft returns when the question is settled. When Copilot
accepts images for the question, you can attach images to your answer or
send images alone as the answer. Attach other files afterwards.

When the agent asks several questions at once, each one gets a tab above
the message box, and the message box answers the open tab. A tab shows a
tick once you have opened it and it has an answer. A recommendation you
have not looked at yet shows as **Recommended picked**. Clicking an option
opens the next question you have not answered. Double-clicking opens the
next question you have not opened, or sends the answers once you have
opened them all. Enter or **Answer** sends every answer at once.

Ordinary questions wait for you even in Allow all, unless
[[#Allow all switches|Allow all takes recommended choices]] is on. An unanswered
**Fusion fallback** in an unattended Thread or routine declines after
ten minutes, sooner if the provider resets earlier, with a minimum
wait of two minutes.

## Native planning

Use `/plan` to plan with Copilot. At **Plan ready**, choose **Read plan**
and check **Show changes** after a revision. Type feedback to clear the
proposed action and request a revision. To proceed, check the selected
action and press **Approve plan** or Enter. **Leave planning** exits
without implementing the plan.

Approving a plan preserves the Thread's permissions. Both **Implement
in autopilot** and **Implement with subagents** require Autopilot enabled.
In an Allow all Thread, the app asks for confirmation before switching
into Autopilot.

## Allow all

**Only use Allow all if you trust the agent and its subagents with your
Linux account, files and credentials.** They can run shell commands,
change files, read outside the Project and fetch URLs without asking.

In a Thread you started, the main agent can also edit files and run Git
across Projects, register a Project anywhere the service can work, and
create missing folders. This includes paths outside the service user's
home folder. A subagent, child Thread or routine run keeps its existing
Project restrictions, even when it inherits Allow all.

Switching to **Allow all** (`/yolo`) can immediately approve a waiting
request. UAM chooses **Allow once** for each eligible request, including
those in [[#Never automatic]]. The conversation marks automatic approvals.
Switching back to Safe affects future requests and cannot undo approvals.

Requests requiring human approval under organisation policy and requests
the integration cannot interpret still wait for you. Allow all does
not override outright refusals such as the [[#Git guard]].

### Allow all switches

Settings → Conversation → High risk has two switches for Allow all.

- **Allow all starts threads without asking** is on by default. The main
  agent can launch a Thread in its own Project, another Project, or a new
  folder. Turn this off to review each launch. A Thread with a budget
  always asks before spending outside it. Older versions omitted the
  setting when off, so check this switch after upgrading if you want
  launch confirmations.
- **Allow all takes recommended choices** is off by default. When on,
  the agent takes its recommended choice for reversible work in its own
  Project and tells you which choice it took. Deleting data, pushing,
  merging and spending outside a budget still need your authorization.
  A Thread picks up a change at its next turn. Questions it does ask
  still wait for you.

## Assisted

A reviewer model evaluates permission requests. UAM automatically
allows a request only if the configured reviewer approves and UAM's
own checks permit it. A negative or missing review leaves the decision
to you.

UAM instructs the reviewer to ask before reading credentials outside
the working directory, deleting files outside it, pushing to main or
master, force pushing, or sending repository contents to a host you
didn't name. These are instructions to a model. The separate checks
below apply even if the reviewer approves.

If you set Assisted as the default and the CLI, policy or reviewer
cannot support it, new and imported Threads start in Safe. Check the
mode after importing. Routines cannot use Assisted. After a failed mode change,
automatic approvals pause if UAM cannot confirm the current mode.
If you retry Assisted and the CLI confirms it is off, check the
menu for a return to Safe.

## Never automatic

In Safe and Assisted, UAM reserves these requests for your decision.

- Credentials and private folders, including SSH keys, cloud and Git
  sign-ins, live `.env` files, tokens and private UAM or Copilot data.
  Starting a Thread in your home folder does not exempt them.
- Shell commands and fetches that appear to contact UAM itself.
- Commands UAM cannot fully interpret. Variables, wildcards and changes
  of directory can make a seemingly harmless command need approval.

If the Assisted reviewer approves one of these requests, its card shows
the review and says why the request still waits for you.

UAM checks shell commands before they run and can require approval
even when Copilot would normally skip the prompt. The following cases
can end in a refusal **without a card**.

- Keys sent to a running shell cannot wait for approval. If they contain
  a protected command, have the agent submit it as a separate command.
  Do the same if UAM cannot match a command to its approval request.
- If too many commands already await approval, answer pending requests
  before trying another.

Repeated policy refusals can also block a whole kind of action. For
example, if provider rules deny two shell requests, UAM refuses further
shell attempts in that Thread. Check the rules before retrying.

These checks inspect command text. They cannot predict everything a
shell will do or isolate it from your account.

## Execution mode

The toolbar shows permissions and execution together. **Safe · Interactive**
keeps you involved in both. **Plan** is for reviewing a proposed approach.
**Autopilot** lets Copilot continue working across turns. Safe still
holds permission requests in Autopilot. **Execution unknown** means
the current execution mode could not be confirmed. A new Thread's draft
offers the same choice, and Autopilot then starts before the first message.
When an automatic continuation gives no reply and makes no tool call, UAM
ends the run there. Copilot would otherwise continue up to its limit of
continuations with nothing to show.

**Allow all · Autopilot** combines continued execution with automatic
permission grants. UAM asks you to confirm this combination, including
when you enter it through a command or plan review.

## Autopilot is a high-risk setting, off by default

Enable it in Settings → Conversation → High risk → **Autopilot**.
While disabled, UAM refuses commands such as `/autopilot` or `/goal`
that would start it and withholds the corresponding plan actions.
[[guide/agents-and-automation#Routines]] have their own Autopilot choice.

Turning the setting off lets the current run finish. To end it now,
use **Stop**, which also works between turns and pauses queued follow-ups.
Check for cancellation errors and any remaining background work.

With Autopilot disabled, UAM leaves Autopilot before the next message
starts a turn. If the mode is unknown, it first requests Interactive.
If that fails, UAM withholds the message and reports why. A steer
already reaching Copilot as the run ends can still start another turn
in the previous mode.

## Git guard

UAM refuses common Git commands that could lose work or bypass checks.
Follow the alternative in the refusal. Stage specific paths instead of
`git add .`, avoid blanket restores and hard resets, and use a named
stash with explicit paths. Unprotected force pushes, remote branch
deletion and `--no-verify` can also be refused.

Threads sharing a checkout share its index and branch even from
different subfolders. While another unfinished Thread shares them,
avoid branch changes, `git commit -a`, unscoped `git add -u` and
stashing without paths. Commit only your files.

A Thread in its own worktree should stay on its branch. UAM checks
direct Git commands for changes of checkout, but cannot follow every
directory change inside a shell. If the creating Thread will merge
the branch, commit there and report back. Pushing or opening a pull
or merge request from the child is refused.

In Allow all, the main agent of a Thread you started can use Git options
such as `-C` to target other folders, including other Projects.
The Git safeguards above still apply. Other agents stay in their
worktree or, when working in the Project folder, can target other
folders outside registered Projects.

## Additional folders

Copilot handles access outside the Thread's folder. For a single request,
choose **Allow once** or **Deny**. For repeated access, open **Tools → Folders**
or **Manage folder access** on an eligible path request. Browse or enter
the full path to an existing folder. Choose **Allow for this Thread** or
**Allow for this Project**. You can also manage Project grants in **Edit project**.

**Only grant access to folders you trust.** Copilot can read and change
files below the folder and load its skills and agents. Project grants
apply to existing and future Threads and routines. No Project supports
individual Thread grants only. A grant saves immediately and survives
reopening. Answer any pending request separately. Copilot can still ask
about a command or refuse it under its own policy.

Choose **Revoke** beside a grant when the affected Threads are idle.
UAM disconnects affected idle conversations and uses the remaining grants
when they reopen. A grant in another scope or to a parent folder can
still provide access. Revoking a grant does not undo earlier work.

In Safe and Assisted, UAM refuses direct edits, file creation and patches
in a different registered Project, including its tracked worktrees.
Folder grants do not change that rule. The agent can request a Thread in
the other Project. In Allow all, the main agent in a Thread you started
can work there directly. Shared specs repositories keep their separate
Project folders in every mode.

Changes outside the Thread's folder may be missing from **Changes**.
**Shell commands can write across Project boundaries.** The Git guard
checks common commands and cannot isolate a shell.

## Blocked web hosts

If a fetch returns 401, 403, 407 or 451, UAM skips that host and
first path segment for four days. A 429 blocks it for ten minutes.
Two blocked segments can block the entire host. Blocks affect every
Thread and survive restart. Use another source or wait until the time
in the refusal.

## Terminal

**Off by default. Enabling Terminal gives everyone signed in a shell
as the service user, with that user's credentials and without agent
approval checks.** Enable it only if you would grant every token holder
that access.

In Settings → Server → UAM and access, enable **Terminal**, then open
it from the Thread header. Check the displayed directory before running
anything, especially after switching Threads. The panel stays open.
Use the new Thread's Terminal button to move to its Project or worktree.

Each command runs in a fresh shell. The directory follows `cd`, but
variables and functions do not persist. Interactive prompts and
full-screen programs cannot read input. Check the log for errors or
refusals.

**Stop** or Ctrl+C with nothing selected ends the command and its
process group. Closing the panel, reloading, losing the connection,
disabling Terminal or stopping UAM also ends the command. You cannot
reattach.
