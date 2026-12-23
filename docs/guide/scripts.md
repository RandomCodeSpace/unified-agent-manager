---
id: guide/scripts
kind: guide
summary: Start, follow and stop Threads from a shell, a cron job or a CI step with uam thread, and what its exit codes mean.
status: current
topics: [scripts, cli, cron, ci, exit-codes, threads, automation]
covers:
  - internal/cli/client.go
  - internal/cli/thread.go
  - internal/cli/thread_wait.go
---

# Use UAM from a script

Part of [[guide/index]].

`uam thread` starts and follows Threads without the browser, on the computer
where UAM runs. The Thread is the same as one from the browser: it is in the
sidebar, and its limits, budgets and approvals apply.
`uam thread --help` lists each command and option.

```sh
uam thread start --project shop --mode allow-all "Update the changelog"
```

This prints the Thread's ID and its address. The address is the
[[guide/running-the-service#Same-host HTTPS reverse proxy|public address]]
if one is set. A Project is given by its name, its ID or its folder. The
Project must be in UAM. What you do not give is as on the **New thread** page,
from **Settings → Threads → New threads**.

- `-` as the prompt reads it from standard input.
- `list` shows the active Threads, `show` the state, the number of changed
  files and the last reply. `--json` gives both to a program.
- `send` sends a message to a Thread. While the Thread works, the message is
  steered or queued, as **Enter** does in the composer.
- `stop` stops the turn, as [[guide/threads#Stop turn]] tells.

## Exit codes

`start --wait` and `wait` end when the Thread does not work any more. Running
subagents, background commands and queued messages count as work. So does a
Thread that [[guide/threads#Threads that wait to start|waits to start]], unless
it needs a person: its account is signed out, or the Thread it starts after
did not finish.

| Code | Meaning |
|---|---|
| 0 | Finished |
| 1 | Failed or stopped |
| 2 | Needs a person: a question, a permission, a sign-in or a paused queue |
| 3 | The time limit of `--timeout` passed. The Thread continues |
| 4 | UAM does not run, or the call is wrong |

With more than one Thread, `wait` ends when none of them works. Code 1 goes
before 2, and 2 before 0. Without `--timeout` there is no time limit. Give one
when an agent can start a command that does not end, such as a server.

A restart of UAM does not end the wait. If UAM stays away for two minutes, the
command ends with code 4. When a restart interrupts the turn, the code is 1,
unless [[guide/running-the-service#Resume interrupted turns|UAM resumes it]].
If the answer to a request is lost, the command repeats the request, and UAM
does it only once.

In Safe and Assisted, a Thread can stop for a permission when nobody looks.
Use `--mode allow-all` for work that must not wait, and read
[[guide/approvals-and-safety]] first.

## Each night with cron

```cron
0 2 * * * $HOME/go/bin/uam thread start --project shop --mode allow-all --worktree --title "Night check" "Run all tests and fix what fails" >> $HOME/night.log 2>&1
```

A [[guide/agents-and-automation#Routines|routine]] does this without cron.
Use cron when something else must happen before or after.

## In a CI step

The runner must be on the computer where UAM runs, as the same user.

```sh
git diff origin/main... |
  { echo "Review this change. List only real errors."; cat; } |
  uam thread start --project shop --wait --timeout 30m --json - > review.json
```

The step fails when the review fails, needs a person or takes too long. The ID
is in `review.json`. `uam thread show <ID>` prints the review.

## Wait for several Threads

```sh
a=$(uam thread start --project shop --worktree "Update the web packages" | head -n 1)
b=$(uam thread start --project api --worktree "Update the Go modules" | head -n 1)
uam thread wait "$a" "$b" --timeout 1h && echo "Both are ready"
```

## Where the commands find UAM

The commands use the access token file and the address of the running service.
They do not print the token. Cron and CI start with a short environment. If
you start UAM with `UAM_CONFIG_DIR`, `UAM_SESSION_DIR` or another temporary
folder, set the same values for the script.

In the shell of an agent that UAM runs, `start`, `send` and `stop` refuse and
name UAM's own tool. This prevents accidents, such as an agent that starts
Threads in a circle. Agents use
[[guide/agents-and-automation#Acting through UAM|UAM's own tools]].
