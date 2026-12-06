---
id: architecture/settings-and-usage
kind: architecture
summary: Architecture notes for Settings persistence/events, Utility/Background AI titling, and usage/credits accounting.
status: current
topics: [architecture, settings, utility-model, usage, credits]
covers:
  - internal/web/settings.go
  - internal/web/titles.go
  - internal/web/utility.go
  - internal/web/usage.go
  - internal/adapter/copilot/quota.go
  - internal/adapter/copilot/token_usage.go
---

# Settings and usage architecture

*(Project badges moved to [[architecture/tasks-and-lifecycle#Project badges]].)*

## Settings

- Date: 2026-09-24 (decided in #183)

The service stores the web interface's settings, so they apply in every
browser. The first says what Enter does in the composer while a turn runs:
`steer`, the owner's default, or `queue`. The other action stays on
Ctrl/Cmd+Enter. Files and attachments go with a steer as with any other
message. If the provider refuses steering as unsupported, the draft stays in
place and the next Enter queues it with an explanation. Commands stay
blocked during a turn because the server cannot queue commands.
The browser applies the setting: the prompt API does not
change, and the client still sends `mode`. The second picks the model that
titles new Tasks, built to the contract from research #182.

- **Storage.** A top-level `web_settings` object next to `web_projects` holds
  `send_default`. It is omitted until a setting is changed, so nothing
  migrates and a store the web interface never touched gains no key. On
  load, an absent or unrecognised `send_default` means `steer` at runtime.
  The raw value and keys a newer UAM wrote inside `web_settings` survive
  unrelated writes.
- **Checks on write.** `PATCH` accepts only keys it knows. An unknown key, a
  value that is not a string, or a value other than `steer` or `queue` is 400
  and changes nothing. A request that changes nothing writes nothing and
  sends no frame.
- **Hidden models (#191).** `hidden_models: {<provider>: [model ID]}` lists
  the models the browser does not offer anywhere a model is chosen. A `PATCH`
  replaces the list of each provider it names and leaves the others; an
  empty list hides nothing for that provider, and the key is omitted when no
  model is hidden. The provider must be registered. Each ID is 1 to 128
  bytes of UTF-8 without control characters, as stored model IDs are
  checked; duplicates are removed and the list is sorted; at most 200 IDs
  per provider. IDs the catalog does not list now are kept, since models
  can come back. Hiding every model the provider lists now is 400. On load,
  invalid IDs are dropped and the same caps apply. Hiding is a display
  preference, not a policy: the server does not refuse a hidden model in a
  Task's requests or in the Task defaults, and a Task or the defaults already
  on one keep it.
- **Task title model, now the Utility model.** `title_model: {<provider>:
  <model ID>}` names the provider's Utility model, the model UAM uses for
  its own small Background AI jobs (Thread titles, subagent names, suggested
  replies, memory notes, diagram graphs, and configuration drafts; see
  [[guide/usage-and-budgets#Background AI]]).
  The key keeps its first name, so stored settings need no migration. A
  provider without an entry uses its cheapest priced model, computed when a
  job is due and given in `/api/meta` as `ProviderInfo.cheapest_model` (with
  fallback to the Thread's own model when no priced model is available).
  among the listed models with input and output prices, not `auto` and not
  hidden in Settings, the lowest input plus output price per token, then
  the lower input price, then the lower ID. With no priced model the
  provider keeps its own title; in a headless Copilot session that title is
  the first prompt as typed. The value `none` opts a provider out: it keeps
  its own title and UAM makes no AI call. It is stored as such, since an
  absent entry now means the cheapest model. A `PATCH` sets each provider
  it names and leaves the others. An empty ID removes that provider's
  entry, and the key is omitted when no provider has one. The provider must
  be registered. A model ID also needs the `titles` capability and an ID in
  the provider's current list, `auto` included; `none` and the empty ID
  need neither. Anything else is 400. On load, UAM drops entries whose
  provider or ID is empty, longer than 256 bytes or holds a control
  character. The setting is read when a Task's first prompt is accepted,
  so changing it never retitles a Task.
- **When a Task gets a title.** Only when the provider accepts the Task's
  first prompt, the Task has no name and no title yet, it has no user item
  and no accepted or uncertain submission, and the setting names a model for
  its provider. Commands, steers, later prompts and reopened Tasks never
  start a job. UAM sends the prompt text only, sanitized and cut to 2,000
  runes, never files or attachments (image-only first prompts are titled after
  the first reply). The job runs in the background and
  never delays the turn. At most two run at once. Each gets 45 s (`titleTimeout`
  in `internal/web/titles.go`) from the moment it has a slot, enforces `maxTitleWords = 7`,
  and retries once if the reply is invalid.
- **Applying it.** UAM drops `<think>` blocks from the reply and keeps the
  content of a `<title>` or `<session-title>` element when there is one. It
  takes the first non-empty line, sanitizes it and collapses whitespace. It
  strips a `Title:` label, wrapping quotes, backticks and emphasis, and a
  trailing `.`, `,`, `:` or `;`. Past 60 runes it cuts at the last space
  within 60, or at 60, without an ellipsis. UAM then sets `web.title` and
  calls `Conversation.SetTitle`. For Copilot that is `session.name.set`,
  which marks the name as set by the user, so neither the CLI nor its TUI
  renames the session later. Browsers still show `name || title || "New
  task"`. Copilot's first-prompt title shows until UAM's arrives, 3 to 5 s
  later in the probes. A rename made while the job runs wins, even one the
  user cleared again. UAM then drops its title and leaves the conversation's
  name alone.
- **Failure.** An unavailable model, a send or session error, the timeout or
  a reply that cleans to nothing leaves the provider's title. UAM logs it at
  info with the Task ID, the model and the error, never the message, and
  neither retries nor tries another model. When `SetTitle` fails, the web
  keeps UAM's title, Copilot keeps its own, and UAM logs that too.
- **The title session.** Copilot's `Title` runs a separate session with the
  chosen model at its lowest effort (`none`, else `minimal`, else `low`,
  else the model's default) in the Task's directory. It has no tools, and
  config discovery, custom instructions, hooks, host git, skills, infinite
  sessions, memory, streaming and the session store are off. A fixed system
  message replaces Copilot's, the client name is `uam-title`, and every
  permission request is rejected. Once the session exists, UAM disconnects
  and deletes it with a fresh 5 s deadline, whether the job succeeded,
  failed or was cut short by shutdown. Shutdown waits for title jobs before
  it stops the providers. With the store off, the delete leaves nothing.
  Once deleted, the title session is not listed by `copilot --resume`. Every title
  costs AI credits; research #182 measured about 0.002 per title for
  gpt-6-luna.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Capabilities.Titles` (`titles`) | The provider implements `Titler` and its conversations implement `SetTitle`. Only such providers can have a title model. |
| `Titler.Title(ctx, TitleRequest{Model, Workdir, Text})` → `string` | Asks the model for a title in a throwaway conversation without tools, which it always deletes, and returns the reply as it came. `ctx` bounds the whole call. |
| `Conversation.SetTitle(ctx, title)` | Names the conversation in the provider's own store. `ErrUnsupported` means the provider cannot. |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/settings` | – | `Settings` (all persisted keys in `internal/web/types.go`, including `send_default`, `hidden_models`, `title_model`, `task_defaults`, `compact_threshold`, `autopilot_enabled`, `terminal_enabled`, `output_style`, `utility_daily_limit`, etc.) |
| `PATCH /api/settings` | partial `Settings` object | the updated `Settings`; 400 on invalid keys/values, checked before anything changes |

Both routes pass the same Host, cross-origin, JSON and sign-in checks as
every other route.

### Event stream additions

| Event | `data` |
|---|---|
| `snapshot` | gains `"settings": Settings` |
| `settings` | `{"seq", "settings": Settings}`, sent when a setting changes, `hidden_models` and `title_model` included |

## Usage and credits

- Date: 2026-09-24 (decided in #188)

The owner asked to show AI credits used and remaining next to the model. This
is the second capability-gated exception to provider parity, after per-Task
context size. A provider has the `usage` capability only when it reports
account quota, as Copilot does.
The browser shows usage only for a provider with the capability. `Quota` also carries `unit` and `plan`, and additional usage/budget endpoints (`GET /api/usage/tokens`, `/api/usage/prices`, `/api/sessions/{id}/usage-metrics`, `/api/sessions/{id}/budget/prediction`, `/api/sessions/{id}/time-split`, `/api/session-stats`) extend this surface (see [[guide/usage-and-budgets]]).

- **Account quota.** UAM reads every usage provider's quota at start, after
  each of its turns ends, and at most once a minute while a browser is
  connected. A browser gets the cached result: in the `snapshot` frame, as a
  `usage` frame when what it shows changes, and from `GET /api/usage`, which
  never calls the provider. A failed read keeps the last quotas and sets
  `stale`. `reset_at` is shown only while it is in the future: Copilot can
  return a `resetDate` a few minutes before the call. Copilot's
  `account.getQuota` is experimental, and the CLI answers it from what it read
  at sign-in, so its counts do not change between reads. The adapter
  therefore lets the quota snapshots of the latest `assistant.usage` since
  the CLI started replace those types.
- **Per Task.** A Task's `usage: {ai_units}` is its conversation's AI units
  so far, main agent and subagents together, once the provider reports them;
  it is absent before that, never zero. Each report is the conversation's
  total, not an increment, so a later report replaces an earlier one. UAM does
  not store it. Copilot reports each model call's cost in `assistant.usage`
  as nano-AI units, which UAM divides by 10⁹. AI units are the AI Credits the
  catalog's token prices use: a probe's call priced at the catalog's prices
  cost exactly its `totalNanoAiu`. The adapter adds each call to the CLI's
  latest session total from `session.usage_checkpoint` (or
  `session.shutdown`), which replaces the running sum when it arrives.
- **What history keeps.** `assistant.usage` is ephemeral: the CLI never
  records it in `events.jsonl`. It does record `session.usage_checkpoint`
  after model calls and `session.shutdown` on disconnect, both with the
  session-wide `totalNanoAiu`. The 2026-09-24 probe found that total in
  `session.getEvents` after a disconnect and resume in the same CLI and
  after a CLI restart. So a Task's AI units survive a browser reload (UAM
  holds them) and a service restart once its recorded transcript loads,
  from the latest recorded total. This includes a settled or archived Task
  whose transcript is read without opening its conversation.
- **Per model.** Models gain `cost_tier`, Copilot's relative cost
  (`low`, `medium`, `high` or `very_high`), and `discount_percent`, which
  Copilot reports for `auto` (10 on 2026-09-24). Both are omitted when not
  reported; an unknown tier or a discount outside 1–100 is dropped.
- **Prices.** The owner then asked for the cost next to the model based on
  the context. Models gain `prices`: Copilot's `billing.tokenPrices` in AI
  Credits per `batch_size` tokens (1,000,000 on 2026-09-24), as `input`,
  `output`, `cache_read`, `cache_write` and `max_prompt_tokens`, and a
  `long_context` object with the same fields except `batch_size`. UAM takes
  `cacheReadPrice`, else the deprecated `cachePrice`, and `maxPromptTokens`,
  else the deprecated `contextMax`. A field Copilot does not report is
  omitted, a negative or non-finite price is dropped, and a model with no
  price left has no `prices`; `auto` has none.
- **Cached share.** Each main-agent `assistant.usage` reports the call's
  `inputTokens` and, of those, the `cacheReadTokens` read from the prompt
  cache (the probe's `inputTokens` also counted `cacheWriteTokens`). The
  Task's `context` gains `prompt` and `cached` from the latest such call, so
  the browser can price the cached share of the context at `cache_read` and
  the rest at `input`. They are omitted until a call reports them, stay on
  later context reports until the next call replaces them, and follow the
  `context` rules: live only, cleared by a reopen or a selection change. A report with `cached` above `prompt`
  or below 0 drops both. The context usage report itself says nothing about
  the cache.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Capabilities.Usage` (`usage`) | The provider implements `QuotaReporter` and reports conversation usage. |
| `QuotaReporter.Quota(ctx)` → `[]Quota{Type, Used, Entitlement, Unlimited, RemainingPercent, Overage, ResetAt}` | The signed-in account's quotas, sorted by type. `Entitlement` is 0 when unlimited; `ResetAt` is zero when not reported. |
| `EventUsage` with `Usage{AIUnits}` | The conversation's AI units so far. |
| `History.Usage` | The recorded total, or nil when the record has none. |
| `Model.CostTier`, `Model.DiscountPercent` | The relative cost tier (`Cost*` constants) and a whole-number discount. |
| `Model.Prices` → `Prices{BatchSize, TierPrices, LongContext *TierPrices}`, `TierPrices{Input, Output, CacheRead, CacheWrite, MaxPromptTokens}` | Token prices per batch in AI Credits; nil prices were not reported. |
| `Context.Prompt`, `Context.Cached` | The latest main-agent call's input tokens and how many of them were read from the cache. |

Copilot mapping: `Quota` sends `account.getQuota`, then takes each type the
latest `assistant.usage` reported in `quotaSnapshots` from that call; an
entitlement of -1 or `isUnlimitedEntitlement` means unlimited. `CostTier` comes from
`modelPickerPriceCategory`, `DiscountPercent` from `billing.discountPercent`.

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/usage` | – | `{"quotas": [{"provider", "type", "used", "entitlement", "unlimited", "remaining_percent", "overage", "reset_at"?}], "stale", "updated_at"?}`; quotas sorted by provider, then type; `updated_at` is when the oldest shown quotas were read, omitted before a read succeeded |

It passes the same Host, cross-origin and sign-in checks as every other
route. `ProviderInfo.capabilities` gains `usage`; models in `/api/meta` gain
`cost_tier`, `discount_percent` and `prices: {"batch_size", "input", "output",
"cache_read", "cache_write", "max_prompt_tokens", "long_context"?: {"input",
"output", "cache_read", "cache_write", "max_prompt_tokens"}}` where reported.
`SessionSummary`, and so `SessionDetail`, gains optional
`usage: {"ai_units"}`, sent in `session` frames like `context`, and
`context` gains optional `prompt` and `cached`.

### Event stream additions

| Event | `data` |
|---|---|
| `snapshot` | gains `"usage"`, the `GET /api/usage` body |
| `usage` | `{"seq", "usage"}`, sent when the quotas or `stale` change |
