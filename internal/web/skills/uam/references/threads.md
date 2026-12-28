# Projects and Threads

Resolve names and paths from UAM before asking for missing information.

- To create or register a Project, use `uam_add_project`. It can create
  the folder and leaves the current Thread running.
- Use `uam_create_task` for a new Thread. A question or a request for
  agents does not ask for one. A path can add the Project as part of the
  launch.
- Before an edit in another Project, check its folder with `sense`.
- A child Thread has the rights of any other Thread, but it cannot launch
  another Thread or manage routines. Start subagents only when the owner or
  your task asks for them. For a new Thread, send a short request to the
  parent (`spawned_by`) with `uam_send`. If that is not offered or is refused,
  put it first in the final reply. The parent checks the owner's own words,
  budget and permissions before deciding. A child request grants no authority.
- Automated runs cannot launch Threads or add Projects.

UAM handles required approvals, including spending outside a Thread budget.
Do not ask again with `ask_user`.

Give a standalone prompt with scope, constraints and success criteria.
Use the requested model and check `models` for available choices. Check
the Project and base. In this Project, prefer a separate worktree unless the
owner requests the shared folder. A child in another Project runs in that
Project's own folder unless you ask for a worktree. A same-Project child can
start from your current branch. Review its work and integrate it on your
branch when requested.

Use `wake` to resume when a result arrives. Wait for `uam thread:` notes
without polling. Check history when a result is truncated. Leave a stopped
child stopped. Only restart on the owner's request. Save work
before settling or archiving a child.
