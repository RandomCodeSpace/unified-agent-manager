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
  - web/packages/ui/src/lib/usePageLines.ts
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

The Settings icon has a red mark when Copilot is signed out or its CLI is missing or
too old. An amber mark tells about a restart that is due or a nearly full disk. Point at
the icon to read it.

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

Your browser can tell you when a Thread needs an answer or a permission, has a
[[guide/git-and-gitlab#Ship|stuck Ship]], failed or finished.

1. Open **Settings → This browser → Appearance & notifications**.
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

1. Open **Settings → Server → Alerts to a web address**. Enter the **Address** and
   choose **Save**.
   It must start with `https://`. `http://` works only for the machine of UAM, such
   as `http://localhost:9000/`.
2. Choose the **Format**: **Plain JSON**, **Slack/Teams text** (JSON with one field,
   `text`) or **ntfy**.
3. Choose **Send a test**. The page tells if the address took it.
4. Turn on **Send alerts to a web address**. Under **Send when**, choose the notices.
   All are on at first.

UAM sends an alert also while a page shows the Thread. An alert has the Thread's title,
its state and its address. It has no text from the conversation. **The title can repeat
words of your first message.** [[guide/threads#Names and titles|Rename the Thread]] if
that is a problem.

**Plain JSON** looks like this. `kind` is `question`, `permission`, `failed`,
`finished`, `ship` for a [[guide/git-and-gitlab#Ship|stuck Ship]], `disk` for a
[[#When the disk is nearly full|nearly full disk]], or `test`.
When UAM sends a notice again, `key` is the same.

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
[[#Same-host HTTPS reverse proxy]].

One sign-in can have about 30 pages open. Over plain HTTP, a proxy that blocks
WebSockets can make this number much smaller.

## When the disk is nearly full

UAM looks at the free space of its settings folder and of the worktrees every five
minutes.

| Free space | What happens |
|---|---|
| Less than 10% and less than 10 GB | A line above the message field, and at the top of the start page, tells how much is left and what needs it. **Remove old worktrees** opens **Settings → Threads → Projects & worktrees**. |
| Less than 100 MB | The line is red. You get one [[#Notifications|notification]], if no page of UAM is open on a screen of yours. The [[#Alerts to a web address|web address for alerts]] gets one also while a page is open. |

There is no second notice until the disk has space again. UAM does not stop anything by
itself.

The line goes when 12% or 12 GB is free. A disk that UAM cannot read keeps its line. If
you close the line, it comes back in this browser only below 100 MB, or after there was
space again. [[#Health]] looks at the percentage only, so it can warn you earlier.

## When Threads cannot be saved

**Threads could not be saved** shows the reason, for example a full disk. Correct it.
UAM tries again after 30 seconds, and starts no turn that it cannot save.
**Until the warning goes away, a restart can lose the last changes.**

**Saved data.** UAM keeps its settings, Projects, Threads and history in
`uam.db` in the config folder. Use local storage. Keep `uam.db-wal` and
`uam.db-shm` with the database if they exist. To move the data, use
[[guide/backups|Backups]]. Copying the database alone can lose recent changes.

The first start after an upgrade imports the old files. UAM checks the database
and moves the original files into a private `before-sqlite-…` folder. Keep that
folder private. It can contain credentials. Uploaded files, published files,
`byom.key`, browser sign-ins and Copilot conversations stay in their usual places.
The detailed usage database `web-token-usage.db` stays separate.

UAM keeps recovery folders until you remove them. They can contain the original
push key and data from Threads that you later deleted. After you check your data
and a backup, you can stop UAM and remove the `before-sqlite-…` folder. Keep it
if you need to go back to the old version.

**Before you upgrade from a version before 0.24.40**, make sure that the disk has enough
free space: 1 GB, or four times the size of the config folder if that is more. The
import can take some minutes with many Threads on a slow disk. Let it finish. `uam web`
tells you when it takes longer, and waits as long as the import goes on.

`web-attachments` and `charts` in the config folder must be folders. If one of them is
a symbolic link, the import stops and shows the command that corrects this. To keep the
data on another disk, move the whole config folder there and link that folder.

**If the import stops**, correct the problem in the error message and start
UAM again. UAM finishes any pending moves. After the first move, an older version does
not start on this folder, so that it cannot delete files. If you used the older version
again before the first move, UAM imports the files again. It keeps the first import as
`uam.db.bak.<number>`. You can delete that file after you check your data.

If the old `sessions.json` is unreadable, UAM sets it aside as
`sessions.json.bak.<number>` and refuses saves. Stop UAM and put a good copy at
`sessions.json` before the next start. UAM does not read a file named `sessions.json`
when there is a database.

**If the database cannot open**, stop UAM and keep a copy of the entire config
folder. Check the free space, the disk and the folder permissions, then start UAM again.
UAM refuses to replace a damaged database with an empty one. If the message says
`file is not a database` or `database disk image is malformed`, start with a new
database:

1. Move `uam.db`, `uam.db-wal` and `uam.db-shm` from the config folder to another private
   folder. The last two do not always exist.
2. Remove the folder `sessions.json` from the config folder.
3. Copy the newest file in `backups/daily` to `restore-sessions.json` in the config
   folder. If there is none, use `sessions.json` from the `before-sqlite-…` folder.
4. Start UAM.

You have the settings, Projects, Threads and Routines of that copy. The Threads do not
show their earlier uploads, published pages, turn details and usage. The files stay in
`web-attachments`. If you have a full backup, [[guide/backups#Restore a backup|restore
it]] after step 4: it brings back these too.

UAM can also start with a damaged database, when the damage does not reach the Threads.
Uploads, published pages, turn details or usage can then be missing. UAM checks the
database at each start. If it finds damage, **Last error** in **Settings → Server →
Health** shows `the database with the saved data is damaged`. Stop UAM, keep a copy of
the config folder, check the disk and do the steps above.

**One broken Thread.** If UAM cannot read one Thread, it keeps the original
record in the `invalid_threads` table and opens the other Threads. It keeps
files that have no matching Thread in the private folder `orphan-uploads`. If the
Thread comes back, for example from another daily copy, UAM puts its files back.
Check that folder before you remove it.

**An older version of UAM** can find entries that it does not know, such as a new
kind of routine. It keeps them in the database and works without them. A notice tells how
many there are. They work again after an update.

## Stop

```sh
uam web stop
```

This interrupts the turns and ends Copilot, its commands and
[[guide/approvals-and-safety#Terminal|Terminal]] commands. A crash or a reboot has the
same result. After the next `uam web`:

- A Thread that worked is **Interrupted**, also when only its subagents or background
  commands still ran. The line of the last turn names them. Threads in Allow all
  [[#Resume interrupted turns|continue by themselves]]. The others wait for you.
- Your queued messages wait. They go when the turn continues. If not, the queue is
  paused: review the messages, then resume or remove them. Messages from other Threads
  do not come back. The Thread that sent one gets a note.
- UAM looks in Copilot's record if your last message arrived. If it did not, it is
  first in the queue. If UAM cannot tell, the message has the note **UAM could not check
  if this message arrived**. Remove it if the agent has it, or choose **Resume** to send
  it again. New messages wait behind it.

Your next message opens the conversation again, with its model, effort and context size.
If this does not work, UAM keeps the message and tells why. Before you repeat work,
read [[guide/limitations]].

## Resume interrupted turns

After a start, UAM can continue the work that a stop, a crash or a reboot cut. Choose
in **Settings → Threads → Conversation → Resume interrupted turns** for which Threads:

| Choice | Which Threads continue |
|---|---|
| **Never** | None |
| **In Allow all** | Threads in Allow all. This is the default. |
| **Always** | Threads in each mode |

An earlier version had a switch here. On is now **Always**. Off is now **In Allow
all**, so choose **Never** if you do not want this.

What happens to a Thread that continues:

- UAM asks the agent to check what is done and to continue. It names the subagents and
  commands that ran. The agent works with the permissions of the Thread. When the restart
  cut an action, the agent does it again if that is safe. It asks you first only when a
  second time could do harm, such as sending, publishing, paying or deleting. **It can do
  an action two times, and it spends credits.** Look at the result.
- If your last message did not arrive before the stop, UAM sends this message in place
  of its own.
- UAM continues one Thread after the other. If it stops before it reached all, the
  next start continues the rest.
- The queued messages go after the turn, in their order. If the queue was paused before
  the stop, it stays paused.
- The agent asks for an open permission again. It also asks an open question again, but
  only once: if UAM restarts again before you answer, type your answer in the message
  box.

UAM does not continue turns that you stopped, turns that an earlier stop cut, runs of
routines, Threads that reached their budget, and messages that it could not check. A
Thread that [[guide/threads#Threads that wait to start|waited to start]] keeps its
place. If Copilot cannot open a conversation, look at its state and continue yourself.

If your shell starts `uam web` in `.bashrc`, the first shell after a reboot starts this.
Later shells change nothing.

## Restart UAM

A restart keeps the address, the flags and all sign-ins. Use it after you installed a
new version.

1. Choose **Restart UAM** in **Settings → Server → UAM and access**, or in the menu
   of the UAM logo (right-click or long-press). After an update, the button reads
   **Restart onto \<version\>**.
2. If Threads work, choose how to continue:
   - **Restart now** stops them. They are **Interrupted** and
     [[#Resume interrupted turns|continue by themselves]], or wait for your message.
   - **Restart when idle** waits until no Thread works, is being made, waits for you
     or has a message in the queue, and until no backup runs. A Thread that only
     [[guide/threads#Threads that wait to start|waits to start]] does not hold it back.
     UAM lists the others. **Cancel restart** ends the wait.

Open pages connect again or reload by themselves. If you have unsaved work, they
offer **Reload**. If the new version does not start, read the log, correct the
installation and run `uam web`.

## Go back to the version before

Versions before 0.24.40 have no `uam.db`. For such a version, use
[[#A version from before uam.db|a copy of your data]]. With all later versions your data
stays. Put an older [release](https://github.com/RandomCodeSpace/unified-agent-manager/releases)
in the place of `uam`. Change `0.24.40` to the version that you want:

```sh
VERSION=0.24.40 ARCH=$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
UAM=$(readlink -f "$(command -v uam)")
cd "$(mktemp -d)"
curl -fL "https://github.com/RandomCodeSpace/unified-agent-manager/releases/download/v$VERSION/uam_${VERSION}_linux_$ARCH.tar.gz" | tar -xz uam && install uam "$UAM"
```

Then restart UAM as above, or run `uam web` if it does not run. The older version keeps
[[#When Threads cannot be saved|what it does not know]] for your next update.

### A version from before uam.db

Such a version does not start on your config folder. UAM puts a folder with the name
`sessions.json` there to stop it. **Do not remove that folder to make the old version
start.** The old version finds no Threads then, and deletes the uploads and published
pages of all of them.

1. Stop UAM and copy the whole config folder to a new private folder.
2. Go to the copy with `cd`. **Do not run the next commands in the original folder.**
3. Remove the database and the folder `sessions.json`, and put the original files back:

   ```sh
   rm -r uam.db* sessions.json
   cp -a before-sqlite-*/. .
   ```

4. Start the old version with `UAM_CONFIG_DIR` set to the copy.

The copy has only the data from before the upgrade. The original folder keeps the
newer data for the new version.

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
open it without a sign-in. The link of a Thread covers its files for 12 hours. A link
to a file of a Project's folder covers that one file for 12 hours. A temporary link
covers one file for five minutes. Over HTTPS, the browser also needs its sign-in.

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
the second one. There is one [[guide/getting-started#Boot service|boot service]] for
all folders: it starts the UAM that made it, and a second UAM does not change it.

## Read the log of one Thread

The log has one line for each decision about a Thread: a message was sent, queued or
refused, a turn started or ended, who answered a permission request, why a worktree
stays. The address in the browser has the ID of the Thread after `#task=`. Then:

```sh
jq -c 'select(.thread == "ID")' ~/.cache/uam/uam.log
```

`by` tells who did it and `reason` tells why. The log has no words of your messages,
of the replies or of the commands. Lines from earlier versions have the ID in
`session`.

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
