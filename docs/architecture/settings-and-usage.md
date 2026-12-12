---
id: architecture/settings-and-usage
kind: architecture
summary: Scope of settings and the distinction between account usage, estimated cost and limits.
status: current
topics: [architecture, settings, utility-model, usage, credits]
covers:
  - internal/web/settings.go
  - internal/web/titles.go
  - internal/web/utility.go
  - internal/web/usage.go
  - internal/adapter/copilot/quota.go
  - internal/adapter/copilot/token_usage.go
---

# Settings and usage architecture

## Settings

A service setting can affect other connected browsers. A browser
preference stays local. A native configuration file may also affect
Copilot outside UAM. Explain the scope before a change and when it will
take effect. Hiding a model in the picker is a display preference, not
access control. See [[guide/settings]] and [[reference/settings-management]].

## Usage and credits

Account allowance, a Thread's recorded usage and a cost estimate answer
different questions. A failed refresh can leave a stale reading or no
reading at all. Treating either as zero would mislead someone deciding
whether to start work.

Background AI can spend credits outside a foreground turn. Its daily
limit and a Thread's budget apply to different work.
See [[guide/usage-and-budgets]].
