---
id: contributing/releasing
kind: contributing
summary: How release tags, generated web bundles, version scripts, and GoReleaser packaging work, and how to copy the source.
status: current
topics: [releasing, goreleaser, versioning, ci]
covers:
  - .goreleaser.yml
  - .github/workflows/ci.yml
  - .github/workflows/release.yml
  - .github/workflows/check-release.yml
  - scripts/check-release
  - scripts/smoke-binary
  - .github/workflows/auto-queue.yml
  - scripts/queue-pr
  - scripts/ci-changes
  - scripts/ci-proven
  - .github/workflows/nightly-alpha.yml
  - scripts/prepare-release
  - scripts/verify-release-source
  - scripts/next-alpha
  - scripts/test-release-packaging
  - scripts/version
  - scripts/test-version
  - scripts/test-next-alpha
  - internal/cli/source.go
  - internal/sourcebundle/
---

# Release preparation

Source branches track the frontend source and lockfile, not `internal/web/dist`.
Release tags point to a child commit that adds only that generated directory and
`internal/sourcebundle/bundle.tar.gz`, the source parent's tree that
`uam source` writes out.
This lets a versioned Go install embed the UI and its source without running
pnpm or a generator.
Do not merge the generated child back into a source branch.

Use the Node version in `web/.node-version` and the Go toolchain in `go.mod`.
Commit and review the source first, then prepare a local tag:

```sh
scripts/prepare-release v0.8.0-beta.1 <approved-source-sha>
git show --stat v0.8.0-beta.1
git diff v0.8.0-beta.1^ v0.8.0-beta.1
```

The script builds the committed `SOURCE_REF` (or committed `HEAD` when omitted),
not uncommitted edits. Any dirty files in the caller's worktree stay untouched.
It creates a disposable detached worktree, installs locked frontend
dependencies, typechecks/builds the UI, checks the embedded index and assets,
builds Go, and creates an annotated tag. It preserves the source branch and
refuses to replace an existing tag. It never pushes. The child commit's only
changes must be regular files added under `internal/web/dist`, plus the source
bundle, whose contents must match the source parent's tree exactly.

Versions are `vMAJOR.MINOR.PATCH`, `vMAJOR.MINOR.PATCH-alpha.N` or
`vMAJOR.MINOR.PATCH-beta.N`. Stable preparation
fetches `origin/main` and requires the source parent to be an ancestor of it.
An alpha or beta may use an approved unmerged source commit. All release kinds keep the
same quality, coverage, security and release-configuration gates. Preparation is
a packaging check, not evidence that those gates passed. Review the source, child
commit and local tag before publication.

The release workflow repeats the source-parent/child checks, rebuilds the UI
with the pinned Node version, and refuses a bundle that differs from the tag,
including extra ignored files. `make check-web` checks existing build output
without rebuilding it.
GoReleaser builds the UI for local snapshots; CI snapshots embed the bundle that
CI built. For releases it checks and embeds the tagged bundle already
rebuilt and verified by the release verify job; the publishing job does not need
Node.js or another UI build.
Only the tag is pushed for the generated child; source PRs carry no bundle.

After publication, install a specific release without Node.js:

```sh
go install github.com/RandomCodeSpace/unified-agent-manager/cmd/uam@v0.8.0-beta.1
```

The version above is an example until published. `@beta` is not an alias created
by this workflow. Use the exact beta tag. For a source checkout use `make build`
or `make install`; `make web` followed by Go commands also works. A source-only
binary's help and version commands work, while `uam web` explains that the UI must be
built. `internal/web/dist.placeholder` makes that source-only compilation
intentional without tracking a fake UI; `internal/sourcebundle/bundle.placeholder`
does the same for the source archive, and `uam source` then explains that the
build has no source. `make build` and `make install` run `scripts/source-bundle`,
which archives the working tree as Git sees it, ignored files left out.

The version a source build embeds comes from `scripts/version`: the newest
release tag whose source parent is an ancestor of the checkout, with the
commits since that parent and the abbreviated hash, as
`v0.19.10-16-gfbcd6384` (plus `-dirty` for uncommitted changes). Plain
`git describe` cannot see those tags from `main` because release commits are
never merged back. A checkout of a tagged release commit prints the tag
alone; `VERSION=... make build` overrides the script. `scripts/test-version`
checks it in a disposable repository.

Run `scripts/test-release-packaging` on a committed source checkout to check the
contract in a disposable repository. It exercises source-only behavior,
alpha preparation, beta verification, version syntax, source isolation, stable ancestry, duplicate-tag refusal, a real
versioned Go install from a local module proxy, and rejection of source edits
in a generated child. It does not publish tags or contact a provider.

CI (`.github/workflows/ci.yml`) is one workflow for pull requests, the merge
queue, pushes to `main`, manual runs and release fallbacks. A newer push to the
same pull request cancels the older run; queue, main, manual and release runs
keep separate concurrency groups.

Pull requests and the merge queue run only what a change can affect. The first
job, `changes`, runs `scripts/ci-changes` on the diff from the base (the pull
request's base, or for the queue the `main` the group builds on, so a batch is
tested as its union) and prints which jobs are needed (`scripts/test-ci-changes`
checks its rules):

