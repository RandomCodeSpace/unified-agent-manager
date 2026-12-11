---
id: reference/http-api
kind: reference
summary: HTTP routes, authentication, SSE event stream, and JSON payloads of the uam web service.
status: current
topics: [http, api, sse, endpoints, payloads]
covers:
  - internal/web/server.go
  - internal/web/events.go
  - internal/web/detail_events.go
  - internal/web/event_socket.go
  - internal/web/history_page.go
  - internal/web/archive.go
  - internal/web/compression.go
  - web/packages/ui/src/api.ts
---

# HTTP API

The transport, authentication, event-stream, and paging contract of the web interface ([[adr/0004-web-interface]]). Domain-specific route additions are detailed in [[reference/web-design-notes]], [[reference/web-commands]], and [[reference/settings-management]].

## HTTP contract

All JSON. All `/api/*` routes except `/api/auth`, `/api/login`, and the MCP OAuth callback require the session cookie; file-key grant and artifact routes validate their own signed credentials, and `/api/events/socket` authenticates the WebSocket upgrade against the same session cookie.
Errors are `{"error": "<message>"}` with a 4xx/5xx status.

### Core routes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/auth` | – | `{"authenticated": bool, "required": true}` |
| `POST /api/login` | `{"token"}` | 204, sets cookie; 401 on mismatch |
| `POST /api/logout` | – | 204, clears cookie |
| `GET /api/meta` | – | `{"version", "providers": [ProviderInfo], "recent_workdirs": [string], "temp_root", "service", "disk", "output_styles", …}` |
| `GET /api/sessions` | – | `[SessionSummary]` |
| `POST /api/sessions` | `{"provider", "project_id", "name"?, "model"?, "effort"?, "context_window"?, "mode"?, "place"?, "prompt"?, "request_id"?}` | 201 `SessionSummary` |
| `GET /api/sessions/{id}` | – | `SessionDetail` |
| `PATCH /api/sessions/{id}` | `{"name", …}` | `SessionSummary` |
| `POST /api/sessions/{id}/prompt` | `{"text", "request_id", "files"?, "attachments"?, "compact_first"?}` | 202 `Submission` |
| `POST /api/sessions/{id}/cancel` | – | 202 `SessionSummary` |
| `POST /api/sessions/{id}/close` | – | `SessionSummary` |
| `POST /api/sessions/{id}/interactions/{iid}` | `Answer` | `Interaction`; 409 already resolved; 410 expired |
| `GET /api/sessions/{id}/changes?scope=session\|task\|turn\|workspace` | – | `Changes` |
| `GET /api/sessions/{id}/changes/file?scope=…&path=…` | – | `FileDiff` |
| `GET /api/events?session={id}` | – | `text/event-stream` (SSE) |
| `GET /api/events/socket?path=…` | – | WebSocket event stream (used over plain HTTP; falls back to SSE) |

Additional domain route families live in `internal/web/server.go` (and typed mirrors in `web/packages/ui/src/api.ts`):
- **Projects & filesystem**: `/api/projects/*`, `/api/fs/dirs`, `/api/worktrees/*` (see [[architecture/tasks-and-lifecycle]], [[architecture/safety-and-workspace]])
- `GET /api/sessions/{id}/files/tree` lists one folder. Omitting `dir`, leaving it empty or passing `.` lists the Thread’s top folder.
- **Lifecycle, queue, branch/rewind, search & export**: `/api/sessions/{id}/{settle,reopen,archive,unarchive,delete,queue,branch,rewind,edit,export,aside,diagram-graph,todos}`, `/api/search` (see [[architecture/tasks-and-lifecycle]], [[architecture/turns-and-subagents]])
- **Settle check**: `POST /api/settle-check` starts the check of every finished Thread not checked yet and answers 202 `{"threads": n}` (409 while Suggest settling is off or no decision model is available); `POST /api/sessions/{id}/settle-check` forces one finished, quiet Thread's check and answers its `SessionSummary` (see [[guide/threads#Settle suggestion]])
- **Pinning**: `POST /api/sessions/{id}/pin` and `POST /api/sessions/{id}/unpin` set an active Thread's `pinned` and answer its `SessionSummary`; pinning a settled or archived Thread is a 409. Neither counts as activity (see [[guide/threads#Sidebar]])
- **Commands, autopilot, background shells & terminal**: `/api/sessions/{id}/{command,autopilot,background-tasks,terminal}` (see [[reference/web-commands]], [[architecture/safety-and-workspace]])
- **Subagents, surfaces, charts, forms & published pages**: `/api/sessions/{id}/{agents,surface,charts,artifacts}` (see [[guide/agents-and-automation]])
- **Settings, configuration, MCP, providers, GitLab, routines & usage**: `/api/settings`, `/api/configuration/*`, `/api/mcp/*`, `/api/providers/*`, `/api/gitlab/*`, `/api/routines/*`, `/api/usage/*`, `/api/session-stats` (see [[reference/settings-management]], [[architecture/settings-and-usage]])

