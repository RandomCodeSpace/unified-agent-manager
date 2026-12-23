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
  - internal/web/harness_usage.go
  - web/e2e/composer-compact-first.spec.ts
  - web/e2e/settings-usage.spec.ts
  - web/e2e/settings-background-ai.spec.ts
---

# Usage and budgets

The **Tools** panel opens from the context ring in the composer, or from
**…** before the first context report. Use **Tools → Context** to see how
much the model can still read, **Tools → Usage** to manage one Thread's
spending, and **Usage** beside Settings to compare token costs across
models. The **Usage** button shows your remaining allowance, active AI
calls and the number of Threads running local tools.

## Context usage

Open **Tools → Context** for the latest token count. **Cached in latest
call** shows the cached share and **Compacts at** shows the point at which
Copilot expects to compact. After reopening a conversation or
restarting UAM, the meter can show the last saved reading. Changing
models clears it until Copilot reports again. An empty meter can mean
usage is unknown.

If a short conversation already uses much of the window, check **MCP tool
cost** and **Instruction files** when available. Tool definitions and
instructions can accompany every request. Disable an unused server for this
Thread under **MCP servers…**, or shorten instructions you control. On-demand
tools cost no space up front.

## Compacting

Run `/compact` to make room for more work. Copilot replaces older context
with a summary. You can still read the history, but the agent may lose
details. Restate critical constraints, file names or decisions after
compaction if the summary missed them.

Copilot can also compact automatically while work continues. **Settings →
Threads → New threads** lets you override Copilot's default threshold.
Reopen an existing Thread to pick up a change. Check the conversation for
completion or a failure reason before relying on the extra space.

## Compact first

After the prompt cache expires, sending a long conversation again can be
expensive. **Compact first** trades a wait and some detail for a shorter
prompt. It's offered for an idle Thread with an empty queue once context
reaches half the model's window and the cache has expired. A custom model
needs to report expiry.

It's on by default for every message: while it's offered, Send and Enter
compact the conversation, then send. To send the whole conversation
without compacting, type your message, open **More send options**, the
arrow beside Send, and choose **Send without compacting**.

The message waits in the queue, where you can edit or remove it. Closing
the browser leaves it there. **Stop** pauses delivery but lets a compaction
already underway finish. After a service restart, resume the paused queue.
**If compaction fails, UAM still sends the message** and tells you what
happened.

## Memory across compactions

When [[#Background AI]] is available, UAM can save quoted constraints,
decisions and facts from the main conversation. After compaction, open the
memory note to see what UAM restored alongside open work and file changes.
Only a selection survives. A restart before the next tool call can prevent
delivery until another compaction.

## Usage and credits

The remaining allowance on the sidebar's **Usage** button belongs to the
Copilot account. A stale reading is the last successful check. Other
clients can spend against the same quota. For this Thread's consumption,
including subagents, open **Tools → Usage**.

The estimate in **Tools → Context** and the model picker prices the input
for **one request** at the current context and cached share. A prompt can
trigger many requests plus output charges. Without prices or a context
reading, UAM leaves the estimate blank.

## Budget

Open **Tools → Usage**, even during a turn. Set either limit or both.
A new Thread's draft takes a budget too, and the Thread starts with it.
UAM starts stopping work when it detects either limit.

- **AI credits** allows that many more credits from the time you set the
  budget. Setting it again starts the count afresh.
- **Account quota** uses the highest percentage used across the account's
  limited quotas. Work elsewhere can bring this Thread to its limit.

Allow headroom. Copilot reports credits after a call and quota readings
can lag. At the limit UAM blocks new tools and lets work in flight finish.
The agent can still spend credits writing a handoff. UAM requests a stop
if a third handoff call starts. Spending can exceed the limit. Autopilot
between turns stops without a wrap-up.

Subagent calls count toward the Thread as reported by Copilot. Background
AI has its own limit. A new Thread has a separate budget. Approving
**Start thread outside this thread's budget** permits that one launch
without a limit. Choose **Use subagents instead** to keep work within the
current budget. For [[guide/agents-and-automation#Routines]], set **Budget
for each run**.

In an Allow all Thread you started, the main agent can request a higher
limit before it runs out. The card shows the current limit, the proposed
total and the reason. **Allow once** changes only that limit. Credits
already spent still count. **Decline** keeps the existing limit. Agents
cannot remove limits or approve increases themselves.

At the limit, drafts and queued messages wait. New prompts, model commands
and asides are blocked. Choose **Change budget** to raise or remove the
limit. Raising it during wrap-up lets the turn continue and cancels the
handoff.

To pass work on, review the handoff before resuming. If the agent couldn't
reply, UAM still lists available facts such as open tasks, changed files,
commits and failed tools. A shared checkout can include others' commits.
**Continue in a new Thread** prepares an editable draft in the same Project.
Review it and send to start work. The handoff clears when the original
Thread works again.

## Time split

In **Tools → Usage**, compare **Model time** with **Local time**. Open
**Local time by tool** to find slow commands. Overlapping tools count once
and time spent waiting for your approvals or answers is separate. Older
Copilot sessions may lack model timing.

## Session stats

**Settings → Server → Session stats** aggregates local Copilot session
journals and UAM activity. Use **Scan again** to refresh counts of
prompts, tool failures, permission decisions and more. The saved
statistics omit conversation text, commands and paths. Model IDs and tool
names can appear.

## Background AI

**Settings → Models & AI → Background AI** lets you choose the Utility model
and the [[guide/copilot#Decision model|Decision model]], and limit the calls
of both across Threads. The Utility model is **Cheapest** by default.
Choose **None** to disable Utility model calls. Titles, suggested replies, memory
notes and decisions such as classifying a CI failure or checking a title
can spend credits.
**Show log** lists purposes, outcomes and reported usage for the last 30
days. Token counts can be estimates.

The default is 400 calls a day. Set zero to turn Background AI off, or
empty **Daily limit** to keep counting without pausing. At the limit, new
Threads keep their first message as the title and suggestions stop.
Raise the limit to resume immediately or wait until midnight on the server.
If just one feature stops, check for a separate pause after repeated
unusable answers. It resets the next day.

## Token usage and estimated cost

**Usage** includes UAM and supported local session records from Copilot,
Claude Code, Codex and OpenCode. **Lifetime** covers recorded history only.
Deleting a Thread leaves usage totals intact. Check for collection failures
or incomplete coverage before interpreting a low total. Existing telemetry
settings still apply, including any content capture you configured.
Remote-only exports supply no local history.

UAM reads these records when you open **Usage**, at most once a minute
while it stays open, and otherwise once a day. The last totals show at
once, and **Updated** says when UAM read them. Only what is new since then
is read. The first reading of a long history takes minutes, because it
gives way to your Threads.

Under **Settings → Models & AI → Models → Token costs**, enter USD per
million tokens. A blank cache rate uses the input rate. Enter zero for
free cache reads or writes. Removing an override restores the bundled
price where available. Today's rates apply even to older periods. Without
a rate, UAM uses a reported cost if available. Unpriced usage can leave
totals partial. Estimates exclude non-token fees and special pricing. Use
your provider's billing records for actual charges.
