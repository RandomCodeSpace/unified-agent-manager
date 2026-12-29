---
id: reference/http-api
kind: reference
summary: Where to find the HTTP implementation and how to reason about retries, live updates and history.
status: current
topics: [http, api, authentication, events, history, retries]
covers:
  - internal/web/routes.go
  - internal/web/server.go
  - internal/web/settings.go
  - internal/web/value_settings.go
  - internal/store/switches.go
  - internal/web/events.go
  - internal/web/detail_events.go
  - internal/web/event_socket.go
  - internal/web/history_page.go
  - internal/web/archive.go
  - internal/web/compression.go
  - internal/web/sign_ins.go
  - internal/web/health.go
  - internal/web/alerts/
  - web/packages/ui/src/api.ts
  - web/packages/ui/src/api/
  - internal/web/typescript_fields_test.go
---

# HTTP API

## HTTP contract

Start with `Server.routes` in `internal/web/routes.go` for routes and
their handlers. The browser client in `web/packages/ui/src/api.ts`
imports the corresponding request helpers and types. A Thread in
the UI is a session on the wire.

A timeout can occur after the provider has acted. Retain the original
request ID when retrying a prompt. Treat uncertain delivery as unresolved
and inspect the Thread before issuing fresh work.
See [[guide/conversation#Prompt delivery]].

`POST /api/sessions` takes a `request_id`, a UUID, too. The Thread keeps it,
so the same request answers with the same Thread, also after a restart of the
service. [[guide/scripts|`uam thread`]] uses this API from the command line.

Treat file preview URLs as credentials. See [[guide/running-the-service#File links]]
for the difference between HTTP and HTTPS file access.

### Files a reply names

`POST /api/sessions/{id}/files/resolve` takes `{"paths"}`, at most 64, and
answers which of them are files or folders of the Thread. It reads no folder's
list: a name that needs a search is marked `search`. The same request with
`"search": true` searches, and `target` is the one file that the name means.
If the name means more than one file, `matches` has the first ten.

For a Thread in a worktree, the Project's folder answers for a file that the
worktree does not have. `from_project`, and `Uam-From-Project` on the file
itself, then say `removed` or `missing`. A file key opens the Thread's own folder,
or one file of the Project's folder.

For an absolute path into another Project's folder, `project` names the Project
and `target` the file there. `files/view/{target}?project={id}` opens it with a
key for that one file.

### Sign-out and the access token

`POST /api/logout` ends the caller's sign-in. `POST /api/logout/others` ends
every other one. `POST /api/access-token` does that too, replaces the access
token and answers `{"token"}`, the only time the API gives it out. Both take
`{"push_endpoint"}`, the caller's own push subscription, and forget the
others. They end the other sign-ins' open requests, event streams and
terminal commands included. The caller's cookie and file keys stay valid.
When the new key cannot be saved they answer 500 and change nothing.

If UAM cannot save the notification settings after the other browsers sign
out, `/api/logout/others` answers 500 with code `notifications_not_saved`.
`/api/access-token` returns the new token with a `warning` in that case.
If `/api/logout` cannot save the sign-out, it clears the cookie and ends the
sign-in in memory, then answers 500.

### Health

`GET /api/health` runs the checks and answers `{"checked_at","checks"}`. A
check has a `name`, a `state` (`ok`, `look` or `broken`) and a `text`.
`detail` holds a path, a host or an account. `fix` is the next step, and
`page` names the Settings page that takes it. `GET /api/health/report`
answers the report as text, with the checks of the last run and without
their `detail`.

### Add a field

A field has two hand-written declarations. Add it to the Go struct with its
`json` tag, and to the TypeScript type of the same name in
`web/packages/ui/src/api/types-*.ts`, with a comment for the browser
developer. Add `?` in TypeScript when Go can leave the field out
(`omitempty`, `omitzero`). Add `| null` when Go can send null: a pointer
without them. Never send a nil list or map without them: make an empty one.
Use the new field in the browser mock (`web/packages/ui/src/mock/`) when a
page needs it there.

`TestTypeScriptFields` in `internal/web/typescript_fields_test.go` compares
the two sides: the fields, the kinds of the values, the words of a list of
words, and the events of `broadcastLocked`. It names the type and the field
when you forget one side, and the table for a difference that is meant:

- `goNames`: the two names differ.
- `goWords`: the Go constants that the words stand for.
- `knownDifferences`: all others, each with its reason.

The other tests of `internal/web` fail when an answer or an event has a null
that no TypeScript type allows.

### Add a switch to the settings

A switch is a setting that is off until the owner turns it on. It needs
three lines: a field in `WebSwitches` (`internal/store/switches.go`), its key
in the `Settings` type (`web/packages/ui/src/api/types-platform.ts`), and a
row in Settings that saves it. The settings file, `GET` and
`PATCH /api/settings` and the browser mock then have it.
`TestEverySwitchIsInTheBrowserAndTheAPI` names a place you forgot. Code reads
the switch as `m.settings.<Field>`.

A setting that has a value or is on by default is not a switch. It needs a
field with the same JSON key in `store.WebSettings`, `Settings` and
`SettingsPatch`, and a row in `valueSettings`
(`internal/web/value_settings.go`) with what `PATCH` takes and its limits.
Load, save, `GET` and `PATCH` then have it.

### Alerts

`GET /api/alerts` answers `{"on","host","format","notices"}`. The saved address
is never in an answer. `error` says why it cannot be used. `PATCH /api/alerts`
takes `on`, `url`, `format` (`json`, `text` or `ntfy`) and `notices`, the kinds
to send (`question`, `permission`, `failed`, `finished`, `ship`, `disk`). An empty `url` removes
the address and turns alerts off. `POST /api/alerts/test` sends one alert to
the saved address and answers `{"ok","text"}`. These settings are not in
`GET /api/settings`. See [[guide/running-the-service#Alerts to a web address]].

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
