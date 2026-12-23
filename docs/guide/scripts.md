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

`uam thread` starts and follows Threads without the browser. Use it in a shell, a cron
job or a CI step on the computer where UAM runs.

```sh
uam thread start --project shop --mode allow-all "Update the changelog"
```

This prints the ID of the Thread and its address. The Thread is also in the sidebar, and
its budget and approvals apply. `--project` takes the name, the ID or the folder of a
Project that is in UAM. For options that you do not give, UAM uses **Settings → Threads →
New threads**.

| Command | What it does |
|---|---|
| `uam thread start` | Starts a Thread. `-` as the prompt reads it from standard input. |
| `uam thread list` | Lists the active Threads. |
| `uam thread show` | Shows the state, the number of changed files and the last reply. |
| `uam thread send` | Sends a message. If the Thread works, the message is steered or queued, as **Enter** does in the browser. |
| `uam thread wait` | Waits until the Threads do not work any more. |
| `uam thread stop` | Stops the turn. See [[guide/threads#Stop turn]]. |

`uam thread --help` lists all options. `--json` gives the result to a program.

**In Safe and Assisted, a Thread can stop for a permission when nobody looks.** Use
`--mode allow-all` for work that must not wait. Read [[guide/approvals-and-safety]]
first.

## Exit codes

`start --wait` and `wait` end when the Thread does not work any more. Subagents,
background commands and queued messages count as work. So does a Thread that UAM
[[guide/conversation#Failure recovery|retries]], or that
[[guide/threads#Threads that wait to start|waits to start]].

| Code | Meaning |
|---|---|
| 0 | Finished |
| 1 | Failed or stopped |
| 2 | Needs a person: a question, a permission, a sign-in, a paused queue, or the Thread to start after did not finish |
| 3 | The time of `--timeout` is over. The Thread continues |
| 4 | UAM does not run, or the call is wrong |

- For more than one Thread, code 1 goes before 2, and 2 before 0.
- Without `--timeout`, there is no time limit. Give one if an agent can start a command
  that does not end, such as a server.
- A restart of UAM does not end the wait. If UAM is away for two minutes, the code is 4.
  If the restart interrupts the turn, the code is 1, unless
  [[guide/running-the-service#Resume interrupted turns|UAM resumes it]].

## Each night with cron

```cron
0 2 * * * $HOME/.local/bin/uam thread start --project shop --mode allow-all --worktree --title "Night check" "Run all tests and fix what fails" >> $HOME/night.log 2>&1
```

If you installed UAM with Go, the path is `$HOME/go/bin/uam`.

A [[guide/agents-and-automation#Routines|routine]] does this without cron. Use cron when
something else must happen before or after.

## In a CI step

The runner must be on the computer where UAM runs, as the same user.

```sh
git diff origin/main... |
  { echo "Review this change. List only real errors."; cat; } |
  uam thread start --project shop --wait --timeout 30m --json - > review.json
```

The step fails when the review fails, needs a person or takes too long. The ID is in
`review.json`. `uam thread show <ID>` prints the review.

## Wait for several Threads

```sh
a=$(uam thread start --project shop --worktree "Update the web packages" | head -n 1)
b=$(uam thread start --project api --worktree "Update the Go modules" | head -n 1)
uam thread wait "$a" "$b" --timeout 1h && echo "Both are ready"
```

## Where the commands find UAM

The commands read the access token from its file and do not print it. Cron and CI start
with few variables. If you start UAM with `UAM_CONFIG_DIR`, `UAM_SESSION_DIR` or another
temporary folder, set the same values for the script.

In the shell of an agent, `start`, `send` and `stop` do not work. This prevents an agent
that starts Threads in a circle. Agents use
[[guide/agents-and-automation#Acting through UAM|UAM's own tools]].
