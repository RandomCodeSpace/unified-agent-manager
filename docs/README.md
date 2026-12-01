# Documentation

## What is where

| For | Read |
|---|---|
| Using UAM in the browser | the [web guide](web.md): one page per topic under [`guide/`](guide/) |
| The commands a Thread accepts | [web command reference](web-commands.md) |
| Agents, skills, hooks and instructions | [settings management](settings-management.md) |
| The routes and payloads of the service | [HTTP API reference](reference/http-api.md) |
| Why the web interface is built the way it is | [ADR 0004](adr/0004-web-interface.md) and the [web design notes](reference/web-design-notes.md) |
| How the interface looks and behaves | [`DESIGN.md`](../DESIGN.md) |
| Building and testing | [testing](testing.md), [`web/README.md`](../web/README.md), the [browser regression pack's coverage](../web/e2e/COVERAGE.md) |
| Cutting a release | [release preparation](releasing.md) |

## Where new documentation goes

- What a user sees or does: the guide page for that topic, as a `## Name` section. Code comments
  cite a section as `docs/guide/<page>.md "Name"`, so keep a section's name when its text changes.
- A command: `web-commands.md`. A route or payload: `reference/http-api.md`.
- Why something is built the way it is: `reference/web-design-notes.md`. A decision that replaces
  an earlier one: a new numbered record in `adr/`.
- The look and behaviour of the interface: `DESIGN.md`.
- Working material (plans, review notes, probe notes, scan results, anything about a particular
  machine) does not belong in this repository.
