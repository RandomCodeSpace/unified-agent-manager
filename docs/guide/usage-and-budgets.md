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
  - web/e2e/keep-cache.spec.ts
  - web/e2e/settings-usage.spec.ts
  - web/e2e/settings-background-ai.spec.ts
---

# Usage and budgets

Part of [[guide/index]].

Copilot's work costs AI credits. This page tells where you see the cost and how
you limit it.

- **To limit one Thread**, open **Usage** in [[guide/conversation#Thread details|Thread details]] and set a
  [[#Budget]].
- **To see what is left on your account**, look at the **Usage** button beside
  Settings.
- **To see how full the conversation is**, look at the ring below the message box.
- **To limit UAM's own model calls**, see [[#Background AI]].

The ring below the message box opens [[guide/conversation#Thread details|Thread details]],
with the tabs **Context** and **Usage**. `/context` opens it too. Escape closes it.

## Context usage

The context is all that the model reads with each request: the conversation, the
instructions and the tools. A large context costs more for each request.

The tab **Context** shows its size and its parts. **Compacts at** is the size at which
Copilot makes it smaller. It is the mark in the bar. If a short conversation is already
large, open **Context in detail** and then **MCP tools and instruction files**. Turn off
servers that you do not need, or shorten your instructions. An empty bar means that
Copilot reported nothing yet.

## Compacting

Compacting replaces the old part of the conversation with a summary. The next
requests are smaller, but the agent can forget details. You can still read
everything.

- Run `/compact` or press **Compact now** to do it now.
- Copilot does it by itself at 80% of the context. **Settings → New threads**
  changes this value. Open Threads get it when they reopen.
- After it, say important limits, file names and decisions again.
- The details of the turn before it say that it happened, and how many tokens it freed.
  When it fails, the conversation says so.

## Compact first

Copilot keeps a long conversation in a cache for a short time. After that, the
next message costs the full price again. **Compact first** compacts before it
sends such a message.

It is on by default when the Thread is idle, the context is at least half full and
the cache ended. The message waits in the queue until the compaction is done. To
send without it, open **More send options**, the arrow beside Send, and choose
**Send without compacting**.

**If compaction fails, UAM still sends the message** and tells you.

## Keep the cache

The main agent waits while its subagents work. When they work longer than the cache
lives, 5 minutes for Claude models, its next request costs the full price again.

UAM avoids this. Shortly before the cache expires, it sends the
waiting agent a very small message, and the agent answers "ok". Each message costs a
little. UAM sends at most 20 in one wait, about 85 minutes with a Claude model: after
that, more messages cost more than they save.

UAM sends none when the context is smaller than 40,000 tokens, in Autopilot, with
Fusion, or with a model that does not report when its cache expires, such as your own.

You do not see the message or the answer. The details of the turn say how often:
**UAM kept the cache active, 3 times**. The Thread goes on waiting for its subagents.

## Memory across compactions

While [[#Background AI]] is on, UAM saves rules, decisions and facts from the
conversation and gives some of them back to the agent after a compaction. When it
is off, or when that call fails, UAM gives back your own newest messages instead,
word for word but shortened. It leaves out what the summary already has. The
memory note in the conversation shows which ones. Do not rely on it for a rule
that matters: say the rule again.

## Usage and credits

The **Usage** button at the bottom of the sidebar shows how much is left on your Copilot
account, in percent. Select it to see the credits of the month, the pace and the tokens of
each model, in a window at the button. Other programs use the same account. The tab **Usage** of
Thread details shows what this Thread spent, with its subagents. **Scheduled** in **Work** lists the schedules the provider runs
while the conversation is open. Select the time rule to see its exact value.

The credits beside the tokens in the tab **Context** are an estimate for the input of
**one request**. One message can make many requests, and the output costs too. Without a
known price, there is no estimate. The model menu has no prices: they are in
**Settings → Models**.

## Budget

A budget stops a Thread before it spends too much. Set it in the tab **Usage** of
Thread details, also during a turn. For a new Thread, set it in **Default agent** below the message box.

- **AI credits**: the Thread can spend this many more credits from now on.
- **Account quota**: the Thread stops when your account has used this share. Other
  work counts too.

**A Thread can spend more than its budget.** Copilot reports the cost after a call.
At the limit, UAM refuses new tools, lets running ones finish, and asks the agent
for a short handoff. Set the limit lower than what you can lose.

What counts:

| Work | Counts for the Thread |
|---|---|
| Its subagents | Yes |
| Threads that it starts | No. UAM asks you before the agent starts one. |
| [[#Background AI]] and [[guide/conversation#Ask aside (`/btw`)|asides]] | No |
| Routines | They have their own **AI credits for a run**. |

At the limit, your queued messages wait. A queued message from another Thread ends,
and that Thread gets a note. UAM refuses new messages, commands that call a model, and
`/btw`. **Change budget** raises or removes the limit. In an Allow all Thread that you
started, the agent can ask you for more before that. The question shows the amount and the
reason. An agent cannot raise or remove a limit itself.

**Continue in a new thread** puts the handoff into a new draft. Read it before you
send. In a shared folder, it can list commits of others.

## Time split

The tab **Usage** also shows how long the **Model** and the **Tools** worked, and how
long the Thread waited for you. The bar compares the three. **Time by tool** finds slow
commands.

## Session stats

**Settings → Session stats** counts messages, tools, failures and
permissions over all Copilot sessions of the machine. It has no text, commands or
paths, but names of models, tools and well-known programs. **Scan again** updates it. The AI
credits are those that Copilot reports. Your own models use none.
The first line says how many sessions UAM read again. It uses saved counts
for sessions that did not change.

In **Every counter**, `calls_only_todos` and `calls_only_read_agent` count the model
calls of the main agent that only used its todo list or only read a subagent's result.

Three groups tell how subagents work:

- `subagent_kinds.` counts the subagents of each kind. Your own agents are `custom`;
- `subagent_model_calls.` and `subagent_model_ai_units.` show which models they used and
  what these cost;
- `pauses.` counts model calls after a pause of 5 minutes or more. `cold` means that the
  prompt cache had lost the context, so Copilot charged it again. `main_after_subagents`
  is the main agent that waited for its subagents, and `subagent_after_message` a subagent
  that got a new message.

These groups tell what the agents do in each step, and what it costs. A step is one model
call with the tools that it asked for. UAM also counts the steps of old sessions:

- `steps.` and `step_ai_units.` are the steps and their AI credits, by agent and kind of
  work. `reply` has no tool, and `mixed` has tools of more than one kind. `step_repeats.`
  counts steps of the same kind as the step before;
- `looks.` counts the steps that only searched or read. `independent` ones used nothing
  from the step before, so the agent could do both in one step;
- `shell.`, `shell_failed.`, `shell_minutes.` and `shell_output_kb.` show what the shell
  commands do. A command that does more than one thing counts once. One command counts
  for an hour at most;
- `shell_programs.` counts well-known programs, such as `git`. All others are `unlisted`,
  because their names can be private. `joined_commands` counts commands that join two or
  more programs;
- `output_kb.` shows which tools give the most text to the model;
- `reads.` counts files that an agent read again although no edit tool changed them;
- `edits.` counts your messages that changed code: with a test, build or lint after the
  last edit, and with no command at all after it. `compile_errors` counts tests, builds
  and lints that showed a compiler error;
- `context.` shows the calls of the main agent by the size of their input in tokens;
- `subagent_kind_ai_units.` shows what each kind of subagent costs.

Behind a company firewall, look at these counters:

| Counter | What it counts |
|---|---|
| `web_fetch.failure_no_answer` | Fetches that got no answer, as when a firewall drops the connection |
| `web_fetch.maybe_block_pages` | Fetches that succeeded, but the page looks like a block page or a sign-in page |
| `web_fetch.empty_results` | Fetches that succeeded with almost no text |
| `web_fetch.same_again` | Fetches of the same address again in one session |
| `web_fetch.steps_lost` | Steps that only fetched and got nothing, with their AI credits in `steps_lost_ai_units` |
| `web_fetch.steps_lost_then_shell` | How often the agent then tried a program such as `curl` |
| `shell_network_errors.` | Shell commands that did not reach a server: by reason (`by_proxy`, `by_certificate`, `by_name`, `by_timeout`, `by_reset`) and by kind of work (`in_install`) |

The other names tell which features are used:

- `actions.` counts what you did in the web UI: `actions.sessions_pin` is how often you
  pinned a Thread. Names with `open_` count views that you opened, such as
  `actions.open_search`;
- `config.` shows your settings, with every switch;
- `uam.` counts what UAM itself did, and `uam.agent_op_` what agents asked of it.

A counter that is still zero is not in the list. For the browsers and your computer the
names are:

| Counter | What it counts |
|---|---|
| `uam.browser_calls` | How often an agent got [[guide/my-browser|your browser]] |
| `uam.server_browser_calls` | How often an agent got the [[guide/my-browser#Browser on the server|browser on the server]] |
| `uam.show_file_` | How often UAM did not show the owner a file, by reason: `missing`, `folder`, or `outside` of the folders that [[guide/conversation#File previews|UAM opens]] |
| `uam.tools_not_ready` | How often an agent called a UAM tool while UAM checked the tools again |
| `uam.computer_` | [[guide/my-computer|My computer]]: its `threads`, its `commands`, how many of them `failed`, and `not_there`: how often an agent wanted it and did not get it |

To share the counts from a computer that lets no file out, select **QR codes** and take one
picture of the four codes. Use **Full window** to make them larger or enlarge
one code at a time. **Back to the stats** returns to the report. The codes hold the same lines as **Copy**, compressed but not
encrypted. On the other computer, `uam stats read` turns the text of the codes back into
the lines:

```sh
uam stats read < codes.txt
```

## Background AI

UAM makes some model calls of its own. They cost credits too. Two models do them:

- the **Utility model** writes titles, suggested replies, notes, and branch names for
  messages in another alphabet. It also investigates failed GitLab pipelines;
- the [[guide/copilot#Decision model|Decision model]] answers small questions.

**Settings → Background AI** has both models and one daily limit.

- The Utility model is **Cheapest** by default. **None** turns its calls
  off: a new Thread then keeps its first message as the title.
- **Daily limit** is 400 calls. 0 turns Background AI off. An empty field means no
  limit: UAM only counts.
- At the limit, new Threads keep their first message as the title. Work continues
  at midnight on the server, or when you raise the limit.
- After repeated answers that UAM cannot use, one kind of call stops until the next
  day.
- **Log of the last 30 days** lists the calls of the last 30 days.

## Ask an agent for the figures

Ask in any Thread, for example "How many tokens did this Thread use, by model?" or "What did
all Threads use this week?" Tag a Thread with `@` to ask about that one. The agent reads the
same figures as **Thread details** and **Usage**: the models, tokens, cache, AI credits and
subagents.

- **A closed Thread** gives the figures of its last close. If Copilot recorded no tokens
  then, only the credits are known.
- **The totals** have only the names of models and figures. Each Thread can read them, also in **Safe**.

## Token usage and estimated cost

**Usage** beside Settings compares tokens and cost over time and by model. It
includes UAM and the local records of Copilot, Claude Code, Codex and OpenCode on
this machine. Deleting a Thread does not change the totals.

Choose **Today**, **7 days**, **30 days** or **Lifetime**. Each bar shows the
model's share of all tokens. The input column excludes cache reads and writes.
The cache rate is the share of all input that came from cache reads. **Token
prices** opens **Settings → Models**. If a read fails, **Try again** asks for a
new report. The account allowance comes from a separate source.

UAM reads these records when you open **Usage**, then at most once a minute while it
stays open, and else once a day. The page shows the last totals at once, and
**Updated** tells how old they are. The first reading of a long history can take some
minutes, because your Threads go first.

**The cost is an estimate, not a bill.** It uses the prices of today, also for the
past. A model without a price shows a dash, and the total says **partial**. The line of the
cache saving says **partial** too. Without any price, and for a period without a model, the
page shows no costs. The prices are in **Settings → Models**, in USD for one million
tokens. For the models of Copilot, they are what Copilot bills, and you cannot change
them. For a model of your own provider, select the price in its row and enter yours. An
empty cache price means the input price. Enter 0 if it is free. The bill of your provider is what
counts.
