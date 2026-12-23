---
id: guide/approvals-and-safety
kind: guide
summary: Approvals, questions, Allow all, Assisted, Autopilot, execution modes, git guard, and docked Terminal.
status: current
topics: [approvals, safety, allow-all, assisted, autopilot, git-guard, terminal]
covers:
  - internal/adapter/copilot/sandbox.go
  - internal/adapter/copilot/git_rules.go
  - internal/web/terminal/
  - web/e2e/act-permissions.spec.ts
  - web/e2e/act-autopilot-setting.spec.ts
  - web/e2e/workspace-terminal.spec.ts
---

# Approvals and safety

Part of [[guide/index]].

## Approvals and questions

New Threads start in **Safe** unless you change the default in **Settings
→ Threads → New threads**. In Safe, UAM leaves permission requests for
you. Copilot can run some actions without requesting permission. UAM and
provider rules can also refuse an action before you see a card.

Open the Thread marked as needing input. Choose **Show** if the request
is out of view. Review the command, path, proposed changes or URL and
any reason the agent supplied. In Assisted, a command without a reason
can show Copilot's summary of what it does. A model writes that summary,
so check the command itself. Choose **Allow once** or **Deny**.
When Copilot offers **Allow for this session**, read its scope first.
It can cover later actions without another prompt.

A pending request can wait while you disconnect. The first answer from
any tab wins. If automatic approval fails, UAM reports it and retries
once if the request still qualifies. You can answer a pending request
yourself.

A question, plan or request that just appeared ignores Enter for a
moment, so a key you pressed for something else cannot answer it.

For a question, check the preselected recommendation before pressing
Enter or **Answer**. You can select an option, tick multiple choices
when offered, or type your own answer. Typing replaces your selection
and selecting replaces your text. Double-clicking an option confirms it,
as **Answer** does. **Decline** dismisses the question. Each option is one
line: its name, then what it does in muted text. A recommended option
says **Recommended** there. The question takes the height it needs, but
leaves a part of the conversation and the answer row in view; more
options scroll inside it. While a question
waits, **Stop** is in the **More actions** menu beside **Decline**.
Your previous draft returns when the question is settled. When Copilot
accepts images for the question, you can attach images to your answer or
send images alone as the answer. Attach other files afterwards.

When the agent asks several questions at once, each one gets a tab above
the message box, and the message box answers the open tab. A tab shows a
tick once you have opened it and it has an answer. A recommendation you
have not looked at yet shows as **Recommended picked**. Clicking an option
opens the next question you have not answered. Double-clicking opens the
next question you have not opened, or sends the answers once you have
opened them all. Enter does the same, so it never sends a recommendation
you have not seen. **Answer** sends every answer at once.

UAM asks the agent to check available context and resolve routine choices.
When a question does appear, it waits for you even in Allow all. UAM
does not select a recommended answer on your behalf. An unanswered
**Fusion fallback** in an unattended Thread or routine declines after
ten minutes, sooner if the provider resets earlier, with a minimum
wait of two minutes.

## Passwords and tokens

Turn on **Settings → Threads → Conversation → Type secrets for agents'
commands** to give a password or token to one command without writing it
in a message. It is off by default. A Thread reads the setting when it opens.
Only the main agent of a Thread you started can ask. Subagents, child
Threads and routines cannot.

- **Git, SSH and sudo.** When one of them asks for a password, the message
  box becomes a masked field that shows the prompt and the command. An SSH
  host check is a yes or a decline.
- **Other programs.** The agent can propose one command that needs a value,
  such as `npm publish`, and name the environment variable that receives
  it. UAM runs exactly the command you see, once, in the Thread's folder.
  Its output goes to the agent with the value replaced by `******`.

Read the command first. Your value goes to that command, not to the agent,
and UAM keeps no copy of it. This hides the value; it does not contain the
command:

- A command can still send the value away, save it to a file or print it in
  a changed form. UAM masks the value and its usual encodings (JSON, URL,
  hex and Base64). For Git, SSH and sudo, Copilot masks only the exact value.
- Programs that run as the same user can read the environment of a running
  command, including the commands of an agent in **Allow all**.

