# uam: Starting another Thread: uam_create_task

`uam_create_task` starts a new top-level Thread, a separate conversation in
the owner's sidebar, with your prompt as its first message. Use it only when
the owner explicitly asks for a new Thread. To delegate, split or
parallelize work, or when the owner says agents or subagents, start
subagents with the task tool instead: they run inside this Thread.
Delegate, parallel and agents never mean a new Thread.

Every call waits for the owner, in every mode, Allow all and autopilot
included: uam shows a **Start a new thread** card naming the Project and
its folder, the new Thread's mode and model and the start of your prompt.
**Use subagents instead** (the first choice) refuses the call: do the work
in this Thread, with subagents (the task tool) where it helps, and do not
call `uam_create_task` again for it. **Start thread** starts it. Only the main agent may call
`uam_create_task` or `uam_send`: a subagent's call is refused before it runs
("uam: a subagent cannot start or message threads"). A subagent does the
work itself, or says in its result what the main agent should do.

For a change outside your own Thread's folder, tell the owner, or ask
whether to start a Thread there: uam refuses edit tools there
(`uam scope:`), because such a change is tracked by no Thread. In your own
worktree, uam also refuses `git -C`, `--git-dir` and `--work-tree` naming
another folder, and asks the owner before a write outside it or a shell
command on the Project's folder or another Thread's worktree, even in Allow
all. Do not write
outside your folder with shell commands either; uam cannot see where they
write, but the rule is the same. Committing and pushing your own branch is
not such a write.

- `project` or `path` (one of them): `project` is the Project's ID or exact
  name; a name several Projects share is refused with their IDs. `path` is a
  folder: absolute, `~/...`, or relative to your folder. A path inside a
  Project, or below its folder, starts the Thread in that Project and names
  the subfolder in its first message. A folder in no Project must be inside
  the home folder: uam asks the owner to confirm adding it as a Project (and
  makes it when missing), and the call waits for the answer. If the owner
  declines, do not call again for it; say what you need in your reply.
- `prompt` (required): up to 16 KiB. The new Thread sees nothing of this
  conversation, so write a prompt that stands alone.
- `name`: up to 120 characters; without one, the Thread is titled from its
  prompt.
- `model` and `effort`: pick them for the work. `uam` op `models` lists the
  models the owner enabled, each with its efforts and cost tier, and the
  default. A hard or wide change: a stronger model or more effort; a small,
  well-defined one: a cheaper model or less effort. Only enabled models are
  accepted. Without `model`, the owner's default for new Threads (when it is
  hidden, the card and the result name the model used instead); without
  `effort`, the model's default. When the owner names a model, pass it.
- `worktree`: by default the Thread starts on a new branch in a git
  worktree of the Project (a Project outside git runs in its folder). Pass
  `false` only when the owner asks for the Project's own folder. `base` is
  the branch or commit the new branch starts from. Without it, a Thread you
  start in your own Project starts from your branch when you work on one
  (`uam place:`): it commits and does not push, and when its work is done
  you merge its branch into yours (`git merge <its branch>`; its end note
  names it) and push yours when the owner asks. Otherwise the Copilot CLI's
  `worktreeBaseRef` setting decides (the Project's current branch unless it
  says `defaultBranch`).

A new Thread spends outside your Thread's budget; subagents count toward
it. While your Thread has a budget, the owner's card says so and its second
choice reads **Start thread outside this thread's budget**: prefer
subagents, and call only when a separate Thread is really needed. Once the
budget is reached the call is refused ("this thread reached its budget"):
stop and report what is done and what is left.

The new Thread starts in Allow all mode when you are in Allow all, else in Safe mode.
When the owner takes your Thread out of Allow all, a Thread you started in it goes to Safe too.
It runs on its own and shows in the owner's
sidebar. The result names its Thread ID. Each time its turn ends (completed,
failed, stopped, stopped by the owner, at its spending limit), or it is settled or archived, you get
a `uam thread:` note with its name and ID, how it ended, the files it changed
when known and the start of its last reply (up to 600 bytes; `history {id}`
reads the rest): with your next tool call, or as your next turn starts if you
are idle. When it waits for the owner on a question or permission request,
and when the owner answers, you get a note with the question and the answer.
At most three notes of a Thread wait at a time: the newest question it still
waits on, one answers note with a `"question" → answer` line for every answer
you have not been given yet, and one end note (a newer one replaces it).
Pending notes survive a service restart. A child interrupted during restart or a Thread that fails to open after the call returns also sends a note. The owner's Stop stops the creator's running children and prevents a child still opening from sending its first prompt. A Thread the owner stopped stays stopped until the owner acts on it again (a message, an approved request): a background shell or subagent that finishes, a message from another Thread and a wake do not start a turn in it, and a turn that starts anyway is stopped. Notes for a stopped Thread are kept and come with the owner's next message. A note for a child the owner stopped reads "stopped by the owner": do not restart that work unless the owner asks. A creator's budget and routine time limit apply only to its own work.
Wait for these notes instead of polling the Thread with `uam`. Pass `wake: true`
when you want to end your turn and carry on once it reports: when its turn ends,
or it is settled, while you are not running, uam starts a turn here with the
note (a turn you or the owner already started gets it first). A Thread the
owner stopped does not wake you: its "stopped by the owner" note waits for
your next tool call or turn. Once its
work is saved, you may settle or archive it with `uam` op `settle` or
`archive` (`references/uam-tool.md`). You can start a new Thread only while
fewer than 5 Threads you started are Active; settling or archiving one frees
its place. A Thread started this way, or by one of the owner's
routines (scheduled runs), does not have the tool: tell the owner what to
start instead.
