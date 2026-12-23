---
id: guide/running-the-service
kind: guide
summary: Checking the service's health, browser notifications, alerts to a web address, reconnecting, stopping/restarting uam web, network settings, the access token, listening beyond loopback, and reverse proxy setup.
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

## Health

Open **Settings → Server → Health** when something does not work. Each line
is one check: **OK**, look at this, or **broken**, with what UAM found. A
line that is not OK names the next step, or has a button for the Settings
page that takes it. The checks run when the page opens and when you choose
**Check again**, never by themselves. They only read: a look at the page
starts and restarts nothing. A check that has not answered after 10 seconds
says so.

- **UAM**, its version and whether an installed one waits for a restart.
- **GitHub Copilot**: the CLI against the oldest release UAM accepts, the
  sign-in, the runtime, and Node.js when the CLI needs it. While Copilot does
  not run, the sign-in is the one UAM knew last.
- **Git**, **GitHub CLI** and **GitLab**, one line for each GitLab host your
  Projects use. A missing GitHub CLI needs a look only while a feature that
  uses it is on.
- **Proxy and certificates**: which of the
  [[#Proxy and certificates|variables]] the running service has, by name only,
  and which of them a start at boot does not get.
- **Boot service**: whether UAM starts at boot.
- **Disk**: the free space for the settings and the worktrees, and whether UAM
  can write there.
- **Alerts**, while [[#Alerts to a web address|alerts]] are on: when the last
  one arrived, or why it did not.
- The newest **Backup** or daily copy (a look after 30 days without either), the
  size of the data and the log, and the **Last error** in the log.

The Settings icon has a red mark while UAM knows, without a check, that
Copilot is signed out or its CLI is too old. With a custom model, Threads run
without the sign-in and the mark stays away.

### Copilot is slow to start

On a busy machine the Copilot CLI can take longer to answer than UAM waits
when it starts. The page and `uam web` then say **Copilot is slow to start.
UAM tries again.** You have nothing to do: UAM asks again after 5, 15 and 30
seconds and then every minute, gives the CLI more time, and the page follows
by itself. A new Thread keeps the message you typed until then. A CLI that is
missing, too old or broken still says so at once.

### Send a report

**Download a report** shows a text file and then saves exactly that text.
It holds the versions, the system and its kernel, the checks, the settings
that are switches or numbers, how many Projects and Threads there are, and
the last 200 lines of the log. A log line has its time, level, message and
the fields known to be safe. The report leaves out everything else: names,
paths, hosts, accounts, prompts, addresses, keys and values of variables.

## Notifications

In **Settings → This browser → Appearance & notifications**, turn on **Notify me
when a thread needs me or finishes** and allow notifications. On iPhone
or iPad, [[guide/getting-started#Install as an app|add UAM to the Home Screen]],
then sign in and enable notifications there.

When a Thread first needs you or finishes while the page is in the
background, UAM offers this once at the top of the page. **Turn on** asks
the browser for permission. **Not now** ends the offer; the switch stays
in Settings. In an iPhone or iPad tab the offer says to install the app
first.

An alert opens the Thread that needs an answer or permission, failed,
or finished working. It shows the Thread name and, for a question, its
text. For a permission it shows the kind and the command's first words,
such as `git push`; open the Thread for arguments, paths and addresses.
A Thread visible on any of your devices suppresses push alerts for it
everywhere.

Web Push works with UAM closed if the server can reach the browser's
push service over HTTPS. If push setup fails, keep a tab open for alerts.
If permission is blocked, check browser or organisation settings.
Turning the switch off unsubscribes this browser.

## Alerts to a web address

UAM can also send its notices to one web address, for example when browser
notifications do not reach you on each computer. The address can be an ntfy
topic, a Slack or Teams webhook, or a script of yours. This is off by default
and applies to the server, not to one browser.

1. Open **Settings → Server → Alerts to a web address**, enter the **Address** and choose
   **Save**. It must start with `https://`. `http://` works only for the
   computer that UAM runs on, such as `http://localhost:9000/`.
2. Choose the **Format**. **Slack/Teams text** sends JSON with one field,
   `text`. A Teams workflow must read that field. **ntfy** sends the state as
   the message, with the title and the link in ntfy's headers.
3. Choose **Send a test**. The page says if the address took it.
4. Turn on **Send alerts to a web address** and choose which notices to send.

An alert has the Thread's title, its state and its address, which is the
[[#Same-host HTTPS reverse proxy|public address]] if one is set. It has no text
from the conversation, no file names and no prompt. But a title can repeat
words of your first message. [[guide/threads#Names and titles|Rename the Thread]]
if that is a problem. An alert is sent also while a page shows the Thread.

**Plain JSON** has these fields. `kind` is `question`, `permission`, `failed`,
`finished` or `disk`, and `test` for a test. `key` is the same if UAM sends one notice again.

```json
{
  "key": "4be1…:finished:812",
  "kind": "finished",
  "title": "Night check",
  "state": "Finished",
  "url": "https://uam.example.com/#task=4be1…"
}
```

The address can hold a secret. After you save it, UAM shows only its host. The
log and the report never have it. It is stored encrypted, and a
[[guide/backups#Make a backup|backup]] has it only with a passphrase.

UAM sends each notice once. If the address does not answer in 15 seconds or has
a problem of its own, UAM tries at most three times. UAM does not follow a
redirect. Alerts go one after the other, in the order of the notices. When an
address is slow, up to 20 alerts wait, and UAM leaves out the rest. When you
change the address or turn alerts off, UAM drops what waits. A failure changes nothing in the Thread. [[#Health]] shows the last one
with its reason until the next alert arrives.

## Disconnect and reconnect

Agent work continues while the service runs. You can close the browser
or SSH tunnel. Check [[guide/limitations]] for Linux logout policies
and [[guide/approvals-and-safety#Terminal]] for commands that end on
disconnect.

Reopen the [[guide/getting-started#Connect from Windows|SSH tunnel]]
if needed and return to the same URL. Opening the UAM address without a
Thread in it, as the installed app does, returns to the view this browser
showed last. The page catches up without sending a prompt. It retries stalled connections automatically.
While the connection is down, a line at the top says so. On a phone it
reads **Reconnecting. Work continues.** If
updates keep stalling, check for proxy buffering. One sign-in can hold 64
event streams open, enough for some 30 pages; one more ends the oldest. HTTPS uses event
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

**Threads could not be saved** shows the cause. For a temporary error,
such as a full disk, fix the problem. UAM tries again after 30 seconds and
with each change; check that the warning clears. Until then, changes may be
lost on restart, and UAM starts no turn that it cannot save. If UAM started
while the disk was full, the interrupted threads continue once it can save.

If UAM moved a broken `sessions.json` to `sessions.json.bak.<number>`,
saving stays disabled until restart. Preserve any new work separately.
Stop UAM and keep a copy of the backup. To recover the previous state,
repair or restore a valid copy as `sessions.json` before starting UAM.
UAM keeps [[guide/backups#Daily copies|a copy of each of the last seven days]]
it changed. Restarting without that file starts empty.

If UAM can read the file but skips an invalid Thread, the other Threads
load without a banner. Look in the log for a `sessions.json.dropped.<hash>`
file beside `sessions.json`. Stop UAM, back up the current file, correct
the saved record and put it back under `sessions`, then start UAM.

After you go back to an earlier version, that version can find saved
entries it cannot use, such as a routine with a new kind of schedule or a
custom model with a new option. The same goes for Projects, trusted domains
and the other saved lists. UAM keeps these entries in `sessions.json`
unchanged and works without them. A notice says once how many there are,
and the log names each one with the reason. Update UAM to use them again.
The Threads of such a Project keep their place in it. They are not in the
lists until you update.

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

Choose **Restart UAM** in **Settings → Server → UAM and access** or from the
UAM logo's right-click (or long-press) menu to start the installed binary
again with the same flags, environment, PID and sign-ins. When you install a
new binary at the path UAM resolved at startup (for example with
`make install`), both controls read **Restart onto \<version\>** instead. If
UAM cannot read the installed binary's version, check the reported error and
the file at that path; UAM checks again automatically.

When no Thread is busy, the restart starts at once. When Threads are working
or waiting, UAM lists them and asks how to proceed:

- **Restart now** stops the busy Threads, with their subagents and background
  commands, and restarts at once. They return as **Interrupted** after the
  restart and are not automatically resumed; send
  their message again afterwards. A Copilot CLI update in progress still holds
  the restart back until it finishes.
- **Restart when idle** waits until no Thread has an active turn, pending
  answer or permission, queued prompt, running subagent or background work,
  no [[guide/backups|backup]] runs and no Copilot CLI update is installing. A Thread that only
  [[guide/threads#Threads that wait to start|waits to start]] does not hold
  the restart: it stays in its place and starts after it. While waiting, both
  Settings and the logo menu list what holds the restart back and offer
  **Restart now** and **Cancel restart**.

Open pages reconnect after the restart (or reload onto a new version, or
offer **Reload** when you have unsaved work) and **UAM and access** reports
the restarted version and any Threads stopped by **Restart now**. If the
installed binary fails to start, check the log, fix the installation and run
`uam web` again.

## Proxy and certificates

UAM and the programs it starts use the proxy and certificate variables of
the shell you ran `uam web` in. UAM also keeps them for the
[[guide/getting-started#Boot service|boot service]], so they are there after
a reboot:

- `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `ALL_PROXY`, and the same
  names in lower case
- `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`

They go into the owner-only `boot-service.env` beside the token, because a
proxy address can hold a password. `uam web status` names, without its
value, each one that the running service has and that file lacks, for
example after an update from a version that did not keep them. To save or
change them, run `uam web stop`, then `uam web` in a shell that has them
set.

## When memory runs out

When the host runs out of memory, the Linux kernel ends one process, often
a large test run or build that an agent started. The
[[guide/getting-started#Boot service|boot service]] keeps UAM and the other
Threads running. Only the command that was ended fails, and the agent sees
that failure. If the kernel ends UAM itself, the boot service starts it
again after ten seconds. A boot service from an earlier version gets this
the next time you run `uam web stop`, then `uam web`. Until then, one ended
command stops UAM and interrupts every Thread.

## One service per settings folder

One UAM service at a time can use a settings folder. A second one, for
example from a shell with another temp folder, does not start and changes
nothing. The error names the process that uses the folder. Stop that
process, or set `UAM_CONFIG_DIR` to another folder for the second service.
A crash or a power loss does not block the next start.

## Access token and sign-ins

Each browser signs in with the access token that `uam web` prints and then
stays signed in for 30 days. Sign-in is required even on loopback. Too many
wrong tokens from one address, or in total, block sign-in for up to ten
minutes. A browser that signed in before has its own limit, so other
people's wrong tries do not block it. UAM knows it by a second cookie,
which gives no access. It lasts a year from the sign-in, also after Log
out. It ends when you sign out all other browsers or make a new token, in
every browser until its next sign-in.

If `uam web status` reports an unauthenticated legacy service, run
`uam web stop`, then `uam web`. UAM refuses to reuse that service.

When other local web services run on the computer you browse from, open UAM
through its [[#Same-host HTTPS reverse proxy|HTTPS address]] or in a browser
profile used only for UAM.

### Log out

**Settings → Server → UAM and access → Log out** ends this browser's
sign-in, with all copies of its cookie and its file views. Its open pages
stop updating and its running [[guide/approvals-and-safety#Terminal|Terminal]]
commands end. Agents keep working and other browsers stay signed in. The
log-out survives restarts unless UAM cannot save
`web-signed-out.json`. If the log reports that failure, fix the storage
problem. Then [[#Replace the access token|replace the token]] to sign out
all other browsers.

### Sign out all other browsers

**If you lose a device, sign it out at once.** On the same page, choose
**Sign out all other browsers**. It ends every other sign-in, with its open
pages, file links, notifications and Terminal commands. This browser stays
signed in, also on the file links it opened. Threads keep running and UAM
does not restart. The other browsers can sign in again with the access token.

### Replace the access token

**If the token leaks, replace it at once.** On the same page, choose **Make a
new access token**. It signs out all other browsers and makes the old token
useless. The page shows the new token once, with a copy button. `uam web` on
the server prints it again.

To choose the token yourself, or when you cannot sign in, use the server.
This signs out every browser and interrupts active turns.

1. Run `uam web stop`.
2. Run `uam web token set` and type the token at the hidden prompt. The
   command also reads a private file. For a random token, remove
   `~/.config/uam/web-token` (or `$UAM_CONFIG_DIR/web-token`) instead.
3. Run `uam web`. It prints the token.

```sh
uam web token set < my-token-file
```

Use 24 to 256 printable ASCII characters without spaces. UAM reads the first
line and keeps the old token if the new one is not valid. Keep the token out
of command arguments, shell history and the environment agents inherit.

### File links

**Treat file links as private.** Over HTTP, anyone with a signed link can use
it without signing in, until it expires or access is revoked. A link of a
Thread covers that Thread's files for 12 hours. A temporary link covers one
file for five minutes. Over HTTPS, the browser also needs a valid cookie for
that host and that file or Thread. For remote access, use an SSH tunnel or
the [[#Same-host HTTPS reverse proxy|HTTPS address]].

## Listen beyond loopback

Prefer the default loopback listener with SSH forwarding or HTTPS.
For direct access on a trusted LAN, start with the host's LAN address.

```sh
uam web --listen 192.168.1.20:8260
```

Replace the example IP with yours. Other machines open
`http://192.168.1.20:8260/` and sign in. To listen on every IPv4
interface use `uam web --listen 0.0.0.0:8260`. Use the host's reachable
address from other machines even if UAM prints a loopback URL locally.

**Direct HTTP exposes the token, session cookie and file links in
transit.** Anyone who can reach the port can attempt sign-in. Restrict
access to trusted clients. When other web services run on this host, open
UAM through [[#Same-host HTTPS reverse proxy|HTTPS]] or in a browser
profile used only for UAM.

## Log request headers

For debugging, start with `uam web --log-headers`. Confirm with
`uam web status`. This command filters the default log to web requests.

```sh
grep '"msg":"web request"' ~/.cache/uam/uam.log
```

If configured, look under `$UAM_CACHE_DIR` or `$XDG_CACHE_HOME/uam`.
Request bodies are omitted and common credential headers redacted.
Other headers, paths and queries may contain secrets. Keep logs private.
Logging defaults to off. Stop and start again without the flag when done.

## Same-host HTTPS reverse proxy

Keep UAM on loopback and terminate HTTPS at the proxy. You can register
the external origin at startup.

```sh
uam web --public-origin https://uam.example.com
```

For example, configure Caddy on the same host.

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

Preserve the original `Host`, forward the HTTPS scheme and disable event
stream buffering. UAM trusts `X-Forwarded-Proto` and the last
`X-Forwarded-For` address from loopback, so the proxy must add the
client's address itself. Behind a proxy on another machine, UAM sees one
address: all browsers that never signed in share its
[[#Access token and sign-ins|sign-in limit]].

A request counts as HTTPS when its `Host` is an HTTPS public origin you
registered, or when a proxy on loopback forwards the HTTPS scheme. UAM
then sends `Strict-Transport-Security` with a one-year `max-age`, and
the browser keeps using HTTPS for that host name. Every response
carries a `Permissions-Policy` that turns off the camera, microphone,
location and other device features. It allows clipboard writes on
UAM's own pages for the copy buttons. UAM sends no
`Cross-Origin-Resource-Policy` or `Cross-Origin-Opener-Policy`. File
previews and published pages are sandboxed pages, and a
`Cross-Origin-Resource-Policy` of `same-origin` or `same-site` at the
proxy blocks the files they load from UAM. Pass the browser's
`Sec-Fetch-Site` and `Sec-Fetch-Dest` headers on: with them UAM gives
scripts and style sheets of a Thread's folder only to their own page.

A public proxy exposes UAM's sign-in page to the internet. Protect the
token and [[#Replace the access token|replace it if it leaks]].
