---
id: guide/backups
kind: guide
summary: Back up UAM's data and the Copilot sessions its Threads use, and restore a backup on this or another machine.
status: current
topics: [backups, export, import, restore, settings]
covers:
  - internal/backup/
  - internal/web/backups.go
  - internal/web/backups_passphrase.go
  - internal/web/backups_make.go
  - internal/web/backups_job.go
  - internal/web/backups_gate.go
  - internal/web/backups_restore.go
  - internal/adapter/copilot/workdir.go
---

# Backups

Part of [[guide/index]].

A backup is one file with the data of UAM. Use it to move UAM to another machine or to
go back to earlier data. UAM exports the data in the same portable format it used
before SQLite. You can still import an earlier backup.

## Make a backup

1. Turn on **Settings → Features → Backups**. It is off by default.
2. Wait until no Thread works or waits for you.
3. Open **Settings → Server → Backups** and choose **Make backup**.
4. Choose **Download** to keep a copy on another machine. UAM keeps the five newest
   backups and removes older ones.

| In the backup | Not in the backup |
|---|---|
| Projects, Threads, Routines and settings | The files of your Projects |
| Uploads and No Project folders | The access token and the sign-ins of browsers |
| The Copilot sessions of the Threads | The sign-ins of Copilot and of MCP servers |
| Usage for each day | Push notifications of browsers |
| | The environment file of the boot service |

Two options add more:

- **Include the detailed usage database** adds the usage of each call. This file can
  be large.
- **Include keys and tokens** adds the keys of custom models, the GitLab tokens, the
  [[guide/running-the-service#Alerts to a web address|alert address]] and the settings
  of MCP servers. A passphrase of at least 12 characters protects them. **UAM cannot
  recover this passphrase.**

**Keep backups private.** Copilot sessions contain the output of commands, and this can
include secrets. The passphrase does not protect the sessions.

While UAM makes a backup, a message that you send waits in the queue. Routines that are
due start after it. You cannot start, branch, rewind, import or delete a Thread until
the backup is done.

## Restore a backup

**A restore replaces all data of UAM. It does not merge.** UAM first makes an automatic
backup of the current data. It keeps the five newest automatic backups.

1. Wait until no Thread works or waits for you.
2. For a file from another machine, choose **Upload backup**. For a backup in the list,
   open its **…** menu and choose **Import…**. UAM checks the file and opens the
   preview.
3. Choose a folder for each Project on this machine, or **Skip**. A skipped Project
   comes back with its Threads archived.
4. If the backup has keys and tokens, enter the passphrase and choose **Unlock**. Or
   choose **Import without keys and tokens**, and enter the keys again later.
5. Choose **Replace UAM data**. UAM refuses messages during the restore, then restarts
   with the restored data. If you cancel this restart, you also cancel the restore.
6. Sign in again where the preview tells you to, first to Copilot.

After five wrong passphrases, you can import this backup only without its keys and
tokens. UAM refuses a backup from a newer UAM. If the backup comes from a newer Copilot
CLI, update the CLI before you continue a Thread.

What changes on a new machine:

- A Thread that worked in a worktree works in the folder of its Project. It keeps the
  name of its branch.
- Copilot sessions and settings of MCP servers that are already on the machine stay as
  they are.

**To go back**, choose **Restore** on the automatic backup. It brings back the earlier
data with its keys.

## Daily copies

UAM saves a JSON copy of the Projects, Threads, Routines and settings once a
day, even when **Backups** is off. It keeps the last seven different copies in
`backups/daily` in its config folder. A daily copy does not include conversations,
uploads, turn details or usage history. Use a full backup to move UAM.

To restore a daily copy on this machine, follow these steps.

1. Stop UAM with `uam web stop`.
2. Keep a copy of the config folder (`~/.config/uam`, or `UAM_CONFIG_DIR`).
3. Copy the file you want, such as `backups/daily/sessions-2026-12-18.json`, to
   `restore-sessions.json` in the config folder.
4. Start UAM with `uam web`. UAM keeps the previous settings and Threads in a
   private `before-daily-…` folder with the copy you selected.

This replaces the settings and Threads, including their queues. Later changes to
them are lost. Keep `byom.key` with `uam.db`. UAM needs it to open saved keys,
tokens, the alert address and the push settings of your browsers.

A Thread that is not in the copy disappears. UAM keeps its uploads and turn
details apart. To get it back, restore a copy that has the Thread, such as the
`sessions.json` in the `before-daily-…` folder.

## If UAM does not start after a restore

1. Start UAM again. It puts the earlier data back and tries the restore again.
2. If it stops again, read the error. It names the folders and the steps for your case.

**Do not remove the folder `backups/restore` before you read the error. It can hold your
earlier data.** To keep the earlier data and stop the restore, stop UAM and look in this
folder. Use the first row that is true:

| In `backups/restore` | What to do |
|---|---|
| No file `ready` | The restore did not begin, or it is complete. Remove `backups/restore`. The next start does this too. Do not move items from `old`. |
| A file `swapped` | It is a list of names. From the config folder, remove each item that is in this list and is not in `backups/restore/uam`. Move each item from `old` to the config folder. Then remove `backups/restore`. |
| No `swapped`, but items in `old` | Move each item from `old` to the config folder. Then remove `backups/restore`. |
| No `swapped`, and `old` is empty or missing | Remove `backups/restore`. UAM keeps the data that it has now. |

The automatic backup from before the restore stays in the folder `backups`.