| Change | Jobs, besides `checks` (lint, govulncheck, gosec, the docs check and, on a pull request, the dependency review; for a Go or web change also jscpd, for a web change oxfmt, oxlint and the types) |
| --- | --- |
| Docs only (`docs/`, root `*.md`) | none |
| Go (`cmd/`, `internal/`, `*.go`) | `test-race` and `coverage` on the changed packages and every package importing them; `test-aimock` when `internal/adapter/copilot` is among them. `test-ui`, the whole pack, when a package that is part of `uam` changed (its tests aside). `distros` when `internal/cli`, `cmd/uam` or what starts the service changed. `windows-script`, on Windows with PowerShell 5.1, when a `.ps1` file in `internal/web/computer/` changed. A file outside every package but the root one (a deleted package) runs everything |
| Web (`web/`) | four `web-tests` shards (unit tests on the first; `vitest related` on the changed files, every DOM test when `web/vitest.config.ts` or the DOM test setup changed); `test-ui`, which runs on the built bundle: the whole pack when the UI source (the mock UI aside), an e2e helper, the harness or the Playwright config changed, else the changed `web/e2e/*.spec.ts` |
| A file that a test of the other side reads (listed in `scripts/ci-changes`) | also that test |
| Release tooling (`.goreleaser.yml`, `internal/version/`, the release and version scripts in `scripts/`, `scripts/smoke-binary`, `scripts/check-release`) | adds `snapshot` |
| `scripts/queue-pr`, `scripts/update-model-prices.py` (CI never runs them) | none |
| CI, `Makefile`, `scripts/ci-changes`, `scripts/ci-proven`, their tests, `scripts/go-test-split`, `scripts/docs`, any other script, `go.mod`, `go.sum`, `.gitignore`, `web/package.json`, the lockfile, `web/pnpm-workspace.yaml`, `web/vite.config.ts`, the Node version, the scripts in `web/scripts/` that CI runs, any other path, or a path with a character outside `A-Za-z0-9._/@+-` or a part starting with `-` | everything (`full`) |

On those events `quality-gate` requires at least 90% of the new Go and web lines
covered (`coverage-gate.ts --diff-base`). A manual run and a release fallback run
everything: four `web-tests` and six `test-ui` shards, the whole-tree `coverage`,
`quality-gate` with the 90% complete-code floors for Go, Web and combined, the
distro matrix and the snapshot. So does a push to `main`, less what is proven for
the same commit (see below), and it saves the Go caches. A failed `main` run is
fixed with a follow-up pull request.

A merge-queue run first checks whether its commit has exactly the files the
pull request's own CI run tested: that run uploads the tree hash it tested
(artifact `tested-tree`), and the queue's `changes` job compares it with the
queue commit's tree, provided the newest CI run for the pull request's head
passed. When they match (nothing merged ahead of it since), every other job is
skipped and `ci` passes on the pull request's result. Otherwise, or when any
lookup fails, the queue runs as above.

`main` gets the very commit that the queue tested, so it does not repeat those
tests. The artifact `tested-tree` also holds what the run tested (`scope`, the
output of `scripts/ci-changes`); a queue run that reuses the pull request's result
hands that artifact on. On a push to `main`, `scripts/ci-proven` leaves out the
browser pack when the earlier run had all of it, `test-aimock` when it ran, and
from `test-race` the packages that it covered. `windows-script` never runs again there:
the earlier run had it, or the script did not change. All the rest runs: coverage and
component tests for the floors of the whole project, the checks,
the distros and the snapshot. Together the two runs are a
complete run of the commit, and a release accepts it. When a lookup fails, or a
Go cache of this week does not exist yet, `main` runs that part completely. For a
complete run in one piece, start CI by hand.

