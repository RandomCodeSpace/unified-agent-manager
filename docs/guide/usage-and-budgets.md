---
id: guide/usage-and-budgets
kind: guide
summary: Context usage, compacting, Copilot credits, thread budgets, stats, Background AI, and token cost tracking.
status: current
topics: [usage, budgets, credits, context, background-ai, tokens, cost]
covers:
  - internal/adapter/copilot/quota.go
  - internal/adapter/copilot/token_usage.go
  - internal/adapter/copilot/limit_prediction.go
  - internal/web/compact_first.go
  - web/e2e/composer-compact-first.spec.ts
  - web/e2e/settings-usage.spec.ts
  - web/e2e/settings-background-ai.spec.ts
---

# Usage and budgets

Part of [[guide/index]].

## Context usage

The bar and the number on the composer's Tools button show
used tokens as a share of the active prompt budget; from 80% the number reads
"84% context" in the attention colour, from 95% in the error colour (a phone
shows the bar alone). Open Tools (its Context tab, or
`/context`) for token counts, the reported cached share and, where Copilot
reports it, the breakdown by source. The counts are for the model named
under them, by the model picker's name ("Fusion → MAI-Code-1.1-Flash" when a
route chose it; the raw id is the tooltip); an Auto Thread uses its resolved
model as an approximation.
Free space and the reserved buffer under Capacity are capacity, not
occupied tokens, and the output and compaction reservations can overlap.
Where the Copilot CLI reports them, the Context tab also shows what every
model call carries before the conversation. **MCP tool cost** lists each MCP
server with the tokens its tool definitions cost, most expensive first; open a
server for its tools ("On demand" marks a tool that is loaded only when
needed and costs nothing up front; that is every MCP tool unless its server
is set to Always loaded or the model already searched for it, see
[[guide/copilot]]). **Instruction files** lists the
instruction files loaded for the Thread with their location and size in
characters; "only for matching files" marks one that applies to some paths
only. Turn off an MCP server for the Thread (… → MCP servers…) or trim a file
to make the prefix smaller.
A tick on the bar, and a line
on the Context tab ("Compacts at 80% (218K tokens)"), show where Copilot starts
compacting the conversation: the threshold it opened with, reported as
`compact_threshold` on the Thread summary while it is open (a change in
Settings reaches it when it reopens), else the setting. Where the CLI reports
its own compaction threshold (Capacity's "Compaction starts at"), the
Context tab's line shows that number instead ("Compacts at 134.4K tokens"),
so the two never disagree. Before a report, the track is
empty and the Context tab says usage is unavailable. Effort and context size share one menu.
The meter is live only: reopening a conversation, restarting the service
or changing its selection clears it until a fresh report. Compaction or
truncation appears as a notice in the conversation; the next usage report
updates the meter.

## Compacting

While Copilot compacts the conversation, whether you ran
`/compact` or it compacts on its own as the context fills, the Thread says
so: the status line above the message box (and, during a turn, the line
at the foot of the conversation) reads "Compacting the conversation…",
the Thread's row reads Working, and the Thread sits
under Working in the list (a request waiting for you still wins). When it
ends a quiet notice stays in the conversation, "Compacted the conversation
· freed 2,332 tokens." (the count only when Copilot reports one), or
"Compacting the conversation failed: …" with Copilot's reason. Messages you
send meanwhile follow the usual Send now / After this turn rules. The
service reports it as `compacting: true` on the Thread summary, absent
otherwise; it is live only and never saved. Copilot's automatic compaction
usually runs in the background: the turn goes on, and Copilot reports the
compaction's end only when the turn ends. From the main agent's first step,
message or tool call after `session.compaction_start` (none of which a
`/compact` or a compaction the turn waits for lets through), the Thread
shows as Working, not Compacting: the status line keeps saying what the
agent does and adds a quiet "· Compacting in background" (words only, no
ring), until the compaction completes or the turn ends. The summary then
carries `compacting_background: true` in place of `compacting`, also live
only.

## Compact first

A model keeps the start of the conversation in a prompt cache for a while
after each call (30 minutes on the Copilot models that report it). Once
that cache has expired, the next message sends the whole context at full
price again, so that is the cheapest moment to compact. UAM never does
this by itself: you choose it for each message.

With **Compact first** on, Send first compacts the conversation, as
`/compact` does, and then sends the message. It costs what a compaction
costs: the summary forgets older detail, and the message waits until the
compaction ends. The switch is a row under the message box, shown only
while it is offered, and says so ("Prompt cache expired. Forgets older
detail and delays this message."). It is off for every message: turning
it on counts for the one message you send next.

- **When it is offered.** The prompt cache of the Thread's last model call
  has expired, no turn is running and no message waits, and the context is
  at or above half the model's window (a smaller one does not pay the
  compaction back). Copilot reports the expiry with each model call; for a
  Copilot model that reports none UAM takes the call's time plus 30
  minutes. A custom model that reports none is never offered it. The
  offer starts when the time comes, with no reload, also on a Thread whose
  conversation closed while it was idle.
- **While it compacts.** The message waits in the queue ("1 waiting · Sent
  after compacting"), saved before the service answers, so a closed
  browser or a reload loses nothing. The Thread reads "Compacting the
  conversation". You can edit or remove the waiting message. Stop holds
  it: the queue pauses with the message in it, and a compaction that has
  started still finishes. After a restart of UAM the message is still in
  the queue, paused.
- **If the compaction fails**, the message is sent anyway and a notice in
  the conversation says so.

The service takes `compact_first: true` on `POST
/api/sessions/{id}/prompt` and ignores it while a turn runs or messages
wait: a queued or steered message cannot compact first. The Thread
summary carries `compact_first_at`, the cache expiry, while the offer
stands, and the expiry itself as `context.cache_expires_at`. Session
stats count the messages sent while it was on offer
(`uam.compact_first_offered`) and those sent with it
(`uam.compact_first_used`).

## Memory across compactions

A compaction replaces the conversation
with a summary Copilot's model writes, and what it leaves out stays in the
journal but out of the agent's sight. When a compaction starts, a Utility
job (`memory-notes` in the Utility log; skipped without a Utility model or
past the day's limit) reads the main agent's prompts and replies since the
last job (every prompt first, then the newest replies, 16 KB at most) and
picks up to 12 constraints, decisions and facts as quotes. uam keeps a
note only when its quote, spaces aside, is in the item it names: the model
picks, never writes. A Thread keeps at most 40 notes, dropping the oldest
facts first, then decisions, then constraints; they are saved with the
Thread (`memory_notes`). When the compaction succeeds, uam waits for a job
in flight (2 minutes at most), drops the notes the summary carries (60% of
a note's words of four or more letters, digits or path characters found
in it), and pins the rest, with the handoff's facts (last intent, open
todos, commits since the Thread started, files changed), to the main
agent's next tool call as a `uam memory:` note, 6 KB at most, which names
the Thread's id for `uam` `search`. The conversation shows it as one line
that opens to what was pinned. The pin is not saved: a restart before the
next tool call drops it, and the notes wait for the next compaction.

## Usage and credits

For a provider that reports quota (Copilot has the
`usage` capability), UAM reads the account's quotas when it starts, after
each turn ends, and at most once a minute while a browser is open, and
keeps the last result. `GET /api/usage` returns it as
`{"quotas": [{"provider", "type", "used", "entitlement", "unlimited",
"remaining_percent", "overage", "reset_at"}], "stale", "updated_at"}`; the
event stream carries the same object in `snapshot` and sends it as a
`usage` frame when it changes. A failed read keeps the last quotas and sets
`stale`; `reset_at` appears only while it is in the future; an unlimited
quota has `entitlement` 0. A Thread's `usage: {"ai_units"}` is what its
conversation used so far, subagents included, and is absent until Copilot
reports it. Copilot does not keep per-call costs in its history but does
record the session total, so the figure comes back after a service restart
once its recorded transcript loads, including a settled or archived Thread
viewed read-only. Models in `/api/meta` carry `cost_tier` (`low`, `medium`,
`high`, `very_high`), for `auto` `discount_percent`, and `prices`: Copilot's
token prices in AI Credits (the unit of `ai_units`) per `batch_size`
tokens, for `input`, `output`, `cache_read` and `cache_write`, with
`max_prompt_tokens` and a `long_context` tier where Copilot has one. The
Thread's `context` adds `prompt`, the input tokens of the latest main-agent
model call, and `cached`, how many of those came from the prompt cache, so
an estimate can price the cached share at `cache_read`. The composer shows
remaining credits in a popover chip, including stale state when a refresh
fails. The estimate beside it is the AI credits of one model request at the
current context, input only (a prompt makes one or more requests); the
model menu shows the same per-request estimate for each model. No estimate
appears without prices or reported context.

## Budget

Tools → Usage sets a Thread's budget, also while it runs: stop
after N more AI credits (counted from when it is set), stop once the account
quota reaches a percentage used (the highest of the provider's limited
quotas), or both. `PATCH /api/sessions/{id}` with `{"budget":
{"credits", "quota_percent"}}` sets it, zeros remove it; setting it again
counts AI credits afresh. The summary's `budget` carries `credits`, `spent`,
`left` (AI credits left, with a credit budget), `quota_percent`,
`quota_used`, `reached` and `wrapping_up`, and is saved
with the Thread. While a budget is set, each prompt tells the agent what is
used so far ("12 of 40 AI credits used"), so it can plan around the limit;
the conversation shows no notice for it. Without a quota budget, a Thread on
a provider model is also told, once per state and as silently, when the
account quota is 90% used or is being used ahead of pace (the Usage panel's
pace rule, counted in the service's time zone); a healthy account adds
nothing. Near the limit (80% of the credits,
or 5 points short of the quota limit) the agent's next tool call carries a
note to wrap up.
At the limit a running turn is not cut off; it **wraps up** (`wrapping_up`,
the Thread stays Working, "wrapping up" on hover): a tool already running
finishes (tools cost no AI credits, model calls do), the model call in
flight finishes, and uam denies every further tool call with the
instruction to stop and reply with a handoff in Markdown (Done, In
progress, Next steps, How to resume). A turn that ends before the agent
got that instruction gets it once as a follow-up turn from uam, its tools
still denied; it is a turn of its own rather than a steer, since Copilot
folds a steer in only before a next model call and interrupting the turn
would drop the reply in flight. The wrap-up may make 2 model calls,
subagents' included; uam stops the turn at a third (`stop_reason`
`budget`), and tries the stop again at each later call while the provider
refuses it. Starting a subagent (`task`) is a tool call too and is denied
the same way, and commands that call the model (skills, `/review`,
`/research`, `/fleet`, `/init`, `/blame`, `/security-review`, `/compact`)
get 409 `budget_reached`; read-only and settings commands still run. An
aside question (`/btw`) and a follow-up sent to a subagent are model calls
too: at a reached budget both get the same 409 before anything is asked,
and a bare `/btw` still lists the kept asides. The
main agent's reply after it got the instruction (a denied call of its own,
or uam's follow-up turn) is the handoff; a subagent's denied call does not
count. uam adds its own facts, computed without a model, what to act on
first: the last intent, the todo list's counts and its open rows, the
commits on `HEAD` since the Thread started, the files this Thread's edit
tools changed (git status against `HEAD`) and how many other files differ
from `HEAD`, the turn's failed tool calls (file or command, and error),
then AI credits spent, the quota used and the time split. The commits and
files cover the Thread's folder and every repository holding a file its
edit tools changed, such as one it created inside the folder; files and
commits made only by commands are not traced to other repositories, and
commits by anything else in the same repository since then are listed
too. Without a
handoff reply (Stop, the third call, a failed turn, a send uam could not
make, an uncertain send followed by no turn within 2 minutes, closing the
conversation, or a restart during the wrap-up) the facts alone are the
handoff.
The summary's `handoff` carries `at`, `reply_id` (the reply), `no_reply`
(why there is none) and `facts` (Markdown); it is saved with the Thread,
never written into the Project folder, and goes when the Thread next works.
The conversation ends with the facts and **Continue in a new Thread**,
which opens a new Thread draft in the same Project with the handoff (the
reply, then the facts) as its message; nothing is created or sent until the
owner sends it. After the wrap-up the Thread keeps the queue waiting and
refuses sends with 409 `budget_reached` until the budget changes; raising
the budget during the wrap-up ends it: the turn goes on with its tools, and
a handoff still being written is dropped.
AI credits arrive after each model call, so a turn can pass the limit by
one call; the quota is read at most once a minute and counts every client
of the account. Autopilot between its turns is stopped at the limit, with
no wrap-up. The agent reads it with `uam` `sense`, which also carries
the composer's estimate below as `budget_estimate` (`prompt_credits`,
`unit` "AI credits") while a credit budget is open.
A budget counts one Thread: its own turns and its subagents' model calls,
as Copilot reports them on the conversation. It does not count UAM's own
background model calls for the Thread (titles, suggested replies, memory
notes, diagram graphs, configuration drafts, and other Utility jobs), which have their own daily limit in
Settings, and an aside asked before the limit is counted only as far as
Copilot reports it with the conversation's usage. A Thread the agent
starts would spend outside it, so a Thread with a budget starts one only
as your exception. While the budget has room, the launch card of its
`uam_create_task` call says the new Thread starts without a limit, and its
second choice reads **Start thread outside this thread's budget**; **Use
subagents instead** is still first and staged, and subagents count. The
exception is for that one call. A Start thread you gave on a card shown
before the budget was set is refused, and so is any answer once the budget
is reached. At a reached budget the call is refused before any card, the
Add project one included. Threads it started are Threads of their own,
with no budget unless you give them one. A routine gives each run's Thread
a budget with **Budget for each run** (see Routines). A message that was
taken under the budget and then had to wait (for the conversation to open,
or a git action in the folder) is not sent once the budget is reached
meanwhile: a queued one stays queued.
Under a credit budget the composer warns when Copilot's estimate of a
whole prompt on the current model (`GET
/api/sessions/{id}/budget/prediction`) is more than is left. At the limit
it disables Send for messages and edits, says why beside the composer
(and that the Thread is wrapping up while it is) and offers **Change
budget**, which opens Tools → Usage. The draft is kept, also when a send
races the limit and gets 409 `budget_reached`.

## Time split

Tools → Usage shows it as the Model time and Local time
tiles (each with its calls or runs and its share; the waiting on you in the
section's line), and each tool's own local time folded under "Local time by
tool" (the top five, the rest folded). The row
under the composer ends with the same split ("38% model · 62% local", both
times added once the Thread is idle; the whole sentence in its tip), shown
once anything is recorded. Both read `GET /api/sessions/{id}/time-split`,
again when the Thread's state, usage or context changes; nothing polls. It
folds the conversation's Copilot journal
(`COPILOT_HOME/session-state/<id>/events.jsonl`), so a closed, settled or
archived Thread has it too, and is cached until the journal's size or
modification time changes. It returns `{"model_ms", "model_calls",
"local_ms", "local_runs", "waiting_ms", "waits", "tools": [{"name", "ms",
"runs"}], "tokens": {"input", "output", "cache_read", "reasoning"}}` in
milliseconds; `tokens` totals the `session.usage_record` token counts,
main agent and subagents, and is left out when no record has any (a count
is left out when no record has it). Model time is the wall time any model call was
running, subagents and compaction included and parallel calls counted once
(each `session.usage_record` spans its `duration` up to its timestamp;
`session.usage_record` never records compaction, so each
`session.compaction_complete` that called a model spans its
`compactionTokensUsed.duration` from its `session.compaction_start`
(automatic compaction runs beside the turn and completes only with it, so
its call ran from its start; never past its completion), up to its
timestamp when no start was seen, or from its start to its timestamp
without a duration, and one with nothing to compact adds nothing; `model_calls` counts both, and the tip says "compaction
included"); `model_ms` is null, and `model_calls` 0, for a CLI that
records no `session.usage_record`, compactions or not, since their time
alone would understate it ("Model time not recorded for this Thread's CLI
version"; local time still shows, without the compactions' time). Local time is the wall time
tools ran (start to completion, parallel runs counted once), minus time
waiting on you and minus time a model call was running. Waiting on you is
permission requests, `ask_user` questions and elicitations; it is shown
apart and is in neither share, and `waits` counts every such request,
including those answered at once. Tools that only drive subagents (`task`,
`read_agent`, `write_agent`, `list_agents`) are left out, since their
subagents' model calls already count. Open runs and requests end at a
`session.shutdown` or `abort`, a subagent's also at its
`subagent.completed` or `subagent.failed` (a stopped subagent records no
completion for its running tool); at a `session.resume` without a shutdown
before it, they end at the last event the stopped CLI wrote, so the time it
was down counts as neither local time nor waiting. A
tool's row is its own run time without waiting, so the rows can add up to
more than the local total. The shares are model / (model + local).

## Session stats

Settings → Session stats counts every Copilot session
journal under `COPILOT_HOME/session-state` (sessions, prompts, turns,
tools, failures, stops, errors and permission outcomes), writes the counts
as `key=value` lines to `session-stats.txt` beside uam's config, and shows
them grouped by key prefix for a screenshot; Copy puts the same lines on
the clipboard. The page shows the last scan as stored
(`GET /api/session-stats`). When that scan is over an hour old, opening the
page starts the next one in the background; Scan again starts one at any
time (`?scan=1`). The answer's `scanning` is true while a scan runs, and
the page asks again until the new counts are in. A scan reads only the
journals that changed since the last one or have events in the last 7
days; the other journals' counts come from `session-stats.cache` beside the
config, and `scan.journals_read` of `scan.journals` says how many were
read. Every counter fills the screen's height column by column and scrolls
sideways. Besides counts the journals give:
`approvals.*` (wait from request to answer, median, p90 and total
seconds; requests that could offer session approval or carried an
intention; repeats of a command already asked in the same session, and
commands asked three times or more), `polling.*` (shell calls with a
`sleep` or a `while`/`until` loop, and an agent running the same command
again before its next prompt), `turns.*` (each model step from the
journal's turn start to its end: duration median and p90, tool calls per
step, steps with no tool, main steps per prompt), `tokens.*` (calls, input, output,
cache read and write, reasoning tokens, cost and AI units, in total and by
initiator: user, subagent or other), `models.*` (time to first token,
rate-limit Auto switches), `model_calls.*`, `model_cost.*` and
`model_ai_units.*` (the five models called most, by model ID: calls, cost
units, AI units), `main.*` (the main agent's model calls, per prompt
median and p90 over prompts whose calls the journal recorded, those that
asked for tools and the share asking for two or more at once, and its
share of the tool calls), `tools.*` and `main_tools.*` (calls of every
tool, all agents' and the main agent's; every MCP server's tools count as
the one row `mcp_tools`, and a uam tool a session listed but never called
has a row of 0), `prefix.*` (the fixed part of a model call, the main
agent's and a subagent's apart: median tool definition tokens, tool count
and first-call input tokens; the system message's and its skills list's
median size in characters and the skills that list describes; tool
baselines, those with tool search on, and the median tools listed and
deferred), `skills.*` (skill loads and how many different skills were
loaded), `view_failures.*` (failed `view` calls by class: not found,
directory, too large, bad range, not allowed, interrupted, denied,
rejected or other), `web_fetch.*` (calls, failures by class: HTTP status, refused by
the fuse, timeout or other; fetches of a host already blocked in the same
session, by a 401, 403, 407 or 451, a fuse refusal or a timeout; blocked
hosts, and those blocked in two sessions or more), `model_changes.*` (by source) and `activity.*` (active
days, sessions and prompts per active day, subagents started, completed
and failed, compactions per session, stalled requests uam retried). Lines
`uam.*` are uam's own counts, kept in `uam-counts.json` beside the config
(written within ten seconds of a change, so a crash can lose the last few):
prompts steered and queued, your permission answers by decision, assisted
reviews approved and escalated, turns given up after a second stall,
the times Copilot re-opened its connection to the model
(`transport_reconnects`) and how many of those fell in a turn that stalled
(`stall_turn_reconnects`),
the model calls Copilot retried on its own, by its reason
(`model_retries_*`), and how many of those fell in a turn that stalled
(`stall_turn_model_retries`),
prompt cache breaks by the provider's primary reason
(`cache_breaks_*`) and the tokens that were cached before them
(`cache_break_frontier_tokens`), fuse trips, web_fetch hosts blocked, tool calls uam refused, Auto fallback
questions asked and answered, Threads `uam_create_task` started or refused
and their end notes, forks, rewinds, hunk reverts, settles (by you,
auto-settle, merged work or review), branches removed once merged
(`merged_removed`) and Threads whose commits were kept because no merge
could be proven (`merged_kept`, once per Thread per run of uam), archives, budgets set and reached, handoffs,
trail notes, suggested replies shown, manual compactions, messages sent
while Compact first was on offer and with it, notices by kind
and pushes, CLI updates, update failures and restarts, terminals
opened, and background command outputs opened; with the Utility log's calls by purpose and outcome (abstained and
invalid Decide answers too) over the days it keeps, and routine runs by
outcome. Lines `config.*` are a snapshot: uam and CLI versions, Threads by
mode, in worktrees and active, custom model
counts, the Utility daily limit, the compaction threshold, whether
suggested replies and GitLab auto-investigate are on, the folders
where glab is ready, and the skills Copilot lists and those switched on.
The file holds only counts, durations, percentages, tool names
and model IDs: never a prompt, reply, command, path, URL, key, skill, MCP
tool or Thread name; command texts, hosts and skill names are compared by
hash, and the cache holds those hashes and no text of them.

## Background AI

Every call UAM makes on the Utility model (Thread titles, subagent names,
suggested replies, memory notes, diagram graphs, and configuration drafts;
plus Decision API calls for CI failure kinds and settle suggestions) counts
against a daily limit and is logged. Settings → Models & AI → **Background AI** shows
today's calls against the limit, the limit itself, and the log behind
**Show log** (collapsed until opened, and read only while
open), newest first and grouped by day with each day's totals: calls, failures,
skipped calls, tokens in and out, and AI credits. Each entry has the time,
what it was for ("Thread title", "Subagent name", "Suggested replies",
"Memory notes", "Diagram graph", "Configuration draft", "CI failure kind", "Settle suggestion";
older versions also logged "Held request review", "Merge request description", "Subagent summary",
"Thread done check", "Outcome line", and `decision-suggest-reply`), the
Thread (a click opens
it) or Project, the model
(marked "the thread's model" for a title an older version made with the Thread's own model, `session_model` in the log),
the characters sent and received, the tokens, how long it took and how it
ended. Tokens and credits are what Copilot reported for the call; when it
reports none, the tokens are estimated at 4 characters each and marked
with ≈. **Show older calls** pages back through everything kept: the log
keeps 30 days, by the server's local date, in `utility-log.jsonl` beside
`sessions.json`.
The limit is `utility_daily_limit` in the settings, 400 calls a day when
unset, any whole number from 0; `PATCH /api/settings` with
`{"utility_daily_limit": 50}` sets it, `0` turns Background AI off, and
`null` puts the default back. **No daily limit**
(`{"utility_unlimited": true}`) lifts it: calls are still counted and
logged but never paused for the day, and the number is kept for when it
is turned off. The day starts at midnight on the server.
Once today's calls reach the limit, further calls are not made: they are
logged as skipped (daily limit, or off when the limit is 0), new Threads
keep their first message as the title, subagents keep their own
agent names, and no replies are suggested (the next look asks again).
Settings then says Background AI is
paused until tomorrow; raising the limit resumes it at once.
Suggested replies also pause on their own until
tomorrow when 4 of their last 10 calls ended with an unusable answer.
Settings → Background AI
names the paused purpose and when it resumes, its rail entry and, for
suggested replies, Settings → Conversation carry a dot and a note, and the
log keeps one skipped entry ("repeated unusable answers") per pause, not
one per Thread opened meanwhile.
The Mind map's decision calls are logged like any other (`decision-<purpose>`,
model, tokens, outcome) but marked `uncounted`: the daily limit neither
pauses them nor counts them in today's calls, also after a restart reloads
the log. They still count in each day's totals, and four unusable answers
of the last ten still pause their purpose until tomorrow.
`GET /api/utility` returns `{"today": {"day", "calls", "limit",
"unlimited", "paused", "paused_purposes"?, "resets_at"}, "days": [totals per day, newest first], "calls":
[newest first], "next"}`; pass `next` as `?before=` for the following
page, and `?limit=` (1 to 200, default 200) to size it.

## Token usage and estimated cost

The Usage button beside Settings opens a popover with Today,
7 days, 30 days, and Lifetime totals. Each model shows input, output, cache,
and estimated USD cost; its bar shows that split as proportions. Cache is read plus write tokens; each model's info
tip splits it into read and written. Input already includes cache. Totals
preserve the harness's reported accounting; reasoning already included in
output is counted once. The 7-day and 30-day windows include today and use
the service's local dates.

UAM records SDK-reported Copilot thread, subagent, and Background AI usage.
The embedded `aiusage-core` library also reads local harness records,
including Claude Code, Codex, OpenCode, and external Copilot sessions: every
15 minutes, and when the Usage popover or token costs are read, at most once a
minute. The popover first shows the last reading and its age.
No aiusage CLI installation or provider billing API is needed. Rows identify
the harness, even when several harnesses use the same model.

SDK counts remain authoritative while UAM owns a Copilot session. Ownership
intervals are saved before inference and closed on disconnect, so replayed
OTEL does not count the same call twice and later terminal usage can count.
Existing daily totals remain in `web-token-usage.json`; local harness records
and collection checkpoints live in `web-token-usage.db` beside it. Both survive
thread removal and have no retention cutoff. A model call's counts, in these
totals and on the turn's timing in `sessions.json`, are saved with the turn's
end or the Thread's next change, at the latest 30 seconds after the call, so a
crash loses at most that much. Since older daily totals lack call
identities, external Copilot history is imported only after a saved one-time
cutover. Other harnesses can contribute older local history. After an unclean
shutdown, an ownership interval without a known end is excluded through
recovery and marked as incomplete coverage. Copilot telemetry without a
usable session identity is also omitted and marked incomplete.

If any `OTEL_*` or `COPILOT_OTEL_*` environment configuration exists, UAM leaves
it untouched, including explicit disable flags, exporter destinations, and
content capture settings. Otherwise UAM enables a private local file export
for its Copilot child process under `~/.copilot/otel/`, with message content
capture off. This does not change the user's shell or separately launched
Copilot. An export the CLI never wrote to is removed when that CLI stops, or
by a later start once it is 30 days old. A remote-only exporter supplies no
local history to aiusage-core;
UAM's own SDK usage remains available. The usage database omits raw payloads,
activity, turn-context, and code-change records even when the user's exporter
captures content. User-configured telemetry files retain their own content
and retention settings.

Lifetime means all recorded usage, not a provider account's complete history.
The popover distinguishes collection failures from zero usage. Prompt-length
estimates are excluded. The open popover refreshes every 15 seconds.

Settings → Models → Token costs lets you set prices for a model, including
models missing from the bundled catalog. Prices are USD per million tokens.
Input and Output are required; Cache read and Cache write are optional. An
absent cache price uses the Input rate; an explicit zero is free. Removing a
manual override restores the bundled price, or marks the model Unpriced if
none exists. Costs use current base rates for every period, excluding tier,
batch, priority, tool and other non-token charges. They are estimates, not
invoices or Copilot credit balances. When no token rate is available, a
source-reported cost is retained, including harnesses that report costs without
tokens. Totals identify unpriced models and show a partial cost when only some
usage has prices.

The build embeds a pinned, MIT-licensed LiteLLM token-price snapshot. It needs
no runtime network fetch or LiteLLM dependency. To refresh it before a build,
run `python3 scripts/update-model-prices.py <full BerriAI/litellm commit SHA>`
and review `internal/web/model-prices.json` and `model-prices.LICENSE`.
Pricing matches exact IDs, plus Copilot's dotted Claude version spelling.
Custom endpoint prefixes are retained so unrelated provider prices are not
silently assigned to them.
