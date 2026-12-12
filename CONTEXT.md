---
id: reference/terminology
kind: reference
summary: How the browser, service and HTTP API name the same conversation.
status: current
topics: [terminology, glossary, tasks, projects, routines]
covers:
  - internal/agentapi/
  - internal/store/
  - internal/web/
---

# UAM terminology

A **Thread** in the browser is a **Task** in the service and a **session**
in the HTTP API. A **turn** is one period of work in that Thread.
A turn can finish while the Thread remains active.

See [[guide/threads]] for Projects and lifecycle actions, and
[[guide/agents-and-automation]] for child Threads, subagents and routines.
