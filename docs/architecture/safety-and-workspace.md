---
id: architecture/safety-and-workspace
kind: architecture
summary: Architecture notes for Allow all / Assisted permission modes, Project branch, listening beyond loopback, folder browsing, and opt-in web terminal.
status: current
topics: [architecture, permissions, allow-all, assisted, safety, git-branch, loopback, folders, terminal]
covers:
  - internal/web/mode.go
  - internal/web/auth.go
  - internal/web/projects.go
  - internal/web/command_runner.go
  - internal/web/dirs.go
  - internal/web/server.go
  - internal/adapter/copilot/sandbox.go
---

# Safety, networking, and workspace architecture

## Allow all and permission modes

- Date: 2026-09-24 (decided in #150, built in #152; extended with Assisted mode, git/edit-scope guards, and opt-in Autopilot)

The service never answers a user question automatically, and approves permission requests only according to the Task's permission mode (`safe`, `assisted`, or `yolo` — labelled **Allow all** in the UI).
Opt-in Autopilot execution mode (`internal/web/autopilot.go`) is separate from permission policy; see [[guide/approvals-and-safety#Execution mode]] and [[reference/web-commands#Autopilot and Stop]].

- **Mode.** Each Task has a mode, `safe` (the default), `assisted` (auto-approves routine requests while holding risky ones via `never_auto.go` / `git_guard.go` / `edit_scope.go`), or `yolo` (**Allow all**, which holds none), stored in the record's `mode` field. The store reads an unknown value as `safe`. The mode can change at any time, even while a turn runs.
- **Approvals.** On an Allow all (`yolo`) Task, the service answers each eligible permission request with the option the adapter marked `AllowOnce`, which allows that one request only. It never picks "allow for this session" or any other option. Requests from subagents arrive on the Task and are answered the same way.
- **Exceptions.** Questions always wait for the user. So does a permission
  request that has no `AllowOnce` option: Copilot leaves the mark off when its
  managed policy says a person must approve (`RequiresManagedApproval()`), or
  when the request is of a kind the SDK cannot read.
- **One answer.** The service claims the request exactly as a browser answer
  does, so the first answer wins. A browser answer that arrives while yolo
  answers is refused with 409, and yolo skips a request a browser is already
  answering. A claimed request does not count as pending, so the Task does not
  show "awaiting permission" while yolo answers it. If the provider call fails
  for another reason than the request being gone, the request goes back to the
  user.
- **Switching.** A change applies to requests raised afterwards. Switching to
  yolo also answers the permission requests pending at that moment: the user
  who turns yolo on has just said that every request may run, and leaving the
  one the turn is waiting on for a click would stop the Task anyway. Switching
  back to safe stops approving from the next request on; answers already sent
  stay sent.
- **Record.** An auto-approved request stays in the Task's interactions,
  `answered`, with the resolution `allowed (yolo)`, in the detail and on the
  event stream, so the transcript shows what ran without asking.

This does not use Copilot's `session.permissions.setMode(allow-all)`. That RPC
is experimental, it stores the permission state in the provider conversation,
where `copilot --resume` would inherit it.

### Provider contract additions

| Addition | Meaning |
|---|---|
| `Option.AllowOnce` (`allow_once`) | Marks the decision that allows this one request and nothing more. Copilot marks `approve_once` unless managed policy requires a person or the SDK cannot read the request's kind. |
| `Answer.Auto` (never serialized) | Set only by yolo. Copilot then sends `approve_once` without `approvedInteractively`, which it sets for a person's answer. A client cannot set it. |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/sessions` | gains `"mode"?` | `safe` when absent; 400 for anything but `safe`, `assisted`, or `yolo` |
| `PATCH /api/sessions/{id}` | gains `"mode"?`, alone or with the other Task settings | `SessionSummary`; 400 for an invalid mode, checked before anything changes |

`SessionSummary` gains `mode`. A mode change moves `updated_at`, is written to
`sessions.json`, and sends a `session` frame. `Interaction.options[]` gains
`allow_once`, omitted when false.

## Project branch

- Date: 2026-09-24 (decided in #175)

`Project` gains `branch`: the branch checked out in the git work tree that
holds `dir`, linked worktrees included. It is omitted when `dir` is not in a
work tree, HEAD is detached, or git cannot tell within two seconds. UAM runs
`git symbolic-ref --quiet HEAD` through the Changes view's git runner and
cleans the name like other labels. The branch lives only in memory; it is
never written to `sessions.json`.

UAM reads it when the Project is added and re-reads it when Projects are
listed (`GET /api/projects` and the `snapshot` frame, at most once per Project
every two seconds), when a Task in the Project ends a turn, and when a Task's
Changes load. Nothing polls. When the branch changes, the `project` frame
carries the Project again.

`Project` also gains `no_git` (2026-09-27), read by the same git call:
`not_installed` when there is no git in a standard location, and
`not_repository` when git reports `dir` is in no work tree. It is omitted in a
work tree and when git cannot tell (a timeout, or a repository git refuses to
read), so a transient failure never hides a view. The web client then shows a
warning in place of Changes and Files. A change of `no_git` also sends the
`project` frame.

`Project` also gains `default_branch` (2026-11-09), read with `branch`: the
default branch of the directory's origin as its local refs record it
(`refs/remotes/origin/HEAD`), never the network and never a guess from a
name. It is omitted without an origin and when git cannot tell. The web
client draws a Thread row's branch only when it differs; a change also sends
the `project` frame.

## Listening beyond loopback

- Date: 2026-09-24 (decided in #174)

The original #174 decision allowed listening beyond loopback and optional
unauthenticated access. The secure-only decision in #227 on 2026-09-26 supersedes
that optional access mode. Non-loopback binds, header logging and owner-set tokens
remain supported; sign-in is mandatory on every bind.

- **Listen.** `--listen` takes any IP literal: loopback, the unspecified
  address (`0.0.0.0` or `::`), or an interface address. `localhost` means
  `127.0.0.1`; other host names are refused. The default stays
  `127.0.0.1:8260`. The service binds exactly the literal's address family,
  so `0.0.0.0` does not become a dual-stack `[::]` listener.
- **Rebinding rule.** Any `Host` can reach sign-in and static assets. A rebound
  website has no cookie or file key for its own Host. Credentials are Host-bound;
  cross-origin, JSON and CSP checks remain. The cookie is `Secure` behind TLS
  or an HTTPS proxy.
- **Local URL.** `uam web` and `uam web status` show the listen address and a
  URL this host can use: a wildcard bind maps to loopback on the same port
  (`0.0.0.0` to `127.0.0.1`, `::` to `::1`), and any other address is used
  as is. `status --json` keeps `listen` and `url`. `status` and `stop` read
  `web.json` and signal the verified PID; they never connect to the service.
- **Warning.** Whenever the listen address is not loopback, `uam web` and
  `uam web status` print `Warning: listening on <addr>, so other machines can
  reach this service; sign-in is required`. Status for an unsupported legacy
  daemon instead says it has no authentication and requires restart.
- **Header logging.** `--log-headers`, off by default, logs one JSON record
  per request where the checks decide: method, path, remote address, `Host`,
  every header and the outcome. Headers that can carry a credential are
  redacted (`Cookie`, `Authorization`, `Proxy-Authorization`, and any whose
  name contains `auth`, `cookie`, `token`, `key`, `secret`, `session`, `jwt`,
  `signature`, `password` or `credential`), values are capped at 512 bytes, and
  bodies are never read, since `/api/login` carries the token in its body.
- **Owner-set token.** `uam web token set` reads a token of 24 to 256
  printable ASCII characters without whitespace from stdin, without echo at
  a terminal, and atomically replaces `web-token`. It takes no argument, flag
  or environment variable, which `ps`, shell history or the agents' inherited
  environment would expose. It refuses while the service runs, so the running
  service never holds a token the file no longer has. Cookies, file keys and
  their companion cookies are HMACs keyed by the token, so a service restarted
  with a new token rejects every earlier one.

## Browsing folders for a Project

- Date: 2026-09-24 (decided in #190)

The Add project dialog keeps its path field and gains a folder picker that
browses the host's directories and creates one. The server lists and creates;
the Project is still added through `POST /api/projects`, which resolves
symbolic links as before.

- **Paths.** A path must pass the one rule shared with `canonicalWorkdir`
  (`checkPathText`): present, absolute and *displayable*, that is valid UTF-8
  that display cleaning (`displaytext.Sanitize`) leaves unchanged and free of
  control characters. The folder routes also require clean form
  (`filepath.Clean(p) == p`). Anything else is 400, before the file system
  is asked. Then: a missing path is 404 (also when a component is a file);
  permission denied is 403 (`fs.ErrPermission`), as is a read-only file
  system (`EROFS`, "You can't create folders here"); a component over the
  name limit (`ENAMETOOLONG`) or a symbolic-link loop (`ELOOP`) is 400; a
  full disk or quota (`ENOSPC`, `EDQUOT`) is 507; a path that is not a
  directory is 400. None of these is logged as a failure; only an unexpected
  error is a 500. An empty `path` lists the service user's home.
- **Listing.** `os.ReadDir` reads the directory. Only directories are listed,
  and symbolic links that `os.Stat` resolves to a directory, marked `link`;
  files and other links are left out. So is any entry whose name is not
  displayable (see Paths): `canonicalWorkdir` would refuse it as a Project,
  and leaving it out rather than marking it unusable means the browser never
  holds a raw path that cleaning would have changed. Nothing inside an entry
  is read except whether it holds `.git`, a directory or, in a linked
  worktree, a file (`git`). `hidden` means the name starts with `.`;
  dot-folders are left out unless the query has `hidden=1`, and the browser's
  Show hidden toggle lists again with it. Entries are sorted by name without
  regard to case, then by exact name, and capped at 1,000 after the hidden
  filter, with `truncated: true`, so a truncated listing always shows 1,000
  rows. `name` is the last element of `path`, both exactly as on disk.
  `parent` is `filepath.Dir(path)`, omitted at `/`. Paths are not resolved,
  so a link's entries sit under the link's path.
- **Creating.** `name` must be one path element: not empty, `.` or `..`, no
  `/`, NUL or other control character, no leading or trailing whitespace, at
  most 255 bytes, valid UTF-8. `parent` must be an existing directory under
  the path rules above. UAM calls `os.Mkdir(filepath.Join(parent, name),
  0755)`, never `MkdirAll`, so the umask applies and nothing else is created.
  An existing file, folder or link with that name is 409.
- **Logging.** A created folder is logged at info level with its path. A
  listing is logged at debug level only, so the default log does not record
  what was browsed.

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/fs/dirs?path=&hidden=` | – | `{"path", "parent"?, "entries": [{"name", "path", "git", "hidden", "link"}], "truncated"}`; dot-folders only with `hidden=1`; 400 relative, unclean, not displayable, too long, a link loop or not a directory; 403 permission denied; 404 missing |
| `POST /api/fs/dirs` | `{"parent", "name"}` | 201 `{"path"}`; 400 invalid name or parent, or parent not a directory; 403 permission denied or a read-only file system; 404 missing parent; 409 the name exists; 507 disk full or quota exceeded |

Both routes need a Host-bound session cookie; the POST also passes the
cross-origin and JSON checks.

### Security

The routes show the service user's directory tree and create folders in it,
as the service user. That is no more than a signed-in browser can already do
through a Task. Anonymous requests cannot browse the tree or create folders.

## Web terminal (opt-in)

- Date: 2026-09-27; revised 2026-12-06, when a command runner over
  server-sent events replaced the PTY and its WebSocket.

A terminal panel runs commands at a Project's directory from the browser.

- **Setting.** Settings → Server → UAM and access → Terminal, off by default, stored as
  `web_settings.terminal` (omitted while off) and changed with
  `PATCH /api/settings` `{"terminal": true|false}` like the other settings;
  any other value is 400. A change sends the `settings` frame. Turning it off
  ends every running command. While it is on, anyone signed in can run shell
  commands as the service user. Anyone signed in could already have the agent
  run commands in Allow all mode, so this adds no new capability, but it is a plain
  shell: the agent's permission prompts and policy do not govern it.
- **Routes.** `POST /api/projects/{id}/terminal/run` runs one command and
  streams it; `POST /api/projects/{id}/terminal/cancel` ends a running one.
  Both are JSON writes, so `ServeHTTP` applies the sign-in cookie (401), the
  cross-origin check (403), the JSON content type (415) and the body limit
  before either runs. `run` takes `{"command", "cwd"?, "task_id"?,
  "run_id"?}`. In order: an empty command, one over 16 KiB or a `run_id`
  over 64 bytes is 400; the setting off is 404 "the terminal is turned off
  in Settings"; an unknown Project is 404; a `task_id` that is not a Thread
  of the Project is 404; a `cwd` that is not an absolute, clean path, or a
  directory that does not exist, is 409; a stopping service is 503; a ninth
  running command is 429 "too many commands running"; a `run_id` already
  running is 409. The command runs in `cwd` when given, else in the Thread's
  folder (its worktree) when `task_id` is given, else in the Project's. A
  missing `run_id` gets a UUID. `cancel` takes `{"run_id"}` and answers 204,
  or 404 when no such command runs in that Project.
- **Protocol.** `run` answers 200 `text/event-stream` (`X-Accel-Buffering:
  no`) with these events, each one line of JSON: `start` `{"run_id",
  "cwd"}`; `output` `{"stream": "stdout"|"stderr", "data"}`, at most
  16 KiB each, never cutting a UTF-8 character, the two pipes in the order
  each was read; `keep-alive` `{}` at the stream heartbeat; and last `done`
  `{"run_id", "exit_code", "duration_ms", "cwd", "canceled", "error"}`.
  `exit_code` is 128 plus the signal number when a signal ended the shell,
  and -1 when it never started. `cwd` in `done` is the directory the shell
  ended in, which the page sends as the next command's `cwd`. `error` is
  empty, or why the service ended or could not start the command.
- **Shell.** The directory report requires an `EXIT` trap. The terminal uses
  `$SHELL` when it is an absolute path to a regular executable named `sh`,
  `bash`, `dash`, `zsh` or `ksh`. Otherwise it tries `bash`, then `sh`, from
  the fixed system directories. It runs the command as
  `[shell, "-c", command]` in the directory, in its own process group, with
  no input and no terminal. Its environment is the service's without
  `UAM_WEB_READY_FD`. The command is preceded by an `EXIT` trap that writes
  `pwd` to descriptor 3, a pipe the service reads once the shell has exited,
  so the command's own output is never touched. A shell that never runs the
  trap (`exec`, a kill) reports nothing and the directory stays.
- **Lifetime.** A command lives exactly as long as its request; there is no
  reattach. When the request goes away, `cancel` is called, the setting is
  turned off or the service stops, the shell's process group gets SIGTERM,
  then SIGKILL if the shell has not exited within 2 s, and the shell is
  always reaped. When the shell exits, what is left of its process group is
  killed, so a background job does not outlive its command; a process that
  left the group keeps running, and output it still holds open is given up
  on after 1 s. Service shutdown ends every command the same way and waits
  for them. Each start and end is logged (`web command started` with the
  Project and PID; `web command ended` with the Project, PID, exit code,
  whether it was cancelled and the duration), never the command.
- **Limits.** At most 8 commands run across the service. Output is written
  with a blocking write, so a slow client stalls its command instead of
  growing a buffer. Each running command holds one HTTP connection: over
  HTTP/1.1 a browser opens six to a host.
- **Rendering.** The client draws output as page text in a `<pre>`: no
  terminal emulator, so escape sequences show as they are.

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/projects/{id}/terminal/run` | `{"command", "cwd"?, "task_id"?, "run_id"?}` | 200 and the event stream above; 400 an empty or oversized command; 401 signed out; 403 cross-site; 404 the setting off, an unknown Project or Thread; 409 the directory is gone, `cwd` is not absolute and clean, or the `run_id` is running; 429 eight commands running; 503 stopping |
| `POST /api/projects/{id}/terminal/cancel` | `{"run_id"}` | 204; 404 no such command runs in the Project |
| `GET /api/settings` | – | `Settings` gains `"terminal": bool` |
| `PATCH /api/settings` | gains `"terminal"?: bool` | 400 for a value that is not `true` or `false`; `false` ends every running command |
