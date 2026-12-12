---
id: reference/web-commands
kind: reference
summary: Choosing slash commands and understanding their effects, cancellation and ambiguous results.
status: current
topics: [commands, slash-commands, reference]
covers:
  - internal/adapter/copilot/commands.go
  - internal/web/commands.go
  - internal/web/slash_commands.go
  - internal/web/autopilot.go
  - internal/web/background_cancel.go
  - internal/web/background_output.go
  - web/e2e/composer-commands.spec.ts
---

# Web commands and execution state

## Copilot support

Type `/` in the composer to see what the current Thread offers. The
catalogue depends on the provider, installed skills and whether work is
running. A disabled command explains why it cannot run. Commands have
their own effects and do not go through the prompt queue.

- Use `/model` or `/rename` to change this Thread.
- Use `/permissions show` to inspect permissions. Bare `/allow-all` toggles
  them. Use `/allow-all off` to return to Safe.
- Use `/btw` for an aside, `/plan` for a plan to review, or `/compact` to
  reduce context. A skill or review command can start a model turn.

See [[guide/conversation#Commands]] for using commands with a draft.

## Autopilot and Stop

Autopilot can continue across turns under the Thread's current permissions.
Only `off` is safe to treat as a request to exit. Copilot can interpret
other arguments, including `show`, as a new objective. See
[[guide/approvals-and-safety#Execution mode]] and [[guide/threads#Stop turn]].

## Background shell cancellation

Stop on a shell targets that shell. Acknowledging the request does not
prove the process exited. Check the reported result. A detached process
may need to be ended on the host.

## Background shell output

Open a shell under [[guide/agents-and-automation#Background tasks]] to
inspect its available output. A running shell can have no readable output.

## Command outcomes and retries

A command may already have run when a response is lost. UAM uses the
recorded request to avoid repeating it. If the outcome is uncertain,
inspect the Thread and workspace before deliberately issuing it again.
