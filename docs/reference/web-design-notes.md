---
id: reference/web-design-notes
kind: reference
summary: Index of architecture and design notes for features built on ADR 0004 (split into focused docs under docs/architecture/).
status: current
topics: [architecture, web, design-notes]
covers:
  - internal/web/
split_into:
  - docs/architecture/tasks-and-lifecycle.md
  - docs/architecture/turns-and-subagents.md
  - docs/architecture/safety-and-workspace.md
  - docs/architecture/composer-and-media.md
  - docs/architecture/settings-and-usage.md
---

# Web design notes

Design notes for the features built on [[adr/0004-web-interface]], organized by domain under `docs/architecture/` so each subsystem can be queried independently (`./scripts/docs get docs/reference/web-design-notes.md --section "<Section>"` resolves transparently across all split files):

| Domain | Doc | Sections covered |
|---|---|---|
| Tasks & lifecycle | [[architecture/tasks-and-lifecycle]] | Projects, Tasks, models, titles and subagents; Project badges; Task lifecycle; Task defaults for new Tasks; Importing previous sessions |
| Turns & subagents | [[architecture/turns-and-subagents]] | Steer and queue; Stop one subagent; Chat with an idle subagent; Tool calls, thinking and approvals in the turn |
| Safety & workspace | [[architecture/safety-and-workspace]] | Allow all and permission modes; Project branch; Listening beyond loopback; Browsing folders for a Project; Web terminal (opt-in) |
| Composer & media | [[architecture/composer-and-media]] | Slash commands and file references; Browser attachments; Diagrams in a sandboxed frame; Images from tools |
| Settings & usage | [[architecture/settings-and-usage]] | Settings; Usage and credits |
