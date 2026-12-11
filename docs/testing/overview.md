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
  - web/scripts/coverage-gate.mjs
  - Makefile
---

# Testing UAM

UAM now supports the Copilot web/SDK interface. Terminal host, attach, dashboard,
and other-provider suites were removed with those implementations.

## Focused checks

Build the embedded frontend first with `make web`. Then run tests for the
changed packages, for example:

```sh
go test -race ./internal/cli ./internal/daemonruntime ./internal/web ./internal/adapter/copilot ./internal/store
```

The web and Copilot adapter tests use deterministic provider doubles. They do
not send prompts to real models. Each lifecycle test uses disposable config,
runtime directories, and tokens.

Key Makefile & web targets:
- `make test` — Go repository tests (`scripts/go-test-split test`)
- `make test-race` — Go race tests (`scripts/go-test-split race`, matches CI `test-race`)
- `make cover` — Go coverage (`scripts/go-test-split cover coverage.out`, 85% floor)
- `make cover-web` — Node unit + Vitest DOM merged coverage (`web/scripts/coverage-gate.mjs`, 85% floor)
- `make lint` — Go linter (`golangci-lint run ./...`)
- `make check-docs` — developer docs validation (`./scripts/docs check`, run in CI `lint`)
- `make check-web` — verifies `internal/web/dist/index.html` and tagged bundle cleanliness
- `make cpd` — `jscpd` code duplication check (run in CI `web`)
- `pnpm --dir web run test` / `test:dom` / `test:e2e` — Node unit tests, Vitest DOM component tests, and Playwright E2E specs (see [[contributing/web]])

## New-code coverage

`web/scripts/coverage-gate.mjs` has a second mode for one change. With
`--diff-base <rev>` it reads `git diff -U0 <rev>...HEAD` (the lines the branch
adds or modifies since its merge base with `<rev>`; deletions do not count) and
checks, for Go and for Web separately, that the tests ran at least 90% of the
changed lines that are executable. `--min-new-go` and `--min-new-web` change the
two floors. It needs the reports of the commit under test, full git history up
to the merge base, and the repository root as the working directory:

```sh
make cover cover-web   # writes coverage.out and both Web LCOV files
node web/scripts/coverage-gate.mjs --diff-base origin/main \
  --go coverage.out --lcov web/coverage/dom/lcov.info --unit-lcov web/coverage/lcov.info
```

- An area is checked only when its report is passed (`--go`, or `--lcov` /
  `--unit-lcov`). The whole-project 85% floors are checked in this mode only
  when `--min-go`, `--min-web` or `--min-total` is passed.
- Executable lines are the lines inside a Go coverprofile block that holds a
  statement (covered when any block on the line ran) and the `DA:` lines of the
  merged Web LCOV. Changed comments, types and blank lines outside them do not
  count; an area with no executable changed line passes.
- Test files (`*_test.go`, `*.test.ts(x)`, `*.spec.ts`, `web/e2e/`, `tests/`),
  files with a `// Code generated ... DO NOT EDIT.` line, Go files under
  `testdata/`, `vendor/` or a directory that starts with `.` or `_`, and Web
  files outside the Vitest coverage scope (`web/src` and `web/packages/ui/src`
  `.ts`/`.tsx`, without `mock/`) are left out.
- A changed source file in scope that no report mentions counts as fully
  uncovered. Vitest reports every file in its `coverage.include`, tested or
  not, so a Web file is never left out by a complete report. The one exception
  is a Go file that cannot hold a statement in the measured build: a file its
  measured package leaves out (another platform's build tag, or declarations
  only), or a file with no `func` at all.
- A failing area exits non-zero and lists its uncovered changed lines as
  `file:ranges`, at most 25 files an area. The table also goes to `--summary`
  (default `GITHUB_STEP_SUMMARY`).

## Real Copilot CLI against a mock model

```sh
pnpm --dir web install --frozen-lockfile
make test-aimock
```

This runs the Copilot provider against the installed `copilot` CLI with the
model replaced by aimock (`@copilotkit/aimock`, pinned in `web/package.json`),
a local mock of the OpenAI API. Each test gets an empty `HOME` and no GitHub
tokens, so it uses no Copilot account. Without
`UAM_AIMOCK_E2E=1` the tests skip; with it, a missing `copilot`, `node` or
aimock fails them. `UAM_AIMOCK_CLI` overrides the path of aimock's `cli.js`. The suite serves its fixtures through
`internal/adapter/copilot/testdata/aimock-serve.mjs`, not aimock's own CLI:
the Copilot CLI ends each request with a reminder naming the tools behind
tool search, and the script matches a fixture's prompt and tool result past it.

## Browser regression pack

