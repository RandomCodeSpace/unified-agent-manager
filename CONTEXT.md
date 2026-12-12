---
id: reference/terminology
kind: reference
summary: How UAM names work, conversations, lifecycle states and automation.
status: current
topics: [terminology, glossary, tasks, projects, routines]
covers:
  - internal/agentapi/
  - internal/store/
  - internal/web/
---

# UAM terminology

| Term | Meaning |
|---|---|
| **Provider** | GitHub Copilot. Custom models also run through Copilot. |
| **Provider conversation** | The history and identity Copilot owns. Removing a UAM record leaves the provider's copy intact. |
| **Workspace** | The directory where work runs. Threads using the same directory can edit the same files. |
| **Project** | A named workspace that groups Threads. |
| **Thread** | The UAM record for a conversation. Also called a Task in the service and a session in the HTTP API. |
| **Turn** | One period of agent work within a Thread. A Thread can have many turns. |
| **Active** | A Thread available for work, even when its last turn is Finished. |
| **Settled** | Read-only until reopened. |
| **Archived** | Put away and read-only. Unarchive restores the Thread as Finished. |
| **Imported Thread** | A Thread linked to an existing Copilot conversation. |
| **Child Thread** | A separate Thread started by an agent. A subagent works within a Thread instead. |
| **Routine** | Automation that starts work on a schedule or in response to an event. |

See [[guide/threads]] for lifecycle actions and [[guide/agents-and-automation]]
for how work moves between agents.
