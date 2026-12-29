---
id: testing/overview
kind: testing
summary: Go unit/race tests, aimock Copilot CLI tests, web unit/DOM tests, and the Playwright browser regression pack.
status: current
topics: [testing, e2e, playwright, aimock, coverage, vitest, nightly, fuzzing]
covers:
  - scripts/go-test-split
  - scripts/e2e-repeats
  - scripts/test-e2e-repeats
  - .github/workflows/nightly.yml
  - .github/actions/browser-pack/action.yml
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

## Nightly checks

`.github/workflows/nightly.yml` runs what pull requests and the merge queue
leave out. It only reads and reports: a red run is the report. Start it by hand
from the Actions tab or with `gh workflow run nightly.yml`.

| Job | What it proves |
| --- | --- |
| `browser pack, mixed order` | Each case passes in another order and beside the threads of other cases: Playwright shuffles the pack, and each service starts with six threads that wait, work, ended or are settled (`UAM_E2E_OTHERS`). A case that passes only when repeated fails the run. |
| `upgrade and back` | The last stable release and the last beta make settings, a project, a routine, threads and a worktree. Today's build has all of it and goes on with it. The older release then has all that today's build wrote, and loses no setting and no switch of a routine that it does not know. A release from before `uam.db` refuses that state without a change, also when the upgrade stopped while it moved the old files, and has its own state again in a copy with the original files (`web/e2e/upgrade.spec.ts`). A release does the same before it is published. |
| `fuzz-…` | Five minutes for each fuzz target. A night goes on with the inputs that earlier nights found. The input that failed is an artifact: put it in the package's `testdata/fuzz` and `go test` checks it on every run. |
| `repeated browser cases` | How many browser cases CI had to repeat, by day and by case, in the job's summary. A repeated case leaves its own run green. |

The log and the summary name the order of the pack. Repeat it with

```sh
CI=1 UAM_E2E_OTHERS=1 make test-ui ARGS='--shuffle=<order>'
```

To check a change to the saved state before it is merged, name older binaries:

```sh
UAM_E2E_OLDER=/path/to/uam-v0.24.39 make test-ui ARGS='e2e/upgrade.spec.ts'
```

## Built-binary lifecycle

`make test-e2e` checks startup, authentication, survival after the launcher
exits, reuse and shutdown. To check a specific Linux binary, run

```sh
UAM_WEB_TEST_BIN=/absolute/path/to/uam go test ./internal/cli -run '^TestWebServiceOutlivesLauncherTerminal$' -count=1
```

## Environment sensitivities

Tests of unwritable directories can skip as root. Process checks may
require Linux and `/proc`. Check skips before claiming those paths passed.