`web/e2e` is a Playwright pack that drives the real app in Chromium: the built
`uam` serving its web interface, the real `copilot` CLI with no GitHub login,
and aimock as the model, through a custom model named `mock`. It uses no Copilot
account, needs no secrets and uses only loopback. CI runs it as `test-ui`: the
whole pack in six shards on `main` and before a release, and only the changed
specs on a pull request and in the merge queue (see
[[contributing/releasing]]); it is one of the jobs the required `ci` check waits for.

**The rule:** a fix for a `uam web` bug lands with the spec that reproduces it,
in the same pull request. When a fix cannot be covered by a spec, the pull
request says why. [[testing/e2e-coverage]] lists what is covered and what is planned.

**Exception, Copilot Fusion:** Fusion routes a turn on GitHub's side, and
aimock serves one model, so the pack cannot produce a Fusion route, phase or
review. A fix to Fusion's display lands with a component test under
`web/packages/ui/tests/dom` and, for what the adapter reads, a Go test in
`internal/adapter/copilot`; its row in `COVERAGE.md` says "not feasible".

```sh
pnpm --dir web exec playwright install chromium  # once
make test-ui                                     # builds bin/uam, runs the pack
make test-ui ARGS='e2e/activity.spec.ts -g Deny'   # one case
```

With a binary already built, `cd web && UAM_E2E_BIN=$PWD/../bin/uam pnpm
exec playwright test -c e2e` runs the pack without rebuilding; add `--workers=1`,
`--repeat-each=10` or `--headed` as needed. A missing or relative
`UAM_E2E_BIN`, or no `copilot` on `PATH`, fails at once. A failed case keeps
its trace and attaches `aimock-journal.json` (the model requests the case's
scripts answered) and the part of `uam.log` it wrote; open the report
with `pnpm --dir web exec playwright show-report e2e/playwright-report`.

Each Playwright worker starts its own aimock (in process) and its own service
(`uam __web`, the process `uam web` starts, so the harness owns it) on free
loopback ports with a fresh `HOME`, config, session and cache directory, signs
in and registers the mock model. Each test gets a fresh Project directory (a
git repository with one commit of `README.md`), so cases are independent and
run in parallel and in any order. Locally there are no retries: a flaky case
fails. CI retries a failed case once, and the report lists a case that passed
on its retry as flaky; fix it rather than lean on the retry.

### Writing a case

Specs are `web/e2e/*.spec.ts`. Import `test`, `expect` and the helpers from
`./harness`; the fixtures are `page` (signed in), `project` (a registered
Project; `project.dir` is its directory, also provided as the `workdir` fixture), `model` (the script) and `uam` (the
service: `url`, `token`, `mock`, `api`). Locate by role, accessible name, label
and text: the UI has no test IDs, and the pack adds none. No fixed waits: use
Playwright's waiting assertions.

```ts
test('the agent says hello', async ({ page, project, model }) => {
  model.reply('say hello', 'Hello from the mock.');
  await startThread(page, project, 'say hello');
  await expect(conversation(page).getByText('Hello from the mock.')).toBeVisible();
});
```

- `model.reply(prompt, text, { latency, chunkSize })` answers a prompt
  containing `prompt`; `latency` (ms per chunk) and `chunkSize` (characters)
  make it stream slowly.
- `model.toolRound(prompt, calls, final)` answers with tool calls, then the
  result of the last call with `final`. It registers the result's script first:
  the prompt is still the last user message when the results come back.
- The CLI ends each request with a `<system_reminder>` user message naming the
  tools behind tool search. The harness matches the prompt and the tool result
  itself and skips that message; use `lastUserText` for the prompt, never the
  last message of a request.
- `model.fail(prompt, status, message)` answers with an upstream error. The CLI
  retries five times: a 429 fails the turn in 5 to 9 s, a 500 in 16 to 20 s.
- `model.title(prompt, title)` answers uam's background title request.
- `model.on(match, response, opts)` takes any aimock match and response.
- `model.served()` and `toolResult(model, callId)` return what the model received.

A script answers only the main agent of a Thread in the test's own directory,
so it cannot answer another test or a background call. Everything else gets
the catch-all reply `aimock background reply` (titles, suggested replies, the
outcome line): never assert it. A main-agent call that no script answered
fails the test, naming its prompt.

To learn a CLI tool's argument shape, read the `tools` of a request in the
attached journal (or `model.served()[0].request.tools` in a draft case). The
CLI's tools include `bash {command, description}`, `create {path, file_text}`,
`edit {path, old_str, new_str}` and `ask_user {question, choices}`; uam's host
tools (`uam_form`, `uam_surface`, ...) are declared in `internal/web`.

