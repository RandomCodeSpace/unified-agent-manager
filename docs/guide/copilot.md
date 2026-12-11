---
id: guide/copilot
kind: guide
summary: GitHub Copilot sign-in, models, effort, agents, skills, configuration, custom models (BYOM), and MCP servers.
status: current
topics: [copilot, models, effort, skills, byom, mcp, configuration]
covers:
  - internal/adapter/copilot/
  - internal/web/mcp.go
  - web/e2e/settings-copilot.spec.ts
  - web/e2e/settings-models.spec.ts
  - web/e2e/settings-mcp.spec.ts
---

# Copilot, models and configuration

Part of [[guide/index]].

## GitHub Copilot sign-in

Copilot has one sign-in per server: the one the `copilot` CLI uses for the
service user. Every Thread on the server, and the `copilot` command run as the
same user, uses it. Settings → **GitHub Copilot** shows it, read again each
time Settings opens or **Check again** is chosen. A running Copilot reads its
sign-in only when it starts, so while it says it is signed out and no Copilot
conversation is open, that read restarts it first (at most every 3 seconds):
a `copilot login` run on the server shows on **Check again** without
restarting UAM.

- **Signed in as** the account's login, and how: a sign-in Copilot stored on
  the server, the token in a named environment variable (never its value),
  or the GitHub CLI (`gh`) sign-in.
