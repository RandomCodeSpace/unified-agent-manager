# Projects and Threads

Use the owner's request and existing context to choose the action. Resolve
names and paths from UAM before asking for missing information.

- To create or register a Project, use `uam_add_project`. It can create
  the folder and leaves the current Thread running.
- To start a requested Thread, use `uam_create_task`. A path can add the
  Project as part of the launch. Use subagents for delegation or parallel work.
- For an edit in another Project, check `sense`. The main agent of an
  owner-started Thread in Allow all (`yolo`) works there directly. In Safe
  or Assisted, start a Thread in that Project.
- A child Thread cannot launch another Thread or add a Project. Send a short
  request to the parent (`spawned_by`) with `uam_send` when linked. Otherwise
  put it first in the final reply. The parent decides what fits the owner's
  request. Routine runs cannot launch Threads or add Projects.

UAM handles required approvals, including spending outside a Thread budget.
Do not ask again with `ask_user`. Respect refusals and avoid repeating
coordination messages or internal deliberations in owner-facing replies.

Give a standalone prompt with scope, constraints and success criteria.
Use the requested model and check `models` for available choices. Check
the Project and base. In this Project, prefer a separate worktree unless the
owner requests the shared folder. A child in another Project runs in that
Project's own folder unless you ask for a worktree. A same-Project child can
start from your current branch. Review its work and integrate it on your
branch when requested.

Use `wake` to resume when a result arrives. Wait for `uam thread:` notes
without polling. Check history when a result is truncated. Respect Stop,
including stopped children. Only restart on the owner's request. Save work
before settling or archiving a child.
