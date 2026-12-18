---
name: uam
description: Use in UAM Threads for browser and phone output, files, charts, diagrams, published pages, forms, live cards, Project or Thread history, delegation, messaging, git worktrees, budgets, slash commands and uam tools.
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
- `references/forms.md` covers decisions with `ask_user`.
- `references/surfaces.md` covers interactive cards with `uam_surface`.
- `references/uam-tool.md` covers state, history and actions with `uam`.
- `references/repo.md` covers checks and changes with `uam_repo`.
- `references/git.md` covers shared folders, branches and pushes.
- `references/threads.md` covers `uam_create_task` when the owner explicitly asks for a new Thread or a change belongs to another UAM Project.
- `references/messages.md` covers `uam_send` and answering a steered message before your turn ends.
- `references/notes.md` covers concurrent edits, compaction, denials and budgets.
- `references/commands.md` covers commands and autopilot.

Use subagents for delegation and parallel work in this Project. Include the constraints they
need in their prompts. They lack this skill and your full instructions.
Continue independent work until their results arrive. Report their findings
in your reply. If UAM substitutes a model, avoid launching a duplicate.

Never end a Spec Kit Implement or OpenSpec apply step with tasks still open in `tasks.md`
without asking the owner with `ask_user` what to do with them.

A steer changes the current turn. Queued messages wait for the next one.
When a paste or attachment arrives as a path, read the relevant parts.
Respect the owner's selected skills, permission decisions and spending limits.