- **Signed out**, with Copilot's own reason. While Copilot is signed out a
  banner over the main pane says "GitHub Copilot is signed out. Sign in in
  Settings." with **Open Settings**; creating a Thread on one of Copilot's
  models (or on the default), sending to one or switching it to one is
  refused with that sentence (code
  `provider_signed_out`, HTTP 409) instead of the runtime's error, and a turn
  that fails because the sign-in was lost says so in place of that error.
  `GET /api/meta` lists the provider as `available: false` with
  `signed_out: true`, and its models are only the custom models.
  Custom models ([Custom models](#custom-models-bring-your-own-model)) do not
  use the Copilot account: a
  Thread on one is created, takes messages, resumes after a restart and
  switches to another custom model while signed out, and a failed turn on one
  keeps its own error. Utility jobs (titles, suggested replies) run signed out
  only on a custom model: the Utility model when it is one, else a Thread's
  own; the decision API and Assisted permissions, whose reviewer is a Copilot
  model, are unavailable. A subagent of a Thread on a custom model starts on a
  custom model: the one the agent names, else the Thread's.

**Sign in with GitHub.** Offered while Copilot is signed out and no
environment token is set. Choose **Sign in with GitHub**: Settings gets a
short code, copies it and opens GitHub's device page in a new tab, so the code
only needs pasting there; approve Copilot CLI. No token passes through UAM.
If the browser blocks either step, the code stays on screen with **Copy code**
and **Open GitHub**.
Settings checks every 2 seconds and shows the sign-in once GitHub approves it;
**Cancel** stops it. A code not approved within about 15 minutes expires and
the sign-in fails with **Try again**. A sign-in started in another tab or
before a reload shows its code again when Settings opens. It signs in the
whole server: every Thread uses the account. Copilot stores the sign-in in the
system keychain. On a server with none, GitHub's first approval cannot be
stored: UAM then turns on Copilot's `storeTokenPlaintext` setting in its
`settings.json` (in `COPILOT_HOME`, else `~/.copilot`; its other settings are
kept) and shows a second code with a notice. Approving it stores the sign-in in
Copilot's own config file, which only the service user can read; later
sign-ins need one approval. Signing in restarts Copilot, so it is refused while
Copilot Threads have open conversations; close them first. While signed in,
**Use another token** replaces the sign-in.

**Or sign in with a token.** Paste a fine-grained personal access token with the
**Copilot Requests** permission (create one on GitHub under Settings →
Developer settings → Personal access tokens → Fine-grained tokens); classic
`ghp_` tokens are not accepted. The field is a password field. The token goes
straight to Copilot's `account.login`, which checks it with GitHub and stores
it the way `copilot login` does; UAM never logs, stores or returns it, and the
field is cleared whatever the outcome. A refused token shows GitHub's reason.
Replacing an existing sign-in asks for confirmation first. Copilot's models
load at once: no service restart is needed. If Copilot could not store the
sign-in, Settings says it lasts until the service restarts.

**Sign out** is offered only for a sign-in Copilot stored, after a
confirmation; it also signs the `copilot` command out for that user. A `gh`
sign-in is changed with `gh auth logout` on the server.

**Copilot CLI updates.** Settings → **GitHub Copilot** also shows the
installed Copilot CLI version and the newest stable release, read when the
service starts, every 6 hours, and when Settings asks again; the Settings icon
carries an amber dot while an update is available. The newest release is read
from `@github/copilot` on npm when npm installed the CLI, and from the
published GitHub releases otherwise. UAM updates a CLI that npm installed
globally, with an npm whose global folder the service user can write, and a
standalone `copilot` binary (the install script, a Homebrew cask, or one
placed by hand) in a folder the service user can write;
otherwise Settings says why, and the CLI is updated the way it was installed.
An update first stages the release in a temporary folder, with npm or from the
release archive for this platform checked against the release's
`SHA256SUMS.txt`, and starts the Copilot SDK built into UAM on it. A release
the SDK refuses is not installed: Settings says it needs a newer UAM and does
not offer it again until the service restarts. Otherwise UAM runs
`npm install -g @github/copilot@<version>` or replaces the binary in place
while Copilot keeps running: Threads working or waiting are not interrupted,
and new conversations keep using the running version. Only starting Copilot
waits while the files are replaced. As soon as no Copilot Thread is working,
waiting or opening, UAM closes the idle Copilot conversations (their Threads keep their
state and reopen when next viewed or sent to) and stops Copilot, and the next
use starts the new version; until then Settings shows the version still
running. An install whose version cannot be read back still counts as
installed, so the restart onto it still comes. A Copilot CLI updated outside
UAM, with npm, its install script or Homebrew, is noticed within a minute,
and Copilot restarts onto it the same way. Before UAM first starts
Copilot, it stops any Copilot CLI that a UAM no longer running left behind
(one that hung when that UAM was killed); it never touches the CLI of a UAM
that still runs.

**Restart Copilot runtime.** The same section has **Restart Copilot
runtime**, for when Copilot's requests to the model stop getting answers:
on some networks a connection that sat idle is dropped on the way to a proxy
without Copilot being told, and every request Copilot then makes on it
waits for good. The button stops the Copilot CLI whatever runs on it, without
restarting UAM, and the next use starts a fresh one with new connections. The
confirmation names the Threads working or waiting, which end as Stopped with
"Copilot runtime restarted by the owner" (send their message again); idle
Threads keep their state and reopen on their next message, as after an idle
close. Settings then says how many Threads were stopped. Once UAM has given
up on a stalled turn (see **Stop** under Threads) the section shows an amber
note pointing at the button. If the dropped connections keep coming back on a
host, have its kernel probe idle connections sooner than the default two
hours, so the firewall sees traffic and a dead connection errors out within
minutes rather than waiting: on Linux, `net.ipv4.tcp_keepalive_time=60`,
`net.ipv4.tcp_keepalive_intvl=10` and `net.ipv4.tcp_keepalive_probes=6`
in `sysctl.d`. The Copilot CLI already asks for keepalive probes on its
connections; only their timing is the host's.

**Environment tokens win.** A token in `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or
`GITHUB_TOKEN` (in that order) in the service's environment takes precedence
over any stored sign-in, so while one is set Settings names the variable and
turns signing in and out off. Change or remove it where the service starts,
then restart the service.

**One linked account.** A server uses one Copilot account. The first sign-in
links the server to its account; a server already signed in when it is
upgraded links to that account the first time it reads it. Settings shows
"Linked account: <login>" when it is not the account signed in, so while
signed out it says which GitHub account to use. A sign-in as another account, by token or with GitHub, is refused ("This
server is linked to Copilot account <login>. Sign in with that account.") and
removed again. If Copilot is signed in as another account some other way (an
environment token, `copilot login` or `gh` on the server), Copilot is
unavailable and every Thread, send and routine run that needs it is refused
until that is fixed: the app shows "Copilot is signed in to another account"
with **Open Settings** in place of every view but Settings, and lifts
it once the account is fixed. **Unlink** in Settings, after a confirmation,
signs out a sign-in Copilot stored and clears the link; the next sign-in links
its account. An environment token or a `gh` sign-in cannot be signed out here,
so its account is linked again at once.

The API: `GET /api/providers/copilot/account` returns `{"signed_in", "login"?,
"host"?, "source"? ("stored", "env", "gh-cli" or "other"), "env_var"?,
"message"?, "linked"? {"login", "host", "linked_at"}}`, `linked` being the
account the server is linked to, absent until one is;
`POST /api/providers/copilot/account/sign-in` with `{"token"}`
and `POST /api/providers/copilot/account/sign-out` return the same shape, or
400 with the reason for a refused token, 409 while an environment token takes
precedence, and 409 with code `account_not_linked` for a token of another
account than the linked one. `DELETE /api/providers/copilot/account/link`
clears the link, signs out a stored sign-in and returns the account. While
Copilot is signed in as another account, `GET /api/meta` lists it
`available: false` with `account_mismatch: true` and the reason, and requests
that need it answer 409 with code `account_not_linked`. `POST /api/providers/copilot/account/device` starts a device
sign-in, or returns the one in progress; `GET` on the same path reads it and
`DELETE` cancels it (204). Both `POST` and `GET` return `{"state"
("idle", "starting", "waiting", "signed_in", "failed" or "canceled"),
"verification_uri"?, "user_code"?, "error"?, "account"?}`: `waiting` carries
the page and the code, `signed_in` the account, `failed` the reason (a
sign-in as another account than the linked one fails with the same text as the
token refusal). `POST`
answers 409 while an environment token takes precedence and 400 while Copilot
Threads have open conversations. The provider's `capabilities.device_sign_in` in
`GET /api/meta` says whether it is offered. `GET /api/providers/copilot/cli`
returns `{"installed"?, "running"?, "latest"?, "update_available",
"manual"?, "incompatible"?, "checked_at"?, "check_error"?, "state" ("idle",
"updating", "updated" or "failed"), "target"?, "error"?, "stalled"?}`, reading the
releases first when none were read yet or with `?refresh=1`; `installed` is
the version on disk, and `running`, while set, the older one Copilot still runs
until it restarts; `stalled` counts the turns UAM gave up on after two
stalled model requests since the CLI started. `POST
/api/providers/copilot/cli/update` starts the update to `latest` and returns
the same shape in state `updating`, or the update in progress; it answers 409
when no update is available and when `manual` says the CLI must be updated
another way. `POST /api/providers/copilot/cli/restart` stops the Copilot CLI
whatever runs on it and returns `{"interrupted"}`, the number of Threads that
were working or waiting; it answers 409 while a CLI update is installing. While an update
is available, `GET /api/meta` lists its release as the provider's
`cli_update`; `capabilities.cli_update` says whether updates are offered. All
need sign-in like other protected API routes. Sign-ins and sign-outs are logged without the token.

## Models

The model list shows the models your Copilot account can
select; the default is the provider's own choice. You can switch the model
between turns, not while a turn runs; the new model applies from the next
turn. The list is refreshed at most every five minutes, so a changed
subscription shows up without restarting the service.

## Model visibility

Settings → Models hides models from the composer,
the defaults for new threads and title-model choices. Existing Threads and defaults keep
their current model and show "hidden in Settings". New models are visible
automatically. Hiding is a display preference, not an access rule.

## Effort

Choose Default or one of the selected model's reported levels.
Default leaves the choice to Copilot; it does not mean a known level such
as medium. Effort requires an explicit model with listed levels, so it is
unavailable for a model without them. `auto` is Copilot Fusion and is
shown as Fusion: its levels (Standard, High and Max, as the account's plan
and policy allow) take the place of efforts and are stored as
`fusion-standard`, `fusion-high` and `fusion-max`, so another model's
effort is never carried into Fusion. Default is Copilot's default level.
A level the plan or a policy turns off is listed but cannot be chosen,
with GitHub's reason under it.
High and Max can run several models on a turn and use more AI credits.
Fusion’s cost varies with the models Copilot chooses. The Model picker shows
the discount for the selected level. During a promotion it replaces the
base discount. When the latest model has published prices, the picker can
show its discounted input and output rates as an example. The next turn
may use different models.
While a turn runs, changes
are saved with your draft and apply when its queued turn starts.
Switching models keeps a supported effort and otherwise resets it to
Default.

## Context size

Choose a size offered by the model, where available.
The sizes are Copilot's prompt budgets. Long context may cost more. A
change applies between turns; switching to a model without the selected
size resets it to Default. Per-Thread context size is one of the exceptions
to the shared provider feature rules (usage and credits and import also use capabilities) and
requires the provider's capability. Copilot is still the only registered
provider.

## Agent

A Thread runs as Copilot's default agent unless you pick one of
the Project's user-invocable custom agents on the Agent tab of the
composer's Tools panel (new Threads too). The choice belongs to that Thread only; there is no global default.
It changes only while the Thread is quiet (no turn, subagent, background
task, pending request or queued prompt), and uam selects it again on every
resume and after a configuration reload before anything is sent. If the
agent no longer exists, the Thread fails to open with that reason instead of
running as the default agent; pick another agent or Default. The Thread's
model, effort and context size are kept even when the agent names its own:
uam switches back after every agent selection, and a Thread whose selection
cannot be restored stops rather than run on the agent's model. An agent
whose tool list leaves out uam's tools runs without them.
The Agent tab also lists, under "Skills · N loaded", every skill the
Thread's agents and subagents loaded, first loaded first: its name, the
description from its `SKILL.md`, when it first loaded and, after repeat
loads, how many times. The tab shows for a Thread that loaded skills even
when the Project has no custom agents. uam keeps only the name,
description, first time and count, never the skill's body. A Thread whose
record is too large to read whole lists only the loads in the part read.

## Skills

However many skills are installed, a request carries only their names and
one search tool, with nothing to set up. Copilot's own skill list describes
skills in every request, up to 15,000 characters; UAM asks for names only,
and Copilot stops naming them at about 5,000 characters. The agent finds a
skill by what it does with the `skill_search` tool, which matches its words
against the names and descriptions of the Thread's skills and answers with
the best five. It then loads the one it wants with Copilot's skill tool, as
before, so a loaded skill shows and counts as it always did. A skill the
list leaves out is found and loaded the same way. The search covers the
skills found when the conversation opened, so one installed later is
searched from the Thread's next open. To get Copilot's described list back,
turn off **Load tools and skills on demand** in **Settings → MCP servers**,
which also removes the search tool, or start UAM with `SKILL_CHAR_BUDGET`
set to the characters the list may use.

A Thread can be offered only some of the skills Copilot finds
for its folder; the others are neither named nor searched.
Edit project sets the Project's list; a new Thread copies it when it
starts, or picks its own on the Skills tab of the composer's Tools panel
before its first message. A started Thread keeps its list, shown read-only
on that tab. On every open and resume uam asks Copilot for the folder's
skills and disables each one not on the list; uam's own skills are always
offered, and a failed lookup offers every skill rather than failing the
open. No list (Every skill) offers every skill.

## Copilot configuration

Copilot Threads load what the terminal CLI loads
for the directory: your and the project's skills, the project's custom
agents, custom instructions, hooks in `.github/hooks/`, and your MCP
servers; the built-in GitHub MCP server only while Settings → MCP servers
turns it on (see MCP servers). Hooks run their commands without asking,
as they do in the terminal. Every Thread also gets uam's built-in `uam`
skill, which tells the agent what uam is and how its replies and files
show here, and the built-in `uam-design` skill, which gives design
defaults for web and UI work such as prototypes. `uam-design` is a fallback:
it tells the agent to follow your own instructions and design skills and the
project's design system (a `DESIGN.md`, tokens, its component library) first.
uam writes both to `skills/<name>/SKILL.md` beside `sessions.json` at each
start. The `uam` skill's `SKILL.md` is short and points to `references/`
files beside it, which the agent reads only when its work needs them. Those
reads of uam's own skill files never ask for permission, even in Safe mode.
uam also appends a system instruction asking
the agent to put results in its reply, since tool calls are folded, to
load the `uam` skill before it shows files, diagrams or charts, starts
another Thread or starts subagents, to start subagents when you say
delegate, parallelize, split the work or use agents and a new Thread only
when you ask for one, to give a question's options as separate
choices, with the recommended option first and marked "(Recommended)", and
to follow the git rules of Settings → Agent toolkit → Instructions →
**Commits & pull requests** (saved by UAM for every project, not per scope).
Subagents get the git rules too, before their first turn. The rules are the
**Commit messages** instructions (default: Conventional Commits, an
imperative summary of at most 72 characters, a short body only when the
reason is not obvious), the **Pull and merge requests** instructions
(default: a short, plain, professional title naming the outcome, and a
description of two or three short lines on what changes and why, with no
headings or change-by-change list), and the co-author rule. With
**Co-author** off, the default, commits and pull or merge requests carry no
`Co-authored-by` trailer or AI attribution unless you ask for one, and
Copilot's own co-author trailer is turned off. On with a **Co-author name**
(one line, at most 200 characters, such as `Name <name@example.com>`), every
commit ends with `Co-authored-by: <name>`. On with the name empty, Copilot's
own co-author tool and trailer are turned on and Copilot names the
co-author. A change reaches Threads opened or reopened afterwards.
`PATCH /api/settings` takes `{"commit_prompt": "…"}` (at most 4,000
characters, trimmed; `""` or the default text puts the default back) and
`{"coauthor": {"enabled": true, "name": "…"}}`.

For editing, disabling, creating, and inspecting Agents, Skills, Hooks, and Instructions cards in **Settings → Agent toolkit** (including Copilot's native discovery metadata and global skill toggles), see [[reference/settings-management]].

## Copilot notices

Copilot's warnings ("Warning: …", with what to do in
UAM, such as signing in again in Settings, and a link only when it is
https) and its authentication, model, MCP and notification messages show
as notices in the conversation, a subagent's in its own transcript, and
come back with the history. Its other messages (timing, context window,
snapshots, configuration, terminal tips) are not shown.

## Custom models (bring your own model)

Settings → Custom providers
adds OpenAI-compatible endpoints to Copilot's model list, next to
the account's own models, so a Thread can switch between them mid-Thread in
the composer's model menu. Each entry has a provider name (letters,
digits, `.`, `_`, `-`), a base URL (`http` or `https`, no credentials,
query or fragment), a model ID, an optional display name, and the API key
from one of two sources. **API key** (the default) is a key you type in
Settings: the service saves it in `sessions.json` (mode 0600, beside the
token), encrypted with a random key the service keeps in `byom.key` in the
same directory (created owner-only on first use), and never shows it again;
Settings only says that a key is saved. Keys saved by earlier versions are
encrypted on the next start. If `byom.key` is missing or unreadable, the
saved keys cannot be used: Settings reports `key_present: false` with a
`key_error` saying why, and the key must be entered again.
**Environment variable** is the *name* of a variable of the service's
environment that holds the key. That name must start with `UAM_BYOM_`
(e.g. `UAM_BYOM_OPENROUTER`), so a custom model can never send any other
variable of the service's environment to its endpoint. The
model's ID in UAM is `provider/model_id`, e.g.
`openrouter/qwen/qwen3-coder`. Models that share a provider name share its
base URL and key; at most 100 are kept. `PATCH /api/settings` with
`{"custom_models": [...]}` replaces the whole list (fields `name`,
`display_name`, `base_url`, `model_id`, `wire_api` (`completions`, the
default, or `responses`) and `api_key` or `api_key_env`); `[]` removes
them all. An entry with neither key field keeps the key saved for the same
provider name, base URL and wire API; changing any of those means entering
the key again. Settings report `key_present` for each model, never a key.
Removing a model also takes it out of `hidden_models` and clears a
`title_model` set to it, so that provider uses its cheapest model again. In Settings a provider is added or edited as
a whole: name, base URL and key, then **Load models** lists what
the endpoint serves as a searchable checklist (select all or none), and a
model ID the endpoint does not list can be typed in. Saving writes one
entry per checked model, named by its ID. The composer's model menu lists
custom models under their provider name. **Load models** is
`POST /api/settings/custom-models/discover` with
`{"base_url", "api_key" or "api_key_env", "wire_api"}` (validated like a
custom model);
the service sends one `GET {base_url}/models` with the key, follows no
redirect, stops after 10 s or 1 MiB, and answers
`{"models": [sorted IDs, at most 500], "truncated": true|omitted,
"key_present": true}`, or an error with only the upstream status line.
The service sends this request, with the key, from its own host to the address
entered, which may be one only the server can reach (loopback or a private
network), so check only an endpoint you trust.
An environment key never passes through the browser or the API: the
service reads the variable from its own environment when it opens a
Copilot session. Export the variable where the service
starts, then restart the service. A service started from a clean shell,
such as `env -i HOME=$HOME bash -ic 'uam web …'`, reads only the
interactive profile, so put `export UAM_BYOM_<NAME>=…` in `~/.bashrc`. A
model whose variable is unset or empty fails when chosen, with the
variable's name in the error; Copilot's models are unaffected. A Thread left
failed that way opens again with its next message, once you switch it to
another model or set the variable and restart the service. Custom models report
no prices and are not billed through Copilot; any cost is the endpoint's.
They work while Copilot is signed out (see
[GitHub Copilot sign-in](#github-copilot-sign-in)).
This uses the Copilot SDK's support for other providers, which is experimental.

## MCP servers

MCP servers give the agent extra tools: a command this host runs (stdio) or
a remote address (HTTP or SSE). Copilot keeps them in its own user-wide MCP
configuration, the same one the `copilot` command on this host uses, so a
server added in either place shows in both. uam edits that configuration
only through the Copilot runtime's API; it never writes the file itself.

**Settings → MCP servers** shows each configured server as a card, grouped
by source (the servers configured here, then plugin and built-in ones), with
its name, type, command line or address, and a switch for whether new Threads
start it. Pressing a card opens its reader: the command line or address and
the names of its environment variables or headers (values show as `••••`),
with **Edit** and **Remove** (confirmed first). Servers from a plugin or
built into Copilot are read-only, except the built-in GitHub server's
switch, `github-mcp-server` (below). **Add
server** and **Edit** take a name, a type, and then either a command,
arguments (one per line, passed as typed with no shell) and an optional
absolute working folder, or an address. A Thread loads MCP tools on
demand: UAM turns on Copilot's tool search for every Thread, model and
subagent, however few tools there are, so no server's tool definitions
are sent with each model call. The model is told the tools' names, searches
for the one it needs, and the definitions it finds are loaded for the calls
after that. **Load tools and skills on demand**, the switch at the top of
the page, is on unless you turn it off. Off, Copilot decides for itself
which tool definitions each call carries, and describes skills itself
(see [Skills](#skills)): Threads opened afterwards get its tool list, and
its described skill list returns when the Copilot CLI next starts, until
when they keep the skill search. **Tool loading** sets the
server's `deferTools` in Copilot's configuration: **Default** leaves it
unset and **On demand** (`auto`) says so outright, both loading the
tools on demand, and
**Always loaded** (`never`) puts them in every turn's tool list. Environment variable and header
values are write-only: no response carries them, an edit shows a stored
value as `•••• set`, leaving it empty keeps it and typing replaces it. Put
keys in a header, not in the address: the address is shown to anyone signed
in, and one with a user name or password in it is refused.

**Let agents run tool programs**, the switch under it, is off unless you
turn it on. On, Threads opened or reopened afterwards get Copilot's
`run_program` tool: the agent can write a short program that calls several
tools in one step, with no model call between them. It needs Copilot CLI
1.0.123 or newer; on an older one the switch changes nothing. Each call a program
makes is checked like a call the agent makes directly: in Safe it asks for
its own permission, in Assisted it is reviewed, and the git and folder
checks can refuse it (see [[guide/approvals-and-safety]]). A call a check
refuses tells the program so, and the program goes on; a call you deny
stops the program and the turn. The program itself asks once as well, and
its request shows the code as JSON text. Each call has its own row in the
turn's steps, and the files it changes are tracked. A result over 8 KB is
saved to a file as it is for a direct call: the program gets a short note
with the file's path and a preview, and the model gets the same for the
program's own result. Only a failed call's result reaches the program
whole. A program cannot search for
tools, start a subagent, ask you a question or run another program. The
tool's description adds about 1,000 tokens to every request, so leave the
switch off unless your model uses programs.

**Give agents the repository tool**, the next switch, is off unless you
turn it on. On, Threads opened or reopened afterwards get `uam_repo`, which
reads the branch state, the checks already run and the Go tests a change
needs in one call each (see [[guide/agents-and-automation#Repository tool]]).
Its description adds about 250 tokens to every request.

**Summarise large check output**, the switch under it, is off unless you
turn it on. A tool result over 8 KB is saved to a file, and the model gets
a short note: the size, the file's path and the first 500 characters. For a
test run that is rarely the part that matters, so the agent spends further
calls searching the file. On, a shell command UAM recognises as a check (a
test, build, lint, vet or type-check command, as the turn's evidence reads
them) gets a digest appended to that note, read from the whole saved output:
the exit code, the pass and fail counts, what it failed on when that is not
tests, and the first failing lines, at most 12 of 200 characters each. Those
are Go's failed tests with their messages, failed packages, panics and
compile errors; a Vitest or Jest failed file or test; a Playwright failure;
pytest's failed tests; TypeScript and cargo errors. It applies at once, to
open Threads and to subagents, and to a check run inside a tool program.
The digest adds up to about 700 tokens to such a result and nothing to any
other request. It is not added to output under 8 KB, which the model reads
whole; to other tools or to commands UAM does not recognise as a check; or
to a call Copilot reports as failed rather than as a command that exited
with an error, since Copilot lets UAM add context to such a call but not
change its result. Output past the first 4 MB is not read.

**Load rarely used UAM tools on demand**, the switch under it, is off
unless you turn it on. UAM's own tools are otherwise sent with every model
call. On, the four that few turns call (`uam_create_task`, `uam_form`,
`uam_publish` and `uam_surface`) load like MCP tools: the model is told their names, searches for the one it
needs, and its definition is sent from then on. That takes about 2,400
tokens off every request of an ordinary Thread (their definitions are 9,886
bytes; a Thread another one started has no `uam_create_task` and saves
about 1,500). The main agent and subagents both find and call such a tool
after a search. The cost is that the model sees only a tool's name until it
searches, so it may reach for these tools less readily; the `uam` skill
tells it to search first. `uam`, `uam_chart`, `uam_show_file` and
`uam_send` stay in every request. The switch needs **Load tools and skills
on demand**: while that is off, these tools are sent as before. It applies
to Threads opened or reopened afterwards.

**The built-in GitHub server** has its own switch on its card, and it is
uam's setting rather than Copilot's: the `copilot` command on this host is
not affected. It is off by default, also on an install that never saved it.
While it is off, every Copilot Thread created or reopened leaves the server
off, and so do Utility calls. Starting it took over a second each time a
Thread opened (measured on Copilot CLI 1.0.93), and a message sent meanwhile
waited for it. Turning the switch on or off also reaches open Threads at once:
their next turn has the GitHub tools, or no longer has them.

**Security.** A stdio server is a command run on this host as the uam user.
Adding or editing one is therefore allowed only while Settings → Server →
UAM and access → Access → Terminal is on (see [[guide/approvals-and-safety#Terminal]]), which
already grants a shell to anyone signed in; with it off the form offers
HTTP and SSE only and the service refuses a stdio add or edit (`403`).
Turning a server on or off and removing it need no Terminal.

**In a Thread**, the actions menu (`…`) → **MCP servers…** shows each server
as that Thread's conversation sees it: Connected (**Show tools** lists its
tools, and the button then names their count), Failed (with the error and **Restart**), Needs
sign-in, Starting, or Off for this thread. The switch turns a server off or on
for this Thread only, until its configuration reloads, its conversation closes,
or the built-in GitHub server's setting changes. A change to Copilot's
user-wide MCP configuration, from Settings → MCP servers or the `copilot`
command, reaches open Threads as well: Copilot applies it to running
conversations itself. Other changes in Settings reach new Threads, and an open
Thread picks them up with **Apply current settings**, which reloads its
configuration while keeping the conversation open when the runtime supports
it. Prompt and tool changes apply on the next turn. Older runtimes close
and reopen instead. The action is refused while a turn, queued prompt,
subagent or background task is running, or another client holds the
conversation. A failed reload can have applied some changes; uam reports
the failure without closing or retrying it. Opening the dialog opens the Thread's
conversation if it was closed; nothing is sent to the agent.

**Signing in to a remote server.** A server that uses OAuth shows Needs
sign-in. **Sign in** asks Copilot for the provider's sign-in page and shows
a link to open it in a new tab. When the browser's host matches a configured
HTTPS `--public-origin` and the provider supports public callbacks, finish
in that tab and return to the Thread. The provider SDK handles discovery,
PKCE, code exchange, credential storage and connecting the server. UAM
accepts its callback only for that Thread's current conversation, for 10
minutes and once; closing or reopening the conversation invalidates it.
The dialog updates through live server status; use **Refresh** if needed.

Without a matching HTTPS public origin or provider callback support,
the existing loopback flow remains: the provider sends the browser to an
address on `127.0.0.1` or `localhost`, where Copilot waits on this host. On
the host's own desktop it finishes by itself. From another computer that
page does not load; copy the whole address from the address bar, paste it
into the dialog and choose **Finish sign-in**. UAM passes only the exact
port, path and `state` of that Thread/server's pending sign-in to the waiting
listener, for 10 minutes and once, without following redirects. A supported
public-callback failure is reported and does not start another login.
Copilot keeps the sign-in for later Threads and the `copilot` command. A
connected remote server offers **Sign in again**, which discards the kept
sign-in first. If the provider's legacy redirect is not a loopback address,
finish in that tab or run `copilot` on the host and use `/mcp`.
