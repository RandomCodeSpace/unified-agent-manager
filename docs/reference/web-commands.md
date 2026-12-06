---
id: reference/web-commands
kind: reference
summary: Reference of slash commands and built-in commands accepted by a Thread in uam web.
status: current
topics: [commands, slash-commands, reference]
covers:
  - internal/adapter/copilot/commands.go
  - internal/web/commands.go
  - internal/web/slash_commands.go
  - internal/web/autopilot.go
  - internal/web/background_cancel.go
  - internal/web/background_output.go
  - web/e2e/composer-commands.spec.ts
---

# Web commands and execution state

The command menu reads the current provider catalogue. A command is executable
only when UAM has a handler for its effects and result. Unsupported commands stay
visible with a reason and are rejected before the native invocation. Discovery
can reopen an active Thread's exact conversation, but first checks whether another
client holds an imported or terminal-linked conversation. Settled and archived
Threads remain read-only.

## Copilot support

This table describes the web adapter for the Copilot Go SDK (`go.mod`, currently `v2.0.7`). A
command also has to exist in the installed runtime's catalogue. Its native
aliases are accepted, including `goal`, `yolo`, and `models`.

| Commands | Web behavior |
| --- | --- |
| `btw` | Ask aside without adding a turn to the conversation (`POST /api/sessions/{id}/aside`; see [[guide/conversation#Ask aside (`/btw`)]]). |
| Discovered skills; `init`, `review`, `blame`, `fleet`, `research`, `security-review` | Resolve the native prompt and submit it with the selected Thread model. Referenced files and attachments are supported. |
| `autopilot` / `goal` | Invoke native autopilot, including its on/off, objective, and credit-limit arguments. Reconcile execution mode and report the native objective state. Autopilot does not change permissions. While Settings → Conversation → High risk → Autopilot is off (the default) it is not listed in the composer and every argument but `off` is refused (the CLI takes any other word, `show` included, as an objective). |
| `allow-all` / `yolo` | Change the Thread's permission policy: `on`/`allow-all` selects Allow all, `off`/`default` selects Safe, `show` reports it, and no argument toggles it. |
| `permissions` | Open permission settings when given no argument; `on`/`allow-all` selects Allow all, `off`/`default` selects Safe, and `show` reports the policy. |
| `model` / `models` | Open model settings, or select one offered Thread model ID. Native global/repository and plan-model options are not accepted. |
| `rename` | Open rename, or rename this web Thread. |
| `context`, `usage`, `list-dirs`, `env`, `skills` | Display native read-only output. Arguments are rejected before invocation. |
| `compact` | Invoke native compaction, with optional focus instructions. The Thread shows Compacting while it runs; the outcome is a transcript notice, and the command result only says it completed. |
| `plan` | Start Copilot's native plan mode. The plan is reviewed above the composer (see [[guide/approvals-and-safety#Native planning]]); nothing leaves plan mode without your decision. |
| `every`, `after` | Disabled: web scheduling is not supported. |
| `cwd`, `add-dir` | Disabled: these change directories outside Thread project settings. |
| `share`, `remote` | Disabled: publishing and remote-session handlers are not implemented. |
| Other native/client commands | Disabled until their effects and required web handlers are supported. |

The native catalogue controls whether a command can run during an active turn.
Commands use their own endpoint and never become Queue or Steer submissions.
Control and read-only commands refuse attachments before invocation; the browser
can preserve the draft. Text, completion, timeline-entry and subcommand-selection
results do not mark the foreground Working. Selecting a subcommand prefills the
composer for explicit submission. Native model/dialog results cannot be invoked
through an unsupported command to bypass Thread model settings.

## Autopilot and Stop

For user-facing safety policy, confirmation rules, and Settings toggles, see [[guide/approvals-and-safety#Execution mode]] and [[guide/approvals-and-safety#Autopilot is a high-risk setting, off by default]].

Execution mode (`interactive`, `plan`, or `autopilot`) is separate from the
Thread's permission policy (`safe`, `assisted`, or `yolo`). Runtime mode and objective state come
from `session.mode.get` and `session.autopilotObjective.getState`, refreshed on
provider events and exact reopen. Objective state is `active`, `paused`, or
`completed`; credits are the provider's current credit-window usage and limit.
A reported zero is preserved. Missing values are not inferred.

The transcript shows elapsed foreground time while working and the recorded
duration after completion, cancellation, or failure. It includes autopilot
continuations, but excludes time waiting for your approval or answer, time
waiting in the queue and independent background work. Completed durations
survive reloads and service restarts. Imported history without timing
evidence and unfinished turns after a lost runtime connection have no claimed
duration.

An assistant idle or explicit autopilot session-idle boundary does not complete
an autopilot foreground turn. A final session-idle event, with no autopilot mode
or with an abort, ends it, as does the session-idle event that follows the
agent's `task_complete`, which still reports the autopilot mode. Interactive assistant idle still ends the foreground
while a background server keeps running. If execution mode cannot be read,
UAM waits for authoritative session completion rather than guessing interactive
mode. Disconnect retains the last state as unknown; a service restart has no
live execution observation until the provider is read again.

Stop serializes with command execution, requests interactive mode to disable
future autopilot continuation, then aborts active work. Abort is attempted even
if the mode change fails, and partial failures are reported. Stop pauses queued
follow-ups and never grants pending permissions. Changing to Allow all through the
permission control or an explicit permission command retains its existing
behavior of approving pending permission requests.

## Background shell cancellation

`POST /api/sessions/{id}/background-tasks/{task_id}/cancel` accepts no body and
returns `{accepted: true, background_tasks: ...}` after a fresh native task read.
The selected record must be a known, running shell belonging to the Thread. The
adapter checks the fresh native record's type before calling `session.tasks.cancel`.
Subagent IDs are refused by this route. Foreground cancellation and other shell
processes are unaffected.

An accepted request may still have `status: running`: the UI reports Stop
requested until the provider reports a terminal state. Missing/non-shell IDs
return 404; unknown, closed, read-only or inactive Threads and refused cancellation
return 409. A failed refresh retains the last snapshot with `known: false` and
returns an error. Subagents keep their separate cancellation endpoint.

## Background shell output

`GET /api/sessions/{id}/background-tasks/{task_id}/output?cursor=` returns
`{text, cursor, more, done}`: at most 8 KB of the shell's output after the
cursor, from the start when the cursor is empty. `more` means output is already
waiting after `text`; `done` means the shell ended and `text` reaches the end.
The task must be a shell the Thread lists. Nothing polls on the server: the
browser reads on open and again while the panel stays open. The adapter reads
with `session.tasks.readOutput`, which serves detached shells only; a shell
whose output the CLI does not keep answers 404.

## Command outcomes and retries

`POST /api/sessions/{id}/command` returns the existing Submission shape with an
optional `command_result`. The result is text, completed, select, or an action
opening an existing web control. A prompt result has no `command_result` and
uses normal turn events.

UAM durably reserves a request ID before invoking a potentially mutating command.
A lost or ambiguous response is uncertain and never automatically retried. The
latest 64 command request IDs and outcomes survive restart; a repeated retained
ID returns that result without invoking again. A storage failure before the
reservation is confirmed prevents invocation. A failure to persist the final
result reports an error; the earlier reservation still prevents replay.

Runtime testing remains a separate release check from fake-provider and race
regressions. No custom continuation-count limit or automatic permission grant is
implemented by this command surface.
