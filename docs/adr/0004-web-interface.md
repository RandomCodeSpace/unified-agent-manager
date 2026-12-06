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

> Current scope, 2026-09-26: Copilot web/SDK only. The TUI, terminal provider
> adapters, PTY hosts, and attach protocol are retired. Earlier descriptions
> of a separate UAM terminal interface are historical. The optional API
> `terminal_session` status field and its badge are removed. Saved terminal
> links remain as compatibility metadata and still require Copilot's in-use
> check; provider conversation import remains supported. Managed Copilot CLI
> updates (`internal/web/cli_update.go`) were also added later, superseding the
> original note below that UAM does not update the CLI.

- Status: Accepted
- Date: 2026-09-23

## Context

Users want to start a Copilot task from a browser, close the
browser and the SSH connection, and later see the same task's progress or
result. The terminal path (ADR 0001–0003) renders provider TUIs through a PTY
host. Rendering those TUIs in a browser would inherit terminal semantics
(scraping, keystroke injection) that a web interface cannot use safely.

## Decision

`uam web` starts one detached per-user service, `uam __web`, that serves an
embedded single-page application and drives providers through their
structured APIs. When the launcher runs under the user's systemd manager
(inside another user service), the service starts through
`systemd-run --user --scope` in its own transient scope, so that service's
stop or restart does not kill it (a launcher that cleared its environment is
pointed at the manager's bus under `/run/user/<uid>`); elsewhere, or when no
user bus answers, it starts in place as before:

| Provider | Integration |
|---|---|
| GitHub Copilot | Official Copilot Go SDK driving the installed `copilot` CLI |

Only Copilot is registered for now. Web features are built against Copilot
first, and a provider is offered only when it supports them the same way.
Per-Task context size, usage and credits (#188), and importing previous
sessions are capability-gated exceptions to this rule.
The image and PDF gate for attachments is not an exception: it follows what
each model reports, and every provider must apply it the same way.
OpenCode support was removed from the CLI, TUI and web code on 2026-09-26.
Saved records remain on disk for recovery; no OpenCode runtime is launched.

### Ownership

| Owner | Owns |
|---|---|
| `uam __web` | Managed-session identity, project, exact provider conversation ID, execution lifetime, browser connections, pending interactions, reconnect state |
| Provider | Planning, model calls, tools, file edits, conversation semantics |
| Browser | Presentation and input only |

Provider conversations, turns, and provider runtimes belong to the service,
never to an HTTP request or an event-stream connection. Four operations stay
distinct:

| Operation | Effect |
|---|---|
| Viewer disconnects | Nothing on the provider side |
| Cancel | Aborts the current turn; the conversation stays open |
| Close session | Disconnects the provider conversation; the record stays |
| `uam web stop` | Stops the service and every runtime it started; running turns are recorded as interrupted |

The service never stops a provider server it did not start.

### Records

Web sessions are stored in `sessions.json` as ordinary `SessionRecord`s with
`surface: "web"`, the exact provider conversation ID in
`provider_session_id`, and a small `web` object with the last known turn state
and last accepted prompt request ID. Terminal commands and the dashboard do
not list, attach, resume, or prune records whose `surface` is non-empty, and
the web service only opens `surface: "web"` records. Import can link a new
web Task to a terminal conversation after the in-use check; each surface retains its own record and never deletes the other.

Tokens and transcripts are not written to disk by UAM. Transcript history is
read back from the provider when a conversation is reopened, and read without
opening it for a Task whose conversation is not open (see Task lifecycle).

### Access

The service binds to loopback by default and can explicitly bind another IP
address. Access requires a session cookie obtained by presenting the access
token stored owner-only next to `sessions.json`, or a task-scoped signed file
key on the file-view route. Over HTTPS the file key also needs its companion
cookie, which the view route sets with the redirect (HttpOnly, Secure,
`SameSite=None` so the sandboxed page's own requests carry it, and scoped to the
Task's file-key path); plain HTTP cannot hold that cookie, so there the key
alone is checked and remote access should use HTTPS. Both credentials are bound
to the request `Host`.
Any Host may reach the sign-in page and static assets. State-changing requests
must pass `net/http.CrossOriginProtection` and use the route's required content
type. There is no CORS and no supported anonymous mode.

Both public and private CLI entry points reject `--no-auth`; server and daemon
configuration have no authentication bypass. Token load, creation or validation
failure stops startup before listening. A legacy `web.json` with `no_auth: true`
is retained only for detection: status reports an unsupported insecure process
and `restart_required: true`, and `uam web` refuses to reuse it. The owner must
stop it and start the secure service; no restart or token replacement is automatic.

## Consequences

- Closing the browser or losing the tunnel has no provider-side effect.
- A reboot or `uam web stop` ends running turns. Records keep the exact
  conversation ID, so the conversation can be reopened, but the interrupted
  turn is reported as interrupted and is never replayed.
- Survival across SSH logout depends on the host not killing user processes
  at logout (`KillUserProcesses`); UAM does not change that policy.
- Copilot must be installed and signed in on the Linux host. UAM does not
  download or update it.
- Older `uam` binaries do not know `surface` and would show web records as
  ordinary stopped sessions.

## Reference

The routes and payloads are in [[reference/http-api]]. The design notes for
each feature built on this decision are in [[reference/web-design-notes]].
