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

Copilot works with the rights of your user account. The permission mode decides
who approves what it wants to do. You choose the mode with the shield below the
message box, and for new Threads in **Settings → Threads → New threads**.

| Mode | Who approves | Use it when |
|---|---|---|
| **Safe** | You. | You start, or the work touches something important. This is the default. |
| **Assisted** | A reviewer model for some requests, you for the rest. Each review is a model call. | You want fewer questions but no free hand. |
| **Allow all** | UAM, by itself. | You trust the agent with your account. |

**No mode is a sandbox.** Rules and reviews stop accidents. They cannot contain a
command that runs as your user.

## Approvals and questions

New Threads start in **Safe** unless you change the default in **Settings
→ Threads → New threads**. In Safe, UAM leaves permission requests for
you. Copilot can run some actions without requesting permission. UAM and
provider rules can also refuse an action before you see a card.

A Thread that waits shows **Permission** or **Answer** in the sidebar.

**A permission.** Read the command, the path or the address, and the reason. Then
choose **Allow once** or **Deny**. **Allow for this session** also covers later
actions: read what it covers first. The menu of the shield lists what you allowed in
this way. **Revoke** there ends all of it. In Assisted, a model can write the summary
of a command, so read the command itself.

**A question.** Select an option or type your own answer, then choose **Answer**.
**Decline** gives no answer. When the agent asks more than one question, each has
a tab above the message box, and **Answer** sends all of them. You can add images
if Copilot accepts them.

- A request waits while you are away. The first answer from any browser counts.
- A request that just appeared ignores Enter for a moment, so that a key you
  pressed for something else does not answer it.
- UAM never answers a question for you, also not in Allow all. There is one
  exception: a **Fusion fallback** question in a Thread or routine that runs
  alone is declined after ten minutes at the latest.

## Passwords and tokens

Give a password or a token to one command without writing it in a message.

1. Turn on **Settings → Threads → Conversation → Type secrets for agents'
   commands**. It is off by default. Threads get it when they next open.
2. When a command needs the value, the message box becomes a masked field. It
   shows the exact command.
3. **Read the command.** Then type the value, or choose **Decline**.

This works for Git, SSH and sudo, and for one command that the agent proposes,
such as `npm publish`. Only the main agent of a Thread that you started can ask.

UAM gives the value to that command only, hides it in the output and does not
save it. **This does not make the command safe:**

- The command can send the value away, save it, or print it in another form.
- Programs of the same user can read the environment of a running command. An
  agent in Allow all can do this too.

Use a token that ends soon and has only the rights that the command needs. A
command that the agent proposes stops after 30 minutes, and its value needs at
least four characters.

## Native planning

To see a plan before Copilot changes anything, start a message with `/plan`.

1. At **Plan ready**, choose **Read plan**. **Show changes** compares it with the
   version before.
2. To change the plan, type what is wrong.
3. Choose what comes next and select **Approve plan**. **Leave planning** ends
   without doing the plan.

