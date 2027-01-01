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

Part of [[guide/index]].

UAM uses the GitHub Copilot CLI of the machine: its sign-in, its settings and its
MCP servers. This page tells how to sign in, choose a model, and add your own
models and tools.

## GitHub Copilot sign-in

One GitHub account works for all of UAM, and for the `copilot` command of the
same user. Signing out of UAM in your browser does not change it.

1. Open **Settings → Accounts → GitHub Copilot**. Close open conversations
   first, because the sign-in restarts Copilot.
2. Choose **Sign in with GitHub**. Enter the code on the GitHub page and approve
   Copilot CLI.

You can also sign in with a token. Make a fine-grained personal access token with
the **Copilot Requests** permission. Classic tokens do not work.

**On a machine without a keychain, Copilot keeps the sign-in in its own file,
readable only by your user.**

**Wrong account.** The page tells where the sign-in comes from.

| Source | How to change it |
|---|---|
| A sign-in that Copilot stored | **Use another token**, or **Sign out**. This also signs out the `copilot` command. |
| `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN` | Change the variable where UAM starts, then restart UAM. These win, in this order. |
| GitHub CLI | Use `gh` on the machine. |

UAM remembers the first account. If another account signs in, UAM can block the
work. To change the account on purpose, choose **Change account**. **Sign out** keeps UAM
on the old account. If a variable or `gh` still has the old account, UAM uses it again
at once.

**GitHub rejects the sign-in** means that you or GitHub ended it. Choose **Sign in
again**. UAM tests this when you open the page, when you choose **Check again**
and after a failed turn. The test costs no credits.

