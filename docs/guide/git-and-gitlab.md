---
id: guide/git-and-gitlab
kind: guide
summary: Git branches and worktrees, Changes panel, revert safety, No Git handling, and GitLab integration.
status: current
topics: [git, worktrees, changes, revert, gitlab]
covers:
  - internal/web/worktrees.go
  - internal/web/project_web.go
  - internal/web/gitlab_*.go
  - web/e2e/workspace-worktrees.spec.ts
  - web/e2e/workspace-changes*.spec.ts
  - web/e2e/workspace-revert-safety.spec.ts
  - web/e2e/workspace-git-*.spec.ts
  - web/e2e/workspace-gitlab.spec.ts
---

# Git and GitLab

Part of [[guide/index]].

## Branch link

An https address with `{branch}` where the branch name
goes (`https://github.com/org/repo/tree/{branch}`), with no user name or
password, at most 2,048 characters. UAM detects it once from the `origin`
remote when the Project is added, or the first time one of its Threads is
opened: `github.com` gets GitHub's `/tree/{branch}`, every other host
GitLab's `/-/tree/{branch}`, on the GitLab project's web address when
GitLab returns an https one (see [[#GitLab authentication and settings]]), else on the
remote's host. **Detect from git remote** in Edit project
fills the field again from `origin` without saving it
(`POST /api/projects/{id}/branch-link/detect`, which also returns `source`:
`gitlab` with the project's `gitlab_url`, or `remote`) and says under the
field whether the link was read from GitLab or built from the origin
remote; clearing the field turns
the link off, and it is not detected again. The Thread header then links
the Thread's branch on the web. A branch with no `origin/<branch>`
remote-tracking ref (not pushed yet) links origin's default branch
(`origin/HEAD`, else `main`) and says so; UAM reads this from local refs
when the Thread is opened, never from the network.

## Project web link

A Project carries the address of its page on the web (`web_url` in its
JSON) when UAM knows it: what its [[#Branch link]] holds before GitHub's
`/tree/{branch}` or GitLab's `/-/tree/{branch}`, else `https` on the host of
its `origin` remote, read from the local git configuration with the
Project's branch. It follows the branch link's rules (https, a host, no
user name or password), is never saved and never reads the network. A
Project with neither a link of that shape nor an `origin` remote UAM can
read has none.

The sidebar's Project filter list opens it: a Project with an address has
**Open on the web** beside its Routines and Edit buttons, with GitHub's
mark, or GitLab's when the host is one Settings → GitLab names or the
address tells, and it opens in a new tab. A Thread's actions menu has the
same link as **Open project on the web**. A Project without an address has
neither.

## Branches and worktrees

A new Thread runs in the Project's folder, on
its current branch, on a new branch or on another existing branch, or in a
new git worktree. The choice is made with the first message (`place` in
`POST /api/sessions`: `{"mode": "current" | "branch" | "switch" |
"worktree", "base": "<branch>", "branch": "<branch>", "remote": true,
"about": "<first message>"}`),
so an abandoned draft leaves nothing behind.
- **New branch** runs `git switch -c <prefix><name>` in the Project's
  folder (see the branch prefix below); changes not committed move along
  to it.
- **Switch** (`"mode": "switch"`) checks out an existing local branch
  in the Project's folder, or, with `"remote": true`, a remote branch
  (`origin/feat/x`) through a new local branch `feat/x` tracking it (an
  existing local branch is used only when it already tracks it).
- Every Thread in the Project's folder shares its working tree, so the
  folder switches branch only while every active Thread there (not the
  ones in their own worktree) has finished: none is working, starting,
  compacting, waiting for an answer or a permission, or has prompts
  queued, subagents or background tasks running. Otherwise the request is
  refused with 409 `branch_busy`, naming the Thread. Changed tracked files
  (untracked ones do not count) refuse a switch to an existing branch with
  409 `branch_dirty` ("4 files not committed"); a new branch is allowed.
  `GET /api/projects/{id}/branches` reports both: `busy` (`{id, name}`)
  and `uncommitted`. The branch menu follows them: while a Thread there
  has not finished it lists no branch and names the Thread; over changed
  files it lists only **New branch** and says how many files to commit.
- An option that cannot work is not shown. The service names them
  (`unavailable`) with the data the picker and Settings already read, and
  still refuses each one itself:
  - A Project (`unavailable` in its frame) names `branch` and `switch`
    (its folder's branch cannot change), `worktree` (no worktree can be
    made), `worktree_remote` (none can start from origin's copy) and
    `detect_link` (Edit project's **Detect from git remote**). A folder
    in no repository, a repository without a commit and a bare one name
    the first four, and the draft shows no place to choose. A Project
    folder that is not on `HEAD` (an untracked folder inside a
    repository) names `worktree`. Without an `origin`, or on a detached
    `HEAD`, there is no Local/Remote toggle. Without an `origin` address
    that gives a web link there is no **Detect from git remote**.
  - A branch (`unavailable` on its row of `/branches`) names `switch`
    and `worktree`. One checked out in another worktree names both; the
    folder's own branch names `worktree`; a remote branch whose name a
    local branch has names `worktree`, and `switch` too unless that local
    branch tracks it. Each menu lists only the branches it can use.
  - A listed worktree (`unavailable` on its row of `/api/worktrees`)
    names `remove` while Remove would be refused whatever you confirm:
    a Thread is working or opening there, a Terminal command runs there,
    it is not on its Thread's branch, git has it
    locked (`git worktree lock`), or git no longer reads it as a worktree
    (its repository moved or was deleted). The row then has no
    **Remove**.
  - What needs the network is not known beforehand and stays offered: a
    worktree from a remote that cannot be reached, or from a branch
    origin does not have, fails at the fetch. The answer says what to do
    ("Pick Local to start from main as it is here, or fix what git
    reports and send again") before git's reason, and the message stays
    in the composer. An existing branch that lacks the Project's folder
    is found only once it is checked out; the answer says to pick a
    branch that has the folder.
- A started Thread in the Project's folder switches it at once with
  `POST /api/sessions/{id}/git/branch` (`{"mode": "branch"}` or
  `{"mode": "switch", "branch": …, "remote": …}`), under the same rules,
  the Thread itself included; a Thread in its own worktree keeps its
  branch. A new branch made this way is named from the Thread's name or
  title.
- **New worktree** follows the Copilot CLI's own worktrees, whose
  worktree commands the SDK does not expose. Its branch menu offers
  **New branch from <current branch>** on top (the default), then the
  Local and Remote branches. New branch runs
  `git worktree add -b <branch>` from the Project's current branch; the
  **Local** / **Remote** toggle beside the branch menu (Local by default)
  starts from origin's copy of that branch instead, after
  `git fetch origin <branch>`; a failed fetch stops the create.
  `uam_create_task`'s `base` still starts the new branch from another
  branch. Picking an existing branch works on that branch: the place is
  `{"mode": "worktree", "branch": …}`, `git worktree add <path> <branch>`
  checks it out and commits land on it, with no new branch. A Remote
  row (`"remote": true`, `"origin/x"`) is fetched first and checked out
  with `git worktree add --track -b x <path> origin/x`; a local branch of
  that name is refused ("choose it under Local"). A branch checked out in
  another folder (as the Project's own branch is in the Project's folder)
  is refused with 409, naming that folder. The toggle hides while an
  existing branch is picked, and routines offer New branch only. uam never
  deletes or recreates such a branch: a failed create, settling,
  archiving and deleting remove only the worktree, auto-settle leaves it
  alone, and a reopen whose branch is gone fails saying so. Without a base, from the CLI's `worktreeBaseRef` setting
  (`defaultBranch`: the remote's default branch; otherwise the current
  `HEAD`). The worktree goes where the CLI puts its own: the owner's
  `worktreePathTemplate` (`{repoPath}`, `{repo}`, `{branch}`,
  `{branchSlug}`, leading `~`), else `<repository>/.worktrees/<branch slug>`
  inside the repository, in a folder that ignores itself so the
  repository's own status stays clean. The folder shares the branch's name:
  for a branch uam made, the branch slug is
  `uam-` and the branch name without a leading `uam/`, `/` made `-`, so
  `uam/fix-login` goes in `uam-fix-login` and `feat/fix-login` in
  `uam-feat-fix-login`, whatever the prefix. `worktreeBaseRef` is read from the repository's
  `.github/copilot/settings.local.json`, its `settings.json`, then the
  user's `settings.json` in `COPILOT_HOME`; `worktreePathTemplate` from
  the user's file only, so a repository cannot choose where it is checked
  out. For a Project in a folder of its repository, the Thread runs in the
  same folder of the worktree. Other Threads keep working in the Project's
  folder.
- Neither new branch tracks an upstream. uam names the branch itself,
  once, when it is made: `<prefix><name>`, the name lower-case letters,
  digits and hyphens. Nobody is asked to type one.
  - The name comes from the first message, which the browser sends with
    the place (`about`), unless the Thread was given a name (`name` in
    `POST /api/sessions`, `uam_create_task`, a routine's run).
  - A message's key words name it at once: its first four words, 32
    characters at most, that are no filler ("please", "the", "can you")
    and no part of a web address, never cut mid-word. `Add dark mode` is
    `uam/add-dark-mode`.
  - A given name keeps every key word that fits 48 characters and asks no
    model, so a routine's runs differ by their date and time
    (`uam/dependency-check-2026-12-10-09-00`). So does the name or title
    of a Thread that is branched, or whose folder gets a new branch.
  - A first message that holds more than its key words, or has no ASCII
    words, is named by the Utility model: one Utility call (**Branch
    name** in the Utility log) that waits at most 3 seconds. `can you
    look at why the nightly build is failing on arm64 and fix it` came
    back as `fix-arm64-nightly-build`. With Background AI off, a failed
    call, a reply that is no name or a late one, the key words name the
    branch (`uam/nightly-build-failing-arm64`), so a create never fails
    or waits longer for its name. Text that names nothing gets `thread-`
    and four hex digits.
  - A name a local or remote branch already has gets `-2` to `-9`, then
    four hex digits.
  - The name is final: a renamed Thread, a later title and a new prefix
    leave the branch and its folder as they are, and branches and
    worktrees made before keep their names.
- **The branch prefix** is `uam/` unless **Settings → Projects &
  worktrees → Branch prefix** (`branch_prefix` in `PATCH /api/settings`)
  sets another; **Edit project → Branch prefix** (`branch_prefix` in
  `PATCH /api/projects/{id}`) sets one for a Project's Threads, and empty
  there uses the global one. A prefix is empty (no prefix) or at most 40
  characters: segments of letters, digits, `.`, `_` and `-` joined by `/`,
  none starting with `.` or `-` or ending in `.lock`, with no `..`. One
  not ending in `/` or `-` gets a `/` (`feat` saves as `feat/`). A new
  prefix names only branches made afterwards; existing branches and their
  Threads keep their names. A prefix that git cannot use beside an existing
  branch (`feat/` while a branch `feat` exists) fails the create with
  git's reason.
- uam recognizes the branches it made by a record, not by their prefix:
  each branch it makes is recorded with its repository, and the record
  goes when uam deletes the branch, or when the hourly check finds it
  gone. A branch counts as uam's when it is recorded, or when its name
  starts with `uam/`, the namespace uam used before the prefix was a
  setting. Only such branches are removed when merged, settle their
  Threads by themselves, and list their worktrees here, so a branch of
  yours that shares the prefix is never taken for uam's. The agent's system message names the
  branch and its base (`uam place:`) and says to push with
  `git push -u origin HEAD` in a worktree, or `git push -u origin <branch>`
  on a branch in the shared Project folder, and open pull or merge requests
  into the base, so it never asks which branch to push. When a shared
  Project folder moves to a different branch, UAM clears the branch place
  of the Threads whose branch it left and tells every Thread in that folder
  the new branch (`uam place:`) before its next turn. A detached HEAD
  (or a branch git cannot read) clears no place, and while it lasts the
  Thread is told only that the folder is not on a branch and to check
  before committing, never a branch name. On an existing branch it says
  the owner chose that branch, to commit there, push it with
  `git push -u origin HEAD`, open requests into the default branch, and
  not switch branches.
- Everything of the Thread follows its folder: `@` references,
  file links and previews, images, Changes, GitLab pipeline monitoring, receipts, and the terminal opened from the Thread. A draft
  Thread's `@` list shows the chosen base branch's files
  (`GET /api/projects/{id}/files?base=<branch>`).
  `GET /api/projects/{id}/branches` lists the local and remote branches,
  most recently committed first.
- Branching a Thread in a worktree from a turn (Branch from here) makes a
  new worktree on a new branch for the branched Thread, at the source
  worktree's commit, with the source's uncommitted changes to tracked
  files and its untracked files that are not ignored, so the branch
  continues from what the conversation saw. Changes inside submodules or
  nested repositories cannot be carried: the branch is then refused,
  naming their paths. The source worktree is not changed. If the source's worktree
  was removed, the new one starts from the source's branch. If the copy
  fails, the new worktree and branch are removed and nothing is branched.
  Dismissing an unresolved branch request, or deleting its source Thread,
  removes its worktree too, unless a Thread uses it, it has changes or
  its `HEAD` is not on its branch,
  and its branch, unless the branch has commits since the fork.
- Settling, archiving or deleting a Thread removes its worktree with
  `git worktree remove`; the branch stays, so its commits do too, and the
  Thread still shows it. Deleting a Thread, which can never use its
  branch again, also deletes the branch uam made for it when git takes it
  as fully merged (`git branch -d`: every commit is in its upstream, or
  in the repository's `HEAD` when it has none), whether the worktree goes
  then or went when the Thread settled; a branch with a commit found
  nowhere else stays, and so does one you chose yourself. **Remove** in
  Settings does the same for a worktree no Thread has. A worktree with changed or untracked files is
  kept, and so is one another active Thread runs in. So is one holding
  git-ignored files or folders outside the ones an install, a build or a
  test run makes again (any path with a part named `node_modules`, `dist`,
  `build`, `bin`, `target`, `.venv`, `venv`, `__pycache__`, `.cache`,
  `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`, `.gradle`,
  `.next`, `.turbo`, `coverage`, `test-results`, `playwright-report` or
  `.DS_Store`): git would delete an ignored `.env` or `out/` with the
  worktree without asking. Ignored content inside the named folders is
  deleted with the worktree. A kept worktree is listed in Settings with
  those files counted as not committed. A worktree whose `HEAD` is not on
  the Thread's branch is kept too: a detached `HEAD` (a checked-out commit,
  a rebase stopped midway) or another branch. Commits made on a detached
  `HEAD` are on no branch and would go with the worktree; if git cannot
  say where `HEAD` is, the worktree stays. Using the Thread
  again (Reopen, then a message, or Run again) brings the worktree back
  from the branch. If it cannot be brought back, the conversation does not
  open: the message is rejected and the Thread fails with "could not
  restore this Thread's worktree" and the reason. A branch that is gone
  is not made again ("branch … is gone, and uam has no record of removing
  it"), since a new one would stand in for work that may not be merged;
  create the branch again and send the message again.
- A Thread whose branch has landed on the default branch settles itself
  and the branch uam made for it is removed with the worktree (see [[guide/threads#Settle, archive, and delete]]).
  Using that Thread again, or branching from it, starts the branch again
  from origin's default branch, which holds its work. UAM checks the
  Thread's record and the latest removal for that worktree in the removed
  list (the last 20) to confirm it removed the branch. The same hourly
  check removes the branch uam made for a Thread you settled, archived or
  deleted yourself, once its worktree is gone and the refs on disk prove
  its work is on origin's default branch; a branch without that proof, one
  checked out anywhere, and one an active Thread has are kept.
- A Project that is a folder inside its repository needs that folder on
  the base branch: a worktree without it is refused (409) and taken back.
- Worktrees earlier versions made in `~/.uam/worktrees` or the folder
  Settings named (`worktrees_dir` in `PATCH /api/settings`, still
  accepted) stay where they are and are still listed, removed on settling
  and removable here; new worktrees no longer go there.
- **Settings → Projects & worktrees** shows where new worktrees go (it is
  the Copilot CLI's rule above, so nothing there changes it), the disk
  holding the home folder (free space against a 10% line), every worktree
  uam made biggest first (from `git worktree list` of each Project's
  repository, on branches uam made, and the earlier `uam-…` folders; never a folder
  holding a Project or a Thread that is not in its own worktree, each
  listed once by the path its Thread knows)
  with its Thread,
  stage, what is not committed or not pushed (commits count as not pushed
  only in a repository with a remote), and **Remove**, and the last
  20 worktrees removed on settling (one recreated since is listed only
  with the others), each with its Thread and branch; "merged, branch
  removed" (`branch_removed`) marks one whose branch went too. Sizes are measured in the background.
  Remove takes a worktree with nothing uncommitted at once and asks first
  when changes would be lost. Even with `force`, Remove is refused while
  a Thread works there, Run again is opening there, or a Terminal command
  runs there. Without `force` the worktree must be on its Thread's branch.
- Below 10% free space the Worktrees page in the Settings rail and the
  Settings button carry a warning dot (`disk` in `GET /api/meta`).

## Changes

In a window at least 960px wide, choose **Expand changes** to see the file list and diff together. **Back to thread** or Escape returns to the conversation with the panel still open. Your selection, scroll position, viewed marks and comment draft stay in place. Press Escape again to close the panel.

The "Changes" button in the Thread header shows how many
files this Thread changed (the count on its sidebar row) and opens
Changes beside the conversation (a full-screen sheet on a narrow window):
the list of those files by folder, one row each. Press a file to open its
diff in the list's place; **Previous file** and **Next file** step through
the files in the list's order, and the arrow at the top left goes back to
the list, where you left it. Closed and opened again in the same
Thread, the list comes back at the scroll you left; a turn's
View changes opens that turn's first file instead. There is one list, with no
scopes to choose: the files this Thread's agent or its subagents edited
with an edit tool (create, write, edit or a patch; one that failed is
left out) and, for a Copilot Thread, the files its session tracking lists
(Copilot's record of the conversation's changes, shell writes included;
read again while the conversation is open and when a turn ends, else as
last read), compared with how they were when the Thread started, its
commits included. When some of those files are committed, **All**, **Not
committed** and **Committed** narrow the list, and the committed group
names the Thread's commits. The Thread's total (the summary's `diff`,
the row tip's `+N −M`) is that list's count: UAM recounts it a second
after the last of a burst of edits, so it is filled in without opening
Changes. A file this Thread edited shows everything that differs,
including changes something else made to it; a file changed back drops
out. A file only the session tracking lists is labelled **Session
tracking**: the conversation saw it change (a shell command, say), which
does not prove the Thread alone wrote it, so it offers no Revert. A file
that no commit holds is reverted, one change or whole, only when the Thread
created it (with its create tool or a patch that adds it): any other such
file may hold what you wrote, so Revert is refused and nothing is removed.
UAM records that for the path, so a file you write where the Thread once
created and then deleted one still counts as the Thread's.
Whole-file Revert is also refused when the file changed since the list was
read; refresh and look again. Revert in the file viewer asks first. Whole-file
Revert is refused when another non-archived Thread in the folder also edited
the file, or when uam cannot read in time (20 seconds for all of them) the
record of one whose edits it has not loaded since a restart (hunk revert
stays available). A branch of a Thread that has not run a turn of its own
holds only its source's edits and does not count. Without
session tracking, files written by shell commands are not attributed to
the Thread. Below the Thread's files, one line counts the folder's other
uncommitted changes, which no Thread is known to have made; press it to
list them, read-only. They never count toward Settle in a folder Threads
share. Until a Thread's history
has been read, edits from before it may be missing, and the panel says
so. Each row shows the file's status letter, its name under its folder's
line and its `+added −removed` lines, and the open file shows its whole
path; a file
renamed in the index (`git mv`) names the path it came from and counts
only the lines that changed, not a whole new file. Files that deserve a closer look carry
a short reason on their row: CI workflows, lockfiles, Dockerfiles,
migrations, deploy files, and sign-in, security or secrets code. A note
appears when the scope changes more than about 400 lines. Tick **Viewed**
on a file (in the list or above its diff) to mark it reviewed; the mark
clears and the row says "Changed since viewed" when the file changes
again. Select a diff line (or its line number) to add a comment; comments
collect at the bottom of the panel, and **Send N comments to the thread**
sends them as one message, at once to an idle Thread or after the running
turn. Viewed marks and unsent comments are kept in this browser per Thread
and survive a reload; a settled or archived Thread takes no comments. On a
wide window this panel can be
resized by dragging their inner edge (the handle also takes the arrow
keys; double-click resets); the width is kept per browser.
An open panel on the active, visible Thread refreshes its list
every five seconds and when the browser tab becomes visible again. The
previous diff remains visible while an update loads. Closing or hiding the
panel cancels its reads; manual Refresh remains available.

## No Git

When the project directory is not in a Git repository, or git
is not installed on the server, the Thread header shows a warning in place of
Changes and Files, and turns leave out the Changed chip that counts the
files their edit calls named. Once
a turn has finish evidence, the Changes button comes back beside the
warning to show it. Click the warning for the reason. It clears once the
directory becomes a repository, the next time the Project is re-read.
When git is installed, the warning offers "Set up git here", which runs
`git init` in the project folder (only when it is in no repository) and
brings Changes and Files back.

## GitLab authentication and settings

UAM talks to GitLab over direct HTTPS REST calls (`internal/web/gitlab_client.go`, `internal/web/gitlab_auth.go`) without requiring `glab` on `PATH`.

- **Per-host credential chain (`Settings → Accounts → GitLab`)**: choose `auto` (default) or pin one source per GitLab host:
  1. `pat` — a personal access token saved encrypted in `sessions.json`
  2. `env` — `GITLAB_TOKEN` or `GL_TOKEN` in the service environment
  3. `gcm` — Git Credential Manager
  4. `glab` — optional fallback reading credentials from an existing `glab` installation
  GitLab's own token prefixes (`glpat-`, `glptt-`, `gldt-`, `glrt-`, `glcbt-`) are sent as `PRIVATE-TOKEN`; OAuth tokens are sent as `Bearer`. Resolved tokens are cached for 50 minutes.
- **Check access**: verifies the configured host/project role, token scopes, and expiry directly against GitLab's token-info endpoints without mutating GitLab data or exposing raw tokens.
- **Pull and merge request instructions**: `Settings → Agent toolkit → Instructions → Commits & pull requests → Pull and merge requests` (`gitlab_mr_prompt`, max 4,000 chars) provides agent instructions for writing pull and merge request descriptions (see [[guide/copilot#Copilot configuration]]).
- **Project web addresses**: UAM resolves the project's canonical `web_url` from GitLab once per `origin` remote URL (validated as http/https ending with the remote's project path) so SSH remotes on alternate hosts or custom ports link accurately; otherwise links fall back to `https://<remote-host>/<project-path>`.

## GitLab links and pipelines

In a Thread whose folder has a GitLab `origin`:

- **Direct links in replies and outcome bars**: references to merge requests (`MR !2`, `!2`, `group/proj!2`), pipelines (`pipeline #91`), issues (`issue #14`), jobs (`job #501`), commits, and the project path render as direct links opening GitLab in a new tab. Outcome-bar chips link straight to GitLab (there is no GitLab side panel).
- **Thread header pipeline popover (`BranchGitLab`)**: when the Thread's branch has a merge request or pipeline (monitoring the Thread's tracked commit, or the branch's HEAD when no UAM commit is at HEAD), the Thread header displays a compact chip beside **Changes**. Merge request chips open GitLab directly; clicking the pipeline chip opens a popover listing jobs by stage, failure classifications (pattern-matched from job logs, with fallback to Copilot's Decision API for unrecognized failures, logged as **CI failure kind**), job log traces (`GET /api/sessions/{id}/gitlab/jobs/{job_id}/trace`), **Refresh** (`POST /api/sessions/{id}/gitlab/refresh`), and **Investigate** (`POST /api/sessions/{id}/gitlab/investigate`).
- **Automatic investigation**: when **Settings → Accounts → GitLab → Automatic investigation** is enabled, a failed pipeline automatically starts an investigation Thread unless every failed job failed due to runner/GitLab infrastructure (runner system failure, stuck/timeout, API/scheduler/data-integrity failure), which instead offers manual **Investigate**.
- **Failed pipelines sent back**: with **Settings → Accounts → GitHub Copilot → Pipelines and reviews → Send failed pipelines back to the Thread** on, the monitor also sends the Thread its failed pipeline (failed jobs and their log tails) as a uam turn, at most twice before your next message (see [[guide/agents-and-automation#Failed pipelines]]). Both switches can be on: the investigation Thread and the round are independent.
