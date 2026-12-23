# Documentation

To use UAM, start with the [web guide](guide/index.md). To find one behaviour,
use the [topic index](INDEX.md). The other pages are for contributors.

- [Terminology](../CONTEXT.md) connects browser labels to service concepts.
- [Design](../DESIGN.md) links interface topics to the guide and theme.
- [Web architecture](reference/web-design-notes.md) links service decisions
  to the workflows they affect.
- [Testing](testing/overview.md) and [web development](../web/README.md)
  explain how to check changes.
- [Releasing](contributing/releasing.md) covers the merge queue and publishing.

Find related sections with `./scripts/docs for-file <path>`. After metadata
changes, run `./scripts/docs index --write`. Check links and citations with
`./scripts/docs check`.
