# Documentation

All developer, design, architecture, user-guide, and testing docs are catalogued
in the generated **[Documentation Index](INDEX.md)**, linked with
`[[wikilinks]]`, and queryable via `./scripts/docs` (see [`AGENTS.md`](../AGENTS.md)).

## What is where

| For | Read |
|---|---|
| Full catalog of every doc, wikilink, line count, summary, and topic | [Documentation Index](INDEX.md) |
| How the interface looks and behaves (tokens + split specs) | [`DESIGN.md`](../DESIGN.md) and [`design/`](design/) |
| Why the web interface is built the way it is | [ADR 0004](adr/0004-web-interface.md), [web design notes](reference/web-design-notes.md), and [`architecture/`](architecture/) |
| Using UAM in the browser | the [web guide](guide/index.md): one page per topic under [`guide/`](guide/) |
| Core domain terminology | [`CONTEXT.md`](../CONTEXT.md) |
| The commands a Thread accepts | [web command reference](reference/web-commands.md) |
| Agents, skills, hooks and instructions | [settings management](reference/settings-management.md) |
| The routes and payloads of the service | [HTTP API reference](reference/http-api.md) |
| Building and testing | [testing overview](testing/overview.md), [`web/README.md`](../web/README.md), the [browser regression pack's coverage](../web/e2e/COVERAGE.md) |
| Cutting a release | [release preparation](contributing/releasing.md) |

## Where new documentation goes

Use `./scripts/docs new --kind <kind> --slug <slug> --title "..." --summary "..."`
so every new doc lands in its `docs/<kind>/` folder with valid YAML frontmatter
and updates [`INDEX.md`](INDEX.md). Use `[[doc-id]]` / `[[doc-id#Section]]`
wikilinks for cross-references between docs:

- **What a user sees or does**: the guide page under `docs/guide/`, as a
  `## Name` section. Code comments cite a section as
  `docs/guide/<page>.md "Name"`, so keep cited section names stable.
- **UI look, layout, tokens, or component behaviour**: tokens in `DESIGN.md`,
  component/system prose in the matching topic doc under `docs/design/`.
- **Why a web subsystem is built the way it is**: the matching domain doc under
  `docs/architecture/` (indexed by `reference/web-design-notes.md`). A decision
  that replaces an earlier one: a new numbered record in `docs/adr/`.
- **Reference specs**: under `docs/reference/` (`http-api.md`, `web-commands.md`,
  `settings-management.md`).
- **Testing & contributing**: under `docs/testing/` and `docs/contributing/`.
- **Working material** (plans, review notes, probe notes, scan results, anything
  about a particular machine) does not belong in this repository.

Validate changes with `./scripts/docs check` (or `make check-docs`). Build or
locally preview the GitHub Pages portal (Mind Map + Force Graph) with
`./scripts/docs site --out _site --serve 127.0.0.1:4173` (or `make docs-site`).
