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

## GitHub Copilot sign-in

Open **Settings → GitHub Copilot** to check the account and how it signed
in. The first sign-in links the whole server to one GitHub account. This
also affects the `copilot` command run as the service user. Logging out of
your browser leaves Copilot signed in.

- **Sign in with GitHub**. Close open Copilot conversations first, since
  device sign-in restarts Copilot. Follow the GitHub link, enter the code
  and approve Copilot CLI. Reopen Settings to recover a pending code or
  choose **Try again** after expiry. **On a host without a keychain, UAM
  enables plaintext token storage in Copilot's settings.** If prompted for
  a second approval, continue only if storing the sign-in in a file on
  that host is acceptable.
- **Sign in with a token**. Use a fine-grained personal access token with
  **Copilot Requests** permission. Classic tokens won't work. Copilot
  checks and stores it. If storage fails, the sign-in lasts only until the
  service restarts. **Use another token** replaces the current sign-in.

**If the account is wrong**, check the source first. The service's
`COPILOT_GITHUB_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN` take precedence in
that order and disable sign-in changes here. Change or remove the variable
where UAM starts and restart the service. Manage a GitHub CLI sign-in with
`gh` on the host. **Sign out** removes a stored Copilot sign-in for both
UAM and the CLI, leaving the account link in place.

If another account signs in outside UAM, the mismatch can block work.
Restore the linked account, or choose **Unlink** to switch accounts
deliberately. This signs out a stored login and lets the next account
link. An active environment token or `gh` login can immediately link again.

