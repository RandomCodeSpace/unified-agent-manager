---
id: guide/limitations
kind: guide
summary: What UAM cannot do, and what to check yourself.
status: current
topics: [limitations, caveats]
---

# Limitations

Part of [[guide/index]].

What UAM cannot do, and what to check yourself.

- **Linux logout.** If logind uses `KillUserProcesses=yes`, your logout
  can stop UAM. `uam web status` warns you. The
  [[guide/getting-started#Boot service|boot service]] prevents this, if
  lingering is on. To see the setting, run
  `systemd-analyze cat-config systemd/logind.conf | grep KillUserProcesses`.
  A commented setting leaves the distribution default in effect.
- **Restart, crash or reboot.** With [[guide/running-the-service#Resume interrupted turns|automatic recovery]],
  by default for Threads in Allow all, UAM asks agents to continue from
  their saved conversations. Other interrupted turns wait for you.
  An agent may repeat actions even when asked to check first.
  Without a boot service, run `uam web` again. A conversation with no
  first message may have no saved Copilot session to reopen.
- **Before you retry, check what ran.** An **Interrupted** call can have
  changed files or finished. After a crash of Copilot, its shell command
  can continue outside the control of UAM. **Run again** and **Ask again**
  send the request at once. A call that waited for a permission never ran.
- **Detached shells.** After you stop a turn, a detached shell can
  continue. Check the machine. **Status unavailable** means that UAM could
  not read the list of tasks: it can show old entries, and messages that
  wait for a shell can stay in the queue.
- **File changes.** For a closed Thread, **Changes** shows the last saved
  state. Later writes of a shell can be missing there, and Settle and
  Archive do not see them. Before you remove a worktree, run `git status`
  in it.
- **One program for each conversation.** Do not use the same conversation
  in the Copilot terminal while UAM has it open.
- **Messages to a running turn.** A message that arrives just after the end
  of the turn can start a new turn.
- **Model changes.** UAM does not compact a conversation to fit a smaller
  model. If a change of the model fails in part, the conversation can close
  with an error. The next message sets the model again first.
- **Diagrams.** Use fenced `mermaid` blocks. Only a flowchart of at most
  60 nodes is interactive. All others are pictures. See
  [[guide/conversation#Diagrams and code]].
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
