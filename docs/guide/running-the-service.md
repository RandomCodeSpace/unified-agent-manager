---
id: guide/running-the-service
kind: guide
summary: Start, check, stop and restart the service, get notifications and alerts, sign out browsers, replace the access token, and open UAM from other machines.
status: current
topics: [service, health, report, notifications, alerts, webhook, ntfy, slack, teams, reconnect, access-token, file-links, reverse-proxy, loopback, daemon]
covers:
  - internal/daemonruntime/
  - internal/cli/web.go
  - internal/web/restart.go
  - internal/web/health.go
  - internal/web/health_report.go
  - internal/web/alerts/
  - internal/web/disk_low.go
  - internal/web/sign_ins.go
  - internal/web/resume.go
  - internal/web/sent_prompt.go
  - web/packages/ui/src/components/settings/alerts.tsx
  - web/packages/ui/src/components/NotifyOffer.tsx
  - web/packages/ui/src/components/UamService.tsx
  - web/packages/ui/src/components/settings/health.tsx
  - web/packages/ui/src/components/DiskNotice.tsx
  - web/e2e/act-restart.spec.ts
  - web/e2e/settings-alerts.spec.ts
  - web/e2e/settings-health.spec.ts
  - web/e2e/shell-restart.spec.ts
  - web/e2e/shell-disk-low.spec.ts
---

# Running the service

Part of [[guide/index]].

UAM is a service in the background of your Linux machine. This page tells how to
start, check, restart and protect it, how it tells you that a Thread needs you, and
how to open it from other machines.