**Decline** gives nothing. **Stop** ends the request, or the command if it
runs already. For a command the agent proposed, a declined request is
refused if the agent repeats it, the value needs at least four characters,
and the command stops after 30 minutes. Prefer a token that expires soon
and has only the access the command needs.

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

In the menu, **Allow all** says only that it approves by itself, within
spending limits. It does more than that. In a Thread you started, the
main agent can also edit files and run Git across Projects, register a
Project anywhere the service can work, and create missing folders. This
includes paths outside the service user's home folder. The main agent
starts a new Thread only at your request. In that Thread, subagents share
the read scope and the budget. They keep their write restrictions. Child
Threads and routine runs keep their own Project restrictions, even in
Allow all.

Switching to **Allow all** (`/yolo`) can immediately approve a waiting
request. UAM chooses **Allow once** for each eligible request, including
those in [[#Never automatic]] and [[#Leaving the sandbox]]. The
conversation marks automatic approvals. Switching back to Safe affects
future requests and cannot undo approvals.

Requests requiring human approval under organisation policy and requests
the integration cannot interpret still wait for you. The [[#Git guard]]
checks destructive commands even in Allow all.

### Launch confirmations

In Allow all the main agent in a Thread you started decides how to carry
out your request. It checks files, prior decisions and available tools
before asking. It should verify the result and report important decisions.
This replaces the separate **Allow all takes recommended choices** setting.
A request to plan or review still limits the work. The agent must respect
refusals and get authorization for destructive actions, pushes, merges
and extra spending. These are instructions to the agent. UAM cannot
infer the scope of your consent from a shell command.

**Start Threads without confirmation in Allow all** is on by default
under **Settings → Threads → Conversation → High risk**. The main agent of
a Thread you started then starts each Thread you ask for, and one it finds
necessary itself, without a card. Turn it off to review every launch.
A turn that another Thread started or joined, with a message or with its
result, keeps the card until your next message starts a turn.
Stop and leaving Allow all end this at once. A creator can still have only
[[guide/agents-and-automation#Threads started by an agent|five active children]].

A Thread with a budget always asks before spending outside it. When such
a launch in Allow all also registers a Project, one card covers both
actions. Declining leaves the folder and Project list unchanged.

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
  of directory can make a seemingly harmless command need approval. So
  can a file name or address that the command puts together from pieces.

If the Assisted reviewer approves one of these requests, its card shows
the review and says why the request still waits for you.

UAM checks shell commands before they run and can require approval
even when Copilot would normally skip the prompt. It checks file tools
too, so a credential or private file still needs your approval after
**Allow for this session**. The following cases can end in a refusal
**without a card**.

- Keys sent to a running shell cannot wait for approval. UAM reads them
  line by line, with the text already on that line. If they contain
  a protected command, have the agent submit it as a separate command.
  Do the same if UAM cannot match a command to its approval request.
- If too many commands already await approval, answer pending requests
  before trying another.

Repeated policy refusals can also block a whole kind of action. For
example, if provider rules deny two shell requests, UAM refuses further
shell attempts in that Thread. Check the rules before retrying.

These checks inspect command text to stop accidents and careless
commands; they are not a sandbox, and a script that UAM cannot follow, or
that takes too much work to read, counts as not read and asks you. They
cannot predict everything a shell will do or isolate it from your account.

## Leaving the sandbox

Copilot can run commands in its own sandbox. UAM doesn't turn it on. When
it is on, an agent can ask to run a command or fetch a URL outside it, and
the request says so.

- **Safe:** the request waits for you.
- **Assisted:** the request waits for you, even if the reviewer approves
  it, unless Copilot's policy lets UAM act on that review.
- **Allow all:** UAM chooses **Allow once**. If organisation policy
  requires human approval, the request waits for you.

## Execution mode

The permission button shows the permission and then the execution mode,
such as **Safe · Autopilot**. It leaves out Interactive, the usual mode,
in which Copilot stops after each turn and waits for you. **Plan** is for
reviewing a proposed approach. **Autopilot** lets Copilot continue working
across turns. Its switch is under the permissions in the menu: off is
Interactive. When the switch cannot change, its line says why. Safe still
holds permission requests in Autopilot. **was Autopilot** means that UAM
read the mode before the conversation closed. **Execution unknown** means
the current execution mode could not be confirmed. A new Thread's draft
has the same switch, and Autopilot then starts before the first message. When an automatic continuation gives no
reply and makes no tool call, UAM ends the run there. Copilot would
otherwise continue up to its limit of continuations with nothing to show.

**Allow all · Autopilot** combines continued execution with automatic
permission grants. UAM asks you to confirm this combination, including
when you enter it through a command or plan review.

## Autopilot is a high-risk setting, off by default

Enable it in **Settings → Features → Autopilot**.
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
deletion, `--no-verify` and an empty `core.hooksPath` for one command can
also be refused. A `core.hooksPath` that names a folder of hooks is not.

In an Allow all Thread you started, the main agent checks for a safe
alternative first. When your request still requires one of these actions,
the agent can use `uam_request_approval` to ask once.

- Discard staged and unstaged changes in the current checkout. UAM
  prepares a restore to the current commit. It leaves the branch in place.
- Delete a local branch with commits outside the current branch. The
  card lists the commits. Checked out and UAM-managed branches stay protected.
- Remove a dirty linked worktree in this repository. The branch stays.
  The worktree must be unused, attached to a branch and outside UAM's
  Thread management.

Read the consequence and the agent's reason. Expand **View command and
affected work** to check the target and the files or commits. **Decline**
leaves the work alone. **Allow once** covers only the displayed command
in this turn. UAM checks the target again when the agent submits it. A
change to the affected work, Stop or leaving Allow all invalidates the
approval. Provider policy still applies. Other processes can still change
the files between the check and Git running.

UAM refuses an incomplete preview, including unreadable files, unsupported
index entries and changes too large to verify. A subagent or child Thread
reports the need to its parent. A routine stays within its configured
permissions. These approvals do not change Safe or Assisted.

Threads sharing a checkout share its index and branch even from
different subfolders. While another unfinished Thread shares them,
avoid branch changes, `git commit -a`, unscoped `git add -u` and
stashing without paths. Commit only your files.

A Thread in its own worktree should stay on its branch. UAM checks
direct Git commands for changes of checkout. It follows `cd` and
variables such as `GIT_DIR` when the command spells out the folder, but
not a folder the shell computes. If the creating Thread will merge
the branch, commit there and report back. Pushing or opening a pull
or merge request from the child is refused.

In Allow all, the main agent of a Thread you started can use Git options
such as `-C` to target other folders, including other Projects.
Only the branch of the Thread's own checkout is kept. Use
`git -C /path switch branch`, or `cd /path && git switch branch`, to change
the branch of another checkout or a submodule.
UAM still protects a busy shared checkout and another Thread's tracked
worktree. The Git safeguards above still apply. Subagents in an Allow all
Thread you started can inspect other Projects with plain Git commands
such as `git -C /path log --oneline` and `git -C /path diff --stat`.
UAM also recognizes common options for `status`, `show`, `ls-files` and
`blame`. Commands with unknown options or options that can write files
keep the existing Project and worktree checks.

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
Folder grants do not change that rule. You can request a Thread in the
other Project. In Allow all, the main agent in a Thread you started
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

Enable **Settings → Features → Terminal**, then open
it from the Thread header. Check the displayed directory before running
anything, especially after switching Threads. The panel stays open.
Use the new Thread's Terminal button to move to its Project or worktree.

Each command runs in a fresh shell. The directory follows `cd`, but
variables and functions do not persist. Interactive prompts and
full-screen programs cannot read input. Check the log for errors or
refusals.

**Stop** or Ctrl+C with nothing selected ends the command and its
process group. Closing the panel, reloading, losing the connection,
logging out, an expired sign-in, disabling Terminal or stopping UAM also
ends the command. You cannot reattach.

A command gets the service's environment without the `UAM_*` variables,
which can hold model keys. Set one in the command if it needs it, such as
`UAM_CONFIG_DIR` for a `uam` command.
