---
id: architecture/composer-and-media
kind: architecture
summary: Architecture notes for slash commands, file references, Copilot discovery, browser attachments, sandboxed Mermaid diagrams, and tool images.
status: current
topics: [architecture, slash-commands, attachments, diagrams, sandbox, csp, images]
covers:
  - internal/web/server.go
  - internal/web/attachments.go
  - internal/web/event_images.go
  - internal/web/slash_commands.go
  - internal/web/files.go
  - internal/adapter/copilot/attachments.go
  - web/packages/ui/src/lib/attachments.ts
  - web/packages/ui/src/lib/diagram.ts
---

# Composer, attachments, and media architecture

## Slash commands and file references

- Date: 2026-09-24 (decided in #176, from the research for #172)

Copilot does not parse web prompt text directly, so UAM resolves `/` commands, `$` skills, and `@`
files itself and sends the structured form. `!`, `#`, and `@agent` are left as plain text, and so is an unlisted `/word`.

- **Commands.** UAM reads Copilot's `session.commands.list` catalogue (skills plus built-in commands) and executes every supported prompt, control, and read-only command via `POST /api/sessions/{id}/command`, returning `aliases`, `allow_during_turn`, `disabled_reason`, `input_required`, and `input_choices` from `GET /api/sessions/{id}/commands`. See [[reference/web-commands]] for the full command table, execution rules, and durable request-ID retry semantics.
- **File list.** `git ls-files --cached --others --exclude-standard -z` runs in
  the Task's directory through the read-only git runner the Changes view uses,
  so `.gitignore` applies and paths are relative to that directory. Output is
  capped at 4 MiB. UAM adds parent directories, matches in Go (base-name
  prefix, then base name, then path, case-insensitive) and checks each result
  on disk: symbolic links, special files and paths that are gone are left out.
  A directory outside Git gives an empty list with the Changes view's reason.
- **File references.** A prompt names at most 20 files relative to the Task's
  directory. UAM opens the directory with `os.Root` and refuses, with a 400
  that names the path, anything absolute, with `..`, not in clean form, at or
  inside a symbolic link, missing, special, or binary (a NUL in the first 8000
  bytes, as git decides). Directories are allowed. Nothing is sent or recorded
  when one fails. A queued prompt keeps its files, and UAM checks them again
  when the prompt is sent; a failure then is a `rejected` submission that
  pauses the queue. A steer takes files too, checked the same way. The
  text stays as typed, `@path` tokens included. Copilot receives
  `AttachmentFile` or `AttachmentDirectory` with the absolute path and the
  relative path as display name; the model gets a `<tagged_files>` pointer and
  reads the file with its tools, which asks a read permission in Safe mode.

### Copilot configuration discovery

`EnableConfigDiscovery` is on for created and resumed conversations. A check on
2026-09-24 (CLI 1.0.88, SDK 1.0.14, a temporary Git project with a project
skill, a project agent,
`.github/copilot-instructions.md`, `.mcp.json` and `.github/hooks/*.json`)
compared the runtime default with discovery on:

| What | Default (nil) | Discovery on |
|---|---|---|
| Skills | built-in only | project `.github/skills`, `~/.agents/skills`, built-in |
| Commands | built-in | built-in and the skills |
| Custom agents | none | the project agent |
| Custom instructions | loaded (`instructions.getSources` listed the file, and the model followed it) | the same |
| Hooks in `.github/hooks/` | ran (`sessionStart`, `userPromptSubmitted`) | the same |
| MCP servers | none | the built-in `github-mcp-server`, connected |
| Workspace `.mcp.json` | not loaded | not loaded; the CLI loads workspace MCP only for a trusted folder |
| Plugins | none | none |

So discovery adds skills, project agents and the built-in GitHub MCP server.
Custom instructions and file hooks load either way. File hooks therefore run
shell commands without a permission request, with discovery on or off: open only
a repository whose hooks you trust. MCP servers from a trusted folder's
`.mcp.json` or
`.github/mcp.json`, and from a user MCP configuration, were not checked.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Conversation.Send(ctx, Prompt)` | `Prompt{Text, Files}` replaces the prompt string. `File{Path, Rel, Dir}` is a reference the web service already checked. |
| `Conversation.Commands(ctx)` | `[]Command{Name, Description, Kind, InputHint, Aliases, AllowDuringTurn, DisabledReason, InputRequired, InputChoices}`; `Kind` is `skill` or `command`. |
| `Conversation.RunCommand(ctx, name, args Prompt)` | Runs a listed command with `args.Text` as its arguments, returning a prompt turn or structured `CommandResult` (see [[reference/web-commands]]). |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/sessions/{id}/commands` | – | `{"commands": [Command]}`; opens the conversation as a viewer does; 409 when it is not open |
| `GET /api/sessions/{id}/files?q=&limit=` | – | `{"files": [{"path", "type"}], "reason"}`; `type` is `file` or `directory`; `limit` 1 to 200, default 50, else 400 |
| `GET /api/projects/{id}/files?q=&limit=` | – | The same list for a Project's directory, for a new Task that does not exist yet; 404 for an unknown Project |
| `POST /api/sessions/{id}/prompt` | gains `"files"?: [string]` | 400 naming a refused path |
| `POST /api/sessions/{id}/command` | `{"request_id", "name", "arguments", "files"?}` | 202 `Submission` (with optional `command_result`); 400 invalid `request_id` or name, or a refused file; 404 not a listed command; 409 while a turn runs unless `allow_during_turn`; 413 arguments over the prompt limit |

`QueuedPrompt` gains `files` (omitted when empty).

## Browser attachments

- Date: 2026-09-24 (decided in #177, from the research for #172)

The browser uploads a file to UAM first and then names it by ID in a prompt.
No request carries base64 in JSON.

- **Upload.** `POST /api/sessions/{id}/attachments?name=<file name>` takes the
  raw file as the body with `Content-Type: application/octet-stream`. That
  route alone has a 10 MiB body cap; every other route keeps the 1 MiB cap and
  the JSON rule. The server makes one exception to the JSON rule, for exactly
  that method and path. The Host, cross-origin and sign-in checks still apply,
  and `application/octet-stream`, like JSON, is not a type a cross-site form
  can send. The name is for display only: UAM keeps the base name, sanitized
  and clipped to 120 characters.
- **Types.** UAM takes the type from the bytes, never from the name or a
  header. An image is what `http.DetectContentType` calls png, jpeg, gif or
  webp. A PDF must be `application/pdf` there and start with `%PDF-`. Anything
  else that is valid UTF-8 and holds no NUL byte is text, whatever
  `http.DetectContentType` makes of its first bytes; UAM stores and sends it as
  `text/plain`. Everything else is a file, stored and sent as
  `application/octet-stream` (2026-12-10, owner: attach any file so the agent
  can try to read it with its tools): a text file whose first element is
  `<svg>`, HEIC, audio, video, archives, office documents and executables.
  HTML passes as text and is never served as HTML.
- **Limits.** Images 3 MiB, every other file 10 MiB, the upload route's cap
  (413). A prompt carries at most 5 uploads, and no more images than the
  model's `max_images` (400).
- **Model gate.** The owner chose to gate images and PDFs per model. Copilot's
  `capabilities.supports.vision` allows images, and
  `capabilities.limits.vision` gives `max_prompt_images` and
  `supported_media_types`; a PDF needs `application/pdf` in that list. A model
  that reports neither, such as `auto`, is not gated. Text and other files are
  never gated: the model does not receive a file, the agent reads it. UAM
  checks the gate at upload and again when the prompt goes out, so a model
  change cannot slip an image past it.
- **Storage.** Uploads live in `web-attachments/<task id>/` next to
  `sessions.json`, never in a project directory. Directories are 0700 and
  files 0600: `<upload id>` holds the bytes and `<upload id>.json` the name,
  type, size, SHA-256 and the times it was stored and first sent. Deleting a
  Task or removing its Project deletes its directory. At start UAM reads the
  records and deletes the directories of Tasks it no longer has. An upload
  that no sent or queued prompt carries expires after 24 hours; UAM checks at
  start, after each upload and every hour. A sent upload lives as long as its
  Task, because the transcript shows it.
- **Sending.** A prompt, a queued prompt, a steer and a command take
  `attachments: [id]`. Copilot CLI 1.0.88 folds a steer's blobs and file
  references into the running turn like its text. A queued prompt keeps the IDs,
  and UAM reads the bytes when it sends; a missing file then is a `rejected`
  submission that pauses the queue. A retried `request_id` returns the
  recorded outcome, so nothing is uploaded or sent twice. Copilot receives each
  upload as an `AttachmentBlob` with base64 data, the MIME type and the name as
  display name, except PDFs, other files and text uploads over `largeTextBytes` (8 KiB, `internal/web/attachments.go`): UAM hard-links them under `<id>.d/` beside
  the stored copy (through `os.Root`) and Copilot receives that path as an
  `AttachmentFile`. Concurrent readers publish a complete link or copy by
  rename so they never rewrite the stored upload. Copilot CLI passes a document to the model natively only
  where its model client supports the type (it reported none for GPT-6 Luna,
  and a PDF blob then reached the model as a bare name); for a file it
  otherwise gives the agent the path, to read with whatever tools the host
  has (UAM ships none; `pdftotext` is poppler-utils). A file whose copy cannot
  be made is a `rejected` submission: its bytes are no use to a model inline. The
  sweep removes the `.d` directory with its upload.
- **Transcript.** User items carry `attachments: [{"id"?, "name", "mime",
  "size"?}]`. Copilot's live `user.message` holds the blob data, and its
  recorded event holds `assetId: "sha256:<hex>"` and `byteLength` instead; a
  PDF, a large text file or another file is a file attachment under
  `web-attachments/<task>/<id>.d/`, which the adapter hashes from disk and
  reports as a PDF or as text by its name (UAM then gives it the stored
  upload's type), and any other file attachment is a reference, not
  an upload. Such a PDF is `not_native` unless the message's
  `supportedNativeDocumentMimeTypes` lists its type and
  `nativeDocumentPathFallbackPaths` does not list its path; the browser then
  warns under it that the agent had to read the file with host tools. The adapter reports the
  SHA-256 of the content, and UAM gives each item attachment the ID of this
  Task's stored upload with the same content. Matching on content works for
  Copilot after a reload or a restart, and needs no message ID from the
  send, which Copilot does not return. An attachment without a stored copy has
  no `id`, and the browser shows it as a chip without a preview.
- **Serving.** `GET /api/sessions/{id}/attachments/{attachment_id}` returns a
  stored upload to a signed-in browser with the sniffed `Content-Type`
  (`text/plain; charset=utf-8` for text), `X-Content-Type-Options: nosniff`,
  the service CSP and `Cache-Control: no-store`. Images are `inline`; PDFs and
  text are `attachment`. `mime.FormatMediaType` encodes the file name. The
  browser shows images from this route, never from `blob:` URLs, allowed by the
  service CSP (`img-src 'self' data: https:`).

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Model.Media *Media` | `Media{Images, PDF, MaxImages, Types}`; nil means the model reports nothing and is not gated. `MaxImages` 0 means no limit; empty `Types` means any type `Images` and `PDF` allow. |
| `Prompt.Attachments []Blob` | `Blob{Name, MIME, Data, Path}`: checked upload bytes to send inline; `Path`, set for a PDF, a large text file and any other file, is a copy under the file's own name for a provider that reads documents from disk. |
| `Item.Attachments []Attachment` | `Attachment{ID, Name, MIME, Size, NotNative, SHA256}`. Adapters fill `Name`, `MIME`, `Size` and `SHA256`; UAM sets `ID`. `SHA256` never reaches a browser. |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/sessions/{id}/attachments?name=` | the raw file, `Content-Type: application/octet-stream` | 201 `{"id", "name", "mime", "size"}`; 400 empty file or refused by the model gate; 404 unknown Task; 409 settled or archived Task; 413 over a limit; 415 wrong request type |
| `GET /api/sessions/{id}/attachments/{attachment_id}` | – | the file; 404 for an unknown Task or attachment, or another Task's |
| `POST /api/sessions/{id}/prompt` | gains `"attachments"?: [string]` | 400 for an unknown ID, more than 5, too many images, or a gate refusal |
| `POST /api/sessions/{id}/command` | gains `"attachments"?: [string]` | the same checks |
| `GET /api/meta` | each model gains `"media"?: {"images", "pdf", "max_images"?, "types"?}` | absent when the model reports nothing |

`QueuedPrompt` gains `attachments: [{"id", "name", "mime", "size"}]`, omitted
when empty.

## Diagrams in a sandboxed frame

Issue #189. Providers answer with fenced ` ```mermaid ` blocks and code in
many languages; the page showed both as plain code.

### Context

- The service policy is `style-src 'self'` with no `unsafe-inline`; the page
  renders no `<style>` element and no `style=""` markup (DESIGN.md, "CSP
  constraints"). Mermaid cannot meet that: a feasibility probe of mermaid
  11.17.2 and 12.0.0 with `securityLevel: 'strict'`, `htmlLabels: false` and
  every render target always inserted a `<style>` element and set about 200
  `style` attributes, 74 violations for a flowchart and 13 for a sequence
  diagram, and no setting avoids it. mermaid 12.0.0 also pulls `lodash-es`
  with two high-severity advisories.
- Relaxing `style-src` for the page would extend the same allowance to every
  provider reply's markup, so it was not an option; neither was Mermaid's own
  `securityLevel: 'sandbox'`, which builds a `srcdoc` frame with an inline
  script per diagram inside the page.

### Decision

mermaid 11.17.2 (MIT, exact pin, `npm audit` clean) runs only inside one
hidden `<iframe sandbox="allow-scripts">`, created on the first diagram and
never given `allow-same-origin`. Its document, `/diagram-frame.html`, is a
second Vite bundle embedded like the rest, with its one script inline, and
served by the Go service with its own policy, which allows exactly that
script by its SHA-256 (computed from the embedded document at startup):

```text
default-src 'none'; script-src 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'
```

Every other response keeps the service policy unchanged, byte for byte
(`TestOnlyTheDiagramFrameRelaxesThePolicy`); the page's policy needs no
`frame-src`, since `default-src 'self'` covers it.

What the isolation gives:

- The frame's origin is opaque. `document.cookie` and `localStorage` throw
  `SecurityError`; a `fetch` of the API is refused by `connect-src 'none'`
  before it leaves, and would be a cross-site request without cookies
  anyway. The sandbox grants no forms, popups or top navigation.
- `frame-ancestors 'self'` (plus `X-Frame-Options: SAMEORIGIN`) lets only
  the service's own origin embed the document.
- The page treats the frame as untrusted: it accepts messages only from its
  own frame's window, validates their shape, and shows the SVG only as
  `<img src="data:image/svg+xml;charset=utf-8,…">`, never as inline DOM. An
  SVG image is an isolated document that runs no script and loads nothing,
  allowed by `img-src 'self' data: https:`.

Protocol (`web/packages/ui/src/lib/diagram.ts`, shared by both bundles): the page posts
`{id, source, theme}` with target `'*'`, since an opaque origin cannot be
named; the frame renders with `securityLevel: 'strict'`, `htmlLabels: false`,
theme `base` and variables from the DESIGN.md tokens, writes the viewBox
size onto the SVG root as `width` and `height` (Mermaid's `width="100%"`
would make the image 300×150), and posts `{id, svg, width, height}` or
`{id, error}` back to the origin the request came from. One request is in
flight at a time with a 10 s deadline, and the frame load has the same
deadline. A frame that fails to load or stops responding is discarded;
every request assigned to it falls back to code. The next render creates a
fresh frame. Results are cached per source; parse errors remain cached,
while transient failures can be retried when the block mounts again.

### Findings (Chromium 148)

- `'self'` in the frame's policy resolves to the document URL's origin, not
  to the opaque origin: the script and a stylesheet from `/assets/` load.
  (CSP's *self-origin* is the response URL's origin; Chromium matches the
  opaque origin's precursor.)
- A module script does not load in the frame: module fetches use `mode:
  cors`, the request `Origin` is `null`, and the service sends no
  `Access-Control-Allow-Origin`. The frame bundle is therefore a classic
  IIFE with Mermaid's lazy diagram chunks inlined (3.4 MB, 924 kB gzip),
  fetched once per page load on the first diagram. Fonts are CORS-fetched
  too, so the frame cannot fetch web fonts over HTTP; instead it bundles
  Figtree's Latin subset as a ~20 KB data URL and embeds it in each SVG
  (falling back to the system sans stack for other scripts).
- The frame's navigation request is made by the page and carries the
  session cookie (same-site); the frame's own subresource requests carry
  none (cross-site). The document is static and unauthenticated like
  `index.html` and `/assets/*`; it holds no secret, so the auth model does
  not change. Protected API calls still require Host-bound authentication.
- Behind a sign-in proxy (a login page in front of the service, with a
  `SameSite=Lax` cookie) the frame's own script request reaches the proxy
  without its cookie and is redirected to the login origin, which
  `script-src 'self'` blocks: no diagram renders. The script is therefore
  inline in the document, whose navigation does carry the cookie, and the
  policy names its hash instead of `'self'`, which is stricter: no other
  script of the origin may run in the frame. The build refuses a script
  holding `<script`, `</script`, a CR or a NUL, which would end it early or
  change what the browser hashes. The document is revalidated (a weak ETag),
  so later loads cost a 304, not 3.4 MB.
- Mermaid measures text in the frame, and gantt and the charts take their
  width from it, so the frame is laid out at 800×600, invisible, not
  `display: none`.
- Sequence labels wrap within their available width, so notes spanning two
  participants keep their text inside the fixed-width note box.

### HTTP additions and changes

| Method and path | Result |
|---|---|
| `GET /diagram-frame.html` | the frame document, its script inline, with the frame policy, `X-Frame-Options: SAMEORIGIN`, `Cache-Control: no-cache` and a weak `ETag` (304 on a match); 405 for other methods |

### Highlighting

Code blocks with a language are highlighted by lowlight 3.3.0 (MIT) over
highlight.js 11.11.2 (BSD-3-Clause; lowlight pins `~11.11`), 18 grammars,
loaded on the first such block as a 73.6 kB chunk. lowlight returns a tree
that is turned into React elements, so the page sets no innerHTML. The
`hljs-*` classes take their colours from the tokens in `index.css`. The main
bundle grew from 748.0 to 756.5 kB (gzip 232.1 to 235.4 kB).

### Consequences

- Two policies exist. The frame's is bound to one document by name in
  `serveAsset`, and the tests pin both strings and check that assets, the
  SPA fallback, the API and refusals all keep the service policy.
- The first diagram of a page load costs a 3.4 MB download. A code-split
  ESM frame would need `Access-Control-Allow-Origin` on `/assets/*` (public
  files, but a header the service has never sent) or a slimmer Mermaid
  registration; both are possible follow-ups.
- Diagrams use Figtree: the frame bundles its Latin file as a data URL (about
  20 KB), builds the face from bytes (no fetch, so no CORS) and embeds it in
  each SVG, which as an image loads nothing else; other scripts fall back to
  the system font.
- Mermaid's error text appears as a quiet note under the code; the code
  block stays usable either way.

## Images from tools

- Date: 2026-09-24 (decided in #187)

No Copilot model returns images, but tools can: a screenshot tool, an MCP
server, or Copilot's `view` of an image file. UAM keeps the images a tool's
result carried with the Task and names them on that tool item. This section
holds the backend part of the contract.

- **Copilot, live.** A `tool.execution_complete` result can carry images two
  ways: `contents` blocks of type `image` (base64 `data` and `mimeType`,
  what MCP tools return) and `binaryResultsForLlm` entries of type `image`
  with inline `data`. A probe on 2026-09-24 (CLI 1.0.88, SDK 1.0.14,
  `gpt-5-mini`) had `view` of a png in the project return only the second
  form, for the main agent and for a subagent alike. The adapter maps both
  forms; entries of type `resource`, audio and size-omitted markers are not
  images.
- **Copilot, recorded.** The recorded completion keeps no bytes. Its
  `binaryResultsForLlm` entry holds `assetId: "sha256:<hex>"` and
  `byteLength`, and a `session.binary_asset` event written just before it
  holds the bytes under that asset ID. The probe found both after a reload
  and after the CLI was stopped and the session resumed, and UAM restored the
  image from them with its own copy deleted. The adapter holds at most 64
  recent asset events; a result naming an asset it does not hold reports the
  digest alone, and UAM links it to its stored copy by SHA-256. A
  size-omitted marker has no bytes and no digest, so such an image cannot come
  back after a restart.
- **Storage.** Tool images live with the uploads in
  `web-attachments/<task id>/`, 0700 directories and 0600 files, as
  `<image id>` and `<image id>.json`. The record is the upload record with
  `"tool": true`. A tool image lives as long as its Task: the 24-hour expiry
  skips it, deleting the Task or removing its Project deletes it, and the
  start-up sweep removes the directories of unknown Tasks. It is not an
  upload: naming its ID in a prompt's `attachments` is a 400. Read-only history
  loads and imports use the same image store before publishing the transcript;
  an import that cannot register its Task removes its newly stored images.
- **Checks.** UAM sniffs the bytes: png, jpeg, gif and webp only, by
  `http.DetectContentType`, so SVG never passes. It takes the type from the
  bytes, never from the provider. An image may be at most 5 MiB, and UAM
  keeps at most 500 MiB of tool images **per agent** (`maxToolImageTotal`, main agent and each subagent separately). An image this Task already keeps, by the
  SHA-256 of its bytes, is not stored again and gets the same ID, whichever
  tool call or agent returned it. An image the provider reports by digest
  alone is shown only when that copy exists.
- **Dropped images.** An image that fails a check, is past the cap, or has
  no bytes and no stored copy is left out of `images`, and the tool item's
  `images_note` says how many and why, for example "1 image not kept: a
  thread keeps at most 500 MiB of images". The tool item is published immediately without
  images. A worker stores images from a queue capped at 256 tool results,
  then publishes the item with their IDs. A full queue drops the images with
  a note. No stream frame carries an image without an ID, and image storage
  never blocks the provider event callback.
- **Serving.** A tool image is served by the attachment route with the
  upload headers: the sniffed `Content-Type`, `nosniff`, the service CSP,
  `Cache-Control: no-store` and `inline`. A tool image without a name gets
  `Content-Disposition: inline` with no file name.

### Provider contract additions (`internal/agentapi`)

| Addition | Meaning |
|---|---|
| `Item.Images []Image` (`images`, omitted when empty) | The images a tool item's result returned, in the provider's order. |
| `Image{ID, MIME, Size, Name, SHA256, Data}` | Adapters fill `Data`, `MIME` and `Name` when the provider has one, or `SHA256` alone when the record has only the digest. UAM digests and stores `Data`, sets `ID`, `Size` and the sniffed `MIME`, and clears `Data`. `SHA256` and `Data` never reach a browser. |
| `Item.ImagesNote` (`images_note`, omitted when empty) | Set by UAM when it left images out, and why. Adapters leave it empty. |

### HTTP additions and changes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/sessions/{id}/attachments/{attachment_id}` | – | also serves a tool image by its `images[].id`; 401 signed out; 404 for an unknown Task or image, or another Task's |

A tool item gains `images: [{"id", "mime", "size", "name"?}]` and
`images_note?`, in `SessionDetail.items` (also in the `snapshot` frame), the
`item` frame and `SubagentDetail.items`.

### Browser

The tool row shows its `images` as thumbnails up to 160px high under the
row, visible without opening the disclosure, loaded from
`GET /api/sessions/{id}/attachments/{image id}`: the same thumbnails and
lightbox as a user turn's uploads (`ImageThumbs` in
`web/packages/ui/src/components/Attachments.tsx`), so a click opens the image large with
**Open original**. An image without a name is "Image". `images_note` follows
the thumbnails as a caption. The browser never builds a `blob:` or `data:`
URL for them, fitting cleanly under `img-src 'self' data: https:`. Subagent views do the
same.