| To | Do this |
|---|---|
| Start UAM, or see its address and token | `uam web` |
| See if it runs, without the token | `uam web status` |
| Stop it, with all work | `uam web stop` |
| Start it again with a new version | [[#Restart UAM]] |
| Find out why something does not work | [[#Health]] |
| Get a message on your phone or computer | [[#Notifications]] |
| Sign out a lost device | [[#Sign out all other browsers]] |

You can close the shell and the browser after `uam web`. On most machines UAM also
starts at boot. See [[guide/getting-started#Boot service]].

## Health

Open **Settings → Server → Health** when something does not work. Each line is one
check: **OK**, **Look at this** or **Broken**. If a line is not OK, it tells the
next step. The checks run when you open the page and when you choose **Check
again**. They only read.

They cover UAM, the Copilot CLI and its sign-in, Git, the GitHub CLI, each GitLab
host, [[#Proxy and certificates|proxy variables]], the boot service, the disk,
[[#Alerts to a web address|alerts]], the last backup and the last error in the log.

The Settings icon has a red mark when Copilot is signed out or its CLI is too old.

### Copilot is slow to start

On a busy machine, UAM can show **Copilot is slow to start. UAM tries again.** You
do not have to do anything. UAM asks again after 5, 15 and 30 seconds and then each
minute. A new Thread keeps your message until then.

### Send a report

**Download a report** makes a text file for a person who helps you. It has the
versions, the checks, settings that are switches or numbers, and the last 200 lines
of the log. It leaves out names, paths, hosts, accounts, messages, addresses and
keys. You see the whole text before you save it.

## Notifications

Your browser can tell you when a Thread needs an answer or a permission, failed or
finished.

1. Open **Settings → This browser → Appearance & alerts**.
2. Turn on **Notify me when a thread needs me or finishes**.
3. Allow notifications when the browser asks.

Do this in each browser. On an iPhone or iPad, first
[[guide/getting-started#Install as an app|add UAM to the Home Screen]] and sign in
there. A phone needs an HTTPS address.

Notifications come also when UAM is closed, if the server can reach the push service
of the browser. If this does not work, keep a tab open. You get none for a Thread
that is open on a screen of yours.

A notification has the name of the Thread and the question. For a permission, it
has only the first words of the command, such as `git push`.

## Alerts to a web address

UAM can also send its notices to one web address: an ntfy topic, a Slack or Teams
webhook, or a script. Use this when browser notifications do not reach you. It is
off by default and applies to the whole server.

1. Open **Settings → Server → Alerts**. Enter the **Address** and choose **Save**.
   It must start with `https://`. `http://` works only for the machine of UAM, such
   as `http://localhost:9000/`.
2. Choose the **Format**: **Plain JSON**, **Slack/Teams text** (JSON with one field,
   `text`) or **ntfy**.
3. Choose **Send a test**. The page tells if the address took it.
4. Turn on **Send alerts to a web address** and choose the notices.

UAM sends an alert also while a page shows the Thread. An alert has the Thread's title,
its state and its address. It has no text from the conversation. **The title can repeat
words of your first message.** [[guide/threads#Names and titles|Rename the Thread]] if
that is a problem.

**Plain JSON** looks like this. `kind` is `question`, `permission`, `failed`,
`finished` or `test`. When UAM sends a notice again, `key` is the same.

```json
{
  "key": "4be1…:finished:812",
  "kind": "finished",
  "title": "Night check",
  "state": "Finished",
  "url": "https://uam.example.com/#task=4be1…"
}
```

UAM treats the address as a secret. It stores it encrypted and shows only its host.

If the address does not answer in 15 seconds, UAM tries at most three times. Up to
20 alerts wait, and UAM leaves out the rest. A failure changes nothing in the
Thread. [[#Health]] shows the reason.

## Disconnect and reconnect

Work continues when you close the browser or the SSH tunnel. Open the same address
again to continue. The page shows the Thread that this browser showed last, and
sends nothing by itself.

When the connection is lost, a line at the top says so, and the page connects again
by itself. If the page stays behind, look for a proxy that holds back the data. See
[[#Same-host HTTPS reverse proxy]]. One sign-in can have about 30 pages open. HTTPS uses event
streams. Plain HTTP tries WebSockets first and falls back to event
streams, which can exhaust the browser's connection limit across tabs.

## When the disk is nearly full

UAM reads the free space of its settings folder and of the worktrees
folders every five minutes. With less than 10% and less than 10 GB free, a
line at the top of every page says how much is left, for example "The disk
of the worktrees has 1.8 GB left". **Remove old worktrees** opens
**Settings → Threads → Projects & worktrees**. Below 100 MB the line turns
red, and browsers with [[#Notifications]] on get one alert for this disk
until it has space again. While a UAM page is visible on any of your
devices, its line is enough and no browser gets one. The
[[#Alerts to a web address|web address for alerts]] gets one each time. UAM stops and holds nothing.

The line goes from 12% or 12 GB free. If you close it, it comes back in this
browser only when less than 100 MB is left, or after there was space again.
A disk that cannot be read keeps its line. [[#Health]] looks at the share
alone, so it can ask for a look earlier.

## When Threads cannot be saved

**Threads could not be saved** shows the reason, for example a full disk. Correct it.
**Until the warning goes away, a restart can lose the last changes.**

**A broken file.** If UAM cannot read `sessions.json`, it renames it to
`sessions.json.bak.<number>` and saves nothing until the next start.

1. Copy new work that you need to another place.
2. Run `uam web stop`.
3. Put a good copy at the place of `sessions.json`. UAM keeps
   [[guide/backups#Daily copies|a copy of each of the last seven days]] on which it
   changed. Without a file, UAM starts empty.
4. Run `uam web`.

**One broken Thread.** UAM leaves it out and starts with the others. The log names a
file `sessions.json.dropped.<hash>` with its record.

**An older version of UAM** can find entries that it does not know, such as a new
kind of routine. It keeps them in the file and works without them. A notice tells how
many there are. They work again after an update.

## Stop

```sh
uam web stop
```

This interrupts active turns and stops the provider processes UAM
started. After `uam web` starts again, your queued messages return
paused, unless UAM [[#Resume interrupted turns|continues the turn]] they
wait for. Review, remove or resume them. Messages from another Thread
are interrupted and do not return to the queue.

A Thread is also **Interrupted** when its turn had ended but its
subagents or background commands still ran. The last turn's line names
them. A crash or a reboot has the same result as a stop.

If UAM stops while it hands a message to the agent, the next start looks
for the message in the saved Copilot conversation. A message that arrived
counts as sent. One that did not is first in the paused queue, or goes by
itself (see below). When UAM cannot tell, for example because the
conversation cannot be read, the message is also first in the paused
queue, with the note **UAM could not check if this message arrived**.
Resume sends it again. Remove it if the agent already has it. Until then,
new messages wait behind it.

Your next prompt reopens the saved Copilot conversation. If UAM cannot
restore the recorded model, effort and context size, it reports the
problem and withholds the prompt. Check [[guide/limitations]] before
retrying interrupted work.

## Resume interrupted turns

**Settings → Threads → Conversation → Resume interrupted turns** says
whose unfinished work continues when the web service starts:

- **Never** continues nothing.
- **In Allow all**, the default, continues Threads in Allow all.
- **Always** continues Threads in every permission mode.

An earlier version had a switch here. If it was on, the setting is now
**Always**. If it was off, the setting is now **In Allow all**: choose
**Never** to keep it off. If your shell runs `uam web` in `.bashrc`, the
first shell that starts UAM after a reboot triggers recovery. Opening
another shell while the service is running does nothing to your turns.

After a stop or crash, UAM sends one new continuation to each eligible
active Thread in its saved conversation. It asks the agent to check
what finished and to ask unanswered questions or request permission
again. It names the subagents and background commands that ran, also when
the turn itself had ended, so that the agent can start them again. The
agent does an action that the restart cut again when that is safe. It asks
you first only when a second time could do harm, such as sending,
publishing, paying or deleting. It uses the Thread's existing permissions
and can spend tokens or repeat side effects. Review any uncertain results.

UAM continues one Thread after the other. If it stops again before it
continued all of them, the next start continues the rest.

When your last message did not reach the agent before the stop, UAM sends
that message instead of a continuation. It tells the agent what the
restart cut. A message UAM could not check waits for you.

A question is asked again once. If UAM restarts again before you answer
it, the Thread stays interrupted and asks nothing. Type your answer in the
composer to continue. Once you answer or send a message, a new question
cut off by a later restart is asked again once.

Messages that waited behind a turn go after it once UAM continues it, in
their order. They stay paused when the turn is not continued, or when the
queue was already paused before the restart. A Thread that
[[guide/threads#Threads that wait to start|waited to start]] keeps waiting
and begins by itself. Stopped turns, older
interruptions, routine runs, exhausted budgets and unconfirmed submissions
are skipped. If the provider cannot reopen a conversation, check its
status and continue manually.

## Restart UAM

A restart keeps the address, the flags and all sign-ins. Use it after you installed a
new version.

1. Choose **Restart UAM** in **Settings → Server → UAM and access**, or in the menu
   of the UAM logo (right-click or long-press). After an update, the button reads
   **Restart onto \<version\>**.
2. If Threads work, choose how to continue:
   - **Restart now** stops them. They are **Interrupted**. Send a message to
     continue them.
   - **Restart when idle** waits until no Thread works, waits for you or has a
     message in the queue. **Cancel restart** ends the wait.

Open pages connect again or reload by themselves. If you have unsaved work, they
offer **Reload**. If the new version does not start, read the log, correct the
installation and run `uam web`.

## Access token and sign-ins

Each browser signs in with the access token. `uam web` on the server prints it. The
browser then stays signed in for 30 days.

Too many wrong tokens block sign-in for up to ten minutes. A browser that signed in
before has its own limit, so wrong tries of others do not block it.

If other web services run on the computer where you browse, open UAM over
[[#Same-host HTTPS reverse proxy|HTTPS]] or in a browser profile that you use only
for UAM.

If `uam web status` reports a service without authentication, run `uam web stop`, then
`uam web`.

### Log out

**Settings → Server → UAM and access → Log out** ends the sign-in of this browser. Its
open pages stop, and its [[guide/approvals-and-safety#Terminal|Terminal]] commands
end. Agents continue to work.

### Sign out all other browsers

**If you lose a device, do this at once.** On the same page, choose **Sign out all
other browsers**. It ends all other sign-ins with their pages, file links,
notifications and Terminal commands. This browser stays signed in, and the Threads
continue. The others can sign in again with the token.

### Replace the access token

**If somebody else knows the token, replace it at once.** On the same page, choose
**Make a new access token**. The old token stops, and all other browsers are signed
out. The page shows the new token once.

If you cannot sign in, or want a token of your own, use the server. This signs out
every browser and interrupts the work.

1. Run `uam web stop`.
2. Run `uam web token set` and type the token. For a random one, delete
   `~/.config/uam/web-token` instead.
3. Run `uam web`.

A token has 24 to 256 printable ASCII characters without spaces. The command also
reads a private file: `uam web token set < my-token-file`. Do not write the token in
a command: other programs can see it there.

### File links

**A link to a file of UAM is a secret.** Over HTTP, each person with the link can
open it without a sign-in. The link of a Thread covers its files for 12 hours. A
temporary link covers one file for five minutes. Over HTTPS, the browser also needs
its sign-in.

## Listen beyond loopback

UAM listens only on its own machine. From another computer, use an
[[guide/getting-started#Connect from Windows|SSH tunnel]] or
[[#Same-host HTTPS reverse proxy|HTTPS]]. In a network that you trust, UAM can also
listen on the address of the machine:

```sh
uam web --listen 192.168.1.20:8260
```

Replace the address with yours. `0.0.0.0:8260` listens on all addresses.

**Direct HTTP shows the token, the sign-in and file links to the network.** Each
person who can reach the port can try to sign in. Allow only machines that you trust.

## Same-host HTTPS reverse proxy

A proxy gives UAM an HTTPS address. You need this for a phone. UAM stays on its own
machine.

1. Start UAM with its public address. UAM uses it in alerts and links.

   ```sh
   uam web --public-origin https://uam.example.com
   ```

2. Set up the proxy on the same machine. This is an example for Caddy.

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

Another proxy must do these things:

- keep the `Host` header and send `X-Forwarded-Proto: https`;
- add the address of the client to `X-Forwarded-For`;
- not hold back event streams;
- pass on `Sec-Fetch-Site` and `Sec-Fetch-Dest`;
- not set `Cross-Origin-Resource-Policy` to `same-origin` or `same-site`, because
  this blocks file previews and published pages.

A proxy on another machine works too, but then all new browsers share one
[[#Access token and sign-ins|sign-in limit]].

Over HTTPS, UAM sends `Strict-Transport-Security` for one year. The browser then uses
only HTTPS for this name.

**A public address shows the sign-in page to everyone.** Keep the token private, and
[[#Replace the access token|replace it if it leaks]].

## Proxy and certificates

UAM and the programs that it starts use these variables of the shell in which you run
`uam web`:

- `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `ALL_PROXY`, also in lower case;
- `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`.

To change them, run `uam web stop`, set them, and run `uam web`.

UAM also keeps them for the start at boot, in the file `boot-service.env` beside the
token. Only your user can read it, because a proxy address can have a password.
`uam web status` names the variables that this file does not have.

## When memory runs out

When the machine has no more memory, Linux ends one process, often a large test run.
With the [[guide/getting-started#Boot service|boot service]], only that command fails.
UAM and the other Threads continue. If Linux ends UAM itself, it starts again after
ten seconds.

If your boot service comes from an earlier version, run `uam web stop`, then `uam web`
once. Until then, one ended command stops UAM and all Threads.

## One service per settings folder

Only one UAM can use a settings folder. A second one does not start and names the
process that uses it. Stop that process, or set `UAM_CONFIG_DIR` to another folder for
the second one.

## Log request headers

To look for a problem with a proxy, start UAM with `uam web --log-headers`. Then read
the requests:

```sh
grep '"msg":"web request"' ~/.cache/uam/uam.log
```

The log has no bodies and hides the usual password headers. **Other headers and
addresses can still have secrets.** Stop UAM and start it without the flag when you
are done.

If you set `UAM_CACHE_DIR`, the log is `$UAM_CACHE_DIR/uam.log`. If you set only
`XDG_CACHE_HOME`, it is `$XDG_CACHE_HOME/uam/uam.log`.
