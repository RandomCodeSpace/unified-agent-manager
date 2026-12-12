---
id: reference/web-design-notes
kind: reference
summary: Ownership and design decisions behind the web service.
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

[[adr/0004-web-interface]] explains why the service owns conversations
while the browser can disconnect. These notes cover decisions that cross
subsystem boundaries.

- [[architecture/tasks-and-lifecycle]] covers identity, persistence and recovery.
- [[architecture/turns-and-subagents]] covers delivery, cancellation and concurrent work.
- [[architecture/safety-and-workspace]] covers access to the host.
- [[architecture/composer-and-media]] covers commands, files and untrusted content.
- [[architecture/settings-and-usage]] covers shared preferences and accounting.
