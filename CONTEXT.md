---
id: reference/terminology
kind: reference
summary: Core UAM domain terminology (Provider, Workspace, Project, Task, Active, Settled, Archived, Spawned Task, Routine).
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
| **Provider** | GitHub Copilot, the agent integration supported by UAM. Custom model endpoints still run through Copilot. |
| **Provider Conversation** | Conversation state owned by Copilot, with its own identifier and history. Removing a UAM Task does not delete this conversation. |
| **Workspace** | A working directory used by tasks. Tasks sharing a workspace may edit the same files; UAM does not create filesystem isolation. |
| **Project** | A named workspace that groups Tasks. It can be removed only when it has no Tasks or all its Tasks are Archived. Removal leaves the directory and provider conversations intact. |
| **Task** (*Thread* in the UI & guides) | A UAM record for a conversation in a Project (called **Thread** in the browser UI and `docs/guide/`, `Task` / `session` in Go/HTTP code). It has a model, a name, and lifecycle state, and can be created in UAM or imported from an existing Copilot conversation. |
| **Active** | A Task that can accept work. Its execution state may be idle, working, waiting for the user, or `completed` (**Finished** in the UI). |
| **Settled** | A Task marked complete by the user (or auto-settled). It is read-only and its conversation is closed. Reopening makes it active; the next prompt continues the same conversation. |
| **Archived** | A Task put away, read-only. Unarchive restores the same Task as **Finished** (`completed`, active lifecycle); Delete removes it. |
| **Imported Task** | A Task linked to an existing Copilot conversation. UAM checks whether another client holds that conversation before importing or sending work. |
| **Spawned Task** | A Task another Task's agent started with `uam_create_task` after the owner approved its launch card (`spawned_by`; cannot spawn further Tasks). Inherits Allow all while its creator stays in confirmed Allow all and is capped at 5 active per creator; see [[guide/agents-and-automation#Threads started by an agent]]. |
| **Routine** | Recurring work in a Project: on its schedule (daily, weekdays, every N hours or weekly, in the host's local time) it starts a Task with its prompt, in the Project's folder or, when the routine says so, in a new worktree made for that run. Its runs never overlap, are capped per day and in minutes, and record their outcome. A Task a run started records the routine (`routine_id`) and cannot start Tasks itself. |
| **Legacy terminal record** | Saved metadata from UAM's retired terminal support. It remains on disk but is not an active Task and has no terminal controls in current UAM. |

See [[guide/index]] for current behavior. Earlier terminal ADRs remain in git history as records of the retired interface.
