---
id: guide/approvals-and-safety
kind: guide
summary: Approvals, questions, Allow all, Assisted, Autopilot, execution modes, git guard, and the Terminal.
status: current
topics: [approvals, safety, allow-all, assisted, autopilot, git-guard, terminal]
covers:
  - internal/adapter/copilot/sandbox.go
  - internal/adapter/copilot/git_rules.go
  - internal/web/own_api.go
  - internal/web/terminal/
  - web/packages/ui/src/lib/tokens.ts
  - web/e2e/composer-token-note.spec.ts
  - web/e2e/act-permissions.spec.ts
  - web/e2e/act-autopilot-setting.spec.ts
  - web/e2e/workspace-terminal.spec.ts
---

# Approvals and safety

Part of [[guide/index]].

Copilot works with the rights of your user account. The permission mode decides
who approves what it wants to do. You choose the mode at the foot of the
model menu below the message box, and for new Threads in **Settings → New threads**.

| Mode | Who approves | Use it when |
|---|---|---|
| **Safe** | You. | You start, or the work touches something important. This is the default. |
| **Assisted** | A reviewer model for some requests, you for the rest. Each review is a model call. | You want fewer questions but no free hand. |
| **Allow all** | UAM, by itself. | You trust the agent with your account. |

**No mode is a sandbox.** Rules and reviews stop accidents. They cannot contain a
command that runs as your user.

## Approvals and questions

