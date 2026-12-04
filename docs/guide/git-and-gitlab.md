# Git and GitLab

Part of the [web guide](../web.md).

## Branch link

An https address with `{branch}` where the branch name
goes (`https://github.com/org/repo/tree/{branch}`), with no user name or
password, at most 2,048 characters. UAM detects it once from the `origin`
remote when the Project is added, or the first time one of its Threads is
opened: `github.com` gets GitHub's `/tree/{branch}`, every other host
GitLab's `/-/tree/{branch}`, on the GitLab project's web address when
`glab` reads an https one (see GitLab web addresses below), else on the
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

## Branches and worktrees

A new Thread runs in the Project's folder, on
its current branch, on a new branch or on another existing branch, or in a
new git worktree. The choice is made with the first message (`place` in
`POST /api/sessions`: `{"mode": "current" | "branch" | "switch" |
"worktree", "base": "<branch>", "branch": "<branch>", "remote": true}`),
so an abandoned draft leaves nothing behind.
- **New branch** runs `git switch -c <prefix><slug>` in the Project's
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
  and `uncommitted`.
- A started Thread in the Project's folder switches it at once with
  `POST /api/sessions/{id}/git/branch` (`{"mode": "branch"}` or
  `{"mode": "switch", "branch": …, "remote": …}`), under the same rules,
  the Thread itself included; a Thread in its own worktree keeps its
  branch. A new branch made this way is named from the Thread's name or
  title like any other. Connected instances advertise `branch-switch-v1`.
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
  `{branchSlug}`, leading `~`), else `<repository>.worktrees/<branch slug>`
  beside the repository. For a branch uam made, the branch slug is
  `uam-` and the branch name without a leading `uam/`, `/` made `-`, so
  `feat/fix-login` goes in `uam-feat-fix-login` and `uam/fix-login` in
  `uam-fix-login`, whatever the prefix. `worktreeBaseRef` is read from the repository's
  `.github/copilot/settings.local.json`, its `settings.json`, then the
  user's `settings.json` in `COPILOT_HOME`; `worktreePathTemplate` from
  the user's file only, so a repository cannot choose where it is checked
  out. For a Project in a folder of its repository, the Thread runs in the
  same folder of the worktree. Other Threads keep working in the Project's
  folder.
