# Getting started

Part of the [web guide](../web.md).

## Requirements

On the Linux host:

- `uam` installed from a release or `make install`. The web assets are built
  into the binary; Node.js is not needed to serve them.
- `copilot` (GitHub Copilot CLI, which needs `node` on `PATH`), installed and
  signed in exactly as for the terminal, or signed in later from Settings (see
  [GitHub Copilot sign-in](copilot.md#github-copilot-sign-in)). UAM reuses its existing
  configuration, credentials, model settings, and permission rules. It does
  not install or reconfigure it. It updates it only when asked in Settings,
  the way it was installed, and only to a release the Copilot SDK built into
  UAM accepts (see **Copilot CLI updates** under
  [GitHub Copilot sign-in](copilot.md#github-copilot-sign-in)).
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
directly, see [Listen beyond loopback](running-the-service.md#listen-beyond-loopback).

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
