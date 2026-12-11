---
id: guide/settings
kind: guide
summary: Settings view navigation rail and options across Threads, Models & AI, Accounts, Agent toolkit, Replies (Output styles), Server, and This browser.
status: current
topics: [settings, preferences, output-styles, task-defaults, configuration]
covers:
  - internal/web/settings.go
  - internal/web/output_style.go
  - web/e2e/settings*.spec.ts
  - web/packages/ui/src/components/Settings.tsx
  - web/packages/ui/src/components/SettingsNav.tsx
  - web/packages/ui/src/components/OutputStyles.tsx
---

# Settings

Part of [[guide/index]].

The gear at the bottom of the sidebar opens the Settings view over the main pane (`#settings` in the address bar). The open Thread stays mounted beneath it: closing Settings with × or Esc restores the Thread where you left it.
Type in **Find a setting** at the top of the rail to find a page, control or option, including options you have not selected. Move with the arrow keys and press Enter, or click a result, to focus the control without changing its value. A warning or error dot on a page means something needs attention (such as Copilot signed out, a missing custom-provider key, Background AI paused, a Copilot CLI update, or a pending UAM restart).

Server-side settings are persisted in `sessions.json` via `GET /api/settings` and `PATCH /api/settings` (unknown keys or invalid values are refused with 400 and change nothing). Browser-only settings are stored in `localStorage`.

## Threads

- **New threads** (`task_defaults`): default provider, model, effort, context size (where supported), and permission mode (`Safe`, `Assisted`, or `Allow all`; Assisted falls back to Safe when unavailable — see [[guide/approvals-and-safety#Assisted]]) for every new Thread across all Projects. Also sets **Compact the conversation when its context reaches** (`compact_threshold`, 50%–90% in steps of 5, default 80%; applies to new Threads and existing Threads on next reopen; see [[guide/usage-and-budgets#Compacting]]).
- **Conversation**:
  - **Enter while a thread is running** (`send_default`): **Send now** (`steer`, default) or **After this turn** (`queue`).
  - **Suggest replies**: enables Utility-model reply suggestions in the empty composer (see [[guide/conversation#Suggested reply]]).
  - **Suggest settling** (`suggest_settle`, on by default): marks a Thread whose last turn looks finished as ready to settle (see [[guide/threads#Settle suggestion]]). Under it, **Check finished threads every** (`settle_check_minutes`: 5, 15, 30 or 60 minutes, default 15) sets how often finished Threads are checked.
  - **Retry failed turns** (`failure_retry`, off by default): continues a turn that failed on a rate limit after 30 s, 2 min and 5 min, or compacts a full context and continues once (see [[guide/conversation#Failure recovery]]).
  - **High risk → Autopilot**: off by default; enables Autopilot execution mode in Threads (see [[guide/approvals-and-safety#Autopilot is a high-risk setting, off by default]]).
  - **Report child Threads' checks and merge conflicts** (`handoff_evidence`, off by default): adds a finished child Thread's outcome line, failed and unverified checks, commits ahead, read-only merge check, and suggested merge order to the creator's end note (see [[guide/agents-and-automation#Threads started by an agent]]).
- **Projects & worktrees**: default project location for Add project, default global branch prefix (`branch_prefix`), and worktree disk usage/cleanup (see [[guide/git-and-gitlab#Branches and worktrees]]). **Check gate** (`check_gate`, off by default) runs a Project's check command after a turn that edited files and sends a failure back to the agent; while it is on, each Project shows its command and where it was found, with **Change** or **Set** to type one (empty goes back to the one found; see [[guide/conversation#Check gate]]).
- **Archived**: lists archived Threads newest first with **Unarchive** (restores as Finished without starting a turn) and **Delete** (see [[guide/threads#Settle, archive, and delete]]).

## Models & AI

- **Models**: hides or shows models in pickers (`hidden_models`; display preference only, keeping at least one model visible per provider; see [[guide/copilot#Model visibility]]), shows the **Decision API** model (used for CI failure classification), and hosts **Token costs** (custom pricing table; see [[guide/usage-and-budgets]]).
- **Background AI**: selects the **Utility model** (`title_model` per provider: Cheapest priced model by default, a specific model, or `none` to opt out), sets the daily call limit or **No daily limit**, and exposes the Background AI call log (see [[guide/usage-and-budgets#Background AI]]).
  - *Thread titling details*: runs on the first message only (45 s timeout, 2–6 words, max 60 chars / 7 words, one retry on invalid answer; image-only first prompts use images if supported, else wait for the first reply; falls back to the Thread's own model if no priced Utility model resolves).
- **Custom providers**: BYOM / OpenAI-compatible and Ollama endpoints routed through Copilot (see [[guide/copilot]]).

## Accounts

- **GitHub Copilot**: Copilot sign-in (device code or PAT), CLI updates, and **Restart Copilot runtime** (see [[guide/copilot#GitHub Copilot sign-in]]). Its **Pipelines and reviews** card holds **Send failed pipelines back to the Thread**, **Send review comments back to the Thread**, **Merge when green** and **Event triggers for routines**, each off by default (see [[guide/agents-and-automation#Failed pipelines]], [[guide/agents-and-automation#Review comments and merging]] and [[guide/agents-and-automation#Event routines]]).
- **GitLab**: per-host authentication (`auto`, saved encrypted PAT, `env`, `gcm`, `glab`), access check, and automatic pipeline investigation (see [[guide/git-and-gitlab]]).

## Agent toolkit

- **Agents, Skills, Hooks, Instructions**: manage native Copilot configuration files globally or per Project, plus UAM's **Commits & pull requests** instructions (see [[reference/settings-management]] and [[guide/copilot#Copilot configuration]]).
- **MCP servers**: configure global HTTP, SSE, and Command MCP servers, toggle built-in `github-mcp-server`, turn **Load tools and skills on demand** off to get Copilot's own tool and skill lists back, and turn **Let agents run tool programs**, **Give agents the repository tool**, **Summarise large check output** and **Load rarely used UAM tools on demand** on (see [[guide/copilot#MCP servers]]).

## Replies

- **Output styles** (`output_style`, `output_styles` in `internal/web/output_style.go`): named response-style instruction sets (up to 20 custom styles, 40-char name, 2,000-rune body, plus built-in styles such as **Simplified Technical English** and **Copilot** for the provider's default style). A Thread's output style is fixed when it starts: the Thread's choice, else its Project's style (set in Edit project), else the global default set here.

## Server

- **UAM and access**:
  - **UAM**: shows the running binary version and offers **Restart** when a newer binary is installed (see [[guide/running-the-service#Restart onto a new version]]).
  - **Access → Terminal** (`terminal`, off by default): enables the docked host command runner (see [[guide/approvals-and-safety#Terminal]]).
  - **Access → This browser → Log out**: revokes the current browser session on the server (see [[guide/getting-started#Sign in]]).
- **Session stats**: usage and activity statistics across Threads (see [[guide/usage-and-budgets]]).

## This browser

Stored in `localStorage` for this browser only:
- **Notifications**: browser push notifications when a Thread needs you or finishes (see [[guide/running-the-service#Notifications]]).
- **Theme**: `Light`, `Dark`, or `Match system` (default; see [[design/foundations#Theme]]).
- **Motion** defaults to **Minimal** on desktop. Only the live status mark moves, including when your OS requests reduced motion. It pauses during long browser tasks and resumes after one quiet second on browsers that report them. **Match system** follows your OS and is the touch default. **Always on** enables all effects. **Off** keeps everything still. See [[design/motion-accessibility-csp#Motion]].
