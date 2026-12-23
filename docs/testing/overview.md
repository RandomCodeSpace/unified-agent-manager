---
id: testing/overview
kind: testing
summary: Go unit/race tests, aimock Copilot CLI tests, web unit/DOM tests, and the Playwright browser regression pack.
status: current
topics: [testing, e2e, playwright, aimock, coverage, vitest]
covers:
  - scripts/go-test-split
  - web/e2e/playwright.config.ts
  - web/e2e/harness.ts
  - web/vitest.config.ts
  - web/scripts/coverage-gate.ts
  - Makefile
---

# Testing UAM

## Focused checks

Pick the smallest check that can observe the change. For example, after
building the embedded frontend with `make web`, check that a viewer can
leave without stopping work.

```sh
go test ./internal/web -run '^TestViewerDisconnectMidTurnLeavesProviderRunning$'
```

The Go service tests use provider doubles. See [[contributing/web]] for
browser unit and component tests. For documentation and code citations
use `make check-docs`.

## New-code coverage

Use reports from the same commit and a checkout containing the merge
base. From the repository root, reproduce the changed-line check with

```sh
make cover cover-web
node --experimental-strip-types web/scripts/coverage-gate.ts --diff-base origin/main \
  --go coverage.out --lcov web/coverage/dom/lcov.info --unit-lcov web/coverage/lcov.info
```

The coverage gate reports uncovered
changed lines separately for Go and web. A missing report cannot
demonstrate coverage for that area.

## Real Copilot CLI against a mock model

With Node and `copilot` on PATH, run `pnpm install --frozen-lockfile` in `web/`
and `make test-aimock`. This checks the adapter against the installed CLI
using a disposable home and a local model. It needs no Copilot account.

## Browser regression pack

Playwright drives the built service through Chromium with the same local
model setup. Install Chromium once, then select a case.

```sh
(cd web && pnpm exec playwright install chromium)
make test-ui ARGS='e2e/activity.spec.ts -g Deny'
```

A web bug fix includes a reproducing spec in the same pull request. If
the pack cannot exercise the failure, explain why and cover it at the
closest available layer. See [[testing/e2e-coverage]] for discovery and
the Fusion limitation.

For a failure, inspect the trace, service log and model requests in the
report. From `web/`, run `pnpm exec playwright show-report e2e/playwright-report`.

### Writing a case

Use `web/e2e/harness.ts` for a signed-in page, fresh
Project and model script. Script the response before sending the prompt.
Check the visible outcome using Playwright's waiting assertions. For a
delivery bug, also inspect what the model actually received.

## Built-binary lifecycle

`make test-e2e` checks startup, authentication, survival after the launcher
exits, reuse and shutdown. To check a specific Linux binary, run

```sh
UAM_WEB_TEST_BIN=/absolute/path/to/uam go test ./internal/cli -run '^TestWebServiceOutlivesLauncherTerminal$' -count=1
```

## Environment sensitivities

Tests of unwritable directories can skip as root. Process checks may
require Linux and `/proc`. Check skips before claiming those paths passed.