The plan keeps the Thread's permission mode. **Implement in autopilot** and
**Implement with subagents** need [[#Execution mode|Autopilot]].

## Allow all

**Only use Allow all if you trust the agent and its subagents with your
Linux account, files and credentials.** They can run commands, change files, read
outside the Project and open web pages without asking.

- In a Thread that you started, the main agent can also work and use Git in other Projects, add Projects, make folders,
  and [[#Launch confirmations|start Threads]], also outside your home folder. Its
  subagents can read there, but not write. Child Threads and routines stay in their own
  Project.
- **When you switch to Allow all, UAM can approve waiting requests at once**, also
  those under [[#Never automatic]] and [[#Leaving the sandbox]]. Answer or deny
  them first. If you switch back, these approvals stay.
- UAM still asks you when the policy of your organization wants a person, and
  when it cannot read a request.
- The [[#Git guard]] still works.
- The agent decides routine choices itself. It must still ask before it deletes,
  pushes, merges or spends more. **This is an instruction to a model, not a
  lock.**

### Launch confirmations

In Allow all, the main agent of a Thread that you started starts new Threads without a
card: those that you ask for, and those that it finds necessary. It can have
[[guide/agents-and-automation#Threads started by an agent|five active children]].
**Stop** ends this at once, and so does another mode.

UAM still shows you a card in these cases:

- The Thread has a budget. The new Thread spends outside it.
- Another Thread started or joined the turn, with a message or with its result. This
  stays so until your next message starts a turn.
- You turned off **Settings → Threads → Conversation → High risk → Start threads
  without confirmation in Allow all**. It is on by default.

The same is true when the agent creates, changes or starts a
[[guide/agents-and-automation#Routines|routine]].

When a card also adds a Project, it covers both. If you decline, the folder and the list
of Projects do not change.

## Assisted

A reviewer model reads each permission request. UAM allows the request only if
the reviewer approves it and UAM's own rules permit it. All others wait for you.

The reviewer has the instruction to leave these to you: credentials outside the
folder, deleting outside it, a push to main or master, a force push, and sending
code to a host that you did not name. This is an instruction to a model. The
rules under [[#Never automatic]] apply in each case.

If Assisted is not available, new Threads start in Safe and say why. Routines
cannot use Assisted.

## Never automatic

In Safe and Assisted, UAM always leaves these requests to you:

- credentials and private folders, such as SSH keys, cloud and Git sign-ins,
  `.env` files, tokens and the data of UAM and Copilot;
- commands and web requests that go to UAM itself;
- commands that UAM cannot read completely, for example with variables, wildcards
  or a name put together from parts.

UAM can also refuse without asking you. This happens when an agent types a
protected command into a running shell, when too many commands already wait, and
after two refusals of the same kind by a rule. Tell the agent to run the command
on its own, or check the rule.

UAM reads the text of a command. It cannot predict all that a shell or a script
does.

## Leaving the sandbox

Copilot can run commands in a sandbox of its own. UAM does not turn it on. If it
is on, an agent can ask to work outside it.

- **Safe** leaves this to you.
- **Assisted** also leaves it to you, even if the reviewer approves. UAM uses the
  review only if Copilot's policy permits this.
- **Allow all** approves it, unless the policy of your organization wants a person.

## Execution mode

The execution mode decides whether Copilot stops after its reply.

- **Interactive** stops after each turn. This is the usual mode, so the shield does not
  name it.
- **Plan** makes a plan first. See [[#Native planning]].
- **Autopilot** continues turn after turn until the work is done or a limit
  stops it. In Safe, it still waits for your permissions. UAM also ends a run when
  Copilot continues without a reply and without a tool call.

The shield shows the mode after the permission, such as **Safe · Autopilot**.
**was Autopilot** means that UAM read the mode before the conversation closed.
**Execution unknown** means that UAM could not read it. **Allow all · Autopilot** works
without any question, so UAM asks you to confirm it.

## Autopilot is a high-risk setting, off by default

1. Turn on **Settings → Features → Autopilot**. When this is off, UAM refuses
   `/autopilot` and `/goal`.
2. Select the shield and turn on **Autopilot** under the permissions. In a new Thread,
   it starts with the first message. If you cannot change the switch, its line tells
   why.

**Autopilot can spend many credits.** Set a
[[guide/usage-and-budgets#Budget|budget]] first. **Stop** ends a run at once and
pauses the queue. If you turn the setting off, the current run still finishes.
[[guide/agents-and-automation#Routines|Routines]] have their own Autopilot
choice.

## Git guard

UAM refuses Git commands that often lose work: `git add .`, hard resets, wide
restores, a stash without paths, `git push --force`, `-f` or `+branch`, deleting a
branch on a remote, `--no-verify` and an empty `core.hooksPath`. The refusal names a
safer command. This applies in every mode. `--force-with-lease` is allowed.

**A merged branch on a remote** may go. In an Allow all Thread that you started,
the main agent can run `git push <remote> --delete <branch>`, for one or more
branches. UAM deletes them only if all of this is true for each branch:

- The default branch on the remote has its last commit, or your Git host says that
  a request with exactly that commit was merged.
- It is not the default branch.
- Your Git host answers that no open request is from it or merges into it. UAM asks
  the host of `origin` only, so for another remote you decide.
- No other Thread works on it.

If one branch does not pass, none is deleted, and the refusal gives the reason. If
a branch gets a new commit before Git deletes it, it stays. `--mirror` and `--prune`
stay refused.

**One time approval.** In an Allow all Thread that you started, the main agent
can ask you to allow one of these:

- throw away all changes of the current checkout;
- delete a local branch with commits that are nowhere else;
- delete a branch on a remote that is not merged, but never the default branch or
  one that another Thread works on;
- remove a linked worktree with changes.

The card shows what gets lost. **View command and affected work** lists the files
or commits. **Allow once** counts for this command in this turn only. If the
files or the branch change before it runs, the approval ends.

**Threads in one folder** share the branch and the staged files. Tell them to
commit only their own files. A Thread in its own worktree stays on its branch. A
child Thread commits there and does not push: its parent merges.

In Allow all, the main agent of a Thread you started can use Git in other
folders with `git -C <folder>`. UAM still protects a folder where another Thread
works. Subagents can only read there.

The guard reads the text of a command. A script or a computed folder can get
past it.

## Additional folders

Copilot asks when it needs a folder outside the Thread's folder. **Allow once**
covers one request. To give access for longer:

1. Open **Tools → Folders**, or **Manage folder access** on the request.
2. Enter or select the folder.
3. Choose **Allow for this thread** or **Allow for this Project**. The second
   covers all its Threads and routines.

**Only grant access to folders you trust.** Copilot can change files there and
load the skills and agents in it. **Revoke** ends the access while no Thread
works. It does not undo changes.

In Safe and Assisted, an agent cannot edit files of another Project, also not
with such access. Ask for a Thread in that Project. **Shell commands can still
write across Project boundaries.** Such changes can be missing from **Changes**.

## Blocked web hosts

When a page answers with 401, 403, 407 or 451, UAM does not ask it again for four
days. After a 429, it waits ten minutes. This applies to the first part of the
address, in all Threads. After two such parts, it applies to the whole host.

## Terminal

**Off by default. Enabling Terminal gives everyone signed in a shell
as the service user, with that user's credentials and without agent
approval checks.** Turn it on only if each person with the access token may have
that.

1. Turn on **Settings → Features → Terminal**.
2. Open the Terminal from the header of a Thread, on a phone from its menu.
3. Check the folder that it shows. Then type a command.

Each command runs in a new shell. The folder stays, but variables do not.
Commands that ask for input do not work.

**When you open another Thread, the panel stays in the earlier folder.** Press the
Terminal button of the new Thread to change to its folder.

**Stop** or Ctrl+C ends a command. It also ends when you close the panel, reload
the page, lose the connection, sign out, turn Terminal off or stop UAM. You cannot
get it back.

A command does not see the `UAM_*` variables of the service, because they can
hold model keys. Set the variable in the command if it needs one.
