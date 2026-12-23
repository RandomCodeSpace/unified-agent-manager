---
id: guide/limitations
kind: guide
summary: Known limitations and out-of-scope behaviours of uam web.
status: current
topics: [limitations, caveats]
---

# Limitations

Part of [[guide/index]].

- **Linux logout.** Closing an SSH tunnel normally leaves agent work
  running. If logind sets `KillUserProcesses=yes`, logging out can
  kill UAM started from a login shell. Check `uam web status` for a
  warning. The [[guide/getting-started#Boot service|systemd user unit]]
  runs outside that login session but needs lingering to stay up after
  the last logout. To inspect explicit settings and drop-ins, run
  `systemd-analyze cat-config systemd/logind.conf | grep KillUserProcesses`.
  A commented setting leaves the distribution default in effect.
- **Restart, crash or reboot.** With [[guide/running-the-service#Resume interrupted turns|automatic recovery]],
  by default for Threads in Allow all, UAM asks agents to continue from
  their saved conversations. Other interrupted turns wait for you.
  An agent may repeat actions even when asked to check first.
  Without a boot service, run `uam web` again. A conversation with no
  first message may have no saved Copilot session to reopen.
- **Before retrying, check what ran.** An **Interrupted** call may
  already have changed files or finished. If Copilot crashed, a shell
  command it started can keep running outside UAM's control. **Run
  again** immediately sends a request to repeat a started call.
  A call waiting for permission never ran. **Ask again** immediately
  requests another try under the usual permission rules. Neither button
  waits for a second Send. Read-only Threads and exhausted budgets
  prevent retries.
- **Detached shells.** After you stop a turn, Copilot may refuse to
  cancel a detached shell. Check the host before assuming it stopped.
  **Status unavailable** means UAM could not refresh the task list.
  Old entries may remain visible and follow-ups waiting for a shell
  may stall until the next successful refresh.
- **File changes.** A closed Thread uses the last saved Copilot diff.
  Later shell writes can be missing from Changes and may fail to
  prevent Settle or Archive. Check the working tree yourself before
  relying on a clean report.
- **Conversation ownership.** Avoid using the same conversation in
  Copilot's terminal while UAM has it open. A steer arriving just
  after a turn ends can start a new turn.
- **Model changes.** UAM won't force compaction to fit a smaller
  context. If Copilot cancels or needs consent, the recorded selection
  stays. A partial switch, failed effort reset or uncertain result can
  close the conversation with an error. Copilot may have changed some
  settings. The next send must restore the recorded selection first.
- **Diagrams.** Use fenced `mermaid` blocks. Large or unsupported
  diagrams may stay static. Interactive conversion can use a paid
  Utility model call. See [[guide/conversation#Diagrams and code]].
- **Upgrading from older UAM versions.** Stop old terminal hosts with
  the old binary before replacing it. Current UAM has no controls for
  those sessions.
- **Files of removed features.** UAM does not read or delete these files
  beside `sessions.json`. You can delete them when UAM is stopped:
  `drawings/` (the index of the removed diagram editor; your drawings are
  in each Project's `docs/` folder) and
  `connected-notification-cursors.json`. For the removed planner's
  `board.db` and `lanes/`, look for work in the lanes first. See
  [[adr/0007-remove-the-planner#What remains on disk]].