Without a sign-in, only [[#Custom models (bring your own model)|custom models]]
work. Assisted and Copilot's decision models do not.

**Update the CLI.** The page shows the version of the Copilot CLI and installs a
newer one. UAM never updates it by itself. The new version starts when no
conversation works. If the new version does not start, UAM puts the earlier one back.
If UAM cannot install it, use the way you installed it first.
The package source of a company can hold back a new version for some days. If npm
tells which version it can install, UAM offers that one. If not, UAM says that the
source does not give out the version yet. Your version stays in use: try again later.

**No answers.** **Restart runtime** makes new connections. **It stops all
Threads that work or wait.** Look at what they did before you send again.

## Models

Choose the model in the message box, between turns. **Fusion** is not one model:
Copilot chooses the models itself, and can use more than one in a turn. **Settings →
New threads** sets the model for new Threads.

## Model visibility

**Settings → Models** hides models from the menus, and from the agents: a
subagent does not run on a hidden model. If the default of its agent is hidden, it runs
on the model of the Thread. **That model can cost more** than a small one that you hid.

An open Thread follows a change from your next message. Its agent can still ask for a
model that you hid later. Copilot then takes the first visible one in the alphabet.

These uses stay:

- A Thread keeps a hidden model and can still spend with it, also in its subagents. Its
  model menu then says **You hid this model in Settings.**. **Manage** at the foot of the menu opens this page.
- A Thread on Fusion has no limit: Copilot chooses the models itself, also for the
  subagents.
- In **Assisted**, GPT-6 Luna reviews the approvals. If you hide it, a Thread in Assisted
  keeps it, also for its subagents.

If you hide the model of your new Threads, they start on Fusion, or on the first visible
model if Fusion is hidden too. The **New threads** page tells which one.

## Effort

The effort is how long a model thinks. A higher effort costs more. The
[[guide/usage-and-budgets#Usage and credits|estimate]] in the model menu helps you to
compare.

Open the model menu. Beside the list are the levels of the chosen model. **Default**
marks the one that Copilot uses if you choose none. If your plan does not have a level,
the menu tells why. On a phone, the levels are below the chosen model.

## Context size

Some models can read a longer conversation. Choose this under the effort in the model
menu. **Long context can cost more.** A change of the model sets the effort and the size
back to **Default** when the new model does not have them.

## Agent

A Project can have its own Copilot agents. For a new Thread, choose one in
**Default agent** below the message box. Later, choose one under **…** there
while the Thread is idle. The agent can limit the tools. If its file disappears, the
Thread cannot open: choose another agent or **Default**.

## Skills

**Edit project** decides which skills new Threads get. For one new Thread, use
**Default agent → Skills** below the message box before the first message. The agent loads a skill when it needs
it. The page under **…** shows which ones it loaded. This list does not protect
private data: if UAM cannot read the skills, an agent can get all of them.

## Copilot configuration

Copilot reads your user settings, and the agents, skills, instructions and hooks
of the Project. UAM does not edit them. Reopen a Thread after a change.

**Hooks can run commands without asking for approval.** Look in `.github/hooks/`
before you use a Project of somebody else.

**Settings → Git and pipelines → Texts** has your rules for commit
messages and pull requests, for all Projects. By default a commit message is one
line in the Conventional Commits pattern, and a pull request description explains
the problem, the result and the checks. **Co-author** adds a line for the AI
to commits. It is off by default.

## Copilot notices

Copilot's warnings about the sign-in, the model and tools are in the conversation.
They stay there, so look at the current state before you act on an old one.

## Custom models (bring your own model)

Use your own endpoint, for example Ollama or a company service. It must speak the
OpenAI API, or System One for decisions: a small API that picks one of the given
answers. **The endpoint gets your prompts, and its owner can charge you.** UAM calls it
from the server.

1. Open **Settings → Models** and choose **Add provider**.
2. Enter a name and the base URL.
3. Enter an **API key**. UAM stores it encrypted. Or choose **Environment
   variable** and enter a name that starts with `UAM_BYOM_`. Set the variable
   where UAM starts, then restart UAM. Agents do not get it.
4. Set **Chat API** to **Chat Completions** or **Responses**.
5. Check the address. Then choose **Load models**: this sends your key there.
   Select models, or choose **Add an ID**.
6. For each model, choose **Chat**, **Chat and decision** or **Decision only**.
   Turn on **Vision** only if it reads images. Under **Reasoning effort**, select
   the levels that it accepts.
7. Choose **Save provider**.

If UAM cannot read its key file `byom.key`, enter the API keys again. If a variable
is missing, set it and restart UAM.

If an endpoint refuses an empty `reasoning.effort`, choose an effort level in the
Thread. Copilot CLI 1.0.129 sends an empty one for **Default** with Responses.

## Decision model

UAM asks this model small questions: does a title still fit, is a Thread finished,
what failed in a GitLab pipeline, which icon fits a Project. Choose it in **Settings → Background AI → Decision model**.

**It gets parts of your conversations, CI logs and Project names.** Choose a
provider that may read them.

Your own model can do this too. Give it the role **Decision only** or **Chat and
decision** in the form of its provider. **Decision API** is **System One** by
default: UAM adds `/systemone` to the base URL. If your model answers in chat,
choose the chat API. **Test** sends one example question, which can cost money.
Save the provider, then choose the model under **Background AI**.

## MCP servers

Threads use the MCP servers of your Copilot CLI. UAM does not add or change them.
Add one with Copilot on the machine. A server that is a command runs as your user.

An agent sees the names of MCP tools, skills and UAM's less used tools, and
loads one when it needs it. Their descriptions stay out of every other
request. When a test, build or lint command prints more than 8 KiB, the
agent also gets its exit code, counts and first failures. Copilot's built-in
GitHub server starts off. Turn it on for one Thread as described below.

For one Thread, press **…** below its message box (or open **Agent and MCP servers** at
the foot of **Work** on a phone). While a question waits, choose **Agent and MCP servers**
in the **…** menu at the left of the row. What failed and what needs you stands first. The
servers of a closed conversation show after you choose **Open the conversation and show
them**, because that opens the conversation.

- The switch of a server turns it on or off for this Thread, until the
  configuration loads again or the conversation closes.
- **show tools** lists its tools. **Restart** helps a failed one.
- After you change the configuration, use **Apply current settings** while the
  Thread is idle.

**Needs sign-in.** Open the page of the provider and approve. From another
computer, the last page goes to `127.0.0.1` or `localhost` and does not load. This
is expected. Copy its whole address into the field and choose **Finish sign-in**.
The address is a secret, and it works once within ten minutes.

Copilot keeps the sign-in for all Threads and for the `copilot` command. **sign in
again** first removes it.
