---
id: testing/e2e-coverage
kind: testing
summary: Finding browser regression cases and recognising what the mock model cannot exercise.
status: current
topics: [testing, e2e, coverage, playwright]
covers:
  - web/e2e/*.spec.ts
  - web/packages/ui/tests/dom/
---

# Browser regression coverage

List the cases Playwright discovers in this checkout from the repository
root after installing the [[contributing/web#Build|web dependencies]].

```sh
pnpm --dir web exec playwright test -c e2e --list
pnpm --dir web exec playwright test -c e2e --list -g 'Stop'
```

Read the assertions in the matching spec to see what it verifies. Listing
a case gives no evidence that it passed. See
[[testing/overview#Browser regression pack]] to run it.

The pack drives Chromium against the service and Copilot CLI with a
local model. It cannot reproduce GitHub's routing between Fusion models.
For those cases, check the adapter tests and the
component tests in `web/packages/ui/tests/dom/`.
