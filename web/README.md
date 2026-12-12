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

The browser presents the work and collects input.
The [[adr/0004-web-interface|Go service]] owns the conversations.

## Build

Use the repository's pinned Node version and pnpm. From the repository root run

```sh
pnpm --dir web install --frozen-lockfile
make web
```

The build checks formatting, lint, unit tests and types, then produces
the embedded assets. Release tags include them. See [[contributing/releasing]].

For focused work, run a file from `web/` with
`node --experimental-strip-types --test packages/ui/tests/theme.test.mjs`
or `pnpm exec vitest run packages/ui/tests/dom/composer.test.tsx`.
See [[testing/overview]] for the service and browser suites.

## Develop without the service

From `web/`, run `pnpm run dev` and append `?mock` to the printed URL.
Use `?mock&perf=2000` to add a long conversation. The mock supplies
scripted events, so check real delivery and reconnect behaviour against
the service.

## Layout

Start with [[design/tokens]] for interaction goals and the live theme,
[[reference/http-api]] for the client and server, and
[[reference/web-design-notes]] for decisions that cross that boundary.
