---
id: architecture/turns-and-subagents
kind: architecture
summary: Architecture notes for steering/queueing messages, subagent stop/chat, tool calls/thinking/approvals in turns, and step times.
status: current
topics: [architecture, steer, queue, subagents, turns, tool-calls, approvals]
covers:
  - internal/web/subagents.go
  - internal/web/turn_activity.go
  - internal/web/turn_timing.go
  - internal/web/queue.go
  - internal/web/send.go
  - internal/web/answer.go
  - internal/adapter/copilot/turn.go
  - web/packages/ui/src/lib/transcript.ts
---

# Turns, queueing, and subagents architecture

## Steer and queue

- Date: 2026-09-24 (decided in #149, built in #151)

A message sent while a turn runs either **steers** that turn or waits in a
**queue** until the turn ends. Steering uses the provider's own mid-turn
delivery. UAM holds the queue itself, because that is the only queue every
provider can offer the same way.

### Queue

- Each Task has its own first-in, first-out queue in memory. It holds at most
  20 prompts, each within the usual prompt size limit. Nothing in it reaches
  the provider while a turn runs.
- When a turn ends `completed`, UAM sends the head through the normal submit
  path with the head's own `request_id`. Steers do not end a turn early,
  because one provider idle covers the prompt and every steer folded into it.
  The head leaves the queue before UAM sends it, so it can no longer be
  cancelled, and it gets the usual `accepted`, `rejected` or `uncertain`
  outcome. UAM never resends it. If UAM sent nothing because a turn was
  running after all, the head goes back to the front. A peer steer refused
  after the turn completed returns to the queue and drains as a new turn.
  If the Thread changes during the holder check or the request cannot be
  saved before sending, the head goes back and the queue pauses.
- The queue **pauses** when a turn ends `cancelled` or `failed`, when the
  conversation exits or is closed, and when a prompt meant to start a turn (a
  drained head or a normal send) comes back `rejected` or `uncertain`. It
  stays paused across later turns until the user resumes or clears it. A
  stopped turn is never followed by queued work on its own. An empty queue is
  never paused.
- Cancelling a queued prompt removes it and never contacts the provider.
  There is no reordering; the owner can edit a queued prompt's text in place (`PUT /api/sessions/{id}/queue/{request_id}`) or cancel it.
- Stopping the service drops every queue. UAM does not send the prompts and
  forgets their request IDs. Anything that waits for the service to be idle
  before stopping it should treat a Task with `queued > 0` as busy.

### Steer

- UAM accepts a steer only while a turn runs (`working` or waiting for the
  user). UAM does not change the Task's state for a steer. The turn it joins
  reports its own end, and the queue drains only after that. A steer that
  reaches the provider after that turn ended can start a new turn, which the
  provider reports like any other turn start.
- An accepted steer cannot be withdrawn. When the provider uses it, its user
  item carries `delivery: "steer"`. When the turn is stopped or fails without
  using it, the transcript gets a notice that quotes it, "Steer not
  delivered: the turn was stopped" (or "the turn failed").
- A lost response is `uncertain`. UAM resends nothing.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Conversation.Steer(ctx, prompt)` | Adds the prompt to the running turn. Same outcomes as `Send`, plus `ErrUnsupported` when the provider cannot steer. The adapter tracks delivery and reports an unused steer as an `ItemNotice`. |
| `Item.Delivery` (`delivery`) | `"steer"` on a user item that joined a running turn as a steer. |

`Steer` is its own method, not a mode on `Send`. The two have different
callers and different turn semantics, and a separate method leaves `Send` and
its callers unchanged.

Copilot mapping: `Send` passes no mode and returns `ErrBusy` while a
foreground turn runs. With no mode the CLI delivers the prompt at once when
its main agent is idle, even while a background shell runs. An explicit
`Mode: "enqueue"`, or any prompt sent during a turn, is held until
`session.idle`, which CLI 1.0.88 withholds while a background shell runs, so
such a prompt could wait forever. `Steer` passes `Mode: "immediate"` and keeps the returned `messageId`. A
main-agent `user.message` with that `messageId` marks the steer as used, and
`delivery: "steering"` sets `Item.Delivery`. A steer that arrives during the
turn's final model call gets a follow-up call in the same turn, with
`delivery: "queued"`. It counts as delivered but carries no mark. A steer
still unused at an aborted or failed `session.idle` gets the notice, and
`session.abort` drops unused steers. One still unused at a completed idle
reached the CLI after that idle, and the CLI starts a new turn with it. A
main-agent `user.message` with `delivery: "idle"` reports `TurnWorking`, so
that turn is tracked and can be stopped. When a steer arrives, Copilot also moves
a running foreground shell command to the background. That completes the
shell's tool call, and the adapter ignores the output the shell keeps
sending under the same call ID.

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/sessions/{id}/prompt` | `{"text", "request_id", "mode"?}` | `mode` is `send` (default), `queue` or `steer`. While a turn runs, `send` is 409, `queue` is 202 `Submission` with `status: "queued"` (409 when the queue holds 20), and `steer` is 202 `Submission` `accepted`, `rejected` or `uncertain` (409 when the provider cannot steer). While no turn runs, `queue` and `steer` send like `send`, except that `queue` joins a queue that is about to drain. |
| `DELETE /api/sessions/{id}/queue/{request_id}` | – | 204, also when already cancelled; 404 unknown; 409 already sent |
| `PUT /api/sessions/{id}/queue/{request_id}` | `{"text"}` | 204, the owner's queued prompt keeps its place, files, attachments and settings with the new text; 400 empty with nothing attached; 404 unknown; 409 already sent or queued by another Thread; 413 too large |
| `POST /api/sessions/{id}/queue/{request_id}/steer` | – | 204, a peer message or reply steered into the running turn; 400 not a peer entry; 404 not queued; 409 no running turn or the provider cannot steer |
| `POST /api/sessions/{id}/queue/resume` | – | 204; sends the head at once when no turn runs |
| `POST /api/sessions/{id}/queue/clear` | – | 204; cancels every queued prompt and unpauses |

A repeated `request_id` for a prompt still in the queue returns its `queued`
`Submission` in any mode and never queues it twice. Once the prompt is
cancelled, `status` is `cancelled`. Once it is sent, the repeat returns the
send's outcome. `last_submission` changes when a prompt is sent or steered,
not when it is queued or cancelled.

Shape changes:

- `Submission.status` gains `queued` and `cancelled`.
- `SessionSummary` gains `queued` (count).
- `SessionDetail` gains `queue: [{request_id, text, queued_at}]` and
  `queue_paused`.
- `Item` gains `delivery` (omitted unless `"steer"`).

A queue change is Task activity and moves `updated_at`.

### Event stream additions

| Event | `data` |
|---|---|
| `queue` | `{"seq", "session_id", "queue": [QueuedPrompt], "paused"}` (selected session), after every queue change |

The service sends a `queue` frame under the same lock as the change it
describes, then the `session` frame with the new `queued` count. The frame
therefore sits in `seq` order with the state around it. Stop turn, for
example, sends `queue` with `paused: true` and then `session` with
`cancelled`.

## Stop one subagent

- Date: 2026-09-24 (decided in #160)

`Conversation.CancelSubagent(ctx, agentID)` stops the exact agent instance.
Copilot sends `session.tasks.cancel` with the envelope `agentId`, never the
parent tool-call ID. It does not abort the parent, send another prompt, or
suppress a replacement agent that the parent chooses to launch.

`POST /api/sessions/{id}/subagents/{agent_id}/cancel` takes no body or request
ID and returns 200 with the current `Subagent` record directly. As with other
POST controls, it requires `Content-Type: application/json`, authentication,
and a same-origin request. Unknown Tasks or agents return 404. Only a known
running agent in an active Task with an open conversation can start a stop;
otherwise the route returns 409. A known terminal agent returns 200 without
opening its conversation. Accepted stops are not sent again while the provider
completion event is pending. A provider failure returns 502 and leaves state
unchanged for an explicit retry; a completion that races the reply wins.

The record remains running until the provider reports its terminal status.
Copilot's `subagent.completed` with `cancelled: true` supplies `cancelled`,
published through the existing subagent event and detail response. Parent and
sibling status follows their own provider events.

An accepted stop or a provider-confirmed cancellation expires the target's
pending interactions. Cancelled history and later permission replays cannot
restore them. Cleanup uses `Interaction.AgentID` and preserves other agents'
requests. For Copilot questions (`ask_user`), the adapter pairs `ask_user` with
`user_input.requested` by request ID to populate `AgentID` and `ToolCallID`
(see "Copilot questions" below); any unattributed question stays pending because
UAM cannot safely assign it to the stopped subagent.

## Chat with an idle subagent

- Date: 2026-09-24 (decided in #169)

`Subagent.Status` gains `idle`, which is not terminal: the live provider
reports that the subagent finished and takes a follow-up. `failed` and
`cancelled` stay final. `completed` becomes `idle` only on the provider's
report. An accepted or uncertain UAM follow-up makes it `running`; so does
a new subagent turn or a task-list report of reuse by the main agent. A reused
agent keeps its ID, original parent tool call and transcript, starts a new
active period and clears its previous end time. The task list settles it:
an agent that takes follow-ups returns to `idle`, any other to `completed`.
Stale running reports and duplicate end events do not reopen a completed run.
When a conversation closes or its runtime exits, `idle` falls back to
`completed`.

`Subagent.Runs` (2026-10-02) keeps each run, oldest first, so the transcript
can be split per run: `{StartedAt, EndedAt, Status, Trigger}`. The latest run
carries the record's `Status` and `EndedAt` (zero while running); an earlier
run keeps the status it ended with. `Trigger` is `spawn` for the first run,
`user` for an accepted or uncertain UAM follow-up, and `agent` for reuse seen
in a new subagent turn or a task-list report. A new turn seen while
`PromptSubagent` is sending to that agent counts as the follow-up's run; the
main agent reusing the agent in that same moment cannot be told apart.
Duplicate and stale reports add no run. At most 50 are kept: the first and
the newest. Copilot tracks runs live only: a record rebuilt from recorded
events (reopen, history and subagent pages) has only its spawn run. Existing
fields keep their meaning; a UAM follow-up still leaves `StartedAt` at the
previous start, so its run's `StartedAt` is the send time.

`Conversation.PromptSubagent(ctx, agentID, text)` sends a follow-up to the
exact agent instance. The main agent does not see the message. When the
follow-up's run ends, Copilot wakes the main agent with the result, as for
any background subagent (see "Subagents run in the background" below).
Ambiguous failures wrap `ErrSubmissionUncertain` and are never resent.

Copilot reads `session.tasks.list`. A subagent is `idle` only when the entry
for its exact agent ID says `idle`, in either execution mode (until
2026-12-10 only `sync`, when background subagents were rare). The list is read
after a `subagent.completed` that was not cancelled, on a new turn from a
finished subagent, and after each `session.background_tasks_changed`. These
reads also detect completed or idle agents reused outside UAM's composer.
A reopened conversation reads the list once; UAM's own record never
restores `idle`. `session.tasks.sendMessage` targets the agent ID, never the
parent tool call. `sent: false` is a refusal, with the provider's error. The
follow-up's events carry the agent ID and go only to the subagent's
transcript.

`POST /api/sessions/{id}/subagents/{agent_id}/prompt` takes
`{"text", "request_id"}` and returns 202 with a `Submission`, validated as a
Task prompt: 400 for a missing UUID or empty text, 413 over the prompt limit.
A repeated `request_id` returns the recorded outcome without a second send.
These outcomes are kept apart from the Task's submissions, in memory and
bounded the same way; `last_submission`, the queue and the Task's state do not
change. Unknown Tasks or agents return 404. The route returns 409 unless the
Task is active, its conversation is open, it runs no turn and waits for no
answer, and the subagent is `idle`, or when the provider cannot chat with a
subagent. It never opens a conversation. Status changes arrive through the
existing subagent event and detail response.

## Subagents run in the background

- Date: 2026-12-10

A `task` call in Copilot's `sync` mode holds the main agent's turn until the
subagent returns, so the Thread takes no message in that time except as a
steer. The SDK and the CLI (1.0.124) have no session or agent option that
changes the default, and the CLI's own system prompt tells the model to
prefer `sync`; a model follows an instruction to the contrary only some of
the time. The adapter therefore rewrites the main agent's calls in its
pre-tool hook (`backgroundArgs`):

- `task`: `mode` becomes `background`, whatever the model sent. The call
  returns at once with the agent's ID.
- `read_agent` with `wait: true` on a subagent that still runs: `wait`
  becomes `false` and `timeout` is dropped, and the agent is told
  (`AdditionalContext`) that it is woken with the result. While a waiting
  `read_agent` holds the turn the CLI delivers no steer; a waiting `task`
  call it moves to the background instead. Without this second rewrite a
  model that waits right after the start would make steering worse than
  `sync` did.

A subagent's own calls (`AgentID` set) are left alone: its wait holds only
itself. `tool.execution_start` still reports the arguments the model sent;
the subagent's `executionMode` and the task list report the real mode.

When a background subagent ends while the main agent is between turns,
Copilot emits `subagent.completed`, then a `system.notification`
(`agent_idle`), a `read_agent` call of its own making, and a model call in
which the agent reads the result: a turn that no message started. The
adapter starts that turn itself (`expectWakeLocked`) just before it reports
the subagent's end, so no reader sees the Thread finished with a result
unread, and ends it as completed when Copilot starts none within
`wakeGrace` (15 s). A subagent that ends during a turn is read in that
turn, and a synchronous one (a subagent's own child) starts none. The same
holds when a follow-up's run ends. For a subagent the owner stopped
(`tasks.cancel`) Copilot starts no turn, and the adapter expects none.

In `internal/web`, a completed turn with subagents still running is not the
end of the work: the creator's end note (`childEndLocked`) and the answer to
a Thread message (`peerTurnEndLocked`) wait until the subagents have ended,
and go with the turn the provider starts to read their results or, when
none follows, when the last one ends. A fresh prompt interrupts the pending
peer reply. The finished notice, Settle, Archive, routines and budgets
already read `subagents_running`. The queue is not held: a queued message is sent
when the turn ends, while the subagents run. The summary's `state` stays
`completed` in that time; a client shows Working from `subagents_running`.

## Tool calls, thinking and approvals in the turn

- Date: 2026-09-24 (decided in #181)

A permission request now names the tool call it is for, so the browser can
show a decided request on that call's row instead of as a line of its own.
This section holds the backend part of the contract.

- **Link.** `Interaction.ToolCallID` (`tool_call_id`) is the ID of the `tool`
  item, with the same `agent_id`, that the request is for: for a permission,
  the call that needs it; for a question, the tool call that asked it
  (Copilot's `ask_user`, see "Copilot questions" below). It is empty when
  the provider does not say or the adapter does not know the item. The
  browser treats an empty ID, or one that matches no item it holds, as no
  link.
- **Copilot.** Every permission request kind in the Copilot SDK (`v2.0.7` in `go.mod`) has an optional
  `toolCallId`: shell, write, read, url, mcp, custom-tool, memory, hook,
  factory and the three extension kinds. The adapter reads the same field
  from the raw JSON of a kind the SDK cannot read, and trims it. It is the
  `toolCallId` of the tool execution events, which the transcript already
  uses as the tool item's ID.
- **Sanitizing.** The service keeps `tool_call_id` only if it is valid UTF-8,
  at most 256 bytes, and holds no space or control character. It drops
  anything else rather than cleaning it, because a changed ID would match no
  tool item.
- **Where.** Every serialized `Interaction` carries the field:
  `SessionDetail.interactions` (also inside the `snapshot` frame), the
  `interaction` frame, and the reply of
  `POST /api/sessions/{id}/interactions/{iid}`. `SubagentDetail` has no
  interactions. A subagent's requests are in the Task's `interactions`, with
  their `agent_id`.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Interaction.ToolCallID` (`tool_call_id`, omitted when empty) | The ID of the `tool` item, with the same `AgentID`, that a request is for: the call a permission is for, or the call that asked a question. Empty when unknown. |
| `Item.EndedAt` (`ended_at`, omitted when running or unknown) | Recorded completion timestamp of a step (`tool.execution_complete` for tools; event timestamp for thoughts). UAM keeps the earliest `time` across updates so live and history items agree; durations are computed strictly from `time` and `ended_at`. |

### HTTP additions and changes

No route changes. `Interaction` gains `tool_call_id`, omitted when empty.

### Browser

The browser shows what ran in the turn, in the order it ran, and nothing about
it after the transcript.

- **Tool rows.** Each `tool` item is one row in its turn: a status mark, the
  tool name, and its main argument on one line, ellipsised. The argument comes
  from the input JSON per tool (`web/packages/ui/src/lib/transcript.ts`): the command for
  `bash`, the URL for `web_fetch`, the path for `view`, `create` and `edit`,
  the pattern for `grep` and `glob`, the query for `sql`, the skill name, the
  description for `task`; an unknown tool takes the first of those keys it
  has, then its first string value, then the JSON itself; a non-JSON input
  shows as is. The full input and output stay behind the row's disclosure.
  The owner's later screenshot direction groups consecutive calls under an
  expandable summary of successful operations, with distinct known file paths
  and explicit running, failed and missing-result counts. Every original row
  stays available inside; prose, thinking, questions and subagent rows remain
  interleaved. Turn foreground durations are recorded (`internal/web/turn_timing.go`) and shown on the turn sign-off (see [[reference/web-commands#Autopilot and Stop]]); individual step durations are shown only when both `time` and `ended_at` are recorded. Background task status remains separate.
- **Thinking.** A reasoning item's text shows inline, clamped to three lines
  (measured, so one long paragraph clamps too) with Show more / Show less;
  while it streams, the latest three lines show. An empty reasoning item is
  not drawn. The expanded state is remembered per item for the browser
  session, as before. Copilot history restores thinking from the recorded
  assistant message's `reasoningText`, including messages with no visible
  content. Live reasoning is not duplicated when that message arrives.
- **Approvals.** A decided request whose `tool_call_id` matches a tool item
  with the same `agent_id` appears only as a mark on that row: a shield and a
  word, "auto" when the resolution is `allowed (yolo)` (Allow all), "allowed" for
  `answered`, "denied" for `rejected`, "expired" for `expired`. The tooltip
  and the accessible name give the full resolution. When several requests
  name one call, the mark shows the latest outcome and a count of earlier
  requests; its tooltip and accessible name retain every resolution. A
  decided request without a matched call joins its turn's rows at its time,
  as a quiet row of the same kind. Pending
  requests stay action cards after the transcript, and are the only requests
  drawn there.
- **Questions.** Every provider's question interaction renders a question
  block in its turn, linked to its tool when known and standalone otherwise.
  Copilot's `ask_user` also restores the question and choices from the tool input
  (`{"question", "choices"}`), and once the call completes, the answer from
  its output ("User selected: <choice>" for a choice, "User responded:
  <text>" for typed text, per a probe on CLI 1.0.88; any other text is shown
  whole) under "You answered", with the chosen choice marked. A call left
  open after a restart or stopped turn reads "No answer." A decline is
  read from the linked interaction's `rejected` state, or, from history, from
  the output the CLI records for it: a *completed* call whose output is
  "User responded: The user was unable to respond due to an error". A failed
  call shows its output. This comes from the tool item, so it survives a
  reload and a restart. The live question interaction, when the adapter
  linked it (see below), or a decided question whose text matches the call
  when it did not, is claimed by that block. Repeated questions with the same
  text match calls in time order. A pending question also keeps its action
  card, where the user answers it.
- **Copilot questions.** The SDK's `ask_user` callback carries the question,
  its choices and the request ID. The `user_input.requested` event carries the
  same request ID with its `toolCallId` and the envelope's agent ID, so the
  adapter pairs the two by request ID, whichever arrives first: a pending
  question that has no tool call yet is emitted again with the link and its
  agent; an event that arrives first is kept for the callback. The adapter
  marks the owner's answers as interactive human responses in the SDK and
  leaves automated answers unattributed. Elicitations pair with
  `elicitation.requested` the same way. A connector's display name labels
  the form or link without changing its source. Each side is capped at 16;
  an unmatched event expires after 30 seconds. An event without a tool call
  links nothing, and a callback without a request ID shows without a link.
- **Subagents.** Subagent views draw the same rows, blocks and marks,
  with the requests whose `agent_id` is the subagent's.
