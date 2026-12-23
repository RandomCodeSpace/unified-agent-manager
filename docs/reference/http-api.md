---
id: reference/http-api
kind: reference
summary: Where to find the HTTP implementation and how to reason about retries, live updates and history.
status: current
topics: [http, api, authentication, events, history, retries]
covers:
  - internal/web/server.go
  - internal/web/events.go
  - internal/web/detail_events.go
  - internal/web/event_socket.go
  - internal/web/history_page.go
  - internal/web/archive.go
  - internal/web/compression.go
  - web/packages/ui/src/api.ts
---

# HTTP API

## HTTP contract

Start with `Server.routes` in `internal/web/server.go` for routes and
their handlers. The browser client in `web/packages/ui/src/api.ts`
imports the corresponding request helpers and types. A Thread in
the UI is a session on the wire.

A timeout can occur after the provider has acted. Retain the original
request ID when retrying a prompt. Treat uncertain delivery as unresolved
and inspect the Thread before issuing fresh work.
See [[guide/conversation#Prompt delivery]].

Treat file preview URLs as credentials. See [[guide/running-the-service#File links]]
for the difference between HTTP and HTTPS file access.

### Event stream

A subscription starts with a snapshot and then carries changes. On
reconnect, use the new snapshot as the starting point. Reconnecting
doesn't submit a prompt or restart interrupted work.

`GET /api/events?watch=1` names the stream in its snapshot's `stream`.
`POST /api/events/watch` with `{"stream","session","order"}` then points
that stream at another Thread, or at none for an empty `session`. The
stream sends the Thread's detail as a `thread` frame and carries its
events from then on. The workspace state is not sent again. `order` rises
with each watch; the service ignores one that arrives after a newer one.
A stream that ended answers 410, and a missing Thread answers 404.

### Compact transcript and revealed bodies

A summary may omit the body of a tool call. Fetch the detail before
treating it as empty. If the record is unavailable, show the gap.

#### Record paging

Older history can come from Copilot's record. Follow the returned cursor
and preserve item identity across page boundaries. A partial page or a
failed read alone cannot establish that the conversation began there.
