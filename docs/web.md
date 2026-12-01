# Web interface

`uam web` runs a small background service on the Linux host that lets a
browser start and follow GitHub Copilot conversations. The work
runs on Linux. Closing the browser, VS Code, or the SSH connection does not
stop it; when you reconnect, the page shows the current progress or the
finished result.

The web interface talks to Copilot through its structured API (the Copilot
SDK). Copilot is the only supported integration. The former UAM TUI and
terminal session harnesses have been removed; `uam` now prints help.
See [ADR 0004](adr/0004-web-interface.md) for the design.

## Requirements

On the Linux host:

- `uam` installed from a release or `make install`. The web assets are built
  into the binary; Node.js is not needed to serve them.
- `copilot` (GitHub Copilot CLI, which needs `node` on `PATH`), installed and
  signed in exactly as for the terminal, or signed in later from Settings (see
  [GitHub Copilot sign-in](#github-copilot-sign-in)). UAM reuses its existing
  configuration, credentials, model settings, and permission rules. It does
  not install or reconfigure it. It updates it only when asked in Settings,
  the way it was installed, and only to a release the Copilot SDK built into
  UAM accepts (see **Copilot CLI updates** under
  [GitHub Copilot sign-in](#github-copilot-sign-in)).
- Start `uam web` from a normal login shell, where `copilot` resolves on
  `PATH`. The service inherits that environment.

On Windows: the built-in OpenSSH client (PowerShell) and a browser. Nothing is
installed on Windows.

The release build is pinned to Go 1.26.6. Earlier browser and provider validation used
Copilot CLI 1.0.88 and Go 1.26.5 on Linux 6.8.

## Start the service

```sh
uam web
```

```text
uam web started (pid 258199)
  URL:           http://127.0.0.1:8260/
  Listen:        127.0.0.1:8260
  Access token:  <64 hex characters>

From another computer, forward the port over SSH (for example in PowerShell):
  ssh -N -L 127.0.0.1:8260:127.0.0.1:8260 <user>@<host>
then open http://127.0.0.1:8260/ and sign in with the access token.
```

The service detaches from the shell: it has its own session, no controlling
terminal, and `/dev/null` for its standard streams. Started from inside
another service of your systemd user manager (an editor or agent server, for
example), it also moves into its own transient scope, `uam-web-….scope`, so
stopping or restarting that service leaves it running. Started from a login
shell, it stays in that session. Running `uam web` again
while it is running prints the same details, including the token. Use
`--listen 127.0.0.1:<port>` for another port. To let other machines connect
directly, see [Listen beyond loopback](#listen-beyond-loopback).

| Command | Effect |
|---|---|
| `uam web` | Start the service, or show how to reach the running one |
| `uam web status [--json]` | Show whether it is running, its PID, address, and version (not the token) |
| `uam web stop` | Stop the service and the provider processes it started; waits up to 30 seconds for it to exit |
| `uam web service remove` | Disable and delete the boot service, and keep `uam web` from installing it again |
| `uam web token set` | Replace the access token with one read from stdin (see [Sign in](#sign-in)) |

### Boot service

Where a systemd user manager runs, `uam web` also makes the service start at
boot, without root and never with sudo. After it starts the service it writes
`~/.config/systemd/user/uam-web.service`, runs `systemctl --user
daemon-reload` and `systemctl --user enable uam-web.service`, and asks
`loginctl enable-linger` to keep your user manager running without a login.
Enabling does not start a second service: the unit runs at the next boot.
Where logind refuses lingering without a password, the unit starts at login
instead, and stops at the last logout.

The unit runs `<uam binary> __web` with the flags of that start
(`--listen`, `--public-origin`, `--log-headers`). Its environment is only
`HOME`, `PATH` and those of `UAM_CONFIG_DIR`, `UAM_SESSION_DIR`,
`UAM_CACHE_DIR`, `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` that are set, as in a
start from a clean shell. The unit holds no secret: the access token stays
in its file. The keys of custom models that read their key from a
`UAM_BYOM_*` variable come from `boot-service.env` beside the access token
file, which the unit loads with `EnvironmentFile=-` (a missing file is no
error). Each `uam web` start rewrites that file, owner-only (0600) and
atomically, with exactly those variables as that start has them; unset ones
are left out, and with none the file is removed. A start from inside the
unit's own service keeps the file as it is. Each start also rewrites the
unit when the binary path, the flags or its environment changed.

The unit restarts a service that fails, 10 seconds later, and gives up after
five starts within two minutes. When a service started by hand already runs,
the unit's service finds the single-instance lock taken, so it gives up
that way; a service stopped with `uam web stop` is not restarted.
`uam web` while the unit's service runs shows that service, and `uam web
stop` stops either one. uam never changes a `uam-web.service` it did not
write. Without a systemd user manager (WSL, containers, macOS) nothing is
installed and `uam web` starts as before.

`uam web status` shows the boot service: unavailable on this host (no
systemd user session), not installed, enabled and starting at boot, or
starting at login because lingering is off. It names (never shows) any
`UAM_BYOM_*` variable a custom model reads its key from that was unset when
`uam web` last wrote the key file. It warns when logind's
`KillUserProcesses=yes` ends a `uam web` started from a login shell at
logout. `uam web service remove` disables and deletes the unit, deletes
the key file, and creates
`boot-service-removed` beside the access token file; `uam web` does not
install the unit while that file exists. It leaves lingering on, since other
user services may need it (`loginctl disable-linger` turns it off), and a
running service keeps running.

## Connect from Windows

In PowerShell:

```powershell
ssh -N -L 127.0.0.1:8260:127.0.0.1:8260 you@linux-host
```

Leave that window open and browse to `http://127.0.0.1:8260/`. The local
side is bound to `127.0.0.1`, so other machines on your network cannot use the
tunnel. If local port 8260 is taken, change only the first number, for example
`-L 127.0.0.1:18260:127.0.0.1:8260`, and browse to port 18260.

## Sign in

Enter the access token printed by `uam web`. The browser keeps an HttpOnly
session cookie for 30 days; the token itself is not stored in the browser.

Sign-in attempts are limited per client address and for the server as a
whole, counted together with connected-instance pairing. Past the limit the
sign-in page says so and the server answers 429 with `Retry-After` until the
10-minute window ends; a successful sign-in clears that address's count.
When the request comes from a reverse proxy on the same machine (a loopback
address), the client address is the last `X-Forwarded-For` entry, the one
that proxy added; from any other address the header is ignored. A proxy on
another machine therefore counts as one client.

**Log out** (Settings → Server → UAM and access) ends that session on the
server as well as in the browser: the cookie is recorded as signed out in
`~/.config/uam/web-signed-out.json` (mode 0600, beside the token) until it
would have expired, so a copy of it is refused from then on, also after a
restart. The file views that session opened end with it. Other browsers stay
signed in.

The token lives in `~/.config/uam/web-token` (mode 0600, or
`$UAM_CONFIG_DIR/web-token`). To revoke every browser session, stop the
service, delete that file, and run `uam web` again; it creates a new token.

This instance's identity and its connected instances live in
`~/.config/uam/web-connections.json` (mode 0600, beside the token). Like the
token and the directory, uam makes the file private again when a copy,
restore or sync widened its mode. It refuses to start only when the file is
a symbolic link or belongs to another user, and names the file: replace the
link with the file itself, or run uam as the file's owner. The file belongs
to one machine; keep it out of dotfile sync.

To choose the token yourself, pipe it in or type it at the prompt, which does
not echo it:

```sh
uam web token set < my-token-file
```

It reads stdin up to the first newline and trims surrounding whitespace. The
token must be 24 to 256 printable ASCII characters with no whitespace;
anything else is refused and the file is left alone. The command never
prints the token. There is no argument, flag or environment variable for it:
arguments show up in `ps` and shell history, and the service's environment is
inherited by the agents it starts. The file is replaced atomically (mode
0600). It refuses while the service runs, so the service never holds a token
the file no longer has: run `uam web stop` first, then `uam web` again.
Session cookies are derived from the token, so the restart signs out every
browser.

Protected API requests need a session cookie. The signed file-view route instead
checks a thread-scoped file key. Over HTTPS the key also needs a companion cookie
that the view route sets in the same browser (HttpOnly, limited to that Thread's
file-key path), so a file view works only in the browser that opened it; over
plain HTTP, where browsers refuse such a cookie, the key alone is checked. Keys
and companion cookies last 12 hours. Cookies and file keys are bound to the `Host`
they were issued for, so the service accepts any `Host`: a website whose name
resolves to this host holds no credential for that name and reaches only the
sign-in page and static assets. The service rejects cross-origin state changes
and sends no CORS headers.

Authentication is always required. Both `uam web --no-auth` and the internal
`uam __web --no-auth` entry point reject the removed flag. Token load, creation
or validation failures stop startup before the service listens.

If an older daemon is still running without authentication, `uam web` refuses
to reuse it. `uam web status` identifies it as an unsupported legacy service;
`status --json` reports `no_auth: true` and `restart_required: true`. Run
`uam web stop`, then `uam web` to restart with sign-in required. This never
happens automatically, and the existing token is not replaced.

For adding a Project, the API also lists and creates folders on the host, as
the service user. `GET /api/fs/dirs?path=<absolute path>` returns the
subdirectories of a directory (your home when `path` is empty), never files:
`{"path", "parent"?, "entries": [{"name", "path", "git", "hidden", "link"}],
"truncated"}`, without dot-folders unless `hidden=1` is added, only the names
containing `filter=<text>` (ignoring case) when it is given, at most 1,000
entries after those filters; `parent` is absent at `/`. Folders whose names
could not be shown as they are (control characters, escape sequences) are
left out, since a Project cannot be added there either. `POST /api/fs/dirs`
with `{"parent", "name"}` creates one folder (mode 0755) and returns 201
`{"path"}`, or 409 when the name exists. A path that is not a folder, too
long or a symbolic-link loop is 400, one you cannot read or write is 403,
a missing one 404, and a full disk or quota 507. Both need sign-in like
other protected API routes. Created folders are logged with their path; listings
are logged only at debug level (`UAM_DEBUG=1`).

## GitHub Copilot sign-in

Copilot has one sign-in per server: the one the `copilot` CLI uses for the
service user. Every Thread on the server, and the `copilot` command run as the
same user, uses it. Settings → **GitHub Copilot** shows it, read again each
time Settings opens or **Check again** is chosen. A running Copilot reads its
sign-in only when it starts, so while it says it is signed out and no Copilot
conversation is open, that read restarts it first (at most every 3 seconds):
a `copilot login` run on the server shows on **Check again** without
restarting UAM.

- **Signed in as** the account's login, and how: a sign-in Copilot stored on
  the server, the token in a named environment variable (never its value),
  or the GitHub CLI (`gh`) sign-in.
- **Signed out**, with Copilot's own reason. While Copilot is signed out a
  banner over the main pane says "GitHub Copilot is signed out. Sign in in
  Settings." with **Open Settings**; creating a Thread on one of Copilot's
  models (or on the default), sending to one or switching it to one is
  refused with that sentence (code
  `provider_signed_out`, HTTP 409) instead of the runtime's error, and a turn
  that fails because the sign-in was lost says so in place of that error.
  `GET /api/meta` lists the provider as `available: false` with
  `signed_out: true`, and its models are only the custom models.
  Custom models (**Custom models** under [Use it](#use-it)) need no sign-in: a
  Thread on one is created, takes messages, resumes after a restart and
  switches to another custom model while signed out, and a failed turn on one
  keeps its own error. Utility jobs (titles, suggested replies) run signed out
  only on a custom model: the Utility model when it is one, else a Thread's
  own; the decision API and Assisted permissions, whose reviewer is a Copilot
  model, are unavailable. A subagent of a Thread on a custom model starts on a
  custom model: an allowed one, else the Thread's.

**Sign in with GitHub.** Offered while Copilot is signed out and no
environment token is set. Choose **Sign in with GitHub**: Settings gets a
short code, copies it and opens GitHub's device page in a new tab, so the code
only needs pasting there; approve Copilot CLI. No token passes through UAM.
If the browser blocks either step, the code stays on screen with **Copy code**
and **Open GitHub**.
Settings checks every 2 seconds and shows the sign-in once GitHub approves it;
**Cancel** stops it. A code not approved within about 15 minutes expires and
the sign-in fails with **Try again**. A sign-in started in another tab or
before a reload shows its code again when Settings opens. It signs in the
whole server: every Thread uses the account. Copilot stores the sign-in in the
system keychain. On a server with none, GitHub's first approval cannot be
stored: UAM then turns on Copilot's `storeTokenPlaintext` setting in its
`settings.json` (in `COPILOT_HOME`, else `~/.copilot`; its other settings are
kept) and shows a second code with a notice. Approving it stores the sign-in
in Copilot's own config file, which only the service user can read; later
sign-ins need one approval. Signing in restarts Copilot, so it is refused while
Copilot Threads have open conversations; close them first. While signed in,
**Use another token** replaces the sign-in.

**Or sign in with a token.** Paste a fine-grained personal access token with the
**Copilot Requests** permission (create one on GitHub under Settings →
Developer settings → Personal access tokens → Fine-grained tokens); classic
`ghp_` tokens are not accepted. The field is a password field. The token goes
straight to Copilot's `account.login`, which checks it with GitHub and stores
it the way `copilot login` does; UAM never logs, stores or returns it, and the
field is cleared whatever the outcome. A refused token shows GitHub's reason.
Replacing an existing sign-in asks for confirmation first. Copilot's models
load at once: no service restart is needed. If Copilot could not store the
sign-in, Settings says it lasts until the service restarts.

**Sign out** is offered only for a sign-in Copilot stored, after a
confirmation; it also signs the `copilot` command out for that user. A `gh`
sign-in is changed with `gh auth logout` on the server.

**Copilot CLI updates.** Settings → **GitHub Copilot** also shows the
installed Copilot CLI version and the newest stable release, read when the
service starts, every 6 hours, and when Settings asks again; the Settings icon
carries an amber dot while an update is available. The newest release is read
from `@github/copilot` on npm when npm installed the CLI, and from the
published GitHub releases otherwise. UAM updates a CLI that npm installed
globally, with an npm whose global folder the service user can write, and a
standalone `copilot` binary (the install script, a Homebrew cask, or one
placed by hand) in a folder the service user can write, on Linux and macOS;
otherwise Settings says why, and the CLI is updated the way it was installed.
An update first stages the release in a temporary folder, with npm or from the
release archive for this platform checked against the release's
`SHA256SUMS.txt`, and starts the Copilot SDK built into UAM on it. A release
the SDK refuses is not installed: Settings says it needs a newer UAM and does
not offer it again until the service restarts. Otherwise UAM runs
`npm install -g @github/copilot@<version>` or replaces the binary in place
while Copilot keeps running: Threads working or waiting are not interrupted,
and new conversations keep using the running version. Only starting Copilot
waits while the files are replaced. As soon as no Copilot Thread is working,
waiting or opening, UAM closes the idle Copilot conversations (their Threads keep their
state and reopen when next viewed or sent to) and stops Copilot, and the next
use starts the new version; until then Settings shows the version still
running. An install whose version cannot be read back still counts as
installed, so the restart onto it still comes. A Copilot CLI updated outside
UAM, with npm, its install script or Homebrew, is noticed within a minute,
and Copilot restarts onto it the same way. Before UAM first starts
Copilot, it stops any Copilot CLI that a UAM no longer running left behind
(one that hung when that UAM was killed); it never touches the CLI of a UAM
that still runs.

**Restart Copilot runtime.** The same section has **Restart Copilot
runtime**, for when Copilot's requests to the model stop getting answers:
on some networks a connection that sat idle is dropped on the way to a proxy
without Copilot being told, and every request Copilot then makes on it
waits for good. The button stops the Copilot CLI whatever runs on it, without
restarting UAM, and the next use starts a fresh one with new connections. The
confirmation names the Threads working or waiting, which end as Stopped with
"Copilot runtime restarted by the owner" (send their message again); idle
Threads keep their state and reopen on their next message, as after an idle
close. Settings then says how many Threads were stopped. Once UAM has given
up on a stalled turn (see **Stop** under Threads) the section shows an amber
note pointing at the button. If the dropped connections keep coming back on a
host, have its kernel probe idle connections sooner than the default two
hours, so the firewall sees traffic and a dead connection errors out within
minutes rather than waiting: on Linux, `net.ipv4.tcp_keepalive_time=60`,
`net.ipv4.tcp_keepalive_intvl=10` and `net.ipv4.tcp_keepalive_probes=6`
in `sysctl.d`. The Copilot CLI already asks for keepalive probes on its
connections; only their timing is the host's.

**Environment tokens win.** A token in `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or
`GITHUB_TOKEN` (in that order) in the service's environment takes precedence
over any stored sign-in, so while one is set Settings names the variable and
turns signing in and out off. Change or remove it where the service starts,
then restart the service.

**One linked account.** A server uses one Copilot account. The first sign-in
links the server to its account; a server already signed in when it is
upgraded links to that account the first time it reads it. Settings shows
"Linked account: <login>" when it is not the account signed in, so while
signed out it says which GitHub account to use. A sign-in as another account, by token or with GitHub, is refused ("This
server is linked to Copilot account <login>. Sign in with that account.") and
removed again. If Copilot is signed in as another account some other way (an
environment token, `copilot login` or `gh` on the server), Copilot is
unavailable and every Thread, send and routine run that needs it is refused
until that is fixed: the app shows "Copilot is signed in to another account"
with **Open Settings** in place of every view but Settings, and lifts
it once the account is fixed. **Unlink** in Settings, after a confirmation,
signs out a sign-in Copilot stored and clears the link; the next sign-in links
its account. An environment token or a `gh` sign-in cannot be signed out here,
so its account is linked again at once.

**One account across connected instances.** Every instance connected to this
one must use the same Copilot account. Pairing sends this instance's linked
account and the target answers with its own: two instances linked to
different accounts never pair (the target answers 409 with code
`account_mismatch`, and adding the connection reports "<label> is linked to
Copilot account <login>; this instance is linked to <login>. Both must use the
same account."); when only one is linked, the other adopts its link, and is
then unavailable if it is signed in as another account; when neither is, or
the other instance predates this rule and sends no account, they pair as
before. Each read of `GET /api/connections` reads every enabled connection's
`/api/providers/copilot/account` and marks one linked to another account than
this instance, or signed in as another account than its link, with `"status":
"account_mismatch"` and a `"reason"`. Through such a connection this instance
refuses creating, prompting or resuming Threads, routine runs, drafts and
the terminal with 409 `account_not_linked` and the reason (reading the
account again at most every 15 seconds); its reads, Settings and account
stay open so the account can be fixed there.

The API: `GET /api/providers/copilot/account` returns `{"signed_in", "login"?,
"host"?, "source"? ("stored", "env", "gh-cli" or "other"), "env_var"?,
"message"?, "linked"? {"login", "host", "linked_at"}}`, `linked` being the
account the server is linked to, absent until one is;
`POST /api/providers/copilot/account/sign-in` with `{"token"}`
and `POST /api/providers/copilot/account/sign-out` return the same shape, or
400 with the reason for a refused token, 409 while an environment token takes
precedence, and 409 with code `account_not_linked` for a token of another
account than the linked one. `DELETE /api/providers/copilot/account/link`
clears the link, signs out a stored sign-in and returns the account. While
Copilot is signed in as another account, `GET /api/meta` lists it
`available: false` with `account_mismatch: true` and the reason, and requests
that need it answer 409 with code `account_not_linked`. `POST /api/providers/copilot/account/device` starts a device
sign-in, or returns the one in progress; `GET` on the same path reads it and
`DELETE` cancels it (204). Both `POST` and `GET` return `{"state"
("idle", "starting", "waiting", "signed_in", "failed" or "canceled"),
"verification_uri"?, "user_code"?, "error"?, "account"?}`: `waiting` carries
the page and the code, `signed_in` the account, `failed` the reason (a
sign-in as another account than the linked one fails with the same text as the
token refusal). `POST`
answers 409 while an environment token takes precedence and 400 while Copilot
Threads have open conversations. The provider's `capabilities.device_sign_in` in
`GET /api/meta` says whether it is offered. `GET /api/providers/copilot/cli`
returns `{"installed"?, "running"?, "latest"?, "update_available",
"manual"?, "incompatible"?, "checked_at"?, "check_error"?, "state" ("idle",
"updating", "updated" or "failed"), "target"?, "error"?, "stalled"?}`, reading the
releases first when none were read yet or with `?refresh=1`; `installed` is
the version on disk, and `running`, while set, the older one Copilot still runs
until it restarts; `stalled` counts the turns UAM gave up on after two
stalled model requests since the CLI started. `POST
/api/providers/copilot/cli/update` starts the update to `latest` and returns
the same shape in state `updating`, or the update in progress; it answers 409
when no update is available and when `manual` says the CLI must be updated
another way. `POST /api/providers/copilot/cli/restart` stops the Copilot CLI
whatever runs on it and returns `{"interrupted"}`, the number of Threads that
were working or waiting; it answers 409 while a CLI update is installing. While an update
is available, `GET /api/meta` lists its release as the provider's
`cli_update`; `capabilities.cli_update` says whether updates are offered. All
need sign-in like other protected API routes. Sign-ins and sign-outs are logged without the token.

## Use it

- **Projects**: add a directory on the Linux host as a Project. **Add
  project** opens a two-step dialog, Choose folder then Review project. The
  folder picker opens at your home, or at a folder you pick from **Recent
  folders**, and lists the folders there, with git repositories and
  symbolic links marked; type a path in **Folder path** and press **Open**
  (or Enter) to jump to it. Click a segment of the path at the top or **Up**
  to go back, double-click a folder or its arrow to open it, and turn on
  **Show hidden** for dot-folders. **New folder** adds a row where you type
  a name; Enter creates the folder and selects it. **Continue** takes the
  selected folder, or the one being shown, to the review step, where you
  name the Project and press **Add project**. With the keyboard: arrows
  move, Enter opens, Backspace goes up, typing jumps to a name, and
  Ctrl+Enter (Cmd+Enter on a Mac) continues with the folder. A folder with more than 1,000 folders lists
  the first 1,000; there **Filter folders** (and typing a name the list does
  not show) asks the server, which searches every folder in it. A directory
  has one Project; adding it again points you to the existing one. "Edit
  project" (the gear beside the Project in the sidebar's filter list) renames
  it, sets its **Branch link**, and offers "Previous sessions" and "Remove
  project". Editing a Project changes only its record in UAM. Web sessions from before Projects existed are placed in
  a Project for their directory, named after it, when the service starts.
  Each Project has a badge of two characters on a colour: the first letter or
  digit of its name and the last one (`CG` for config), then a random remaining
  letter if that pair is taken (`P` for a name without
  ASCII letters or digits), different from every other Project's, on a colour
  no other Project uses while one is left. UAM picks it when you add the
  Project and keeps it when you rename it; Projects from before badges
  existed get one when the service starts.
- **Threads**: "New thread" (the button at the top of the sidebar, or Alt+N) opens a list of
  your Projects to pick from: type to search by name or directory, use the
  arrow keys and Enter, click one, or press Alt+1 to Alt+9 for the first
  nine. The Project the sidebar is filtered to starts highlighted, otherwise
  the one you worked in last; with a single Project the button skips the list.
  Picking one opens a new, empty Thread pane on the defaults for new threads
  from Settings and puts the cursor in the composer. The Thread
  itself, and its Copilot conversation, is created only when you send the
  first message: until then nothing appears in the sidebar, and leaving the
  pane (another Thread, Settings, a reload) discards it, keeping what you typed
  for the next New thread in that Project (attachments are not kept). The
  pickers in the composer's toolbar change the model, effort, context size
  and mode the Thread starts with; `@` lists the Project's files, while `/`
  commands and `$` skills are available after the first message. If the Thread
  is created but the message cannot be sent, the Thread opens with the message
  back in its composer and the reason above it. Until the defaults are set
  in Settings, a Thread starts with `auto`, default effort, default context
  size and safe mode. A default model the provider no longer offers is
  replaced by `auto` (or the first model), with default effort and context
  size, so New thread does not fail on a stale default. A provider that is not installed or
  not compatible is reported with the reason. The Thread runs in the Project's
  directory.
- **Branch link**: an https address with `{branch}` where the branch name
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
- **Branches and worktrees**: a new Thread runs in the Project's folder, on
  its current branch, on a new branch or on another existing branch, or in a
  new git worktree. The choice is made with the first message (`place` in
  `POST /api/sessions`: `{"mode": "current" | "branch" | "switch" |
  "worktree", "base": "<branch>", "branch": "<branch>", "remote": true}`),
  so an abandoned draft leaves nothing behind.
  - **New branch** runs `git switch -c uam/<8 hex digits>` in the Project's
    folder; changes not committed move along to it.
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
    checks it out and commits land on it, with no `uam/` branch. A Remote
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
    beside the repository. `worktreeBaseRef` is read from the repository's
    `.github/copilot/settings.local.json`, its `settings.json`, then the
    user's `settings.json` in `COPILOT_HOME`; `worktreePathTemplate` from
    the user's file only, so a repository cannot choose where it is checked
    out. For a Project in a folder of its repository, the Thread runs in the
    same folder of the worktree. Other Threads keep working in the Project's
    folder.
  - Neither new branch tracks an upstream. The branch is named once, when it is
    made, as `uam/<slug of the Thread's name or first message>` (random hex
    digits added when a local or remote branch has that name, or the text
    leaves no slug) and never renamed. The agent's system message names the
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
    and its `uam/…` branch is removed with the worktree (see Settle below).
    Using that Thread again, or branching from it, starts the branch again
    from origin's default branch, which holds its work. Using it again does
    so only while the newest removal of that worktree in the removed list
    (the last 20) says uam removed the branch. The same hourly
    check removes the `uam/…` branch of a Thread you settled, archived or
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
    repository, branches `uam/…`, and the earlier folders; never a folder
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
- **Names and titles**: the name is optional. Without one, the Thread takes
  its first message as its title the moment it is sent: the text on one
  line, cut at a word to 60 characters with an ellipsis; a command keeps its
  `/name`; a message of only images or files takes the first one's name.
  A model then titles the Thread from its first message a few seconds later
  (see **Utility model** below), and that title replaces it; a first
  message of only images or files is titled from its images, or once the
  agent replied. A Thread that still has no title when a turn ends takes
  its first message, else the first line of the agent's reply. A branch
  (fork) starts with its source's name or title followed by "(branch)". The provider's own title
  for the conversation also replaces it. "New thread" shows only while a
  Thread has no title at all, and "Waiting for a title…" only while a title
  is being made or waits for the reply and there is nothing else to show
  (`title_pending` on the summary).
  Clearing a name shows the title again.
  Rename from the Thread's row menu (hover "…" or right-click), the header
  menu, F2 on a row, or a double-click on the name; the name is edited in
  place. Renaming a Thread does not rename the conversation at the provider.
  Regenerate title in the same menus asks the Utility model again from the
  first message and the agent's last reply (`POST /api/sessions/{id}/title`),
  read from the provider's record when the Thread is not open or viewed;
  the new title replaces the title and any typed name, unless you rename the
  Thread meanwhile. It waits while a title is being made (409), and a Thread
  with no model to title it or no text to title from is refused (422).
- **Models**: the model list shows the models your Copilot account can
  select; the default is the provider's own choice. You can switch the model
  between turns, not while a turn runs; the new model applies from the next
  turn. The list is refreshed at most every five minutes, so a changed
  subscription shows up without restarting the service.
- **Model visibility**: Settings → Models hides models from the composer,
  the defaults for new threads and title-model choices. Existing Threads and defaults keep
  their current model and show "hidden in Settings". New models are visible
  automatically. Hiding is a display preference, not an access rule.
- **Composer layout**: the toolbar groups Model, Tools, Effort/Context and Safe/Allow all.
  **Tools** ("Tools" and the context bar with its share, "42%") opens one panel with a tab for
  each tool the Thread has: Context (see **Context usage**), Usage (the
  Thread's budget first, then six figures: the AI units recorded for the
  Thread, the time split, see **Time split**, tokens and code from Copilot's
  own usage metrics, with the breakdowns by model, agent, tool and token
  type folded under them; on a closed or inactive Thread, whose native
  metrics are gone, the tokens come from the time split's `tokens`) and Agent (see **Agent**; shown only when the Project has a
  custom agent or the Thread names one). The open panel reads its counts again
  whenever the Thread reports new usage or context. The arrow keys move
  between tabs and Esc closes it; on a phone it is a bottom sheet, and so is
  the Model menu. A Thread with none of them has no Tools button.
  Copilot's usage metrics accumulate over the conversation, its subagents
  included, and are separate from account usage and from the recorded AI
  units. Cache and reasoning counters are reported separately and are not
  added to input or output; model API requests differ from user-initiated
  requests. An agent's model rows are already included in the model rows,
  so do not add the By model and By agent views together.
  The changed-file count is on the Changes button in the Thread header.
  Where the Thread runs sits under the composer, and nothing else does (no
  counts, size, path or disk warning; the sidebar row keeps its unsaved
  marks). On a new Thread (see **Branches and worktrees**): a place menu,
  **Current branch** or **New worktree**, then a branch menu (type to
  filter, arrow keys and Enter to choose; Local and Remote branches with
  their last commit's age). In Current branch it switches the Project
  folder: **New branch from <branch>** on top, or an existing branch. In
  New worktree, **New branch from <branch>** on top makes the worktree's
  new branch, and the Local / Remote toggle beside it says whether it
  starts from the local branch or origin's copy, fetched first; an
  existing branch is checked out in the worktree, and the toggle hides.
  The new branch's name shows only once the first message made it. While a Thread in the folder
  has not finished, the branch menu says which one ("… is working") and
  turns every row off; while changed files are not committed it says how
  many and turns off the existing branches only. The choice applies with
  the first message. A started Thread in the Project folder shows **Current
  branch** and the same branch menu, which switches the folder at once; a
  Thread in its own worktree shows the worktree icon and the branch it
  started from as plain text (its own `uam/…` branch and the path on hover
  or focus; a worktree on an existing branch shows that branch; one whose
  base is unknown shows `Worktree <branch>`). When the toolbar
  is narrow (side panels open, or a phone), its labels give way in order:
  the execution word, the credits, effort and context, then permissions
  become glyphs and move into the More menu, and the model's name goes
  last. Hover a glyph for its value.
  The toolbar wraps on phones, and elsewhere only when even that does not
  fit. Type `$`
  at the start of a message to pick a skill; `/` still lists commands and
  skills, and `@` references files.
- **Copilot configuration**: Copilot Threads load what the terminal CLI loads
  for the directory: your and the project's skills, the project's custom
  agents, custom instructions, hooks in `.github/hooks/`, and your MCP
  servers; the built-in GitHub MCP server only while Settings → MCP servers
  turns it on (see MCP servers). Hooks run their commands without asking,
  as they do in the terminal. Every Thread also gets uam's built-in `uam`
  skill, which tells the agent what uam is and how its replies and files
  show here, and the built-in `uam-design` skill, which gives design
  defaults for web and UI work such as prototypes. `uam-design` is a fallback:
  it tells the agent to follow your own instructions and design skills and the
  project's design system (a `DESIGN.md`, tokens, its component library) first.
  uam writes both to `skills/<name>/SKILL.md` beside `sessions.json` at each
  start. The `uam` skill's `SKILL.md` is short and points to `references/`
  files beside it, which the agent reads only when its work needs them. Those
  reads of uam's own skill files never ask for permission, even in Safe mode.
  uam also appends a system instruction asking
  the agent to put results in its reply, since tool calls are folded, to
  load the `uam` skill before it shows files, diagrams or charts, starts
  another Thread or starts subagents, to start subagents when you say
  delegate, parallelize, split the work or use agents and a new Thread only
  when you ask for one, to give a question's options as separate
  choices, with the recommended option first and marked "(Recommended)", and
  to follow the git rules of Settings → Agent toolkit → Instructions →
  **Commits & pull requests** (saved by UAM for every project, not per scope).
  Subagents get the git rules too, before their first turn. The rules are the
  **Commit messages** instructions (default: Conventional Commits, an
  imperative summary of at most 72 characters, a short body only when the
  reason is not obvious), the **Pull and merge requests** instructions
  (default: a short, plain, professional title naming the outcome, and a
  description of two or three short lines on what changes and why, with no
  headings or change-by-change list), and the co-author rule. With
  **Co-author** off, the default, commits and pull or merge requests carry no
  `Co-authored-by` trailer or AI attribution unless you ask for one, and
  Copilot's own co-author trailer is turned off. On with a **Co-author name**
  (one line, at most 200 characters, such as `Name <name@example.com>`), every
  commit ends with `Co-authored-by: <name>`. On with the name empty, Copilot's
  own co-author tool and trailer are turned on and Copilot names the
  co-author. A change reaches Threads opened or reopened afterwards.
  `PATCH /api/settings` takes `{"commit_prompt": "…"}` (at most 4,000
  characters, trimmed; `""` or the default text puts the default back) and
  `{"coauthor": {"enabled": true, "name": "…"}}`; connected instances
  advertise `git-rules-v1`.
  Settings → Agents, Skills, Hooks and Instructions show each file as a card,
  grouped by source (Copilot's reported source, else the scope, or a skill's
  folder) with a count per group, and each card names the file and its
  description, hook events or first line. Pressing a card opens its reader:
  Copilot's metadata, the path and the saved document (Preview or Source),
  with Edit, Disable or Enable and Remove for an editable file. Edit opens the
  section's form; Disable, Enable and Remove ask first; a read-only file
  shows why instead.
  Settings → Skills and Agents also show Copilot's native discovery metadata:
  runtime names, sources, descriptions and global skill enablement. Hooks show
  each discovered action's event, origin and source, including actions disabled
  by Copilot's disabled-hooks setting; Instructions show discovered sources by
  label and location. Hook commands, instruction contents and descriptions are
  not included. Project discovery includes the runtime's global sources.
  Existing file edits and Disable/Enable still use the selected scope's exact
  file and revision; a globally disabled skill or hook is labelled separately.
  Each discovered skill also has a separately labelled Copilot global setting:
  Turn off globally / Turn on globally asks for confirmation, then adds or
  removes that one name in Copilot's disabled skills list. It applies to every
  skill with that name in every project, needs Terminal on like the file
  toggle, and never renames or edits a file. Plugin, built-in, remote and
  other definitions outside the file editor show read-only metadata. Discovery
  failures or limits are reported while managed files and disabled-file recovery
  remain available. Older runtimes without discovery keep the existing file view.
- **Agent**: a Thread runs as Copilot's default agent unless you pick one of
  the Project's user-invocable custom agents on the Agent tab of the
  composer's Tools panel (new Threads too). The choice belongs to that Thread only; there is no global default.
  It changes only while the Thread is quiet (no turn, subagent, background
  task, pending request or queued prompt), and uam selects it again on every
  resume and after a configuration reload before anything is sent. If the
  agent no longer exists, the Thread fails to open with that reason instead of
  running as the default agent; pick another agent or Default. The Thread's
  model, effort and context size are kept even when the agent names its own:
  uam switches back after every agent selection, and a Thread whose selection
  cannot be restored stops rather than run on the agent's model. An agent
  whose tool list leaves out uam's tools runs without them.
  The Agent tab also lists, under "Skills · N loaded", every skill the
  Thread's agents and subagents loaded, first loaded first: its name, the
  description from its `SKILL.md`, when it first loaded and, after repeat
  loads, how many times. The tab shows for a Thread that loaded skills even
  when the Project has no custom agents. uam keeps only the name,
  description, first time and count, never the skill's body. A Thread whose
  record is too large to read whole lists only the loads in the part read.
- **Skills**: a Thread can be offered only some of the skills Copilot finds
  for its folder, to save the context Copilot spends describing skills in
  every request (it fills a fixed budget, so only a short list saves much).
  Edit project sets the Project's list; a new Thread copies it when it
  starts, or picks its own on the Skills tab of the composer's Tools panel
  before its first message. A started Thread keeps its list, shown read-only
  on that tab. On every open and resume uam asks Copilot for the folder's
  skills and disables each one not on the list; uam's own skills are always
  offered, and a failed lookup offers every skill rather than failing the
  open. No list (Every skill) offers every skill. Needs `thread-skills-v1`.
- **Effort**: choose Default or one of the selected model's reported levels.
  Default leaves the choice to Copilot; it does not mean a known level such
  as medium. Effort requires an explicit model with listed levels, so it is
  unavailable for a model without them. `auto` is Copilot Fusion and is
  shown as Fusion: its levels (Standard, High and Max, as the account's plan
  and policy allow) take the place of efforts and are stored as
  `fusion-standard`, `fusion-high` and `fusion-max`, so another model's
  effort is never carried into Fusion. Default is Copilot's default level.
  A level the plan or a policy turns off is listed but cannot be chosen,
  with GitHub's reason under it.
  High and Max can run several models on a turn and use more AI credits.
  While a turn runs, changes
  are saved with your draft and apply when its queued turn starts.
  Switching models keeps a supported effort and otherwise resets it to
  Default.
- **Context size**: choose a size offered by the model, where available.
  The sizes are Copilot's prompt budgets. Long context may cost more. A
  change applies between turns; switching to a model without the selected
  size resets it to Default. Per-Thread context size is one of the exceptions
  to the shared provider feature rules (usage and credits and import also use capabilities) and
  requires the provider's capability. Copilot is still the only registered
  provider.
- **Context usage**: the bar and the number on the composer's Tools button show
  used tokens as a share of the active prompt budget; from 80% the number reads
  "84% context" in the attention colour, from 95% in the error colour (a phone
  shows the bar alone). Open Tools (its Context tab, or
  `/context`) for token counts, the reported cached share and, where Copilot
  reports it, the breakdown by source. The counts are for the model named
  under them, by the model picker's name ("Fusion → MAI-Code-1.1-Flash" when a
  route chose it; the raw id is the tooltip); an Auto Thread uses its resolved
  model as an approximation.
  Free space and the reserved buffer under Capacity are capacity, not
  occupied tokens, and the output and compaction reservations can overlap.
  A tick on the bar, and a line
  on the Context tab ("Compacts at 80% (218K tokens)"), show where Copilot starts
  compacting the conversation: the threshold it opened with, reported as
  `compact_threshold` on the Thread summary while it is open (a change in
  Settings reaches it when it reopens), else the setting. Where the CLI reports
  its own compaction threshold (Capacity's "Compaction starts at"), the
  Context tab's line shows that number instead ("Compacts at 134.4K tokens"),
  so the two never disagree. Before a report, the track is
  empty and the Context tab says usage is unavailable. Effort and context size share one menu.
  The meter is live only: reopening a conversation, restarting the service
  or changing its selection clears it until a fresh report. Compaction or
  truncation appears as a notice in the conversation; the next usage report
  updates the meter.
- **Ask aside (`/btw`)**: type `/btw` and a question (it is the first entry
  in the `/` list) to ask the open conversation something on the side. The
  Thread's current model answers from the conversation so far, without tools.
  While the text starts with `/btw`, an "Aside · not sent to the agent" tag
  shows beside Send.
  The agent never sees it: nothing goes into the transcript, no turn starts,
  and the Thread's activity time and unread mark stay as they were. The answer
  opens in a reader over the composer that lists every aside of the Thread,
  oldest first; a bare `/btw` opens the same reader without asking. Each
  answered aside is kept with the Thread (beside its uploads, so deleting the
  Thread deletes them) and none is dropped: they survive a reload, a restart
  and show in every browser. Each belongs to a turn: the latest message you
  sent (not a steer) when you asked it, whether the agent was still working
  on it or had finished. That turn's reply foot shows a `btw 2` chip (on a
  turn still running, or one that ended without a reply, the chip is in
  your message's foot); pressing it lists that turn's asides, each with its
  time and "while the agent worked" or "after the turn ended". An aside
  whose turn is not in the loaded transcript (an older page, or one a rewind
  removed) is always in the bare `/btw` reader. Each new aside is a
  follow-up: up to the five most recent kept asides go with it as context,
  leaving out the oldest first so the whole question stays within the
  service's 16 KiB limit. One aside waits at a time; its turn's chip shows
  a ring while it does, and closing the reader does not stop it. A failed
  aside, or one whose page left the Thread before the answer, is not kept.
  The conversation must be open to ask; until it is, the `/btw` entry says
  so. Asides count toward your account's usage. At a reached budget an
  aside question is refused like a message: Send is disabled with the
  reason, the draft is kept, and a bare `/btw` still opens the reader.

  `POST /api/sessions/{id}/aside` takes `question` (sent to the model) and
  `typed` (what you asked, kept and shown; `question` when empty), both at
  most 16 KiB. It returns `text` and `truncated`, and `aside`, the kept
  record: `id`, `question`, `answer` (at most 64 KiB), `truncated`,
  `asked_at`, `answered_at`, `working` and `turn` (the message's item ID;
  absent before any). `GET /api/sessions/{id}/asides` returns
  `{"asides": [...]}`, every kept aside oldest first, also for a settled or
  archived Thread. The Thread's event stream sends each newly kept one as an
  `aside` event (`session_id`, `aside`).

  `POST /api/sessions/{id}/diagram-graph` takes `source`, a mermaid diagram
  of at most 12,000 bytes, and returns its graph for the React Flow view:
  `direction` (`LR` or `TB`), `groups` (`id`, `label`, `group`), `nodes`
  (`id`, `label`, `kind`: `step`, `store`, `decision` or `terminal`, `group`)
  and `edges` (`from`, `to`, `label`, `dashed`, `thick`, `head`: `end`,
  `both` or `none`); at most 60 nodes, 30 groups and 150 edges. A label is
  at most 80 characters; a node's may span up to 12 such lines, 600
  characters in all. An answer with no edges, for a source that draws
  connections (a mindmap with a child counts), fails like any other invalid
  answer (502).
- **Compacting**: while Copilot compacts the conversation, whether you ran
  `/compact` or it compacts on its own as the context fills, the Thread says
  so: the status line above the message box (and, during a turn, the line
  at the foot of the conversation) reads "Compacting the conversation…",
  the Thread's row reads Working, and the Thread sits
  under Working in the list (a request waiting for you still wins). When it
  ends a quiet notice stays in the conversation, "Compacted the conversation
  · freed 2,332 tokens." (the count only when Copilot reports one), or
  "Compacting the conversation failed: …" with Copilot's reason. Messages you
  send meanwhile follow the usual Send now / After this turn rules. The
  service reports it as `compacting: true` on the Thread summary, absent
  otherwise; it is live only and never saved. Copilot's automatic compaction
  usually runs in the background: the turn goes on, and Copilot reports the
  compaction's end only when the turn ends. From the main agent's first step,
  message or tool call after `session.compaction_start` (none of which a
  `/compact` or a compaction the turn waits for lets through), the Thread
  shows as Working, not Compacting: the status line keeps saying what the
  agent does and adds a quiet "· Compacting in background" (words only, no
  ring), until the compaction completes or the turn ends. The summary then
  carries `compacting_background: true` in place of `compacting`, also live
  only.
- **Memory across compactions**: a compaction replaces the conversation
  with a summary Copilot's model writes, and what it leaves out stays in the
  journal but out of the agent's sight. When a compaction starts, a Utility
  job (`memory-notes` in the Utility log; skipped without a Utility model or
  past the day's limit) reads the main agent's prompts and replies since the
  last job (every prompt first, then the newest replies, 16 KB at most) and
  picks up to 12 constraints, decisions and facts as quotes. uam keeps a
  note only when its quote, spaces aside, is in the item it names: the model
  picks, never writes. A Thread keeps at most 40 notes, dropping the oldest
  facts first, then decisions, then constraints; they are saved with the
  Thread (`memory_notes`). When the compaction succeeds, uam waits for a job
  in flight (2 minutes at most), drops the notes the summary carries (60% of
  a note's words of four or more letters, digits or path characters found
  in it), and pins the rest, with the handoff's facts (last intent, open
  todos, commits since the Thread started, files changed), to the main
  agent's next tool call as a `uam memory:` note, 6 KB at most, which names
  the Thread's id for `uam` `search`. The conversation shows it as one line
  that opens to what was pinned. The pin is not saved: a restart before the
  next tool call drops it, and the notes wait for the next compaction.
- **Status line**: while a Thread works, the line above the message box says
  what the agent says it is doing (Copilot derives it from its todo list),
  else a calm verb ("Working…" for a turn without a message), and for how
  long. A model call Copilot retries adds
  "Retrying, attempt 2 · HTTP 429 · rate limited" until the call goes
  through; a subagent's retry shows under its row. With a todo list it also
  says how far the agents got in one sentence, "3 of 6 done · 1 in progress ·
  1 blocked" (a stage with no rows left out, blocked in its warning colour; a
  phone reads "3 of 6 · 1 blocked"), and the row the work is at, or, while the turn has not touched the list yet, the same counts
  from the last turn; clicking it then opens the list, by sections In
  progress, Blocked, To do and Done, with the subagent that wrote each row
  when uam could tell. The list stays on the line while the Thread is idle
  (a closed Thread shows the last list uam kept), beside a "3 turns" button
  that opens the todo history: every row the turns ever kept, by stage, each
  stamped with when its state changed and in which turn, the rows the agents
  removed marked as such. Without a list, clicking it jumps to the end of the
  conversation. After a stop it says why until the next turn
  starts: "Stopped" after your Stop, or "Stopped: time limit" (a routine's),
  "Stopped: credit limit" (autopilot's, with the credits used and turns),
  "Stopped: remote command" or "Stopped: MCP server". The header says the
  same, and the Thread row's tip says "You stopped it" for a Stop uam
  recorded as yours, else plain "Stopped". The service
  reports the reason as `stop_reason` on the Thread summary (`owner`,
  `time_limit`, `credit_limit`, `remote` or `mcp`, absent when there is
  none); it is saved with the stopped state
  and cleared when the next turn starts. Stop always ends a running turn,
  within about 20 seconds: a Thread operation stuck in Copilot does not
  hold it, and when Copilot has not ended the turn 10 seconds after Stop,
  uam ends it itself. The Thread then reads Stopped (its `state_detail` is
  "Copilot did not confirm the stop"), its conversation closes, and the
  next message reopens it on the same Copilot CLI. A Copilot CLI that has
  exited by then is treated as stopped: every Thread that was running or
  waiting on it fails, as when it exits, and the next message starts a new
  one. One that is only slow to answer keeps running for the other Threads
  until uam's regular check of the CLI finds it gone. A Stop of an
  autopilot Thread with no turn running, made while another change to that
  Thread is still in progress, is refused with "try Stop again"; a running
  autopilot turn that Stop could not switch to interactive at once is
  switched as soon as that other change ends, unless a mode was chosen or a
  turn started since. A main-agent model request that gets no answer for
  too long, with no tool running and nothing waiting on you, is cancelled
  and the turn continued: a connection the network dropped without telling
  Copilot (a firewall's idle timeout on the way to a proxy) leaves a request
  waiting for good, and the next request opens a new one. Too long is 3
  minutes until the conversation has seen a request answered, then four
  times the longest silence an answered request showed, never under 1 minute
  nor over 3: a Thread whose requests answer in seconds is retried within a
  minute. The turn keeps running, and the note "No answer from the model for
  60 s; uam retried the request." (with the bound it hit) stands in its
  transcript where uam's message to the agent went. A second stall in the
  same turn ends it as Stopped with "No answer from the model for 60 s, again
  after a retry. Send the message again to retry.", and Settings → GitHub
  Copilot then points at **Restart Copilot runtime** (see **Copilot CLI
  updates**), which gives Copilot new connections. A request stalled inside
  a subagent, with none of its tools running, is cancelled after 3 minutes;
  the main agent sees it cancelled.
  The running turn's intent and
  retry come as `turn_activity`, in the Thread snapshot and in `turn_activity`
  events; they are live only and never saved. So is the todo list
  (`turn_activity.todos`): uam asks the agents, subagents included, to keep
  one in Copilot's session `todos` table for work of more than two steps,
  reads it when it changes and when the Thread's conversation reopens, and
  sends at most 100 rows with the counts of all: `done`, `total`,
  `in_progress`, `pending` and `blocked`, a stage with no rows left out, and
  `open`, `in_progress` plus `pending`.
- **Model or local**: while a Thread's turn runs, the right end of the strip
  under the composer says what it waits on now, with a clock since that
  began: **Model** and the model's name while a model call is in flight (the
  main agent's or a subagent's), **Local · no model** and the tool with its
  short argument ("bash go test ./…") while a tool runs and no model call
  is in flight, and **Waiting on you** with what is asked ("approve bash",
  "answer question", "review plan") while a request waits for you; the first
  of these that holds wins, and nothing shows otherwise. A phone shows only
  the glyph, a short word (Model, Local or You) and the clock, so the branch
  keeps its room. uam reads this from Copilot's events only: an agent's
  model call runs from its `assistant.turn_start` to its usage report, its
  first tool call, the end of its turn, an abort, its `assistant.idle` or an
  error, and a retry keeps it; a `task` call, which runs a subagent, is not
  a running tool, as its subagent reports its own. Compaction is a model
  call of the Thread's own, in a turn or between turns: from
  `session.compaction_start` to `session.compaction_complete`, failed or
  not, or to the main agent's abort, error or idle, or to its first progress
  in the background (above, Compacting), after which the phase shows the
  turn's own work: when the compaction's call ends is not reported until the
  turn's end; its start names no
  model, so the pill shows **Model · compacting** with the Thread's model.
  A subagent still running when the turn ends (one in the background, or a
  follow-up) keeps its calls and tools after it: between turns the pill
  shows **Model · subagent** with its description, or **Local · subagent**
  with its tool, until it completes, fails, is stopped or aborted, the task
  list shows it ended, or the conversation closes, exits or is reopened; the
  next turn keeps it. A subagent uam never saw start does not outlive the
  turn. It comes as `turn_activity.phase` (`kind` `model`, `local` or
  `waiting`, `by` `compaction` or, between turns, `subagent`, `since`,
  `model`, `tool`, `detail`, and `calls` and `subagents`, the model calls
  in flight in any phase, compaction included, and how many are
  subagents'). The sidebar's foot has one **Usage and AI** button after
  Settings: the allowance left ("96% left" with a short meter), then the
  model calls in flight across the service's Threads, their subagents and
  Background AI (a count in the accent, or "idle"), and how many Threads run
  a tool locally. Its tip says for what ("2 Threads · 1 subagent ·
  Background AI idle"). Pressing it opens Usage, whose **Now** section names
  each Thread at work (model, subagents or a local tool) as a link that opens
  it, and the Background AI calls; "Nothing running" while idle. The collapsed
  rail stacks the same.
  The snapshot's `model_calls` and the `model_calls` event carry `threads`
  (Threads whose main agent has a call in flight, compaction included),
  `subagents` (subagent calls, a turn's and those after it; a Thread whose
  subagent alone calls the model is not counted under `threads`),
  `background` and `local` (Threads running a tool with no call in flight,
  a subagent's between turns included), and the Thread IDs behind them,
  sorted, at most 50 each: `model_threads`, `subagent_threads` and
  `local_threads`, with `busy`, those Threads counted once each. They come a
  few times a second at most. Both are live
  only, never saved; a connected instance shows its own. An older service
  without `model_calls` shows the allowance alone; one without the ID lists
  shows the counts in words.
- **Each turn's todo list**: a turn that changed the list keeps it as it
  left it. Its last reply's outcome bar shows "Todo" and a block per stage
  (✓ 4 done, ◉ 1 in progress, ⊘ 1 blocked, ○ 1 to do; the turn has ended,
  so "in progress" keeps its glyph without the accent); clicking it opens
  that list by the same
  sections as the live one: the rows the turn changed and the rows still
  open, at most 50. The end of a turn waits up to a second for Copilot's last
  change to the list to be read. The counts are saved with the turn's timing
  (`turn_timings[].todo`, as above), the rows in `turn-todos.jsonl` beside the
  Thread's attachments, which is deleted with the Thread. Counts saved before uam
  split `in_progress` from `pending` carry `open` alone, and the bar then
  shows "1 open".
  `GET /api/sessions/{id}/turns/{timing_id}/todos` returns them, also for a
  settled or archived Thread, or 404 when none were kept.
  `GET /api/sessions/{id}/todos/history` returns the last record of every
  held turn, in order, and `live`: the open conversation's list or, when
  none is open, the last list uam wrote to `todos.json` beside the records
  at a turn's end (null when there is none).
- **Copilot notices**: Copilot's warnings ("Warning: …", with what to do in
  UAM, such as signing in again in Settings, and a link only when it is
  https) and its authentication, model, MCP and notification messages show
  as notices in the conversation, a subagent's in its own transcript, and
  come back with the history. Its other messages (timing, context window,
  snapshots, configuration, terminal tips) are not shown.
- **Usage and credits**: for a provider that reports quota (Copilot has the
  `usage` capability), UAM reads the account's quotas when it starts, after
  each turn ends, and at most once a minute while a browser is open, and
  keeps the last result. `GET /api/usage` returns it as
  `{"quotas": [{"provider", "type", "used", "entitlement", "unlimited",
  "remaining_percent", "overage", "reset_at"}], "stale", "updated_at"}`; the
  event stream carries the same object in `snapshot` and sends it as a
  `usage` frame when it changes. A failed read keeps the last quotas and sets
  `stale`; `reset_at` appears only while it is in the future; an unlimited
  quota has `entitlement` 0. A Thread's `usage: {"ai_units"}` is what its
  conversation used so far, subagents included, and is absent until Copilot
  reports it. Copilot does not keep per-call costs in its history but does
  record the session total, so the figure comes back after a service restart
  once its recorded transcript loads, including a settled or archived Thread
  viewed read-only. Models in `/api/meta` carry `cost_tier` (`low`, `medium`,
  `high`, `very_high`), for `auto` `discount_percent`, and `prices`: Copilot's
  token prices in AI Credits (the unit of `ai_units`) per `batch_size`
  tokens, for `input`, `output`, `cache_read` and `cache_write`, with
  `max_prompt_tokens` and a `long_context` tier where Copilot has one. The
  Thread's `context` adds `prompt`, the input tokens of the latest main-agent
  model call, and `cached`, how many of those came from the prompt cache, so
  an estimate can price the cached share at `cache_read`. The composer shows
  remaining credits in a popover chip, including stale state when a refresh
  fails. The estimate beside it is the AI credits of one model request at the
  current context, input only (a prompt makes one or more requests); the
  model menu shows the same per-request estimate for each model. No estimate
  appears without prices or reported context.
- **Budget**: Tools → Usage sets a Thread's budget, also while it runs: stop
  after N more AI credits (counted from when it is set), stop once the account
  quota reaches a percentage used (the highest of the provider's limited
  quotas), or both. `PATCH /api/sessions/{id}` with `{"budget":
  {"credits", "quota_percent"}}` sets it, zeros remove it; setting it again
  counts AI credits afresh. The summary's `budget` carries `credits`, `spent`,
  `left` (AI credits left, with a credit budget), `quota_percent`,
  `quota_used`, `reached` and `wrapping_up`, and is saved
  with the Thread. Near the limit (80% of the credits, or 5 points short of
  the quota limit) the agent's next tool call carries a note to wrap up.
  At the limit a running turn is not cut off; it **wraps up** (`wrapping_up`,
  the Thread stays Working, "wrapping up" on hover): a tool already running
  finishes (tools cost no AI credits, model calls do), the model call in
  flight finishes, and uam denies every further tool call with the
  instruction to stop and reply with a handoff in Markdown (Done, In
  progress, Next steps, How to resume). A turn that ends before the agent
  got that instruction gets it once as a follow-up turn from uam, its tools
  still denied; it is a turn of its own rather than a steer, since Copilot
  folds a steer in only before a next model call and interrupting the turn
  would drop the reply in flight. The wrap-up may make 2 model calls,
  subagents' included; uam stops the turn at a third (`stop_reason`
  `budget`), and tries the stop again at each later call while the provider
  refuses it. Starting a subagent (`task`) is a tool call too and is denied
  the same way, and commands that call the model (skills, `/review`,
  `/research`, `/fleet`, `/init`, `/blame`, `/security-review`, `/compact`)
  get 409 `budget_reached`; read-only and settings commands still run. An
  aside question (`/btw`) and a follow-up sent to a subagent are model calls
  too: at a reached budget both get the same 409 before anything is asked,
  and a bare `/btw` still lists the kept asides. The
  main agent's reply after it got the instruction (a denied call of its own,
  or uam's follow-up turn) is the handoff; a subagent's denied call does not
  count. uam adds its own facts, computed without a model, what to act on
  first: the last intent, the todo list's counts and its open rows, the
  commits on `HEAD` since the Thread started, the files this Thread's edit
  tools changed (git status against `HEAD`) and how many other files differ
  from `HEAD`, the turn's failed tool calls (file or command, and error),
  then AI credits spent, the quota used and the time split. The commits and
  files cover the Thread's folder and every repository holding a file its
  edit tools changed, such as one it created inside the folder; files and
  commits made only by commands are not traced to other repositories, and
  commits by anything else in the same repository since then are listed
  too. Without a
  handoff reply (Stop, the third call, a failed turn, a send uam could not
  make, an uncertain send followed by no turn within 2 minutes, closing the
  conversation, or a restart during the wrap-up) the facts alone are the
  handoff.
  The summary's `handoff` carries `at`, `reply_id` (the reply), `no_reply`
  (why there is none) and `facts` (Markdown); it is saved with the Thread,
  never written into the Project folder, and goes when the Thread next works.
  The conversation ends with the facts and **Continue in a new Thread**,
  which opens a new Thread draft in the same Project with the handoff (the
  reply, then the facts) as its message; nothing is created or sent until the
  owner sends it. After the wrap-up the Thread keeps the queue waiting and
  refuses sends with 409 `budget_reached` until the budget changes; raising
  the budget during the wrap-up ends it: the turn goes on with its tools, and
  a handoff still being written is dropped.
  AI credits arrive after each model call, so a turn can pass the limit by
  one call; the quota is read at most once a minute and counts every client
  of the account. Autopilot between its turns is stopped at the limit, with
  no wrap-up. The agent reads it with `uam` `sense`, which also carries
  the composer's estimate below as `budget_estimate` (`prompt_credits`,
  `unit` "AI credits") while a credit budget is open. Connected instances
  advertise `thread-budget-v1`.
  A budget counts one Thread: its own turns and its subagents' model calls,
  as Copilot reports them on the conversation. It does not count UAM's own
  background model calls for the Thread (titles, outcome lines, memory
  notes and the other Utility jobs), which have their own daily limit in
  Settings, and an aside asked before the limit is counted only as far as
  Copilot reports it with the conversation's usage. A Thread the agent
  starts would spend outside it, so a Thread with a budget starts one only
  as your exception. While the budget has room, the launch card of its
  `uam_create_task` call says the new Thread starts without a limit, and its
  second choice reads **Start thread outside this thread's budget**; **Use
  subagents instead** is still first and staged, and subagents count. The
  exception is for that one call. A Start thread you gave on a card shown
  before the budget was set is refused, and so is any answer once the budget
  is reached. At a reached budget the call is refused before any card, the
  Add project one included. Threads it started are Threads of their own,
  with no budget unless you give them one. A routine gives each run's Thread
  a budget with **Budget for each run** (see Routines). A message that was
  taken under the budget and then had to wait (for the conversation to open,
  or a git action in the folder) is not sent once the budget is reached
  meanwhile: a queued one stays queued.
  Under a credit budget the composer warns when Copilot's estimate of a
  whole prompt on the current model (`GET
  /api/sessions/{id}/budget/prediction`) is more than is left. At the limit
  it disables Send for messages and edits, says why beside the composer
  (and that the Thread is wrapping up while it is) and offers **Change
  budget**, which opens Tools → Usage. The draft is kept, also when a send
  races the limit and gets 409 `budget_reached`.
- **Time split**: Tools → Usage shows it as the Model time and Local time
  tiles (each with its calls or runs and its share; the waiting on you in the
  section's line), and each tool's own local time folded under "Local time by
  tool" (the top five, the rest folded). The row
  under the composer ends with the same split ("38% model · 62% local", both
  times added once the Thread is idle; the whole sentence in its tip), shown
  once anything is recorded. Both read `GET /api/sessions/{id}/time-split`,
  again when the Thread's state, usage or context changes; nothing polls. It
  folds the conversation's Copilot journal
  (`COPILOT_HOME/session-state/<id>/events.jsonl`), so a closed, settled or
  archived Thread has it too, and is cached until the journal's size or
  modification time changes. It returns `{"model_ms", "model_calls",
  "local_ms", "local_runs", "waiting_ms", "waits", "tools": [{"name", "ms",
  "runs"}], "tokens": {"input", "output", "cache_read", "reasoning"}}` in
  milliseconds; `tokens` totals the `session.usage_record` token counts,
  main agent and subagents, and is left out when no record has any (a count
  is left out when no record has it). Model time is the wall time any model call was
  running, subagents and compaction included and parallel calls counted once
  (each `session.usage_record` spans its `duration` up to its timestamp;
  `session.usage_record` never records compaction, so each
  `session.compaction_complete` that called a model spans its
  `compactionTokensUsed.duration` from its `session.compaction_start`
  (automatic compaction runs beside the turn and completes only with it, so
  its call ran from its start; never past its completion), up to its
  timestamp when no start was seen, or from its start to its timestamp
  without a duration, and one with nothing to compact adds nothing; `model_calls` counts both, and the tip says "compaction
  included"); `model_ms` is null, and `model_calls` 0, for a CLI that
  records no `session.usage_record`, compactions or not, since their time
  alone would understate it ("Model time not recorded for this Thread's CLI
  version"; local time still shows, without the compactions' time). Local time is the wall time
  tools ran (start to completion, parallel runs counted once), minus time
  waiting on you and minus time a model call was running. Waiting on you is
  permission requests, `ask_user` questions and elicitations; it is shown
  apart and is in neither share, and `waits` counts every such request,
  including those answered at once. Tools that only drive subagents (`task`,
  `read_agent`, `write_agent`, `list_agents`) are left out, since their
  subagents' model calls already count. Open runs and requests end at a
  `session.shutdown` or `abort`, a subagent's also at its
  `subagent.completed` or `subagent.failed` (a stopped subagent records no
  completion for its running tool); at a `session.resume` without a shutdown
  before it, they end at the last event the stopped CLI wrote, so the time it
  was down counts as neither local time nor waiting. A
  tool's row is its own run time without waiting, so the rows can add up to
  more than the local total. The shares are model / (model + local).
  Connected instances advertise `time-split-v1`.
- **Session stats**: Settings → Session stats counts every Copilot session
  journal under `COPILOT_HOME/session-state` (sessions, prompts, turns,
  tools, failures, stops, errors and permission outcomes), writes the counts
  as `key=value` lines to `session-stats.txt` beside uam's config, and shows
  them grouped by key prefix for a screenshot; Copy puts the same lines on
  the clipboard. Each visit and Scan again scans anew
  (`GET /api/session-stats`). Besides counts the journals give:
  `approvals.*` (wait from request to answer, median, p90 and total
  seconds; requests that could offer session approval or carried an
  intention; repeats of a command already asked in the same session, and
  commands asked three times or more), `polling.*` (shell calls with a
  `sleep` or a `while`/`until` loop, and an agent running the same command
  again before its next prompt), `turns.*` (each model step from the
  journal's turn start to its end: duration median and p90, tool calls per
  step, steps with no tool, main steps per prompt), `tokens.*` (calls, input, output,
  cache read and write, reasoning tokens, cost and AI units, in total and by
  initiator: user, subagent or other), `models.*` (time to first token,
  rate-limit Auto switches), `model_calls.*`, `model_cost.*` and
  `model_ai_units.*` (the five models called most, by model ID: calls, cost
  units, AI units), `main.*` (the main agent's model calls, per prompt
  median and p90 over prompts whose calls the journal recorded, those that
  asked for tools and the share asking for two or more at once, and its
  share of the tool calls), `main_tools.*` (the main agent's tool calls by
  tool), `web_fetch.*` (calls, failures by class: HTTP status, refused by
  the fuse, timeout or other; fetches of a host already blocked in the same
  session, by a 401, 403, 407 or 451, a fuse refusal or a timeout; blocked
  hosts, and those blocked in two sessions or more), `model_changes.*` (by source) and `activity.*` (active
  days, sessions and prompts per active day, subagents started, completed
  and failed, compactions per session, stalled requests uam retried). Lines
  `uam.*` are uam's own counts, kept in `uam-counts.json` beside the config
  (written within ten seconds of a change, so a crash can lose the last few):
  prompts steered and queued, your permission answers by decision, assisted
  reviews approved and escalated, turns given up after a second stall,
  read-once hits, prompt cache breaks by the provider's primary reason
  (`cache_breaks_*`) and the tokens that were cached before them
  (`cache_break_frontier_tokens`), fuse trips, web_fetch hosts blocked, tool calls uam refused, Auto fallback
  questions asked and answered, Threads `uam_create_task` started or refused
  and their end notes, forks, rewinds, hunk reverts, settles (by you,
  auto-settle, merged work or review), branches removed once merged
  (`merged_removed`) and Threads whose commits were kept because no merge
  could be proven (`merged_kept`, once per Thread per run of uam), archives, budgets set and reached, handoffs,
  trail notes, suggested replies shown, manual compactions, notices by kind
  and pushes, CLI updates, update failures and restarts, terminals
  opened, and background command outputs opened; with the Utility log's calls by purpose and outcome (abstained and
  invalid Decide answers too) over the days it keeps, and routine runs by
  outcome. Lines `config.*` are a snapshot: uam and CLI versions, Threads by
  mode, in worktrees and active, custom model and connected instance
  counts, the Utility daily limit, the compaction threshold, whether
  suggested replies and GitLab auto-investigate are on, and the folders
  where glab is ready. The file holds only counts, durations, percentages
  and model IDs: never a prompt, reply, command, path, URL, key or Thread
  name; command texts are compared by hash in memory only. Connected
  instances advertise `session-stats-v1`.
- **Conversation**: your messages sit on the right, the agent's on the left,
  both rendered as markdown (never as HTML) while they stream; in your
  messages a single line break (Shift+Enter) stays a line break. The agent's
  reasoning, when the provider reports it, shows inline in grey, three lines
  at a time with "Show more"; while it streams you see the latest lines, and
  "Thought for 12s" once done. Every tool call is its own line: what ran
  (the shell command, URL, file path, search pattern or query), a
  mark for running, done or failed, and, in yolo mode, "auto" where UAM
  allowed it; a call you allowed or denied yourself says so on the same
  line. Click a line for the full input and output. When an agent views a
  file again and the text is identical to its last view of the same file and
  line range in that conversation, uam gives the model a one-line
  `uam read-once:` note instead of the text again. Changed text, another
  range, another subagent, or the first view after a compaction gets the full
  text. A run of more than eight
  calls keeps the first two and the last three and folds the rest behind
  "Show N more". Skill loads are not shown or counted in the conversation,
  a subagent's included; Tools → Agent lists them (see Agent). When the
  agent asks you a question, the conversation shows
  it in full while it waits. Once answered it shrinks to one small card: the
  question, then "You chose" and the option you picked or "You wrote" and
  your text ("Declined" if you declined, "Not answered" if the turn ended
  first), also after a reload or restart. Click the card to see the whole
  question, every option with yours marked, and your full answer. Several
  questions asked together show as one card ("3 questions") that opens the
  same way. Copilot's recorded thinking also returns after a restart.
  If you scroll up while text arrives, the view stays put
  and offers "Jump to bottom". While the agent works, a label above the
  composer shows that it is working and for how long, and stays in view as
  you scroll; what it is doing shows at the end of the conversation. The
  step in progress stays
  open there: the thought being streamed, its newest lines in a short box,
  or the call that is running, as its line with the newest lines of its
  output. When the step finishes it leaves that spot and joins the counts on
  the turn's summary line, and the next step takes its place; once the turn
  ends only the summary line remains. Questions, permission requests and
  subagents appear as before.
- **Diagrams and code**: a fenced ` ```mermaid ` block in a reply renders as
  a diagram once its fence has closed, with a Mermaid / Code toggle and Copy
  code in its header; clicking the diagram opens it as large as the window
  allows. A flowchart (`flowchart` or `graph`) of up to 60 nodes opens in
  the **React Flow** view instead, with React Flow / Mermaid / Code in the
  header: the page draws it with its own boxes and colours, laid out by ELK,
  so it can be panned and zoomed with a mouse, clicking a node lights its
  links, and a node can be dragged (its links follow; **Reset layout** among
  the zoom buttons puts every node back; nothing is saved). Shapes fold into
  four kinds (step, store, decision, start/end); Mermaid styles and classes
  show only in the Mermaid view. In a Thread, a
  flowchart the page cannot read, and a state, class, ER, mindmap, block,
  architecture, requirement or C4 diagram, opens in React Flow too: the
  Utility model (the Thread's model when none is set) turns the diagram into
  a graph as soon as the block shows, logged as `diagram-graph`; a node's
  further lines there (an entity's columns, a class's members) show under
  its name, quieter. The answer
  is checked, then kept per source until the service restarts; one that
  fails falls back to the Mermaid view with a note, and the React Flow tab
  tries again. Outside a Thread such a diagram opens in Mermaid, as does
  every other diagram type.
  A block Mermaid cannot parse shows the code with a note that says where
  and what is wrong. Code blocks with a language are
  highlighted (Go, TypeScript, JavaScript, shell, JSON, YAML, Python, Rust,
  SQL, HTML/XML, CSS, Markdown, Dockerfile, Makefile, INI/TOML, diff).
  A ` ```csv ` or ` ```tsv ` block with a header row, and a ` ```json `
  block that is an array of two or more flat objects with the same keys,
  shows as a sortable table like a Markdown table, with **Show CSV** /
  **Show JSON** for the block as written. Data that does not parse, has
  rows of different lengths or is over 100,000 characters stays a code block.
  Diagrams render in the browser inside a sandboxed frame that cannot read
  your session or call the service (ADR 0004); the first diagram of a page
  load fetches Mermaid (3.4 MB), and the first flowchart fetches the React
  Flow view (about 140 KB compressed) and its layout worker (about 475 KB
  compressed). A diagram renders once scrolling has paused
  for 150 ms, so a fast scroll through history does not stutter.
- **Images in replies**: an image the agent refers to by path, as
  `![Screenshot](/home/you/project/shot.png)` or `![](./shots/a.png)`, is
  served from the Thread's folder by the service, so it shows on any machine
  the browser runs on. A link to such a file opens it the same way. Only png,
  jpeg, gif and webp files inside the Thread's folder are served, up to 20 MiB;
  a file outside it, reached directly or through a symbolic link, is not.
  An image at a web address stays a link, as the page loads nothing from
  other origins.
- **File previews**: resolved file references appear as tags with a format
  icon and the filename, or a link's own words when they say more than its
  path. A reference in a link or in inline code counts when it has a "/" or
  a file extension (`package.json`); a bare name without one (`Makefile`)
  counts once a tool in the Thread read or wrote it. A bare name or partial
  path that names no file at the top of the Thread folder (`gen.py`,
  `lib/gen.py`) opens the one file it means: the Thread's recorded files
  (its edit tools and the provider's change record) decide first, then the
  folder (`.git` and `node_modules` skipped). Two files of that name leave
  it plain code. A cited line
  (`src/a.go:12`, `src/a.go:12:5` or a link's `#L12`) shows after the name.
  References link the same way in subagent results, the plan, questions,
  handoff facts, command output and a GitLab review note's `path:line`, and
  in a whole message too long to show as Markdown. A file tool's row offers
  **Open** for the files it read or wrote in its menu. An absolute path
  written through the Thread folder's real location (symbolic links
  resolved) names the same file. A tag stays a tag while uam checks again
  that the file still exists, and a failed check is retried after a short
  delay; an older connected instance that lacks a route says it does not
  support it. Unknown formats use a default file icon; hover for the full
  path, which is also part of the accessible link name. Click a tag to open
  one preview beside the conversation, or in a dialog on a narrow screen.
  Images and diagrams open larger. Text files show at most the first 64 KiB
  with line numbers and highlighting, with the cited
  line marked, and a notice when more content is available. PDFs, audio and
  video play in place with the browser's own viewer. The preview reloads in
  place when a tool in the Thread edits the open file; **Reload** reads it
  again after other changes. Use **Open in new tab** or **Download** for the
  full file. HTML reports stay interactive inside an isolated frame. A page
  reloads when a tool edits any file in its folder (its style sheets and
  scripts), shows as **Preview** or **Source**, and beside the conversation at
  the panel's width or a phone's (**Desktop** | **Phone**); on a phone it runs
  edge to edge. A folder's own address serves its `index.html`. The page's
  origin is opaque, so it loads classic scripts, style sheets, images and
  fonts beside it, but ES modules, `fetch` of its own files and
  `localStorage` do not work, and it cannot connect to or submit forms to any
  host. The
  **Close preview** button remains available; Escape closes the preview from
  inside it or with nothing focused, as it closes the other side panels, but
  does not cross into the app from a focused HTML frame. Closing slides it
  out as the other side panels do and returns focus to the opening control.
  Opening another preview or switching Threads discards the old preview and
  cancels its pending read.
- **Declared files**: `uam_show_file` records a file reference and optional
  title. Its tool call folds into the turn's activity;
  the conversation's inline file link opens the preview without a separate
  card. Opening a file still checks current availability, and temporary
  files require an explicit grant. Declaration metadata does not grant access.
- **Published pages**: `uam_publish` publishes a folder with `index.html` at
  its top, or one file, of the Thread's folder as a page you open from uam.
  uam copies an immutable snapshot of it into the Thread's own data beside
  its charts, leaving out `.git`, `node_modules`, `.env` files, symbolic
  links, hard-linked and special files, at most 500 files and folders, 32
  deep, and 25 MiB; a path inside an excluded folder or through a link is
  refused. Publishing again with the same title
  (or the id the agent was given) adds a version; an artifact keeps its last
  10 versions and a Thread at most 20 artifacts. The call shows a card in the
  conversation with the title, its version, **Open** (the page in the file
  preview), **Open version N** when a newer one exists and **Versions**.
  Once the Thread has any, the Thread header shows **Pages** with their count
  (on a phone, in the thread's actions menu); it opens a panel beside the
  conversation listing each page's versions, newest first, to open in the
  preview or a new tab, or delete (one version, or the page). A version's
  page is served from its snapshot only: the key in its address opens that
  version's files and nothing else. `/api/sessions/<id>/artifacts/<artifact>/`
  always opens the latest version, `…/v/<n>/` that version; a deleted
  version's number is never reused. Pages run in the same opaque-origin
  sandbox as the file preview (see File previews), and load scripts, styles,
  images and fonts only from uam itself, never from other hosts. Because
  that origin is opaque, a publish bundles each HTML file's module scripts
  (`src` or inline, with their relative JavaScript, TypeScript, JSX, JSON and
  CSS imports) into one classic `<name>.uam-bundle.js` (and
  `.uam-bundle.css`) beside it with esbuild, and rewrites the page to load
  it; a linked style sheet that names fonts gets a copy with them inlined
  as `data:` URLs (up to 2 MiB each). A bundle holds only the snapshot's own
  files: imports of packages, of files outside the folder, of other file
  types and with a computed path (`import('./' + name + '.js')`) leave that
  page as it was, and the tool result names it and why.
  The original files stay in the snapshot, the page as
  `<name>.uam-original.html`; bundles count toward its caps, and bundling
  reads at most 16 MiB and stops after 20 s. `fetch` of its own files,
  `localStorage` and root-relative `/` paths still do not work. A branch
  copies its source's pages. The
  pages go when the Thread is deleted. On a connected instance the versioned
  links work; the latest link is local only.
- **Reading uam**: every Thread has the `uam` tool with six read operations:
  `sense`, `projects`, `tasks`, `task`, `changes` and `who_touched`.
  Reads are limited to its Project unless the Thread is in Allow all; a Thread it
  started with `uam_create_task` is readable in any Project. `tasks`
  accepts a Project ID or exact name and optional stage and state filters.
  Results carry compact summaries and outcomes, framed as data; a Thread row
  has `settled_by` `"auto"`, `"merged"` or `"reviewed"` when the Thread settled itself. They
  contain no transcript bodies. Lists return at most 50 rows and 16 KiB;
  the agent follows `next` by passing it as `args.cursor` while `more` is
  positive. `who_touched` lists, first, the Threads whose edit-tool records
  name the path (`basis` `"edit tool"`, `last_edit`), then those whose
  session tracking (the provider's record of the conversation's changed
  files, shell writes included, as last read) lists it (`basis`
  `"session tracking"`, `listed_at`). Neither proves who wrote a file. It
  includes settled and archived Threads, and marks results partial when
  history has not been read. `changes` lists the Thread's files in the
  Changes panel's task scope: its edit-tool files and its session-tracked
  files, those marked `session_tracked`, compared with how they were when
  the Thread started. Settled or archived Threads cannot call the
  tool. Calls fold into the turn's activity like other tool calls.
- **Acting through uam**: the `uam` tool also takes the owner's actions an
  agent may take, through the same Manager calls and checks as the routes:
  `rename` and `set_budget` on its own Thread (a budget it may add or
  tighten, never raise or remove), `pin_chart` and `unpin_chart` on its own
  `uam_chart` charts (the agent's pin is always a snapshot), and `settle` and
  `archive` on the Threads it started, refused with unsaved work of their
  own (only the owner can force past that). Running a routine stays the
  owner's, because a run uses the routine's daily limit.
  `uam_ops_routes_test.go` fails when an owner write route has neither an
  agent op nor a listed reason to stay the owner's.
- **Threads started by an agent**: the agent can call `uam_create_task` to
  start a new Thread. The tool, the system instruction, the `uam` skill and
  uam's scope refusals all tell the agent to do this only when you
  explicitly ask for a new Thread: delegate, parallelize, split the work or
  use agents mean Copilot subagents (the `task` tool) inside the Thread, and
  for work outside its folder it tells you rather than starting a Thread.
  Subagents are told to do their work themselves and not start Threads.
  uam does not read your words for this; it enforces it in two ways. Only
  the main agent may call `uam_create_task` (and `uam_send`): a subagent's
  call, or one uam cannot attribute to the main agent (the preToolUse hook
  did not allow the main agent's call of that tool with that call ID), is
  refused before it runs, before any earlier result of that call ID is
  reused. Every other uam host tool gets the calling subagent's ID with the
  call. And every
  call, in every mode (Safe, Assisted, Allow all, autopilot), waits on a
  **Start a new thread** card on the calling Thread naming the Project by
  name and folder (the home folder as `~`, so Projects of the same name
  differ, and that it is not the caller's), the new Thread's mode (Allow all
  said outright when it is taken from the caller), its model and the start
  of its first message: **Use subagents instead**, the first choice and the
  one staged, refuses it and tells the agent to do the work in its Thread
  with the task tool; **Start thread** starts it (on the card of a Thread with a budget it reads **Start thread
  outside this thread's budget**, see Budget); and Stop, a rewind or closing the Thread withdraws the card and
  starts nothing. A routine's run never has the
  tool; if one did, it would wait on the same card. The agent gives the Project's ID or exact name, or a `path`,
  and the first message (up to 16 KiB, with no control characters
  other than newlines and tabs), and optionally a name (up to 120
  characters), a model and an effort (only models the owner left enabled in
  Settings, which the `uam` read tool's `models` op lists with their efforts
  and cost tier). The Thread starts on a new branch in its own git worktree
  of the Project (from an optional `base` branch or commit) unless the call
  passes `worktree: false` or the Project is outside git. Without `base`,
  a calling Thread on its own branch in the same Project gives that branch:
  the new Thread is told to commit, not to push, open a pull or merge
  request or merge (and uam refuses `git push`, `gh pr create` and
  `glab mr create` for it), and its end notes tell the caller to run
  `git merge <its branch>` in its own folder, so the work leaves once,
  with the caller's branch.
  A name several Projects share is refused with
  their IDs. A `path` (absolute, `~/...`, or relative to the calling Thread's
  folder) inside a Project's folder starts the Thread in the Project with the
  deepest such folder; a subfolder is named in the first message
  ("Work in the subfolder ... of your folder" in a worktree, else "Work in
  the folder ..."). A path in no Project must be inside the
  service's home folder, and is never added unasked: the call puts an
  **Add a project** question on the calling Thread (Add project or Cancel),
  which says it adds the Project only and that the launch is asked next,
  and waits for the owner. Add project makes a missing folder (0750) and adds
  it as a Project, then the **Start a new thread** card asks about the
  Thread; Cancel, Stop, a rewind or closing the
  Thread adds nothing. A
  model is checked as for New thread; without one, the Thread gets the model
  New thread would pick from the Thread defaults in Settings, and effort and
  context size stay at their defaults; when that default model is hidden in
  Settings or not offered, the card and the result say so and name the model
  used instead. The new Thread starts in yolo mode
  when the calling Thread is in yolo, otherwise in safe mode. It follows
  the calling Thread out of yolo: when you set that Thread to Safe or
  Assisted, the Threads it started that still have the Allow all they took
  from it go to Safe, one still being created included, also when the
  calling Thread is back in Allow all before it is listed, and one a restart
  finds still marked under a calling Thread that left. A started Thread
  whose mode you set yourself keeps it, and returning the calling Thread to
  Allow all gives nothing back. A calling Thread with a budget needs your
  exception on the card, and one at its budget is refused (see Budget). The
  call waits up to 15 seconds for the Thread to be created and
  sent the message, then returns the new Thread's ID. If the create fails in
  that time, the call fails with the reason. If the conversation is still
  opening, the call says so, and the Thread appears in the sidebar once it
  opens. If creation fails later, the creator receives a note with the reason. The Thread
  runs on its own. Each time its turn ends (completed, failed, stopped,
  including at its spending limit; a stop by the owner says so), or it is
  settled or archived, the Thread
  that started it gets a `uam thread:` note: its name and ID, how it ended,
  the files it changed when known, and its last reply cut to 600 bytes; a
  cut reply names the `uam` tool's `history` op, which reads the started
  Thread in any Project. When the started Thread waits for the owner on a
  question or permission request (not one yolo mode allows), the note says
  what it asks, cut to 300 bytes; when the owner answers (a question uam
  itself asks there, such as a form, counts too), the question and the answer
  or decision become a line, `"question" → answer`, of the Thread's one
  answers note. A started Thread has at most three notes waiting: the newest
  question it still waits on (it goes once that question is answered), the
  answers note with every answer not delivered yet (at most 8 KiB: past that
  the oldest lines go and the note says how many), and one end note (a newer
  one replaces it). At most 15 notes wait for a Thread, the three of each of
  the five Threads it may have active; only notes of Threads settled or
  archived before delivery can push one out, and then a waiting note goes
  first, then an answers note of a Thread whose end note waits (that end
  note then says how many answers were left out), then an end note that
  wakes nothing, then any end note: the owner's answers outlast other
  Threads' end notes. Notes an
  older version saved, one for each question, are merged into this shape
  when uam starts. The agent gets the notes with its next tool call, or as its next turn starts
  when it is idle. A call with `wake: true` (stored with the started Thread)
  also starts that turn: when an end note of the started Thread waits and the
  Thread that started it is not running, or once its running turn ends, uam
  queues a prompt there from uam (not the owner), behind the owner's queued
  prompts, that the note comes with; it is dropped if an earlier turn took
  the note first. Question and answer notes never wake it, and neither does a
  started Thread you stopped: its "stopped by the owner" note waits for the
  creator's next tool call or turn, and replaces an end note of that Thread
  that had not woken the creator yet. A completed, failed, settled or archived
  Thread still wakes it.
  The creator's conversation shows one card for each Thread it started, after
  the turn that started it, updated in place: the Thread's name (it opens the
  Thread), its state (Working, Waiting for you, or how it ended: Completed,
  Stopped by you, Stopped, Failed, Interrupted, Settled, Archived), the
  question it waits on with **Answer** (it opens the Thread), "N questions
  answered", "Last turn …" while it works or waits, "N files changed", and
  "N events". The events are a timeline with clock times: Started by this
  Thread, each question with "you answered …", each turn end, "You sent it a
  message", the time between events from five minutes up, and the question
  that waits. Above seven events it shows the first and the last six behind
  "Show all"; uam keeps the first and the newest 19 events of a Thread and
  the cards of the last 10 Threads. The events are open while the Thread
  waits for you and folded otherwise; they fold again when the Thread ends,
  also if you had unfolded them. "Show all" moves the keyboard focus to the
  first event it reveals. The state is the Thread's own while this instance
  lists it: Settled or Archived by its stage (archiving a settled Thread
  shows on the card; the creator gets no second note), else its state, so it
  is Working again when a message from its creator, a command or a wake
  starts a turn in it, and Waiting for you while any question waits;
  otherwise it comes from the events. A turn ends on the card only when one
  ran: a message the Thread did not take (the provider refused to reopen its
  conversation, the send failed) leaves no end, no "You sent it a message"
  and no note. A count of changed files that arrives after the turn's end
  updates that end while it is the card's newest event. A question that ended unanswered (the turn was stopped, the
  conversation closed) shows "expired" and no longer counts as waiting. On a
  browser that does not keep the reading position when content above it
  changes height (iPhone and iPad), a card above the view changes, its name
  included, when it scrolls into view. The notes themselves are for the agent
  and are not drawn as lines while the Thread's card is on the page; a Thread
  started before this version, one past the 10 kept cards, one whose starting
  call is not in the loaded part of the conversation, or one on a
  connected instance that runs an older version, has no card and keeps its notes
  as one-line uam notices linking the Thread (an end note without its reply).
  The turn uam starts shows as a caption, "uam woke this Thread: <Thread>
  finished" (or "was settled", "was archived"; "a thread it started was not
  created" when the start failed) with its time, not as your
  message, and has no Edit; it names every Thread whose note the turn
  delivered, also one that ended while the turn was starting, and a branch
  made through a wake turn keeps the caption. A wake turn from before this
  version still shows its prompt. Pending notes survive restart. A child interrupted by restart leaves one end note. A creator with a wake note can resume after startup, behind any owner prompts held in its paused queue. A creator the owner stopped is not woken, and a turn that is being stopped there does not take its notes: they are kept and come with the owner's next message. Settled and archived creators receive no further notes. The new Thread's header opens its trail with
  the Thread that started it (a link back to it), and
  the API lists that Thread as `spawned_by`, which survives restarts. A Thread
  started this way does not get the tool itself. An agent can start a new
  Thread only while fewer than 5 Threads it started are Active: settling,
  archiving or deleting one frees its place, and a call past the limit is
  refused without a card. The limit is on what an agent starts: the owner
  reopening or unarchiving one is the owner's choice and is not refused.
  Only an Active Thread can call the tool.
- **Messages between Threads** (off by default; Settings → Conversation →
  Threads can message each other): a Thread gets the `uam_send` tool
  (`{id, message, reply_to?}`, a message up to 16 KiB with no control
  characters other than newlines and tabs) when its conversation opens with
  the switch on; a call while it is off is refused. The call returns at once.
  The message waits in the other Thread's queue, behind the owner's prompts,
  and starts a turn there with a `[uam] Message from thread ...` line naming the sender,
  then the message with each line quoted after `> ` so it cannot pass for
  that line; when that turn completes, its last main-agent reply goes back the same way
  into the sender's queue (`[uam] Reply from thread ...`). A turn a reply
  starts is not answered again. Both turns' user messages show who sent them.
  New peer messages wait in the queue. A requested reply can join the running
  turn when the owner's Send default is steer, the receiver is working, no
  owner prompts are queued and no foreground shell is running. A paused
  queue or a reached budget holds delivery. The owner's Send now on a queued peer
  entry (`POST /api/sessions/{id}/queue/{request_id}/steer`, 204; 409 with
  no running turn) does the same. A steered reply is answered at once. A
  steered message cannot take the turn's final reply, which belongs to
  someone else: its `[uam] Message <id> ... steered into your current turn`
  line asks the agent to answer with `uam_send` `reply_to: <message id>`
  before the turn ends. It shows as working ("steered into a running turn;
  waiting for a uam_send reply"); the first `reply_to` sends the reply,
  without a hold or limit check since the message reserved it, and a turn
  or conversation that ends first stops it ("the turn ended without a
  uam_send reply").
  The owner decides per pair of Threads: the first message of a pair is held
  until the owner allows or denies it (on either Thread, which shows it as
  needing the owner), and a pair where either Thread runs unattended (Allow all,
  Assisted, autopilot, or an unknown mode) must be linked when allowed; a
  Thread that turns unattended later gets nothing from an unlinked pair. Every
  message and reply is checked again as its turn is about to start, under the
  same lock as the owner's decisions: the switch must be on, the pair allowed,
  both Threads active, and linked if either is unattended; a Deny, Reset,
  mode change or switch-off that came first stops it (it fails with the
  reason, nothing is sent), one after finds it sent. One allowance covers 6
  deliveries, a message and its reply each counting one, unless the owner
  picks another even number from 2 to 40 on Allow (`limit` beside `link`)
  or changes it while the pair is allowed (`POST
  /api/message-pairs/{id}/limit {limit}`); the next message past it is held
  for the owner to allow more. A message counts against the allowance
  it was sent under: one an earlier allowance covered gives nothing back to
  the next when it ends without a reply. The `uam` tool's `tasks` rows show
  each pair's last message, its status and reason. Turning the switch on
  reaches an open conversation only after it reopens. The receiving
  Thread's spending limit, not the sender's, applies to the turn a message
  starts; the pair's approval is the control on moving work between
  Threads. Choose **Unlink** in either Thread's Linked threads reader to end
  its allowance. Either Thread's main agent can also call `uam` op `unlink`
  with the other Thread's ID. If that Thread's message started the agent's
  current turn, its final reply still goes back under the original allowance.
  Other held messages, queued deliveries and outstanding replies end with a
  reason. Both transcripts keep their turns. The next message needs fresh
  approval, and Allow applies to the message shown on the card.
  **Ended** shows outcomes across restarts within the pair's 20 most recent
  messages. Once newer messages displace the ended exchange, its row disappears.
  Reset forgets an ended pair. At the 32-pair limit, starting a new pair
  forgets the least recently updated ended pair. If a pair is allowed again,
  settling or archiving either Thread removes the pair and its ended history.
  Deny holds until the owner resets the pair. Settling or archiving either Thread ends an active
  allowance and keeps denials and ended pairs. Deleting a Thread drops its pairs. A
  message of that pair still held, queued or being answered then ends as
  not delivered, with the reason (`"<Thread>" was settled` or archived), and
  no agent is sent anything: both Threads show it as "Message to <Thread> ·
  Not delivered: ..." ("from" on the receiver), each keeping its newest 20
  across restarts, and the `uam` tool's `tasks` rows show it as the pair's
  last message until a new message between the two Threads replaces it. A
  message whose turn is stopped or fails, or that the owner removes from the
  queue, gets no reply and no turn saying so; its status shows on the pair.
  Messages and replies use the receiving Thread's current model settings and
  never set its last submission. A restart keeps held messages and the
  owner's decisions; a message that was queued or being answered is marked
  interrupted and never sent again. uam keeps at most 32 pairs and the
  newest 20 messages of each, and refuses a send when the other Thread is not
  active, is at its spending limit, has a full queue, already runs or queues
  3 of the sender's messages, or 32 messages wait across uam.
- **Git guard**: uam refuses literal shell calls that run risky git commands
  — staging everything (`git add -A`, `.`, `./`, `:/`, `*`, `--all`),
  `git reset --hard`, `git clean` with force (`-f`, `--force`),
  `git checkout` or `git restore` with a blanket pathspec (`.`, `./`, `:/`,
  `*`; `git restore --staged .` alone stays allowed), `git branch -D` /
  `--delete --force` / `-df`, `git worktree remove -f` / `--force`,
  `git switch` in a Thread's own worktree, a force push without `--force-with-lease`, an unnamed or
  top-of-stack `git stash`, and `--no-verify` — naming the safe alternative
  in each refusal. Also refused: a push that deletes remote branches
  (`--delete`, `-d`, `--mirror`, `--prune`, a `:branch` refspec),
  `git checkout` or `git switch` with `-f` / `--force` /
  `--discard-changes`, `git reset --merge`, `git branch -M` or
  `-m --force`, `git update-ref -d`, and a command run through
  `git -c alias.*`. A long option counts when shortened (`--forc`), and a
  word is read as the shell reads it, with quotes joined and escaping
  backslashes dropped. The guard reads the command behind `env`, `command`,
  `builtin`, `exec`, `nice`, `ionice`, `nohup`, `setsid`, `stdbuf`, `sudo`,
  `doas`, `time`, `timeout` and `xargs`, the command `find` runs after
  `-exec`, the script of a literal `sh -c` or `bash -c` call, and the keys
  a `write_bash` call sends to a running shell. The rule that
  keeps a Thread started from another Thread's branch from pushing reads
  the same forms, and `gh pr new` and `glab mr new` like `create`. In a
  Thread's own worktree a `git checkout` that changes the branch is refused
  like `git switch`. While another Thread that has not finished works in
  the same repository, in any folder of it (neither has its own worktree),
  uam also refuses `git commit -a`, `git add -u` without paths, a
  `git stash` without paths after `--`, and `git switch` or a
  branch-changing `git checkout`: they would commit or stash the other
  Thread's edits, or move the branch under it. An option's own value is
  not read as options: `git checkout -bfix` makes the branch `fix`.
  The git guard is a seatbelt against common mistakes. It cannot interpret
  every shell command. uam's approval rules apply when the provider asks for
  permission.
- **Edits stay in the Thread's folder**: uam refuses an `edit`, `create` or
  `apply_patch` call that writes outside the Thread's folder (its worktree
  for a Thread in one), its Copilot session folder or the temporary
  directory, judging links by their target; a patch's Add, Update, Delete
  and Move to headers all count. The refusal tells the agent to tell you,
  and to start a Thread there with `uam_create_task` only when you ask for
  one, so the change is tracked in that folder's Project. Shell commands are not checked: uam cannot tell
  before they run where they write. A Thread in its own worktree also
  runs git only on it: `git -C`, `--git-dir` and `--work-tree` naming
  another folder are refused (literal words only, as the git guard reads
  them), and in Allow all or Assisted mode a Copilot request to write a
  path outside that folder, or to run a shell command on the Project's own
  folder or another Thread's worktree, waits for the owner instead of being
  approved; reads, and shell commands on other paths (`/dev/null`, caches),
  still are.
- **Blocked web hosts**: the first `web_fetch` of any URL is always made.
  When it fails with status 401, 403, 407 or 451, every Thread on the server
  skips that host and first path segment for 4 days (a 429, for 10
  minutes), and the whole host once two of its segments failed so. A skipped
  fetch is refused at once, telling the agent not to retry and to use another
  source. The blocks are kept in `fetch-fuses.json` beside uam's config, so
  they outlive a restart; when one lapses, the next fetch is made again and a
  new failure starts a new block.
- **Tables**: Markdown tables fill the message width. Long cells wrap; a
  table wider than the message (its headings never break inside a word)
  scrolls sideways within its own box, never the page. Each completed table
  has header controls for sorting and a contains filter per column. Filters
  combine; **Clear filters** restores all rows. Sorting cycles through ascending,
  descending and original order. Plain numbers sort numerically; IDs, dates and
  values with units remain text. Tables over 100 rows are paged, with sorting and
  filtering applied to all rows. A table still streaming stays plain until complete.
  A column of figures you did not align reads right-aligned, and the row under the
  pointer is tinted. **Group rows by this column**, in a column's menu, gathers the
  rows under each of its values, each group with a count and a head that folds it;
  **Fold all** and **Ungroup** sit under the table. Sorting orders the rows inside
  each group, and a column where every row differs or none does offers no grouping.
  These controls only change your view; they make no request to the agent and do
  not change the stored message or its Markdown export.
- **Charts**: ask a Thread a data question ("chart commits per day this
  month") and its agent can answer with a chart through the `uam_chart`
  tool: a line or bar chart of up to 500 rows and 4 series, drawn in your
  browser with Apache ECharts. The agent passes the rows; the tool takes no
  command, in any mode. The agent computes the rows with its own shell tool,
  where the permission policy, the git guard and the scope checks apply,
  and gets back only a summary. The chart shows as a card in the
  conversation with **Table** (the rows), **Copy CSV** and **Pin to
  project**, and a footer saying where the rows came from and when. The rows are
  kept with the Thread, so the card survives a reload and a restart, and goes
  when the Thread is deleted. A chart fills the width of the conversation and
  keeps its text at the same size at any width. Each series has a fixed
  colour: several series take blue, orange, green and purple in order, and a
  chart of one series takes the colour its name picks, so the same measure
  keeps its colour across charts and refreshes. When a chart's card cannot
  be read, it says "Could not load this chart" with the reason and a
  **Retry** that reads that chart again.
  **Table** uses the same full-width sorting and filtering controls. **Chart**
  returns to the drawing; table filters do not change the chart. Only the selected
  view is mounted. Heatmaps with a single series of Cartesian category/value
  tuples or calendar date/value pairs also offer Table. Advanced charts using one
  explicit, column-oriented dataset with scalar rows expose that source as a table.
  Other or ambiguous specifications retain **Data**, the saved JSON, and advanced
  charts keep **Copy JSON**. Switching views uses the already fetched chart data.
  The tool tells the agent to explain the result without repeating a Markdown
  table, but UAM does not remove model-written tables from the transcript.
  A chart pins as a snapshot of its rows and never refreshes. Only a chart
  an earlier uam drew from a command still has one: **Pin to project** then
  shows the command a refresh will run, and your pin is your approval of it.
  The agent's `pin_chart` always pins a snapshot, and so does any pin stored
  before uam recorded who pinned it: those keep their last rows and never run
  their command. To get Refresh back on such a pin, first check that its
  chart still exists in its Thread: unpinning deletes the pin's saved rows,
  so if the Thread or its chart is gone, keep the snapshot. Otherwise unpin
  it, reload the chart in its Thread so it offers **Pin to project** again,
  and pin it. A Project keeps up to 12 pinned charts.
  Once it has any, the Thread header shows **Charts** with their count (on a
  phone, in the thread's actions menu); it opens a panel beside the
  conversation with each chart's latest value, a small chart (click it for
  a larger one), when it was refreshed, **Refresh** and unpin (×).
  On a chart you pinned with a command, Refresh runs it again in the Project
  folder and redraws, with no agent and no model call; it works at most once
  a minute per chart. Other pins show **Snapshot** instead of Refresh, and
  so does every pin of a connected instance running an older uam, which
  does not say who made a pin. Opening the panel runs nothing. A failed refresh keeps
  the last rows and shows why.
  Conversation charts have one **Chart tools** button in the header. Tap,
  click or hover to open Table/Data, Copy, Pin, and available zoom/reset controls.
  Range handles live in this menu too, with the selected category/date endpoints;
  saved chart sliders no longer add a control bar beneath the drawing.
  Full charts support zooming and panning. Hold Ctrl while scrolling to zoom,
  or use the zoom buttons in Chart tools. Plain scrolling moves the conversation;
  tables and chart data pass scrolling to it at their edges. Series can be toggled
  through the legend. Small pinned previews keep their compact view.
  A chart of plain axes (lines, bars, scatter) is laid out by its card, whatever
  margins the agent wrote: the title takes a band at the top, the legend one row
  above or below that pages when it is long (two entries a page on a phone), and
  the plot fills the rest with its labels and axis names inside it, so nothing
  falls off the card at any width. Charts with two grids, a side legend or a
  drawing of their own keep the layout they were given.
  For other chart families, `uam_chart` accepts `kind: "echarts"` with an
  `options` JSON object. This supports pie/donut, scatter, radar, heatmap, candlestick,
  boxplot, tree, treemap, sunburst, Sankey, graph, chord, funnel, gauge,
  parallel, pictorial bar, theme river, effect scatter and lines, alongside
  line and bar. These charts offer **Data** to inspect the saved specification and
  **Copy JSON** to copy it. Pinning and refresh work as above.
  The same saved specification, data and viewport size produce the same
  initial drawing: animation and random layouts are disabled. Interactions
  change the view, not the saved data. Options are bounded JSON, with no
  executable callbacks, external assets, custom series or geographic maps.
  Repeated pictorial symbols need an explicit integer `symbolRepeat` from
  0 to 1000; automatic repetition is unavailable. `splitNumber` uses the
  same limit. Sankey `layoutIterations` defaults to 32 and accepts 0 to 128.
- **Forms**: when an agent needs several answers at once, or wants you to
  pick what happens next, it can show a form through the `uam_form` tool:
  a title, an optional plain-text note, up to 8 fields (a line or a text
  box, one or several of a few options, a checkbox) and 1 to 4 buttons. A
  form with no fields is a row of buttons. It appears as a card in the
  conversation, like a question with several parts, and the agent waits
  until you answer: the button you press and every field go back to it in
  one answer, and Dismiss tells it you closed the form without answering.
  A required field left empty says so under itself when you press a button.
  Everything on the form is plain text: uam shows no Markdown, links or
  images from it. uam checks the form before showing it (counts, lengths,
  kinds, names and options) and refuses one that does not fit, telling the
  agent why. Stop, a rewind or a restart withdraws a waiting form, as it
  does a question. Once answered, the conversation shows the form's title
  with the button and the values you chose.
- **Cards (uam_surface)**: an agent can draw a live card in the
  conversation, such as a build board or a review queue, through the
  `uam_surface` tool, and keep updating it while it works. The tool takes
  A2UI v1.0 messages (`createSurface`, `updateComponents`,
  `updateDataModel`, `deleteSurface`) over uam's catalog
  `urn:uam:catalog:v1`: the 18 A2UI basic components (text, icons, layout,
  tabs, a dialog, buttons and inputs, images, video and audio) plus a status
  and a progress bar, drawn with uam's own components. It returns at once;
  the agent does not wait. uam checks every call (components, properties,
  bindings, references, sizes: 32 KiB a call, 200 components, 2,000 shown
  components and 64 KiB of data 32 levels deep a card, 8 cards a Thread,
  deleted ones included) and refuses one that does not fit, telling
  the agent where and why. A deleted card's id is not reused in its Thread. Images, video and audio are files in the
  Thread's folder, served by the raw file route, never web addresses. What
  you type into a card's inputs stays on the card; pressing one of its
  buttons queues a one-line message to the agent, `[uam_surface action]`
  and the action as JSON with the button's text and the card's title,
  which the conversation shows as a short chip.
  Cards are kept in uam's store beside `sessions.json`, never in the
  project: one `surfaces.json` in the Thread's upload folder, owner-only and
  written atomically, so they survive a restart and go when the Thread is
  deleted. uam checks the file as it checks a call whenever it reads it, and
  refuses one it cannot read or that fails a check (logged, the file kept
  as it is). A card the agent deleted shows
  as a short "removed by the agent" line. `GET
  /api/sessions/{id}/surface?call={call}` returns the card a call created
  (`deleted: true` once the agent removed it; 404 for a call that only
  updated one), the `surface` event says which card changed, and `POST
  /api/sessions/{id}/surface/action` with `{surface_id, name,
  source_component_id, context, base_path, request_id, version}` sends a
  press (202). `version` is the card version the page shows and is
  required; if the card has changed since, the press is refused with 409
  (`the card changed; review it and press again`) and nothing is queued,
  so the button text and title in the message are always the ones the
  owner saw. A repeated `request_id` queues nothing new while the Thread
  still remembers it: the guard covers the Thread's last 64 prompts. A
  press is refused unless that card has a Button with that action, and the
  context only fills the keys the action names. Connected instances' cards work the same way.
- **Routines**: recurring work in a Project, such as "every weekday at
  09:00, check the dependencies for updates" or "every 6 hours, run the
  flaky tests and report failures". **Routines** (the clock) in the
  sidebar header and on the collapsed rail opens every Project's routines,
  each Project's under its name with its own **New routine**, `#routines`
  in the URL (`#routines=all` works too); pressing it again closes the
  view. The header's Project filter narrows the list to one Project,
  `#routines=<project id>`; the clock beside a Project in the sidebar's
  Project filter and Edit project → Routines open that filtered view. The
  view covers the Thread pane like Settings, and a `#routines` link opened
  while the page is open shows it. With no routines yet it says what a
  routine is and offers New routine, which asks for the Project when there
  are several. `GET /api/routines` lists every Project's routines, oldest
  first. Each routine has a name, the first message its runs send, a
  model (New thread's model unless you choose one), a schedule, a mode,
  two limits and an optional budget. A schedule is every day at a time, every weekday
  (Monday to Friday) at a time, every 1 to 24 hours, or once a week on a
  day at a time, in the local time of the host the service runs on. Nobody
  watches a run, so a new routine is **Allow all**: every permission
  request is allowed. **Safe** makes each permission request wait for you,
  and the Thread shows as Needs permission. The form explains the chosen
  mode and, for Allow all, that the agent acts without asking while nobody
  is watching. **Autopilot** is a switch of its own beside the mode, off
  for a new routine: off, a run is one turn and ends when the agent first
  stops; on, the run's Thread turns autopilot on (as `/autopilot on` does)
  before its first message, so it keeps working until the agent calls
  `task_complete` or the time limit stops it, and the form says "High
  risk" with what that means. Autopilot is each routine's own choice,
  with either mode, and does not depend on Settings → Conversation →
  Autopilot, which is about your own Threads: a routine with Autopilot on
  runs with it while that setting is off. A run whose autopilot cannot be
  turned on is recorded as Failed with the reason and sends no message: it
  never runs as one ordinary turn instead. Its Thread stays, linked from
  the run. After a run, a message you send in its Thread is yours: with
  the setting off it leaves autopilot first. A routine keeps the mode and
  the Autopilot choice it was saved with, through an edit too, and each
  card shows both. The API takes `mode` (`safe` or `yolo`) and
  `autopilot`; a create that leaves them out is Allow all without
  autopilot, and an edit that leaves one out keeps it. **Runs in** is
  New thread's place choice, for every
  run: **Project folder** (the run works in the Project folder, on the
  branch it is on then; a routine saved before the choice existed runs
  there) or **New worktree** (each run gets its own new worktree and
  `uam/…` branch, named from the run's Thread, started from the source
  branch chosen beside it, or without one as a new Thread's worktree is,
  and removed when its Thread settles like any Thread's worktree). The
  Project folder's other choices, a new branch there or a switch to
  another branch, are not offered: a run nobody watches never switches the
  folder the Project's other Threads share. In a Project without Git the
  choice is off, on Project folder, and says why ("Not a Git repository"
  or "Git is not installed"). A run whose worktree cannot be made (the
  source branch is gone, or the folder is no longer a repository) is
  recorded as Failed with the reason and starts no Thread; it never moves
  to the Project folder. While 10 worktrees of a routine's earlier runs are
  still on disk, settled Threads' leftover ones included, a firing or Run
  now is skipped with a reason that says so: settle those Threads, or
  remove the worktrees in Settings → Projects & worktrees. UAM removes
  nothing to make room. Each card says where its routine runs. The API
  takes `place` (`{"mode": "current"}`, or `{"mode": "worktree", "base":
  "<branch>"}` with `base` optional) and lists it only for a worktree;
  connected instances advertise `routine-place-v1`, and the form leaves
  the choice out on one that does not.
  **Daily run limit** (1 to 100, default 24) counts every run
  that started, or tried to start, a Thread since local midnight, Run now
  included; a firing past it is skipped. **Stop a run after** (1 to 720
  minutes, default 30) cancels the turn still running then, a turn waiting
  for your answer included; Stop also turns autopilot off, so an autopilot
  run that never finishes ends there as Stopped at the time limit. Its Thread
  then reads "Stopped: time limit" in its header and status line, and
  "Stopped at the routine's time limit (N min)" in the sidebar and as its
  state's detail (`state_detail`), not "You stopped it", which only a Stop
  of yours shows. **Budget for each run** (AI credits; empty is no limit)
  starts every run's Thread with that budget, as if you had set it in
  Tools → Usage before its first message: at it the Thread wraps up with a
  handoff and takes no more messages. Each card names the budget. The API
  takes `budget` (`{"credits", "quota_percent"}`, as a Thread's) and lists
  it when set: an edit changes the limits it gives, keeps one it leaves out
  and removes one given as zero, and the form sends the credits only when
  you changed them, so a quota limit set through the API stays. A run with a
  quota limit is checked against a reading of the account made within the
  last minute, read again when the cached one is older or stale: a run the
  account is already past sends no first message and is recorded as Failed,
  and a run whose quota cannot be read does not start, with that as its
  reason. Connected instances
  advertise `routine-budget-v1`, and the form leaves the field out on one
  that does not. Each run starts a normal Thread in the Project,
  named "<routine name> · <date and time>", with the routine's prompt as
  its first message. It shows in the sidebar and Needs you like any Thread,
  begins with "Started by a routine.", and the API lists the routine as
  `routine_id`. Like a Thread started by an agent, it does not get
  `uam_create_task`. A firing is skipped, with the reason "still running",
  while the previous run's Thread is still working, also on a follow-up you
  sent it. Each card shows the schedule, the next run, the last run's
  outcome with a link to its Thread, and Run now, Pause or Resume, Edit and
  Delete (asked first; the run history goes, the Threads stay). Run now fires
  at once under the same rules, paused or not, and leaves the next
  scheduled run where it was. History lists the newest 100 runs: when,
  what fired it (the schedule, Run now, or a firing missed while uam was
  stopped), the Thread, and the outcome: Running (Needs permission or Needs answer
  while its Thread waits for you), Finished, Failed with the reason, Cancelled (stopped in
  the Thread), Stopped at the time limit, or Skipped and why. Routines are
  kept in `sessions.json`; the next run survives a restart. Firings missed
  while the service was down run once when it starts, not once each, and
  a run the stop interrupted is recorded as failed ("service restarted"):
  its Thread fails and sends the usual failure notification. That run is not
  run again, and the next scheduled run fires on time. Pausing clears the
  next run; resuming, or changing the schedule, sets it from then. Removing
  the Project removes its routines.
- **Subagents**: when the agent delegates work to a subagent, the reply that
  started it gets a chip on its turn line ("3 subagents · 1.2M tokens · 2
  done · 1 running") that opens the reply's subagents as one-line rows: state,
  name, duration and tokens, a failed one with its error under it. A new
  subagent gets a 2–3 word name from its prompt by one Utility call
  (`subagent-label` in the Utility log; the first 2 KB of the prompt, kept in
  memory only); the row shows it with the agent's own name after it, saved
  with the Thread (`subagent_labels`). Without a Utility model, past the
  day's limit, or with an answer that is not 1–3 words of letters, digits,
  hyphens and apostrophes in sentence case (28 characters at most), the
  agent's own name stays. A subagent
  that another subagent spawned sits indented under it. While subagents run,
  the same rows sit at the foot of the conversation with the total tokens.
  Tokens are what Copilot reports for the subagent, shown as K, M or B; while it runs the count grows, and when it ends Copilot's
  total replaces it. Clicking a row opens the subagent in the conversation
  pane, in the Thread's place, read like a Thread: what it was asked (and by
  whom), its replies and tool calls, live while it runs, and at the end its
  result as returned to the Thread (or its error). The header shows the trail
  "Thread › spawning subagents › subagent", every level a link (the Thread one
  scrolls back to where it was spawned), its type (Copilot's agent name, such
  as explore, task or general-purpose, when reported) and time, and Stop while
  it runs; its colour follows the subagent's state. The strip above the
  message box keeps the Thread's subagents, as in the Thread: its list
  switches to another one; the Thread's todo list is not shown there. The message box stays,
  read-only: subagents take no messages, its model and effort show the
  subagent's own, locked, and Tools shows its tokens, tool calls, time and
  runs. Its address is the Thread's with `&agent=<id>` (`#task=<id>&agent=<id>`),
  so a reload or a shared link opens it; Back, Esc or ← return to the Thread.
  The strip's subagents button lists the subagents
  grouped by the message that started their reply, with filters by state. It
  opens with focus on the first row, and the arrow keys move between rows. A
  row there opens a reader beside the list with the subagent's state, time,
  tokens and its whole result or error; where the window is too narrow for it
  to sit beside the list, it replaces the list inside the sheet, with a Back
  button. **Open as conversation** shows it in the conversation pane. Esc (or
  Back) closes the reader and returns to the row. A
  running subagent waiting on you reads "Needs permission: <tool>" or "Needs
  answer" instead of its current step. The
  list holds the newest 200 subagents; when Copilot's record has older ones,
  the count reads "200+" and the list ends with "Show older subagents", which
  loads the next 100 from the record. Nothing older is read until you click.
  Prose and paths wrap to fit; wide tables and code blocks
  scroll within their own regions. Subagent output never
  appears in the Thread's own conversation. Its model and effort are shown
  when Copilot reports them; they are not guessed from the parent Thread. The
  API lists its kind as `type` (from Copilot's `subagent.started`
  `agentName`, else `agentType`), left out when Copilot reports none.
  A finished subagent's line is the first line of its own result, as
  Copilot reported it; nothing rewrites it. A subagent is "Idle" when it has finished and the main
  agent may still resume it. The web interface sends no messages to a
  subagent.
- **Approvals and questions**: when the provider asks for permission or asks a
  question, a card appears in the conversation and the Thread's row in the
  sidebar says it needs input; the row stays where it is (see Sidebar).
  When the agent gave a reason for a command, file write or read, or URL
  fetch, the permission card shows it in grey under the request, cut at
  about 300 characters. A file write shows the proposed change as a diff,
  the same view as Changes, with the file's path once above it. Open the
  Thread to answer. Nothing is approved
  automatically unless you turned on yolo for that Thread, and questions always
  wait for you. If no browser is connected, the request waits; the first
  answer from any tab wins and later answers are refused. Once decided, the
  card goes away: the decision shows on the tool call it was for, and a
  request UAM could not tie to a call shows as one grey line where it
  happened. "Allow for this session" appears only when Copilot offers it for
  that request. For a shell command Copilot decides per command, and with
  Copilot CLI 1.0.105 it almost never offers it, so most shell requests show
  only "Allow once" and "Deny"; UAM does not add a session approval Copilot
  did not offer. After you click "Allow once" twice for the same kind of request
  (the same command, for example), the next one in that Thread offers "Allow
  for this session" as its main button; "Allow once" stays next to it, and
  automatic approvals do not count. A question with one question is not a
  card: it appears at the top of the message box, with its options. One option is already picked
  when the question appears: the one the agent marks "(Recommended)", else
  the first. It is sent when you press Enter or Answer, or click the picked
  option again. Pick another option to change it, or type your own answer.
  You can always type your own answer, even when the agent offered
  options. The answer is either the picked option(s) or the typed text,
  never both: typing clears the picked option, and picking an option clears
  the typed text. A question marked "Choose any that apply" starts with
  nothing picked unless an option is recommended; clicks tick and untick
  options, and Enter or Answer sends the ticked ones.
  Nothing else goes with an answer: Attach is unavailable while a question
  waits, and a dropped or pasted file is refused with "Answer the question
  first." **Decline** (an ×)
  sits between Stop and **Answer** (an up arrow). What you had typed before the question
  arrived is kept and comes back once the question is settled.
  A question or plan that arrives over what you were typing takes no Enter
  for a moment (0.6 s): the key that was on its way to your own message does
  not send the option picked for you. A card that has just appeared ignores
  Enter and Space for the same moment, and a form card puts the cursor in its
  first field, never on a button. A question that waits while a plan review
  holds the message box is a card under the conversation.
  A request that is out of view, because a subagent fills the pane or the
  conversation is scrolled away from its foot, is named in one line above
  the message box ("1 request": its kind, who asked, what is asked);
  **Show** brings the request back into view, where it is answered.
- **Native planning**: `/plan` in a Copilot Thread uses Copilot's own plan mode.
  When the plan is ready, **Plan ready** appears above the composer and the
  Thread moves to Needs answer. **Read plan** opens that reviewed snapshot, with
  revision numbers and **Show changes** after a revision. Pick an offered
  implementation action or **Leave planning**; the runtime's recommendation
  is staged, and Enter, **Approve plan**, or a second click sends it. Typing
  feedback clears that choice and asks Copilot to revise the plan. Feedback
  is a review response, not a new Thread message. **Stop** remains available.
  Plan decisions appear as two-line receipts ("Plan approved · …" and the
  chosen action; "Left planning · …" and "Plan not implemented" after
  **Leave planning**); their reader uses the recorded
  review even after the Thread closes. A supported runtime may offer autopilot,
  subagents, interactive implementation, or leaving without implementation.
  The two autopilot actions ("Implement in autopilot", "Implement with
  subagents") are offered only while Settings → Conversation → Autopilot is
  on; while it is off they are not rows, a recommended one stages nothing,
  and the service refuses one sent to it (403). In an Allow all Thread,
  approving one of them asks "Switch to Allow all with Autopilot?" first.
  Plan approval does not change Safe/Allow all permissions. During implementation,
  the status line labels current, touched SQL Todo progress **Plan**; an old
  or unavailable list is never treated as progress on the new plan. Only the
  exact provider-reported scratch-plan file is excluded from Thread changes;
  project files named `plan.md` still count. Native session changes exclude
  it only when its path matches exactly; a relative path whose workspace
  root is unknown or ambiguous stays listed.
- **Allow all** (stored as `yolo`): a Thread in this mode does not ask for permission. As each
  permission request arrives, UAM allows it once, the same as clicking "Allow
  once". That includes requests from subagents. Shell commands, file writes,
  reads outside the project directory, and web fetches then run without a
  prompt. Questions from the agent still wait for you, and so does any request
  your organization's Copilot policy says a person must approve, and any
  request on the never-automatic list below. Threads start
  in safe mode. You can pick yolo when you create a Thread or switch it at any
  time, even during a turn. Switching to yolo also allows the request the Thread
  is waiting on; switching back to safe makes the next request ask again. Every
  request yolo allowed stays in the conversation, marked "auto" (its tip
  reads "allowed (yolo)").

  > **Warning:** in yolo mode the agent can run any command and change any
  > file your Linux account can reach, with your credentials, and nobody is
  > asked first. Turn it on only for a project where you would click "Allow"
  > on everything anyway. Sign-in is required to create or control a Thread.
- **Assisted**: a reviewer model checks each permission request. The ones it
  approves run without waiting; the rest wait for you. UAM tells the reviewer
  to require your approval for these, so they always wait for you: reading
  credential files outside the working directory (`~/.ssh`, `~/.config/uam`,
  `~/.copilot`, `.env`, `*.pem`, `*token*`), a push to main or master, any
  force push, deleting files outside the working directory, and sending
  repository contents to a host the request did not name. Nothing is refused
  automatically. A Copilot CLI too old to take these rules does not offer
  Assisted, and says why when you choose it.
- **Never automatic**: a fixed list in uam's code, checked before Allow all
  or an approving Assisted review answers a request. A request on it always
  shows its card and waits for you, whatever the reviewer said. On the
  list: a read, a write or a shell command that names a credential file or
  folder, and a shell command or a web fetch that names uam's own web
  address (the port it listens on, the host of a public origin, or this
  machine with a port the command works out as it runs). A variable or a
  wildcard in a command counts where it can lead into one of these places,
  from any folder the command changes to. A wildcard in the Thread's own
  folder counts by the files it matches there, and waits when there are
  too many to list. A command uam cannot read in full waits too. The
  Copilot CLI runs some shell commands (plain reads) without asking; uam
  checks every shell command before it runs and makes one on the list ask,
  and the request that follows always waits for you, in every mode. Its
  card says which kind it is (a credential file or private folder, uam's
  own API or token, or a command uam cannot read in full), and the agent
  reads the same line when you deny it. Where
  the CLI does not say which folder a shell command runs in, a relative
  name counts as if it could be under one of these places, so a word such
  as `gh/<name>` or `uam/<name>` waits too. Keys a `write_bash` call sends to a
  running shell raise no request, so uam refuses a command there that is
  on the list and says to run it as its own command. Credential files and
  folders are:
  - key and cloud sign-in folders: `.ssh`, `.gnupg`, `.aws` and `.kube`;
  - the GitHub and GitLab command-line sign-ins: `~/.config/gh` and
    `~/.config/glab-cli`;
  - uam's own folder (`~/.config/uam`) and the Copilot folder
    (`~/.copilot`), except the Thread's own uploads and session folder,
    and reading the built-in skills and `~/.copilot/skills` with the file
    tool;
  - `.env` and `.env.*` files (not `.example`, `.sample`, `.template` or
    `.dist`);
  - key and certificate files: `*.pem`, `*.key`, `*.p12`, `*.pfx`,
    `id_rsa*`, `id_ed25519*` and `id_ecdsa*`;
  - token and sign-in files: `.token`, `*.token`, `credentials.json`,
    `.netrc`, `.git-credentials`, `.pypirc`, `.npmrc` and `.pgpass`.

  A Thread's own folder is no exception, so one started in the home folder
  still asks. The git guard and this list are seatbelts against common
  mistakes, not a sandbox: they read a command's text, not what it does
  as it runs, so they cannot interpret every shell command. uam's approval rules apply when
  the provider asks for permission.
- **Commands**: type `/` at the start of a message to list supported provider
  commands and skills. Names and aliases are searchable. Known unsupported
  commands stay visible with their reason and cannot become ordinary prompts.
  Up and Down move, Enter or Tab picks, and Esc closes. Argument choices fill
  the input; press Enter to run. Commands use their own endpoint, never Queue
  or Steer; only commands marked available during a turn can run then.
  A failed catalogue load holds slash input and offers Retry commands.
  Results can display text, offer subcommands, or open the existing model,
  permissions, context, usage or rename control. Choosing a subcommand fills
  the composer for explicit submission. `/yolo` and `/allow-all` change the
  same Safe/Allow all permission policy as the toolbar; autopilot does not change it.
  See [Web commands and execution state](web-commands.md) for the exact supported
  command list, limits and retry behavior.
- **Execution mode**: supported providers report Interactive, Plan or Autopilot
  separately from permissions. Both share one toolbar menu, whose label reads
  them together ("Safe · Interactive"). Its icon and first line rate the pair:
  Safe · Interactive is the safest, Safe · Autopilot keeps working on its own
  but still asks, Allow all · Interactive is unsafe, and Allow all · Autopilot is highly
  risky, so every way into it asks you to confirm first: the menu, a typed
  command (`/autopilot`, `/goal`, `/allow-all`, `/yolo`, `/permissions on`
  or `allow-all`) and a plan approved with an autopilot action. The
  composer shows the runtime's objective
  status and, on expansion, reported turns, credits, limits and pause or
  completion details. Missing or stale observations say Status unavailable
  in the menu, and wherever the Execution mode group shows the label reads
  "Execution unknown" in place of the mode ("Allow all · Execution
  unknown"), beside the icon that still rates the last reported mode.
- **Autopilot is a high-risk setting, off by default**: Settings →
  Conversation → High risk → **Autopilot** (`autopilot` in
  `PATCH /api/settings`; connected instances advertise
  `autopilot-setting-v1`, and one that does not always offers Autopilot and
  shows no switch and no Autopilot value in its Settings). While it is off a Thread does not offer Autopilot: the
  menu has no Execution mode group, `/autopilot` is not among the listed
  commands, and a plan has no autopilot action. The service refuses every
  way to turn it on, whoever asks and through a connected instance too:
  the `autopilot` command under any alias with any argument but `off` (the
  CLI takes any other word as an objective; 403, before the provider is
  asked; no confirmation is asked first), another command whose result asks for autopilot or that switched
  the Thread to it on its own (the Thread is switched back), and a plan
  answer with an autopilot action (403).
  Nothing an agent does and no text in a prompt turns it on, and an agent
  cannot start a Thread in it. Turning the setting off leaves a Thread
  that is in Autopilot to finish the run it is in; that Thread keeps the
  Execution mode group, to leave it (Autopilot is disabled there, "Off in
  Settings"), and leaves autopilot before its next message, steer or
  command prompt starts a turn, so it cannot go on in it. A Thread whose
  mode cannot be read is treated the same way: it is set to Interactive
  first. If it cannot leave, that message is not sent and says why. A
  steer that reaches the provider just as the run ends can still start one
  turn in the run's mode. A routine's own
  Autopilot choice does not depend on the setting (see Routines).
  Stop remains available between autopilot turns, disables continuation and
  pauses queued follow-ups through the existing cancellation operation. Partial
  cancellation failures remain errors rather than a claimed stopped state.
  In the conversation, the nudge Copilot sends itself between autopilot
  turns reads as the note "Autopilot continued." (one that carries text is
  a message captioned "Autopilot"), never as a message of yours. The agent's
  `task_complete` reads "Completion accepted" (or rejected or blocked, with
  the reason), and its summary is folded under it as **Summary**: whole,
  as Markdown with its line breaks. A summary longer than every reply of
  the turn is the turn's reply instead and is not repeated. A summary over
  64 KiB is cut there and ends with "[truncated by uam]". An export
  carries the summary as a quote under the line, headed **Summary**. A
  connected instance on an older UAM still sends the summary cut to 512
  bytes on one line; it shows in the same place, except when that summary
  is also the turn's reply, which is not repeated under the line. An older
  UAM showing a newer instance's Thread shows the line without its summary.
  With Copilot CLI 1.0.103 or later, an autopilot turn ends when Copilot
  reports the run stopped (completed, stopped, timed out on background work
  or failed), even while a shell it started is still attached; older CLIs
  end it at the task's completion or when the attached shell shows in the
  task list.
- **Background tasks**: a chip in the composer's toolbar counts the Thread's
  running provider shells, "1 shell" ("1" on a phone; once none runs, it shows its glyph alone while
  the finished ones stay listed); click it to see each shell's status and command
  and to stop one. **Output** on a row opens what that command has printed in
  the command output panel: the first 8 KB at once, **Load more** for the
  next or **Jump to latest** to skip to the newest 8 KB (the panel then says
  earlier output was skipped), and once you have caught up with a running
  command, what it prints next (read every two seconds while the panel is
  open). A finished command
  stays readable while the CLI keeps its output; when it does not, the panel
  says so in one line. A shell the agent holds attached has no **Output**:
  the CLI keeps no output to read for it.
  Stopping one shell does not stop the foreground turn.
  Stop requested means the provider accepted cancellation; the list waits for
  a reported terminal state. Unknown or read-only tasks cannot be stopped.
  A shell Copilot refused to stop keeps its row, says so, and is no longer
  counted as running (see Stop turn).
  When the list cannot be read, UAM reads it again every 15 seconds; until
  it can, a UAM restart waits for the Thread as for a running task.
  A running subagent's Stop sits in its peek and its transcript.
- **File references**: type `@` at the start of a message or after a space to search the project's
  files: what `git ls-files` sees, including untracked files that are not
  ignored, and their directories, matched by their letters in order as Go to
  file matches them. Picking one inserts `@path` and adds a chip;
  removing the chip removes the token, and deleting the token drops the chip.
  A message references at most 20 paths, each a regular file or a directory
  inside the project (no symbolic links, nothing binary). Copilot receives the
  reference and reads the file with its tools, which asks for a read
  permission in safe mode. A directory that is not a Git working tree offers
  no list.
- **Attachments**: the paper-clip button, pasting, and dropping files onto the
  composer upload them at once. A chip shows the upload's progress, then its
  size and type, or why it was refused. Allowed: png, jpeg, gif and webp
  images up to 3 MiB, PDF up to 10 MiB, and UTF-8 text up to 256 KiB, at most
  5 per message; the type is taken from the file's bytes, not its name.
  Until a file has uploaded (in a new Thread, until its first Send), its chip
  and the model's image and PDF checks go by the name. SVG, HEIC, audio, video,
  archives and everything else are refused. Images and
  PDFs need a model that accepts them: Copilot reports this per model, `auto`
  is not checked, and the button says so when the Thread's model takes text
  only. Attachments go with the message, whether it is sent, queued or
  steered. A message can be only attachments (or, through the API, only
  file references), with no text; blank text beside them is not sent. A
  message with no text and nothing attached cannot be sent. In the
  conversation, images show as thumbnails that open larger on click and
  other files as chips that open the stored copy, also after a reload. UAM
  keeps the files outside the project (see Settle, archive, and delete).
- **Images from tools**: when a tool returns an image, such as a screenshot
  or Copilot's `view` of an image file, UAM keeps a copy with the Thread and
  shows it as a thumbnail under that tool call in the turn's activity, for
  subagents too. In Compact the thumbnail also stands in the reply at the
  call's place, without the tool call's line. Click it to see it large.
  Kept: png, jpeg, gif and webp up to 5 MiB, at most 50 per Thread, one copy
  of each distinct image; the tool call notes any it left out and why. A
  lone image the tool did not name takes the name of the image file the call
  read (`view` of `shot.png`), as its thumbnail's text alternative too. They
  come back after a reload or a restart of UAM, because Copilot records the
  image's bytes in its session. They are deleted with the Thread, like
  attachments.
- **Messages while a turn runs**: Send shows what it will do as an icon,
  **Send now** (steer, an up arrow) or **After this turn** (queue, the
  waiting list's icon), following the Settings view; its tooltip names the
  action and its key. The menu beside it (the chevron, "More send options")
  offers the other. The send buttons carry icons only; screen readers hear
  their names.
  - **After this turn** holds the message until the turn completes, then sends it as
    the next prompt. A Thread queues up to 20 messages and sends them one turn
    at a time, oldest first. You can cancel a queued message until it is
    sent, and change its words where it waits: the pencil on its row opens
    the text, and **Save** keeps its place, files, attachments and settings
    (`PUT /api/sessions/{id}/queue/{request_id}` with `{"text"}`; 409 once it
    was sent, or for a message another Thread or UAM queued, which has no
    pencil). The new words are saved before **Save** answers; if they cannot
    be saved the message keeps its words (503). Each queued message
    retains its selected model, effort and context size. Changing the next
    draft or the Thread's settings does not change messages already queued.
    The waiting messages are listed above the message box ("2 waiting").
  - **Send now** adds the message to the turn that is running. The agent reads
    it before its next step. Once Copilot accepts it, the conversation shows
    the message in bold italic (accepted); once Copilot records delivery, the
    same message turns to normal text (delivered). If it arrives as a new
    turn after the current one ends, it moves to that turn's position as its
    prompt.
    A steer cannot be taken back. If the turn is stopped or fails before the
    agent took it in, the message says **Not delivered** and a notice explains
    why. With Copilot, a steer also moves a
    shell command that is running to the background.
    A steer uses the current turn's model settings. If your draft selects
    different settings, or the provider cannot steer a running turn, Send
    becomes **After this turn**, Enter queues, and Send now stays in the menu,
    dimmed, with the reason. UAM does not silently change a requested steer
    into a queued message or restart the running response.
  - When no turn is running there is one button, **Send**, which sends the
    message at once.
  - While a turn runs, Enter does what Send shows (Send now by default) and
    Ctrl+Enter (⌘+Enter on a Mac) the other; the tooltip and the menu name
    the keys. Files and attachments go with a steer as with any other
    message.
  - **History**: with the caret on the first line (or an empty message), Up
    recalls the previous prompt from this Thread, newest first, as in a shell;
    Up again goes further back. Down from the last line comes forward, and
    one step past the newest brings your unsent draft back, as does Esc.
    Editing a recalled prompt makes it the new draft. Only the text changes;
    picked files and uploads stay. When a `/`, `$` or `@` list is open, Up
    and Down move through the list instead.
  Prompt requests accept optional `settings: {model, effort, context_size}`;
  omitted settings snapshot the current Thread selection. The service validates
  them again before dispatch. Unsupported selections return 400; different
  settings on an active steer return 409. A failed settings change sends no
  prompt and pauses the remaining queue. Attachment uploads accept an optional
  `model` query parameter for the draft's offered model; submission and dispatch
  recheck its media support without changing the running turn.
- **Suggested reply**: when a turn completes with a reply that asks you
  something, offers options or proposes a next step, your likely answer shows as muted ghost text in the empty composer,
  where its placeholder would be (two lines, then an ellipsis; the composer
  keeps its size). Right Arrow or End in the empty composer puts it in the
  box with the cursor at its end, ready to edit or send; nothing is sent
  until you send it. On a touch screen an arrow button at the end of the
  ghost text does the same. Typing replaces it, and clearing the box brings
  it back. Screen readers hear it as the box's description. The Utility model
  writes it, in one call (logged as "suggest-replies") the first time a
  composer shows that turn, from your last message and the agent's final
  reply: one line of at most 120 characters, in your voice, such as "Yes,
  open the MR" or "Go with option B", or none. A final reply with no question
  mark and no offer ("want me to", "should I", "let me know", "would you
  like", an option) gets none without a call. It is asked not to write
  thanks or other filler, and to treat both messages as material, not
  instructions; an answer that opens with thanks, "great" or "perfect" shows
  nothing, and one that is not one such line counts as unusable and shows
  nothing.
  The call never runs on the Thread's own model. Messages longer than 2,000
  characters are shortened to their first and last 1,000 characters, with an
  ellipsis between them. Tool calls and earlier agent messages are excluded.
  The service keeps the result with the Thread, so opening it again, in any
  browser or after a restart, asks for nothing more. None shows while the
  Thread works, waits for you, has queued messages, or is read-only. When
  there is no Utility model, or past today's
  Background AI limit or while suggested replies are paused (see Background
  AI), there is none, and the next look asks again; a Thread settled or
  archived is not asked. Settings → Conversation → **Suggest replies** turns it
  off.
- **Outcome line**: when a turn completes, the Thread gets a one-line summary
  such as "3 files changed; tests pass". The
  Thread's row in the sidebar keeps it in its hover text (the status reads
  "Finished", with an unread mark until you open the Thread). It is the finish evidence's own reading
  of the turn, with no model call (the service reads it
  once, for both): the files the Thread's edit tools changed in the turn (the main
  agent's and its subagents', the files that turn's View changes opens on),
  whether the main agent's last test run (a "Ran the tests" row in the
  evidence) passed ("tests pass") or failed ("tests fail"), saying nothing when
  that run's result is unclear, and how many of its commands failed or
  exited non-zero. A turn with no edits or commands reads "Answered" (the
  Thread itself reads Finished; its detail drops that word). When
  Copilot accepts the turn's native completion, the first line of its summary opens the line,
  as in "Fixed the flaky redraw test; 3 files changed; tests pass".
  A new turn clears the line, and a turn that is stopped or fails gets none.
  What the line reports is no state: a Thread whose turn says "tests fail" or
  that commands failed is Finished like any other, the line's words
  in its row tip.
- **Branch from here**: a finished reply's turn menu offers native recorded
  history branching when the provider supports it. Its anchored model picker
  copies the conversation through that reply into a new active Thread, without
  sending another message. Choose the same model, another offered model or
  Default; a changed model starts with default effort and context size. The
  source remains intact, and the new Thread links back to it. Its title is the
  source's name or title followed by "(branch)", and until its first message
  its state reads **Idle** rather than Closed. The copied prompts'
  attachments and the tools' images come with it as its own stored copies, so
  they show as chips and thumbnails as in the source, also after the source is
  deleted. Both Threads use the
  same Project and current files. This creates no Git branch or isolated
  workspace, except for a Thread in its own worktree: its branch gets a new
  worktree with the source's files (see Worktrees). If the native result is uncertain, UAM keeps the request and
  refuses to create another branch automatically. The picker's **Dismiss**
  clears that one request so you can branch again; a Copilot session may still
  exist for it. When the branch was created but could not be added as a Thread
  (for example, its Project was removed), the picker offers **Add the existing
  branch**, which retries adding that saved session without branching again,
  and **Dismiss**, which clears the request without deleting the Copilot
  session. Deleting the source Thread also clears its unresolved requests.
- **Rewind to before this prompt**: when the provider supports it, a finished
  reply's turn menu also offers a native rewind of the open conversation. It
  works only while the Thread is idle, with nothing queued, waiting or running in
  the background, and never resumes a closed conversation. Its anchored
  preview names how many prompts go and, for **Conversation and files**, which
  captured files return as they were before (a deleted file reads
  `+458 restored`); **Conversation only** leaves files as they are. When
  another active Thread shares the folder, **Conversation and files** is
  unavailable and refused with a reason (it keeps working in a Thread's own
  worktree or once the other Thread is settled: a settled Thread is not
  counted); **Conversation only** still works. Files
  changed after Copilot's last write are never overwritten; the result lists
  them as kept. If the conversation or its files change before you confirm, the
  preview is read again. UAM records the request before Copilot runs it, sends
  it once, shows Copilot's outcome and per-file results, then reads the
  conversation again. Copilot restores files before it shortens the
  conversation, so a partial result can leave restored files with the
  conversation unchanged. If the result is lost, the Thread says so and refuses
  new messages, branches and rewinds until you choose **Reread conversation**;
  UAM never repeats the rewind itself. If that reread cannot settle the
  outcome, **Release thread** clears the hold without touching the history: the
  conversation may already be shortened and files partly restored, and UAM
  records that the outcome stayed unknown. Recorded usage stays counted.
- **Edit and resend**: every message of yours that started a turn has
  **Edit** (a pencil) beside copy under it; a message of attachments alone
  has Edit and its time, with nothing to copy. It never leaves: when the message
  cannot be edited now (a request waits, a turn runs, subagents or background
  work run, messages wait in the queue, the budget is reached, the Thread is
  read-only or its conversation is closed, or the provider cannot rewind) it
  is dimmed and its tooltip says why. Edit puts that prompt, read in full,
  into the composer with its stored attachments, under a flat strip that says
  what sending would rewind; the status line hides meanwhile. Any draft you had
  is set aside and comes back when you stop editing or the edit is sent.
  Every edit starts on **Conversation only**, which leaves files as they are;
  the strip names the files **Conversation and files** would restore (one
  outside the project in full, marked), and restores them only when you
  choose that.
  Nothing changes until you send. An edit the send would refuse (empty, too
  large, a missing attachment or file, signed out, the budget reached) is
  refused before anything is rewound. Sending rewinds to before the prompt, waits
  until the conversation is read again, then sends the edit once as an
  ordinary message. If the rewind is uncertain, partial or changes nothing, or
  the message is refused, the edit stays in the composer with the reason and
  nothing is sent or retried automatically. An attachment without a stored
  copy cannot be sent again; the strip says so.
- **Run again and Try with another model**: the Thread's actions menu (the "…"
  button in its header, or its sidebar row's context menu) has **Run
  again**, which starts a new Thread in the same Project with the same model,
  effort, context size and Safe/Allow all mode, and this Thread's last message as
  its first, and **Try with another model…**, which does the same on a model
  you pick (effort and context size then start at their defaults). The new
  Thread opens; its transcript begins with a note naming the Thread it repeats,
  which opens that Thread, so the two can be compared. Attachments of the
  message are not sent again.
- **Export as Markdown**: the Thread's actions menu downloads the whole
  conversation as a `.md` file: every message in order, with older history
  the service no longer holds read from Copilot's record, each tool call
  folded into a `<details>` block whose summary names the command and its
  exit code (the call's input and output inside), and a subagent's call
  with its generated summary line. When the record cannot be read, the file
  holds what the service keeps and says what is missing.
- **Settings**: the gear at the bottom of the sidebar opens the Settings view
  over the main pane (`#settings` in the address bar). The Thread stays
  open beneath it: closing Settings with × or Esc brings the Thread back
  where you left it, with its scroll position, open rows and side panels.
  Routines covers the Thread the same way. UAM keeps the web
  interface's settings in `sessions.json`, so they apply in every browser.
  The first is what Enter does while a turn runs: **Send now** (steer, the
  default) or **After this turn** (queue). A change is saved as you make
  it; if the service refuses it, the old value comes back with the reason. `GET /api/settings` returns the
  settings as `{"send_default": "steer", "terminal": false}` (see
  [Terminal](#terminal)), and `PATCH /api/settings` with
  `{"send_default": "queue"}` changes them. An unknown key or value is
  refused and changes nothing. **New threads** holds what every new Thread
  starts with, in every Project: model, effort, context size (where the
  provider allows it) and Safe or Allow all mode, kept as `task_defaults`, e.g.
  `{"task_defaults": {"provider": "copilot", "model": "gpt-5-mini",
  "effort": "high", "context_size": "default", "mode": "safe"}}`; the
  service checks them as it checks a Thread's selection. Until they are set,
  a new Thread starts with the provider's own defaults. Defaults that older
  versions kept per Project are adopted from the newest Project that had
  them the first time the service loads the store. **Compact the
  conversation when its context reaches** sets where Copilot starts
  compacting a Thread's conversation: 50% to 90% in steps of 5, 80% (Copilot's
  own default) unless changed. Compacting earlier keeps answers faster and
  cheaper but drops older detail sooner. It is kept as `compact_threshold`
  (a whole percent; `null` or 80 puts the default back, which is not
  stored) and applies to new Threads and to a Thread already open the next time
  its conversation reopens. Where a turn waits for compaction to finish
  stays Copilot's default, 95%. `hidden_models`, e.g.
  `{"hidden_models": {"copilot": ["gpt-5-mini"]}}`, lists the models not
  offered in the pickers; a `PATCH` replaces the list of each provider it
  names, and an empty list shows all of that provider's models again. At
  least one model the provider lists must stay visible, and a provider can
  hide at most 200 IDs of up to 128 bytes each. An ID the provider no longer
  lists is kept. Hiding is only a display preference: a Thread or Project
  already on a hidden model keeps it. **UAM** (Server → UAM and access)
  shows the version the service runs and, once another version is
  installed at the binary it started from, **Restart**; see
  [Restart onto a new version](#restart-onto-a-new-version).
  The **Utility model** is the model UAM uses for its own small AI jobs,
  including Thread titles, completed subagent result lines and suggested
  replies. Pick the cheapest
  that does the job. It is kept per provider under `title_model` (the key keeps
  its first name). With no entry, or when the chosen model can no longer be
  used (no longer listed, or a custom model without its key), UAM
  uses the provider's cheapest priced
  model, worked out whenever it is needed: among the models `/api/meta`
  lists with input and output prices, leaving out `auto` and models hidden
  in Settings, the lowest input plus output price per token wins, then the
  lower input price, then the lower ID. `/api/meta` gives it per provider
  as `cheapest_model`, omitted when no model is priced. When neither
  resolves, a job that belongs to a Thread (its title, suggested replies,
  memory notes, merge request description) runs on the Thread's own model,
  and any other job is not run. A failed call is not retried on another
  model: when the title call fails, the Thread keeps its first
  message as the title. A `PATCH`
  with a model ID, e.g. `{"title_model": {"copilot": "gpt-5-mini"}}`,
  chooses that model; `"none"` opts the provider out, so a Thread keeps its
  first message as the title, a subagent its own report, and UAM makes no utility AI call; an empty ID removes the entry, back to
  the cheapest. Only a provider with the `titles` capability can have a
  model, and the model must be in its current list.
  In Settings the **Utility model** section shows "Cheapest (currently
  GPT-6 Luna)", None, then each visible model
  with its prices. When Background AI does not run on the model the owner
  would expect, a note under it says which one it uses and why ("GPT-6 Luna,
  the cheapest model, is hidden in Settings, so Background AI uses Claude
  Haiku 5.5.", or a chosen model that can no longer be used; with no other
  model priced, it says a Thread's jobs run on that Thread's own model and
  other jobs, such as configuration drafts, are skipped). Settings reloads it
  after hiding a model or choosing the Utility model; the service log
  records each such change once. UAM asks the model in a separate short Copilot session
  with no tools and no session store, and deletes that session afterwards.
  The model is asked for 2 to 6 words naming what the message asks, not
  answering it. A reply longer than 60 characters or 7 words, or one that
  reads as an answer (it opens like "Sure", "I will" or "It is", gives a
  reason with "because", or holds two sentences), is no title: UAM asks
  the same model once more, saying which reply was not used and why, and
  when that reply is no title either, the first message stays the title. UAM
  then shows the title and writes it into the
  Copilot session, so `copilot --resume` shows it too. Only the first
  message counts: later messages, attachment-only ones included, commands,
  reopened Threads and a changed setting never retitle a Thread. A first
  message with no text goes with its images (at most 3) to a title model
  that accepts images; otherwise, or when it carried only files, the title
  waits for the end of the first turn that has a reply and is made from that
  reply, over the provider's placeholder. A name you type wins, even while the title is on its way. The
  model has 45 s; if it fails or runs out of time, the Thread keeps the
  title it has, and the service log says why. In the Background AI log
  a call that ran out of time says how long it waited and at which step,
  e.g. "the Utility model did not answer within 45 s (its session was open
  after 0.1 s)". Each title costs AI credits,
  about 0.002 with gpt-6-luna.
- **Archived**: Settings → **Archived** lists the archived Threads of the
  instance on screen, in every Project, newest archived first: the Project
  badge, the Thread title, the Project name and how long ago it was archived.
  Past eight Threads a filter box narrows them by Thread, Project, folder or
  branch. Clicking a row opens the Thread, read-only; its **⋯** menu holds the
  Thread menu's actions (Run again, Export as Markdown, Delete behind its
  confirmation). The sidebar has no Archived shelf; its search still finds
  archived Threads.
- **Background AI**: every call UAM makes on the Utility model (Thread
  titles, subagent result lines and suggested replies) counts
  against a daily limit and is logged. Settings → **Background AI** shows
  today's calls against the limit, the limit itself, and the log behind
  **Show log** (collapsed until opened, and read only while
  open), newest first and grouped by day with each day's totals: calls, failures,
  skipped calls, tokens in and out, and AI credits. Each entry has the time,
  what it was for ("Thread title", "Suggested replies",
  "Merge request description";
  older versions also logged "Subagent summary", "Thread done check" and
  "Outcome line", and for a time their suggested replies as
  `decision-suggest-reply`), the
  Thread (a click opens
  it) or Project, the model
  (marked "the thread's model" for a title an older version made with the Thread's own model, `session_model` in the log),
  the characters sent and received, the tokens, how long it took and how it
  ended. Tokens and credits are what Copilot reported for the call; when it
  reports none, the tokens are estimated at 4 characters each and marked
  with ≈. **Show older calls** pages back through everything kept: the log
  keeps 30 days, by the server's local date, in `utility-log.jsonl` beside
  `sessions.json`.
  The limit is `utility_daily_limit` in the settings, 400 calls a day when
  unset, any whole number from 0; `PATCH /api/settings` with
  `{"utility_daily_limit": 50}` sets it, `0` turns Background AI off, and
  `null` puts the default back. **No daily limit**
  (`{"utility_unlimited": true}`) lifts it: calls are still counted and
  logged but never paused for the day, and the number is kept for when it
  is turned off. The day starts at midnight on the server.
  Once today's calls reach the limit, further calls are not made: they are
  logged as skipped (daily limit, or off when the limit is 0), new Threads
  keep their first message as the title, completed subagents keep their own
  report and no replies are suggested (the next look asks again).
  Settings then says Background AI is
  paused until tomorrow; raising the limit resumes it at once.
  Suggested replies also pause on their own until
  tomorrow when 4 of their last 10 calls ended with an unusable answer.
  Settings → Background AI
  names the paused purpose and when it resumes, its rail entry and, for
  suggested replies, Settings → Conversation carry a dot and a note, and the
  log keeps one skipped entry ("repeated unusable answers") per pause, not
  one per Thread opened meanwhile.
  `GET /api/utility` returns `{"today": {"day", "calls", "limit",
  "unlimited", "paused", "paused_purposes"?, "resets_at"}, "days": [totals per day, newest first], "calls":
  [newest first], "next"}`; pass `next` as `?before=` for the following
  page, and `?limit=` (1 to 200, default 200) to size it.
- **Custom models (bring your own model)**: Settings → Custom providers
  adds OpenAI-compatible endpoints to Copilot's model list, next to
  the account's own models, so a Thread can switch between them mid-Thread in
  the composer's model menu. Each entry has a provider name (letters,
  digits, `.`, `_`, `-`), a base URL (`http` or `https`, no credentials,
  query or fragment), a model ID, an optional display name, and the API key
  from one of two sources. **API key** (the default) is a key you type in
  Settings: the service saves it in `sessions.json` (mode 0600, beside the
  token), encrypted with a random key the service keeps in `byom.key` in the
  same directory (created owner-only on first use), and never shows it again;
  Settings only says that a key is saved. Keys saved by earlier versions are
  encrypted on the next start. If `byom.key` is missing or unreadable, the
  saved keys cannot be used: Settings reports `key_present: false` with a
  `key_error` saying why, and the key must be entered again.
  **Environment variable** is the *name* of a variable of the service's
  environment that holds the key. That name must start with `UAM_BYOM_`
  (e.g. `UAM_BYOM_OPENROUTER`), so a custom model can never send any other
  variable of the service's environment to its endpoint. The
  model's ID in UAM is `provider/model_id`, e.g.
  `openrouter/qwen/qwen3-coder`. Models that share a provider name share its
  base URL and key; at most 100 are kept. `PATCH /api/settings` with
  `{"custom_models": [...]}` replaces the whole list (fields `name`,
  `display_name`, `base_url`, `model_id`, `wire_api` (`completions`, the
  default, or `responses`) and `api_key` or `api_key_env`); `[]` removes
  them all. An entry with neither key field keeps the key saved for the same
  provider name, base URL and wire API; changing any of those means entering
  the key again. Settings report `key_present` for each model, never a key.
  Removing a model also takes it out of `hidden_models` and clears a
  `title_model` set to it, so that provider uses its cheapest model again. In Settings a provider is added or edited as
  a whole: name, base URL and key, then **Load models** lists what
  the endpoint serves as a searchable checklist (select all or none), and a
  model ID the endpoint does not list can be typed in. Saving writes one
  entry per checked model, named by its ID. The composer's model menu lists
  custom models under their provider name. **Load models** is
  `POST /api/settings/custom-models/discover` with
  `{"base_url", "api_key" or "api_key_env", "wire_api"}` (validated like a
  custom model);
  the service sends one `GET {base_url}/models` with the key, follows no
  redirect, stops after 10 s or 1 MiB, and answers
  `{"models": [sorted IDs, at most 500], "truncated": true|omitted,
  "key_present": true}`, or an error with only the upstream status line.
  This is an authenticated request from the service to a URL the browser chose.
  A signed-in owner can make the service send this GET, with the key,
  to any host it can reach, including loopback and private addresses.
  An environment key never passes through the browser or the API: the
  service reads the variable from its own environment when it opens a
  Copilot session. Export the variable where the service
  starts, then restart the service. A service started from a clean shell,
  such as `env -i HOME=$HOME bash -ic 'uam web …'`, reads only the
  interactive profile, so put `export UAM_BYOM_<NAME>=…` in `~/.bashrc`. A
  model whose variable is unset or empty fails when chosen, with the
  variable's name in the error; Copilot's models are unaffected. A Thread left
  failed that way opens again with its next message, once you switch it to
  another model or set the variable and restart the service. Custom models
  report no prices and cost no AI credits; the endpoint bills you directly.
  They work while Copilot is signed out (see
  [GitHub Copilot sign-in](#github-copilot-sign-in)).
  This uses the Copilot SDK's experimental multi-provider support.
- **Since you left**: when you open a Thread that changed since you last had it
  on screen in this browser, a line under the header says how long ago that
  was and what happened since, counted by the service over everything the
  Thread did in between (not only the part of the conversation on screen):
  whether the agent finished (or the turn failed or was stopped), whether it
  ran the tests and how many other commands, how many files it changed, and
  whether it asked you something, for example "Since you left (42 min): the
  agent finished, ran the tests, and changed 3 files." What happens while
  you watch is not counted. **Jump to where you stopped** scrolls to the
  first thing you have not seen (once the page has stopped moving, so a
  scroll on a phone is never fought) and closes the line; × closes it too.
  It does not come back until the Thread changes again while you are away.
  The last look is kept per browser: the moment you last had the Thread on
  screen, marked while it is open and again as you leave it, hide the page
  or close it. A visit to Settings or Routines is not leaving: the Thread
  comes back as you left it, without the line.
- **Receipts**: under the last reply of an ended turn, its claims are
  stamped against the main agent's tool calls in that turn, then the ones
  it does not show against the tool calls of the subagents the turn
  started (and those they started). Fixed rules in the browser do this; no
  model is used. Three kinds of claim count:
  - A file path in a code span with an edit verb next to it ("updated
    `a.py`", "`a.py`: fixed …").
  - A command in a code span. It is a run claim when a run verb ("ran",
    "executed") comes before it.
  - Words saying the tests pass.

  A sentence with a negation ("No files were edited") claims no edit and
  no run. Neither do quoted words (a reply text it offers in quotes), a
  sentence that gives the work to someone else, reports what a text says
  ("it says I updated `docs/guide.md`") or turns a request down ("I can't
  send that"), nor a sentence the next one disowns ("Those aren't mine.").
  A quoted name with no space (`"a.py"`) still counts. Each stamp has a
  glyph and words, never colour alone:
  - **Matches**: the file was changed, or the command ran and exited 0.
  - **Contradicted**: the file was not changed (or only viewed), a run
    claim's command did not run, the named command failed, no test command
    ran, or the last test run failed.
  - **Not seen**: a command the reply only names (it may be suggesting
    it), or a piped test run with no output. When the turn started
    subagents, a claim missing from the main agent's work is judged
    against their calls once their transcripts are read: a subagent's
    edit, command or test run stamps it, and the stamp names that
    subagent ("· by explore") and opens it. The main agent's own call
    always decides a claim it shows, so a claim both show is stamped once.
    A transcript that cannot be read, or shows nothing, leaves the claim
    not seen.
  - **Reading the test output**: the last test run's output has not been
    loaded and the service gave no pass/fail counts. The page fetches the
    whole output first, so the verdict never depends on what was loaded.

  When every claim matches, one line gives the count, for example "Its 15
  claims match the record". Otherwise the first 12 stamps show and
  **Show N more** reveals the rest. A stamp with evidence opens its call.
- **Finish evidence**: once the last turn has completed, the Changes panel
  (the Changes button in the Thread header) starts with a section titled
  "Finished — check the evidence", above its files, that puts what the
  agent did before what it says it did. While there is evidence, the
  Changes button's name adds "evidence available" and it shows an amber dot,
  as it does while there are changed files; with nothing to review it has no dot.
  It never uses a model; fixed rules in the service read the whole turn,
  however long, and the outcome line reads the same result. The section
  appears once that reading arrives and shows only the parts below that
  have something; a turn that ran no check, made no claim and edited no
  file (a question answered in chat) has none. Its title folds it away; it
  takes at most about a third of the panel and scrolls inside:
  - **Checks**: each shell command of the main agent in the turn that runs
    tests, a build, a linter, `go vet` or a type check (`go test`,
    `npm test`, `pytest`, `cargo test`, `go build`, `npm run build`,
    `eslint`, `golangci-lint`, `tsc`, `mypy` and similar, recognised by how
    each command of the line starts, also after `cd …&&`, `VAR=value` or a
    line break), labelled with every check the line runs ("Ran the build
    and the tests"), with the command, its exit status, the counts its
    output reports (Go packages, Jest, Vitest, pytest, cargo and TAP
    summaries) and how long it took. The exit status counts for a check
    only when it is that check's: a check followed by `;`, `||`, `&` or
    another line (`go test ./... || true`) passes or fails by its output's
    counts alone, and one piped into another without `pipefail`
    (`go test ./... | tail`, whose output may be cut) only fails by them,
    except a pytest run, which also passes when its output keeps pytest's
    own summary line (`4 passed in 0.01s`), since that line counts the
    whole run; otherwise its result is unclear. A check followed by `&&` passed when
    the line exited 0. A quoted `|` is no pipe. **Show output** opens the
    command's whole output beside the conversation.
  - **Claims**: each sentence of the turn's final message that says tests,
    the build, linting, vet or type checks pass, or that docs (a README,
    CHANGELOG, `.md` or `docs/` file) were updated, is listed with what
    backs it, or **Not verified** and why: no such check ran in the turn,
    the last one failed or is unclear, code changed after it began (by the
    main agent or a subagent), or no doc file (the one the sentence names,
    if it names one) was edited. A part of a sentence with a negation or a
    failure word is not read as a claim ("I did not run the linter, but the
    build passes" claims the build only); "no errors", "no failures" and
    the like are not negations. As with receipts, quoted words, a part
    that reports what a text says or gives the work to someone else, and a
    sentence the next one disowns are not claims. A chip at the top counts
    the claims not verified.
    When the turn made claims but ran no check, one line says no tests,
    builds or linters ran.
  - **Changed in this turn**: the files the turn's edit tools changed (the
    main agent's and its subagents'; edits that failed left out), the files
    the turn's View changes opens on in the Thread's one Changes list, named
    from the repository's top as Changes names them, with their line counts. A long list scrolls
    inside the section.
- **Paused queue**: the queue pauses when a turn is stopped or fails, when
  the provider process ends, when you close the session, when the
  provider refuses a message or may not have received it, and when uam
  starts again with messages still queued. A Copilot autopilot error, or a
  background timeout before the agent reports the task complete, fails the
  turn and pauses queued follow-ups. A paused queue
  sends nothing until you act on it. Resume sends the next message, at once
  if no turn is running. Removing a prompt or clearing the queue saves the cancellation before returning success.
- If automatic permission approval fails, the transcript reports it. UAM retries once if the same request still qualifies and updates the notice when the retry succeeds. The owner can answer the pending request.
- In an unattended Thread or routine, an unanswered Fusion fallback declines after ten minutes. A shorter provider reset sets the wait, with a minimum of two minutes. Ordinary questions continue to wait for the owner.
- **Stop turn** cancels the running turn. Copilot ends the shells the agent holds in the background with it, whichever turn started them; a shell started detached keeps running. Between turns, **Stop thread** stops running subagents and background shells. Both also stop running child Threads and prevent children still opening from sending their first prompt.
  Once you have stopped a Thread, it stays stopped until you act on it again: send it a message, run a command in it that prompts the agent, approve or answer a request in it, send a follow-up to one of its subagents, or resume its paused queue. A Deny, a declined or cancelled request, a refused command and a command that only reads, shows a menu or changes a setting leave it stopped, and so does anything you answer or resume while the stopped turn is still ending. The Stop is saved with the Thread, so a restart keeps it, and does not bring back one you lifted.
  A message, a command or a queued prompt that was on its way when you pressed Stop is not sent: the reply says you stopped the Thread first, and a prompt that had left the queue goes back to its front. If the provider already had it, the turn it starts is stopped.
  Stopping a Thread that another Thread started does not wake that Thread; its note comes with that Thread's next turn.
  A turn Copilot starts by itself in a stopped Thread (a background shell or a subagent it tracks finished) is stopped at once, with a notice in the conversation. Only that turn is stopped, never a turn you start after it; if it ended before UAM could stop it, the notice says that instead. A message from another Thread waits in the paused queue, and none joins the turn that is ending. A started Thread's note does not wake a stopped Thread: it is kept and comes with your next message. A wake that was already queued when you stopped waits in the paused queue.
  When Copilot refuses to stop a shell and still lists it as running (seen with a shell started detached, once a turn was stopped while it ran), UAM says so and stops counting the shell as running work. It stays listed, without **Stop**, and keeps running until it ends; end it from a terminal if you need to.
  A tool call that was open when its turn was stopped shows as stopped. Budget and routine limits apply to the Thread that reached the limit. The conversation stays open. A
  queue pauses instead of moving on, and steers the agent had not taken in
  yet are dropped, each with a notice.
- **Close session** disconnects UAM from the provider conversation and keeps
  the record. Sending another prompt reopens the same conversation.
- **Settle, archive, and delete**: when a Thread is done, settle it from its
  row menu (hover "…" or right-click) or the header menu. A settled
  Thread is read-only and its conversation is closed; reopen it to continue,
  and your next message picks up the same conversation. Archive a Thread, settled
  or not, to put it away. **Unarchive** restores the same Thread as Finished,
  keeps its conversation and starts no turn. Only
  an archived Thread can be deleted, and a Project can be removed only once
  every Thread in it is archived and none of the worktrees uam made for it
  is still on disk (remove those under Settings → Projects & worktrees
  first: without the Project nothing would list them). Deleting or removing never deletes the
  provider's copy of the conversation and never touches the directory. It does
  delete the files you attached to the Thread's prompts and the images its
  tools returned, which UAM keeps in
  `~/.config/uam/web-attachments/` (or `$UAM_CONFIG_DIR/web-attachments/`).
  An attachment you upload but never send is deleted after 24 hours.

  | Action | Allowed on | Also needs | Result |
  |---|---|---|---|
  | Settle | an active Thread | no turn running, nothing waiting for you, an empty queue, no subagent or background task still running | Read-only; the conversation is closed |
  | Reopen | a settled Thread | – | Active again; the next message reopens the same conversation |
  | Archive | an active or settled Thread | for an active Thread, the same as Settle | Put away, read-only until unarchived |
  | Unarchive | an archived Thread | – | Finished and active again; the next message continues the same conversation |
  | Delete Thread | an archived Thread | – | The Thread is removed from UAM |
  | Remove Project | any Project | every Thread in it archived, or no Threads, and no worktree of it left on disk | The Project, its archived Threads, its routines and the prompts saved for it are removed from UAM |

  A settled or archived Thread takes no messages, queue actions, model, effort,
  context-size or mode changes. You can still rename a settled Thread. Stop a
  running turn, answer what waits for you, and send or clear the queue before
  you settle or archive.

  Settle and Archive ask first when the Thread has unsaved git work of its
  own. In a folder Threads share, that is the files the Thread changed that
  still differ from `HEAD`, new untracked files included: the files
  Copilot's record of the conversation lists, where it keeps one (the
  **This thread** scope, shell writes included), and those its edit tools
  touched. Other files changed in that folder, by other Threads or by you,
  do not count, and neither do commits on no remote, which belong to no
  one Thread. A Thread in its own worktree owns all the work there: any
  changed tracked file or commit on no remote counts, as the sidebar's
  counts show. The service reads the work at the request and refuses with
  409 `unsaved_work`, its counts (`git_pending`: the Thread's own files as
  `uncommitted`, and, in its own worktree, `unpushed`) and the first three
  of those files (`refs`), unless the request body is `{"force": true}`. A
  closed conversation is not reopened for it: the files of the last read
  of Copilot's record (read again as each turn ends), saved with the
  Thread, stand in, else only the edit-tool files. For a Thread in its own worktree whose counts already
  show unsaved work, the row's hover button and the menu item read
  "Settle…" and the confirmation opens at once without that request; for
  any other Thread the request goes first and a refusal opens the
  confirmation. Archive asks once: `GET /api/sessions/{id}/archive` is its
  dry run, answering with the same 409 `unsaved_work` an unforced Archive
  would meet now, or 204, and moving nothing; the popover opens as "Archive
  this thread?" or "Archive with unsaved work?" with the files. A refusal
  that still comes (work made since the dry run) fills that same popover in
  place, so it never asks in a second one. Either way it hangs
  under the sidebar row or the control that asked, read as it was
  activated (centred only on a phone), and shows the counts, the first three files and how many more,
  **Open Changes** (the Thread's Changes), Cancel and
  **Settle anyway** or **Archive anyway**. A clean Thread settles at once.
  A Thread whose own worktree is not on its branch (a detached `HEAD` or
  another branch, see **Branches and worktrees**) is refused first, with a
  plain 409 that says where the worktree is and to switch it back; the
  notice shows it. `{"force": true}` settles or archives it anyway and its
  worktree is kept.
  Each confirmation says how to undo it: Reopen for Settle, Unarchive for
  Archive; Delete says it cannot be undone.

  A Thread with no activity for 7 days settles itself. The check runs every
  hour and skips any Thread that Settle would refuse, that has an unanswered
  request, an unreconciled rewind or an unseen failure, that a page has
  open, or that has unsaved git work of its own by Settle's rule or its
  own worktree off its branch, read
  again before each check; for a Thread in its own worktree, that row's tip
  says "Quiet N days; stays active until this work is saved". This settle
  doesn't count as activity, so the Thread keeps its last activity time. Its record says `settled_by: "auto"`; Reopen clears that and
  starts the 7 days again. Threads the removed done-check settle moved keep
  `settled_by: "reviewed"`.

  A Thread in its own worktree whose work has landed on the Project's
  default branch settles without waiting the 7 days (`settled_by:
  "merged"`), and its worktree and its `uam/…` branch are removed; Settings
  → Projects & worktrees lists the removal. The same hourly check does this,
  under the same rule for what it skips. It reads only the refs already on
  disk and fetches nothing: the default branch is origin's
  (`refs/remotes/origin/HEAD`), as of the last fetch anyone made, and a
  Project without one is left alone. The proof is one of two. Either the
  branch's commit is in the default branch's history (a merge or a
  fast-forward). Or, for a squash or a rebase, the branch differs from where
  it left the default branch, and merging it into the default branch
  (`git merge-tree`, nothing is checked out) is clean and changes nothing,
  so the default branch already holds every change the branch made. Work
  that never landed, commits made after the merge, and changes the default
  branch reverted or changed again in the same lines do not pass; a
  reverted merge still passes, as the default branch's history keeps its
  commits. Everything is kept, and the Thread stays active, when the branch
  never got a commit of its own, the worktree is on another branch or has a
  changed or untracked file (ignored ones aside), a stash was made on the
  branch, or git fails or cannot tell. Only the local `uam/…` branch made
  for the Thread is removed, with `git branch -D` after the worktree is
  gone and only while it is still at the proven commit; git refuses one
  checked out in another worktree, which then stays. Settling by hand keeps
  the branch as before.

  A Thread whose conversation is not open, such as a settled, archived or
  closed Thread, or any Thread after the service restarts, still shows its whole
  conversation. UAM reads it from Copilot's record without opening it: it
  sends nothing and changes nothing, and Copilot records nothing. The
  conversation appears after a moment; when it cannot be read, the Thread
  says why and stays as it was. UAM keeps a conversation read this way in
  memory for up to 10 idle minutes, with a total memory budget that can evict
  older views sooner. Large histories show their newest retained part and a
  truncation note.
- **Previous sessions**: each Project can list the Copilot sessions started
  in exactly its directory outside the web interface, for example with
  `copilot` in a terminal: newest first, at
  most 100, with their title and date, leaving out the ones that are already
  Threads. A session appears once it has a first message. Importing one makes
  it a Thread with its whole conversation; nothing is sent. The Thread keeps the
  session's model when Copilot still offers it, otherwise it takes the
  defaults for new threads from Settings, and it takes their mode. It starts closed: your
  next message opens the session. Import is offered when the installed
  Copilot CLI supports both history reading and in-use detection.
- **Another program using the session**: a session that another program has
  open, such as a terminal `copilot --resume`, is
  marked in use and cannot be imported. Before every message, command, steer,
  and queued message of an imported or terminal-linked
  Thread, UAM checks that no other program has the session open, and refuses while one does; a queued
  message then waits and the queue pauses. The check is not a lock: a
  program that opens the session after it, for example during the turn, is
  not caught, and both then write to the same session without an error.
  While UAM has a session open, `copilot --resume` in a terminal warns that
  it is in use. Deleting a Thread leaves Copilot's conversation and any saved
  legacy terminal record intact. UAM no longer probes old terminal hosts or
  shows a terminal-host badge.
- **Older history**: scrolling up in a Thread, or in an open subagent, keeps
  loading until its first recorded message, even when the service keeps only
  the newest part in memory. Older pages are read from Copilot's record on
  demand. The first such read of a long Thread can take a second or two; later
  pages come from the service's cache. On an iPhone or iPad a loaded page
  appears once scrolling stops, so the view never moves under your finger. These pages never change, so this
  browser also keeps the ones you have read in its own storage (IndexedDB),
  and reading them again, even after a reload or a service restart, needs no
  request. That cache holds at most 64 MiB (less when the browser gives this
  site little space) and 16 MiB per Thread, drops the least recently read Threads
  first, and drops a Thread not read here for 14 days. Signing out, or losing
  the sign-in, clears it; deleting a Thread removes that Thread's pages. Newer
  messages and item details always come from the service. Long tool output
  and thinking shortened in the transcript show whole when expanded or
  copied. A message too long to keep whole shows its start and "Show full
  message", which reads the whole text and shows it as plain text; copying
  it copies the whole text either way. "Earlier history was truncated"
  appears only when the record itself is gone or the provider cannot page
  it.
- **Changes**: the "Changes" button in the Thread header shows how many
  files this Thread changed (the count on its sidebar row) and opens the
  changes beside the conversation with the diff (a
  full-screen sheet on a narrow window). Closed and opened again in the same
  Thread, it comes back at the scroll you left; a turn's
  View changes opens on that turn instead. There is one list, with no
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
  does not prove the Thread alone wrote it, so it offers no Revert. Whole-file
  Revert is refused when another non-archived Thread in the folder also edited
  the file, or when uam cannot read in time (20 seconds for all of them) the
  record of one whose edits it has not loaded since a restart (hunk revert
  stays available). A branch of a Thread that has not run a turn of its own
  holds only its source's edits and does not count. Without
  session tracking, files written by shell commands are not attributed to
  the Thread. Below the Thread's files, **Also changed in this folder**
  lists, read-only, the folder's other uncommitted changes, which no Thread
  is known to have made; they never count toward Settle in a folder Threads
  share. Until a Thread's history
  has been read, edits from before it may be missing, and the panel says
  so. Each file shows its status and `+added −removed` lines; where its
  path does not fit, the folders above the file's own folder shorten first,
  so the file name stays whole (a phone included); a file
  renamed in the index (`git mv`) names the path it came from and counts
  only the lines that changed, not a whole new file. Files that deserve a closer look come
  first with a short reason: CI workflows, lockfiles, Dockerfiles,
  migrations, deploy files, and sign-in, security or secrets code. A note
  appears when the scope changes more than about 400 lines. Tick **Viewed**
  on a file (in the list or above its diff) to mark it reviewed; the mark
  clears and the row says "Changed since you viewed" when the file changes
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
- **Side panels**: only one of Changes, GitLab, pinned charts, published pages, a command's
  output and a file preview is open at a time. On a wide window, a click
  on the conversation's empty background closes whichever of them is open (GitLab stays);
  the composer, everything under it, the conversation's buttons, links,
  fields and options, and a click that selects text leave it open. When the header runs short of
  room (side panels open beside the sidebar), the Thread's title keeps its
  width (up to about 400 px) first: the buttons drop their labels, then
  Charts and Terminal move into the header's "…" menu.
- **Terminal**: off by default. Turn on Settings → Server → UAM and access →
  Access → Terminal and the Thread
  header shows a "Terminal" button after Changes and Charts, also when the project has no
  Git and on settled and archived Threads. It opens a shell in the project
  folder, running on the server as the user the service runs as, docked at
  the bottom of the window under the conversation (drag its top edge to
  resize; the keys go back to the shell when the drag ends). It slides up
  from the bottom when it opens, reading "Connecting…" (and "Starting a
  shell…" across its body) until the shell is ready; a shell that cannot
  open says so in the body with Retry. It slides back down when it closes. It stays open, with its shell, while you switch Threads. Anyone signed in can
  then run commands on the machine without the agent's permission prompts;
  agents do not use it. The panel's header shows the folder and whether the
  shell is connecting, connected, exited (with its exit code) or
  disconnected; Restart starts a new shell and × closes the panel. The shell
  lives only as long as the panel: closing it, Restart, reloading the page or
  turning the setting off ends the shell and everything it runs, and there
  is no reattaching. In a Thread of another project, the header's Terminal
  button moves the panel to that project's folder with a new shell. While
  the shell is connected, closing, Restart and moving ask first. Esc goes to
  the terminal, so only × (or the header's Terminal button) closes it;
  Changes, Files, Subagents and file previews open beside the conversation above it. While the terminal has focus, keys
  go to the shell, not to uam's shortcuts. The browser keeps a few keys for
  itself before the page sees them, such as Ctrl+W, Ctrl+T, Ctrl+N and
  Ctrl+Tab on Windows and Linux; those cannot reach the shell. The mouse
  works the clipboard as in Windows Terminal or PuTTY: releasing a mouse
  selection copies it ("Copied" shows briefly in the panel's header), and
  right-click or middle-click pastes the clipboard at the prompt instead of
  opening the browser's menu. Ctrl+Shift+C (Cmd+C on a Mac) also copies the
  selection and Ctrl+Shift+V (Cmd+V) pastes. When a program in the terminal
  uses the mouse, its clicks go to it; hold Shift to select, copy and paste.
  Click-to-paste needs the browser to let the page read the clipboard: the
  first time, it asks. Where it refuses (permission denied, a plain-HTTP
  address, or a managed browser's policy) the header says "Clipboard
  blocked. Use Ctrl+Shift+V to paste." (Cmd+V on a Mac), and keyboard paste
  still works. On a phone, touch is unchanged: a long-press never pastes. At
  most eight terminals run at once. When the service refuses one (too many,
  the folder is gone, or the setting is off) the panel says "Could not open a
  terminal." with Retry. The terminal draws with WebGL; in a browser with
  WebGL turned off the panel says so instead.
- **No Git**: when the project directory is not in a Git repository, or git
  is not installed on the server, the Thread header shows a warning in place of
  Changes and Files, and turns leave out the Changed chip that counts the
  files their edit calls named. Once
  a turn has finish evidence, the Changes button comes back beside the
  warning to show it. Click the warning for the reason. It clears once the
  directory becomes a repository, the next time the Project is re-read.
  When git is installed, the warning offers "Set up git here", which runs
  `git init` in the project folder (only when it is in no repository) and
  brings Changes and Files back.
- **Loading indicators**: during a turn a quiet ring turns only at the Thread's
  state and at the step in progress; running subagents and background shells
  show a still dot and say "Running". Request loading and busy buttons share
  the same ring. Labels and skeleton bars stay still.
  Brief request waits keep the existing 300ms delay. Motion → Match system
  makes the ring static when the OS requests reduced motion.
- **Sidebar**: all unsettled Threads across every Project share one flat list
  without group headings. Each row's status line says whether it needs
  an answer or a permission, finished unread, is running, or is idle. Threads are listed by
  latest activity, newest first, whatever their state. A collapsible
  "Settled" section sits at the foot of the sidebar, under the Thread list,
  which scrolls on its own; archived Threads are listed in Settings →
  Archived. Open, its rows scroll on their own within 40% of the screen
  height, so the Thread list always keeps the rest. Settled lists the newest
  settled first: the newest ten, then **Show all**.

  "Opened since" is tracked per browser: a Thread you never opened in this
  browser counts as unread once it changes after your first visit. The open
  Thread is read only while the page is visible: what it does while the tab is
  in the background stays unread until you come back. Marks of deleted
  Threads are dropped.
  The header names its buttons in words: **New thread** beside Search, and
  in a row under it the Project filter ("All projects", or the Project the
  list is filtered to), **Routines** and **Add project**.
  A row first shows the Project badge, the Project name in muted text, the
  Thread's branch where it is not its Project folder's, the files this Thread
  changed, and a short status with an icon. The files are a pen glyph with
  the count from the Thread's own changes (`diff.files` on the summary),
  left out at zero; screen readers hear "4 files changed by this thread".
  It is the Thread's own count, never the folder's git counts.
  The folder's unsaved git work (changed tracked files not committed,
  untracked files left out, and commits on no remote; a repository without
  a remote counts no unpushed commits) is read once per repository along with the Projects'
  branches (when a turn ends, after Commit, Pull and Set up git, and when a
  page loads), and after Push; the summary carries it as
  `git_pending {uncommitted, unpushed}`. The status is one of "Needs answer", "Needs permission", "Starting",
  "Working", "Finished", "Error", "Interrupted", "Stopped", or "Idle";
  the header uses the same words. While a request shows where it is answered
  (its card, or the composer for one question), the header leaves the label out
  and the strip's live line reads "Waiting on you" with how long, so the state
  is said once beside the request. "Needs you" is only
  the count of Threads that want you.
  Needs answer, Needs permission and Interrupted are amber; Working/Starting blue; Compacting violet;
  Finished green (an unread one teal, with an eye); Error red; inactive states gray.
  On a row only Needs answer and Needs permission are a filled label; Working
  and Finished are plain words beside their coloured icon.
  The branch is shown only when the Thread is off the branch its Project
  folder is on (a Thread in its own worktree shows the worktree's branch);
  a folder on no named branch compares origin's default branch instead.
  The second line shows the Thread title and how long ago the Thread
  changed. Hovering the row shows the full title,
  the Project, the full request or outcome, the branch, and `+N −M` line
  counts when known. Hovering an
  active row that can settle shows Settle. On touch, a tap anywhere on a row
  opens the Thread; Settle is in the long-press menu and the Thread header
  menu. Settling a Thread while the Settled section is closed flashes its
  header.
  - **Alt+J / Alt+K** open the next / previous Thread needing attention, wrapping
    round. They do nothing in the terminal, and in a text field where the
    keys type a character (Option+J on a Mac).
  - The tab title, the installed app's badge, the sidebar toggle (the UAM
    mark in the sidebar header, on the collapsed rail, and the button on a
    narrow window) carry the Needs you count; at zero it is hidden. The tab
    title reads "UAM" on the home screen, "UAM - <Thread name>" while a Thread
    is open ("UAM - New thread" for a new Thread or one still waiting for a
    title), and "UAM - Settings"
    or "UAM - Routines" for those views; the count comes
    first, as in "(9) UAM - Fix redraw". The sign-in screen reads "UAM",
    also when a session ends while a view is open.

  A Settled row shows the Project badge and title, faded until hovered or
  selected; its tooltip adds the Project name and directory and when the
  Thread was created and settled. A Thread the service settled says "Settled automatically after 7 quiet days" or
  "Settled after you reviewed it".
  A settled or archived Thread opens read-only. Search matches Thread names and
  titles, Project names and branches within the chosen Project filter,
  archived Threads included. From 3 characters it also searches what was
  said: an **In conversations** group lists the Threads whose prompts or
  replies hold every word (the last also as a prefix), best first, with the
  matching passage. `GET /api/search?q=` reads the Copilot CLI's own full-text
  index (`session-store.db` in the Copilot home, kept up to date by the CLI)
  read-only; uam builds no index and runs nothing between searches. One search
  runs at a time, for at most 2 seconds, and returns at most 30 Threads. Tool
  output is not in that index, so it is not searched. The index is this
  server's own: while you view a connected instance, the group is not shown.
  Right-click a row, press Shift+F10 or the Menu key, or long-press on touch
  for Rename, Close conversation (while one is open), Run again, Try with
  another model…, Export as Markdown, Settle (or Reopen for a settled Thread)
  and Archive. Delete is offered only for archived Threads, in Settings →
  Archived.
  Arrow keys move between rows,
  Enter opens a Thread and F2 renames it; when a rename ends, or a row you
  settle with Right and Enter leaves, focus stays in the list. There are no Project headings: the
  filter below shows one Project's Threads.
  - **Filter**: the badge button beside Search shows the chosen Project's
    badge, or a stacked-layers icon for all Projects. It opens a list with a
    search box, "All projects" and every Project; choosing one shows only that
    Project's Threads, shelves included, and New thread starts on it. The choice
    is kept per browser. The gear at the right of each Project opens "Edit
    project", with its name, "Routines", "Previous sessions" and "Remove
    project". What new Threads start with is in Settings → New threads, for
    every Project.
  - **Collapse the sidebar**: the UAM mark and wordmark beside Search in the sidebar
    header, or Ctrl+B (⌘+B on a Mac), shrinks the sidebar to a narrow icon
    rail and the conversation takes the width. The rail keeps, top to bottom,
    the UAM mark alone (shows the sidebar again, with the Needs you count on it),
    the Project filter, Routines, Add project, New thread, and at the foot
    Settings, Usage, AI and the connection dot; each opens exactly what the sidebar's
    own button opens. Toggling it keeps the selected Thread and its URL.
    The choice is kept per browser. On a narrow window the sidebar is a
    drawer that the button and the shortcut open and close; there is no rail.
    Its first rows are ready in the closed drawer once the page has loaded,
    so the first opening shows them at once and the rest a moment later;
    from then on the drawer keeps its list, search and scroll position while
    closed, so it opens at once. The drawer itself takes focus as it
    opens (Tab reaches its controls); Esc closes it every time and gives focus
    back to the button that opened it.
  - With no Thread open, the main pane shows the UAM mark, "What are you
    working on?", a **New thread** button and only what the sidebar cannot
    show: **Needs you**, the active Threads waiting for you on every connected
    instance, and **Budgets**, the active Threads with a budget and what they
    have spent of it; latest update first, click one to open it. With nothing
    waiting it says "Nothing needs you." Without a Project it says
    "Start with a project" and offers **Add project**. Settings → This browser →
    Theme picks Light, Dark or Match system (the default, which follows the
    OS as it changes); the choice is kept per browser.

States shown for each session:

| State | Meaning |
|---|---|
| working | The provider is running a turn |
| awaiting permission / awaiting answer | The provider is waiting for you |
| completed | The last turn finished |
| cancelled | The last turn was stopped: with Stop turn, at a routine's time limit, or by Copilot (autopilot's credit limit, a remote command or an MCP server); `stop_reason` says which |
| failed | The provider reported an error, or its process or event stream ended; the detail says which |
| interrupted | UAM stopped while a turn was running; the turn was not resumed or resent |
| closed | The conversation was closed from the web interface, or the Thread was imported and has not been sent a message yet |

A prompt is sent at most once per click. A send the service has not answered
within 30 seconds shows as failed, with the message kept in the composer; the
service may still have taken it. Retrying after a network error or that
timeout reuses the same request ID, and the service answers a repeated
request ID with the recorded result instead of sending again. If the provider may or may not have
received a prompt, the page says so and nothing is resent.

The service saves a prompt's request ID as unconfirmed before it contacts the
provider, and saves the outcome after; the last 64 prompt and command outcomes
of a Thread are kept, across restarts. A retry of a request whose outcome was
never saved, for example after the service stopped mid-send, is answered
`uncertain` and not sent again. A queued prompt is reported `queued` only
once the queue holding it is saved. When the service cannot save, the prompt
is neither sent nor queued, the request returns 503, and the message stays in
the composer.

## Terminal

Settings → Server → UAM and access → Access → Terminal, off by
default, adds a terminal panel that runs a login
shell in the Project's folder, or in the Thread's worktree when opened from a
Thread in one: your `$SHELL` if it is an absolute path to an
executable, otherwise `bash` or `sh`. The setting is kept in `sessions.json`
as `terminal` and can also be changed with `PATCH /api/settings`
`{"terminal": true}`. At most 8 terminals are open at once.

**Security warning.** While the setting is on, anyone who can sign in gets a
shell on this host as the user running `uam web`, with that user's files and
credentials. Anyone signed in could already have the agent run commands in
yolo mode, so this adds no new capability, but the shell bypasses the
agent's permission prompts and managed policy. Turn it on only if you would
hand every holder of the access token a shell. A connected instance acts with
the access key it was paired with, so anyone who can sign in to an instance
connected to this one can turn the setting on and open a shell here too; no
further confirmation is asked.

A terminal lives as long as its panel's connection. Closing the panel,
reloading the page or losing the connection hangs up the shell and the
command it runs; there is no reattach. Turning the setting off or stopping
the service closes every open terminal the same way.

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

The gate uses the SDK session directory, not a shell `cd` destination. Shell
aliases, computed command heads and other wrappers are not interpreted.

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

## MCP servers

MCP servers give the agent extra tools: a command this host runs (stdio) or
a remote address (HTTP or SSE). Copilot keeps them in its own user-wide MCP
configuration, the same one the `copilot` command on this host uses, so a
server added in either place shows in both. uam edits that configuration
only through the Copilot runtime's API; it never writes the file itself.

**Settings → MCP servers** shows each configured server as a card, grouped
by source (the servers configured here, then plugin and built-in ones), with
its name, type, command line or address, and a switch for whether new Threads
start it. Pressing a card opens its reader: the command line or address and
the names of its environment variables or headers (values show as `••••`),
with **Edit** and **Remove** (confirmed first). Servers from a plugin or
built into Copilot are read-only, except the built-in GitHub server's
switch, `github-mcp-server` (below). **Add
server** and **Edit** take a name, a type, and then either a command,
arguments (one per line, passed as typed with no shell) and an optional
absolute working folder, or an address. **Tool loading** sets the
server's `deferTools` in Copilot's configuration: **Default** leaves it
unset (the runtime decides), **On demand** (`auto`) lets the runtime keep
the tools behind tool search until needed, which saves context, and
**Always loaded** (`never`) puts them in every turn's tool list. Environment variable and header
values are write-only: no response carries them, an edit shows a stored
value as `•••• set`, leaving it empty keeps it and typing replaces it. Put
keys in a header, not in the address: the address is shown to anyone signed
in, and one with a user name or password in it is refused.

**The built-in GitHub server** has its own switch on its card, and it is
uam's setting rather than Copilot's: the `copilot` command on this host is
not affected. It is off by default, also on an install that never saved it.
While it is off, every Copilot Thread created or reopened leaves the server
off, and so do Utility calls. Starting it took over a second each time a
Thread opened (measured on Copilot CLI 1.0.93), and a message sent meanwhile
waited for it. Turning the switch on or off also reaches open Threads at once:
their next turn has the GitHub tools, or no longer has them. A connected
instance has its own setting, shown when that instance offers it.

**Security.** A stdio server is a command run on this host as the uam user.
Adding or editing one is therefore allowed only while Settings → Server →
UAM and access → Access → Terminal is on (see Terminal), which
already grants a shell to anyone signed in; with it off the form offers
HTTP and SSE only and the service refuses a stdio add or edit (`403`).
Turning a server on or off and removing it need no Terminal.

**In a Thread**, the actions menu (`…`) → **MCP servers…** shows each server
as that Thread's conversation sees it: Connected (**Show tools** lists its
tools, and the button then names their count), Failed (with the error and **Restart**), Needs
sign-in, Starting, or Off for this thread. The switch turns a server off or on
for this Thread only, until its configuration reloads, its conversation closes,
or the built-in GitHub server's setting changes. A change to Copilot's
user-wide MCP configuration, from Settings → MCP servers or the `copilot`
command, reaches open Threads as well: Copilot applies it to running
conversations itself. Other changes in Settings reach new Threads, and an open
Thread picks them up with **Apply current settings**, which reloads its
configuration while keeping the conversation open when the runtime supports
it. Prompt and tool changes apply on the next turn. Older runtimes close
and reopen instead. The action is refused while a turn, queued prompt,
subagent or background task is running, or another client holds the
conversation. A failed reload can have applied some changes; uam reports
the failure without closing or retrying it. Opening the dialog opens the Thread's
conversation if it was closed; nothing is sent to the agent.

**Signing in to a remote server.** A server that uses OAuth shows Needs
sign-in. **Sign in** asks Copilot for the provider's sign-in page and shows
a link to open it in a new tab. When the browser's host matches a configured
HTTPS `--public-origin` and the provider supports public callbacks, finish
in that tab and return to the Thread. The provider SDK handles discovery,
PKCE, code exchange, credential storage and connecting the server. UAM
accepts its callback only for that Thread's current conversation, for 10
minutes and once; closing or reopening the conversation invalidates it.
The dialog updates through live server status; use **Refresh** if needed.

Without a matching HTTPS public origin or provider callback support,
the existing loopback flow remains: the provider sends the browser to an
address on `127.0.0.1` or `localhost`, where Copilot waits on this host. On
the host's own desktop it finishes by itself. From another computer that
page does not load; copy the whole address from the address bar, paste it
into the dialog and choose **Finish sign-in**. UAM passes only the exact
port, path and `state` of that Thread/server's pending sign-in to the waiting
listener, for 10 minutes and once, without following redirects. A supported
public-callback failure is reported and does not start another login.
Copilot keeps the sign-in for later Threads and the `copilot` command. A
connected remote server offers **Sign in again**, which discards the kept
sign-in first. If the provider's legacy redirect is not a loopback address,
finish in that tab or run `copilot` on the host and use `/mcp`.

## Install as an app

The web interface is an installable web app: it opens in its own window with
the UAM icon, without the browser's address bar, and sits in the dock, taskbar
or home screen.

- **Desktop Chrome or Edge:** open the URL, then use the install icon at the
  right end of the address bar (or the browser menu → *Install UAM*).
- **Android (Chrome):** open the URL and choose *Install app* from the menu,
  or accept the prompt.
- **iOS and iPadOS (Safari):** open the URL, tap *Share*, then *Add to Home
  Screen*.

The URL must be a secure context: `http://127.0.0.1:<port>` and `https://`
qualify; a plain `http://` address on another host does not offer install.

Updates apply on their own. The installed app keeps no copy of the interface:
after a new `uam web` is deployed, an open window notices the new version when
its event stream reconnects (or when it comes back into view) and reloads
itself, unless a draft, an upload or an open dialog would be lost; then it
shows *UAM was updated* with a **Reload** button floating over the pane, under
the header, and waits.

There is no offline mode. The app is a live view of the service and needs it
reachable, exactly as a browser tab does.

## Notifications

Settings → This browser → **Notify me when a Thread needs me or finishes**
turns notifications on for the browser you are using. The browser asks for
permission when you turn the switch on, and at no other time.

A notification is sent once each time a Thread:

- asks you a question: "<Thread name>: Needs answer", with the question as
  its text
- needs your permission: "<Thread name>: Needs permission", with the
  command, path or URL as its text (the request's title when it has none)
- fails: "<Thread name>: Error"
- finishes a turn, with no subagent or background shell still running:
  "<Thread name>: Finished"

The Thread you are looking at on a visible page is never announced, on any of
your devices: each tab tells the service which Thread it shows while it is
visible (`POST /api/viewing`), and the service sends no push for that Thread.
A Thread you open while its notification waits for the push is not announced
either. With several tabs open you still get one notification. Clicking it brings UAM to
the front and opens that Thread. A newer notification for the same Thread
replaces the older one. A notification holds the Thread's name and the
question or request title, and nothing else from the conversation.

**Delivery.** Where the browser supports Web Push (desktop Chrome, Edge and
Firefox, Android, and the iPhone and iPad Home Screen app), notifications
arrive even when no UAM tab is open. The service sends them through the
browser's push service (Google, Mozilla or Apple), so it needs outbound
HTTPS access to that service. It uses the usual `HTTPS_PROXY` variables. An
undelivered notification expires after 30 minutes. If push cannot be set up,
the switch's help says notifications show only while UAM is open in a tab.
An open tab also shows a notification itself when the push has not arrived
within a few seconds. A browser or organisation policy that blocks
notifications leaves the switch off, with a note on how to allow them.

**iPhone and iPad** (iOS and iPadOS 16.4 or later): notifications work only
in the Home Screen app, not in a Safari tab.

1. In Safari, open UAM, tap *Share*, then *Add to Home Screen*.
2. Open UAM from the Home Screen and sign in.
3. Settings → This browser → turn on **Notify me when a Thread needs me or
   finishes**, then tap *Allow*.

iOS notifications have no action buttons and no reply field. Tap one to open
the Thread. Browsers expect every push to show a notification (Safari revokes
the subscription otherwise, Chrome shows its own notice), so every push is
shown; the service simply sends none for the Thread you have open. While no
UAM page is visible, each push also sets the app icon's badge to the Thread
list's **Needs you** count. Failed or interrupted Threads count until any
browser opens them, because the service does not know which browser has
read them; that mark survives a restart, and a Thread whose turn a restart
interrupted counts too. A visible page keeps the badge at its own count,
with this browser's read marks.

**Storage.** The first browser to turn notifications on makes the service
generate its Web Push (VAPID) key pair. The keys and the subscribed
browsers are stored in `~/.config/uam/web-push.json` (mode 0600, or
`$UAM_CONFIG_DIR/web-push.json`). The service forgets a subscription when the push service
reports it gone, and keeps at most 20 browsers. Turning the switch off
removes this browser's subscription. If `web-push.json` is deleted, a new key
pair is made, and each browser subscribes again the next time UAM is opened
there.

## Disconnect and reconnect

Close the browser, VS Code, or the SSH window whenever you like. The turn
keeps running on Linux, including when no browser is connected. To come back,
run the same `ssh -N -L …` command and open the URL; the page loads the
current state and continues streaming. Reconnecting never sends a prompt.
A page whose live updates have not started within 20 seconds (a proxy that
holds them back, a stalled connection) shows the connection as lost and
opens them again. The service sends a heartbeat on every stream every 15
seconds; a page that has heard nothing for two and a half heartbeats (a
connection the network dropped without closing it: a Wi-Fi or mobile
handover, a laptop back from sleep, a proxy that stopped forwarding) does
the same.

Over plain HTTP, the page receives its live updates over WebSockets, because
browsers allow only six HTTP/1.1 connections per server and each tab keeps
two or more update streams open; several tabs would otherwise use them all
and stall every request. Over HTTPS the updates use ordinary event streams.
If WebSockets cannot reach the service (a proxy that does not pass them), the
page falls back to event streams.

## When Threads cannot be saved

A failed save shows a strip over the pane, "Threads could not be saved", with
the reason; UAM tries again with the next change and the strip goes when a
save succeeds.

If `sessions.json` cannot be read (a hand edit, a disk fault, a bad restore),
the service moves it aside as `sessions.json.bak.<number>` beside it and
saves nothing until it restarts, so no new state is written while the old
one exists only in the backup. This happens whether the file breaks at start
or while the service runs. The strip names the backup and says what to do: move the
backup back to `sessions.json` and restart `uam web` to get the old state
back, or restart `uam web` to start empty. While the strip shows, the browser
keeps its composer drafts, review marks and cached conversations of Threads
the service does not list.

A single Thread record that fails validation is left out when the file is
read, and the rest load as usual. Before a save can remove it from
`sessions.json`, the service copies it unchanged to
`sessions.json.dropped.<hash>` beside it and logs the path; no strip shows.
To get the Thread back, stop `uam web`, correct the record, put it back under
`sessions` in `sessions.json` and start `uam web`.

## Stop

```sh
uam web stop
```

This ends running turns, stops the provider processes the service started,
and marks those sessions interrupted. Queued messages are not sent. They are
saved with their Thread, and after the next start the queue is back, paused:
nothing in it is sent until you resume it, and you can remove messages or
clear it first. A message another Thread sent is not kept; it ends as
interrupted. Session records and the exact
provider conversation IDs are kept. After `uam web` starts again, sending a prompt to a
session reopens the same provider conversation. The Thread's selected model,
effort and context size are restored before the prompt is sent. If Copilot
cannot apply them, UAM reports the failure without sending the prompt.

## Restart onto a new version

UAM never downloads itself. Install a new version the usual way, while the
service runs: `go install` (directly or through a Go module proxy such as
Nexus or Artifactory), `make install`, or a package manager. The service
resolves the path of its binary once, when it starts (symlinks followed), and
looks at that file every 30 seconds and when Settings opens: when its size,
modification time or inode changed, it runs `<binary> version` (10 second
limit, only `PATH` in the environment). A version other than the running one
shows in Settings → UAM and access → **UAM** as "UAM <installed> is installed
(running <running>)" with **Restart**, and the Settings gear and the UAM and access
page carry an amber dot. A binary that is missing or whose `version` fails
shows the reason instead, and offers no restart. Nothing restarts until
**Restart** is chosen.

Restart waits until no Thread works or waits for anything (a turn, an answer,
queued prompts, subagents or background tasks) and no Copilot CLI update is
installing; a Thread whose conversation closed while idle holds nothing back.
Meanwhile Settings says
"Restarts when no thread is working or waiting." Then the service stops the
way `uam web stop` does, with nothing running, and runs the installed binary
in the same process: the PID, the flags (`--listen`, `--public-origin`,
`--log-headers`), the environment and the access token stay, and signed-in
browsers stay signed in. An open page reconnects and reloads onto the new
version (or offers Reload while it holds a draft or a popup). If the new
binary cannot be started, the service logs why and exits; run `uam web`
again. A service the [boot service](#boot-service) started restarts the
same way, inside its unit; the unit keeps the binary path of the last
`uam web` start. `GET /api/service` returns `{"running": "v0.15.4", "installed":
"v0.15.5", "restart": "available"}` (`restart` is `none`, `available`,
`pending` or `restarting`, with `error` when the binary cannot be read), and
`POST /api/service/restart` asks for the restart; `/api/meta` carries the
same status as `service`. With connected instances, Settings restarts the
instance on screen.

## Listen beyond loopback

By default the service listens on `127.0.0.1` only. `--listen` takes any IP
address: `0.0.0.0` for every IPv4 interface, `::` for every IPv6 interface, or
one interface's address such as `192.168.1.20`. Host names other than
`localhost` are refused.

```sh
uam web --listen 0.0.0.0:8260
```

```text
uam web started (pid 258199)
  URL:           http://127.0.0.1:8260/
  Listen:        0.0.0.0:8260
  Access token:  <64 hex characters>
  Warning: listening on 0.0.0.0:8260, so other machines can reach this service; sign-in is required
```

Other machines that can reach the port open `http://<host IP>:8260/` and sign
in with the access token. The URL printed for this host uses loopback on the
same port (`0.0.0.0` becomes `127.0.0.1`, `::` becomes `::1`); `uam web
status` shows the same URL, the listen address and the warning.

The connection is plain HTTP, so the token and the session cookie cross the
network unencrypted. Use it only on a network you trust; otherwise use SSH
forwarding or an HTTPS reverse proxy.

Any host name works, such as a LAN name, without
`--public-origin`. The cross-origin and JSON checks do not change.

## Log request headers

For debugging, `uam web --log-headers` logs one line per HTTP request: the
method, the path with its query, the remote address, the `Host`, every request
header, and whether the request was allowed or refused (`cross-origin request rejected`, the JSON content-type refusal, or
`authentication required`, with the status code). It is off by default, and
`uam web status` shows `Header logging: on` while it is on. Headers that can
carry a credential are logged as `[redacted]`: `Cookie`, `Authorization`,
`Proxy-Authorization`, and any whose name contains `auth`, `cookie`, `token`,
`key`, `secret`, `session`, `jwt`, `signature`, `password` or `credential`.
Other values are cut at 512 bytes, and bodies are never logged.
Other headers are logged as sent, so turn it off again (`uam web stop`, then
`uam web` without the flag) once you have what you need.

The lines go to the uam log, `~/.cache/uam/uam.log` (or
`$UAM_CACHE_DIR/uam.log`, or `$XDG_CACHE_HOME/uam/uam.log`), mode 0600,
rotated at 5 MiB with three backups. Each line is a JSON record:

```sh
grep '"msg":"web request"' ~/.cache/uam/uam.log
```

## Same-host HTTPS reverse proxy

The service can sit behind a reverse proxy on the same host. It accepts the
proxy's host name as is. Optionally record the public origin in the service
settings and CLI output:

```sh
uam web --public-origin https://uam.example.com
```

Caddy example:

```caddyfile
uam.example.com {
	reverse_proxy 127.0.0.1:8260 {
		flush_interval -1
		transport http {
			read_timeout 24h
		}
	}
}
```

`flush_interval -1` keeps the event stream unbuffered. The proxy must pass the
original `Host` header (Caddy does by default). This makes the service
reachable from the internet, protected by the access token; keep the token
private and rotate it if it leaks. See [Sign in](#sign-in).

## Limitations

- **Logout policy.** The service survives the end of an SSH session only when
  the host does not kill user processes at logout. systemd-logind does that
  when `KillUserProcesses=yes` (the compiled-in default on some
  distributions). Check the effective setting, including drop-ins, with
  `systemd-analyze cat-config systemd/logind.conf | grep KillUserProcesses`;
  a commented line means the distribution default applies. UAM does not
  change that policy; `uam web status` warns when it is on. The
  [boot service](#boot-service) runs under your systemd user manager, not
  the login session, so the policy does not end it.
- **Reboot.** A reboot ends the service and every running turn. Records keep
  the exact conversation IDs, so conversations can be reopened afterwards, but
  the interrupted turn is not continued. The [boot service](#boot-service)
  starts the service again at boot, or at login without lingering; without a
  systemd user manager nothing starts it until you run `uam web`.
- **Restart mid-turn.** A restart (or crash) never resumes or replays the turn
  it cut, Allow all included: Copilot conversations reopen without continuing
  pending work, so the next prompt runs normally. A shell command or tool
  call that had started and not finished is shown as an **Interrupted** card
  naming it. **Run again** only puts a prompt to run it again in the
  composer; nothing runs until you send it, and the usual permission rules
  apply. A call that was still waiting for your permission never ran: its
  card says "Not run: it was waiting for your permission", and **Ask again**
  sends the request to run it again at once, so the permission prompt comes
  back after one click (never skipped). Neither button shows on a read-only
  Thread, and Ask again is disabled while the budget is reached. Either
  request quotes the command from the call's full record, never the card's
  shortened label; when that record cannot be read, it names the call
  instead so the agent uses its own record. A command
  the restart did not stop may still have run to its end.
- **Retired UAM terminal sessions.** Saved terminal records and profiles stay
  on disk but have no controls in current UAM. Use the older binary to stop
  existing terminal hosts before replacing it. Copilot conversations can
  still be imported as Threads after the in-use check.
- **Removed planner.** The planner was removed
  ([ADR 0007](adr/0007-remove-the-planner.md)). At startup uam deletes its
  `board.db` (with `board.db-wal` and `board.db-shm`) and the lane worktrees
  under `lanes/` beside `sessions.json`, and each lane's repository forgets
  its worktree. The `uam-plan-*` branches it created in a Project's
  repository stay: list them with `git branch --list 'uam-plan-*'` and, after
  checking that nothing on a branch is still needed, remove it with
  `git branch -D <branch>`.
- **Copilot sessions without a prompt.** Copilot saves a conversation only
  after its first message. A session created without a prompt cannot be
  reopened after the service restarts.
- **Diagrams.** Only fenced ` ```mermaid ` blocks render; other diagram
  languages stay code. The React Flow view takes box-and-arrow diagrams of
  up to 60 nodes; larger ones and other Mermaid types (sequence, Gantt, pie
  and the like) show as the Mermaid image. Each diagram the page cannot read
  itself costs one Utility-model call per source, again after a restart. Mermaid draws with the interface font (Figtree, embedded
  in each diagram), and a diagram wider than the pane is scaled down; open it
  for full size. The first diagram on a page fetches a 3.4 MB script, once.
- **Late steers (Copilot).** A steer that arrives while Copilot writes the
  last reply of a turn is answered right after that reply, in the same turn.
  Steered messages look like any other message. One that arrives
  just after the turn ended starts a new turn.
- **Selection changes (Copilot).** UAM does not force compaction to make a
  smaller context size fit. If Copilot requires consent or cancels a switch,
  the change fails and the Thread keeps its recorded selection. Returning
  effort to Default uses an experimental Copilot SDK operation, separate
  from the model switch. If that reset fails after the switch, or Copilot
  cannot confirm which settings applied, UAM marks the Thread failed and closes
  the conversation. The provider may have partly changed; UAM does not claim
  the selection succeeded or try to roll it back. The next explicit send
  must first restore the recorded settings successfully.
- **Detached shells (Copilot).** Copilot CLI reports a running detached
  shell's process id as a decimal number (`3892667.0`), which the Copilot
  SDK (still in 1.0.34) cannot read, so it rejects the whole task list. UAM
  reads the list itself, one entry at a time, so detached shells are listed
  and can be stopped like any other, until a turn is stopped while one
  runs (see Stop turn). An entry UAM still cannot read is left
  out and the rest stay listed. Only when no entry can be read does the chip
  say Status unavailable and keep the shells reported before. Until the list
  reads again, a subagent's follow-up and an autopilot turn waiting on an
  attached shell may also stay running.
- **Copilot session diffs.** A Thread's own files come from Copilot's
  session diff, which includes files written by shell commands, read while
  the conversation is open, plus its edit tool calls. uam saves each read
  with the Thread, so a closed Thread, also after a uam restart, uses the
  last read without resuming its conversation. The diff is read when the
  Changes view shows it or when Settle or Archive checks the Thread, so a
  file written through a shell command after the last read does not stop
  Settle or Archive until the conversation opens again.
- **Opening a web conversation elsewhere at the same time.** Do not
  continue a web session's conversation in Copilot's own terminal UI while
  the web interface has it open.
- **Commands started by a provider that crashes.** Copilot runs shell
  commands in separate process sessions. If the provider process is
  killed abruptly, a command it had already started may keep running until it
  finishes; UAM does not track or stop it.
- **Older uam binaries** do not know about web sessions and show them as
  ordinary stopped sessions.

## Token usage and estimated cost

The Usage button beside Settings opens a popover with Today,
7 days, 30 days, and Lifetime totals. Each model shows input, output, cache,
and estimated USD cost; its bar shows that split as proportions. Cache is read plus write tokens; each model's info
tip splits it into read and written. Input already includes cache. Totals
preserve the harness's reported accounting; reasoning already included in
output is counted once. The 7-day and 30-day windows include today and use
the service's local dates.

UAM records SDK-reported Copilot thread, subagent, and Background AI usage.
The embedded `aiusage-core` library also reads local harness records,
including Claude Code, Codex, OpenCode, and external Copilot sessions: every
15 minutes, and when the Usage popover or token costs are read, at most once a
minute. The popover first shows the last reading and its age.
No aiusage CLI installation or provider billing API is needed. Rows identify
the harness, even when several harnesses use the same model.

SDK counts remain authoritative while UAM owns a Copilot session. Ownership
intervals are saved before inference and closed on disconnect, so replayed
OTEL does not count the same call twice and later terminal usage can count.
Existing daily totals remain in `web-token-usage.json`; local harness records
and collection checkpoints live in `web-token-usage.db` beside it. Both survive
thread removal and have no retention cutoff. A model call's counts, in these
totals and on the turn's timing in `sessions.json`, are saved with the turn's
end or the Thread's next change, at the latest 30 seconds after the call, so a
crash loses at most that much. Since older daily totals lack call
identities, external Copilot history is imported only after a saved one-time
cutover. Other harnesses can contribute older local history. After an unclean
shutdown, an ownership interval without a known end is excluded through
recovery and marked as incomplete coverage. Copilot telemetry without a
usable session identity is also omitted and marked incomplete.

If any `OTEL_*` or `COPILOT_OTEL_*` environment configuration exists, UAM leaves
it untouched, including explicit disable flags, exporter destinations, and
content capture settings. Otherwise UAM enables a private local file export
for its Copilot child process under `~/.copilot/otel/`, with message content
capture off. This does not change the user's shell or separately launched
Copilot. An export the CLI never wrote to is removed when that CLI stops, or
by a later start once it is 30 days old. A remote-only exporter supplies no
local history to aiusage-core;
UAM's own SDK usage remains available. The usage database omits raw payloads,
activity, turn-context, and code-change records even when the user's exporter
captures content. User-configured telemetry files retain their own content
and retention settings.

Lifetime means all recorded usage, not a provider account's complete history.
The popover distinguishes collection failures from zero usage. Prompt-length
estimates are excluded. The open popover refreshes every 15 seconds.

Settings → Models → Token costs lets you set prices for a model, including
models missing from the bundled catalog. Prices are USD per million tokens.
Input and Output are required; Cache read and Cache write are optional. An
absent cache price uses the Input rate; an explicit zero is free. Removing a
manual override restores the bundled price, or marks the model Unpriced if
none exists. Costs use current base rates for every period, excluding tier,
batch, priority, tool and other non-token charges. They are estimates, not
invoices or Copilot credit balances. When no token rate is available, a
source-reported cost is retained, including harnesses that report costs without
tokens. Totals identify unpriced models and show a partial cost when only some
usage has prices.

The build embeds a pinned, MIT-licensed LiteLLM token-price snapshot. It needs
no runtime network fetch or LiteLLM dependency. To refresh it before a build,
run `python3 scripts/update-model-prices.py <full BerriAI/litellm commit SHA>`
and review `internal/web/model-prices.json` and `model-prices.LICENSE`.
Pricing matches exact IDs, plus Copilot's dotted Claude version spelling.
Custom endpoint prefixes are retained so unrelated provider prices are not
silently assigned to them.
