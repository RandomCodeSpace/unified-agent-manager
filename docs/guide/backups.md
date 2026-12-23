---
id: guide/backups
kind: guide
summary: Back up UAM's data and the Copilot sessions its Threads use, and restore a backup on this or another machine.
status: current
topics: [backups, export, import, restore, settings]
covers:
  - internal/backup/
  - internal/web/backups.go
  - internal/web/backups_restore.go
  - internal/adapter/copilot/workdir.go
---

# Backups

Part of [[guide/index]].

A backup holds UAM's data: Projects, Threads, Routines, settings,
uploads, pinned charts and the No Project folders. It also holds the
Copilot session folders that UAM's Threads use. With **Allow a specs
repo** on, it holds each Project's folder in its specs repo, without
`.git`. Turning off SDD keeps this backup choice. Use a backup to move UAM to
another machine or to go back to earlier data. Turn on **Backups** in
**Settings → Features**, then open **Settings → Server → Backups**.
Turning the switch off hides the page and keeps existing backups.

Wait until no Thread runs. UAM refuses to make or restore a backup
while a Thread works or waits. No turn starts while UAM makes a backup:
a message you send waits in the queue and goes when the backup is done.
During a restore UAM refuses messages, because the restored data
replaces the queue.

During both, UAM also refuses to start, branch, rewind, import or delete
a Thread, to run a command in one and to run a routine now. It gives the
reason: try again when the backup is done. What UAM starts by itself, such
as a due routine or a Thread that another Thread asked for, waits and
starts after the job.

## Make a backup

Choose **Make backup**. UAM writes the backup in the background and
shows its progress on the page. **Cancel** stops it. UAM keeps the five
newest backups you made and removes older ones. Use **Download** to keep
a copy elsewhere.

Two options change what the backup holds:

- **Usage detail** adds the per-call usage database. The database can
  be large, so the backup leaves it out by default. It always includes
  the daily usage totals.
- **Keys and tokens** adds custom model keys, GitLab tokens, the
  [[guide/running-the-service#Alerts to a web address|alert address]] and the
  Copilot MCP server configuration, sealed with a passphrase you choose.
  UAM cannot recover this passphrase. Without it, the backup holds no key
  or token.

A backup never holds UAM's sign-in token, browser sessions, push
subscriptions, the boot service's environment file, Copilot's sign-in
or MCP sign-ins. Copilot records the output of commands in its session
folders, and that output can include secrets. The passphrase does not
cover those folders. Keep backups private.

## Daily copies

UAM also copies its own state file, `sessions.json`, once a day while it
runs, also while Threads work and with **Backups** turned off. The file
holds the Projects, Threads, Routines and settings. The copies do not
hold Copilot's conversations. UAM keeps the last seven copies in the
`backups/daily` folder of its config folder, readable only by you, and
makes no new copy when nothing changed. The page shows the time of the
last copy.

To go back to a copy:

1. Stop UAM with `uam web stop`.
2. In the config folder (`~/.config/uam`, or `UAM_CONFIG_DIR`), rename
   `sessions.json` to keep it.
3. Copy the file you want, such as `backups/daily/sessions-2026-12-18.json`,
   to `sessions.json` in the config folder. Leave the copy where it is.
4. Start UAM with `uam web`.

Keep `byom.key` beside `sessions.json`. Without it, custom models, GitLab
hosts and alerts ask for their keys, tokens and address again. Changes made after the
copy are gone from UAM. Copilot's own session folders stay as they are.

## Restore a backup

Choose **Upload backup** for a file from another machine, then
**Restore**. The preview page checks the whole file first and shows:

- what the backup holds and which UAM and Copilot CLI versions made it.
  It warns when the backup's Copilot CLI is newer than this machine's
  CLI. UAM refuses a backup that a newer UAM made.
- each Project's folder. Choose the folder for the Project on this
  machine, or **Skip** it. A skipped Project comes back with its Threads
  archived. UAM suggests a folder in your home with the same name and,
  when it can tell, the same git remote. A folder of No Project is refused.
- the keys and tokens. Enter the passphrase to unlock them. After five
  wrong passphrases, only **Import without keys and tokens** remains,
  for every copy of the same backup, also after UAM restarts.
  Custom models imported without keys ask for their keys again.
- the sign-ins to repeat afterwards.

**Replace UAM data** replaces UAM's data with the backup. It never
merges the two. First, UAM makes an automatic backup of the current data
and lists it on the page. UAM keeps the five newest automatic backups.
Then UAM restarts and applies the backup as it starts. A banner names
what it imported. Sign in to Copilot next. Cancelling the restart before
it begins also cancels the restore. If UAM cannot apply the backup, it
does not start, and it says what to do. See
[If UAM does not start after a restore](#if-uam-does-not-start-after-a-restore).

Threads that worked in a worktree on the other machine work in their
Project's folder. They keep their branch names. Copilot's own session
folders that already exist on this machine are kept as they are.

A restore puts the copies of the specs repo folders under UAM's own
folder, in `specs-repos/<Project ID>/`. It never writes into a specs
repo. When a Project's specs repo is not on this machine but the same
path under your home folder is, the Project uses that one.

To go back, choose **Restore** on the automatic backup. It needs no
folder choices and puts the earlier data back, with its keys.

## If UAM does not start after a restore

UAM applies a restore from the staging folder `backups/restore` in its
config folder. Three marks in that folder record how far an apply got:
the `ready` file, the `swapped` file and the `old` folder. The `old`
folder holds the earlier data that UAM moved aside. Each start acts on
the marks it finds:

| `ready` | `swapped` | `old` | What the start does |
|---|---|---|---|
| no | any | any | Removes the staging folder. The restore was never armed, or it was applied and only the clean-up stopped. |
| yes | no | no | Applies the restore from the start. |
| yes | no | yes | Moves the earlier data in `old` back, then applies the restore from the start. |
| yes | yes | any | Moves the restored data that `swapped` lists back into the staging folder, removes `swapped`, moves the earlier data in `old` back, then applies the restore from the start. |

The rollback reads only `swapped`, `old` and `imported.prev`, never
`plan.json`, so a `plan.json` that cannot be read still leaves the
earlier data in place. `imported.prev` holds the import record the
restore replaces, so the banner never names a restore that was rolled
back.
When a start fails, UAM rolls back in the same order. It stops at the
first move that fails and leaves the marks as they are. The next start
rolls back again before it retries the restore, so start UAM again
first.

The error UAM prints names the folders and gives the steps for what it
left. To keep the earlier data instead of retrying, stop UAM and follow
the steps for your case:

- `swapped` is in the staging folder: restored data may be in the
  config folder. Do not remove the staging folder yet. First remove
  from the config folder each item that `swapped`, a JSON list of
  names, lists and the staging folder's `uam` folder does not hold. Then move each item in `old` into the config
  folder. Then remove the staging folder.
- no `swapped`, and `old` holds items: some earlier data is in `old`.
  Do not remove the staging folder yet. Move each item in `old` into
  the config folder, then remove the staging folder.
- no `swapped`, and `old` is empty or missing: removing the staging
  folder keeps the data UAM has now.

The automatic backup made before the restore is in the `backups` folder
in every case.
