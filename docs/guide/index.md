---
id: guide/index
kind: guide
summary: Entry point and topic map for the uam web user guide.
status: current
topics: [web, guide, overview]
covers:
  - cmd/uam/
  - internal/cli/web.go
---

# Web interface

`uam web` runs a small background service on the Linux host that lets a
browser start and follow GitHub Copilot conversations. The work
runs on Linux. Closing the browser, VS Code, or the SSH connection does not
stop it; when you reconnect, the page shows the current progress or the
finished result.

The web interface talks to Copilot through its structured API (the Copilot
SDK). Copilot is the only supported integration. The former UAM TUI and
terminal session harnesses have been removed; `uam` now prints help.
See [[adr/0004-web-interface]] for the design.

## Guide

- [[guide/getting-started]]: requirements, starting the service, connecting, signing in, installing as an app
- [[guide/copilot]]: Copilot sign-in, models, effort, agents, skills, configuration, custom models, MCP servers
- [[guide/threads]]: Projects, Threads, titles, the sidebar, states, settle, archive and delete, history
- [[guide/conversation]]: the composer, replies, files, commands, queueing, branch, rewind, edit, export, receipts
- [[guide/approvals-and-safety]]: approvals and questions, Allow all, Assisted, Autopilot, the git guard, Terminal
- [[guide/git-and-gitlab]]: branches and worktrees, Changes, GitLab
- [[guide/agents-and-automation]]: what agents do through UAM: started Threads, messages, subagents, charts, forms, cards, published pages, routines
- [[guide/usage-and-budgets]]: context, compacting, credits, budgets, stats, Background AI, token usage and cost
- [[guide/mind-map]]: a map of how you think from the messages you typed: runs, the inbox, rules
- [[guide/settings]]: the Settings view (including Output styles)
- [[guide/running-the-service]]: notifications, reconnecting, stop, restart, listening beyond loopback, reverse proxy
- [[guide/limitations]]: what the web interface does not do

Commands are in [[reference/web-commands]]; agents, skills, hooks and
instructions are in [[reference/settings-management]]. The HTTP routes are in
[[reference/http-api]].
