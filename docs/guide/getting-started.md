---
id: guide/getting-started
kind: guide
summary: Requirements, starting uam web, connecting over SSH/LAN, signing in, boot service, installing as an app, and copying the source.
status: current
topics: [getting-started, install, sign-in, boot-service, pwa]
covers:
  - internal/cli/web.go
  - internal/cli/boot_service.go
  - internal/cli/source.go
  - internal/sourcebundle/
  - web/e2e/sign-in.spec.ts
  - web/e2e/first-thread.spec.ts
---

# Getting started

Part of [[guide/index]].

## Requirements

On Linux, install UAM from a release or run `make install`. The binary
includes the web interface. Install GitHub Copilot CLI separately. Start
UAM from a login shell where `copilot` and `node` are on `PATH`.

UAM uses your Copilot configuration, credentials and permission rules.
Sign in to Copilot as usual or later in Settings → Accounts → GitHub
Copilot. See [[guide/copilot#GitHub Copilot sign-in]].

## Start the service

```sh
uam web
```

The service runs in the background and listens only on
`127.0.0.1:8260` by default. Open `http://127.0.0.1:8260/` on the host
or use the SSH tunnel below. **Keep the printed access token private.**
Running `uam web` again shows the same connection details and token.
Use `uam web status` to check the address, version and boot service
without printing the token.

To change startup flags, wait for work to finish, run `uam web stop`,
then start again, for example with `uam web --listen 127.0.0.1:18260`.
For direct LAN access see [[guide/running-the-service#Listen beyond loopback]].

### Boot service

If a systemd user manager is available, `uam web` enables
`uam-web.service` for future boots with the binary and flags you used.
It requests lingering without sudo. If that fails, the unit starts at
login and stops at last logout. Without a user manager, start UAM by hand
after reboot. Check `uam web status` for warnings about logout and
missing custom model keys. See [[guide/limitations]].

If `uam-web.service` already exists and UAM did not write it, UAM
leaves it as is. `uam web` does not rewrite or enable it, `uam web status`
says so, and `uam web service remove` refuses to remove it.

The boot service has a limited environment. When starting manually,
set any `UAM_BYOM_*` variables your models need, and the proxy and
certificate variables your network needs. UAM refreshes the owner-only
`boot-service.env` beside the token from that environment. Omitted ones
disappear and what needs them can fail at boot. See
[[guide/running-the-service#Proxy and certificates]].

`uam web service remove` disables and removes UAM's unit and key file.
It leaves the running service and lingering alone. To allow installation
again, remove `boot-service-removed` beside the token and start UAM.
Use `loginctl disable-linger` only if no other user service needs it.

## Connect from Windows

Use Windows OpenSSH in PowerShell, substituting your Linux login and host.

```powershell
ssh -N -L 127.0.0.1:8260:127.0.0.1:8260 you@linux-host
```

Leave the window open and browse to `http://127.0.0.1:8260/`. The
tunnel listens only on your computer. If the local port is busy, change
the first `8260` to `18260` and open `http://127.0.0.1:18260/`.
The second port must match the Linux service.

## Sign in

Enter the UAM access token. Sign-in is required even on loopback. If
`uam web status` reports an unauthenticated legacy service, run
`uam web stop`, then `uam web`. UAM refuses to reuse it.

The browser gets a 30-day HttpOnly session cookie. Sign in again when it
expires. Too many attempts from one address or across the service can
block sign-in for up to ten minutes. Wait a few minutes, then try again.

When other local web services run on the computer you browse from, open
UAM through its HTTPS address or in a browser profile used only for UAM.
See [[guide/running-the-service#Same-host HTTPS reverse proxy]].

**Treat file links as private.** Over HTTP, anyone with a signed link
can use it until it expires or access is revoked, even without signing in.
A Thread key covers that Thread's files for 12 hours. A temporary grant
covers one file for five minutes. Over HTTPS, the browser also needs
a valid cookie for that host and file grant or Thread. Use SSH forwarding or
[[guide/running-the-service#Same-host HTTPS reverse proxy]] for remote access.

Settings → Server → UAM and access → **Log out** revokes this session,
including copies of its cookie and its file views. Other sign-ins stay
active. Revocation survives restarts unless UAM cannot save
`web-signed-out.json`. If the log reports that failure, fix the storage
problem and rotate the token to invalidate all sessions.

**If the token leaks, rotate it promptly.** Run `uam web stop` first.
This interrupts active turns. Remove the owner-only token file
`~/.config/uam/web-token` (or `$UAM_CONFIG_DIR/web-token`) and run
`uam web` to generate a fresh token. To replace the old token yourself
without deleting it first, use the hidden prompt (`uam web token set`)
or supply a private file while stopped.

```sh
uam web token set < my-token-file
uam web
```

Use 24–256 printable ASCII characters without whitespace. The command
reads the first line, trims surrounding whitespace and leaves the old
token intact on invalid input. Keep secrets out of shell arguments,
history and the environment agents inherit.

## Install as an app

Use HTTPS or loopback HTTP. Plain HTTP on another host cannot install
the app. In Chrome or Edge choose **Install UAM** or **Install app**.
In Safari on iPhone or iPad choose **Share → Add to Home Screen**.

The app needs a live connection. After an update it reloads automatically
when safe. If a draft, upload or dialog is open, finish or save your work
before choosing **Reload**.

## Copy the source

Each binary built with `make build`, `make install` or `go install` from a
release tag carries the source tree it was built from, including the frontend.
`uam source` writes that tree into a new or empty directory:

```sh
uam source --module gitlab.com/your-group/uam ./uam
```

`--module` moves the copy to another Go module path. Every text file then
names the new path in place of the original: `go.mod`, Go imports, the
Makefile, release settings and repository links. Without `--module` the copy is
unchanged. The copy has no Git history; run `git init` in it to start one.
A binary built with plain `go build` from a source checkout has no archive and
says so.
