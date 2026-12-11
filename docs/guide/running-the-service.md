---
id: guide/running-the-service
kind: guide
summary: Browser notifications, reconnecting, stopping/restarting uam web, listening beyond loopback, and reverse proxy setup.
status: current
topics: [service, notifications, reconnect, reverse-proxy, loopback, daemon]
covers:
  - internal/daemonruntime/
  - internal/cli/web.go
  - web/e2e/act-restart.spec.ts
  - web/e2e/shell-restart.spec.ts
---

# Running the service

Part of [[guide/index]].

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
shows in Settings → Server → UAM and access → **UAM** as "UAM <installed> is installed
(running <running>)" with **Restart**, and the Settings gear and the UAM and access
page carry an amber dot. A binary that is missing or whose `version` fails
shows the reason instead, and offers no restart. The next check retries a
failed version read even if the file is unchanged. Nothing restarts until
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
again. A service the [[guide/getting-started#Boot service|boot service]] started restarts the
same way, inside its unit; the unit keeps the binary path of the last
`uam web` start. `GET /api/service` returns `{"running": "v0.15.4", "installed":
"v0.15.5", "restart": "available"}` (`restart` is `none`, `available`,
`pending` or `restarting`, with `error` when the binary cannot be read), and
`POST /api/service/restart` asks for the restart; `/api/meta` carries the
same status as `service`.

## Listen beyond loopback

By default the service listens on `127.0.0.1` only. `--listen` takes any IP
address: `0.0.0.0` for every IPv4 interface, `::` for every IPv6 interface, or
one interface's address such as `192.168.1.20`. Host names other than
`localhost` are refused.

```sh
uam web --listen 0.0.0.0:8260
```

```text
uam web started (pid 12345)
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
rotated at 5 MiB with three backups. If rotation fails, the next write
retries it. Each line is a JSON record.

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
private and rotate it if it leaks. See [[guide/getting-started#Sign in]].