`request_id` is a client-generated UUID per submission. A repeated
`request_id` returns the recorded `Submission` without contacting the
provider. A prompt while a turn is active returns 409.

Shapes (fields in `snake_case`):

- `ProviderInfo`: `name`, `display_name`, `available`, `reason`, `capabilities` (`cancel`, `permissions`, `questions`, `session_diff`, `history`).
- `SessionSummary`: `id`, `provider`, `name`, `workdir`, `conversation_id`, `state`, `state_detail`, `open`, `pending`, `created_at`, `updated_at`, `capabilities`.
- `state` is one of `idle`, `starting`, `working`, `awaiting_permission`, `awaiting_answer`, `completed`, `cancelled`, `failed`, `interrupted`, `closed`.
- `SessionDetail`: `SessionSummary` fields plus `items: [Item]`, `interactions: [Interaction]`, `history_truncated`, `last_submission: Submission|null`.
- `Item`, `ToolCall`, `Interaction`, `Option`, `Question`, `Answer`, `FileDiff`: the JSON forms in `internal/agentapi`.
- `Submission`: `request_id`, `status` (`accepted`, `rejected`, `uncertain`), `error`, `time`.
- `Changes`: `scope`, `label` (plain statement of what the scope includes), `supported`, `reason`, `files: [{path, status, additions, deletions}]`.
- `Project`: `scratch: true` marks No Project, always present and listed first ([[guide/threads#Projects]]). `POST /api/sessions` in it makes the Thread a new folder under `dir`, and any `place` but `current` is 400, as is a worktree `place` for its routines. Deleting one of its Threads also deletes that folder unless another Thread works in it; a Thread made since the `scratch` folder was made, whose folder is then deleted, is deleted (`session_removed`); Run again in a deleted folder is 409, and importing a conversation into it is 400. `DELETE /api/projects/{id}` and a `PATCH` that changes its name are 400, and so is `POST /api/projects` for its folder or any folder in it.

### Event stream

`GET /api/events?session={id}` first sends one `snapshot` event, then updates.
The snapshot is taken under the same lock that registers the subscriber, so
there is no gap and no duplicate between them. Every event's `data` is JSON
with a `seq` field from one service-wide counter; clients ignore any update
whose `seq` is not greater than the snapshot's.

| Event | `data` |
|---|---|
| `snapshot` | `{"seq", "sessions": [SessionSummary], "session": SessionDetail\|null}` |
| `session` | `{"seq", "session": SessionSummary}` (any session) |
| `item` | `{"seq", "session_id", "item": Item}` (selected session; upsert by `item.id`) |
| `delta` | `{"seq", "session_id", "item_id", "kind", "text"}` (append) |
| `tool_output` | `{"seq", "session_id", "agent_id"?, "item_id", "text"}` (append to the existing tool's output; opt-in below) |
| `items_trimmed` | `{"seq", "session_id", "items": [{"id", "agent_id"?}]}` (remove evicted transcript items and mark history truncated) |
| `interaction` | `{"seq", "session_id", "interaction": Interaction}` (upsert by `id`) |
| `submission` | `{"seq", "session_id", "submission": Submission}` |

Additional live event types emitted on the main and detail streams (`internal/web/events.go`, `internal/web/detail_events.go`) include `history`, `subagent`, `project`, `project_removed`, `session_removed`, `queue`, `settings`, `usage`, `turn_activity`, `turn_timing`, `background_tasks`, `schedules`, `mcp_status`, `skills_loaded`, `plan_version`, `model_calls`, `notify`, `save_status`, `aside`, `surface`, `child_thread`, `message_pairs`, `steered_peer`, and detail-stream events (`detail_snapshot`, `detail_page`, `detail_ready`, `detail_reset`, `body`, `body_current`, `body_delta`, `body_output`).

A comment line is sent every 15 seconds. Each subscriber has a bounded queue;
a subscriber that falls behind is disconnected, and the browser's automatic
reconnect receives a fresh snapshot. Provider event processing never waits on
a subscriber.

The browser opts in with `&tool_output=delta`. Output-only appends to running
tools then send only the new text; starts, rewrites, metadata changes and
completion still send full `item` events. Clients without the parameter retain
the full-item protocol. For every client, repeated rewrites of a running tool's
output (a CLI's sliding tail window) send at most one full item per 250 ms, the
latest on a trailing timer; any other change, completion included, sends at
once. A running shell call's `tool.tail` holds its newest output lines (at most
10 of at most 512 bytes, `err` for stderr), which Copilot streams live as
`tool.shell_output`; the compact row carries it, at most one row per 250 ms
with the latest on a trailing timer, while the output's appends stay
immediate. The completion clears it. Sequence numbers are monotonic, not contiguous. Full
snapshots and subagent detail responses retain the complete current output.
The browser batches transcript updates once per animation frame while visible.

When the retained transcript exceeds the item or byte budget, `items_trimmed`
follows the update that triggered eviction. IDs are scoped by agent, with an
absent `agent_id` identifying the main agent. Browsers remove those items from
the main and open subagent transcripts. A subagent fetch replays newer trims
alongside other buffered frames; trims already covered by its snapshot are
ignored. Closing its panel aborts the fetch and releases its transcript and
buffer. Main history and detail hydration each reserve at most 256 frames and
2 MiB of serialized string data, charged at two bytes per UTF-16 code unit. The
two owners therefore share a 4 MiB allowance. Overflow discards the affected
buffer and offers an explicit Retry
from a fresh snapshot instead of displaying incomplete output.

The browser negotiates `history=recent` on `GET /api/events?session={id}` and
`GET /api/sessions/{id}`. Initial snapshots and replacement `history` frames
then carry only the newest page plus `history_before`, an opaque cursor. An
empty cursor means the beginning of retained history; an absent cursor means
the server uses the legacy full-history contract. Other clients retain that
contract unless they opt in.

`GET /api/sessions/{id}/history?before={cursor}` uses the same session-cookie
authentication as the detail route and returns `{seq, items, before}`. Pages
are oldest first, at most 50 complete items with a 64 KiB item-data target.
One oversized item is returned alone and unmodified to guarantee progress.
The cursor names an item boundary, so concurrent appends cannot shift pages.
Invalid cursors return 400, missing tasks 404, and an evicted/replaced boundary
409, using the existing `{error}` response shape. A 409 starts a fresh recent
snapshot. Reads do not open or prompt a provider conversation.

Approaching the top while scrolling fetches the preceding page automatically;
there is no “Show earlier messages” button. One page loads at a time, with a
10-second timeout, cancellation on navigation, and the visible message anchored
when rows are prepended. A failed read reports an inline status at the
requested edge. Scroll up to retry an older page or down to retry a newer one.
Older servers reveal already-downloaded rows through the same scrolling
behavior. Locate waits for any pending page,
loads further pages until the target is available, and reopens collapsed
activity to reveal the row.

Paged clients distinguish new `item` frames by `append: true`; updates to
unfetched items wait for their page. During a page read the browser buffers
main-agent item/output/trim frames within its 256-frame and 2 MiB reservation.
It replays only frames newer than the response's `seq`, and
ignores subsequently delivered frames already represented by each older item.
The response never advances the live stream's sequence watermark. Replacement
history and reconnect snapshots invalidate pending pages. Server retention
limits still bound memory. This legacy route stops at retained history; compact
pages continue into the provider's record (see Record paging below).

### Compact transcript and revealed bodies

The web client also requests `view=compact-v1`. The existing snapshot and task
detail declare `representation: "compact-v1"`, `detail_stream: true`, and an
opaque service-instance `epoch`. No marker means the legacy path; empty tasks
negotiate through the envelope too. Legacy callers retain their full items and
completion frames. API reads keep the existing authentication, host checks and
`Cache-Control: no-store` behavior.

Compact items retain user/assistant text and tool identity, state, timestamps,
images and display fields. Tool input/output and reasoning text are deferred.
`tool.display_arg` is for labels, while `tool.path` preserves full file identity.
`has_input`, `has_output`, and `item.compact` presence flags distinguish an
unloaded body from an empty result. Question tools retain the input/output needed
to show their questions and answers. These semantic exceptions still use the
existing retention limits and may exceed a page's soft byte target.

Closed subagents receive bounded `preview` and `result_summary` fields, not their
transcript events. Text preview publication is coalesced; actionable status and
final changes are immediate. An opened subagent uses recent compact history and
loads older pages through the same upward-scroll behavior as the main task.

One main EventSource owns the selected task's chat, compact records, interactions,
status and global state. At most one optional detail EventSource owns revealed
bodies and one open subagent transcript. Opening a detail does not reconnect the
main stream. The detail URL is `/api/events/detail?session={id}`, with optional
`agent={id}` and up to eight repeated `item` parameters. Each parameter is a
URL-encoded JSON pair `[agent_id,item_id]`; an empty agent ID means the main
agent. The browser canonicalizes the interest set and suspends child interests
when a parent disclosure closes.

The detail subscriber registers and captures data under one manager lock.
`detail_snapshot`, individual `body` frames, optional `detail_page` frames, and
`detail_ready` share that snapshot barrier; later queued events follow them.
A reconnect supplies inclusive `agent_before` and `agent_until` boundaries for
the held subagent window. The server sends a recent-tail `detail_snapshot` with
`range: true`, then `detail_page` frames with `scope: "window"` and both boundary
cursors. It refreshes that window without hydrating the gap between it and the
recent tail. Missing boundaries or an over-budget range produce an explicit
`range_reset` and a bounded recent fallback. All pages share one captured barrier
and are staged until readiness. Live compact agent events
use `item`, `delta`, and `items_trimmed`; revealed bodies use `body` replacement,
`body_delta`, or `body_output`. A real history replacement sends `detail_reset`.

Sequences are comparable only within one epoch. A compact mutation, sent only
when the row it shows changes, precedes its authoritative body replacement, and
the browser tracks each affected body's coverage separately from unrelated main
or detail events. Completion does not
make a body immutable: final-only output, final suffixes, rewrites and later
corrections still reach an open view. Request/connection identity also prevents
callbacks from abandoned loads applying to a new selection.

Recreating the detail connection originally resent every continuing body. The
measured large-body expansion fixture transferred 27.9 MB for 21 snapshots,
compared with a 1.33 MB legacy snapshot. Continuing bodies can therefore supply a
third tuple member, their fully applied sequence, plus the matching `epoch`
query. A bounded server map records each retained item's last mutation sequence.
When that proves the held body current, `body_current` acknowledges it at the new
barrier; otherwise the full body is sent. Every mutation updates the evidence,
and trimming/history eviction removes it. Closed bodies retain no reusable
coverage. The same fixture then transferred 1.34 MB total, including about 15 KB
for the 20 reconfigurations after initial delivery.

`GET /api/sessions/{id}/items/{item_id}?agent_id={id}` returns a complete item,
whole from the record when it is not retained or retained clipped, with
task/agent identity, epoch and sequence for one-off copy actions. Its
response is a point-in-time value and never hydrates the live body store. Compact
subagent reads accept `view=compact-v1`; their older-page route is
`/api/sessions/{id}/subagents/{agent_id}/history?before={cursor}`. Reads never open
or prompt a provider conversation.

Compact main and subagent history routes accept either `before` or `after`, and
return both boundary cursors. The named boundary is exclusive. Supplying both
directions, a repeated cursor, or a malformed cursor returns 400; a missing task
returns 404 and a boundary neither retained nor recorded returns 409. Legacy
responses keep their existing shape.

#### Record paging

With a provider that pages its record (`agentapi.HistoryPager`; Copilot),
nothing on disk is out of reach. Retained items stay bounded; the rest of a
transcript, and the whole text of an item retained clipped, is read from the
record on demand:

- **Pages.** A compact page whose boundary is the oldest retained item of an
  agent, or an item no longer retained, is read from the record and carries
  `archive: true`. Its cursors are archive cursors, `a.` followed by the
  base64url UTF-8 item ID. They hold only the recorded ID, so they survive
  restarts and deploys, and the `.` sets them apart from retained cursors. The
  first retained page's `before` is the archive cursor of its oldest item.
  Retained-format cursors of items only the record has are accepted too, in
  both directions. A forward page from the record ends before the first
  retained item, whose page follows. `before` is empty only at the agent's
  first recorded item. A page depends on the record alone, not on which
  cached window serves it. Pages carry the current `seq` and `epoch`.
- **Truncation.** On compact views `history_truncated` means that older items
  exist but cannot be read. It stays false while the record can be paged. It
  becomes true when the record is gone, the provider cannot page, or the
  record lacks the oldest retained main-agent item.
- **Bodies.** `GET .../items/{item_id}` and detail-stream `body` frames serve
  an item that is not retained, or retained clipped, whole from the record.
  `Item.Clipped` marks the adapter's 64 KiB tool-text cut and the service's
  own clamps; compact items carry `clipped: true`. A detail stream reads at
  most three windows before its first frames, plus the record of a subagent
  that is not held. If a cached window still shows a settled tool as running,
  the stream requests its completed body from the record. A `body` frame over the 32 MiB
  frame limit falls back to the retained copy; the GET route serves it whole.
  A live tool call that settles clipped is sent whole to its body subscribers
  once the record has it.
- **Subagents.** A read-only load keeps no subagent items. Each list entry
  keeps its record, the start of its parent tool call's output and its latest
  preview. A subagent's transcript is read from the record only when it is
  opened (compact subagent detail, detail stream, history pages), never to
  build the list or page the main transcript. Open conversations keep live
  subagent items; once trimmed, they page from the record like the main
  transcript. `ReadHistory` keeps the lifecycle events of the pages it
  drains, so every recorded subagent reaches the service.
- **Subagent list.** The service holds at most 200 subagent records, beyond
  which it forgets the oldest finished ones, and 4 MiB of them, beyond which
  it forgets the oldest; never the newest. The list head is the held record
  after which every recorded subagent is held. Once a record was forgotten,
  and the provider pages its subagents (`agentapi.SubagentPager`; Copilot),
  the compact detail, snapshot and `history` event carry `subagents_before`,
  the archive cursor of the head; it is absent otherwise.
  `GET /api/sessions/{id}/subagents?before=` returns
  `{seq, epoch, representation, subagents, before}`: at most 100 compact
  subagents recorded right before the named one, oldest first, and the
  cursor of the next older page, empty at the first recorded subagent.
  Cursors name a subagent ID only, so they survive restarts. A page may
  repeat a held subagent, as held; a subagent the record leaves running shows
  cancelled unless the conversation is open, as a read-only load has it. The
  browser reads a page only when asked and puts it before the list it holds.
  A missing, repeated or malformed cursor returns 400, a missing task 404
  and a subagent the record does not have 409. The compact subagent detail, its
  history pages, item bodies and the detail stream serve a subagent only the
  record lists too: its record is read once (`ReadSubagents` with no older
  records) and cached like a page, its transcript as any subagent's. The
  legacy subagent route stays with held records.
- **Cost.** Reads run without `Manager.mu`, in the history read slots, bounded
  by the open timeout. The adapter reads the journal forward in one pass
  (`ReadHistoryWindow`) and keeps at most 1,000 whole items and 4 MiB on the
  paged side. It drains the rest to release the snapshot and starts over, up
  to three times, when the snapshot expires because the journal was replaced.
  The service caches recent windows for all Tasks, at most 32 MiB of item
  data, and reads again once one is evicted. Measured with CLI 1.0.88: a cold
  page (one pass) took 0.45 s on an 8.0 MiB journal of 1,019 events and 1.7 s on
  a synthetic 41.6 MiB one; cached pages took about 2 ms.
  Backward and forward passes cost the same. Forward folds tool start and
  completion pairs in one streaming pass with bounded memory. A subagent
  read (`ReadSubagents`) is one forward pass too; it folds only lifecycle
  events and parent tool results and keeps at most 1,000 records and 4 MiB
  before the named one, which the same cache holds.

Each active transcript keeps a contiguous reading window of at most 150 rows
and 4 MiB of accounted data, plus a separate recent tail of at most 50 rows
under the same byte allowance. A thought or tool call counts as a fifth of a
row, since it draws nothing until its fold opens; counted as whole items,
folded work left a window about two screens tall, and reading one end dropped
rows in view at the other. One oversized item remains intact to allow
progress. Compact metadata preserves IDs, order, kinds and required semantic
state for up to 2,000 retained items; it excludes chat and body text, images and
display strings. Live corrections update held items without resurrecting
evicted rows. Scrolling back toward newer history refetches evicted pages.
Jump to latest uses the current tail.

Evicted rows leave bounded spacer records containing IDs and measured heights.
Partial reloads estimate the remaining spacer height, then compensate using the
visible row's actual position. Disclosure identities survive backward extension
and discovery of an earlier user prompt. Evicting the focused row returns focus
to the conversation unless the user has moved it to another control.

### Recent task presentation and scroll commits

The browser retains at most five recent compact task pages, with a 16 MiB
accounted-data limit. Entries contain at most 50 recent items under the same
64 KiB soft page target. One oversized item remains complete, but an entry that
exceeds the cache allowance is not admitted. String and object accounting bounds
cache-owned data; it is not a measurement of total JavaScript heap. Older pages,
revealed bodies and subagent transcripts are excluded. Entries are projected
when leaving a confirmed task, avoiding full-page serialization per token.

A cached selection shows matching content and a "Refreshing task..." status
until the main snapshot confirms it. Cached status cannot enable sending,
stopping, approvals, history reads or detail subscriptions. The current pane
guard also keeps typing inactive until confirmation. Drafts stay in their
existing storage and survive cache eviction. Authentication, capability or epoch
changes clear the cache; history replacement, trims and deletion invalidate
affected entries. A late HTTP page cannot merge across epochs.

Ordinary history prepends use a React transition. `HistoryAnchor` captures the
visible row immediately before React commits and restores its offset afterward,
so a slow response anchors to the reader's current position. Parent-locate keeps
the synchronous commit needed to find its target. Upward wheel, touch or keyboard
demand can fetch one earlier page within three viewport heights, capped at
1,600 pixels. There is no initial or recursive history prefetch.

The unread-state callback is created outside the App render scope. Heap snapshots
showed that otherwise shared callback contexts could retain previous App renders
and their transcripts after navigation. The extracted factory captures only the
selected ID, visit times and mount time.

### HTTP compression

After the existing security checks, the routing boundary negotiates gzip for
API JSON, both event streams and embedded text, JavaScript and SVG assets.
It uses the standard library's `gzip.BestSpeed`; no dependency or configuration
setting is added. Missing or refused gzip support retains identity responses.
An explicit gzip exclusion overrides a wildcard. Responses preserve existing
`Vary` fields and include `Accept-Encoding` when needed.

Compressed responses discard the original `Content-Length`. HEAD describes the
negotiated representation without allocating a compressor or sending a body.
Binary, already encoded, bodyless, range and `Content-Disposition` responses
remain identity, preserving task-file and attachment validators and ranges.

Each SSE flush first flushes gzip, then the HTTP response. The wrapper exposes
the underlying writer to `ResponseController`, preserving the existing write
deadlines and cancellation. Compression therefore does not wait for a stream
to close before delivering an event or heartbeat. On return, pooled writers are
closed and reset to `io.Discard` so they retain no response or connection.

The build also writes a brotli (`.br`) and a gzip level 9 (`.gz`) copy beside
each HTML, JavaScript, CSS, SVG and manifest file (`web/scripts/precompress.mjs`,
Node's own zlib). The static handler sends the copy the request accepts, brotli
first, with the file's own type, cache policy and validators; range requests,
files whose extension gives no type and files without a copy take the paths
above. API responses and event streams are unchanged.
