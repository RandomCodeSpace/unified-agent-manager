---
id: guide/limitations
kind: guide
summary: Known limitations and out-of-scope behaviours of uam web.
status: current
topics: [limitations, caveats]
---

# Limitations

Part of [[guide/index]].

- **Logout policy.** The service survives the end of an SSH session only when
  the host does not kill user processes at logout. systemd-logind does that
  when `KillUserProcesses=yes` (the compiled-in default on some
  distributions). Check the effective setting, including drop-ins, with
  `systemd-analyze cat-config systemd/logind.conf | grep KillUserProcesses`;
  a commented line means the distribution default applies. UAM does not
  change that policy; `uam web status` warns when it is on. The
  [[guide/getting-started#Boot service|boot service]] runs under your systemd user manager, not
  the login session, so the policy does not end it.
- **Reboot.** A reboot ends the service and every running turn. Records keep
  the exact conversation IDs, so conversations can be reopened afterwards, but
  the interrupted turn is not continued. The [[guide/getting-started#Boot service|boot service]]
  starts the service again at boot, or at login without lingering; without a
  systemd user manager nothing starts it until you run `uam web`.
- **Restart mid-turn.** A restart (or crash) never resumes or replays the turn
  it cut, Allow all included: Copilot conversations reopen without continuing
  pending work, so the next prompt runs normally. A shell command or tool
  call that had started and not finished is shown as an **Interrupted** card
  naming it. **Run again** only puts a prompt to run it again in the
  composer; nothing runs until you send it, and the usual permission rules
  apply. A call that was still waiting for your permission never ran: its
  card says "Not run: it was waiting for your permission", and **Ask again**
  sends the request to run it again at once, so the permission prompt comes
  back after one click (never skipped). Neither button shows on a read-only
  Thread, and Ask again is disabled while the budget is reached. Either
  request quotes the command from the call's full record, never the card's
  shortened label; when that record cannot be read, it names the call
  instead so the agent uses its own record. A command
  the restart did not stop may still have run to its end.
- **Retired UAM terminal sessions.** Saved terminal records and profiles stay
  on disk but have no controls in current UAM. Use the older binary to stop
  existing terminal hosts before replacing it. Copilot conversations can
  still be imported as Threads after the in-use check.
- **Removed planner.** The planner was removed
  ([[adr/0007-remove-the-planner]]). At startup uam deletes its
  `board.db` (with `board.db-wal` and `board.db-shm`) and the lane worktrees
  under `lanes/` beside `sessions.json`, and each lane's repository forgets
  its worktree. The `uam-plan-*` branches it created in a Project's
  repository stay: list them with `git branch --list 'uam-plan-*'` and, after
  checking that nothing on a branch is still needed, remove it with
  `git branch -D <branch>`.
- **Copilot sessions without a prompt.** Copilot saves a conversation only
  after its first message. A session created without a prompt cannot be
  reopened after the service restarts.
- **Diagrams.** Only fenced ` ```mermaid ` blocks render; other diagram
  languages stay code. The interactive React Flow view handles up to 60 nodes
  (larger or unsupported types stay as the Mermaid SVG image), non-flowchart
  React Flow conversions cost one Utility-model call per source after a
  restart, and the first Mermaid diagram on a page lazily loads a 3.4 MB
  sandbox script (see [[guide/conversation#Diagrams and code]]).
- **Late steers (Copilot).** A steer that arrives while Copilot writes the
  last reply of a turn is answered right after that reply, in the same turn.
  Steered messages look like any other message. One that arrives
  just after the turn ended starts a new turn.
- **Selection changes (Copilot).** UAM does not force compaction to make a
  smaller context size fit. If Copilot requires consent or cancels a switch,
  the change fails and the Thread keeps its recorded selection. Returning
  effort to Default uses an experimental Copilot SDK operation, separate
  from the model switch. If that reset fails after the switch, or Copilot
  cannot confirm which settings applied, UAM marks the Thread failed and closes
  the conversation. The provider may have partly changed; UAM does not claim
  the selection succeeded or try to roll it back. The next explicit send
  must first restore the recorded settings successfully.
- **Tool programs: a failed result is not cut (Copilot).** With **Let agents
  run tool programs** on, a call made inside a program whose result is an
  error longer than 8 KB reaches the program whole; a direct call gets the
  short note and a saved file. For a failed call inside a program, Copilot
  CLI 1.0.124 runs only the failure hook, which can add context but cannot
  change the result. Successful results inside a program are cut at 8 KB,
  and what the model reads is the program's own result, which is cut too
  (see [[guide/copilot]]). To fix when a CLI lets that hook change the result.
  Rechecked for the check digest (Copilot SDK 2.0.11, CLI 1.0.124): the
  failure hook's answer still has no place for a changed result.
- **Detached shells (Copilot).** UAM reads detached shells via the typed
  `tasks.list` RPC (`copilot-sdk/go/v2`, requiring Copilot CLI 1.0.121+).
  Once a turn is stopped while a detached shell is running, Copilot CLI 1.0.117+
  refuses to cancel that shell through UAM (see [[guide/threads#Stop turn]]).
  When a `tasks.list` read fails, the background-tasks chip shows
  `Status unavailable` (keeping previously reported shells), and subagent
  follow-ups or autopilot turns waiting on an attached shell may stay running
  until the list reads again.
- **Copilot session diffs.** A Thread's own files come from Copilot's
  session diff, which includes files written by shell commands, read while
  the conversation is open, plus its edit tool calls. uam saves each read
  with the Thread, so a closed Thread, also after a uam restart, uses the
  last read without resuming its conversation. The diff is read when the
  Changes view shows it or when Settle or Archive checks the Thread, so a
  file written through a shell command after the last read does not stop
  Settle or Archive until the conversation opens again.
- **Opening a web conversation elsewhere at the same time.** Do not
  continue a web session's conversation in Copilot's own terminal UI while
  the web interface has it open.
- **Commands started by a provider that crashes.** Copilot runs shell
  commands in separate process sessions. If the provider process is
  killed abruptly, a command it had already started may keep running until it
  finishes; UAM does not track or stop it.
- **Older uam binaries** do not know about web sessions and show them as
  ordinary stopped sessions.
