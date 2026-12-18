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
Copilot session folders that UAM's Threads use. Use it to move UAM to
another machine or to go back to earlier data. Turn on **Backups** in
Settings → Server → Backups first. While the switch is off, the page
shows only its title and switch.

Wait until no Thread runs. UAM refuses to make or restore a backup
while a Thread works or waits.

## Make a backup

Choose **Make backup**. UAM writes the backup in the background and
shows its progress on the page. **Cancel** stops it. UAM keeps the five
newest backups you made and removes older ones. Use **Download** to keep
a copy elsewhere.

Two options change what the backup holds:

- **Usage detail** adds the per-call usage database. The database can
  be large, so the backup leaves it out by default. It always includes
  the daily usage totals.
- **Keys and tokens** adds custom model keys, GitLab tokens and the
  Copilot MCP server configuration, sealed with a passphrase you choose.
  UAM cannot recover this passphrase. Without it, the backup holds no key
  or token.

A backup never holds UAM's sign-in token, browser sessions, push
subscriptions, the boot service's environment file, Copilot's sign-in
or MCP sign-ins. Copilot records the output of commands in its session
folders, and that output can include secrets. Keep backups private.

## Restore a backup

Choose **Upload backup** for a file from another machine, then
**Restore**. The preview page checks the whole file first and shows:

- what the backup holds and which UAM and Copilot CLI versions made it.
  It warns when the backup's Copilot CLI is newer than this machine's
  CLI. UAM refuses a backup that a newer UAM made.
- each Project's folder. Choose the folder for the Project on this
  machine, or **Skip** it. A skipped Project comes back with its Threads
  archived. UAM suggests a folder in your home with the same name and,
  when it can tell, the same git remote.
- the keys and tokens. Enter the passphrase to unlock them. After five
  wrong passphrases, only **Import without keys and tokens** remains,
  for every copy of the same backup.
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
| yes | no | yes | Moves the rest of the earlier data into `old`, then applies the restore. |
| yes | yes | yes | All earlier data is in `old`. Moves the rest of the restored data in, then removes `ready`. |
| yes | yes | no | As above, with no earlier data to keep. |

When a start fails, UAM moves the restored data back into the staging
folder, removes `swapped`, then moves the earlier data back out of
`old`. If it cannot move the restored data back, it stops with
`swapped` in place and the earlier data still in `old`.

The error UAM prints names the folders. When it says that some earlier
data is still in `old`, do not remove the staging folder. Start UAM
again to retry the restore. To keep the earlier data instead, stop UAM,
move each item in `old` into the config folder, replacing the item of
the same name there, then remove the staging folder. When nothing is
held in `old`, removing the staging folder keeps the data UAM has now.
The automatic backup made before the restore is in the `backups` folder
either way.
