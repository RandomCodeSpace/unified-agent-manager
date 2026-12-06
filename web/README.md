---
id: contributing/web
kind: contributing
summary: Developing, mocking (?mock), building, linting, and testing the React/Vite SPA under web/.
status: current
topics: [web, vite, react, mock, frontend, contributing]
covers:
  - web/package.json
  - web/vite.config.ts
  - web/packages/ui/src/mock/
---

# UAM web interface

Static React + TypeScript single-page app for `uam web`. The browser is
presentation and input only; the Go service in `internal/web` owns sessions
and provider conversations (see [[adr/0004-web-interface]]).

## Build

```sh
cd web
pnpm install --frozen-lockfile
pnpm run build
```

- `pnpm test` runs the pure unit regressions (`packages/ui/tests/*.test.mjs`) with Node's built-in test runner.
- `pnpm run test:dom` runs the Vitest happy-dom component tests (`packages/ui/tests/dom/`).
- `pnpm run test:e2e` runs the Playwright browser regression pack (`e2e/`, see [[testing/overview#Browser regression pack]]).
- `make cover-web` (from the repo root) merges unit + DOM lcov reports against the 85% coverage gate.
- `pnpm run lint` runs Oxlint (TypeScript, react-hooks, and jsx-a11y rules in `.oxlintrc.json`).
- `pnpm run build` runs prebuild (`lint` + `test`), type-checks (`tsc --noEmit` and `tsc --noEmit -p e2e`), writes the production bundle to `../internal/web/dist` (embedded by the Go binary), and precompresses static assets (`.gz`/`.br` via `scripts/precompress.mjs`).

Node 22.12+ is required (`.node-version` pins the version used for CI and release preparation).
The generated `internal/web/dist` directory is ignored on source branches.
`make build` or `make install` from the repository root builds it before Go.
Release tags include it, so versioned `go install` does not need Node.js.
See [[contributing/releasing]].

## Develop without the service

```sh
pnpm run dev
```

Then open the printed URL with `?mock` appended (for example
`http://localhost:5173/?mock`). `packages/ui/src/mock/` replaces `fetch` and
`EventSource` with an in-browser fake of the service, seeded with a few
projects and tasks in every state, that plays scripted replies. It is loaded
only under `vite dev` and only with `?mock`; the production bundle does not
contain it. `#task=<id>` in the URL opens a task directly.

`?mock&perf=2000` adds Thread `t-perf` with that many items (prompts, tool
calls, diffs, subagents, todos, mermaid). `scripts/perf.mjs` measures Thread
switch, scroll, typing during a stream and long tasks on it against a
production React build that includes the mock (`VITE_UAM_MOCK=1`); its header
has the commands.

## Layout

`web` is the private pnpm workspace root (`pnpm-workspace.yaml`, which also holds the dependency overrides). `packages/ui` is the private `@uam/ui`
package; both development and production resolve its public `UamApp` export
directly from source. No registry publication or separate library build is needed.
`src/main.tsx` mounts that application and loads the development mock only under
`?mock`. The package owns its styles, fonts, providers and viewport setup. Vite
compiles Tailwind from the package source, copies `packages/ui/public` and builds
the sandboxed diagram document into the existing Go asset directory.

- `packages/ui/src/api.ts` — typed mirror of the HTTP/SSE contract ([[reference/http-api]] and [[reference/web-design-notes]]).
- `packages/ui/src/state.ts` — one reducer for server state: projects, sessions, the
  selected session's detail, subagent transcripts (routed by `agent_id`),
  snapshot `seq` gating, service settings, connection status.
- `packages/ui/src/App.tsx` — live event stream (WebSocket `/api/events/socket` via `lib/eventStream.ts` / `useEventStream.ts`, falling back to `EventSource`), the collapsible sidebar
  or narrow drawer, Project filter, navigation (Home / Thread / Settings / Routines), the task lifecycle
  actions and confirmations, the project dialogs.
- `packages/ui/src/components/` — Sidebar (search and brand header, flat task list, project filter, task rows with
  hover "…" and context menus, inline rename, Settled/Archived shelves,
  keyboard navigation), Task (the conversation pane: 44px header with
  inline rename, state chip, the Subagents index, the Changes toggle and the actions
  menu; branch/model/context meter line; scrolling transcript with a "New
  output" button; pinned composer; a resizable Changes panel
  beside it), Transcript (user bubbles, flat assistant turns, markdown
  everywhere, Thinking disclosures, compact expandable tool summaries with copy
  menus, the subagent chips, lists and live set), Subagents (the subagent rows, peek,
  transcript panel and phone sheet, the header index, and the shared
  `SidePanel` with its drag handle), Interactions, Composer (the
  toolbar of model/effort/context/mode pickers plus send, stop, steer and
  queue), Changes (file list and diff), TaskDefaults, Projects (dialogs),
  FolderPicker (the Add project dialog's inline folder browser: breadcrumb,
  listbox, New folder, Use this folder), Settings (service-wide preferences), Login, `taskActions.tsx` (the
  shared Rename/Settle/Reopen/Archive/Delete menu items and their rules)
  Diagram (the `mermaid` card: Diagram / Code toggle, lightbox, fallback note)
  and EChart (the lazy Apache ECharts SVG renderer used by chart cards),
  and shared atoms in `common.tsx` (markdown with lazy code highlighting).
- `packages/ui/src/components/ui/` — the Base UI wrappers (button, menu and context
  menu, dialog, alert dialog, sheet, tooltip, select, segmented control) styled with the
  tokens.
- `packages/ui/src/lib/` — `cn` (clsx + tailwind-merge), clipboard helpers, the
  `useResizable` hook, flat sidebar filtering and lifecycle helpers, folder path and breadcrumb logic (`folders.ts`), `diagram.ts` (the frame
  protocol, queue and theme; see [[architecture/composer-and-media#Diagrams in a sandboxed frame]]) and `highlight.ts` (lowlight
  with the grammars, loaded on demand).
  `echarts.ts` registers the supported chart types and components in a
  separate lazy bundle. Chart options stay JSON data; no model-produced
  functions are evaluated. Tooltips render as SVG text.
- `packages/ui/src/diagram-frame/` — classic IIFE bundle inlined directly into
  `/diagram-frame.html` by the `diagramFrame` plugin in `vite.config.ts` to run Mermaid in an opaque-origin sandbox.
- `packages/ui/src/index.css` — Tailwind v4 entry: the [[design/tokens|DESIGN.md]] tokens as `@theme`
  (colours, type scale, radii, shadows, motion), base styles, and the
  markdown and diff component styles, supporting Light, Dark, and Match system schemes (`theme.js`, `lib/theme.ts`).
- `packages/ui/src/mock/` — development-only fake service (see above).

Fonts are self-hosted from `@fontsource-variable/figtree` and
`@fontsource-variable/jetbrains-mono` (OFL-1.1) and bundled into
`dist/assets`. The bundle runs under a strict CSP (`script-src 'self';
style-src 'self'; font-src 'self'`): no inline scripts, no `<style>`
elements (the app wraps itself in Base UI's `CSPProvider
disableStyleElements`), no inline `style` markup, no external fonts.
Measured values such as the panel width go through CSSOM custom
properties. Mermaid, which needs inline styles, runs only in the sandboxed
frame document, which the service serves with its own policy; the page shows
the result as a `data:` image.

The sidebar renders one flat list of unsettled Threads across Projects (with a collapsible Settled shelf; archived Threads live in Settings → Threads → Archived); each row carries its Project badge dot and state label. Select a Project in the filter to narrow the list or open Edit project / Previous sessions.
