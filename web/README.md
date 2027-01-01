---
id: contributing/web
kind: contributing
summary: Developing, mocking (?mock), building, linting, and testing the React/Vite SPA under web/.
status: current
topics: [web, vite, react, mock, frontend, contributing]
covers:
  - web/package.json
  - web/scripts/dev.ts
  - web/vite.config.ts
  - web/packages/ui/src/mock/
  - web/scripts/screenshots.ts
---

# UAM web interface

The browser presents the work and collects input.
The [[adr/0004-web-interface|Go service]] owns the conversations.

## Build

Use the repository's pinned Node version and pnpm. From the repository root run

```sh
(cd web && pnpm install --frozen-lockfile)
make web
```

The build checks formatting, lint, unit tests and types, then produces
the embedded assets. Release tags include them. See [[contributing/releasing]].

For focused work, run a file from `web/` with
`node --experimental-strip-types --test packages/ui/tests/theme.test.ts`
or `pnpm exec vitest run packages/ui/tests/dom/composer.test.tsx`.
See [[testing/overview]] for the service and browser suites.

## Develop with the Go service

From the repository root, run `make dev`. Open the local URL it prints.
For the access token, read the file named in the terminal. Use this URL
so the browser keeps the sign-in for this worktree separate.

Vite updates the page when you save a component or a style. When you save
Go code, the service rebuilds and restarts when idle. The browser reconnects.
If a rebuild fails, the running service stays available. Fix the error and
save again.

Press Ctrl+C to stop both processes. Each worktree keeps its settings,
threads and sign-in under `~/.local/share/uam-dev/`. Copilot starts signed
out on the first run. The service can still change files in projects you
open. Use a disposable project to test changes that can lose work.

## Develop without the service

From `web/`, run `pnpm run dev` and append `?mock` to the printed URL.
Use `?mock&perf=2000` to add a long conversation. The mock supplies
scripted events, so check real delivery and reconnect behaviour against
the service.

## Make the README's pictures again

After a visible change, make the three pictures in `docs/assets/screenshots`
again. The script starts the mock itself and needs no service and no Copilot.
From the repository root run

```sh
cd web
pnpm exec playwright install chromium   # once
pnpm run screenshots
```

Look at each picture before you commit it. The mock holds only made-up
projects and paths.

## Layout

Start with [[design/tokens]] for interface topics and the theme,
[[reference/http-api]] for the client and server, and
[[reference/web-design-notes]] for the related workflows.

Each Settings page is a module of `packages/ui/src/components/settings/`:
its rows, and the words with which **Find a setting** finds them. A new
setting changes its page only. `parts.tsx` has the shared rows.

`Changes.tsx` shows the whole of Changes. Its parts are in
`components/changes/`: `use*.ts` have the state, `revert.tsx` has what can
lose work, and `fileView.tsx`, `rows.tsx` and `hunk.tsx` draw a diff.