For any change that needs it, `changes` also builds the web bundle once; every Go
job, the browser pack and the snapshot embed that artifact. `checks` type-checks it.
`distros` builds the static `uam` and CLI test binary and runs them on
each distro; each `test-ui` shard builds its own `uam` while it installs the
browser. The shards of `test-ui` and `web-tests` take about the same time, by the
times in `web/e2e/times.json` and `web/packages/ui/tests/dom/times.json`; when they
end far apart, `web/scripts/ci-times.ts` writes both anew from the logs of complete
runs. `test-race` runs the race detector, in one job for `internal/web` and one for
all other packages, and `coverage` the uninstrumented tests with the report, in
parallel. `test-aimock` runs the real Copilot CLI, at the version that `.github/copilot-cli` pins,
against aimock, a local mock model, with no sign-in or secrets, and `test-ui` drives
the web interface in Chromium against the same CLI and mock (see
[[testing/overview]]). A browser case that fails and then passes when repeated
leaves its shard green; the job summary and a warning name it, and
[[testing/overview#Nightly checks]] counts it. The snapshot job cross-builds and
checks the release archives, starts the amd64 binary and rehearses the release
scripts (`scripts/test-release-packaging`, `scripts/test-version`, the Cosign
contract and `goreleaser check`).

A release tag does not rerun CI when its source commit already has a passing
full CI run (a `push` to `main`, which completes the queue's run, or a manual
run). If one unsteady test failed on `main`, choose **Re-run failed jobs** before
the release: a pass there counts. The release verify job checks the tag and
ancestry, validates the GoReleaser configuration, rebuilds and compares the tagged
bundle, and runs govulncheck. A source commit without one (a run still going, or
an unmerged alpha or beta source) runs the whole CI first.

At the same time `upgrade.yml` moves the state of the last stable release and of the
last beta to the tag, and checks the way back ([[testing/overview#Nightly checks]]). When it fails,
nothing is published: an owner could not go to this version, or not back.

After it published, the release workflow calls `check-release.yml`. On an amd64
and on an arm64 runner, `scripts/check-release` downloads the archive, checks its
signature and checksum with the commands of the README, and starts the binary
once: its version, the web service, a signed-in request and a stop. A red check
means that users have a broken download: publish a fixed version. To check an
older release again, run `gh workflow run check-release.yml -f tag=v0.24.39`, or
`scripts/check-release v0.24.39` on a machine with `cosign`.

`main` requires three checks: the `ci` job of `ci.yml`, CodeQL and Socket
Security. The last two are not workflows in this repository: CodeQL runs from
GitHub's default code scanning setup and Socket Security is a GitHub App. The
`ci` job needs every other job of its workflow and fails when one failed or was
cancelled, or was skipped although the `changes` outputs say it was needed, so
a failed dependency cannot hide behind a skipped downstream job. The other jobs
cannot be required by name, because most changes skip some of them. Coverage
thresholds are floors, not a guarantee that the percentage can never decrease.

## Merging

Pull requests reach `main` only through the merge queue. The Auto-queue
workflow (`.github/workflows/auto-queue.yml`) runs when CI finishes and every 10
minutes, and runs `scripts/queue-pr` for every open, ready, same-repository pull
request of the owner and of Dependabot, oldest first, always with `main`'s copy of the script. It acts as a GitHub App (the
queue bot, secrets `QUEUE_APP_CLIENT_ID` and `QUEUE_APP_PRIVATE_KEY`) because
anything done with the built-in `GITHUB_TOKEN` cannot start other workflows:
auto-merge enabled with it never queued a pull request. The script queues only a pull
request GitHub reports ready to merge, pins the head commit that was tested,
and is safe to run again. It holds a pull request back only when it would
conflict with one ahead in the queue; touching the same files is fine, because
the queue tests each entry on top of the ones ahead. It exits 0 when queued, 3
while checks still run or a conflict waits, and 1 when the pull request cannot
be queued. A pull request the queue removed for failed checks is not queued again
until it gets a new push, so the sweep cannot retry the same failure every 10
minutes; `--retry` queues it again on purpose, for a flaky failure.

## Nightly alpha

`.github/workflows/nightly-alpha.yml` runs daily at 02:37 UTC. It takes the
newest `main` commit whose CI `push` run passed (the full suite) and publishes
`vX.Y.(Z+1)-alpha.YYYYMMDDHHMM`: the next patch after the highest stable tag,
stamped with the UTC date and minute, so a run on demand after the nightly one
gets its own version. `scripts/next-alpha` picks the version
(`scripts/test-next-alpha` tests it); it skips when the newest stable release's
source or the `Source:` of the newest alpha or beta already contains that commit. The
workflow checks out the source, so Node, pnpm and Go come from the commit it releases, runs
`scripts/prepare-release`, pushes only the tag and calls `release.yml` with it,
which verifies and publishes as for a pushed tag. The workflow runs only from
`main`.

A called release is stricter than a pushed tag: it must be called from `main`,
the tag must be an alpha, its source must be an ancestor of `main`, and the
source must have a passing CI `push` run on `main`. It never falls back to
running CI.

If the release fails after the tag was pushed, run **Nightly alpha** again:
when the newest alpha tag has no GitHub release, it publishes that tag instead
of cutting a new one. A tag that cannot be published is left for the owner to
delete.

An alpha is a GitHub prerelease (`prerelease: auto`), never "Latest", and
`go install ...@latest` keeps resolving to the newest stable tag. Its notes list
the changes since the newest release tag of any kind. The notes of a beta pass over
the alphas, and those of a stable release start from the last stable one. Its `SHA256SUMS`
certificate names `release.yml@refs/heads/main`, not a tag.

To run it now, start **Nightly alpha** from the Actions tab (or
`gh workflow run nightly-alpha.yml`); it does nothing when there is no new
commit. Stable releases stay manual: the owner prepares and pushes the tag as
above.

## Copy the source

Each binary built with `make build`, `make install` or `go install` from a
release tag carries the source tree it was built from, including the
frontend. `uam source` writes that tree into a new or empty directory:

```sh
uam source --module gitlab.com/your-group/uam ./uam
```

`--module` moves the copy to another Go module path. Every text file then
names the new path in place of the original: `go.mod`, Go imports, the
Makefile, release settings and repository links. Without `--module` the copy
is unchanged. The copy has no Git history; run `git init` in it to start one.
A binary built with plain `go build` from a source checkout has no archive
and says so.
