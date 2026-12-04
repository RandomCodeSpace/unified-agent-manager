# Approvals and safety

Part of the [web guide](../web.md).

## Approvals and questions

When the provider asks for permission or asks a
question, a card appears in the conversation and the Thread's row in the
sidebar says it needs input; the row stays where it is (see [Sidebar](threads.md#sidebar)).
When the agent gave a reason for a command, file write or read, or URL
fetch, the permission card shows it in grey under the request, cut at
about 300 characters. A file write shows the proposed change as a diff,
the same view as Changes, with the file's path once above it. Open the
Thread to answer. Nothing is approved
automatically unless you turned on yolo for that Thread, and questions always
wait for you. If no browser is connected, the request waits; the first
answer from any tab wins and later answers are refused. Once decided, the
card goes away: the decision shows on the tool call it was for, and a
request UAM could not tie to a call shows as one grey line where it
happened. "Allow for this session" appears only when Copilot offers it for
that request. For a shell command Copilot decides per command, and with
Copilot CLI 1.0.105 it almost never offers it, so most shell requests show
only "Allow once" and "Deny"; UAM does not add a session approval Copilot
did not offer. After you click "Allow once" twice for the same kind of request
(the same command, for example), the next one in that Thread offers "Allow
for this session" as its main button; "Allow once" stays next to it, and
automatic approvals do not count. A question with one question is not a
card: it appears at the top of the message box, with its options. One option is already picked
when the question appears: the one the agent marks "(Recommended)", else
the first. It is sent when you press Enter or Answer, or click the picked
option again. Pick another option to change it, or type your own answer.
You can always type your own answer, even when the agent offered
options. The answer is either the picked option(s) or the typed text,
never both: typing clears the picked option, and picking an option clears
the typed text. A question marked "Choose any that apply" starts with
nothing picked unless an option is recommended; clicks tick and untick
options, and Enter or Answer sends the ticked ones.
Nothing else goes with an answer: Attach is unavailable while a question
waits, and a dropped or pasted file is refused with "Answer the question
first." **Decline** (an ×)
sits between Stop and **Answer** (an up arrow). What you had typed before the question
arrived is kept and comes back once the question is settled.
A question or plan that arrives over what you were typing takes no Enter
for a moment (0.6 s): the key that was on its way to your own message does
not send the option picked for you. A card that has just appeared ignores
Enter and Space for the same moment, and a form card puts the cursor in its
first field, never on a button. A question that waits while a plan review
holds the message box is a card under the conversation.
A request that is out of view, because a subagent fills the pane or the
conversation is scrolled away from its foot, is named in one line above
the message box ("1 request": its kind, who asked, what is asked);
**Show** brings the request back into view, where it is answered.

- If automatic permission approval fails, the transcript reports it. UAM retries once if the same request still qualifies and updates the notice when the retry succeeds. The owner can answer the pending request.
- In an unattended Thread or routine, an unanswered Fusion fallback declines after ten minutes. A shorter provider reset sets the wait, with a minimum of two minutes. Ordinary questions continue to wait for the owner.

## Native planning

`/plan` in a Copilot Thread uses Copilot's own plan mode.
When the plan is ready, **Plan ready** appears above the composer and the
Thread moves to Needs answer. **Read plan** opens that reviewed snapshot, with
revision numbers and **Show changes** after a revision. Pick an offered
implementation action or **Leave planning**; the runtime's recommendation
is staged, and Enter, **Approve plan**, or a second click sends it. Typing
feedback clears that choice and asks Copilot to revise the plan. Feedback
is a review response, not a new Thread message. **Stop** remains available.
Plan decisions appear as two-line receipts ("Plan approved · …" and the
chosen action; "Left planning · …" and "Plan not implemented" after
**Leave planning**); their reader uses the recorded
review even after the Thread closes. A supported runtime may offer autopilot,
subagents, interactive implementation, or leaving without implementation.
The two autopilot actions ("Implement in autopilot", "Implement with
subagents") are offered only while Settings → Conversation → Autopilot is
on; while it is off they are not rows, a recommended one stages nothing,
and the service refuses one sent to it (403). In an Allow all Thread,
approving one of them asks "Switch to Allow all with Autopilot?" first.
Plan approval does not change Safe/Allow all permissions. During implementation,
the status line labels current, touched SQL Todo progress **Plan**; an old
or unavailable list is never treated as progress on the new plan. Only the
exact provider-reported scratch-plan file is excluded from Thread changes;
project files named `plan.md` still count. Native session changes exclude
it only when its path matches exactly; a relative path whose workspace
root is unknown or ambiguous stays listed.

## Allow all

**Allow all** (stored as `yolo`): a Thread in this mode does not ask for permission. As each
permission request arrives, UAM allows it once, the same as clicking "Allow
once". That includes requests from subagents. Shell commands, file writes,
reads outside the project directory, and web fetches then run without a
prompt. Questions from the agent still wait for you, and so does any request
your organization's Copilot policy says a person must approve, and any
request on the never-automatic list below (some of those get a review:
see [Held requests a reviewer may approve](#held-requests-a-reviewer-may-approve)).
Threads start in safe mode. You can pick yolo when you create a Thread or switch it at any
time, even during a turn. Switching to yolo also allows the request the Thread
is waiting on; switching back to safe makes the next request ask again. Every
request yolo allowed stays in the conversation, marked "auto" (its tip
reads "allowed (yolo)").

> **Warning:** in yolo mode the agent can run any command and change any
> file your Linux account can reach, with your credentials, and nobody is
> asked first. Turn it on only for a project where you would click "Allow"
> on everything anyway. Sign-in is required to create or control a Thread.

## Assisted

A reviewer model checks each permission request. The ones it
approves run without waiting; the rest wait for you. UAM tells the reviewer
to require your approval for these, so they always wait for you: reading
credential files outside the working directory (`~/.ssh`, `~/.config/uam`,
`~/.copilot`, `.env`, `*.pem`, `*token*`), a push to main or master, any
force push, deleting files outside the working directory, and sending
repository contents to a host the request did not name. Nothing is refused
automatically. A Copilot CLI too old to take these rules does not offer
Assisted, and says why when you choose it.

Assisted can be the mode every new Thread starts in (Settings → New threads →
Mode). When a new Thread's provider cannot offer it at that moment (the
Copilot CLI or its policy does not enable assisted approval, or the account
does not offer the gpt-6-luna reviewer), the Thread starts in Safe and a
notice says why; it never falls back to Allow all. The New threads card says
so too while it lasts. UAM learns whether the CLI's policy enables Assisted
when the first Thread opens on it; until then, a Thread whose open the CLI
refuses Assisted for starts in Safe, with the same notice. An
imported conversation follows the same rule. Routines never run in Assisted.

## Held requests a reviewer may approve

In Allow all, two kinds of held request get one review by the decision
model while their card waits for you:

- a shell command uam cannot read in full (an interactive shell, or text
  the shell computes, such as a variable or `$(...)`), when nothing else
  on the never-automatic list applies to it;
- in a Thread with its own worktree, a request to write outside that
  worktree, or a shell command on the Project's own folder or another
  Thread's worktree (see [Edits stay in the Thread's folder](#edits-stay-in-the-threads-folder)).

The reviewer is told why uam held the request and to approve only a
routine development action on the Thread's project. It asks for you
when the command could resolve to a credential or private file, could
reach uam's own address, is a push to main or master or any force push,
deletes outside the working folder, or sends repository contents to a
host you did not name. Only an approval answers the request, once, and
it is marked "reviewed" (its tip reads "allowed (reviewed)"). Anything
else (the reviewer asks for you or abstains, the call fails or times
out, no decision model is available, the Background AI limit is
reached, the request is too long to show the reviewer whole) leaves the
card waiting, as before. The reviewer reads the request as data; what
the agent wrote about it is marked as its own words. You can answer it while
the review runs; the first answer counts. A Thread that leaves Allow
all, is stopped, or reaches its budget meanwhile ignores the review.
Each request is reviewed at most once, and each review is a Background
AI call ("Held request review").

Never reviewed, always yours: a request that names a credential file or
private folder, or uam's own API or token, even when it is also
unreadable or outside the worktree; an unreadable command whose text
mentions such a name or uam's port or host anywhere; the request for a
call the git guard or a fuse made ask; and every held request in Safe
or Assisted. Turn the review off in Settings → Conversation → High risk
(**Review held requests in Allow all**, on by default). uam counts
reviews by kind and outcome (`uam.held_review_*`).

## Never automatic

A fixed list in uam's code, checked before Allow all
or an approving Assisted review answers a request. A request on it always
shows its card and waits for you, whatever the Assisted reviewer said. On the
list: a read, a write or a shell command that names a credential file or
folder, and a shell command or a web fetch that names uam's own web
address (the port it listens on, the host of a public origin, or this
machine with a port the command works out as it runs). A variable or a
wildcard in a command counts where it can lead into one of these places,
from any folder the command changes to. A wildcard in the Thread's own
folder counts by the files it matches there, and waits when there are
too many to list. A command uam cannot read in full waits too, and is
judged by the words uam could read and by every name its text mentions;
in Allow all, one held for that alone gets a review that may approve it
([Held requests a reviewer may approve](#held-requests-a-reviewer-may-approve)).
uam checks every
shell command before it runs and makes one on the list ask,
and the request that follows always waits for you, in every mode. Its
card says which kind it is (a credential file or private folder, uam's
own API or token, or a command uam cannot read in full), and the agent
reads the same line when you deny it. A relative name that could be under one of
these places waits too, such as `gh/<name>` or `uam/<name>`. A command on the
list that is typed into a running shell is refused, with a note to run it as its
own command. Credential files and
folders are:
- key and cloud sign-in folders: `.ssh`, `.gnupg`, `.aws` and `.kube`;
- the GitHub and GitLab command-line sign-ins: `~/.config/gh` and
  `~/.config/glab-cli`;
- uam's own folder (`~/.config/uam`) and the Copilot folder
  (`~/.copilot`), except the Thread's own uploads and session folder,
  and reading the built-in skills and `~/.copilot/skills` with the file
  tool;
- `.env` and `.env.*` files (not `.example`, `.sample`, `.template` or
  `.dist`);
- key and certificate files: `*.pem`, `*.key`, `*.p12`, `*.pfx`,
  `id_rsa*`, `id_ed25519*` and `id_ecdsa*`;
- token and sign-in files: `.token`, `*.token`, `credentials.json`,
  `.netrc`, `.git-credentials`, `.pypirc`, `.npmrc` and `.pgpass`.

A Thread's own folder is no exception, so one started in the home folder
still asks. The git guard and this list are seatbelts against common
mistakes, not a sandbox: they read a command's text, not what it does
as it runs, so they cannot interpret every shell command. uam's approval rules apply when
the provider asks for permission.

## Execution mode

Supported providers report Interactive, Plan or Autopilot
separately from permissions. Both share one toolbar menu, whose label reads
them together ("Safe · Interactive"). Its icon and first line rate the pair:
Safe · Interactive is the safest, Safe · Autopilot keeps working on its own
but still asks, Allow all · Interactive is unsafe, and Allow all · Autopilot is highly
risky, so every way into it asks you to confirm first: the menu, a typed
command (`/autopilot`, `/goal`, `/allow-all`, `/yolo`, `/permissions on`
or `allow-all`) and a plan approved with an autopilot action. The
composer shows the runtime's objective
status and, on expansion, reported turns, credits, limits and pause or
completion details. Missing or stale observations say Status unavailable
in the menu, and wherever the Execution mode group shows the label reads
"Execution unknown" in place of the mode ("Allow all · Execution
unknown"), beside the icon that still rates the last reported mode.

## Autopilot is a high-risk setting, off by default

Settings →
Conversation → High risk → **Autopilot** (`autopilot` in
`PATCH /api/settings`; connected instances advertise
`autopilot-setting-v1`, and one that does not always offers Autopilot and
shows no switch and no Autopilot value in its Settings). While it is off a Thread does not offer Autopilot: the
menu has no Execution mode group, `/autopilot` is not among the listed
commands, and a plan has no autopilot action. The service refuses every
way to turn it on, whoever asks and through a connected instance too:
the `autopilot` command under any alias with any argument but `off` (the
CLI takes any other word as an objective; 403, before the provider is
asked; no confirmation is asked first), another command whose result asks for autopilot or that switched
the Thread to it on its own (the Thread is switched back), and a plan
answer with an autopilot action (403).
Nothing an agent does and no text in a prompt turns it on, and an agent
cannot start a Thread in it. Turning the setting off leaves a Thread
that is in Autopilot to finish the run it is in; that Thread keeps the
Execution mode group, to leave it (Autopilot is disabled there, "Off in
Settings"), and leaves autopilot before its next message, steer or
command prompt starts a turn, so it cannot go on in it. A Thread whose
mode cannot be read is treated the same way: it is set to Interactive
first. If it cannot leave, that message is not sent and says why. A
steer that reaches the provider just as the run ends can still start one
turn in the run's mode. A routine's own
Autopilot choice does not depend on the setting (see [Routines](agents-and-automation.md#routines)).
Stop remains available between autopilot turns, disables continuation and
pauses queued follow-ups through the existing cancellation operation. Partial
cancellation failures remain errors rather than a claimed stopped state.
In the conversation, the nudge Copilot sends itself between autopilot
turns reads as the note "Autopilot continued." (one that carries text is
a message captioned "Autopilot"), never as a message of yours. The agent's
`task_complete` reads "Completion accepted" (or rejected or blocked, with
the reason), and its summary is folded under it as **Summary**: whole,
as Markdown with its line breaks. A summary longer than every reply of
the turn is the turn's reply instead and is not repeated. A summary over
64 KiB is cut there and ends with "[truncated by uam]". An export
carries the summary as a quote under the line, headed **Summary**. A
connected instance on an older UAM still sends the summary cut to 512
bytes on one line; it shows in the same place, except when that summary
is also the turn's reply, which is not repeated under the line. An older
UAM showing a newer instance's Thread shows the line without its summary.
With Copilot CLI 1.0.103 or later, an autopilot turn ends when Copilot
reports the run stopped (completed, stopped, timed out on background work
or failed), even while a shell it started is still attached; older CLIs
end it at the task's completion or when the attached shell shows in the
task list.

## Git guard

uam refuses literal shell calls that run risky git commands
— staging everything (`git add -A`, `.`, `./`, `:/`, `*`, `--all`),
`git reset --hard`, `git clean` with force (`-f`, `--force`),
`git checkout` or `git restore` with a blanket pathspec (`.`, `./`, `:/`,
`*`; `git restore --staged .` alone stays allowed), `git branch -D` /
`--delete --force` / `-df`, `git worktree remove -f` / `--force`,
`git switch` in a Thread's own worktree, a force push without `--force-with-lease`, an unnamed or
top-of-stack `git stash`, and `--no-verify` — naming the safe alternative
in each refusal. Also refused: a push that deletes remote branches
(`--delete`, `-d`, `--mirror`, `--prune`, a `:branch` refspec),
`git checkout` or `git switch` with `-f` / `--force` /
`--discard-changes`, `git reset --merge`, `git branch -M` or
`-m --force`, `git update-ref -d`, and a command run through
`git -c alias.*`. A word is read as the shell reads it, with quotes joined. The
guard also looks behind common wrappers such as `env`, `sudo` and `xargs`, in
the script of a literal `sh -c` call, and in keys sent to a running shell. The
rule that
keeps a Thread started from another Thread's branch from pushing reads
the same forms, and `gh pr new` and `glab mr new` like `create`. In a
Thread's own worktree a `git checkout` that changes the branch is refused
like `git switch`. While another Thread that has not finished works in
the same repository, in any folder of it (neither has its own worktree),
uam also refuses `git commit -a`, `git add -u` without paths, a
`git stash` without paths after `--`, and `git switch` or a
branch-changing `git checkout`: they would commit or stash the other
Thread's edits, or move the branch under it. An option's own value is
not read as options: `git checkout -bfix` makes the branch `fix`.
The git guard is a seatbelt against common mistakes. It cannot interpret
every shell command. uam's approval rules apply when the provider asks for
permission.

## Edits stay in the Thread's folder

uam refuses an `edit`, `create` or
`apply_patch` call that writes outside the Thread's folder (its worktree
for a Thread in one), its Copilot session folder or the temporary
directory, judging links by their target; a patch's Add, Update, Delete
and Move to headers all count. The refusal tells the agent to tell you,
and to start a Thread there with `uam_create_task` only when you ask for
one, so the change is tracked in that folder's Project. Shell commands are not checked: uam cannot tell
before they run where they write. A Thread in its own worktree also
runs git only on it: `git -C`, `--git-dir` and `--work-tree` naming
another folder are refused (literal words only, as the git guard reads
them), and in Allow all or Assisted mode a Copilot request to write a
path outside that folder, or to run a shell command on the Project's own
folder or another Thread's worktree, waits for the owner instead of being
approved; reads, and shell commands on other paths (`/dev/null`, caches),
still are. In Allow all, such a request gets one review that may approve
it, unless it also names a credential file or uam's own API
([Held requests a reviewer may approve](#held-requests-a-reviewer-may-approve)).

## Blocked web hosts

The first `web_fetch` of any URL is always made.
When it fails with status 401, 403, 407 or 451, every Thread on the server
skips that host and first path segment for 4 days (a 429, for 10
minutes), and the whole host once two of its segments failed so. A skipped
fetch is refused at once, telling the agent not to retry and to use another
source. The blocks are kept in `fetch-fuses.json` beside uam's config, so
they outlive a restart; when one lapses, the next fetch is made again and a
new failure starts a new block.

## Terminal

Off by default. Turn on Settings → Server → UAM and access →
Access → Terminal and the Thread
header shows a "Terminal" button after Changes and Charts, also when the project has no
Git and on settled and archived Threads. It opens a shell in the project
folder, running on the server as the user the service runs as, docked at
the bottom of the window under the conversation (drag its top edge to
resize; the keys go back to the shell when the drag ends). It slides up
from the bottom when it opens, reading "Connecting…" (and "Starting a
shell…" across its body) until the shell is ready; a shell that cannot
open says so in the body with Retry. It slides back down when it closes. It stays open, with its shell, while you switch Threads. Anyone signed in can
then run commands on the machine without the agent's permission prompts;
agents do not use it. The panel's header shows the folder and whether the
shell is connecting, connected, exited (with its exit code) or
disconnected; Restart starts a new shell and × closes the panel. The shell
lives only as long as the panel: closing it, Restart, reloading the page or
turning the setting off ends the shell and everything it runs, and there
is no reattaching. In a Thread of another project, the header's Terminal
button moves the panel to that project's folder with a new shell. While
the shell is connected, closing, Restart and moving ask first. Esc goes to
the terminal, so only × (or the header's Terminal button) closes it;
Changes, Files, Subagents and file previews open beside the conversation above it. While the terminal has focus, keys
go to the shell, not to uam's shortcuts. The browser keeps a few keys for
itself before the page sees them, such as Ctrl+W, Ctrl+T, Ctrl+N and
Ctrl+Tab on Windows and Linux; those cannot reach the shell. The mouse
works the clipboard as in Windows Terminal or PuTTY: releasing a mouse
selection copies it ("Copied" shows briefly in the panel's header), and
right-click or middle-click pastes the clipboard at the prompt instead of
opening the browser's menu. Ctrl+Shift+C (Cmd+C on a Mac) also copies the
selection and Ctrl+Shift+V (Cmd+V) pastes. When a program in the terminal
uses the mouse, its clicks go to it; hold Shift to select, copy and paste.
Click-to-paste needs the browser to let the page read the clipboard: the
first time, it asks. Where it refuses (permission denied, a plain-HTTP
address, or a managed browser's policy) the header says "Clipboard
blocked. Use Ctrl+Shift+V to paste." (Cmd+V on a Mac), and keyboard paste
still works. On a phone, touch is unchanged: a long-press never pastes. At
most eight terminals run at once. When the service refuses one (too many,
the folder is gone, or the setting is off) the panel says "Could not open a
terminal." with Retry. The terminal draws with WebGL; in a browser with
WebGL turned off the panel says so instead.

Settings → Server → UAM and access → Access → Terminal, off by
default, adds a terminal panel that runs a login
shell in the Project's folder, or in the Thread's worktree when opened from a
Thread in one: your `$SHELL` if it is an absolute path to an
executable, otherwise `bash` or `sh`. The setting is kept in `sessions.json`
as `terminal` and can also be changed with `PATCH /api/settings`
`{"terminal": true}`. At most 8 terminals are open at once.

**Security warning.** While the setting is on, anyone who can sign in gets a
shell on this host as the user running `uam web`, with that user's files and
credentials. Anyone signed in could already have the agent run commands in
yolo mode, so this adds no new capability, but it is a plain shell: the agent's
permission prompts and policy do not govern it. Turn it on only if you would
hand every holder of the access token a shell. A connected instance acts with
the access key it was paired with, so anyone who can sign in to an instance
connected to this one can turn the setting on here and open a shell, with no
further confirmation: connect only an instance whose users you would trust with
that.

A terminal lives as long as its panel's connection. Closing the panel,
reloading the page or losing the connection hangs up the shell and the
command it runs; there is no reattach. Turning the setting off or stopping
the service closes every open terminal the same way.
