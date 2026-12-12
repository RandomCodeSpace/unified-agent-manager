---
id: architecture/turns-and-subagents
kind: architecture
summary: Why steering, queued work, retries and subagent actions have different lifetimes.
status: current
topics: [architecture, steer, queue, subagents, turns, tool-calls, approvals]
covers:
  - internal/web/subagents.go
  - internal/web/turn_activity.go
  - internal/web/turn_timing.go
  - internal/web/queue.go
  - internal/web/send.go
  - internal/web/answer.go
  - internal/adapter/copilot/turn.go
  - web/packages/ui/src/lib/transcript.ts
---

# Turns, queueing, and subagents

## Steer and queue

A steer belongs to the running turn. A queued prompt belongs to a future
turn and carries the choices made when queued. Sending an undelivered
steer as a new prompt could start unintended work.

Saving and sending cross a process boundary. A crash between them can
leave delivery uncertain. Remember the request before contacting the
provider and use the recorded outcome on retry. The owner's saved queue
returns paused after restart. Messages from other Threads have their own
interruption handling. See [[guide/conversation#Prompt delivery]] and
[[guide/conversation#Paused queue]].

## Stop one subagent

Target the specific agent instance. The parent and siblings can keep
working, and the parent may choose to launch a replacement. A stop
request can race completion. Report the outcome the provider confirms.

## Chat with an idle subagent

The provider decides whether a subagent can take another message. A
finished transcript alone cannot establish that. Follow-ups belong to
the same agent, with earlier runs still available for review.

## Subagents run in the background

Copilot can block the parent while launching or waiting for a subagent.
UAM moves the parent's subagent calls into the background and avoids
blocking waits on running agents so the parent can receive input.
A subagent's own wait only blocks that subagent.

## Tool calls, thinking and approvals in the turn

Events from several agents can interleave. Associate calls, results and
decisions with their originating turn and agent, even when a late result
arrives after a new turn starts. Reconnecting or expanding history must
never reactivate an answered request. See [[design/transcript]].
