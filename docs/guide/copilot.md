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
---

# Copilot, models and configuration

## GitHub Copilot sign-in

Open **Settings → Accounts → GitHub Copilot** to check the account and how
it signed in. The first sign-in links the whole server to one GitHub
account. This also affects the `copilot` command run as the service user.
Logging out of your browser leaves Copilot signed in.

- **Sign in with GitHub**. Close open Copilot conversations first, since
  device sign-in restarts Copilot. Follow the GitHub link, enter the code
  and approve Copilot CLI. Reopen Settings to recover a pending code or
  choose **Try again** after expiry. **On a host without a keychain, Copilot
  keeps the sign-in in its own config file, readable only by the service
  user.** UAM allows this without asking.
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

**A revoked or expired sign-in.** Copilot keeps reporting a sign-in after
GitHub revoked it, for example after you revoke Copilot CLI's access on
GitHub. UAM checks it with GitHub each time you open this section or choose
**Check again**, and after a turn fails. When GitHub refuses it, the
section says **GitHub rejects the sign-in**, marks **GitHub Copilot** in
the Settings menu, and threads cannot start until you choose **Sign in
again**. The check costs no AI credits.

If another account signs in outside UAM, the mismatch can block work.
Restore the linked account, or choose **Unlink** to switch accounts
deliberately. This signs out a stored login and lets the next account
link. An active environment token or `gh` login can immediately link again.

While signed out you can still use [[#Custom models (bring your own model)|custom models]].
Assisted permissions and decisions that need a Copilot model are unavailable.

**Updates and stalled requests.** Check the installed and running CLI
versions here. UAM looks for a newer release only when you open this section
or choose **Check again**, and never updates the CLI by itself. If UAM can't
install an update, use the original installation method or upgrade UAM if it
reports an incompatibility. The Settings icon shows a dot only when the
installed CLI is older than the oldest release this UAM runs. An installed
update, from here or outside UAM, waits for busy conversations to finish
before switching versions.

If requests stop getting answers, **Restart Copilot runtime** forces new
connections. Check the affected Threads before confirming. It stops working
and waiting Threads across the server. Review what each already did before
sending its message again. Idle Threads reopen on next use.

## Models

Choose from the account's available models in the composer between turns.
**Fusion** lets Copilot choose. After a subscription change, allow a few
minutes for the list to refresh. Set a starting choice across Projects in
**Settings → Threads → New threads**.

## Model visibility

Use **Settings → Models & AI → Models** to hide models from pickers.
Existing Threads keep their selections and can still run hidden models.
The top of the model menu then says **You hid this model** and opens that
page. If you hide the default model of **Settings → Threads → New
threads**, new Threads start on Fusion, or on the first model shown, until
you show it again or pick another default. The New threads page says so
and offers both. New models appear automatically. Hiding a model doesn't
prevent spending on it.

## Effort

Open the model menu. The track under the list has a stop for each effort
level that the chosen model supports, from faster to more thorough. Press
a stop, or use the arrow keys and Enter. **Default** takes your choice
back and leaves the level to Copilot. A level your plan does not have is
off, with the reason under the track. Fusion offers its own levels subject to plan
and policy, and its cost depends on the models it selects. Check the
[[guide/usage-and-budgets#Usage and credits|per-request estimate]] before
switching. Changes made during a turn travel with the draft and take effect
when its queued turn starts.

## Context size

Under the effort, choose a larger prompt window where the model supports
one. Long context can cost more. Changes take effect between turns. Switching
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

## Copilot configuration

Review a Project's configuration before running it. Copilot reads the
host user's settings and the working folder's agents, skills, instructions
and hooks. **Hooks can run commands without asking for approval.** Check
`.github/hooks/` in particular.

UAM doesn't edit these files. Change them with Copilot or an editor on
the service host, then reopen the Thread to pick up the change.

**Settings → Threads → Commits & pull requests** applies across
all Projects, including subagents. Set commit and PR guidance here.
**Co-author** defaults off. Enable it with a name to specify the trailer,
or leave the name blank for Copilot to choose. Reopen the Thread to use
changed instructions.

## Copilot notices

Look in the conversation for sign-in, model and tool warnings and suggested
fixes. For a subagent, open its own transcript. Notices remain in history,
so check current status before acting on an old warning.

## Custom models (bring your own model)

Under **Settings → Models & AI → Custom providers**, add an
OpenAI-compatible or System One endpoint. The endpoint handles your
prompts and charges for usage separately from Copilot. UAM contacts the
endpoint from the service host, which can reach loopback or private
addresses unavailable to your browser. Verify the address before choosing
**Load models**. That step already sends the key to the endpoint.

1. Give the provider a name and base URL. All its models share that
   address and key.
2. Enter an **API key** to store it encrypted on the server, or choose
   **Environment variable** and enter only the name, starting with
   `UAM_BYOM_`. Set its value in the service environment and restart UAM.
   Commands that agents run don't get these variables.
3. Set **Chat API** to **Chat Completions** or **Responses**. UAM uses
   the same chat API for every chat model on this provider.
4. Choose **Load models**, select the models to keep, or enter an unlisted
   model ID manually. Enable vision only for models that accept images.
   Choose **Chat**, **Chat and decision** or **Decision only**. Only chat
   models appear in the composer.
5. Under each chat model, expand **Reasoning effort** and select the levels
   the model accepts. Leave them unchecked to keep the provider default.
   After saving, choose a level in the composer's model menu or in
   **Settings → Threads → New threads**. **None** requests no reasoning and is
   available only with Responses. These levels apply to chat turns.

When you switch back to **Default** on a Responses model, Copilot CLI
1.0.129 sends an empty `reasoning.effort` string. If your endpoint rejects
that value, choose an explicit level it supports.

If the service can't read its encryption key (`byom.key`), re-enter the
affected keys. For a missing environment key, fix the service environment
and restart, or switch models. Send the next message to reopen the Thread.
Removing a model selected for Utility work clears that choice.

## Decision model

In **Settings → Models & AI → Background AI → Decision model**, choose the
account default, a listed Copilot decision model or a custom model. The
selected model receives project names for requested icon suggestions when
no local icon is found, CI details for failure classification and excerpts
of conversations for settle checks. UAM never sends icon files to the
model. Choose a provider you trust with that data.

Under **Custom providers**, choose **Decision only** or **Chat and decision**.
For a new decision role, **Decision API** defaults to **System One**.
UAM appends `/systemone` to the base URL. For example, a base URL ending
in `/v1` sends decisions to `/v1/systemone`. For a model that answers
through chat, choose the provider's Chat Completions or Responses API.
Existing models keep their saved routing. The chat API stays independent
of the decision API.

Use **Load models** or save the provider before testing a new connection.
**Test** sends one sample question to the selected decision API and checks
the probabilities and winning option. A failure never triggers a retry through
another API. The provider may charge
for this request. The test uses no conversation data. Save the provider,
then select the model under **Background AI**. Removing the model or changing
its endpoint resets the choice to the account default.

## MCP servers

Threads use the MCP servers in the service user's Copilot CLI
configuration. UAM doesn't add or edit servers. Configure them with
Copilot on the service host. A **Command** server runs as the UAM host user.

An agent sees the names of MCP tools, skills and UAM's less used tools, and
loads one when it needs it. Their descriptions stay out of every other
request. When a test, build or lint command prints more than 8 KiB, the
agent also gets its exit code, counts and first failures. Copilot's built-in
GitHub server starts off. Turn it on for one Thread as described below.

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
