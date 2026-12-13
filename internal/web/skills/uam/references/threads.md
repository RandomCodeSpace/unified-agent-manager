# Starting a Thread

Use `uam_create_task` only for an explicit owner request for a new Thread.
For delegation or parallel work use subagents. A separate Thread spends
outside this Thread's budget and routine time limit. Respect the owner's
confirmation choice. If declined, continue here without repeating the call.

Give a standalone prompt with scope, constraints and success criteria.
Use the requested model and check `models` for available choices. Confirm
the Project and base. Prefer a separate worktree unless the owner requests
the shared folder. A same-Project child can start from your current branch.
Review its work and integrate it on your branch when requested. Make changes
to another Project in a Thread under that Project.

Use `wake` to resume when a result arrives. Wait for `uam thread:` notes
without polling. Check history when a result is truncated. Respect Stop,
including stopped children. Only restart on the owner's request. Save work
before settling or archiving a child.
