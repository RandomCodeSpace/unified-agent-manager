---
id: architecture/tasks-and-lifecycle
kind: architecture
summary: How Thread identity survives disconnects, interruption, reopening and import.
status: current
topics: [architecture, tasks, projects, badges, lifecycle, models, defaults, import]
covers:
  - internal/web/manager.go
  - internal/web/create.go
  - internal/web/stage.go
  - internal/web/delete.go
  - internal/web/check_gate.go
  - internal/web/failure_retry.go
  - internal/web/projects.go
  - internal/web/badge.go
  - internal/web/import.go
  - internal/web/history.go
  - internal/web/model.go
  - internal/store/
  - internal/agentapi/
---

# Tasks, projects, and lifecycle architecture

## Projects, Tasks, models, titles and subagents

A Thread has a UAM record and, once connected, a specific Copilot
conversation. Two Threads can have the same title and share a folder.
Use the recorded conversation ID to reopen the right one. A Project
groups work. Threads in the same directory can change each other's files.

## Project badges

A badge helps recognise a Project after a rename. It has no bearing on
access, isolation or execution state.

## Task lifecycle

The service owns the work. Disconnecting a viewer drops a subscription.
Stopping a turn interrupts work. Closing the provider connection keeps
the record. A service restart can restore the record, but replaying an
interrupted turn could repeat side effects.

A finished turn leaves a Thread available for more work. Settling or
archiving makes it read-only. Reopening or unarchiving alone starts no
turn. See [[guide/threads#Settle, archive, and delete]] for what is retained
and when a Project can be removed.

## Check gate

A project check can finish after the owner has stopped the Thread or
queued different work. Recheck whether a follow-up is still appropriate
before sending a failure back to the agent. See [[guide/conversation#Check gate]].

## Failure recovery

A scheduled continuation after a known failure differs from replaying a
prompt whose delivery is uncertain. The former respects Stop and budget
limits. The latter risks performing the same work twice.
See [[guide/conversation#Failure recovery]].

## Task defaults for new Tasks

Defaults seed new work. Changing them must leave an existing Thread's
choices and already queued messages intact.

## Importing previous sessions

Import connects UAM to an existing conversation. Another client can take
it over between import and use, so the initial check alone cannot protect
against concurrent writers. See [[guide/threads#Another program using the session]].