New Threads start in **Safe** unless you change the default in **Settings
→ New threads**. In Safe, Copilot decides what needs your permission,
and in [[#Assisted]] its reviewer answers some of these requests. UAM only adds
the question for [[#Commands that use UAM|its own commands]]. UAM and
provider rules can also refuse an action before you see a request.

A Thread that waits shows an orange point with the command or question in the sidebar,
and **Needs permission** or **Needs answer** beside its name. The request itself
is on the message box, and its head says what it is and who asks.

**A permission.** Read the command, the path or the address, and the reason. Then
choose **Allow once** or **Deny**. **Allow in this session** also covers later actions.
The text beside the buttons names all that it allows, so read it first. The model menu
tells how many you allowed in this way: **Show** there lists them, and **Revoke** (or
**Revoke all**) ends all of them. In Assisted, a model can write the summary of a command, so read the command itself.

A long command has a list of what is dangerous in it. Press a line number to see that
line. The panel button shows the command in **Terminal**, in the right column. The text
box still takes a message, which guides the turn and does not answer the request. A
form takes no answer in the first moment, so a click for something else answers nothing.

**A question.** Press an option: it is sent at once. Or type your own answer and choose
**Answer**. The green mark **Recommended** shows what the agent prefers. UAM selects
nothing for you. **Decline** gives no answer. When the agent asks more than one question,
or one with more than one answer, select your answers, and **Answer** sends all of them.
You can add images if Copilot accepts them.

Press the head of the request to fold it while you read the conversation. Press it again
to open it. A long request scrolls in its box.

**More than one request.** One is open, and each other one has a line below it. Press a
line to open that request first. After an answer, the next one opens at the same
place. What you picked or typed for another one stays.

- A request waits while you are away. The first answer from any browser counts.
- A request that just appeared ignores Enter for a moment, so that a key you
  pressed for something else does not answer it.
- A request that comes while you type does not take the message box. A line above your
  text names it, and **Answer it** opens it. Your text comes back after the answer.
- UAM never answers a question for you, also not in Allow all. There is one
  exception: a **Fusion fallback** question in a Thread or routine that runs
  alone is declined after ten minutes at the latest.

## Passwords and tokens

Give a password or a token to one command without writing it in a message.

1. When a command needs the value, the message box becomes a masked field. It
   shows the exact command.
2. **Read the command.** Then type the value, or choose **Decline**.

This works for Git, SSH and sudo, and for one command that the agent proposes,
such as `npm publish`. Only the main agent of a Thread can ask, but not in the Thread of
a routine or of an automatic investigation.

UAM gives the value to that command only, hides it in the output and does not write it to
a file. **This does not make the command safe:**

- The command can send the value away, save it, or print it in another form.
- Programs of the same user can read the environment of a running command. An
  agent in Allow all can do this too.

**Do not type it again.** Select **Remember for 24 hours** below the field. The next
command that needs the same value has the field already filled: read the command and press
Enter. Type another value to use that one instead.

- The value is only in the memory of UAM. It is in no file, backup or log, and the browser
  does not get it back. A restart, 24 hours, or the removal of the Project ends it. More
  use does not make it longer.
- It is for one credential in one Project. For Git, SSH and sudo, this is the server and the
  user in the question. For another command, it is the name at the top of the card, such as
  **npm @acme**, and not the variable. Two credentials for the same variable are thus two
  values. The agent sees only these names.
- **Ask each time** is the default. Beside it you can choose not to be asked for 1, 4 or 24
  hours. Then the same command, in the same Thread and folder, gets the value without a
  question. Each other command still asks. UAM also asks again after the command failed,
  after its output says that the value was refused, and after **Stop** until your next
  message. So a wrong password is not sent again and again.
- **Settings → Access → Saved passwords and tokens** shows all of them. **Forget** ends one.

**No question means less control:** the agent can change a script that the same command
runs. Use it only for a command that you trust.

Use a token that ends soon and has only the rights that the command needs. A
command that the agent proposes stops after 30 minutes, and its value needs at
least four characters.

UAM also checks the text in the message box, in your browser. It holds a token, a private key or a password in a URL until you
choose **Take it out** or **Send anyway**. It finds known forms only, not plain passwords
or the secret part of an AWS key. It does not check attached files, the prompt of a
routine or a comment in **Changes**.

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

A command on [[guide/my-computer|your own computer]] is the exception: UAM asks you in Allow all
too, if the command is not on your list. A run of a routine can use your computer or your
browser only if you [[guide/agents-and-automation#Routines|turn this on in the routine]].

- The main agent can also add Projects and make folders, also outside your home folder,
  but not in the Thread of a routine or of an automatic investigation.
- In a Thread that you started, the main agent can also
  [[#Launch confirmations|start Threads]].
- All agents can work and use Git in other Projects, also subagents, child Threads and
  routines.
- **When you switch to Allow all, UAM can approve waiting requests at once**, also
  those under [[#Commands that use UAM]] and [[#Leaving the sandbox]]. Answer or deny
  them first. If you switch back, these approvals stay.
- UAM still asks you when the policy of your organization wants a person, and
  when it cannot read a request.
- The [[#Git guard]] still works.
- The agent decides routine choices itself. It must still ask before it deletes,
  pushes, merges or spends more. **This is an instruction to a model, not a
  lock.**

### Launch confirmations

In Allow all, the main agent starts new Threads without a question: those that you or
another Thread ask for, and those that it finds necessary.
[[guide/agents-and-automation#Threads started by an agent|Their number has no limit.]]
**Stop** ends this at once, and so does another mode.

UAM still asks you in these cases:

- The Thread has a budget. The new Thread spends outside it.
- You turned off **Settings → Features → Start threads without confirmation**. It is on
  by default.

The same is true when the agent creates, changes or starts a
[[guide/agents-and-automation#Routines|routine]].

When the question also adds a Project, it covers both. If you decline, the folder and the list
of Projects do not change.

## Assisted

Copilot's reviewer model reads the permission requests. If it approves one, UAM
allows it. All others wait for you.

UAM gives the reviewer one instruction: leave
[[#Commands that use UAM|commands and web requests that use UAM]] to you. All other
decisions are its own. **It is a model, so it can be wrong.**

If Assisted is not available, new Threads start in Safe and say why. Routines
cannot use Assisted.

## Commands that use UAM

`uam thread`, `uam web` and requests to UAM's own address work with your rights.
In Safe and Assisted, UAM always leaves them to you, also if the reviewer
approves or if you allowed such commands for the session.

In Assisted, this also applies to what an MCP tool gets. A tool that you allowed for
the session does not ask again.

UAM looks for these commands, its port and its public addresses in the text of the
request. Thus it can also ask about a harmless command that has the same words or
number, and it cannot predict all that a script does. If too many of these commands
wait, UAM refuses the next one.

## Leaving the sandbox

Copilot can run commands in a sandbox of its own. UAM does not turn it on. If it
is on, an agent can ask to work outside it.

- **Safe** leaves this to you.
- **Assisted** also leaves it to you, even if the reviewer approves. UAM uses the
  review only if Copilot's policy permits this.
- **Allow all** approves it, unless the policy of your organization wants a person.

## Execution mode

The execution mode decides whether Copilot stops after its reply.

- **Interactive** stops after each turn. This is the usual mode, so UAM does not
  name it.
- **Plan** makes a plan first. See [[#Native planning]].
- **Autopilot** continues turn after turn until the work is done or a limit
  stops it. In Safe, it still waits for your permissions. UAM also ends a run when
  Copilot continues without a reply and without a tool call.

A mark beside the shield shows the mode. Point at the button to read it, such as
**Permissions: Safe · Autopilot**. **was Autopilot** means that UAM read the mode before the conversation closed.
**Execution unknown** means that UAM could not read it. **Allow all · Autopilot** works
without any question, so UAM asks you to confirm it.

## Autopilot is a high-risk setting, off by default

1. Turn on **Settings → Features → Autopilot**. When this is off, UAM refuses
   `/autopilot` and `/goal`.
2. Open the model menu and turn on **Autopilot** under the permissions. In a new Thread,
   it starts with the first message. If you cannot change the switch, its line tells
   why.

**Autopilot can spend many credits.** Set a
[[guide/usage-and-budgets#Budget|budget]] first. **Stop** ends a run at once and
pauses the queue. If you turn the setting off, the current run still finishes.
[[guide/agents-and-automation#Routines|Routines]] have their own Autopilot
choice.

## Git guard

UAM refuses Git commands that often lose work: hard resets, `git clean -f`, wide
restores, a forced checkout, a stash without a tag, deleting a branch with commits
that are not merged, `git push --force`, `-f` or `+branch`, and deleting a branch on
a remote. The refusal names a safer command. This applies in every mode and in every
folder. `--force-with-lease` is allowed.

**A merged branch on a remote** may go. In an Allow all Thread, but not in the one of a
routine or of an automatic investigation, the main agent can run
`git push <remote> --delete <branch>`, for one or more branches. UAM deletes them only if all of this is true for each branch:

- The default branch on the remote has its last commit, or your Git host says that
  a request with exactly that commit was merged.
- It is not the default branch.
- Your Git host answers that no open request is from it or merges into it. UAM asks
  the host of `origin` only, so for another remote you decide.
- No other Thread works on it.

If one branch does not pass, none is deleted, and the refusal gives the reason. If
a branch gets a new commit before Git deletes it, it stays. `--mirror` and `--prune`
stay refused.

**One time approval.** In an Allow all Thread, but not in the one of a routine or of an
automatic investigation, the main agent can ask you to allow one of these:

- throw away all changes of the current checkout;
- delete a local branch with commits that are nowhere else;
- delete a branch on a remote that is not merged, but never the default branch or
  one that another Thread works on;
- remove a linked worktree with changes.

The question shows what gets lost. **View command and affected work** lists the files
or commits. **Allow once** counts for this command in this turn only. If the
files or the branch change before it runs, the approval ends.

**Threads in one folder** share the branch and the staged files. While another
Thread works in a folder, UAM also refuses what takes in its edits or changes its
branch: `git add .`, `git add -A`, `git commit -a`, a stash of all files, and a
switch. In all other folders, `git add .` is allowed. A Thread in its own worktree
stays on its branch. A child Thread is told to commit there and not to push,
because its parent merges.

The guard reads the text of a command. A script or a computed folder can get
past it.

## Additional folders

Copilot asks when it needs a folder outside the Thread's folder. **Allow once**
covers one request. To give access for longer:

1. Open **… → Folders** below the message box (on a phone, open **Work** and choose
   **Agent and MCP servers → Folders**), or **Manage folder access** on the request.
2. Enter or select the folder.
3. Choose **Allow for this thread** or **Allow for this Project**. The second
   covers all its Threads and routines.

**Only grant access to folders you trust.** Copilot can change files there and
load the skills and agents in it. **Revoke** ends the access while no Thread
works. It does not undo changes.

This is also true for the folder of another Project: in Safe you answer the request,
in Assisted the reviewer judges it. Changes there can be missing from **Changes**.

## Terminal

**The Terminal gives everyone signed in a shell as the service user, with
that user's credentials and without agent approval checks.** Give the access
token only to people who may have that.

1. Open **Terminal** from the header of a Thread, from the **Terminal** tab of the
   right column, or on a phone from **Thread actions**.
2. Check the folder that it shows. Then type a command.

Each command runs in a new shell. The folder stays, but variables do not.
Commands that ask for input do not work.

Threads that work in the same folder of a Project have the same terminal. A Thread
with its own worktree has its own one.

**A command goes on when you close the panel or open another Thread.** The Terminal
button of the Thread is teal while it runs. **Stop** or Ctrl+C ends it. It also ends
when you reload the page, lose the connection, sign out or stop UAM. You cannot get
it back.

A command does not see the `UAM_*` variables of the service, because they can
hold model keys. Set the variable in the command if it needs one.