While signed out you can still use [[#Custom models (bring your own model)|custom models]].
Assisted permissions and decisions that need a Copilot model are unavailable.

**Updates and stalled requests.** Check the installed and running CLI
versions here. If UAM can't install an update, use the original installation
method or upgrade UAM if it reports an incompatibility. An installed update
waits for busy conversations to finish before switching versions.

If requests stop getting answers, **Restart Copilot runtime** forces new
connections. Check the affected Threads before confirming. It stops working
and waiting Threads across the server. Review what each already did before
sending its message again. Idle Threads reopen on next use.

## Models

Choose from the account's available models in the composer between turns.
**Default** lets Copilot choose. After a subscription change, allow a few
minutes for the list to refresh. Set a starting choice across Projects in
**Settings → New threads**.

## Model visibility

Use **Settings → Models** to hide models from pickers. Existing Threads
and defaults keep their selections and can still run hidden models.
New models appear automatically. Hiding a model doesn't prevent spending
on it.

## Effort

Choose an explicit model to see supported effort levels. **Default**
leaves the level to Copilot. Fusion offers its own levels subject to plan
and policy, and its cost depends on the models it selects. Check the
[[guide/usage-and-budgets#Usage and credits|per-request estimate]] before
switching. Changes made during a turn travel with the draft and take effect
when its queued turn starts.

## Context size

Open the effort menu to choose a larger prompt window where supported.
Long context can cost more. Changes take effect between turns. Switching
models resets unsupported effort and size choices to **Default**.

## Agent

Under **Tools → Agent**, pick a Project agent for this Thread or return to
**Default**. Wait until turns, subagents and background work finish and
clear pending requests and queued prompts first.

The Thread keeps its model, effort and context size. The chosen agent can
restrict available tools, including UAM's. If an agent disappears, the
Thread can fail to reopen. Select another agent or **Default** to resume.

## Skills

Use **Edit project** to choose which skills to offer new Threads, or
override that list in **Tools → Skills** before your first message.
The selection stays with the Thread. UAM's built-in skills remain
available. If discovery fails, all skills may be offered, so don't use
this list to restrict access to sensitive material.

Agents can search for skills by purpose and load instructions when needed.
Check **Tools → Agent** to see which skills the agent and its subagents
actually loaded.

See [[reference/settings-management#Install skills with npx]] to add
skills from a trusted repository.

## Copilot configuration

Review a Project's configuration before running it. Copilot reads the
host user's settings and the working folder's agents, skills, instructions
and hooks. **Hooks can run commands without asking for approval.** Check
`.github/hooks/` in particular.

Use **Settings → Agent toolkit** to inspect or edit configuration in the
intended scope. Where AI drafting is available, it requires Terminal and
uses the [[guide/usage-and-budgets#Background AI|Utility model]]. Review
the suggested skills and editable draft before saving.

**Instructions → Commits & pull requests** applies across
all Projects, including subagents. Set commit and PR guidance here.
**Co-author** defaults off. Enable it with a name to specify the trailer,
or leave the name blank for Copilot to choose. Reopen the Thread to use
changed instructions.

## Copilot notices

Look in the conversation for sign-in, model and tool warnings and suggested
fixes. For a subagent, open its own transcript. Notices remain in history,
so check current status before acting on an old warning.

## Custom models (bring your own model)

Under **Settings → Custom providers**, add an OpenAI-compatible endpoint.
The endpoint handles your prompts and charges for usage separately from
Copilot. UAM contacts the endpoint from the service host, which can
reach loopback or private addresses unavailable to your browser.
Verify the address before choosing **Load models**. That step already
sends the key to the endpoint.

1. Give the provider a name and base URL. All its models share that
   address and key.
2. Enter an **API key** to store it encrypted on the server, or choose
   **Environment variable** and enter only the name, starting with
   `UAM_BYOM_`. Set its value in the service environment and restart UAM.
3. Choose **Load models**, select the models to keep, or enter an unlisted
   model ID manually. Enable vision only for models that accept images.
   Choose **Chat**, **Chat and decision** or **Decision only**. Only chat
   models appear in the composer.

If the service can't read its encryption key (`byom.key`), re-enter the
affected keys. For a missing environment key, fix the service environment
and restart, or switch models. Send the next message to reopen the Thread.
Removing a model selected for Utility work clears that choice.

## Decision model

In **Settings → Models → Decision model**, choose the account default,
a listed Copilot decision model or a custom model. The selected model
receives project names for icons, CI details for failure classification
and excerpts of conversations for settle checks. Choose a provider you
trust with that data.

For a custom model, select the endpoint API under **Custom providers**.
Choose a role that includes decisions. For a new endpoint, use **Load models**
or save the provider first. Press **Test** to send one
sample question through Chat Completions or Responses. It checks the
returned probabilities and the winning option. The provider may charge
for this request. The test uses no conversation data. Save the provider,
then select the model under **Models**. Removing the model or changing
its endpoint resets the choice to the account default.

## MCP servers

**Settings → MCP servers** manages extra tools shared with the service
user's Copilot CLI. Changes can reach open conversations. The built-in
GitHub server has a separate UAM-only switch, off by default.

- For **HTTP** or **SSE**, put credentials in headers. Anyone signed in
  can see the address. Leaving a stored header or environment value blank
  on edit keeps it.
- A **Command** server runs as the UAM host user. Adding or editing one
  requires **Terminal**, which also gives signed-in users shell access.
  Disabling or removing a server doesn't require Terminal.

**Load tools and skills on demand** saves context by letting agents search
before loading definitions. Choose **Always loaded** for a server whose
tools should accompany every request. This page also lets you enable
[[guide/agents-and-automation#Repository tool|repository access]], summaries
of large checks, and tool programs that call several tools in one step.
Each call still goes through permission checks.

For one Thread, open **… → MCP servers…**. Use **Show tools** to check
availability or **Restart** on a failed server. Per-Thread switches last
until configuration reloads or the conversation closes. Use **Apply current
settings** when idle with an empty queue to refresh for the next turn.
If reloading fails, check what applied before retrying.

For **Needs sign-in**, open the provider link and keep the conversation
open. Return after approval and **Refresh** if needed. From another device,
a redirect to `localhost` or `127.0.0.1` may fail to load. Copy the whole
redirect address into the sign-in dialog and choose **Finish sign-in**.
Keep that address private. It works once within ten minutes. Start again
if it expires or the conversation reopens. Copilot retains the sign-in
for other Threads and the CLI. **Sign in again** discards it first.