## Built-binary lifecycle

```sh
make test-e2e
```

This verifies authenticated startup, survival after the launcher's terminal
closes, sign-in, status, reuse, stop, and rejection of `--no-auth`. To test a
specific binary on Linux:

```sh
UAM_WEB_TEST_BIN=/absolute/path/to/uam go test ./internal/cli -run '^TestWebServiceOutlivesLauncherTerminal$' -count=1
```

The PTY fixture here tests daemon detachment and the token prompt; it does not
implement a UAM terminal harness. Linux distro CI runs the same static binary
and CLI tests. The `/proc` launcher-detachment test is Linux-only.

## Environment sensitivities

- `t.TempDir()` honors the umask; runtime-directory fixtures explicitly set 0700.
- Tests for an unwritable directory skip when running as root.
- Tests that inspect `/proc` skip on platforms without it.

## Keeping tests fast

These patterns caused measurable CI and local slowdowns and are enforced by convention:

- **Avoid per-test disk `fsync` stalls**: `Manager.Start` installs embedded skill files atomically into each test's `t.TempDir()`. `scripts/go-test-split` automatically places `TMPDIR` on an executable `/dev/shm` tmpfs when `TMPDIR` is unset (cutting local `go-test-split race` by ~44% and `cover` by ~39%). Avoid adding unnecessary atomic writes or `fsync`s in test setup paths.
- **Avoid repeated startup work and failing subprocesses**: cache work derived from immutable embedded assets (`embeddedFramePolicy` via `sync.Once`), short-circuit git probes once a directory is known to have `noGit`, and read `git remote get-url origin` once per lookup.
- **No multi-second real sleeps or multi-MiB fixtures under `-race`**: use `testing/synctest` for timer/debounce/stall tests (`internal/adapter/copilot/todos_test.go`, `stall_test.go`), make multi-second timeouts package-level `var`s (such as `titleDeleteTimeout`), and make byte/item retention limits injectable (`sessionItemLimit`, `maxSessionBytes`, `maxHistoryBytes`, `subscriberBytes`, `maxCachedHistoryBytes`) so tests exercise the same eviction logic at KiB scale.
- **Keep Vitest DOM tests fast and balanced**:
  - Prefer mounting the feature component directly (`<ConfigurationSettings>`, `<SettingsView>`, `<RoutinesView>`, `<CopilotAccount>`, `<AddProjectDialog>`) over mounting the entire `<UamApp>` when the test does not exercise the sidebar, URL hash routing, or app-wide banners (whole-app renders cost ~10× component renders; porting those suites plus splitting oversized specs cut summed DOM test time by 301 s / -22% and the longest single file from 107 s to 44.5 s).
  - Keep `<StrictMode>` opt-in (`renderApp(hash, true)`) on targeted shell smoke tests rather than doubling every render and effect across all ~1,000 tests.
  - Keep `userEvent.setup()` at its default `delay: 0` (do **not** pass `delay: null`, which skips the macrotask yield between actions and races with React effects/dialogs).
  - Never rely on an unstubbed `window.open` in happy-dom: `web/packages/ui/tests/dom/setup.ts` stubs `window.open = () => null` so clicks on external links never issue live HTTPS requests.
  - `web/vitest.config.ts` packs `--shard` by `FILE_DURATION_MS` instead of path hashing. If a new DOM spec grows past ~10 s, add its measured duration there (or split it so no single file sets a high wall-clock floor).
- **Parallelize isolated Go tests**: add `t.Parallel()` to new tests in `internal/web` and `internal/adapter/copilot` unless they mutate environment variables (`t.Setenv`), working directory (`t.Chdir`), package-level variables, run `synctest.Test` / `testing.AllocsPerRun`, inspect `/proc` or process-wide FDs/memory, or write and execute temporary binaries (which can trigger `ETXTBSY` under parallel `fork`/`exec`). Adding `t.Parallel()` to isolated tests cut single-process `internal/web -race` from 534 s to 126 s and `scripts/go-test-split race` from 153 s to 61 s.
- **Avoid real wall-clock waits, per-test git init, and always-on CI tracing in `web/e2e`**: test periodic polling cadences with fake timers in `web/packages/ui/tests/dom` plus Go TTL tests rather than sleeping tens of seconds in Chromium, check `web/e2e/COVERAGE.md` before adding overlapping specs, keep `trace: 'on-first-retry'` in CI, and reuse the worker-scoped git template repository from `web/e2e/harness.ts`. Keep E2E worker `HOME` directories under `os.tmpdir()` (`/tmp`), not `/dev/shm`: Copilot CLI treats paths outside `/tmp` differently when expanding `~/` and adds an extra workspace-access permission prompt.
