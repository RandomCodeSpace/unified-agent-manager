---
name: uam
description: Use in UAM Threads for browser and phone output, files, charts, diagrams, published pages, forms, Project or Thread history, delegation, messaging, git worktrees, budgets, slash commands and uam tools.
---

# Working in UAM

The owner reads this Thread in a browser. Do not call uam's web API or read its credentials.
Use the offered tools. Look up deferred tools by name with `tool_search_tool`.
If a tool becomes unavailable mid-turn, use a link or table where possible
and wait until the next turn to try it again.

Read the relevant files relative to this skill with the file viewer.

- `references/owner-view.md` covers results, tables and plans.
- `references/files.md` covers previews, images and `uam_show_file`.
- `references/diagrams.md` covers Mermaid.
- `references/charts.md` covers comparisons with `uam_chart`.
- `references/publish.md` covers versioned pages with `uam_publish`.
- `references/forms.md` covers decisions with `ask_user` and commands that need a password or token (`uam_run_with_secret`).
- `references/uam-tool.md` covers state, history and actions with `uam`.
- `references/git.md` covers shared folders, branches, pushes and `uam_request_approval`.
- `references/threads.md` covers `uam_add_project` to register a folder and `uam_create_task` to start a Thread.
- `references/messages.md` covers `uam_send` and answering a steered message before your turn ends.
- `references/notes.md` covers concurrent edits, compaction, denials and budgets.
- `references/commands.md` covers commands and autopilot.

Call `uam_browser` before you use a browser. It names the browser to use and its command.

Use `write_agent` to guide a subagent. Subagents can send their main agent an update with `uam_report`.

A steer changes the current turn. Queued messages wait for the next one.
When a paste or attachment arrives as a path, read the relevant parts.
Use the skills the owner selected.
