---
id: adr/0004-web-interface
kind: adr
summary: Architectural decision to build uam web as a thin browser SPA backed by a persistent Go service over the Copilot SDK.
status: current
topics: [adr, web, architecture, copilot-sdk]
covers:
  - internal/web/types.go
---

# ADR 0004: Web interface through provider APIs

Accepted on 2026-09-23.

## Context

People want to start work on a Linux host, disconnect and check back
from another browser. A terminal screen cannot reliably tell a client
which request needs an answer or whether a tool finished.

## Decision

A per-user service owns the work and serves an embedded browser interface.
Use the provider's structured API for conversations, events, decisions
and cancellation. UAM currently integrates with GitHub Copilot through
its SDK and the installed CLI.

### Ownership

The browser displays state and sends user actions. UAM manages Thread
identity, access, pending interactions and the lifetime of the runtimes it
starts. Copilot owns the conversation, model calls and tools. A browser
connection can come and go without cancelling a turn.

### Records

Keep the exact provider conversation ID with the Thread. Reopening a
Thread must not silently substitute a different conversation. Importing
an existing conversation requires checking for another active client.

### Access

Listen on loopback by default and require authentication to control the
service. A signed-in client can direct work with the host user's access.
See [[guide/running-the-service#Listen beyond loopback]] for remote access
and [[reference/http-api#HTTP contract]] for file preview credentials.

## Consequences

- A viewer can reconnect to ongoing work. Survival across SSH logout
  depends on host policy.
- Stopping the service interrupts running turns. Replaying them on startup
  could repeat edits or commands, so the owner decides whether to retry.
- The service depends on the host's Copilot installation. See
  [[guide/copilot]] for sign-in and configuration.

## Reference

[[reference/web-design-notes]] links this decision to the affected workflows.
