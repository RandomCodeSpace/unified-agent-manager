# Web interface

`uam web` runs a small background service on the Linux host that lets a
browser start and follow GitHub Copilot conversations. The work
runs on Linux. Closing the browser, VS Code, or the SSH connection does not
stop it; when you reconnect, the page shows the current progress or the
finished result.

The web interface talks to Copilot through its structured API (the Copilot
SDK). Copilot is the only supported integration. The former UAM TUI and
terminal session harnesses have been removed; `uam` now prints help.
See [ADR 0004](adr/0004-web-interface.md) for the design.

## Guide

- [Getting started](guide/getting-started.md): requirements, starting the service, connecting, signing in, installing as an app
- [Copilot, models and configuration](guide/copilot.md): Copilot sign-in, models, effort, agents, skills, configuration, custom models, MCP servers
- [Projects and Threads](guide/threads.md): Projects, Threads, titles, the sidebar, states, settle, archive and delete, history
- [The conversation](guide/conversation.md): the composer, replies, files, commands, queueing, branch, rewind, edit, export, receipts
- [Approvals and safety](guide/approvals-and-safety.md): approvals and questions, Allow all, Assisted, Autopilot, the git guard, Terminal
- [Git and GitLab](guide/git-and-gitlab.md): branches and worktrees, Changes, GitLab
- [Agents and automation](guide/agents-and-automation.md): what agents do through UAM: started Threads, messages, subagents, charts, forms, cards, published pages, routines
- [Usage and budgets](guide/usage-and-budgets.md): context, compacting, credits, budgets, stats, Background AI, token usage and cost
- [Settings](guide/settings.md): the Settings view
- [Running the service](guide/running-the-service.md): notifications, reconnecting, stop, restart, listening beyond loopback, reverse proxy
- [Limitations](guide/limitations.md): what the web interface does not do

Commands are in the [web command reference](web-commands.md); agents, skills, hooks and
instructions are in [settings management](settings-management.md). The HTTP routes are in the
[HTTP API reference](reference/http-api.md).
