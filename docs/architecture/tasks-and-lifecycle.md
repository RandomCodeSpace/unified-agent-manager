---
id: architecture/tasks-and-lifecycle
kind: architecture
summary: Architecture notes for Projects, Project badges, Tasks, models, effort/context, task lifecycle, defaults, and importing previous sessions.
status: current
topics: [architecture, tasks, projects, badges, lifecycle, models, defaults, import]
covers:
  - internal/web/manager.go
  - internal/web/create.go
  - internal/web/stage.go
  - internal/web/delete.go
  - internal/web/check_gate.go
  - internal/web/failure_retry.go
  - internal/web/projects.go
  - internal/web/badge.go
  - internal/web/import.go
  - internal/web/history.go
  - internal/web/model.go
  - internal/store/
  - internal/agentapi/
---

# Tasks, projects, and lifecycle architecture

## Projects, Tasks, models, titles and subagents

- Date: 2026-09-24 (decided in issues #140 and #142)

This section extends [[reference/http-api#HTTP contract]] and replaces it where they differ.
Only Copilot is registered. Providers share the contracts below, except for
the explicitly advertised context-size capability.

### Projects and Tasks

A **Project** is a directory the user adds. Its **Tasks** are the web
sessions (the routes keep the `sessions` name) whose `web.project_id` names it.

- Projects live in a top-level `web_projects` object in `sessions.json`,
  keyed by a UUID: `{id, name, dir, created_at}`. `dir` is canonical
  (absolute, symlinks resolved) and must be an existing directory when the
  Project is added. A directory has at most one Project, and `dir` never
  changes.
- A Task's record keeps `workdir` (copied from the Project) and gains
  `web.project_id`, `web.model` (empty means the provider default) and
  `web.title` (the provider's title, sanitized and bounded). `name` may be
  empty; browsers show `name || title || "New task"`.
- `web.effort` stores the chosen effort; empty means Default.
  `web.context_size` stores the chosen tier; absent or empty means `default`.
  Context usage is live state and is never written to this record.
- On start, each web record without `web.project_id` is assigned to the
  Project for its `workdir`, which is created (named after the directory)
  when missing, in one store update. Only such records are touched, so the
  migration is idempotent and a removed Project does not come back.
- Removing a Project deletes it and its Task records. Deleting a Task deletes
  its record. Both close open conversations but never delete them at the
  provider, never touch the directory, and are refused with 409 while a
  Task concerned is starting, working or waiting for input.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Provider.Models` → `[]Model{ID, Name, Efforts, ContextSizes}` | The selectable models, their effort levels, and available context tiers with token budgets. Empty or `ErrUnsupported` means the provider default only. A provider that lists models must support `SetModel`. |
| `OpenRequest.Model`, `Effort`, `ContextSize` | Used only when creating a conversation, never as resume overrides. |
| `Conversation.SetModel(ctx context.Context, model, effort, contextSize string) error` | Applies the complete, validated selection from the next turn on. The caller never changes it during a turn. |
| `Item.AgentID`, `Delta.AgentID`, `Interaction.AgentID` | Empty for the main agent, otherwise the provider's subagent instance ID. |
| `Turn.Model` | The model the provider reported for the turn. Not persisted. |
| `EventTitle` (`Event.Title`) | The provider-generated conversation title. |
| `EventSubagent` (`Event.Subagent`) | Upserts `Subagent{ID, ParentToolCallID, Name, Description, Model, Effort, Status, Error, StartedAt, EndedAt, Runs}`. Model and effort are optional provider reports. Status is `running`, `idle`, `completed`, `failed` or `cancelled`. A completed agent can become idle or start another run after its previous end; failed and cancelled agents remain final. `Runs` (optional) lists its runs, see "Chat with an idle subagent"; the service merges an update's runs with the known ones by start time, so one with fewer, such as a record rebuilt from recorded events, loses none; an update without runs ends the latest known run with its status. |
| `EventContext` (`Event.Context`) | Reports main-agent `Context{Used, Limit}` in tokens. Kept in memory only. |
| `History` → `{Items, Subagents}` | Subagent items carry `AgentID`; subagent records are rebuilt from recorded events. |

Copilot mapping: `AgentID` is the event envelope's `agentId`, so a subagent's
prompt, replies and tool calls never enter the main transcript, live or in
history. `subagent.started/configured/completed/failed` map to `EventSubagent`, with
`ParentToolCallID` from `toolCallId`; the second, cancelled completion Copilot
sends on disconnect is ignored. Started events can report the model;
configured events report the resolved model and effort. UAM does not infer
either from the parent Task. `session.title_changed` maps to `EventTitle`,
the last main-agent `assistant.usage.model` of a turn to `Turn.Model`,
`models.list` entries with no policy or an `enabled` policy to `Models`,
and `SessionConfig` to the selection at creation. Switching uses the SDK's
generated `session.model.switchTo` RPC so its result can be checked.

### Models

The catalog is loaded when the service starts and reloaded by `GET /api/meta`
once it is older than five minutes, because entitlements change. A failed
reload keeps the previous catalog. When browser requests overlap, only the
most recent request can update the catalog or its error. A model outside
the catalog is refused with 400.

### Effort and context

Effort levels come from the selected model's catalog entry, in provider
order. An empty `efforts` list means there is no effort control. A nonempty
effort requires an explicit model other than `auto` and must match a listed
level. Default is stored as an empty string and selected with
`{"effort": ""}`; it does not promise a particular runtime effort.

Context sizes are `{id, tokens}` entries. Copilot advertises `default` and,
when available, `long_context`, using the corresponding billing prompt
budgets. These are not the model's total context window. No known budget
means no size option; `auto` has none. The `context_size` capability enables
per-Task selection and is the first provider-parity exception. A provider
without it accepts only Default. The browser warns that long context may
cost more; models carry their token prices since #188 (see Usage and
credits). Creation defaults to `default`;
an explicit empty `context_size` also selects `default`.

Model, effort and context size are validated together under the Task's
operation lock. On PATCH, an omitted field keeps its current value. A model
change preserves omitted effort and context size only if the new model
supports them; otherwise they reset to Default. Explicit incompatible
choices return 400 without contacting the provider. Creation may leave the
model empty, but an explicit PATCH `{"model": ""}` is 400. Actual changes
during a turn return 409. Settled and archived Tasks also refuse these changes.

With an open conversation, UAM records the selection only after the provider
confirms success. Closed conversations keep the selected values for the
next open, which reapplies all three before sending a prompt. Resume itself
does not override the provider's settings. If reapplication fails, the
prompt is not sent.

Copilot always receives the selected effort and context tier on a switch.
Default effort is set with a separate call after the switch, because a switch
cannot carry an empty effort. This reset is
not atomic with the switch. A cancelled switch or one requiring compaction
consent returns 502 and leaves the recorded selection unchanged. UAM runs
the provider's compaction preflight without supplying consent. Deferred,
unknown, inconsistent or partially applied results also return 502, mark
the Task failed, and close the conversation so another prompt cannot use
unconfirmed settings. UAM does not attempt a rollback; the next explicit
open must successfully reapply the stored selection.

The optional summary field `context: {used, limit}` contains the latest
main-agent usage report. For Copilot, `limit` is the active prompt budget.
UAM preserves the reported counts, including usage above the limit. The
field is absent before a valid live report and after restart, reopening or
a selection change until another report arrives. It is not reconstructed
from history. Updates use the existing `session` event. Compaction success,
compaction failure and truncation produce transcript notices, including on
history replay; the meter changes only when a fresh usage report arrives.

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/projects` | – | `{"projects": [Project]}` |
| `POST /api/projects` | `{"dir", "name"?}` | 201 `Project`; 400 not an absolute, existing directory; 409 `{"error", "project_id"}` when the directory has a Project |
| `PATCH /api/projects/{id}` | `{"name"?, "branch_link"?, "output_style"?, "skills"?, "branch_prefix"?, "check_command"?}` | `Project` (empty name resets to the directory's base name); 404 |
| `DELETE /api/projects/{id}` | – | 204; 404; 409 while any of its Tasks is busy |
| `POST /api/sessions` | `{"project_id", "provider", "model"?, "effort"?, "context_size"?, "name"?, "prompt"?, "request_id"?}` | 201 `SessionSummary`; 400 unknown project or invalid selection; 409 when the directory no longer exists. `workdir` is no longer accepted. |
| `PATCH /api/sessions/{id}` | `{"name"?, "model"?, "effort"?, "context_size"?}` | `SessionSummary`; empty `name` shows the title again; 400 nothing to change or invalid selection; 409 selection change while a turn runs; 502 provider refused or did not confirm the selection |
| `DELETE /api/sessions/{id}` | – | 204; 404; 409 while busy |
| `GET /api/sessions/{id}/subagents/{agent_id}` | – | `{"seq", "subagent": Subagent, "items": [Item]}`; 404 |

A `DELETE` without a body needs no `Content-Type`; it still passes the
`Host`, cross-origin and cookie checks.

Shape changes:

- `ProviderInfo` gains `models: [{id, name, efforts: [string], context_sizes: [{id, tokens}]}]` and `capabilities.context_size`.
- `Project`: `id`, `name`, `dir`, `created_at`.
- `SessionSummary` gains `project_id`, `model`, `title`, `last_model` (from the
  latest turn that reported one; live only), `subagents_running` and
  `background_tasks_running` (the open conversation's unfinished background
  shell tasks; added 2026-09-27). `name`
  may be empty. It also gains `effort`, `context_size` (always `default` or
  the selected tier), and optional `context: {used, limit}`.
- `SessionDetail.items` holds only the main agent's items; it gains
  `subagents: [Subagent]`.
- `Item` and `Interaction` gain `agent_id` (omitted for the main agent).
- `Subagent`: `id`, `parent_tool_call_id`, `name`, `description`, `status`,
  `model`, `effort`, `error`, `started_at`, `ended_at`, `runs` (empty fields
  omitted); each run is `{started_at, ended_at?, status, trigger}`.

### Event stream additions

| Event | `data` |
|---|---|
| `snapshot` | gains `"projects": [Project]` |
| `item`, `delta` | gain `agent_id` (omitted for the main agent); they stay on the Task's stream |
| `subagent` | `{"seq", "session_id", "subagent": Subagent}` (selected session) |
| `project` | `{"seq", "project": Project}` (added or renamed) |
| `project_removed` | `{"seq", "project_id"}` |
| `session_removed` | `{"seq", "session_id"}` |

The subagent GET captures `seq`, metadata and items under the same manager
lock used for SSE updates. Browsers buffer subagent events during the fetch
and apply only events with `seq` greater than the response's sequence, in
their original order. This boundary also excludes captured events delivered
after the response. Bounded queues and the stream snapshot rules are unchanged.

## Project badges

- Date: 2026-09-24 (decided in #184)

Each Project has a badge: two characters and a palette key, stored on the Project and shown in the UI as an 8px dot in that tone (see [[design/foundations#Badges]]).

- **Text.** Two uppercase ASCII letters or digits, unique among Projects. The first is the name's first ASCII letter or digit (or `P` when it has none); the second is the last (so "config" gets `CG` and "configuration" gets `CN`), falling back to a random remaining character, free A–Z, or any free pair.
- **Colour.** A key from the fixed ten-tone palette: `red`, `orange`, `amber`, `lime`, `green`, `teal`, `cyan`, `blue`, `violet`, `pink`. UAM picks among unused tones first, then all ten; the server stores only the key.
- **Assignment & storage.** Assigned on Project creation (and repaired on startup for missing/invalid/duplicate badges), preserved across renames and restarts, stored in `web_projects` as `badge: {"text", "color"}` and returned on every `Project` response and `project`/`snapshot` event.

## Task lifecycle

- Date: 2026-09-24 (decided in #157)

A Task is **active** until the user settles or archives it. A **settled**
Task is one the user marked complete; it is read-only until reopened. An
**archived** Task is read-only until unarchived (restoring it as active/Finished).
Deleting is allowed only after archiving, so a Task is never deleted by a single click.

| Action | From | Preconditions | Effect |
|---|---|---|---|
| Settle | active | not busy (`starting`, `working`, awaiting the user); queue empty; no pending interaction | stage `settled`, `settled_at` set; the provider conversation is closed if open |
| Reopen | settled | none | stage active, `settled_at` cleared; the next prompt reopens the same conversation |
| Archive | active or settled | from active, the settle preconditions | stage `archived`, `archived_at` set; the conversation is closed if open. An active Task archived this way keeps `settled_at` empty. |
| Unarchive | archived | none | stage active (`completed` / Finished in UI), `archived_at` cleared; no turn is started |
| Delete | archived | none | removes the UAM record; the provider conversation is not deleted |
| Remove Project | any | every Task in it archived, or none | removes the Project and its archived records |

- **Storage.** The record's `web` object gains `stage` (`settled` or
  `archived`; absent means active), `settled_at` and `archived_at`. A record
  without a stage, and one with a stage this version does not know, loads as
  active, so nothing migrates.
- **Read-only.** A settled or archived Task refuses with 409 every prompt
  mode, the queue routes, and model, effort, context-size and mode changes.
  The Task can be renamed while settled, but not once archived. Viewing it
  never opens its conversation. Settling needs no pending interaction and closes the
  conversation, so a settled Task has nothing to answer.
- **Pending.** Besides the requests that make a Task wait for the user, an
  Allow all (`yolo`) approval still on its way to the provider counts as pending. Settling
  or archiving waits for it.
- **Stop first.** A Task that is running, starting or waiting for the user
  cannot be settled or archived. The user stops the turn, and answers or
  clears what waits, first. Settling therefore never interrupts work.
- **Retries.** A repeated `request_id` of a prompt sent before the Task was
  settled still returns its recorded outcome.

### Transcripts of Tasks that are not open

- Date: 2026-09-24 (decided in #193; replaces "a settled or archived Task
  shows no transcript after the service restarts")

Viewing a Task whose conversation is not open reads its recorded transcript
without opening the conversation. That covers settled and archived Tasks,
closed and failed ones, and every Task after the service restarts until its
conversation opens again. Viewing means `GET /api/sessions/{id}`, the
snapshot of `GET /api/events?session={id}`, and `GET
/api/sessions/{id}/subagents/{agent_id}`.

- **Read-only.** Reading sends nothing, changes neither mode nor model, and
  leaves the Task as it was: its stage, state and `updated_at` stay, and a
  settled or archived Task stays read-only. A failed read changes nothing
  either; the detail says why.
- **Copilot.** The adapter reads the persisted journal with
  `sessions.readPersistedEvents` (experimental). It does not create, resume
  or activate the session, so it takes no in-use lock and starts no hook or
  MCP server. It retains at most 16 MiB of encoded events and 64 pages,
  newest first. A longer journal keeps its newest part and sets
  `history_truncated`; a tool call begun before that part is left to record
  paging rather than shown without its start. Older pages are drained, keeping
  only their subagent lifecycle events and tool-output starts, to finish
  the SDK snapshot and release its handle. The SDK exposes no release-cursor
  call. Cancellation is bounded by the read context; a cursor left after an
  interrupted continuation expires after five idle minutes. The experimental
  API excludes ephemeral events and may omit payloads reconstructed only
  for an active session. The transcript is rebuilt by the same code as a
  reopen. When this was checked with CLI 1.0.88, reading left the journal
  unchanged and showed the same items, subagents and attachments as a resume. A
  resume is not used for reading: it takes the
  in-use lock and activates the session.
- **Missing journals.** CLI 1.0.88 returns an unstructured RPC -32603 error
  containing `journal is unavailable` for an absent or unreadable journal.
  The adapter maps that text to `ErrConversationNotFound`; a recorded-error
  test pins the match. It cannot distinguish a missing journal from an
  unreadable one.
- **State.** `SessionDetail` gains `history`: `loaded`, `loading` or
  `unavailable`, and `history_reason` when unavailable. Detail also has `seq`;
  browsers discard an older detail response after a newer history event.
  The first view answers `loading` at once and starts the read; a `history` event then
  carries the items. A conversation that opens reads the record itself and
  also sends a `history` event.
- **Bounds.** At most two reads run at a time; views of a Task that is being
  read share its read. A transcript read this way stays in memory and is
  dropped after 10 minutes without a view while no event stream watches the
  Task; the next view reads it again. A failed read is tried again on a view
  a minute later. Encoded retained items and subagent metadata are capped at 16 MiB per history,
  keeping its newest items; the history frame stays below the 32 MiB
  subscriber limit. Cached histories share a 64 MiB budget with
  least-recently-viewed eviction, including watched Tasks under pressure.
  A delete or a send cancels an in-flight read. Import uses the HTTP request
  context and waits at most five seconds for a read slot, then returns 503.
- **Subagents.** Nothing of a conversation that is not open runs, so a
  subagent the record leaves running shows as cancelled, as it does when a
  conversation closes.

| Provider contract addition (`internal/agentapi`) | Meaning |
|---|---|
| `HistoryReader.ReadHistory(ctx, ReadRequest{ConversationID, Workdir}) (History, error)` | Optional. Reads a record without opening the conversation; `ErrConversationNotFound` when the ID has none |
| `History.Truncated` | Only the newest part of a record too large to read whole was returned |

| Event | `data` |
|---|---|
| `history` | `{"seq", "session_id", "history", "history_reason"?, "history_truncated", "items": [Item], "subagents": [Subagent]}`: replaces the main-agent items and the subagents the browser shows |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/sessions/{id}/settle` | – | 200 `SessionSummary`; 404; 409 wrong stage, busy, queued prompts, a pending interaction, or a subagent or background task still running |
| `POST /api/sessions/{id}/reopen` | – | 200 `SessionSummary`; 404; 409 unless settled |
| `POST /api/sessions/{id}/archive` | – | 200 `SessionSummary`; 404; 409 when archived, or when active and a settle precondition fails |
| `POST /api/sessions/{id}/unarchive` | – | 200 `SessionSummary`; 404; 409 unless archived |
| `DELETE /api/sessions/{id}` | – | 204; 404; 409 unless archived |
| `DELETE /api/projects/{id}` | – | 204; 404; 409 unless every Task in it is archived |
| `POST /api/sessions/{id}/prompt`, the queue routes | unchanged | 409 while settled or archived |
| `PATCH /api/sessions/{id}` | unchanged | 409 for `model`, `effort`, `context_size` or `mode` while settled or archived, and for `name` while archived |

`SessionSummary` gains `stage` (omitted while active), `settled_at` and
`archived_at` (omitted while unset). A stage change moves `updated_at`, is
written to `sessions.json`, and sends a `session` frame.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/sessions/{id}` | – | `SessionDetail` gains `seq`, `history` and `history_reason`; a Task whose conversation is not open answers `loading` at once, and a `history` event follows |

## Check gate

`check_gate.go` ([[guide/conversation#Check gate]]). With
`Settings.check_gate` on, `applyTurnLocked` starts the gate when a turn
ends completed, its timing finalized, and `turnFacts` holds an edit. The
gate is open only while the Thread is active and completed, with no owner
Stop held, no budget reached or wrap-up running, and an empty queue; it is
checked again when the run ends. One run per Thread (`webSession.gate`).

The command is `Project.check_command`, else `detectCheckCommand` in the
Thread's folder (file reads only: Makefile `test` target, `package.json`
test script with the lockfile's package manager, `go.mod`). It runs like a
chart command: the owner's shell in its own process group, no input,
`chartEnv` (no `UAM_*` variables), `checkGateTimeout` (10 minutes), the last
256 KB of stdout and stderr kept. It asks for no permission, so it runs
only in Allow all Threads (`checkGateOpenLocked`): in Safe and Assisted the
code and build files the agent edited would otherwise run without the
approval those modes require. The note and the prompt carry
`checkGateTail` (failing lines first, at most 4 KB); the failure words come
from `gitLabFailureOf` and the counts from `countsOf`.

The result is a `notice` item (``UAM ran `<command>` · …``), held in memory
like UAM's other notices, timed 1 ms before the turn's end so it stays in
that turn. A failure, while `gateRounds` is under `checkGateRounds` (2),
queues a prompt with the `uam-gate-` request ID prefix (`isPeerRequest`:
no ledger entry, not editable, dropped on restart) through the normal drain;
its text starts `[uam] check gate: `, which the transcript shows no bubble
for. A send of any other request ID cancels the run, and one not from UAM
resets `gateRounds`; settling, archiving and deleting cancel it too.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/check-commands` | – | `{"<project id>": {"command", "found_in"}}` for each Project (not No Project) whose folder names a check command |
| `PATCH /api/projects/{id}` | `{"check_command"}` | `Project` with `check_command`; `""` clears it; 400 over 1024 bytes, a backtick or a control character |
| `PATCH /api/settings` | `{"check_gate": bool}` | `Settings`; `check_gate` is omitted while off |

## Failure recovery

`failure_retry.go` ([[guide/conversation#Failure recovery]]). With
`Settings.failure_retry` on, `applyTurnLocked` arms a continuation when a
turn fails as `rate_limit` (waits 30 s, 2 m, 5 m; three in a row) or
`context_limit` (no wait, once) while the Thread is active, with no owner
Stop held, no budget reached and no wrap-up. `webSession.retry` is the
pending one (`SessionSummary.retry`: `at`, `attempt`, `of`; live only),
`retries` counts those sent in a row, reset by a completed turn or a send
of the owner's.

When the timer fires and the Thread is still failed and open, the
continuation goes to the head of the queue with the `uam-retry-` request
ID prefix (`isPeerRequest`: no ledger entry, not editable, dropped on
restart) and the queue is resumed, so prompts queued before the failure
follow it; a `context_limit` one is `compact_first`. It is the text
`Continue where you stopped; the last turn failed with <kind>.`, never the
failed prompt (manager.go: a turn is never resumed or replayed). A send of
the owner's, a queued prompt of the owner's, Stop, settle and archive drop
a pending one. When a rewind resets the conversation, it also drops the
pending retry or the continuation its timer queued during the rewind.

`TestAimockContinueAfterRateLimit` runs the real CLI against aimock: a 429
turn fails as `rate_limit`, and the continuation's model call carries the
failed prompt once in its history. aimock cannot produce a `context_limit`
failure (its 400 context errors come back as `query`), so that path is
covered with the fake provider only.

| Method and path | Body | Result |
|---|---|---|
| `PATCH /api/settings` | `{"failure_retry": bool}` | `Settings`; `failure_retry` is omitted while off |

## Task defaults for new Tasks

- Date: 2026-09-24 (decided in #171); moved from each Project into Settings on
  2026-09-25

One setting, shared by every browser, says what a **new Task** starts with:
`{provider, model, effort, context_size, mode}`. **New thread** opens a draft on
these defaults (the Task record is created only on the first Send); the first
message goes through the normal composer, and the provider or Utility model titles the Task
from it. Projects carry no defaults of their own (legacy per-Project `defaults` in older `sessions.json` are migrated once on load and cleared).

- **Storage.** `web_settings` gains an optional `task_defaults` object with
  all five keys, omitted until set. On load, defaults with a missing
  provider, a control character, an oversized value, an unknown context size
  or a mode other than `safe`, `assisted`, or `yolo` are cleared. An empty context size
  loads as `default`.
- **Checks on write.** The provider must be registered. Model, effort and
  context size are checked against the provider's models exactly as a Task's
  selection is, so a context size other than `default` needs the provider's
  context-size capability. `mode` must be `safe`, `assisted`, or `yolo`; empty is refused.
  An empty context size is stored as `default`. A failed check is 400 and
  changes nothing; the same value again writes nothing.
- **Resolved by the browser.** The server applies no defaults to `POST
  /api/sessions`, which already takes no prompt and no name. The browser
  resolves the setting against the live models. A default model the
  provider no longer offers, or hidden in Settings, falls back to `auto` (or
  the first visible model), with no effort and context size `default`, so New
  task never fails on a stale default. With the setting unset, a new Task
  starts with the provider's own defaults: `auto`, no effort, `default` and
  `safe`.
- **Import** takes the setting's model, effort and context size when the
  conversation's own model is no longer offered, and its mode.

### HTTP changes

| Method and path | Body | Result |
|---|---|---|
| `PATCH /api/settings` | gains `"task_defaults"?: {provider, model, effort, context_size, mode}` | `Settings`; 400 when it is not an object or fails the checks above |
| `POST /api/projects` | `{"dir", "name"?}` | 201 `Project`; a `defaults` key is ignored |
| `PATCH /api/projects/{id}` | `{"name"?, "branch_link"?, "output_style"?, "skills"?, "branch_prefix"?}` | `Project`; a `defaults` key is ignored; 404 |

`Settings` gains `task_defaults`, omitted until set; `context_size` is
`default` unless a tier is chosen. A change sends a `settings` frame.
`Project` no longer has `defaults`.

## Importing previous sessions

- Date: 2026-09-24 (decided in #192, from the research in #138)

A Project lists the conversations its provider recorded for the Project's
directory, and the user can import one as a Task. This is a
capability-gated exception to the provider-parity rule. A provider offers
`import` only when it can list conversations by folder and can tell that another client
holds one open. Copilot probes `sessions.checkInUse` and
`readPersistedEvents` once per provider instance and advertises `import` only
when both are supported.

- **List.** `Importer.Previous` lists the conversations whose working
  directory is exactly the Project's directory: Copilot's `session.list` with
  an exact `cwd` filter, remote sessions left out. A Copilot session appears
  only after its first message. UAM leaves out conversations any Task is
  linked to, sanitizes titles like other provider labels, sorts newest first
  by `updated_at`, and returns at most 100. `in_use` comes from `InUse`.
- **Import.** The conversation must be listed for the Project's directory, no
  Task may be linked to it, and no other client may hold it. UAM reads its
  transcript with the reader of the Task lifecycle section, then creates an
  active Task linked to it. Nothing is sent to the model. The Task starts in
  state `closed` with the transcript loaded: viewing never opens it, and its
  next prompt opens it. It keeps the model the record last selected for the
  main agent when the provider offers that model, otherwise it takes the
  Task defaults of Settings when they name this provider, otherwise the
  provider default. It takes the mode of those defaults. The provider's title
  is shown until the user names the Task.
- **In use.** `InUse` is Copilot's `sessions.checkInUse` (experimental). It
  reports other processes
  holding the conversation on this host under the same `COPILOT_HOME`,
  including a uam terminal session and a terminal `copilot --resume`. It
  never reports the CLI of uam web itself; uam web tracks its own open
  conversations. Only imported or terminal-linked Tasks
  run this check before every send, command, steer and subagent follow-up,
  and before a queued prompt is sent. While another client holds the
  conversation, the write is refused with 409 and nothing is sent; a queued
  prompt stays at the front and the queue pauses. A check that fails refuses
  with 502, and nothing is sent. The check times out after five seconds and
  releases the Task operation lock while waiting. If a lifecycle operation
  changes the Task meanwhile, the send is refused and must be retried.
- **Race window.** The check is a snapshot, not a lock. A client that opens
  the conversation after the check, while UAM opens it, sends, or runs the
  turn, is not caught. Two writers then fork the journal without an error
  (#138), and each keeps its own view of the history. While uam web holds a
  conversation, a terminal `copilot --resume` shows Copilot's "Session in
  use" dialog; "Resume anyway" is the user's choice.
- **Legacy terminal links.** Saved `web.terminal_session` metadata from retired terminal sessions remains on disk for compatibility and triggers the in-use check, but the `terminal_session` API field was removed from `SessionDetail` (see [[adr/0004-web-interface]]). Deleting the web Task deletes only its own record, never the provider's conversation.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Capabilities.Import` | The provider implements `Importer` |
| `Importer.Previous(ctx, workdir) ([]PreviousConversation, error)` | Conversations recorded with exactly `workdir` as their working directory; empty lists all local conversations with their Workdir |
| `Importer.InUse(ctx, ids) ([]string, error)` | The IDs another process holds open; a snapshot, never the provider's own runtime |
| `PreviousConversation{ID, Title, Workdir, CreatedAt, UpdatedAt}` | `Title` is untrusted provider text |
| `History.Model` | The main agent's model as the record last selects it, or "" |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/previous/counts` | – | 200 `{project_id: count}` for every Project, including zero, capped at 100; one provider listing without in-use checks; 502 on listing failure |
| `GET /api/projects/{id}/previous` | – | 200 `[{"provider", "conversation_id", "title", "created_at", "updated_at", "in_use"}]`, `[]` without an importing provider; 404 unknown Project; 502 when listing or the in-use check fails |
| `POST /api/projects/{id}/previous/{conversation_id}/import` | ignored (`Content-Type: application/json`) | 201 `SessionSummary` with `state: "closed"`; 400 invalid ID; 404 unknown Project, or a conversation not listed for its directory or gone; 409 already a Task, held by another client, or the directory is gone; 502 when listing, the in-use check or the read fails; 503 when the read queue is busy or import is cancelled |
| `POST /api/sessions/{id}/prompt`, `/command`, `/subagents/{agent_id}/prompt` | unchanged | 409 while another client holds the conversation; 502 when the check fails |
| `GET /api/meta` | – | `capabilities` gains `import` |

The record's `web` object gains `terminal_session`, the ID of the tied
terminal record, and `imported`, a durable boolean marking imported Tasks.
The capability flag is the authority for import support; providers setting it
must implement `Importer`.