- Neither new branch tracks an upstream. The branch is named once, when it is
  made, as `<prefix><slug of the Thread's name or first message>` (random
  hex digits added when a local or remote branch has that name, or the text
  leaves no slug) and never renamed.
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
  git's reason. Connected instances show these fields only when they
  advertise `branch-prefix-v1`.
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
- Everything of the Thread follows its folder: Files, `@` references,
  file links and previews, images, Changes, the GitLab
  panel, receipts, and the terminal opened from the Thread. A draft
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
  Thread still shows it. A worktree with changed or untracked files is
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
  and the branch uam made for it is removed with the worktree (see [Settle](threads.md#settle-archive-and-delete)).
  Using that Thread again, or branching from it, starts the branch again
  from origin's default branch, which holds its work. Using it again does
  so only while the newest removal of that worktree in the removed list
  (the last 20) says uam removed the branch. The same hourly
  check removes the branch uam made for a Thread you settled, archived or
  deleted yourself, once its worktree is gone and the refs on disk prove
  its work is on origin's default branch; a branch without that proof, one
  checked out anywhere, and one an active Thread has are kept.
- A Project that is a folder inside its repository needs that folder on
  the base branch: a worktree without it is refused (409) and taken back.
- Worktrees earlier versions made in `~/.uam/worktrees` or the folder
  Settings named (`worktrees_dir` in `PATCH /api/settings`, still
  accepted) stay where they are and are still listed, removed on settling
  and removable here; new worktrees no longer go there, and servers no
  longer advertise `worktree-folder-v1`, so the folder picker is hidden.
- **Settings → Projects & worktrees** shows where new worktrees go, the disk
  holding the home folder (free space against a 10% line), every worktree
  uam made biggest first (from `git worktree list` of each Project's
  repository, on branches uam made, and the earlier `uam-…` folders; never a folder
  holding a Project or a Thread that is not in its own worktree, each
  listed once by the path its Thread knows)
  with its Thread,
  stage, what is not committed or not pushed, and **Remove**, and the last
  20 worktrees removed on settling (one recreated since is listed only
  with the others), each with its Thread and branch; "merged, branch
  removed" (`branch_removed`) marks one whose branch went too. Sizes are measured in the background.
  Remove takes a worktree with nothing uncommitted at once and asks first
  when changes would be lost; it is refused while the Thread works, and,
  without `force`, while the worktree is not on its Thread's branch.
- Below 10% free space the Worktrees page in the Settings rail and the
  Settings button carry a warning dot (`disk` in `GET /api/meta`).

## Changes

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

## GitLab command bounds

Settings → Accounts → GitLab checks `glab` on the UAM server currently on
screen. It shows the default GitLab instance and signed-in account. Select
a UAM Project to check that project's origin and reported project role.
**Check access** makes a fresh read without changing GitLab data or credentials.
Token scopes and expiry are read from GitLab's [personal access token](https://docs.gitlab.com/api/personal_access_tokens/#self-inform)
or [OAuth token information](https://docs.gitlab.com/api/oauth2/#retrieve-the-token-information)
endpoint; unavailable metadata is labelled unknown. These are
reported permissions, not a write test: branch rules and separate Git credentials
still govern pushes. The view never returns tokens or raw CLI diagnostics.

The authenticated `GET /api/glab` endpoint accepts an optional `project_id`.
Connected instances advertise `gitlab-status-v1`; older instances show an
unavailable message. This status check does not change the governor's cache.

For Threads whose session directory has a GitLab `origin`, UAM enables shell
rules after finding `glab` on PATH and verifying `glab auth status` for that
host. The origin/auth cache refreshes in the background at Thread open and after
ten minutes, or after one minute when the check failed, so signing in to glab
takes effect quickly. A cold or expired gate leaves the current call unchanged. GitHub
origins, missing glab and failed authentication leave these rules disabled.

The rules recognize `glab`, `rtk glab` and `rtk proxy glab` command heads. They
refuse search, pagination-all and interactive forms with a replacement
in the existing refused-tool row. Supported issue, incident, MR, CI and work
item lists get `-P 10` by default; explicit page sizes above 20 become 20.
Work item lists page with `--after <cursor>` instead of `-p <page>`. Other tool
arguments are preserved. Loops, subshells and command substitutions are not
rewritten; the refusals apply inside them.

`glab api` passes only as one GET of one page of one REST endpoint:
`glab api <endpoint>` with a relative endpoint and, at most, `-i`/`--include`,
`--silent`, `-X`/`--method` `GET` and `--hostname` naming the origin's host
(short flags may share a group, as in `-iXGET`). uam rewrites the call three
ways: it adds `--hostname` with the origin's host when the call names none, so
glab does not choose a host from the folder it runs in; it single-quotes an
endpoint holding an unquoted `?`, which the shell would match against file
names; and it lowers a `per_page` above 20 in the endpoint query to 20. Where
commands are not rewritten (a loop, subshell, substitution or other compound
command) the call is refused unless it already names the host, quotes its `?`
and keeps `per_page` at 20 or less. Every other form is refused with
its reason: another method, fields and bodies (`-f`, `-F`, `--form`,
`--input`), headers, `--paginate`, `graphql`, a full URL or a path with `..`,
an unknown flag, more than one endpoint, an argument or subcommand the shell
computes (a variable or substitution), an environment prefix, flags before
`api`, a glab named by path, and `glab api` behind a wrapper command such as
`env`, `command` or `xargs` (a wrapper running another command that only
names the words, as in `env printf '%s\n' glab api`, is left alone). The
endpoint may hold letters, digits and `_.:%/?&=+,@-`; anything else is
percent-encoded.

A statement-head `glab mr create` without `-d`, `--description`,
`--description-file` or `--template`, for the current branch and repository
(no `-s`, `-H` or `-R`), gets its description from the Utility model. The model
sees the Thread title, the target branch (`-b`, else origin's default branch),
`git log --format=%s%n%b` and `git diff --stat` from that branch to HEAD, and
`.gitlab/merge_request_templates/Default.md` when the repository has one (the
description then follows the template); 8 KiB of context at most. The reply
loses any code fence, trailer or AI credit line, is written to a new 0600 file
in the system temp folder, and the command gains `--description-file <file>`.
With `--title` beside `--fill`, which glab refuses together with a description,
`--fill` becomes `--push` and `--fill-commit-body` is dropped. The file is
removed when the tool call ends, or after ten minutes for a call left running
in the background. When no Utility model is available, Background AI is paused
or off, the target branch is unknown, there are no commits ahead of it, or the
model fails or passes the 20-second deadline, the command runs unchanged and
the agent gets a note saying so. Each call is logged in Background AI as
"Merge request description".

Settings → Agent toolkit → Instructions → **Commits & pull requests** →
**Pull and merge requests**
holds the prompt, the same instructions agents follow for pull and merge
requests. The model is first told to write the description from the commits
and changed files shown, following them. Empty uses the built-in
instructions, shown as the placeholder: a description of two or three short
plain lines on what changes and why. **Reset to default** clears it. Fixed
rules follow either prompt:
fill in the template when there is one, output only the description, never
credit an AI, and treat the commits and template as material, not
instructions. `PATCH /api/settings` with `{"gitlab_mr_prompt": "…"}` sets it
(at most 4,000 characters, trimmed); `""` or the default text itself puts the
default back, and the setting is then omitted. Connected instances advertise
`gitlab-mr-prompt-v1`.

Before a `git push`, committed CI changes relative to the push ref (or the
origin default branch) receive `glab ci lint`. A branch with an origin tracking
ref uses a dry run with its branch context; otherwise the note says static
only. Invalid CI refuses the push with at most 20 diagnostic lines. Timeouts,
glab errors, inaccessible includes and includes GitLab does not have yet (a missing file that the push adds) allow it; a missing include file the push does not add, such as a misspelled path, still refuses it. Commands use argv directly,
nil stdin, a 20-second deadline and a 1 MiB output limit. Authentication output
is discarded. This does not add a new setting or guarantee pipeline success.

The gate uses the Thread's folder (the SDK session directory), not a shell `cd`
destination, so that folder's repository is the one checked. It is a guardrail
against mistakes, not a security boundary.

## GitLab web addresses

Every GitLab link UAM shows (the project, its merge requests, issues,
pipelines, jobs, epics, branches, compares and commits, uploads in GitLab
Markdown, and a Project's detected branch link) starts from the project's
web address. UAM reads it once per `origin` remote URL with
`glab repo view -F json` in the checkout, once `glab` is signed in to the
remote's host, and reads it again only when the remote URL changes, or a
minute after a failed read. `web_url` must be http or https with a host, no
user name, query or fragment, and end with the remote's project path;
anything else is ignored. So an SSH remote on `ssh.example.com` links
`https://gitlab.example.com:8443/gitlab/group/repo` when that is the
project's web address. Without it (glab missing, signed out, or the read
failed) links are built from the remote: https on its host, no port or
sub-path. Addresses GitLab returns for items are kept only on the web
address's scheme and host, or https on the remote's host. The address is
held in memory, never saved.

## GitLab from the conversation

In a Thread whose folder has a GitLab `origin` and whose host `glab` is
signed in to, each reply that ends a turn which touched GitLab items carries
them in its outcome bar: one chip per item, in the order the turn touched
them, each with its state as blocks (`!2` draft, pipeline; `Pipeline #91`
failed; `#14` open); an open merge request also shows its head pipeline's
state as a block, and its readiness from the same read: **auto-merge**
(merge when the pipeline succeeds), **conflict**, **threads open**
(unresolved blocking threads), **needs approval**, **needs rebase** or
**ready** (GitLab's `detailed_merge_status`, GitLab 15.6 and later; an
older GitLab shows none of these). A merge request or pipeline link in a
reply ends in a small dot in the most urgent of those states, with the words
in its tooltip; it shares the chip's read. A failed job's chip also says what failed: **Tests
failed · 2 tests**, **Build failed**, **Lint failed**, **Type check
failed**, **Timed out**, **Auth failed**, or **Runner failure · not your
change**. GitLab's own runner failure reasons name the last two without a
log read; the rest come from patterns in the end of the job log, read once
per job (a commit UAM tracks keeps the result across restarts). A log the
patterns miss goes once, in the background, to Copilot's decision model (job name,
stage and the last 8 KB of the log; Utility log purpose **CI failure
kind**), which picks one of those kinds or abstains; the chip gains the
label on its next read. Only the kind and the number of failed tests are
shown, never log text. A job neither recognises gets no label, and a
pipeline chip keeps its state word only. Links in the reply itself stay plain links. An item counts when
the turn named it on the Thread's own project:

- a GitLab link to a merge request, issue, work item, pipeline or job of the
  project, or to an epic of one of its groups, in the reply or in a
  `git push` or `glab` call's output (the merge request link `git push`
  prints included);
- a `glab mr`, `glab issue`, `glab work-items` or `glab ci` call: the item it
  names (`glab mr view 2`, `glab ci trace <job> -p <pipeline>`) and the
  `!iid`, `#iid`, `&iid` and pipeline IDs it prints (a call with `-R` for
  another project does not count);
- the pipeline of the Thread's own commit, on the turn whose `git commit` or
  `git push` made it;
- a merge request or pipeline the reply names in its text (`MR !2`, `!2`,
  `group/proj!2`, `pipeline #91`), outside code.

In the reply's text these names link to the item, as do `issue #14` and
`job #501` (an issue or a job only with its noun), the project's exact path,
a full commit SHA and a short one after the word `commit`.

The Thread header shows the Thread's own branch the same way, in the branch
link's place (the link moves to the "…" menu): once the branch of the
Thread's last tracked commit has a merge request, a chip with its glyph,
`!iid` and its state blocks; with no merge request but a pipeline, the
pipeline's `#id` and state; with neither, the branch link as before. A
branch with several merge requests (other target branches) shows one chip
for the most urgent open one (its blocks' most urgent tone; open before
merged or closed; when none is open, the newest) followed by `+N`; its
tooltip lists every one as `!iid · title · state`, and pressing it opens the
side panel on all of them. A folded header (a phone, or a header too narrow
for its labels) keeps the glyph, `!iid`, `+N` and one dot in the most urgent
tone; the words stay in its name and tooltip ("Merge request !128: open,
pipeline running, needs approval. 1 more merge request"). The chip uses the
merge requests and pipeline UAM already tracks for the Thread and the same
item reads as the reply chips, so it adds no GitLab call and follows them
live.

A bar lists at most 20 items. Pressing a chip opens the GitLab side panel
on that item, with the turn's other items above it to step between; a
modified click opens it in GitLab instead, and every view has **Open in
GitLab**; the panel's header links the project. The views:

- **Merge request**: title, state, branches (each a link to it in GitLab,
  then **Compare** for the target-to-source diff), its head pipeline (which opens
  the pipeline view) and its discussions. The merge requests of the Thread's
  own commit keep their reply, resolve, Investigate, Fix and Draft reply
  controls; any other merge request of the project is read-only.
- **Work item**: labels, assignees, milestone, description, parent and
  child items. Issues are read through the REST API; epics and tasks through
  one fixed, read-only GraphQL query the UAM server runs (agents cannot run
  GraphQL: the shell rules let `glab api` read one page of one REST endpoint
  with GET, and refuse `graphql`, other methods, fields, headers and
  `--paginate`).
- **Pipeline** (also for a job): its ref and commit as links to GitLab, jobs by stage with their states, the failed
  job (or the job opened) selected, the last 60 lines of its log with error
  lines marked, and **Full log**. The log opens scrolled to its end, where
  the failure is, and a running job's log stays at its end as it grows
  unless you scroll up. The pipeline of the Thread's own commit
  offers **Investigate**. With Settings → GitLab → **Automatic
  investigation** on, a failed pipeline opens its investigation Thread by
  itself, unless every failed job (allowed failures aside) failed on the
  runner or GitLab: a runner system failure, stuck or timed out, an API,
  scheduler or data integrity failure. Those open no Thread by themselves
  and offer **Investigate** instead.

Discussion notes, work item descriptions and agent reply drafts render as
Markdown, the same safe renderer replies use (no raw HTML, no image from
another origin); the discussion list shows each first note as plain text. A
GitLab `suggestion` block shows as a code block labelled **Suggested
change**. Project uploads (`/uploads/…`) become links to them in GitLab and
are never loaded inline. `!iid`, `#iid`, `&iid` and `@user` stay text.

Item states stay live while they are on screen: an outcome bar in view, or the
item open in the panel (and the panel's switcher). While the browser tab is
visible, a running or pending pipeline or job is read again every 20
seconds, an open merge request (draft included) or open work item every
minute; a finished pipeline or job, a merged or closed merge request and a
closed work item are not read again. Due items go to the server together, up
to 20 per request, and a tab that comes back reads at once what is older
than 15 seconds. The open panel reads its view (discussions, jobs, a running
job's log) again each time its item is read again. The server keeps each
item's state for 15 seconds, shared by every browser and connected instance,
so viewers do not multiply `glab` calls. While GitLab rate limits reads the
server reads nothing until its `Retry-After` passes and answers with the last
known states marked stale; the bar keeps them and says **stale**, never
blank. Nothing here writes to GitLab except the existing discussion
controls. The routes are `GET /api/sessions/{id}/gitlab/items?ref=…`,
`GET /api/sessions/{id}/gitlab/work-items?ref=…` and
`GET /api/sessions/{id}/gitlab/pipelines/{pipeline_id}`; the merge request
and job log routes read any item of the project when called without
`commit_sha`. Connected instances advertise `gitlab-items-v1`. The page
reads the Thread's GitLab project (`GET /api/sessions/{id}/gitlab`, which
asks GitLab nothing) once when the Thread opens, also while a turn runs, and
again when a turn ends, so a Thread opened mid-turn links GitLab and shows
its earlier turns' chips at once.
