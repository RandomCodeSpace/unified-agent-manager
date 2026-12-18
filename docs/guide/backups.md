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
puts the earlier data back, does not start and says which folder holds
the staged restore: start UAM again to retry, or remove that folder to
keep the earlier data.

Threads that worked in a worktree on the other machine work in their
Project's folder. They keep their branch names. Copilot's own session
folders that already exist on this machine are kept as they are.

To go back, choose **Restore** on the automatic backup. It needs no
folder choices and puts the earlier data back, with its keys.
