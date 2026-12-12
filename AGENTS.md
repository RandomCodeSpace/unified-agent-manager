# Working on UAM

Start with the requested outcome. Use the running product, the code that owns
the behaviour and its focused tests to understand what users can do today.
Check the relevant guide or decision for the reason behind it. If they
disagree, investigate before changing either. A bug in the current build
doesn't become a requirement.

Preserve users' work, control over what runs, privacy and compatibility unless
the task explicitly changes them. You can change the layout, component
structure or implementation within that scope. For example, moving Stop is
fine if people can still find it, stop the intended work and tell what remains
running.

## Finding context

Start with [the guide](docs/guide/index.md) for workflows or the
[documentation index](docs/INDEX.md) for a specific topic. Read only the
sections relevant to the change.

```sh
./scripts/docs for-file <repo-relative-path>
./scripts/docs query "<terms>"
./scripts/docs get <doc-id> --section "<heading>"
./scripts/docs links <doc-id>
```

## What belongs where

- Put deterministic rules in types, validation, focused tests, lint or
  formatting. Keep one source for values, routes and schemas.
- Change docs only when a reader would otherwise make a wrong decision or
  miss something important. Explain the outcome, risk, recovery or reason
  once, in the closest existing topic. Layout tweaks and internal refactors
  usually need no prose.
- Keep cited headings stable. Link topics with `[[doc-id#Section]]`. Create a
  new topic with `./scripts/docs new` only if none fits. Keep `covers` and
  `topics` accurate. Leave scratch material outside the repository.
- Refresh the index after metadata changes with `./scripts/docs index --write`
  (also in `make fmt`). Run `./scripts/docs check` after changing docs or
  citations (also in `make lint` and CI). Embedded skills in
  `internal/web/skills/` ship to users and are outside this catalog.

## Merging a pull request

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
