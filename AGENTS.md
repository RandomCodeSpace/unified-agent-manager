# Agent Instructions (Developer Docs & Workflow)

This repository keeps all developer, design, architecture, product, and testing
documentation as structured Markdown connected by `[[wikilinks]]` and indexed by
`./scripts/docs` (dev-only Go tooling in `internal/repodocs`; not shipped in the
`uam` binary).

## 1. Read & query docs before editing

Do not guess behaviour or read entire multi-hundred-line files blindly. Start
with the index or the query CLI:

- Full catalog: [`docs/INDEX.md`](docs/INDEX.md)
- Find docs & cited sections for a file you are changing:
  ```sh
  ./scripts/docs for-file <repo-relative-path>
  ```
- Search sections by concept (BM25 over headings, topics, and prose):
  ```sh
  ./scripts/docs query "<terms>" [--kind design|architecture|guide|reference|adr|testing|contributing|research]
  ```
- Read one exact section (automatically resolves split sections of `DESIGN.md`
  and `docs/reference/web-design-notes.md`):
  ```sh
  ./scripts/docs get <doc-id-or-path> --section "<Heading>"
  ```
- Inspect outgoing `[[wikilinks]]` and incoming backlinks for any doc:
  ```sh
  ./scripts/docs links <doc-id>
  ```
- Build or preview the interactive GitHub Pages docs portal (Mind Map + Force Graph):
  ```sh
  ./scripts/docs site --out _site --serve 127.0.0.1:4173
  ```

### Required reading by area (do not miss)
- **UI look, tokens, layout, components, motion, CSP**: [`DESIGN.md`](DESIGN.md)
  (canonical `@theme` tokens + map) and `docs/design/*.md`
  (`foundations`, `shell-and-navigation`, `transcript`, `composer-and-review`,
  `controls-and-status`, `motion-accessibility-csp`).
- **Web service architecture & design decisions**:
  [`docs/reference/web-design-notes.md`](docs/reference/web-design-notes.md)
  (index) and `docs/architecture/*.md` (`tasks-and-lifecycle`,
  `turns-and-subagents`, `safety-and-workspace`, `composer-and-media`,
  `settings-and-usage`), plus [`docs/adr/`](docs/adr/).
- **User-visible behaviour**: [`docs/guide/index.md`](docs/guide/index.md) and
  `docs/guide/*.md` (keep filenames and cited `##` heading names stable because
  Go/TS code comments cite `docs/guide/<page>.md "Name"`).
- **Terminology, HTTP API, commands, toolkit**: [`CONTEXT.md`](CONTEXT.md),
  [`docs/reference/http-api.md`](docs/reference/http-api.md),
  [`docs/reference/web-commands.md`](docs/reference/web-commands.md),
  [`docs/reference/settings-management.md`](docs/reference/settings-management.md).
- **Testing & releases**: [`docs/testing/overview.md`](docs/testing/overview.md),
  [`web/e2e/COVERAGE.md`](web/e2e/COVERAGE.md), [`web/README.md`](web/README.md),
  [`docs/contributing/releasing.md`](docs/contributing/releasing.md).

## 2. Writing & updating docs (keep the structure)

- **Update the matching topic doc** when behaviour, routes, UI, or architecture
  changes. Keep its `covers:` globs and `topics:` accurate (CI checks that every
  `covers:` pattern resolves to real files).
- **Use `[[wikilinks]]` for cross-references between docs**:
  - `[[doc-id]]` (e.g. `[[design/shell-and-navigation]]`, `[[reference/http-api]]`)
  - `[[doc-id#Section]]` or `[[doc-id#Section|Label]]`
  - `[[#Local Section]]` for same-file section references
  Every `[[wikilink]]` target and section is validated by `./scripts/docs check`.
- **Create new docs only with the scaffold command** (never drop stray `.md`
  files at the repo root or loose directly under `docs/`):
  ```sh
  ./scripts/docs new \
    --kind <design|architecture|guide|reference|adr|testing|contributing|research> \
    --slug <lowercase-slug> \
    --title "<Title>" \
    --summary "<One-line summary>" \
    --topics "topic1,topic2" \
    --covers "internal/web/foo.go,web/e2e/foo.spec.ts"
  ```
- **Keep docs focused**: avoid growing any single file past 900 lines (split by
  subsystem instead). Working scratch notes, plans, or machine-specific logs do
  not belong in the repository.
- **Refresh the index** after adding, removing, or editing frontmatter:
  ```sh
  ./scripts/docs index --write
  ```
- **Embedded user skills** under `internal/web/skills/` are shipped to UAM end
  users at runtime and are intentionally excluded from `./scripts/docs`.

## 3. Verify before finishing

Run `./scripts/docs check` (also part of `make check-docs` and CI `lint`)
whenever you add, edit, or move docs or code-comment doc citations:

```sh
./scripts/docs check
```

## 4. Merging a pull request

Every pull request merges through the merge queue (squash, signed commits).
Do not merge directly, and do not run `gh pr update-branch`.

- **Mark it ready; the queue bot does the rest.** The Auto-queue workflow
  runs as a GitHub App (the queue bot) when CI finishes and every 10 minutes,
  and runs `scripts/queue-pr` for every ready pull request. That covers pull
  requests that change `.github/workflows/` too, and a fix pushed after a
  failed queue run.
- **To queue one now, run `scripts/queue-pr <number>` yourself.** It queues
  only what GitHub reports ready, pins the tested head commit, and is safe to
  run again; exit 3 means checks are still running or a conflict waits.
- **A pull request that failed in the queue waits for a push.** Neither the
  bot nor the script queues it again at the same commit, so a real failure is
  not retried every 10 minutes. Fix and push; for a flaky failure, run
  `scripts/queue-pr <number> --retry`.
- **Queue every green pull request at once.** Touching the same files as a
  queued one is fine: the queue tests each entry on top of the ones ahead of
  it. Hold one back only on a real merge conflict, which `scripts/queue-pr`
  checks for you (exit 3 names the pull request ahead). When that one merges,
  rebase onto `main` (`git rebase --gpg-sign`), push with `--force-with-lease`
  to your own branch, and queue again.
- **Keep a stacked pull request a draft until its base merges.** The bot
  queues ready pull requests oldest first, but nothing stops a branch built on
  another one from merging first and carrying both changes. When the base
  merges, rebase the stacked branch onto `main` and mark it ready.
- **Releases:** patch, minor and major releases are cut by hand
  ([[contributing/releasing]]).
