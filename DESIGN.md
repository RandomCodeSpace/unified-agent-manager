---
version: 8
name: uam-web-workbench
description: Design system for `uam web`, the browser workbench for running coding agents. A dense, calm, borderless tool used for hours at a time, on a laptop over SSH and at 420px on a phone. One neutral near-white canvas with a pure-black dark scheme on the same tokens, one ink ladder for every piece of chrome, elevation instead of drawn borders (surfaces float on soft ink shadows, seams fade out at their ends), a single blue accent for motion, colour only for state and identity labels (Project and subagent names in their tone), and one warm "needs you" colour (orange) that is the only thing allowed to shout. Figtree everywhere in the app; JetBrains Mono only for code in the conversation (code blocks, inline code, tool rows, commands in requests) and diffs. No serif, no gradients but the fades at seams and scroll edges; the only pills are the activity and tool rows. Everything is a row or a column of text; surfaces step by one shade and one shadow level, never by borders inside borders. Built with Tailwind v4 (this file's tokens are the `@theme`) and Base UI primitives (menus, context menus, dialogs, tooltips, selects) under a strict CSP.

colors:
  rail: "#edebe6"
  canvas: "#f3f1ec"
  surface: "#edebe6"
  raised: "#ffffff"
  sunken: "#e9e6e0"
  bubble-user: "#e9e6e0"
  ink: "#1f1e1c"
  body: "#3b3a38"
  muted: "#535250"
  faint: "#6d6c69"
  hairline: "#d9d7d2"
  hairline-strong: "#bfbdb9"
  primary: "#1f1e1c"
  on-primary: "#ffffff"
  accent: "#3a4fd1"
  on-accent: "#ffffff"
  accent-wash: "#e4ebfe"
  focus: "#3a4fd1"
  selection: "#dad6cd"
  attention: "#8d2e1a"
  attention-wash: "#ffe4de"
  success: "#445941"
  success-wash: "#def2db"
  warning: "#6f4a03"
  warning-wash: "#ffe7c7"
  error: "#912727"
  error-wash: "#ffe4e1"
  info: "#1f1e1c"
  info-wash: "#e9e6e0"
  code-bg: "#edebe6"
  diff-add-bg: "#def2db"
  diff-add-text: "#2e402c"
  diff-del-bg: "#ffe4e1"
  diff-del-text: "#6d1216"
  backdrop: "rgba(17, 17, 17, 0.35)"
  scrim: "rgba(10, 10, 10, 0.8)"
  tint-hover: "#e6e3dc"
  tint-selected: "#e2dfd8"
  tint-well: "#f8f7f4"
  float: "#ffffff"
  fill-hover: "rgba(118, 118, 128, 0.08)"
  fill: "rgba(118, 118, 128, 0.12)"
  fill-strong: "rgba(118, 118, 128, 0.18)"
  fill-press: "rgba(118, 118, 128, 0.26)"
  accent-fill: "#3a4fd1"
  accent-fill-hover: "#4458d6"
  accent-fill-press: "#3245ac"
  on-accent-fill: "#ffffff"
  accent-tint: "rgba(2, 101, 192, 0.1)"
  accent-tint-hover: "rgba(2, 101, 192, 0.16)"
  accent-tint-press: "rgba(2, 101, 192, 0.22)"
  error-tint: "rgba(196, 38, 45, 0.1)"
  error-tint-hover: "rgba(196, 38, 45, 0.16)"
  error-tint-press: "rgba(196, 38, 45, 0.22)"
  warning-tint: "rgba(214, 158, 0, 0.14)"
  track: "#878683"
  badge-red: "#b42d2d"
  badge-orange: "#9f480d"
  badge-amber: "#7f5b00"
  badge-lime: "#46680f"
  badge-green: "#206f3b"
  badge-teal: "#0f6d63"
  badge-cyan: "#0c677e"
  badge-blue: "#3a4fd1"
  badge-violet: "#674cba"
  badge-pink: "#a63274"

typography:
  display-md:
    fontFamily: "'Figtree Variable', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.2px
  display-sm:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 17px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.1px
  title:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: 0
  ui:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0
  ui-regular:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0
  chat-body:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: 0
  chat-strong:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.7
    letterSpacing: 0
  caption:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0
  eyebrow:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 11px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: 0.66px
    textTransform: uppercase
  code:
    fontFamily: "'JetBrains Mono Variable', ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: 0
  code-sm:
    fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  keycap:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1
    letterSpacing: 0
  meta:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 11px
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: 0
  badge:
    fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace"
    fontSize: 8px
    fontWeight: 600
    lineHeight: 1
    letterSpacing: 0

rounded:
  none: 0px
  xs: 6px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px

spacing:
  "2": 2px
  "4": 4px
  "6": 6px
  "8": 8px
  "12": 12px
  "16": 16px
  "20": 20px
  "24": 24px
  "32": 32px
  "48": 48px

motion:
  fast: 100ms
  base: 160ms
  slow: 240ms
  easing: "cubic-bezier(0.2, 0, 0, 1)"
  spring: "a damped linear() spring at 160ms / 240ms where the browser has linear(); the easing above at 100ms / 160ms elsewhere"
  spin: 1s

layout:
  sidebar-width: 384px
  sidebar-rail-width: 48px
  drawer-width: 300px
  header-height: 44px
  chat-gutter: 24px
  chat-gutter-phone: 12px
  panel-default-width: 440px
  panel-min-width: 320px
  panel-max-width: "min(880px, main pane − 480px)"
  bp-phone: 481px
  bp-sidebar-collapse: 960px
  bp-panels-inline: 1280px
  bp-wide: 1800px

components:
  shell:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.body}"
    typography: "{typography.ui-regular}"
  sidebar:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.body}"
    typography: "{typography.ui-regular}"
    width: "{layout.sidebar-width}"
    padding: "0 8px"
  sidebar-header:
    height: "{layout.header-height}"
    typography: "{typography.title}"
    textColor: "{colors.ink}"
  project-badge:
    textColor: "{colors.on-primary}"
    fontSize: 8px
    fontFamily: "{typography.code.fontFamily}"
    fontWeight: 600
    rounded: "{rounded.xs}"
    size: 16px
  command-palette:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.md}"
    maxWidth: 560px
    rowHeight: 44px
    shadow: "{shadows.modal}"
  segmented-control:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.muted}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "1px"
    height: 24px
    shadow: "{shadows.well}"
  segmented-control-thumb:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xs}"
    shadow: "{shadows.raised}"
  switch:
    backgroundColor: "{colors.faint}"
    checkedColor: "{colors.accent}"
    thumbColor: "{colors.raised}"
    rounded: "{rounded.sm}"
    size: "32px × 18px"
    shadow: "{shadows.well}"
  task-row:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.body}"
    fontSize: 12px
    rounded: "{rounded.md}"
    padding: "0 10px"
    minHeight: 46px
  task-row-selected:
    backgroundColor: "{colors.tint-selected}"
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
  task-row-meta:
    typography: "{typography.meta}"
    textColor: "{colors.muted}"
  shelf-header:
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    height: 28px
  main-header:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    height: "{layout.header-height}"
    padding: "0 12px 0 14px"
  main-header-meta:
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    height: 28px
  transcript:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.body}"
    typography: "{typography.chat-body}"
    padding: "24px {layout.chat-gutter}"
  bubble-user:
    backgroundColor: "{colors.bubble-user}"
    textColor: "{colors.ink}"
    typography: "{typography.chat-body}"
    rounded: "{rounded.lg}"
    padding: "6px 14px"
    maxWidth: "min(88%, 720px)"
  message-assistant:
    backgroundColor: transparent
    textColor: "{colors.body}"
    typography: "{typography.chat-body}"
    padding: "0"
  thinking-row:
    textColor: "{colors.muted}"
    typography: "{typography.ui-regular}"
    height: 24px
  thinking-body:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.muted}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  ledger-row:
    textColor: "{colors.muted}"
    typography: "{typography.code-sm}"
    height: 24px
    padding: "0 32px 0 4px"
  turn-line:
    backgroundColor: transparent
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: 24px
  activity-panel-row:
    textColor: "{colors.muted}"
    typography: "{typography.code-sm}"
    rounded: "{rounded.sm}"
    padding: "0 32px 0 8px"
    height: 28px
  activity-row:
    backgroundColor: "{colors.tint-well}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: "0 12px 0 8px"
    height: 24px
  subagent-card:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.md}"
    shadow: "{shadows.raised}"
  subagent-row:
    textColor: "{colors.body}"
    typography: "{typography.caption}"
    padding: "2px 6px 2px 8px"
    height: 28px
  question-block:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.body}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.md}"
    padding: "12px 14px"
    shadow: "{shadows.raised}"
  interaction-card:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.ui-regular}"
    accentColor: "{colors.attention}"
    rounded: "{rounded.lg}"
    padding: "12px 16px"
    shadow: "{shadows.float}"
  composer:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.chat-body}"
    rounded: "{rounded.lg}"
    padding: "12px 14px 8px"
    minHeight: 96px
    shadow: "{shadows.float}"
    focusShadow: "{shadows.float}"
  composer-picker:
    backgroundColor: transparent
    textColor: "{colors.body}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: 28px
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
  button-secondary:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
  button-ghost:
    backgroundColor: transparent
    textColor: "{colors.body}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: 32px
  button-danger:
    backgroundColor: transparent
    textColor: "{colors.error}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
  button-icon:
    backgroundColor: transparent
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    size: 28px
  text-input:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: 36px
    shadow: "{shadows.well}"
    focusShadow: "{shadows.well}"
  chip:
    backgroundColor: transparent
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: 20px
  chip-attention:
    backgroundColor: "{colors.attention-wash}"
    textColor: "{colors.attention}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: 20px
  code-block:
    backgroundColor: "{colors.code-bg}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
    shadow: "{shadows.well}"
  code-inline:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.xs}"
    padding: "1px 4px"
  side-panel:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.body}"
    typography: "{typography.ui-regular}"
    width: "{layout.panel-default-width}"
  panel-handle:
    width: 8px
    lineColor: "{colors.hairline-strong}, fading at both ends"
    activeColor: "{colors.accent}"
  diff-line-add:
    backgroundColor: "{colors.diff-add-bg}"
    textColor: "{colors.diff-add-text}"
    typography: "{typography.code-sm}"
  diff-line-del:
    backgroundColor: "{colors.diff-del-bg}"
    textColor: "{colors.diff-del-text}"
    typography: "{typography.code-sm}"
  menu:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.md}"
    padding: "4px"
    shadow: "{shadows.float}"
  menu-item:
    typography: "{typography.ui-regular}"
    rounded: "{rounded.sm}"
    padding: "4px 8px"
    height: 30px
  tooltip:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-primary}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "4px 8px"
  dialog:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.body}"
    typography: "{typography.ui-regular}"
    rounded: "{rounded.lg}"
    padding: "20px"
    maxWidth: 440px
    maxWidthBrowsing: 560px
    shadow: "{shadows.modal}"
  settings-card:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.lg}"
    padding: "20px"
    shadow: "{shadows.raised}"
  skeleton:
    backgroundColor: "{colors.sunken}"
    rounded: "{rounded.sm}"
    height: 16px
  folder-picker-well:
    backgroundColor: "{colors.canvas}"
    rounded: "{rounded.sm}"
    height: "min(320px, 40dvh)"
    heightPhone: 55dvh
  folder-picker-row:
    textColor: "{colors.body}"
    typography: "{typography.code}"
    rounded: "{rounded.sm}"
    padding: "0 4px 0 8px"
    height: 32px
  folder-picker-row-selected:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    shadow: "{shadows.raised}"

shadows:
  raised: "0 0 0 1px rgba(60, 60, 67, 0.1), 0 1px 2px rgba(0, 0, 0, 0.06)"
  float: "0 0 0 1px rgba(0, 0, 0, 0.06), 0 8px 24px -4px rgba(0, 0, 0, 0.16)"
  modal: "0 0 0 1px rgba(0, 0, 0, 0.06), 0 24px 56px -8px rgba(0, 0, 0, 0.24)"
  well: "inset 0 1px 1px rgba(0, 0, 0, 0.06)"
  focus: "0 0 0 1px rgba(60, 60, 67, 0.14), 0 2px 8px rgba(0, 0, 0, 0.1)"
  focus-float: "0 0 0 1px rgba(60, 60, 67, 0.16), 0 10px 28px rgba(0, 0, 0, 0.14)"
  highlight: "inset 0 1px 0 rgba(255, 255, 255, 0.26), inset 0 -1px 0 rgba(0, 0, 0, 0.1)"
  highlight-tonal: "inset 0 1px 0 rgba(255, 255, 255, 0.7)"
  thumb: "0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.16)"
---

## Overview

`uam web` is a workbench, not a magazine: a person sits in this screen for hours and needs a launcher.
One ink ladder, one surface ladder, rows instead of cards, and colour that only appears when the agent is moving, broken, or needs a human.

Version 3 describes the shipped system after the 2026-09-24 revamp (issue #173): the sidebar is the only place Threads are listed, in the manner of T3 Code's sidebar; the composer settings are one compact toolbar; every surface is built from Tailwind utilities on the tokens above, with Base UI primitives for menus, context menus, dialogs, tooltips and selects.
At that version there was one cool light theme and no theme toggle; Light, Dark and Match system came later (see Colors).

Version 4 adds the Project badge and its ten tones (#184), the collapsible and filterable sidebar with a quiet placeholder in place of the empty-state screen (#185), and the Settings view with the send default (#183).

Version 6 (the 2026-09-25 floating pass) replaces every drawn border in the chrome with elevation: an elevation ladder of cool ink shadows, each level carrying a near-invisible 1px ring for a crisp edge; seams that still need a rule fade out at both ends; the transcript fades under the header and beneath the composer, which floats detached from the pane's foot as the control plane; Settings sections are floating cards; switches and segmented controls carry a floating thumb that slides; inputs, selects and secondary buttons are filled surfaces with no edge; menus, popovers, dialogs and tooltips scale in on the same ladder; Thread cards lift on hover; scrollbars are thin overlays; the first load of the Thread list, a transcript and the Changes list is a shimmer skeleton.
Nothing animates but transform and opacity (see Motion), and there is no blur anywhere.

Version 7 (the 2026-09-25 activity pass) folds a turn's thinking and tool calls into its head row: the turn line ("Took 1m 2s · 5 thoughts (42s) · 3 commands · 2 files read ›") replaces the per-run activity rows, the assistant's paragraphs run uninterrupted, only what needs a person stays in the answer (failures, questions, permissions, images, subagents, a "Changed n files" line), and the whole timeline is one click away, in place under the turn line or in the Activity side panel.
The turn line is now the only transcript layout for main and subagent conversations; the Detailed density and its browser setting have been removed.
Since 2026-10-02 the step in progress is not folded while it runs: the live step at the turn's foot shows the thought streaming or the call running until it ends and joins the turn line's counts.

Version 5 (the 2026-09-24 polish, W4/W5) caps the transcript and composer in one centred 760px column, moves the project strip into the Thread header, makes the composer one surface with one control row, turns Stop into an ink circle like Send, gives every disclosure and side panel one animation each way, heads a turn with one status row that never moves, and cross-fades Thread switches with React's ViewTransition.
The 760px column was lifted afterwards: the transcript and composer fill the main pane.
The ViewTransition was removed later; Thread switches render at once.

**Key characteristics**
- Two ladders carry the whole UI: surfaces (`rail` → `canvas` → `surface` → `raised`, plus `sunken` for wells) and text (`ink` → `body` → `muted` → `faint`).
  Chrome never uses a colour outside these ladders except the four semantic tones, the accent and the attention colour.
- Borderless.
  Nothing in the chrome draws a line: a surface that floats or is interactive gets an elevation level (a soft cool shadow with a 1px ring), a field is a filled `sunken` surface, and a seam that must still read as one is a rule that fades out at both ends.
  Nothing inside a card gets another edge; nested structure uses a `sunken` well or an indent.
- Colour is reserved for act-now (`attention`), in-motion (`accent`) and broken (`error`, `warning`).
  Ready is unlabelled: a finished row shows its relative time, not a colour.
  The one exception is identity: the Project badge, a 20px square in one of ten tones that identifies a Project wherever it appears, and a subagent's name, which takes that tone as text (owner, 2026-10-24: more colour on labels); the Project name on a Thread row is `muted` beside its badge (owner, 2026-11-26, sidebar mock A).
  The permissions label takes its risk tone, like its shield.
- The assistant does not get a bubble.
  The user does.
- Density is a row: 46px Thread rows on a 48px pitch, 32px Settled rows, 28px shelf headers, 24px ledger rows, 44px headers, 28px composer pickers.
  A coarse pointer grows every target to 44px by padding, not by scaling type.
- Motion is functional, short and consistent (see Motion); every animation is off under `prefers-reduced-motion` once Settings → Motion is "Match system", the default on a touch-first device; on a desktop the default, "Always on", runs it even then.

## Principles

1. **Stable data only.**
   Rows show state the server knows (thread state, stage, time, branch, model), never heuristics or previews.
2. **Typographic hierarchy before boxes.**
   Weight (400/500/600), then colour step (`ink`/`body`/`muted`), then indent, then a fading rule.
   A raised card is the last resort, and a drawn border never.
3. **One accent, one alarm.** `accent` is blue (2026-10-24; the ink itself from 2026-10-18): the chrome stays greyscale and buttons stay ink, and colour appears on labels, for state and identity. `attention` is the only warm one and the only one that may fill (a chip wash).
   The badge tones are identity, not state: they never mean anything but "this Project".
4. **Surfaces step and float, they do not stack.**
   Depth = one shade lighter and one level up the elevation ladder; the ladder's 1px ring is the only edge a surface has.
   Shadows are ink (`rgba(17,17,17,α)`) on this neutral canvas, two layers at most, and are never animated: a hover lift fades a pre-drawn shadow in through opacity.
5. **Code is code, and only in the conversation.**
   Code blocks, inline code, tool rows, the commands in permission requests, native command output and diffs are JetBrains Mono at 11–13px.
   Everything else in the app, identifiers included (model, branch, path, version, keys), is Figtree.
6. **Every action has three doors.**
   Anything in a context menu is also on a hover "…" button (always visible on touch) and reachable by keyboard.
7. **CSP-clean.**
   No `<style>` elements, no inline `style` markup, fonts from `'self'` (see CSP constraints).

## Colors

### Theme
Two schemes on one token set.
**Light** (the values in this file's tables): Paper (owner, 2026-11-30), which supersedes Mono · Signal of 2026-10-18: a warm paper canvas (#f3f1ec), a one-step-darker paper rail and user bubbles, white raised controls, stone selection, graphite ink, an indigo accent, colour on labels only (state and identity). Its roles follow a ten-colour reference palette: Paper canvas, Stone surface, Graphite ink, Indigo primary, Coral `attention`, Amber `warning`, Sage `success`, Crimson `error`, each taken at the ramp step that holds AA here. `info` stays ink (one blue).
**Dark** (owner, 2026-10-02: "pure black, no extra colour"): `#000` canvas and rail, near-black raised controls (`raised` #161618, `float` #232326), the monochrome ink ladder inverted, a light indigo accent (#a5bbff), a deeper indigo `accent-fill` under the primary button's white text and no accent stripes; its values are the `:root[data-theme='dark']` block in `index.css`.
Every token has both values; every text pair keeps AA and `faint` keeps 3:1 in both schemes (`tests/theme.test.mjs` checks them).
Semantic status colors retain their meaning in both.
The blue is indigo (owner, 2026-11-30: OKLCH hue 270), one value for `accent`, `link` and `badge-blue`.
In Dark the signal tones (`success` #70e093, `warning` #f0bb3b, `attention` #fe8f5b, `error` #ff8780) share one chroma (OKLCH 0.15) inside lightness 0.75–0.82, so none glares and none sits back; a new dark tone keeps both.
The scheme is Settings → This browser → **Theme** (`Light` | `Dark` | `Match system`, Match system the default, kept per browser as `uam.theme`).
It is `data-theme="light|dark"` on `<html>`, set before the first paint by `src/theme.js` (a file, for the CSP; the build names it by its content hash) and kept current by `lib/theme.ts`, which follows the OS while Match system is chosen, sets `color-scheme` so native controls follow, and points `theme-color` at the canvas.
Views that draw with resolved token values (charts, diagrams, the terminal) redraw when the scheme changes.

In Tailwind the tokens are `--color-<name>` in `web/packages/ui/src/index.css` (`@theme`), used as `bg-raised`, `text-muted`, `border-hairline` and so on.
Tailwind's own palette is removed (`--color-*: initial`), so nothing outside this table can be written by accident.

### Surfaces
| Role | Value | Use |
|---|---|---|
| `rail` | #edebe6 | Sidebar and drawer floor |
| `canvas` | #f3f1ec | Main pane: header, transcript, panels, login, empty states; the loading veil at 70% |
| `surface` | #edebe6 | Hover step on raised controls; a subagent's read-only composer |
| `raised` | #ffffff | Composer, interaction cards, menus, dialogs, inputs |
| `sunken` | #e9e6e0 | Wells: code blocks, thinking body, inline code, meter track |
| `bubble-user` | #e9e6e0 | User message bubble |
| `tint-well` | #f8f7f4 | One step below `canvas`: activity and tool-row pills, chips and uploads on the well, the settled question block and the finish card (`muted` text 5.84:1, `faint` glyphs 4.66:1) |
| `code-bg` | #edebe6 | Neutral background for code |
| `selection` | #dad6cd | `::selection` |
| `backdrop` | rgba(17,17,17,.35) | Behind dialogs, the drawer and overlay panels |
| `scrim` | rgba(10,10,10,.8) | Behind the image lightbox |
| `float` | #ffffff (dark #232326) | What floats: menus, popovers, selects' lists, dialogs |
| `fill-hover` / `fill` / `fill-strong` / `fill-press` | rgba(118,118,128, .08 / .12 / .18 / .26) (dark .18 / .24 / .32 / .42) | The tonal ramp of a control (Tactile, owner 2026-11-22): hover, at rest, selected, pressed. Translucent, so one value reads on `rail`, `canvas` and `raised`; never under a sticky head, where the opaque tints stay |
| `accent-tint` (`-hover`, `-press`) | rgba(2,101,192, .10 / .16 / .22) (dark rgba(80,160,255, .16 / .22 / .30)) | A tinted button and a question block's fill |
| `error-tint` (`-hover`, `-press`) | rgba(196,38,45, .10 / .16 / .22) (dark rgba(255,132,125, .15 / .22 / .30)) | A destructive button at rest, hover and pressed |
| `warning-tint` | rgba(214,158,0,.14) (dark rgba(240,187,59,.14)) | A warning block's fill |
| `track` | #878683 (dark #737378) | A switch's off track, 3:1 on every surface |

### Text
| Role | Value | Use |
|---|---|---|
| `ink` | #1f1e1c | Titles, selected and needs-you rows, user bubble text, code |
| `body` | #3b3a38 | Assistant prose, default UI text, rows at rest |
| `muted` | #535250 | Meta, captions, times, ledger rows, shelf headers, placeholders, thinking text |
| `faint` | #6d6c69 | Glyphs only: chevrons, idle and closed marks, separators, version (≥3:1) |

### Lines
| Role | Value | Use |
|---|---|---|
| `hairline` | #d9d7d2 | The sidebar's seam (`rail-edge`), markdown table rules and `hr` inside provider prose |
| `hairline-strong` | #bfbdb9 | The centre of every fading rule (`fade-rule`, `fade-rule-y`), the scrollbar thumb |

No chrome draws a full-width or full-height line, with one exception: the sidebar's seam (`rail-edge`) is a full-height 1px `hairline` (owner, 2026-11-09, revamp mock 3).
Where a seam still needs a rule (menu groups, the shelf headers, the answer under a question block, the tool rows' indent, the thinking text's left edge, the Changes list's foot, a dialog's secondary actions, the panel handle) it is a 1px gradient that fades out over its first and last 18% (`.fade-rule` horizontal, `.fade-rule-y` vertical, in `index.css`).
Everywhere else separation is spacing, a surface step or an elevation level.

### Action and signal
| Role | Value | Use |
|---|---|---|
| `primary` / `on-primary` | #1f1e1c / #ffffff (dark #f5f5f7 / #000000) | The ink fill: the `ink` button (the composer's Stop), tooltips, step marks. |
| `accent-fill` / `on-accent-fill` | #3a4fd1 / #ffffff (dark #4a5ed8 / #ffffff) | The primary button (Tactile, owner 2026-11-22). Hover #4458d6 (dark #5266dc), pressed #3245ac (dark #4357d2); white text keeps AA on all three in both schemes. |
| `accent` / `on-accent` | #3a4fd1 / #ffffff (dark #a5bbff / #000000) | Working dot and word, spinners, meters, switches when on, selected radio check, panel handle when active, caret |
| `link` | #3a4fd1 (dark #a5bbff) | Web links in prose, the same blue as `accent` and `badge-blue` (owner, 2026-11-09: one blue; owner, 2026-10-18: links and file references must read apart from the text and from each other) |
| `file-link` | #0f6c62 (dark #4fd1bf) | A resolved file reference in prose: the file chip's name and glyph, on its `tint-well` chip |
| `accent-wash` | #e4ebfe (dark #10175f) | Locate flash in the transcript, the Settled shelf header's flash |
| `attention` / `attention-wash` | #8d2e1a / #ffe4de | "Needs you": permission and question states, the Needs permission / Needs answer row words, the glyph on a pending card's title, the composer question's chip, the yolo mode icon |
| `success` / `success-wash` | #445941 / #def2db | Completed mark and "Finished" row word, connected dot, diff `+` counts |
| `warning` / `warning-wash` | #6f4a03 / #ffe7c7 | Interrupted state, reconnecting banner, context meter at ≥90% |
| `error` / `error-wash` | #912727 / #ffe4e1 | Failed state, Deny and Delete, error lines, offline banner, diff `−` counts |

### Diff
| Role | Value |
|---|---|
| `diff-add-bg` / `diff-add-text` | #def2db / #2e402c |
| `diff-del-bg` / `diff-del-text` | #ffe4e1 / #6d1216 |

### Badges
Each Project has a badge: an 8px dot in one of ten tones, in a 16px slot (owner, 2026-11-30: the dot replaced two letters on a filled square, which were too small to read and outshouted the state pill). The service still picks two characters from the name (unique among Projects, kept across renames) and stores them with the palette key; the UI shows only the tone.
The tones are tuned to the same depth as the semantic tones so they sit quietly on paper. The dot is decorative (`aria-hidden`): the Project name beside it carries the meaning, so colour is never the only cue.
They appear in sidebar Thread metadata (the Project name beside the badge is `muted`), Home, the Project filter, the Thread header and the Edit and Remove project dialogs; the Add project dialog says the colour is assigned when added, since available colours can change before creation.

| Token | Value | On `on-primary` text | Against `rail` | Against `canvas` |
|---|---|---|---|---|
| `badge-red` | #b42d2d | 6.26 | 5.26 | 5.55 |
| `badge-orange` | #9f480d | 6.16 | 5.17 | 5.46 |
| `badge-amber` | #7f5b00 | 6.18 | 5.19 | 5.47 |
| `badge-lime` | #46680f | 6.47 | 5.43 | 5.73 |
| `badge-green` | #206f3b | 6.18 | 5.19 | 5.47 |
| `badge-teal` | #0f6d63 | 6.20 | 5.20 | 5.49 |
| `badge-cyan` | #0c677e | 6.45 | 5.41 | 5.71 |
| `badge-blue` | #3a4fd1 | 6.52 | 5.48 | 5.78 |
| `badge-violet` | #674cba | 6.33 | 5.31 | 5.60 |
| `badge-pink` | #a63274 | 6.31 | 5.29 | 5.59 |

Every tone clears AA for the text on it (≥4.5:1; the tightest is `orange` at 6.16) and the 3:1 non-text minimum against the sidebar and the canvas.
A new tone must keep both.

### Contrast (WCAG 2.x, computed)
Every text colour clears AA (≥4.5:1) on every ground it can sit on; `faint` is glyph-only and held at ≥3:1.
The Mono values (2026-10-18, `success` and `faint` darkened a step to hold this) are checked in both schemes by `tests/theme.test.mjs`; the tightest opaque pairs are `file-link`, `accent` and `link` on `tint-selected` (4.72, 4.90, 4.90) and `faint` on `tint-selected` (3.95; in Dark 4.00). Paper (2026-11-30) takes every token it can from the reference ramps; the in-between tints, eight badge tones (darkened a few percent for the warmer grounds) and the indigo button's hover and dark fill are the exceptions.
The translucent fills are checked blended over `rail`, `canvas`, `surface`, `raised`, `float` and `sunken` (2026-11-23, when the text tones were nudged a step to hold this; the fills kept their values): `ink`, `body` and `muted` on `fill-hover`, `fill` and `fill-strong`, `error` on `error-tint` and `error-tint-hover`, and every coloured word and badge tone on a hovered or selected row (`fill-hover`, `fill`; not over `sunken`), all at 4.5:1; `faint` and `focus` at 3:1.
The tightest are `badge-orange` on `fill` over `rail` (4.52) and, in Dark, `error` on `error-tint-hover` and `muted` on `fill-strong` over `float` (4.51, 4.52).
A pressed step (`fill-press`, `error-tint-press`) lasts only while the pointer is down and is held at 3:1.
`accent-tint` and `warning-tint` have no caller and are not checked; the test fails when one gains a caller, and its pairs are added then.
Do not lighten them and do not darken the grounds.
The badge tones have their own table above.

## Typography

- **UI and chat:** Figtree Variable (`@fontsource-variable/figtree`, SIL OFL 1.1), family `'Figtree Variable'`.
- **Code in the conversation, diffs:** JetBrains Mono Variable (`@fontsource-variable/jetbrains-mono`, SIL OFL 1.1), family `'JetBrains Mono Variable'`, ligatures off.
- Both are imported once in `web/packages/ui/src/index.ts` and served from the same origin (`font-src 'self'`).
  No CDN.

### Scale
The scale is the `--text-*` theme in `index.css`; Tailwind's default sizes are removed, so the only sizes are these:

| Token (utility) | Size | Weight | Line | Use |
|---|---|---|---|---|
| `display-md` | 20px | 600 | 1.3 | Empty-state and login headings |
| `display-sm` | 17px | 600 | 1.35 | Dialog titles |
| `title` | 14px | 600 | 1.4 | The title in every view's header (Thread, New thread, Settings, Routines), card titles, panel titles, dialog section headings, the wordmark |
| `ui` (+ `font-medium`) | 13px | 500 | 1.4 | Buttons, selected and needs-you rows, project names, pickers |
| `ui` | 13px | 400 | 1.4 | Rows at rest, menu items, meta lines, form controls |
| `chat` / `chat-lg` | 14px / 16px | 400 | 1.7 / 1.6 | Conversation prose at 14px; composer input uses 16px on phones to prevent iOS input zoom; on iOS every other field is 16px for the same reason |
| `caption` | 12px | 400 | 1.4 | Times, row status words, shelf headers, counts, chips, notes, settings help |
| `code` / `code-sm` | 13px / 12px | 400 | 1.55 / 1.5 | Code blocks / ledger rows, diff body (mono) |
| `keycap` | 11px | 400–500 | 1 | Keyboard hints, version |
| `stamp` | 10px | 400 | 1 | A message's clock time under its block |
| `eyebrow` | 11px | 600 | 1.2 | Uppercase `muted` section labels in panels, readers and Settings cards; never above a heading |

Rules: weight is ternary (400/500/600); only `display-*` carry negative tracking; counts, durations and times use `tabular-nums`; markdown headings inside chat do not scale up; the transcript and the composer fill the main pane inside its gutters (24px desktop, 16px from 481px, 12px on a phone); only a user bubble keeps its own cap (88%/720px).

## Layout

### Shell
Full viewport, no page scroll: `grid h-dvh grid-cols-[384px_minmax(0,1fr)]` from 960px up.
The sidebar is a **fixed 384px** and is not resizable, but it **collapses to a rail**: the UAM brand in its header (or Ctrl/Cmd+B) steps the first grid column to 48px at once (the sidebar and the rail cross-fade) while the sidebar keeps its 384px inside an `overflow: clip` column (clip, not hidden, so scrolling the selected row into view can never shift it sideways), so nothing inside reflows; once collapsed it is `inert` under the **collapsed rail** (see Sidebar), and the main pane takes the rest of the width.
The state is kept per browser (`uam.sidebar`).
The rail's UAM mark brings the sidebar back; the main pane's headers carry no sidebar toggle on a wide screen.
Below 960px the sidebar is a 384px drawer (never wider than the viewport less 44px) (a Base UI dialog sliding from the left, with backdrop) that the toggle in the pane header, and Ctrl/Cmd+B, open and close; a tap on the backdrop, Esc and the UAM mark in its header close it too (there is no separate close button); the drawer itself takes focus as it opens, not the mark, whose tip would otherwise take the first Esc, and a dialog opened from it (Add or Edit project) closes it first, so the dialog's backdrop covers the page.
The main pane is a column: header (44px, hairline below) → transcript (flex 1, `overflow-y: auto`, `overflow-x: hidden`, `overscroll-behavior: contain`) → composer (pinned); transcript and composer fill the pane between its gutters (see Typography rules), so collapsing the sidebar gives them the freed width.
Nothing rubber-bands sideways: `overscroll-behavior-x: none` applies everywhere.
A lost connection also shows as a banner across the top of the main pane, above the pane's header.
Opening the stream (the first load, another Thread) is a load, not a lost connection: it shows as the skeleton's loading line or the loading veil (see Placeholder and loading states), never as a banner.
A signed-out provider shows the same way, as a `warning-wash` strip with a `warning` dot ("GitHub Copilot is signed out.
Sign in in Settings.") and a small secondary **Open Settings** (absent while Settings is open), for as long as `GET /api/meta` lists it `signed_out`.
A failed save of the Threads shows the same way, as an `error-wash` strip with an `error` dot ("Threads could not be saved: <reason>.
UAM tries again with the next change.") and no button, for as long as the stream's snapshot or its latest `save_status` frame carries `save_error`; the next successful save lifts it.
A provider signed in as another account than the linked one (`account_mismatch`) blocks the app instead: every view but Settings shows one empty-state screen ("Copilot is signed in to another account", the reason, a primary **Open Settings** that opens the GitHub Copilot page with the account card's title focused), and New thread opens nothing until meta lifts it.
A redeployed service shows the same way, once, as a snackbar floating over the pane 12px under the header bar (`raised` pill, `float` shadow, "UAM was updated." with an `accent` dot and a small primary **Reload**), so nothing above it moves (owner, 2026-10-29): only while a draft, an upload or an open popup stops the page from reloading itself; never repeated.
A render error inside one transcript entry, the conversation, a side panel or the main pane stays there: one `ui` `muted` line in its place ("This message could not be shown.", "This conversation…", "This panel…", "This view…") until that part changes, and React logs the error to the console. Anywhere else, it replaces the whole page with one calm `canvas` screen (`role="alert"`): `display-md` "UAM could not show this page", the error's message in `ui` `muted` (never its stack; React logs the rest to the console) and a primary **Reload**.

**Safe areas.**
The page is an installable web app (`viewport-fit=cover`), so the shell pads all four sides with `env(safe-area-inset-*)`: the headers, the connection strip and the pinned composer keep clear of a notch, rounded corners and the home indicator, and the drawer and the side sheets, which are fixed to the viewport, pad their own top, bottom and outer edge.
Nothing else reads the insets.
While the on-screen keyboard is open (the visual viewport over 100px shorter than the page, not pinch-zoomed), the shell takes the visual viewport's height and its top in the page, scroll included (`lib/viewport`, `--app-height`, `--app-top`), and drops its bottom inset, so the composer sits on the keyboard whatever the browser panned or scrolled; mobile browsers resize neither the page nor `dvh` for it.
While it is open the composer's textarea stops at 30% of that height and scrolls inside, so a long prompt leaves the conversation and Send in view, and a phone's bottom-docked dialogs and bottom sheets rest on the keyboard (`--app-bottom`, the room it covers at the foot of the layout viewport) within the height it leaves; each takes one step with the keyboard, nothing animates.
Once it closes the page goes back to its top, which iOS can leave scrolled.
On iOS the drawer's dim starts at the drawer's edge rather than the screen's: iOS paints the status bar in the colour of a full-width fixed element at the top edge, and the dim there turned it grey.

### Side panels (Changes, Files, Activity)
From 1280px a panel sits inline to the right of the column and is **resizable**: an 8px handle on its inner edge (`role="separator"`, `aria-orientation="vertical"`, `aria-valuenow/min/max`), drag with pointer capture, arrow keys step 16px (64 with Shift), Home/End go to the limits, Enter or double-click resets to the default.
Width is clamped to 320px … min(880px, main pane − 480) so the chat column keeps at least 480px (the main pane is the viewport less the sidebar, open or collapsed to its rail), and saved per panel in `localStorage` (`uam.panel.changes`, `uam.panel.activity`).
The width is applied as the `--panel-w` custom property through CSSOM during the drag, so nothing re-renders per pointer move.
Between 960 and 1279px a panel is a 440px overlay from the right; below 960px it is a full-screen sheet.
Overlays and sheets are Base UI dialogs (focus trap, Esc, a backdrop that fades both ways) that slide in and out over `slow`; an inline panel commits the column's width at once and slides over the space it left, and slides out before it leaves.
Overlays and sheets do not resize.
One panel is open at a time: inline, a panel replaced by another leaves at once (no slide-out), so the column takes one width step and only the incoming panel slides in; on a panel's first opening in the page, while its code loads, the outgoing one slides out instead, so the column never widens to full in between.
Inline, a press closes Changes, Files, Charts, command output or a preview only when it lands on the conversation's empty canvas: the composer, the whole dock and any control in the conversation (a button, link, field, select or label, `[role=button]` or `[aria-expanded]`) leave it open, as does a press that ends with a text selection.
Reopened in the same Thread, Changes comes back on its scope, file and diff scroll, and the same file in Files on its File | Diff view and scroll; a turn's **View changes** opens on that turn instead, and another Thread starts on the defaults.
When the default scope has no files and **All changes** has some, Changes opens on **All changes**.
Inline, Esc closes Changes or Files only from inside the panel or with nothing focused (Esc in the conversation or the composer is theirs); Files closes an open file first, with focus on its row.
Closing a panel returns focus to what opened it: Files to its header button, Changes to its opener (the header button, or a turn's **View changes**).
The handle shows its grip on hover and focus: the fading rule turns into a solid `accent` line.
In Files, a Markdown file renders with its headings stepping down (h1 `display-md`, h2 `display-sm`, h3 `chat-lg`; a reply's stay at body size) and an HTML page shows its source; a folder holding changed files carries a `warning` dot named "Contains changes".

### Breakpoints
| Width | Sidebar | Column | Panels |
|---|---|---|---|
| ≤480 (phone) | Drawer | 12px gutters, chat 16px, controls 44px | Full-screen sheet |
| 481–959 | Drawer | 16px gutters | Full-screen sheet |
| 960–1279 | Fixed 384px, collapses to the 48px rail | 24px gutters | Overlay 440px |
| ≥1280 | Fixed 384px, collapses to the 48px rail | 24px gutters, fills the rest | Inline, resizable |

A collapsed sidebar does not change the panel limits: an inline panel still keeps 480px for the chat column as if the sidebar were showing.

### Spacing and density
4px base.
Thread rows 46px on a 48px pitch, Settled rows 32px (44 on coarse pointers), shelf headers 28px, project rows 32px (40 with a branch line), ledger and disclosure rows 24px, headers 44px, buttons 32 (28 small, 36 large), inputs 36, chips 20, pickers 28, menu items 30 (44 on coarse pointers).

## Elevation & Depth

Every level is two layers: a 1px ring at 6–10% that makes the edge read crisp without a drawn border, and one soft shadow. Only what floats (menus, popovers, tooltips, dialogs) has a deep shadow; a raised surface keeps a ring and a 2px shadow.
The tokens are `--shadow-*` in `index.css` (`shadow-raised`, `shadow-float`, `shadow-modal`, `shadow-well`, `shadow-focus`, `shadow-focus-float`, and the Tactile insets `shadow-highlight`, `shadow-highlight-tonal` and `shadow-thumb`), each pointing at an `--elevation-*` property with one value per scheme.
Shadows do not show on black, so in Dark each level's ring is white (7–16%) over a black shadow.
In Dark the Raised, Floating and Modal levels also carry a still 1px top highlight inside the ring (`inset 0 1px 0` white at 7–8%; owner, 2026-11-09, revamp mock 4), so a float reads as lit from above instead of only outlined; Light is unchanged and nothing animates it.

| Level | Treatment | Shadow | Use |
|---|---|---|---|
| 0 Flat | Surface step only | none | Sidebar on `rail`, assistant prose and everything else on `canvas`; activity and tool rows are `tint-well` pills at this level |
| −1 Well | `sunken` or `code-bg` fill | `well`: `inset 0 1px 1px .06` | Inputs, selects, the segmented track, code blocks, the models checklist |
| 1 Raised | `raised` fill | `raised`: `0 0 0 1px .10, 0 1px 2px .06` | The user bubble (on `bubble-user`), question blocks and the finish card (both on `tint-well` once settled), Settings cards, the segmented thumb, a selected file or folder row |
| 2 Floating | `raised` | `float`: `0 0 0 1px .06, 0 8px 24px -4px .16` | The composer, the pending interaction card, menus, context menus, popovers, selects' lists, the inline picker, tooltips (ink fill), a lifted card or thumbnail on hover |
| 3 Modal | `raised` + `backdrop` | `modal`: `0 0 0 1px .06, 0 24px 56px -8px .24` | Dialogs, the command palette, the drawer, overlay panels, the lightbox image |
| Focus | any of the above | `focus`: `0 0 0 1px .14, 0 2px 8px .10` (`focus-float`: `0 0 0 1px .16, 0 10px 28px .14`) | No current user; never a focus mark (under 3:1). Keyboard focus is the 2px `focus` outline (see Accessibility), drawn on a stretched card's `::after` and inset inside rows and tabs |

A shadow is never transitioned.
Every hover lift (`lift`) draws the deeper shadow on a pseudo-element at opacity 0 and fade it in; the element itself moves only on `transform`.
In a long transcript only the user bubbles and the few cards carry a shadow; runs, tool rows and thinking are fills or pills.

**Scroll edges.**
The transcript is never cut by a hard edge: the Thread header (`pane-header`) has no rule and, once content has scrolled beneath it (an IntersectionObserver on a sentinel at the container's top sets `data-scrolled`; nothing runs per scroll event), fades in a 24px gradient of the canvas and a 5% ink tint below its edge; the composer's dock (`transcript-dock`) overlaps the transcript's last 40px with a gradient up to the canvas, so rows fade out beneath the floating composer.
Both are small absolutely positioned pseudo-elements over the scroll area, not masks on it, and neither takes pointer events.

## Shapes

One scale of three (Tactile, owner 2026-11-22: each a step softer): `sm` 8px for controls (buttons, inputs, selects, menu items, chips, state tags and blocks, the segmented track, switches), `md` 12px for cards and popups (Thread rows, subagent cards, question blocks, code blocks, menus, popovers, the inline picker), `lg` 16px for the surfaces that float over the pane (the composer, the pending interaction card, dialogs, Settings cards, the user bubble). `xl` 20px is for dialogs. `xs` 6px stays for what is under 24px tall (inline code, the Project badge, a segment and the thumb inside a segmented control, the switch thumb). `full` is dots, spinners, the Send and Stop circles and the activity and tool-row pills.

## Components

Every component is Tailwind utilities on the tokens, in `web/packages/ui/src/components/`; the Base UI wrappers live in `web/packages/ui/src/components/ui/` (`button`, `menu` with `ContextMenu`, `dialog` with `AlertDialog` and `Sheet`, `tooltip`, `select`, `segmented` on the radio group).
States are Base UI data attributes (`data-open`, `data-highlighted`, `data-disabled`, `data-starting-style`, `data-ending-style`) or ARIA (`aria-current`, `aria-pressed`, `aria-expanded`).
Hover is one surface step; press adds `ink`.

### Sidebar
Sits on `rail`, 384px, no border to the main pane: the `rail` → `canvas` step is the seam, with a full-height 1px `hairline` rule at the column's right edge (`rail-edge`; owner, 2026-11-09, revamp mock 3: it no longer fades at its ends).

**Header (44px bar and a 32px row of named buttons; the bar is two rows below 481px).**
The row keeps its 44px box and its controls sit flat on `rail`, with no bar card (owner, 2026-11-09, revamp mock 3), in the same 36px box as the Thread header's card (see Thread header): 4px from the row's top and bottom and 8px from its sides (6px on a phone), so the two top rows line up.
In it, the compact 16px UAM mark with the `title` wordmark "UAM" beside it (one button) sits in the top-left corner, followed by local Search and **New thread**, the one tonal button (`fill`, 28px, a pen and the words in `caption` `ink`; Alt+N in its tip).
Under the bar a second row, 32px (44px on a coarse pointer), names the rest in words (owner, 2026-11-26, sidebar mock A: a name beside each glyph, not in a tip): the Project filter ("All projects" or the chosen Project, with a chevron), **Routines** and **Add project**, small ghost buttons (28px, a 14px glyph and the name in `caption` `muted`), their glyphs over the Thread rows' badges.
Named in words, Routines and Add project have no tip.
Search takes the spare toolbar width; below 481px it occupies a full-width second row so its text stays visible, and New thread keeps the bar's right end.
The mark stays in the same position when the sidebar opens or closes.
The UAM mark collapses the sidebar to its rail without changing the selected Thread or URL, retaining Ctrl/Cmd+B and focus restoration (focus on the sidebar moves to the rail's mark, and back).

**Collapsed rail (48px, wide layout only).**
Full height on `rail` with the same `rail-edge` seam, the sidebar's own controls stacked in one centred column with tips opening to the right: at the top, in a 44px row level with the pane headers, the UAM mark without the wordmark, which the 48px rail has no room for (Show sidebar, with the Needs you count pill on its corner); below it, in the header's order, the Project filter (its badge or glyph alone and the same list, opening to the right of the rail), Routines, Add project (the same dialog) and New thread (the pen, Alt+N, the same palette); at the foot Settings, the allowance (the share left over a short meter; see Account allowance in Usage) and the connection mark.
Buttons are the header's 28px icon buttons, 6px apart, with 44px hit areas and 16px gaps on a coarse pointer.
Search and the Thread list wait for the expanded sidebar.
A phone keeps the drawer and never shows the rail.
The rail's connection mark is silent while connected (its status is for screen readers); once the stream is lost it is a 16px glyph, `RefreshCw` in `warning` while reconnecting or `CloudOff` in `error` offline, with the full sentence in its tip.
Search matches all entered words across Thread name/title and real Project name/directory/branch within the selected Project filter.
Results include active, settled and archived Threads; clearing Search restores the active list and shelves.
No backend search or PR lookups.

**Project filter.**
The first button of the header's second row is the filter: the filtered Project's badge and name, or a `Layers` glyph and "All projects" in `muted` for all of them, then a chevron (T3 Code); a long name truncates.
It opens a 352px Base UI popover below it, the level 2 surface: a "Search projects…" box that takes focus (name and directory, every word), an **All projects** row, then one 30px row per Project: the option (its badge and name, named by the Project alone) and, beside it at the right, the Routines and gear ("Edit <project>") buttons, separate controls the Tab key reaches, each acting once the popover has closed, so focus lands back on the button.
The current choice carries an `accent` check.
The box keeps focus: arrows move the highlight (`aria-activedescendant` over `role="option"` rows), Enter chooses, Esc closes, a pointer over a row takes the highlight.
Choosing a row closes the popover.
A filter limits the flat Thread list and lifecycle shelves to that Project, and is remembered per browser (`uam.projectFilter`); a remembered Project that no longer exists counts as no filter.
The button is present whenever there is a Project.

**Project badge (16px).**
The two characters at 8px in the UI font (Figtree), weight 700, with about 3px side padding in `on-primary` on the Project's tone (`bg-badge-<tone>`), `xs` radius, `aria-hidden` beside the name that names it.
It leads each Thread row, the filter button and its rows, the New thread palette's rows, the Thread header before the title, the Edit project dialog's title, and the Remove dialog's name row.

**Thread list.**
All unsettled Threads across the visible Projects share one flat list without group headings or group counts.
Each row keeps its actual state beside its Project name.
Rows keep creation order, newest first, whatever their state: a row never moves because its Thread started, finished, asked for something or was opened; the row's state words and the Needs you count carry the urgency.
Alt+J / Alt+K open only the next / previous Thread needing attention, in list order, wrapping, except in the terminal and in a text field where the key types.
"Opened since" is the per-browser read tracking (`uam.viewed`, from the first visit `uam.viewedSince`).
There are no Project headings: Project membership is the badge on each row, and the filter shows one Project.
A Project is managed in one place, **Edit project** (the gear on its filter row): its name and its **Branch link** (a text field with the hint "An https address with {branch} where the branch name goes." under it and a secondary **Detect from git remote** beside it, which fills the field for review; Save saves it and a refused link shows the server's reason in the dialog's error note), with **Previous sessions** (import) and **Remove project** as secondary actions that open over it and land back on their button when closed.
Thread menus carry Thread actions only.
Adding a Project selects its filter.
The tab title, the app badge and the sidebar toggle (a filled `attention` count pill on its corner when the list is hidden or a drawer) carry the Needs you count.

**Thread row (46px on a 48px pitch).**
Every row in every group is flat on `rail` (owner, 2026-11-09, revamp mock 3): no card, no shadow and no ring in either theme, a 46px tile with `md` radius, 2px apart, so a hovered row beside the open one stays a separate tile.
Hover tints the tile `tint-hover` (`fast`, no lift), its Settle button included; the open Thread's tile is `tint-selected`, with its name in semibold; every row's name is `ink`, and an unread or Needs you row sets it in medium.
Two lines (owner, 2026-11-26, sidebar mock A, "Quiet meta": the same two lines, the Project line steps back and the title carries the row): first the 16px Project badge, the Project name in normal-weight `muted`, the Thread's branch where it is not its Project folder's, the files it changed, and the state label.
On a row "Starting" and "Working" set their word in `body` beside the `accent` ring, and "Finished" is its `muted` word beside the `success` glyph: plain words, so the one fill on a row is a waiting state's tag.
**State labels** (owner, 2026-11-09, revamp mock 5 L2, the urgency ladder; `StateLabel` in common.tsx, the same on a row and in the Thread header): a 14px glyph and the word in `caption`, coloured by how much the state asks of the owner.
"Needs answer" and "Needs permission" are the one filled tag: `attention` on `attention-wash`, 20px, `sm` radius, medium, the colour of the request's own glyph and of the Needs you count.
The Thread header leaves the label out while a request shows where it is answered (its card, or the composer for one question; `askShown`): the Thread list's row says the state, the request says what is asked, and the header keeps only its name, "State: Needs permission".
"Starting", "Working", "Error" and "Interrupted" colour the glyph and the word (`accent`, `error`, `warning`).
"Finished" colours only its glyph (`success`) and sets the word in `muted`; an unread one takes an eye in `badge-teal` and the word in medium `ink`.
"Idle", "Stopped", "Settled" and "Archived" have no colour: a `faint` glyph and a `muted` word.
A new state takes one of these four rungs; nothing else on a row or a header is filled.
These are the only Thread states (owner, 2026-10-25: more create confusion): a phase of the work (compacting, wrapping up at a budget), what a finished turn found (tests fail, commands failed, a claim contradicted), why a turn failed (rate limit reached, sign-in needed) and why a Thread is idle (closed, a branch not started) are the row tip's and the header chip's hover words, never another state.
The second line holds the Thread title at 13px in `ink`, the full width up to the relative time of its last change.
The branch is on the first line, after the Project name and a `faint` middle dot, in normal-weight `meta` `muted`, only when the Thread is off its Project folder's current branch (`Project.branch`): a Thread in its own worktree, mostly (owner, 2026-11-26: a branch on a row means "not where the folder is", so rows in one folder no longer repeat it).
A folder on no named branch (a detached head) compares the default branch of the Project's origin instead (`default_branch`, never guessed from a name); when git can tell neither, the branch is drawn.
The name and the branch share what the state label leaves: the branch truncates first, the name only past 60% of that room.
Long titles and branches truncate.
The row's tip (the styled tooltip, to the right, like a shelf row's; no native title) keeps the full question, permission request, outcome, quiet duration, branch (always, the default one too), and reported `+N −M` line counts.
A Needs you row carries no answer controls: questions and permissions are answered in the Thread.
Selected rows set the name in semibold (600).
Keyboard focus retains its visible outline.
Thread-row actions live in the context menu, opened by right-click, Shift+F10/Menu key or supported touch long-press.
The one visible action is **Settle** on an active row that can settle: the status becomes a check-circle and **Settle** on row hover or keyboard focus.
The action is a sibling of the row button, so settling never opens the Thread.
On touch a tap anywhere on the row, the status included, opens the Thread; touch Settle is in the long-press menu and the Thread header menu.
The original status stays in the row tooltip and accessible name.
All lifecycle/context menu actions, F2/double-click rename, keyboard navigation and the pinned selected Thread remain available.
Search results are one flat list of the same rows and label settled/archived state, under a count ("1 matching thread", "3 matching threads"); no name match says "No thread names match", what Search looks at, and offers **Clear search**, which empties the box and keeps focus in it.
From 3 characters, an **In conversations** group follows: the Threads whose prompts or replies hold every word (the last one also as a prefix), best first, one entry each, its name in `ui` `ink` and the matching passage in `caption` `muted` with the words in medium `ink`; choosing one opens the Thread.
It reads the Copilot CLI's own full-text index read-only (`GET /api/search`), once typing pauses for 250ms, cancelling the previous read; uam keeps no index of its own.
When that index is missing or unreadable, the group says so in words.
It covers this server only: while a connected instance is in view, the group is not shown.
The Search box shows the 2px `focus` ring while focused.

**Shelf.**
The **Settled** shelf header (28px): the word and count in `caption` `muted`, a fading rule, a chevron.
Settled sits at the foot of the sidebar, under the Thread list's own scroller, so the active list keeps its place however long it is; open, its rows scroll on their own within 40% of the screen height (`40dvh`), and it shows its newest ten (newest settled first) with **Show all N** / **Show fewer**.
A shelf row is one 32px line holding the Project badge and the Thread title, its title `muted` at rest and in the row's normal ink when hovered, focused or selected (colour, never opacity, so it keeps AA).
Its tip (to the right) carries the full title, the badge with the Project name, the directory in `on-primary/70`, and the created and settled times (local date and time; a time the Thread lacks is left out); a Thread the service settled says so ("Settled automatically after 7 quiet days", "Settled after you reviewed it").
Collapsed by default; an open shelf persists (`uam.shelves`).
A collapsed shelf still shows the open Thread pinned beneath its header.
Shelf state is scoped to All projects or the selected Project.
Archived Threads have no shelf: they are listed in Settings → Archived, Search still finds them, and they open like any other, read-only.

**Keyboard.**
The list is one tab stop (roving: the row last focused, else the open Thread's, else the first).
Arrow Up/Down move between the rows on screen, the shelf header and its Show all included (a closed shelf's rows are skipped), Home/End jump, Enter opens, F2 renames (Enter or Esc ends it on the row), Right moves to a row's Settle and Left back, a row settled or archived while it holds keyboard focus hands it to the row now in its place, Shift+F10 or the context-menu key opens the row menu.
Focus rings sit inside rows (`-outline-offset-2`).
A visually hidden **Skip to main content** button, the page's first tab stop, moves focus past the sidebar to the conversation (else the main pane).

**Connected instances (machines).**
With at least one connection, the list above is fed by every enabled machine: this instance's live state and each connection's streamed state, merged in creation order with the same shelves, search, keyboard and row actions.
Each row shows generated machine initials as plain `meta` text after the time at the end of its second line, sharing the branch and time baseline, except while the list shows one instance.
The text uses a stable machine colour from the badge palette, with a transparent background and no border or fixed icon box.
The full machine name remains in the row tooltip and accessible description.
Compact shelf rows and Home's recent Threads use the same label.
Choosing another machine's row shows that machine; its Settle, menu and rename run against that machine alone.
On another machine, the Thread, Changes and Terminal headers name it after their title in `caption` `muted` (as Settings does); this instance's show nothing extra.
The Project filter lists the Projects under a `caption` heading per machine (the scoped instance's alone, where All projects keeps that scope), and a pick filters to that Project on that machine (`uam.machineFilter`); its Routines and Edit buttons open on the Project's machine.
The New thread palette groups the Projects the same way; another machine's Project opens that machine with the draft.
Add project has an **Instance** select (the instance on screen first; disabled or offline ones listed, unavailable, with why), and its folder picker and request go to the chosen instance; an instance without folder browsing says so under Browse.
Switching machines starts from what is already known of the target: the list, the search, its scroll and the Settings section stay.
Without connections none of this shows.

**Instance switcher (`InstanceSwitcher.tsx`).**
With connections, an icon button in the sidebar's top toolbar, between Search and the Project filter, shows a network glyph for All instances or the selected machine's coloured text initials.
An attention dot indicates Threads need you; the tooltip and accessible name give the machine scope and count.
The full-width row under the header is removed.
Below 481px, the sidebar toggle keeps the UAM icon and hides its wordmark so Search retains usable width.
Pressing it, or Alt+I from anywhere but a menu, a dialog or the terminal, opens an anchored reader below it (352px, `lg`, the modal shadow; the toolbar button lifts to `raised` while it is open; a bottom sheet on a phone): the head "Instances" with a `caption` `muted` line of counts (instances, offline, Needs you), then **All instances**, then **Main Server** and **Connected** under `eyebrow` headings.
Each row has the same coloured text initials in a transparent 36px slot, a connection-status dot, the full name and a `caption` `muted` facts line (status, version, open and working Threads), the Needs you pill and a check on the current one (`tint-selected`, `aria-current`); a disabled connection is listed, unavailable, with why.
**Connect another instance** opens this server's Settings at Connected instances.
The foot holds the keycaps ↑ ↓ move, Enter switch and Alt I open; focus starts on the current row and returns to the switcher when the reader closes.
Picking an instance scopes the Thread list, Home and the Project filter to it (`uam.machineFilter` without a Project) and puts it on screen, so New thread and Settings act there, and an open Settings stays open; All instances lifts the scope and keeps the instance on screen.

**One Copilot account across machines.**
A connection linked to another Copilot account than this instance (or signed in as another account than its own link) keeps its rows in the list at 60% opacity, its tip opening with "<label> is unavailable: linked to a different Copilot account." in `warning` and its accessible description saying so.
Opening one of its Threads shows the account-mismatch block ("Copilot is signed in to another account", the reason, **Open Settings**) for that machine.
In Settings → Connected instances its status reads "Linked to a different Copilot account — <reason>" in `warning`, with a primary **Open its GitHub Copilot settings** that switches to that machine's Settings with its account title focused.

**Footer.**
One row under a fading rule:
- **Settings**: an `icon` button in `muted` with its name in its tip, `aria-pressed` while its view is open.
- **Usage and AI (the Usage button):** one flat 28px `sm` button, like the gear beside it: no surface or shadow at rest, `tint-hover` on hover and `tint-selected` while Usage is open; a touch's hit area is 44px tall.
  One row in `caption`: a 28px meter of what is left (4px, `hairline` track, the fill in the pace tone, drawn with `scaleX`) and the share left ("93% left", "Unlimited", or "Usage" when nothing is reported) in medium `ink`; a pace that needs saying follows in its tone ("ahead", "used up", "stale", "resetting"), so colour never stands alone.
  A 1px `hairline-strong` separator, then the AI part: a `Cpu` glyph and the model calls in flight (Threads, subagents and Background AI) in `accent`, or a `faint` `Cpu` and "idle" in `muted`; while any Thread runs a tool locally, a terminal glyph and that count in `success`.
  Nothing spins.
  Its name is "Usage and AI"; the tip and the accessible description say all of it in words: unit, share left, pace and reset, then whether a model works, for what, and what runs locally.
  A service that does not report `model_calls` shows the allowance alone, named "Usage".
  It opens Usage, an anchored reader.
- **The service version** at the right, in `meta` `faint`.
  A `git describe` build (`v0.7.1-161-g228dbee0`) reads `v0.7.1+161`, with the whole string, the commit count and the build hash in its tip; a release version reads as it is.

While connected nothing shows the connection (a screen-reader status says "Connected").
When it is lost a banner row appears above the footer: `warning-wash` (reconnecting) or `error-wash` (offline) with a still dot and the full sentence.

### Home and loading states
With no Thread open, Home is the Needs you list, filling the main pane (20px gutters, 40px from 960px; no centred column, no hero): a header with "Needs you" (`display-md`) and its count in `muted`, a `caption` `muted` line beside it (under it below 960px), and a primary `lg` **New thread** button on the right using the existing Project picker or opening the draft directly for one Project.
The line reads "Across all projects", or "Across all instances" while the rows come from more than one connected instance (each row then showing its short machine label with an accessible name), or "On <instance>" with that instance's Threads alone while the instance switcher scopes the list.
Rows are grouped by what you owe, latest update first within a group: **Answers** ("The agent asked you something"; plan reviews included), **Permissions** ("Allow or deny one action") and **Other** ("Stopped, or holding a message": an unread error or interruption, or a held Thread message). A group without rows is not shown.
A group heading is `caption` semibold in `attention` with its count and note in `muted`; the heading carries the tone, so rows do not: a row is the 24px Project badge, the title (`ui` medium) with the Project name (`meta` `muted`) beside it, the request alone on one `caption` `muted` line under it (plain text, inline Markdown stripped, its full text as the tip) and the relative time on the right. Below 960px the Project name moves to the start of the second line, which wraps to two. Selecting a row opens that Thread.
**Budgets** follows with the same rows, its second line the budget's state.
When nothing needs you the header line says "Nothing needs you."; with no Threads it says "Start your first thread in this project." (or "Choose a project and start your first thread."). New thread stays in the header.
With no Projects, show "Start with a project", explain that the folder is on the machine running UAM, and offer **Add project** using the existing dialog.
Once a snapshot confirms zero Threads, the desktop sidebar starts collapsed to its rail; its toggle can still open it.
Automatic collapse does not replace the saved preference used when Threads exist.
When the sidebar is a drawer, a 44px header above Home carries its toggle, the brand and the connection dot; the desktop rail retains the existing controls.
**Loading is never blank, and never the empty state.**
The app knows, per data set, whether it has loaded at least once, and until then draws a **skeleton** (`Skeleton` in `common.tsx`): a few `sunken` bars in the shape of what is coming, with a delayed quiet ring and label (`Loading`, after 300ms).
Bars stay still.
The label is a `role="status"`, the bars are `aria-hidden`, and the region around them is `aria-busy`.
Decorative companion skeletons carry no duplicate label or animation.
Only once a load has confirmed there is nothing does the empty state appear ("No projects yet…" with Add project in the sidebar, "Start with a project" in Home, "New thread in …" over an empty conversation, "No changes.", "No previous sessions…", "No project matches").
A failed load is an error line with **Retry**, not the empty state.

The flags: `state.loaded` (the first snapshot; before it the Projects and Threads are unknown, the sidebar list is a deck of card-shaped bars and the main pane is the loading pane), `meta` with `metaError` (the catalogs: the composer's pickers hold a skeleton bar and Settings shows the New threads, Utility model and Models cards as skeletons until `GET /api/meta` answers; a failure puts an error line with Retry in the Models card and `checkVersion` keeps the last catalogs once there are some), a Thread's `history === 'loading'` with no items (a transcript skeleton in place of the "New thread" intro), the Changes list and a file's diff (`null` until the reply), a subagent's transcript (`loading` in `state.agents`, Retry on failure), Previous sessions (`null` until the reply; Refresh retries), and the New thread palette while `loaded` is false.
The folder picker keeps its own loading and status lines inside the well.
While a Thread's detail loads and nothing was on screen before, the loading pane keeps the header's height over a transcript-shaped skeleton (a bubble at the right, then lines); when another Thread was open it stays, inert, until the new one has rendered (no skeleton between the two) or the wait passes 600ms.
While the stream opens (the first load, another Thread, a reload of the open one) and the wait passes 600ms, a **loading veil** covers the pane below its header: `canvas` at 70% over whatever is there (a cached Thread, Home), taking the pointer, with the plain spinner and "Loading…" (`caption` `muted`, `role="status"`) on a `canvas` pill at its centre.
It fades in and out (`base`, opacity only), leaves the header usable, and never covers Settings, a new Thread or the skeleton, whose own delayed ring and label are the one loading indicator there; a retry after a lost connection keeps the connection banner instead.
Every other wait (a button's own request, the inline picker) is the `Loading` line (nothing for 300ms, then a spinner and a word) and whatever was loaded before stays in place.
The in-browser mock takes `?mock&slow=<ms>` to hold the first snapshot and every reply that long, so each of these states can be looked at.
A deleted Thread explains itself and offers **Back to projects**.

**New thread** is a command palette (T3 Code): a `sheet-wide` modal near the top of the screen (a bottom sheet below `sm`) without a title row, a close **×** and a "Search projects…" box that takes focus, a "Projects" group listing every Project as a 44px row with its badge, name and directory (`meta`, `muted`), a keycap hint **Alt+1…9** at the right of the first nine (each Project's place in the full list, kept while searching; none on a coarse pointer), and a footer of keycaps: ↑ ↓ Navigate · Enter Select · Esc Close (hidden on a coarse pointer).
The filtered Project starts highlighted, else the most recently active one; the search box matches name and directory, and "No project matches" is the empty state, with a secondary **Add project** that opens the Add project dialog once the palette has closed.
Enter, a click or Alt+digit choose (Alt+digit while the search shows that Project); the palette closes, then the draft opens with its composer focused (the closing dialog leaves focus alone).
With exactly one Project the pen opens the draft at once.
Alt+N opens the palette from anywhere but a menu or dialog (Ctrl+N and Ctrl+digits belong to the browser).
Choosing a Project opens a draft, not a Thread: the pane shows a 44px header with the Project badge and `title` "New thread", the same centred "New thread in …" lines as an empty Thread, and the composer on the New threads defaults from Settings, focused on a fine pointer.
Nothing is created, listed in the sidebar or put in the URL until the first Send, which creates the Thread with the chosen settings, sends the message with its `@` files and attachments, and opens the Thread.
Leaving the draft (another Thread, Settings, a reload) discards it; its text is kept per Project in this browser (`uam.draft.new.<project>`), attachments are not.
The `/` and `$` lists say commands and skills are available after the first message; the execution picker appears once the Thread exists.

### Settings view
Not a dialog: a view over the Thread, which stays mounted beneath it, `#settings` in the URL, opened from the sidebar footer's gear and closed by its **×**, Esc (not while typing in a field or with a popup open), by opening a Thread, or by the gear again.
Like Routines, it is an opaque `canvas` layer over the main pane: the pane beneath is inert, hidden from assistive technology and skipped (`content-visibility: hidden`, never `display: none`), so closing reveals the Thread as it was (scroll position, open rows, side panels) without rendering it again; an anchored reader the Thread had open (the subagent sheet, a todo list), which floats outside the pane, closes as the view opens (Back or an edited fragment can open the view under it); its own keys (a side panel's Esc) stand back meanwhile, the terminal dock hides, and a visit is not leaving the Thread (no Since you left on the way back).
Opening and closing render in a transition, like a Thread switch: what is on screen stays until the next view is ready, the first open's code load included.
Closing by × or Esc gives focus back, once the Thread is uncovered, to the button that opened it, or to the Thread's conversation when that button cannot take it.
Like Routines, opening and closing it adds a browser history entry, so Back and Forward retrace the views (and edited fragments open them); a fragment the app corrects (unknown, or a view that is off) replaces the entry.
Its header is the Thread header's flat bar (the 44px row and its 36px box, `title` "Settings", the drawer toggle first on a narrow screen, a spinner while a change saves), on the `canvas` with the pane header's scroll fade; Routines and the loading panes use the same bar, so the title keeps its size and place from one view to the next.
With connected instances the title is followed by a `·` and the instance switcher's Settings form: an `md` button with the instance's 20px mark and name, opening the same reader without All instances, headed "Settings of which instance?"; choosing another opens that instance's Settings (and moves a one-instance Thread list scope with it), and every read and write goes to it.
A section the instance on screen does not offer says so in one `muted` line instead of its form, This browser says its preferences stay in this browser, and Connected instances and Log out appear for the hosting instance only.
Below the header a 256px **rail** (`SettingsNav.tsx`) holds **Find a setting** (an `md` search field with a leading magnifier; Escape clears it before it closes Settings) and the pages in groups, each under an `eyebrow` `muted` label (with connected instances, a group saved on the instance adds "· on <instance>"): **Threads** (New threads, Conversation, Projects & worktrees, Archived), **Models & AI** (Models, Background AI, Custom providers), **Accounts** (GitHub Copilot, GitLab), **Agent toolkit** (Agents, Skills, Hooks, Instructions, MCP servers), **Replies** (Output styles), **Server** (UAM and access, Connected instances, Session stats) and **This browser** (Appearance & alerts).
A page row is a 32px `ui` button (44px on a coarse pointer), `tint-selected` with `ink` 500 for the page on screen (`aria-current`), `tint-hover` on hover.
A page that needs the user carries a `Dot` and says why in its description: `warning` for Background AI paused for today, a Copilot CLI update, a UAM restart and, once, Appearance & alerts while the OS asks for reduced motion and Motion is Always on (gone, for good, once that page has been on screen; `uam.motion.noticed` in this browser, and the gear carries it too), `error` for a custom provider's missing key and Copilot signed out.
A page the instance on screen cannot fill (Connected instances away from the hosting instance, GitHub Copilot or MCP servers without a provider for them) is left out.
Find a setting matches every word against a page's group, name, description, keywords and current values: the rail keeps the matching pages, and the page area shows each one's cards under a `caption` breadcrumb (group › page) that opens the page.
The page area fills the rest of the pane with 16–24px gutters: one `caption` `muted` line saying what the page holds (on a phone only; the rail names it on a wide screen) and where it is saved unless that is the server (in this browser only; Copilot's own files, global or for one project), then the page's **sections**, each a floating card (`raised`, `lg`, 20px padding, the `raised` shadow) with a `title` heading, 16px gaps within and between cards, and no lines between rows: rows are separated by their 8px vertical padding alone.
A custom provider and the Add provider form sit in a `tint-well` block inside the Custom providers card; the models checklist is a `raised` well.
Models use compact rows in one column on narrow screens, two at 1280px and three at 1800px; provider headings span the grid.
Names, IDs, costs, visibility state and 44px touch targets remain available.
The header stays fixed while the body scrolls; the page area keeps a stable scrollbar gutter, so cards end at the same edge on every page.
A page's cards stay mounted, hidden, once shown (from the start for most), so an unfinished form survives a visit elsewhere; Archived, Connected instances, GitLab and Projects & worktrees mount only while on screen, as does the Token costs card on Models.
Related settings share a page rather than a page each: Conversation holds the Composer card, Models ends with Token costs, and Projects & worktrees opens with one Folders card (Default project location, then Folder for new worktrees), and Instructions ends with Commits & pull requests, UAM's own rules for every project, whose help says the scope picker does not apply to it.
Below 768px the rail is the whole view: a list whose rows add the page's current values in `caption` `muted` and a chevron.
A row opens its page, the header swaps the title for a back button (**All settings**) and the page name, and going back returns focus to the row.
A **row** is the label (`ui` 500 `ink`) with its help on the left, in a label column capped at 28rem, and the control right after it, label and control centred on one 32px line (stacked on a phone, and the control wraps under its label when the card cannot give the label 12rem beside it); every card's controls use this one column.
A card that is a single switch or select (a lone Utility model) puts it in its header row, the title labelling it.
A card's **Add** button (Add provider, Add server, Add agent, skill or hook file) sits at the right of its header.
An inline Add or Edit form focuses its first field when it opens, Escape cancels it (a menu or tooltip open inside it closes first), and closing it returns focus to the button that opened it, or to the card's Add button.
Disclosures (Create with AI, Install with npx skills, Advanced settings, error details) use the same rotating chevron as Background AI's log.
**GitHub Copilot** comes first (one card per provider whose sign-in can be managed, `CopilotAccount.tsx`): a status line with a `success` dot and "Signed in as <login>" or a `warning` dot and "Signed out", a `caption` `muted` line saying how (a sign-in stored on the server, or the token in a named environment variable shown in a `sunken` code chip) or Copilot's reason; a GitHub CLI sign-in instead ends the status line with "· via gh" and a help tip naming `gh auth logout`, and at the right secondary **Check again**, **Use another token**, and a `danger` **Sign out** only for a stored sign-in.
Signed out, with no environment token and the provider's `device_sign_in`, a primary **Sign in with GitHub** comes first; once started it shows the code in mono (`display-md`, selectable, a group named "Device code") with a secondary **Copy code** (focused when the code appears), a `muted` Note to enter the code on GitHub, a primary **Open GitHub** link button, a secondary **Cancel** and a `WorkingMark` status line, and polls every 2s; a failure is an `error` Note with **Try again**.
The token form follows it as "Or sign in with a token" and hides while a code waits.
The token form (signed out, or after Use another token) is a labelled password field with a `github_pat_…` placeholder and a **Sign in** (secondary below Sign in with GitHub, primary otherwise) in one row (stacked on a phone), help naming the token type and permission with an `accent` underlined link to GitHub's token page, and a `warning` Note that it changes the account for every Thread on the server.
Replacing a sign-in and Sign out are confirmed in an alert dialog.
A linked account other than the one signed in (or while signed out) adds a `muted` "Linked account: <login>" line with a `danger` **Unlink** (`sm`, confirmed in an alert dialog); when it is the one signed in, only **Unlink** shows, with the other buttons; a signed-in account other than the linked one a `warning` Note naming both, and the signed-out start a `muted` Note naming the GitHub account to use.
An environment token shows a `warning` Note naming the variable instead of the form.
Without `device_sign_in`, a last `muted` Note says device-code sign-in is not supported and names `copilot login`.
The **Composer** section has a row "Enter while a thread is running", a **segmented control** (`Send now` | `After this turn`, Send now the default) whose help names the other action's shortcut and menu, and the Suggest replies switch.
Under it on the same page, the **High risk** section holds the **Autopilot** switch row (off by default), with its help always visible in `caption` `muted` rather than behind a tip: what Autopilot does, that it is neither offered nor accepted in a Thread while off, and that a routine keeps its own choice.
The routine form has the same choice per routine: a `caption` `muted` "Autopilot" label with a `switch` at the row's end under the Mode control, off for a new routine, and under it a `caption` line saying how long a run then works, in `warning` and starting "High risk." while on.
**New threads** holds what every new Thread starts with (the same Model, Effort, Context size and Mode fields the composer's pickers set, `TaskDefaultsFields`, in a two-column grid capped at 576px, one column on a phone), saved as each field changes; Projects carry no defaults of their own.
Below them, in the same column, the field "Compact the conversation when its context reaches" with a select of 50% to 90% in steps of 5 ("80% (default)"); Effort menus read Low, Medium, High, Extra high, Max or None while the stored values stay the provider's; its help says that compacting earlier keeps answers faster and cheaper but drops older detail sooner, and that an open Thread picks a change up when it reopens.
**Utility model** (the model UAM uses for its own small AI jobs, such as titling new Threads; with one provider its select sits in the card header and the provider is the `caption` line under the title, with several each gets a row named by provider) offers, for each provider with title support, "Cheapest (currently <model>)" as the default, the provider's own title (no AI), then each visible model with its reported prices; it is absent when no provider has title support.
**Background AI** shows today's Utility calls against the daily limit (`title` count over a thin meter, `warning` once paused, with a `warning` Note saying it is paused until tomorrow), the limit as a row (Daily limit, a number field and Save beside it), a **No daily limit** switch row (on: the headline reads "N calls today · no daily limit" with no meter, and the limit field is disabled but kept), and the log behind a subtle disclosure button with a chevron ("Show log" / "Hide log"), collapsed on every visit and read only while open, opening with the shared `Collapse`: per server-local day a `ui` 500 heading with the day's totals in `caption` `muted`, then indented rows (time, purpose, the Thread as a subtle button or the Project, a `warning`/`error` chip for skipped or failed calls, a `caption` line of model, characters, tokens, duration and credits), 25 at a time with **Show older calls**.
**Models** lists names, IDs, reported costs (without their unit, which the provider heading names once) and visible/hidden switches, sorted by display name within each provider (numbers compared as numbers); a provider heading is `ui` 500 with "Custom provider" in `meta` `muted` beside a custom one; a hidden ID the catalog no longer lists shows its ID once, with "Not offered now"; the switch alone says whether a model is shown; a model not offered now has its switch disabled, described by that line, until the catalog offers it again.
Token costs starts on a model the Models list offers.
Hidden current selections keep their label with "hidden in Settings" but do not appear as choices.
Unknown hidden IDs stay removable: their switch is disabled and a `danger` `sm` **Remove** beside it clears the hidden entry.
**Access** (UAM and access) holds the **Terminal** switch (off by default; see Terminal), whose help says what turning it on allows: a shell for anyone signed in, as the uam user, without the agent's permission prompts, and, when the server requires sign-in, a **This browser** row with **Log out**.
**UAM** (UAM and access, present when the instance reports its binary, `UamService.tsx`) is one group named Version: `ui` 500 "Version" with the running version in `muted` tabular figures, then, when another version is installed, a `muted` Note "UAM <installed> is installed (running <running>)." with a primary **Restart** at the right; once requested and waiting, "Restarts when no thread is working or waiting." replaces the button; while it restarts the button shows its spinner over "Restarting onto UAM <installed>…"; an unreadable binary says "Could not read the installed UAM: <reason>".
While a restart is available or waiting, the Settings gear and the UAM and access page carry a `warning` Dot, said in words ("UAM <installed> installed; restart to run it").
**Configuration cards** (Agents, Skills, Hooks, Instructions and MCP servers, `ConfigCards.tsx`): every item is a card in a grid that fills the Settings card (`repeat(auto-fill, minmax(16rem, 1fr))`, one column on a phone), 8px apart; the cards are grouped by source, each group under an `eyebrow` `muted` heading with its count ("Global · 3", "Plugin · 1", "Built in · 1"), groups 16px apart in the order the service lists the sources.
A card is `tint-well`, `md` corners, 10px/12px padding, no edge, and lifts on hover (`lift`); its whole surface is one button (Enter or Space opens, its focus ring drawn on the card) with the name (`ui` 500 `ink`), one or two `caption` `muted` lines of detail (clamped; the full text is in the reader) and outlined state chips (`Read only`, `Disabled`, `Off`, `Off in Copilot`, an `error` `Error`, a type).
A switch on a card (MCP servers) sits above the button's area.
Pressing a card opens its **reader**: the anchored-reader popover (560px, `lg`, the modal shadow, below the card, over the dimmed page with the card lifted above the dim as a still copy without its switch), or a bottom sheet on a phone.
Its head is the name in `title` with a `caption` `muted` facts line (source, type, Disabled, Read only, Off); the body holds state notes first (Disabled, the read-only reason, why actions are unavailable: Terminal off or a form already open; a refused action's `error`), then eyebrow sections; the foot is `Esc close` in keycaps with the item's actions at the end (on a phone the actions sit under the body): secondary **Edit** (or **Add <file>** for an instructions file not written yet), **Disable**/**Enable** and a `danger` **Remove**.
Disable, Enable, Remove and a skill's Turn off/on globally ask in the anchored confirmation over the reader; Cancel or Esc closes only the confirmation, and success closes the reader.
Edit closes the reader and opens the section's inline form, which takes focus and gives it back to the card when it closes; Esc or × closes the reader with focus on the card.
A read-only item's reader has no actions, only its reason.

**MCP servers** (present when a provider manages them) is one `muted` Note, **Add server** (secondary, `sm`) in the card header, then the server cards: the servers configured here under Global, then From a plugin, Built in or Managed.
A card holds the name, the command line or address in `code-sm` mono, its type as an outlined chip (`HTTP`, `SSE`, `Command`), `Off` when new Threads skip it, and the switch for new Threads at its top right.
Its reader lists the command line or address with the env or header names as `NAME=••••` under Command or Address, and Edit and Remove (`danger`, behind the confirmation) for the servers configured here; a read-only plugin or built-in server says so instead.
The built-in `github-mcp-server` card, when the instance offers its setting, has only UAM's own switch (off by default, `Off` while off), its detail line saying it is UAM's switch, what it costs and that it reaches open Threads (the switch's description).
Edit on a command server while Terminal is off is `aria-disabled` with the reason in its tooltip.
The add/edit form is a `tint-well` block like the custom provider form: Name and a segmented type control (`HTTP` | `SSE` | `Command`; Command only while Terminal is on, with a Note saying why otherwise), then Address with a Note that it is shown to everyone signed in, or Command, Working folder and a mono Arguments textarea (one per line); env variables or headers are rows of a mono name and a password-type value whose stored value reads `•••• set` and is never filled in.
The Thread's **MCP servers** dialog (a `Dialog`, sheet on a phone) lists the servers: name and source, a `Dot` with the state word (`success` Connected, `error` Failed, `warning` Needs sign-in, `muted` Starting, `faint` Off for this thread) and a text button with the tool count that opens a `tint-well` list of tool names in mono with two-line descriptions; on the right Sign in (secondary), Sign in again (ghost, connected remote servers), Restart (secondary, failed or stopped) and the switch for this Thread; a failure's text in `caption` `error` below.
Signing in opens a numbered `tint-well` panel under its row: a link that opens the provider's page in a new tab, the plain explanation that the page it ends on may not load from another computer, and a mono address field with **Finish sign-in** (primary).
The footer holds **Reconnect with current settings**.
**Agents**, **Skills**, **Hooks** and **Instructions** show one configuration card per file: the name (the file name for instructions), the description (an agent's or skill's frontmatter or Copilot's own), a hook file's events, or an instructions file's first line ("No saved file at this path." when it is not written yet), grouped by Copilot's source when discovery reports one (Project, Global · Copilot, Plugin, Remote, Built in), else by scope (Project or Global); Skills without a reported source group by folder (the scope's own folder, .agents, .claude, Built in).
The reader shows Copilot's name, source, description and global state (with a skill's Turn off/on globally), the path (wrapping after a slash) and the document under Document with the `Preview` | `Source` segmented control in its section head (hooks are always source).
Skills adds a filter with a count above the cards, names the source in a chip on a duplicated name, and puts Install with npx skills above them; an unreadable skill is a notice whose error reads in words with the raw text behind Details, not a card.
The duplicate-definition notices keep their own View, Disable and Remove rows, and their View opens the file viewer dialog, titled by the file once.
**Archived** lists the archived Threads of the instance on screen (every Project; the sidebar has no Archived shelf), newest archived first, in the card as one column of 36px rows (44px on a coarse pointer): the Project badge, the title in `ui` `body`, the Project name in `meta` `muted` (hidden on a phone) and the relative archived time in `meta` `muted` `tabular-nums` (the date and time in its title); a row is a button that opens the Thread (`tint-hover` on hover, no fill at rest), and a `muted` **⋯** icon button beside it opens the Thread menu's actions: **Unarchive** opens the same Thread as **Finished**, without sending a prompt; Delete stays behind its anchored confirmation.
Past eight rows a `md` filter input (as Skills') with the shown count leads the list; none at all is one `muted` Note.
**Appearance & alerts** (This browser), last, holds settings kept in `localStorage` rather than by the service: **Notify me when a thread needs me or finishes**, a switch that asks for the browser's permission only when turned on (a refusal leaves it off with an `error` Note naming the fix; its help says where notices arrive, and on an iPhone or iPad tab it is disabled and explains Add to Home Screen; see Notifications in docs/guide/running-the-service.md), **Theme**, a segmented control (`Light` | `Dark` | `Match system`, Match system the default; see Colors, Theme), **Motion**, a segmented control (`Always on` | `Match system`; Match system the default on a coarse pointer, Always on elsewhere; see Motion), and **Activity**, a segmented control (`Compact` | `Detailed`, Compact the default; see Transcript, Activity density), which an open Thread follows at once.
Controls disable while saving; stale responses cannot overwrite a newer save.
A change shows at once and is saved through `PATCH /api/settings`; a refusal puts the old value back and an `error` Note says why.

**Segmented control** (`ui/segmented`, Base UI radio group): a 24px inset `sunken` track (the `well` ring; 36px on a coarse pointer) with 1px padding and `sm` radius, one size everywhere (a settings row, a panel header, the Changes scope); segments are equal columns with 10px side padding and no minimum width, their labels centred, `caption` 500 `muted`, the chosen one `ink`; under them one floating `raised` thumb (the `raised` shadow, `xs` corners) slides to the chosen segment on its transform (the spring, 240ms; snapping under Motion: Match system).
The segment count and the chosen index reach the thumb as `--seg-n`/`--seg-i` through the CSSOM.
Arrow keys move the choice; the group is named by the row label and described by its help.

**Switch** (`ui/switch`, Base UI): 32×18, an inset track (`faint` with the `well` ring; `accent` when on) under a floating 14px `raised` thumb (the `raised` shadow) that slides 14px on its transform (the spring, 160ms).
Off, the `faint` track is 3:1 against `raised` and the white thumb 3:1 against the track, so the control's boundary and state read without colour alone.

### Thread header
44px, its own row above the conversation like the sidebar's top row: no strip, rule or fade of its own; the conversation scrolls in its box below it, which starts 8px under the row, so scrolled content clips 12px under the bar, never against it (owner, 2026-10-29); a subagent open in the pane keeps the same gap.
The row keeps that box and everything sits in one 36px box inside it, 4px from the row's top and bottom, flat on `canvas` like the sidebar's top row on `rail` (`BAR_ROW`/`BAR_BOX` in common.tsx; owner, 2026-11-09, revamp mocks 1 and 2: no card, no shadow, no edge).
**The state is a label beside the title** (owner, 2026-11-09, which replaces the card's coloured edge of 2026-10-29): the Thread list's state label (see State labels under Thread row), with the header's own detail as its hover words.
Working is a still `accent` dot and the word, never a ring: the one moving mark in the pane is the strip's live line.
A phone keeps the glyph alone after the title, and a Settled Thread's label is hidden there, since its composer row says so.
The box is a group named "State: <word>" (the Thread list's word) for assistive tech.
Left: the drawer toggle (on a narrow screen), then for a Thread another Thread started (`spawned_by`) the trail's first crumb, that Thread's badge and name (`ui`, regular `body`, a button that opens it; "Another thread", plain, once it is gone; a "…" menu holding it on a phone) and a `ChevronRight`; then the Project badge (16px) and the title (`title`, 14px semibold `ink`, one step over the crumbs and the buttons beside it, truncating; double-click, the hover pencil, or Rename in the menu edits it in place with the same rules as the row); the conversation no longer opens with a "Started by another thread" note.
Then the state label (`Archived`/`Settled` when read-only), "Updating…" (`caption` `muted`) while a lifecycle request is in flight, the rename pencil, which keeps its 28px slot and only fades in (opacity) while the title is hovered or it is focused, so nothing beside it moves.
The last turn's outcome is not in the header (owner, 2026-10-29); the row tip keeps it.
The title's tooltip carries the whole name.
Right: the project strip, that is the branch (`meta`, `muted`, with the Project folder in its tooltip; hidden below 481px) and **Changes** (`FileDiff` + count, `aria-pressed` while open; label hidden below 481px) and **Files**, then the **branch link** (an `icon-md` ghost link styled like the header buttons, a plain `<a target="_blank" rel="noopener noreferrer">`: GitHub's mark for a github.com address, GitLab's for a GitLab one, `ExternalLink` otherwise; its tooltip and name are "Open <branch> on the web", or "<branch> is not pushed: open <default branch>"; present only when the server sends the Thread's filled link, and folded into the "…" menu with Charts, Pages and Terminal on a tight header); where the Project has no Git (not a repository, or git not installed) one `warning` button (`TriangleAlert` + "Not a Git repository" or "Git not installed"; label hidden below 481px) stands in their place and opens a popover with the reason, and a compact turn drops its "Changed n files" line, then **Terminal** (`SquareTerminal`, tooltip "Terminal in <Project>", `aria-pressed` while its panel is open; label hidden below 481px; present while Settings → Terminal is on, with or without Git and on read-only Threads too; see Terminal), then **Activity** (`Activity` + the count of the Thread's thoughts and tool calls, `aria-pressed` while its panel is open; present once there is one; label hidden below 481px), and the **"…"** menu with the same items as the row plus, for an active Thread of a provider that manages MCP servers, **MCP servers…** (`Plug`), which opens the Thread's MCP servers dialog (see Settings view, MCP servers).
Once the branch of the Thread's tracked commit has a GitLab merge request, the branch link's slot holds its chip instead (`BranchGitLab`, the reply outcome bar's chip: `xs`, the kind glyph, `!iid`, its state blocks) and the branch link moves to the "…" menu; with no merge request but a pipeline it holds the pipeline's chip (`#id` and its state), with neither the branch link stays.
Several merge requests from the branch show one chip, the most urgent open one (linkState's urgency, open before merged or closed, else the newest), then `+N` in `muted`; its tooltip lists each as `!iid · title · state`, and a plain press opens the GitLab panel on all of them (a modified click follows GitLab).
A folded header keeps the glyph, `!iid`, `+N` and one 6px dot in the most urgent tone, the in-text link's dot; the words go to its name and tooltip.
The Thread's subagents are counted on the status strip above the composer, not in the header (see Status line).
The model and context details live in the composer.
At 420px the title truncates and action labels shorten.
Below 481px (`max-sm`, a phone; `PHONE` in ui/dialog is the same width, held to `--breakpoint-sm` by a test) the title keeps the row: with no sidebar beside it, the state also shows as its glyph after the title (the state label without its word or fill: the Thread list's shapes and tones, Working a still dot so the strip's live line stays the pane's one moving mark; the word for screen readers), and Files and Terminal leave the row for the end of the "…" menu (Browse files or Close files, Open terminal or Close terminal); from 481px up the header is unchanged.
The switch is a media query in the component, not `display: none`, so a hidden item is never a stop in the menu's arrow-key order.

### Terminal
For the user, never the agents: a shell in the Project folder, running as the uam user.
**Settings → Terminal** turns it on (off by default); then the Thread header offers **Terminal**, and turning the setting off closes every open terminal, the panel with it.
The terminal is docked at the bottom of the main pane, under the Thread view, at every width: part of the layout, never an overlay; the Thread view (transcript and composer) gives it the height.
It shows only under a Thread: Settings, Routines, a new Thread's draft and Home hide it, with its shell still running, and it returns with the next Thread.
Its top edge is a fading rule and a drag handle (`uam.panel.terminal-h`, 320px at first, 160px up to the height that leaves the Thread view 280px; arrow keys and double-click as for side panels) that shows its grip as theirs does: on hover, focus and drag the rule turns into a solid `accent` line at twice its thickness (`scale-y`, `fast`).
Opening commits the band's height at once (the Thread view above steps up once) and slides the panel's content up into it from below (transform, `slow`); until the content's lazy chunk lands, the content is the header without its buttons, the status reading Connecting…, over a centred `caption` `muted` "Starting a shell…", so the band is never blank; the same line stands over the screen until the socket opens.
Closing hands the header's **Terminal** and focus back at once, slides the content back down, then removes the band; the edge stays put throughout.
Hiding the dock for another view and showing it again does not move it.
It is not one of the one-at-a-time side panels: Changes, Files, command output and a preview open beside the conversation above it.
It belongs to the app, not the Thread: switching Threads keeps it and its shell; the Thread header's **Terminal** shows pressed while it is open and closes it, opens it in that Thread's Project folder when closed, and in a Thread of another Project moves it there with a new shell.
Its header (36px): `SquareTerminal`, "Terminal" (`title`), the Project folder (`meta` `muted`, truncating, the full path in its tooltip), the status (`meta` `muted`, a live region: Connecting…, Connected, Exited (code N), Disconnected), **Restart** (`RotateCcw`, a new shell in place of the old; label hidden below 481px), a short fading rule, and **×**.
While the shell is connected, Restart, × and the header's close or move confirm first (an `AlertDialog`: "Restart the terminal?" / "Close the terminal?" / "Move the terminal?", the shell and whatever runs in it end); once it has exited or failed they act at once.
The body is the terminal canvas, the panel less an 8px margin; it fits whole cells on every size change (a ResizeObserver, one fit per frame) and tells the shell its new size.
The terminal takes focus when the panel opens.
**Mouse clipboard** (Windows Terminal, PuTTY): releasing a mouse selection copies it, with "Copied" for 1.4s in a `meta` `muted` status line before the status; right-click and middle-click paste the clipboard through xterm.js's paste (bracketed paste holds) instead of the browser's menu; Ctrl+Shift+C copies off macOS (Cmd+C on it).
A program tracking the mouse gets its clicks unless Shift is held.
Where the browser will not let the page read the clipboard, that line says "Clipboard blocked.
Use Ctrl+Shift+V to paste."
(Cmd+V on macOS) for 6s.
Touch is untouched: a long-press keeps the browser's own behaviour and never pastes.
Esc belongs to the programs in the terminal: neither Esc, a backdrop press nor a press in the conversation closes the panel; only **×** does.
**Kill-on-close:** the shell lives exactly as long as its socket.
Closing the dock, Restart, reloading, removing its Project or turning the setting off ends it and whatever runs in it; there is no reattaching.
A refused socket (the setting off, the folder gone, eight terminals already open) reaches the page only as a close, so it reads as one `error` line, "Could not open a terminal.", with **Retry**, centred in the body in place of the screen (as is the WebGL refusal).
**Theme:** one per scheme, switched live: `canvas` under `ink`, an `ink` cursor, the `selection` tint, 14px `font-mono` (JetBrains Mono) on a 1.25 line height, and sixteen ANSI colours at 5:1 or more on `canvas`, from the signal and badge tones where one fits.
**WebGL only** (see CSP constraints): with WebGL turned off, or once its context is lost, the panel says "The terminal needs WebGL, which this browser has turned off." and shows no terminal. xterm.js and its CSS come in a lazy chunk with the panel's content, never with the page.

### Transcript
User turns are bubbles on the right (`bubble-user`, `lg` radius, flat: the fill alone, no shadow; 6px by 14px padding; 88%/720px max, 88% on phone) (owner, 2026-11-09, revamp mock 1).
The rhythm is compact (owner, 2026-11-09, revamp mock 1): 16px between a message and its turn and between turns, the reply straight under its message, 12px between a turn's replies; prose stays `chat-body` 14px/1.7.
Assistant prose is the page and stays flat.
Provider and model labels are omitted from the main conversation; the model remains in the composer.
A user's message has a foot, a quiet 24px row out of the flow, centred on the 16px gap under its bubble at its end: the copy glyph (`icon-sm` ghost, `faint`, `ink` on hover), on a message of the owner's that started a turn the Edit pencil at its end (the same button; when the message cannot be edited now it stays, `aria-disabled` at 45%, with the reason as its tooltip, which a tap opens too) and the clock time it was sent (`stamp` `faint`, `tabular-nums`, the full date in its tooltip), with the turn's asides chip while the turn has no reply ending it; the row takes no space in the column and fades in (`fast`) while the bubble is hovered or focused, stays while "Copied" shows, and is always on screen under a coarse pointer.
A reply carries no foot and no bar under it (Copy message is in its right-click menu): the turn's outcome and actions are on its sign-off (the turn outcome, below), the one thing after the reply that ends the turn.
How long the turn took is on its sign-off (the turn card, below); when it ended and its time split are that duration's tip, and what it used is its waybill; a right-click menu offers Copy message too; a user message of only attachments shows its chips alone (with nothing to copy, the foot of one the owner can edit holds Edit and the time), and one with neither text nor chips (only file references, sent through the API) reads "No text" in `caption` `muted`. Copilot's own nudge between autopilot turns is no message of the owner: with no text it is a notice row, "Autopilot continued."; one that carries text keeps a bubble captioned "Autopilot" in `caption` `accent`. A completion receipt is a notice row too, "Completion accepted" (or rejected, blocked, with its reason), and its summary is folded under it in a disclosure named "Summary": the agent's Markdown, whole, in `text-chat`, never a code span.
A steer the provider accepted but has not recorded yet reads semibold italic (its tooltip and screen-reader name say "accepted, not delivered yet"); once delivered it settles to normal text.
Items that arrive after the transcript mounted rise in (`rise`, 240ms); items present at mount appear at once; streaming text appends with no animation.

Tool and reasoning records arrive with lightweight labels and state.
Their full bodies load when their own disclosure is visible and open, with an inline loading/error state.
Open bodies stay live through completion and later corrections.
Closing a parent suspends its children while preserving remembered expansion choices.
Copying an unloaded body fetches that one retained value.
Closed subagents show their recent preview and state; opening one loads its recent transcript and scrolls into older history automatically.
These rules change data delivery, not activity grouping or the existing controls.

Revisiting one of the five cached recent Threads shows that Thread's content immediately with a "Refreshing thread..." status, a pill floating over the pane under the header bar (in the same stack as the update snackbar), so the header never moves.
It stays visible during a slow refresh, under the loading veil once the wait passes 600ms.
Typing and thread actions wait for the fresh snapshot; the selected Thread's saved draft returns on confirmation.
Cached transcript eviction does not remove drafts.
Scrolling loads one page at a time and preserves the visible message when the page arrives.
Main and subagent transcripts retain a small reading window and a recent live tail.
Moving back toward newer history automatically refetches evicted rows.
Expanded groups retain their state across paging, and Jump to latest returns to the current tail.

- **Transcript layout:** main and subagent transcripts use the turn line, promotion rules and timeline below.
  There is no density setting.
  Prose and inline paths wrap within the row; code blocks and wide tables retain their own keyboard-accessible horizontal scroll regions.
- **Turn card:** (its sign-off's counts are what this file calls the turn line) every assistant turn ends with one **sign-off** (owner, 2026-11-14, mock H: a turn line above a one-line reply was taller than the reply), flat on the page: one `caption` `faint` line, `tabular-nums`, after the last words of the reply that ends the turn when its last block is a paragraph, else on its own line 6px under the reply's last block (a list, code, a table, a chart), or at the turn's foot when no reply ends it (the turn's 12px gap under a settled question's card, 4px under anything else).
  It sits on the assistant's side, never under the user's bubble, and its words say what they are: "Took 6s", never a bare "6s".
  It wraps whole onto the next line when the paragraph's last line has no room, then within itself; it is not selectable, so copying the reply's text leaves it out.
  Its steps, when open, are under the sign-off behind a fading hairline (`fade-rule`).
  The **sign-off**, once the turn ended: "Took 28m" (the duration `muted` 500; a button opening the turn's waybill once its tokens were counted, its name "Took 28m. Show this turn's waybill"), its tooltip when the turn ended (the full date) and the time split, "model 41s · local 3s · waiting on you 5m", each part only when recorded (model: the model calls' own time from the turn's usage, subagents' included; local: the turn's own tool calls running, overlaps counted once, less the waits; waiting on you: the approvals and answers the turn waited for, which its duration leaves out); with no recorded duration, the clock time it ended instead; then "1 failed" in `error`.
  The clock time and the tokens are not on the line: the waybill's head says "Ended 4:57 AM · took 6s" and its sections hold the tokens, model and cost, so one overlay holds them all.
  While it runs the sign-off is a line of its own after what the turn has so far: "Working 8m" (`ink` 500; the foreground time without waits, ticking each second in a component of its own) · the tokens and speed so far, live, as words · the failures, then the counts and the edits so far.
  The running step is never named on it: the live step at the transcript's foot and the composer footer say it.
  Right after the time come the counts, "1 thought · 2 commands · 2 files changed · 1 question answered ›", a 20px text button (`muted`, `tint-well` on hover, a taller hit area under a coarse pointer, the dots `faint`, truncated with the whole in its tooltip; `attention` while a call waits for the user) that opens the steps under the line, its chevron turning down; in a fixed order: finished thoughts (counts only: every duration is on its step), commands, files changed and files read (distinct paths), searches, other tools, questions answered and declined, requests decided; then what stays explicit: calls without a result, questions not answered (the question card's own words), images returned; the failures stand before them.
  A call still running and thinking that still streams are not counted; the live step shows them, and each joins the counts when it ends.
  With nothing counted yet there is no button and no bare chevron.
  The button has `aria-expanded` and `aria-controls`; its name is the counts and the failures joined by commas, then "Show the activity of this turn".
  A failure fact names what broke after its count ("1 failed: --- FAIL: TestRedraw", the failed call's first error line, truncated, whole in its tooltip).
  The **steps** are mounted on the first open only, so a collapsed turn costs one button; a finished turn starts collapsed, and the choice is per turn and per mount, not remembered.
  The steps are **one clock-stamped timeline** (owner, 2026-10-21, r12 B), the same in the main thread and in a subagent's work (its transcript renders through the same rows): each step is a row in a four-column grid, `caption`, 24px (44px under a coarse pointer): its start clock to the second (`faint`, `tabular-nums`, 76px; the full date in its tooltip; a phone drops the seconds in a 56px column, room for "12:59 PM"), its Lucide glyph (14px, `muted`; `error` for a failed call, `attention` for a step a person decided), the step in plain words with its result words after a `faint` dot, and its recorded duration (`muted`, right-aligned, `tabular-nums`; blank while it runs or when the provider recorded no end).
  A 1px `hairline-strong` **rail** runs down the glyph column from the first step's glyph to the last one's.
  The words: "Thought · its first line", "Loaded skill tdd", "Read redraw.go", "Viewed attach-flow.png", "Searched “1004”", "Found **/*_test.go", "Fetched host/path", "Edited redraw.go · +12 −3 · auto-approved", "Created x", "Ran go test ./... · ok · 12 passed", a piped command that exited 0 "Ran pytest | tail -20 · exit 0 · piped" (a pipe exits with its last command, so its exit 0 is never "ok"), a failed call "Ran go vet ./... · exit 1 · redraw.go:88: unreachable code" (the result words `error`, the first error line of its output when loaded; a call that completed with a non-zero exit or failed tests is a failure too), a person's decision "allowed" in `attention`, a call the turn ended on "no result", a provider's stated intent as a `muted` italic step without a clock, any other tool "name · argument"; results come from what the call recorded (tests, exit code, its patches' counts, its decision), never guessed.
  The running call keeps the spinner in its glyph's place, "Running …" in `ink`, and its newest output line under it.
  Consecutive completed calls of one kind (reads, searches, edits, commands; none failed, decided by a person or returning images) **fold** into one step, "Read 3 files ›", from the first call's start to the last one's end; it unfolds to the calls, indented under its words, each with its small glyph and duration and no clock.
  Every call **opens** onto its raw view under its words (`sunken`, `md` radius): "$ command" (or the input decoded) with its exit code and **Copy**, then the input and the output in mono, three lines each until **Show all N lines**; its per-file edits and its images come first; its menu keeps Expand, Open file, Copy command or Copy input, Copy output, on a right-click and on an "Actions for …" ⋯ button at the end of its words (shown on hover or focus, always under a coarse pointer).
  Text in the raw view or a tool row's details that holds a git diff (a `diff --git` header and an `@@` hunk) is highlighted as a diff, every line kept in its order; any other text stays plain.
  A screen reader hears the result words parted by commas, not the dots.
  A thought opens onto its text (`md-quiet`, behind a 1px rule) with Copy thinking.
  A decided request or settled question is a step with its title, first line and outcome word in `attention`.
  Between two steps a gap over 30s (from one step's recorded end to the next one's start; none after a step without a recorded end) is a 22px spacer on a dashed stretch of the rail, `meta` `faint`: "· 41s model", or "· 1m 12s waiting on you" in `attention` when a request a person decided was asked within the gap, or right after a decided request standing alone; any other gap is the model's.
  Over 20 steps the timeline shows the first, a spacer "9 earlier steps · Show all 24 calls" (the press in `ink`, which moves focus to the first step it shows) and the last 12: caps defer, never hide.
  The timeline is 720px wide at most.
  Subagents' `task` calls stay out of it: the reply's subagent rows hold them.
  At the foot of the steps a **Collapse** button (`ChevronUp`, `caption` `muted`) folds them too, bringing the head back into view and focus back to the counts.
  Prose alone folds nothing: the head is the facts alone.
  A subagent's `task` call is never counted there, nor its failure in "1 failed": the reply's subagent chip beside the counts carries them (Subagents below).
- **Process notes (owner, 2026-11-09, revamp mock 1, variant B2):** once a turn has ended, each of its assistant messages before its last one that is prose alone reads as a process note: `ui` (13px/1.4) `muted` (never `faint` under words), inline code in `body`, on a 2px fading vertical rule (`fade-rule-y`) with 12px of padding; consecutive notes share one rule, 4px apart, 10px from the head above and from the reply below.
  Prose alone is decided from the message's parsed Markdown, the same grammar and rich rules its view uses, never from its words: every block is a plain paragraph. A table, code block (a chart's or a diagram's fence is one), list (file rows too), heading, quote, rule, image or any block the rich rules reshape (facts, a lead, a tally) keeps the message's full treatment, and so does a message held clipped.
  The turn's last assistant message is always full.
  A note is the whole message, only quieter: nothing is hidden, folded or cut, and its links, file references, code spans and right-click Copy message work as in any reply.
  A running turn has no notes: a message is demoted only once its turn has ended, so nothing changes size while it streams, and a view pinned to the bottom stays pinned when the turn ends (content getting shorter is not the reader scrolling up).
- **Promotion (Compact):** nothing the person must see hides in the turn line.
  These stand in the answer at their natural place, exactly as their rows read inside a run: a question once it no longer waits (the question block), a steer bubble, a notice.
  A tool call itself never stands in the answer; what it produced for the person does, at the call's place: for a call whose result returned images, the thumbnails alone (the same thumbnails and lightbox as under its tool row, with its `images_note`, but no row, mark or tool name).
  A completed `uam_show_file` declaration stays in activity; the inline file link in the prose opens its preview.
  A folder of the Thread's folder (`src/` in inline code, or a link to it) is the same chip with the folder glyph, a button named "Open folder ‹path›"; it lists the folder in the preview panel as git lists it: folders first, then files, each a row with its git status, a file opening in the preview, a folder listing in place, and `Up to ‹parent›` in the panel head until the Thread's folder itself. A folder outside the Thread's folder, or reached through a symbolic link, stays text.
  The call folds like any other: the turn line counts it (images stay explicit, "1 image") and its tool row, thumbnails included, is in the timeline.
  Subagents never stand in the answer: the reply's subagent chip counts them, the strip's sheet holds their rows, and the live rows show the ones in use; the timeline leaves their `task` calls out.
  A pending permission or question stays the action card under the transcript; a decided permission sits on its tool row in the timeline (the approval mark) or, naming no row, is a decided-request row there.
  A turn's edits are its card's change chip (the turn outcome, below), never a line of their own.
  Routine reads, searches, commands and thoughts never interrupt the paragraphs, and neither does a failed call: it folds like any other, the turn line's "1 failed" in `error` says so, and its `error` row, which opens onto its output, is in the timeline.
  The Copilot CLI's warning after a resume ("Warning: 1 tool call(s) had no recorded result at resume. …") stands as one `muted` `caption` line, "1 tool call had no result at resume", that opens to the CLI's whole text (a native disclosure, closed by default, like a uam memory note); the text is never dropped.
- **Thinking:** thoughts are metadata, never paragraphs: they are a count and a total time on the turn line, and their text appears in the expanded timeline, `muted`, and, while the thought streams, in the live step.
  In the timeline each thought is a step (see the turn card's steps): "Thought · its first line" with its duration, "Thinking…" while it streams; nothing of the text shows while the row is closed, so streaming never resizes it, and a click opens the text (markdown whose headings stay `muted` too, `md-quiet`, with Copy thinking) through the shared height collapse.
  Empty reasoning items are not drawn.
  The choice is kept per item for the page session (the details store).
- **Tool rows:** the live step at the turn's foot shows the running call as its tool row (the rest of a call's life is its timeline step, above); the row is a transparent pill that fills `tint-well` on hover.
  A tool row whose title repeats its name as the verb ("Edit cmd/doctor.go" for `edit`) shows the rest only; a patch (`apply_patch`) shows the files it names, and an input that is one JSON string shows decoded, never as quoted escapes.
  Its details show a command tool's input as the command and a JSON-string input decoded, labelled `command` or `input`, with a **Raw** toggle (`aria-pressed`) in the block's head that shows the input as recorded.
  The row menu's copy action names what it copies: **Copy command** for a command tool (the command alone), **Copy input** for any other (decoded).
  The expanded row retains full input/output, copy actions, approvals and images.
  A finished row ends in its **result**, from what the call recorded and never from its output's words: a test run's counts ("✓ 12 passed", "✗ 14 passed · 1 failed"; a phone keeps the failures alone), else its exit code ("✓ exit 0", "✗ exit 2"; a piped command's exit 0 is a neutral "exit 0 · piped" block with no glyph, since a pipe exits with its last command) or "✗ failed", each a block (`Blocks`: a 20px tone cell with its glyph and words, its meaning in words for a screen reader and in its tooltip); an edit's line counts from its recorded patches are coloured numbers ("+12 −3", `success` and `error`) only when it has no file rows under it: with them, each file row carries its own counts and the step row none, so no count shows twice.
  A piped pytest run whose recorded output ends in pytest's own summary line, with or without its `=` bars ("4 passed in 0.01s"), shows that line's counts like any test run ("✓ 4 passed", "✗ 3 passed · 1 failed").
- **Turn outcome:** on the turn's sign-off, after its counts: no stripe of its own and nothing for a turn that changed nothing (owner, 2026-11-09, revamp mock 1: the outcome line).
  Once the turn has ended, the sign-off's end holds its actions, shown while the turn is hovered or they have focus (always under a coarse pointer): copy (`icon-sm` ghost, `faint`; only when a reply ends the turn) and ⋯ (This turn's changes, This turn's files in Changes when the chip opens the captured changes, All changes, Branch from here, Rewind; Edit is on the owner's message, not here).
  Its outcomes stand on the sign-off after the counts and the subagent chip, each still opening what it opens; while the turn runs only its edits' chip is there.
  In order: one total change chip for the whole turn, `FileDiff` and "2 files +52 −3" (`surface`, `sm` radius, `caption`, the counts in `success` and `error`), from the turn's captured counts, which opens this turn's changes (the anchored reader); without captured counts the files its edit calls named, with the line counts their own recorded patches add up to when every one of them recorded counts ("2 files +52 −3", else "2 files", never a guessed count), which opens the Changes sheet on them.
  With the chip on the sign-off its counts drop their "files changed".
  A capture that failed or found nothing shows no chip; why stays under ⋯ → This turn's changes.
  Never a file's name or a diff on the sign-off, not even in a tooltip: they are one press away.
  Then **Todo** and the list as the turn left it as blocks (✓ done `success`, ◉ in progress, ⊘ blocked `warning`, ○ to do, each only when not zero, then "2 open" for counts kept before uam split in progress from to do; the turn has ended, so in progress keeps its glyph without the accent), a button named in words that opens the todo reader; only for a turn that changed the list.
  Then the GitLab items the turn touched, one chip each with no "GitLab" label (the kind's glyph, the reference in 600, then its state as blocks: the state word in its tone, an open merge request's pipeline as a glyph and "pipeline" in the pipeline's tone, then its readiness as words: "auto-merge" `accent`, "conflict" `error`, "threads open", "needs approval" and "needs rebase" `warning`, "ready" `success`, all from the one merge request read; "stale" while GitLab rate limits reads), each opening the item in the GitLab side panel (a modified click opens GitLab).
  Then the turn's asides chip.
  **References** (owner, 2026-11-22, mock B): when the reply that ends a turn cites numbered items ("issues 4, 8, 9 and 17", "#4", "!7", "finding 3"), the service resolves each to where the Thread itself defined it (no model, no `glab` or `gh` read), and the sign-off gets one disclosure button right after its counts, in their style: "6 issues · 4 open · 2 closed · 1 unknown" and a chevron that turns when open.
  The noun is the references' common one, pluralised, else "references"; states are counted by the state the Thread recorded, an unresolved or ambiguous number as "unknown"; a failed read shows nothing.
  Open, a list under the sign-off behind the same `fade-rule` as the steps, in the reply's order: a state dot, "#4" (else the reply's label), the title and the state as a block; an unresolved number says "no definition in this Thread" in `muted`, an ambiguous one "3 matches" with its matches indented under it; a row whose reply states a different state than the record ("reply says closed") is in `error`.
  A row (or a match) locates where the Thread defined it, paging older history in when needed, and focuses it.
  A cited issue or merge request the turn's GitLab chips show leaves the chips: its row takes the chip's state as blocks, from the read the chip already made.
  In the reply's prose each cited number gets a dotted underline (`hairline-strong`) and opens the list on its row, which flashes; numbers in code and links stay as written, and a lone bare number ("took 5 minutes") is not marked: only "#4", "!7", a number after an item noun, and a list of cited numbers.
  Every outcome is a button or a link with a 24px row and a taller hit area under a coarse pointer.
  **Receipts** beside a reply (under it) stamp in red only the claims the turn's own record proves wrong (a command it says passed that exited non-zero, a test run it says passed that failed); red stamps stay the only loud signal.
  A claim the record does not show (a result restated from an earlier turn, a file not touched this turn) is not a contradiction.
  Such claims share one closed `caption` `muted` line, the last of the turn's outcomes on its sign-off (the red stamps stay beside the reply, under it): a `faint` dashed circle, "1 claim has no record in this turn" or "3 claims have no record in this turn", and a chevron, as a disclosure button.
  Open, it lists each claim on a line of their own under the sign-off's items (mono for paths and commands), then " · " and the record's note in `muted`; a row with a call to show (a file viewed, not changed) locates it.
  The line counts only a path the reply says it changed, a command the reply says it ran and a test claim; a command the reply only names is not counted.
  It shows only once every stamp has settled (no test output still being read, the subagents' work judged), so it never flickers in and out, and it says "no record in this turn", never "false" or "not verified".
- **GitLab in prose (owner, 2026-10-18):** where the Thread's GitLab project is known, a link to one of its items is the item's name with GitLab's mark before it (Tabler `brand-gitlab`, on Lucide's grid and stroke), never a bare address: the reply's own words, or for a bare address "MR !72", "Pipeline #2283401", "Issue #14", "Job #5", "Epic &3".
  "MR !72", "merge request !72", a bare "!72", "group/proj!72", "pipeline #123", "issue #14" and "job #5" in the text link the same way (an issue or a job only with its noun: a bare "#14" stays text), and the project's exact path ("group/proj"), a full 40-character SHA and a 7–12 character one after "commit" link to the project and the commit with the mark (a press opens GitLab); code and links to other projects stay as written.
  A merge request or pipeline the text names joins the turn's outcome-bar chips like a link to it, one chip per item.
  A name right before a link to the same item that reads as its address or its name ("MR !36: <its address>") is left out, so the item shows once (owner, 2026-10-26).
  A plain press opens the item in the GitLab side panel; a modified press opens GitLab.
  A merge request or pipeline link ends in a 6px dot in its chip's most urgent block tone (error, then warning, accent, success), its blocks' words before the address in the link's title; it reads with the chip, from the same shared read, only while on screen and once its block stopped streaming.
- **Turn status:** a turn with nothing in it yet has a status row under the user bubble, with no rule under it (nothing full-width separates turns; the user bubble and the whitespace do).
  It reads "Working 3s" and its tokens from the turn's start, before anything is in it; ended, "Took 12s" from the recorded duration, or a blank slot when none was recorded; a turn that ended with nothing in it (no reply, thought or call) reads "Took 3s · No reply".
  Once the turn has content the row goes and the turn's sign-off works on after it.
  "Working" is also the Thread state's name (sidebar row, header chip).
  A Thread whose turn completed while a subagent still runs (Copilot lets background subagents outlive their turn) shows Working there too, the header chip's tooltip counting the subagents running (`shownState` in `lib/tasks.ts`).
  So does a Thread whose conversation is compacting (summary `compacting`, from `/compact` or the provider's automatic compaction), unless it waits for the user; its header chip still reads "Working" (the strip's live line says "Compacting the conversation").
  How it ended is a notice row in the transcript.
  Streamed content lands below it, so nothing on screen moves when a turn starts or ends.
  The turn this page saw running is over when its timing ends, which the service sends a moment before the Thread's state turns: "Took" lands with no Working row under it, and the foot folds once (`turnOver` in `Task.tsx`); at a turn's start, until its own timing comes, the Working row holds the slot.
  Background shells remain independently visible in the composer toolbar and never drive foreground timing.

- **Approval mark:** a decided permission request sits on its tool row, right-aligned: a 12px shield (`ShieldCheck`, `ShieldX` for denied, `Shield` for expired) in `faint` and one `caption` word in `muted`, "auto" for yolo, "allowed" or "denied" for a person, "expired".
  When several requests name one call the mark shows the latest word and "+n" in `faint`; the Base UI tooltip and the accessible name carry every request's full "title · state · resolution", latest first.
  It is never a line of its own.
  A decided request that names no tool row is a 24px row of the same kind in its turn at its time: glyph, title in `ui`, the request's first line in mono, the word at the right.
- **Question block:** a question renders as an `md` card on the `raised` shadow (`raised` while pending, `tint-well` once settled, so it stands apart from the canvas), from its interaction (any provider: text, header, choices, state, resolution) and, for Copilot's `ask_user`, from the tool's input and output, so it reads the same after a reload or a restart.
  While pending: a `caption` "Question" head with the `MessageCircleQuestion` glyph and "· Waiting for your answer" in `attention`, each question as markdown in `body` with its choices as a list.
  Settled (answered, declined, left or failed) it is compact, at most two lines: one button (44px on a coarse pointer, `aria-expanded`) holding the glyph, the question in `ink` on line 1 and the answer on line 2, each truncated with the whole text in its tooltip; the button's accessible name holds both, cut with an ellipsis to at most 80 characters (the body it opens has them whole); where the card is at least 42rem wide (container query) both share one line, the answer taking at most half.
  The answer reads "You chose" (`caption` `muted`) and the chosen labels joined by ", ", or "You wrote" and the typed text, in `ink`; "Declined", "Not answered" (a call left open by a restart or a stopped turn) and "Answered" (no recorded text) in `muted`; "Failed: …" in `error`.
  Several questions in one request are one summary: "3 questions" in `muted`, the questions joined by " · ", then "You answered" and the recorded answers, so the card never grows past two lines.
  A `ChevronRight` at the end turns down when open; the shared height collapse then shows the full card under a "Question" head: each question as markdown with its choices, a `success` check on the chosen ones and hollow dots on the rest, a fading rule and the whole answer.
  The disclosure state is kept per question across re-renders and history pages.
  It sits on the tool row that asked, or stands alone in its turn when no row did.
  While the question waits it is drawn once: a question with one question as the composer's extension (answer mode), any other as the action card below the transcript; the block appears once it is answered, declined or left.
- **Tool images:** the images a tool returned sit under its row, indented to the text, visible when its run is expanded, without opening the individual tool details: the same thumbnails and lightbox as transcript attachments (160px, `sunken`, hover lifts and scales 1.02, at least 44px square on coarse pointers); `images_note` follows as a `caption` `muted` line.
  The row appears first without them and gains them when UAM has stored them.
  In Compact the same thumbnails also stand alone in the answer at the call's place (promotion).
- **Code block:** `code-bg` with the inset `well` ring (no border, no rule under the header), `md` radius, a 24px header with the language (or `code`) and a copy button; right-click offers Copy code.
  Max height 480px with internal scroll; never wraps.
- **Code highlighting:** a block with a language gets `hljs-*` spans in five tones on `code-bg`: comments `muted`, keywords `accent`, strings `success`, numbers `attention`, names and types `warning`, titles `ink` at 500; added and removed diff lines use the diff tokens.
  Nothing italic, nothing outside the ladders.
  The grammars load on the first such block.
- **Rich replies** (Ledger, owner 2026-10-28, r21 A: colour on labels only): exact Markdown shapes in finished text render as fixed blocks (`lib/richMarkdown.ts`); the text stays Markdown for the model, the stored reply and Copy, and a shape that does not match exactly renders as ordinary Markdown.
  Bullets are 4px `faint` dots.
  A GitHub alert (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`, plus uam's `[!QUESTION]` and `[!BLOCKER]`) is a callout: a `raised` card with a `hairline` border (35% of the tone mixed in for warning, caution, question and blocker), `md` radius, a 14px Lucide glyph and the title as an eyebrow in the tone (note, important and question `accent`, tip `success`, warning `warning`, caution `error`, blocker `attention`), `role="note"`.
  Question and blocker callouts are display only (owner, 2026-10-28: answering in place read as confusing and was removed); a list in one renders as an ordinary list, and the owner answers in the composer.
  A bullet list whose every item opens `**Label:**`, or two or more such paragraphs in a row (kept in one streaming block), or one paragraph whose every line opens so, is a label/value grid (labels as `muted` eyebrows, values `ink`, no rules); two to four items that are each one short figure are stat tiles in one row between `hairline` rules, split by `hairline` verticals (the figure at 20px 600 `ink` tabular, the label under it).
  A numbered list whose every item opens in bold is a step list: rows between `hairline` rules, the number as a 12px mono `faint` "01".
  A task list gets a caption line above it (a 72×3px native `progress` in `success` on `hairline`, "N of M done") and Lucide glyphs for boxes (`Check` `success` for done, done text `muted`; `Circle` `faint`).
  **Live plan:** a task item, or a step's bold lead, whose title matches a row of the live todo list, or with no live list (a closed Thread) the kept list the strip's todo button shows (letters and digits only, case ignored; `planKey`) takes that row's state and glyph (`CircleDot` `accent`, `Ban` `warning`, `Check`, a step's glyph replacing its number), the counts follow, and the caption adds "· from the todo list"; nothing is guessed beyond exact titles.
  **More shapes** (owner, 2026-10-28, r22; rendering only, nothing added to the agents' instructions, so output length is unchanged): a bullet list whose every item opens with ✅ ❌ ⚠️ (or ✔ ✗ ⏭) is a **status list**: rows between `hairline` rules, failures first, then warnings, skipped and passed, each mark a Lucide glyph in its tone (passed rows `muted`), under a caption count line ("1 failed · 1 warning · 2 passed", failed and warning in their tone).
  A bullet list whose every item opens `**Critical|High|Medium|Low:**` (or P0–P3) is **findings by severity**: most severe first, the label as a 64px eyebrow column in its tone (critical and high `error`, medium `warning`, low `muted`), with the same count line.
  A numbered list is neither: its order is the author's, so it keeps it.
  A list whose every item opens with inline code that looks like a path, optionally followed by "(+a −d)", is **file rows**: the file icon, the item as written (the path a file link), and the counts with a 40px add/delete bar.
  A fact whose value reads "old → new" (or "->") strikes the old value `faint`, sets the new in bold, and adds the signed change in `muted` when both are figures in one unit.
  A `sh`/`bash`/`shell`/`console`/`zsh` fence whose first line and at least one more start with `$ ` is a **shell session**: a row per command with its own copy button, output lines `muted` under it, the block's copy button copying the commands only.
  In a reply's table, a column whose every non-empty cell (two or more) is pass/fail/ok/error/warning/skipped or ✓ ✗ ✅ ❌ ⚠️ shows each as an eyebrow label with its glyph in its tone.
  **r22 rest** (owner, 2026-10-28, same terms): a reply whose first heading is a `# Title` with three or more `## Section` headings after it (outside fences) gets an **outline**: the title in a `raised` `hairline` box with a numbered index of its sections (number `faint` mono, section `accent`, rows between `hairline` rules), a click scrolling that section's heading into view; the sections render as written.
  A reply with three or more `## Section` headings and no `# Title` (no `#` heading at all) gets the same index in that box at its top; a repeated section name scrolls to its own heading.
  The outline shows only while the reply, less its index, is taller than the pane it scrolls in, so some section starts out of view (owner, 2026-11-09, mock 7 A); a reply that fits keeps its title as a plain heading and no index, and a click on an index row also flashes the heading it lands on.
  A bold line alone `**Pros**` then a list, then its partner `**Cons**` then a list (also Keep/Drop, Do/Don't, Advantages/Disadvantages, For/Against) sit **side by side**, split by a `hairline` vertical, the labels as eyebrows in `success` and `error`, stacked under 640px (kept in one streaming block).
  A list whose every item opens with a clock time or a date (bold or not, then "—", ":" or "-") is a **timeline**: times `muted` mono tabular in their own column, an `accent` ring on a `hairline-strong` rail, the rail dashed below an entry more than an hour before the next.
  A reply that opens with a one-line `**TL;DR:**` (Summary, Result, In short, Bottom line; a colon or `**Label** —`) is a **summary lead**: the label as an eyebrow, the gist a little larger in `ink`, a `hairline` under it.
  **Council shapes** (owner, 2026-10-28, r24, same terms): a line of bold text alone directly over a list is that list's **head**, an eyebrow: Unverified, Not verified, Not run, Not tested, Untested, Still open and Blocked in `warning` with `TriangleAlert`, only Verified and Tested in `success` with `Check`, any other head `muted` when at most four words and 32 characters with no code. `**Label** — value` (an em or en dash between spaces; a hyphen is prose) is a fact like `**Label:** value`; a code label keeps its case.
  Paragraphs that open `**1. …**`, `**2. …**` (from 1, no gap; kept in one streaming block) are **steps**, each taking the blocks up to the next, the line under the title kept under it.
  A list of 2–8 bold leads lettered A, B, C… (`A.`, `A ·`, `Option A`), or a numbered bold list right after a line saying “pick one” or “choose one”, is **choices**: steps rows with the letter `faint` in the gutter, never tied to the todo list, no progress line, nothing clickable.
  A table column whose every cell is a figure in one unit family (ms/s/min/h, KB/MB/GB/TB, K/M/B as counts) gets bars and sorts by the scaled value: each bar, from zero, runs on a slim `accent-wash` track (3px, at most 9rem) just under its number and a pixel above the row's rule, in `accent` at half strength, never behind the digits; mixed families stay plain.
  A paragraph with counts of two or more kinds (`N passed/failed/skipped/errors`) gets the count line above it, failures first and `error` toned.
  The mouse over inline code (3+ characters) **echoes** every identical inline code span in the same message with an `accent-wash` highlight and `accent` underline (CSS Custom Highlight; nothing opens, nothing on touch).
  A block that is still streaming stays plain and takes its rich shape once, when it finishes: a reply's last block counts as streaming only while the reply is still arriving in pieces, so a reply that arrives whole (Copilot Fusion's, while its critic reviews) is rich at once.
- **Diagram card:** a fenced `mermaid` block in the code-block chrome.
  The header reads `mermaid`, shows a spinner while the frame renders, then a Mermaid / Code toggle (20px ghost buttons, `aria-pressed`) before the copy button, which copies the source; a box-and-arrow diagram of up to 60 nodes gets React Flow / Mermaid / Code and opens in React Flow.
  The React Flow view (`FlowDiagram`, loaded on first use) is a `figure` the width of the block, fitted to it (never above 100%) between 120px and 560px tall, on the well with a 70% `hairline-strong` dot grid. Pele parses the source and ELK lays it out (layered, orthogonal edges with rounded bends, subgraphs as groups); a chart that would shrink below 75% to fit the block's width and the 560px height is laid out in the other direction (left to right or top to bottom) when that draws it larger. Nodes are 10px-radius `raised` boxes ringed in a 26% mix of their tone (55% on hover) with a soft drop shadow, a straight 3px tone bar on the leading edge (not on pills) and 13px/600 ink text: steps blue, stores teal with a cylinder glyph, start/end green pills on a wash with tone-tinted text, decisions orange-washed diamonds with a 60% tone stroke. In a converted graph a label's lines after the first sit under a hairline rule, 12px `muted`, left-aligned (an entity's columns); Pele's line breaks only wrap. Groups are a 5% blue wash with a dashed blue-hairline border, 14px radius and an 11px uppercase blue-muted title. Edges are 1.5px `track` mixed toward ink, dashed or thick as written; labels are 11px `body` chips on `float` with `elevation-raised`. Selecting a node rings it 2px in its tone, turns its edges `accent` and dims the rest. With a fine pointer a drag on a node moves it (edges at a moved node leave ELK's route for a rounded step path between its handles; a group grows to keep a child) and on the well pans; a touch drag scrolls the conversation. The zoom buttons show top-right only on hover or focus, with Reset layout after a move. In a Thread a box-and-arrow diagram Pele cannot read still opens in React Flow, which shows a muted spinner line ("Converting with the Utility model…") while the server's graph arrives; a failure falls back to Mermaid with a `caption` note ("React Flow view unavailable: …"). Outside a Thread such source opens in the Mermaid view.
  The diagram is an `<img>` on the well, centred at its intrinsic size up to the block width and 480px, and fades in (`base`); clicking it opens the lightbox (the attachments' dialog).
  While the fence is still streaming the code shows; when Mermaid rejects the source the code stays, with a `caption` note under it ("Diagram could not be rendered: …").
  Slices, mindmap and timeline sections, git branches and an xychart's marks take the chart series tones in order, with `raised` text on them (Mermaid would turn the hue of the primary, which is white or near-black here, into one grey for all); a gantt's bars are the washes (`accent-wash` tasks, `warning-wash` active, `surface` done, `error-wash` critical) and a pie's slices are parted by the well's colour, with no outer ring.
  Plain boxes and subgraphs have the 6px corner, and the dark scheme tells Mermaid it is dark, so what it derives darkens instead of lightening.
  Inside the diagram the colours are tokens (`raised` nodes, `hairline-strong` borders, `muted` lines, `accent-wash` secondary, `warning-wash` notes) in Figtree: neither the sandboxed frame nor an SVG image can fetch the page's font, so the frame bundles the Latin file, measures with it and embeds it in each SVG.
- **Chart card:** a `uam_chart` chart is drawn by the locally bundled Apache ECharts SVG renderer at its box's width (40px steps), so its axis text stays at `caption` size at any width.
  Full charts support zoom and pan; a compact pinned preview stays still.
  Series colours are data, not identity, and the one place the badge tones mean something else: several series take `badge-blue`, `badge-orange`, `badge-teal`, `badge-pink` (the Okabe-Ito hues), then `badge-violet`, `badge-cyan`, `badge-green`; a lone series takes the tone its name hashes to.
  Never `badge-red` (it would read as an error).
  The marks are the theme's, not ECharts': a 2px line with solid 5px points, bars with 2px corners, pie slices and heatmap cells parted by 2px of `raised`, a category axis without ticks, a radar's web in `hairline` without bands, 10px rounded legend swatches (a row chart's bar toggle), and a tooltip with the 6px corner; a filled line's area is a 16% wash, and a row chart's lone line stands on a 10% wash of its colour.
  A specification's own colours and opacities still win.
  A chart of plain axes (line, bar, scatter, candlestick, boxplot series on one grid, at most one title and one row legend, no drawing of its own; a draggable scale on the right is allowed) is laid out by the card, not by the margins its author guessed: the title is a band at the top (`ui` 14px semibold, a 12px subtitle, each one line cut to the width), the legend is one paged row above the plot when it was placed in the top quarter and below it otherwise, and the plot takes the rest at 8px from the edges with its labels and axis names inside its own bounds.
  An x axis name sits under the middle of the axis, y axis names start at their axis and run inward (two share the width), and slanted labels are cut to a fifth of the height.
  Two grids, a vertical legend, a pie beside the axes or a `graphic` keep the authored layout.
  On a phone a legend page holds two entries of one width, a titled pie leaves the title's band, a radar cuts its axis names to a quarter of the width, and a flow keeps 30% on the right for its last labels.
  Saved JSON chart specifications cover the other standard chart families.
  Single-series Cartesian and calendar heatmaps, and charts backed by one explicit column-oriented dataset, expose their source through the shared full-width table.
  Other specifications retain Data as JSON; all advanced charts retain Copy JSON.
  Chart and Table replace one another, so only the active view mounts, and the series legend belongs to the chart view.
  A row chart's series toggles sit below the drawing; an ECharts legend, which takes no focus, is repeated as toggles under Series in Chart tools beside zoom and range.
  A chart with a category y axis grows 20px per category so every label shows; a hidden saved slider gives its margin back, a top legend keeps one row with the grid below it (two equal entries per page on a phone), and a draggable visual map keeps its handle labels off the plot.
  A JSON `valueFormatter` cannot be a function: a `{value}` template becomes one, anything else is dropped.
  Table rows are 28px for one line (owner, 2026-11-09, revamp mock 2): cells pad `3px 10px` on a 21px line, a wrapped cell grows by 21px lines, and a reply's table has the same rows while it streams.
  The head row is `caption` in `muted` (weight 500) over a `hairline-strong` rule, so the figures lead.
  A reply's column of figures that the author left unaligned is right-aligned with tabular figures, as a chart's table is; on a fine pointer the row under it is `tint-well`.
  Markdown and chart tables give each column one 20px header button (the `icon-sm` hit area: 32px, 44px on a coarse pointer, without taking width) that opens Sort ascending, Sort descending, Original order and a contains filter; its glyph is `faint` at rest, `ink` while hovered or open, and `accent` once the column is sorted or filtered, and it shows the sort direction, or a washed filter glyph while filtering.
  A table's header buttons, like a chart's series toggles, are one tab stop: arrow keys, Home and End move along.
  The same menu has Group rows by this column (Ungroup rows once grouped; disabled where every row has the same value or no two share one): the rows gather under each value in the order it first appears, so a sort orders the groups by their first row and the rows inside each.
  A group's head is a full-width row in `tint-well` (`tint-hover` under a fine pointer) and one button: a `faint` chevron (`ChevronDown` open, `ChevronRight` folded, no animation), the value in `ink` at weight 500 ("No value" for an empty one) and its count in `caption` `muted`; each group is its own `tbody` with the head as its row-group header.
  Under a grouped table the status reads "5 rows in 4 groups" with `sm` Fold all / Unfold all and Ungroup; a page counts heads and rows together, and a group that runs onto the next page repeats its head.
  Sorting is numeric when every value reads as a number, including a sign, a leading currency symbol, thousands separators and a trailing percent; otherwise text sorts in natural order.
  A table's region is named by the heading or bold line directly above it, else by its first three column names.
  Counts show only while filtering or paging, and on a coarse pointer a table has no height cap of its own, so there is no nested vertical scroller.
  A table taller than its region pins a `surface` bar (28px, one row) with a `hairline-strong` top edge over its last visible row ("4 more rows · 40 total" and an `accent` down arrow) while rows start below the visible bottom; it is a button that scrolls to the end, hidden at the end or when nothing overflows.
  Completed tables render at most 100 rows per page and operate on the complete local dataset; streaming tables stay plain until complete.
  Rendering starts from deterministic layouts with animation off, while zooming and panning change only the view.
- **Subagents:** they live in the conversation, prominent only while in use; there is no subagent panel: a chip and plain rows in the conversation, and one sheet off the strip.
  A reply's subagents are those its `task` calls spawned (a reused subagent keeps its first call, so it stays with the reply that first spawned it).
  A subagent another subagent spawned has its call in that subagent's transcript, so it joins its top-level ancestor's reply: in the chip's count and the sheet's list.
  Which calls belong to which reply comes from the Thread's outline (the server's list of every user message and subagent call it holds, `outline`, with the identity index `history_index` for what this browser loaded since), never from the window on screen or the live tail, so a long reply is counted whole and a subagent finds its reply before that reply's history page is loaded.
  A subagent may run more than once (`runs`: spawned, then resumed by the agent or by a follow-up); without runs, everything below reads as if it ran once.
  A turn's number is its place among the Thread's turn timings, from 1, as the todo reader numbers turns; only the sheet's groups, the reference rows and the todo reader say it ("Turn 3", "from turn 1").
  Any other cross reference is a clock time with ↑ or ↓, or the user message quoted.
- **Subagent identity:** while its reply has at most five `task` calls (loaded or not), each subagent gets a tone by its call's order: `badge-violet`, `badge-pink`, `badge-cyan`, `badge-amber`, `badge-teal` (never red, green or blue, which are states).
  It shows as a 6px dot before the name; the name always stands beside it.
  A reply with more draws all of its subagents neutral.
- **A subagent by name:** wherever uam holds a subagent's id it draws it one way, its identity dot and its name; where the Thread can show it, that is a text button named "Open subagent ‹name›" (`tint-hover` on hover, the focus ring, a 44px hit area on a coarse pointer) that opens it in the Conversation pane (see Subagent view). Inside a reply's prose it is an inline span with the button role (Enter and Space open it), so a long name wraps with the words around it instead of moving to its own line as one box.
  A `read_agent` step reads "Read result · ‹dot name›" and a `write_agent` step "Messaged · ‹dot name›", matched exactly on the call's `agent_id` against the Thread's subagents; inside the step's own button the name is not a second button, and an id that matches none keeps the tool and its id.
  In a reply, a whole bold span or a whole inline code span that is exactly the name of one subagent its turn spawned, or a whole inline code span that is one's full id or its first 8 characters, is that button, keeping the reply's bold or code inside it.
  A name inside more words, a name two of the turn's subagents share, and anything in plain prose stay text.
- **Subagent chip (Compact):** beside the turn card's counts and read the same way: a 24px text button like the counts (`caption` `muted`, `tint-well` on hover, no fill, ring or pill), the 6px identity dots (the `Workflow` glyph past five), then "3 subagents · 1.2M tokens · 2 done · 1 failed · 1 running · 1 stopped" (`caption`; the tokens are the sum of what its subagents report, in K, M or B, left out while none is known; only the count parts that are not zero; done `success`, failed `error`, running `accent`, stopped `muted`; done is completed or idle, stopped is cancelled), and a `ChevronRight`; on a narrow screen it wraps under the counts rather than truncating both; while some of the reply's calls have no subagent loaded here, "2 of 3 loaded" in `muted` follows the noun (the dots or glyph and the noun come from the full count).
  It is a button (`aria-haspopup="dialog"`) that opens the strip's sheet (see Subagent sheet) on the list filtered to that reply.
  Nothing unfolds under the line.
  A turn of only subagent calls still gets its line, for the chip.
  While the live rows show every subagent of a reply, that reply's chip waits: the live rows carry the same chip, and the reply's comes back when they leave.
- **Subagent row:** one plain line, the same in the live rows and the sheet's list, read like a tool row: 28px (44px on a coarse pointer), `caption`: the state glyph (a still `accent` dot while it runs, a `success` check, an `error` cross, the idle glyph, a `faint` dash), the identity dot, the name (`body`, truncated, at most 45% of the row when a caption follows), the caption (what it is doing now while it runs, the first line of its result once done, its error in `error` when failed, "Stopped" when stopped and nothing else is known; `muted`, truncated, its tooltip the whole), how long it took and its tokens ("174K"), both `meta` `tabular-nums` `muted` in fixed slots so the columns line up; while it runs the time so far ticks in `accent`.
  On a phone the caption takes a second line under the name (`meta`).
  A subagent that ran more than once carries "3 runs" before its time (a neutral block, ui/blocks, that never truncates; "50+ runs" once the record dropped some), and its time and tokens are its totals.
  The name is the Utility model's 2–3 word name from its prompt ("Inventory bug review") when one came, then the agent's own name in mono `code-sm` `muted` (`inventory-bug-review`), left out when it says the same, ignoring case; one launched in the background adds "background" there (`explore · background`).
  Without that name (no Utility model, the day's limit spent, a late or invalid answer) the agent's own name is the name, alone.
  One spawned by another sits under it, indented 18px behind a `CornerDownRight`.
  A stop that fails says why under it (`role="alert"`).
  The row is one button named "name, state: caption" ("Utility name (own name), state: caption" with a Utility name that differs from it); a press opens that subagent in the Conversation pane (see Subagent view).
  Hovering opens nothing: there is no peek, no context menu and no "…": Stop and the way back to where it was spawned are on the subagent view's bar.
  In the live rows it carries its `task` call's id, so a `locate` lands on it.
- **Subagent reference row:** a subagent stays in the reply that spawned it; a later reply in which it ran again points back to it instead of moving it.
  It reads "↪ Follow-up to ‹dot name› · from turn 1" (`caption` `muted`, the name `link`, a 2px `hairline-strong` rule on its left), then the run's own time: the step dots and its clock ticking in `accent` while it runs.
  Per-run tokens are not recorded, so it shows none.
  A run belongs to the reply whose span (its user message's time to the next one's) holds the run's start; a run without a recorded start or before the first message points nowhere, and several runs in one reply make one reference row, the latest run's.
  A press shows the original: in the sheet the list scrolls to its row in its first reply's group (lifting the reply filter or the group's cap that hides it), flashes it and focuses it; in the live rows it locates where the subagent was spawned, as the subagent view's ← does.
- **Live subagents:** while a subagent runs, the live rows sit at the conversation's foot, after the last reply and before the working line, in both densities; only in the main transcript, and only while the window reaches the live tail.
  No card and no head line of their own: the reply's chip, then its plain rows in one column (42rem at most), running families first, then failed, done and stopped, each in spawn order; 50 rows, then "Show 50 more".
  They hold the latest reply's subagents, its reference rows (first), and any running subagent an earlier reply spawned (the chip then opens the whole list).
  A running subagent that was resumed shows as the reference row of its newest run, never as its row; one still on its first run keeps its row.
  The chip counts the rows alone and is left out while there are only reference rows.
  After the subagents come the Thread's background commands: every one still running and the rest of those the latest turn started, while any row runs (a command alone brings the rows up, without a chip).
  A command row reads like a subagent row: the state glyph, the `Terminal` glyph (`faint`) in the identity dot's place, the command in mono then "background" in mono `muted`, its description as the caption, how long it ran, and no tokens; the chip adds "1 command" after its noun and counts the commands in its done, failed, running and stopped parts.
  It is a button that opens its output in the command output panel, or a plain line for a shell whose output the provider does not keep.
  While Copilot Fusion runs the turn with more than one model, its phases come first, in plan order: the state glyph (none while planned), a filled `Diamond` (`faint`) in the identity dot's place, the phase ("Draft", "Critic", "Revision", "Judge", "Repair") in 500 then its model and effort in mono `muted`, what it does ("Working in the conversation", "Reviewing"), a reviewer's verdict and feedback ("Approved: …", "Asked for changes: …") or why it failed in `error`, how long it ran and its tokens; a planned phase is `muted` at 70% with "Next", or "Runs only if the review asks for changes" when it is conditional.
  A phase row opens nothing; the draft's own steps are the conversation's.
  The turn's working head carries Fusion's route after its clock: "Fusion High · Critique · 2 models", or with one model "Fusion High · Claude Opus 5.5"; on Fusion Standard, which picks one model for the conversation, each turn "Fusion Standard · GPT-6 Luna" (read back from the record when a Thread is opened again). The reason Fusion gives is its tooltip.
  While a phase reviews, the strip's live line says "Critic reviewing" with its clock.
  Once none of them runs they go, and come back at their first page.
  A subagent failing is said once, politely (`role="status"`, "Subagent <name> failed.").
- **Subagent sheet:** the index of the Thread's subagents, background commands and Copilot Fusion phases, titled **Agents and commands**: the strip's sheet (see Status line, Strip sheet), one box of fixed place and size whichever chip or strip button opened it.
  The strip's button to it shows while the Thread has subagents or background commands, runs a Fusion turn, or is on Fusion and has had a turn; without subagents it is the `Workflow` glyph alone.
  It opens with focus on the first row, so ↑ ↓ move at once.
  A row in it opens the subagent's reader: a 440px anchored reader left of the sheet, level with the row and never over the list, under the sheet's one dim (it adds none of its own), the row marked open; where that room is missing (a narrow desktop, a phone) the reader takes the list's place inside the sheet behind a Back control (`ArrowLeft`), and Esc there is Back.
  It shows its state glyph and name (its `h2`, which takes the focus), "Done · explore · 182K tokens · 4m", then what it is doing, waits on, returned or failed with, whole; at its foot **Open as conversation** (the subagent in the Conversation pane; the sheet makes way) and Stop while it runs.
  Esc, the close button or a press outside close it (Back or Esc in the sheet) and give focus back to the row.
  A running subagent whose request waits on the owner reads "Needs permission: <tool>" or "Needs answer" in `warning` as its caption, instead of its step.
  - **List:** a search box (Utility name, own name or caption), status chips with counts of what the search finds (All, then Running in `accent`, Failed in `error`, Done, Stopped `muted`, only those with any or the one chosen; `aria-pressed`), and, when opened from a reply's chip, "From 11:18 AM ×" at the row's end (`tint-well`), which lifts the filter.
    ArrowDown from the search enters the rows and the arrows move between them; ↵ opens one.
    Then the subagents grouped by the user message that started their reply, newest first: its turn number ("Turn 3", `eyebrow` `muted`), the message's first line quoted and truncated, its time, "48 · 2 failed · 15 running" (of what the search and filter find) and **Jump** (scrolls the conversation to that reply and closes the sheet), then its reference rows, then their rows, families running first as in the live rows.
    A reply whose only subagent work was a follow-up gets a group of its reference rows, without a count.
    The newest message shows all its rows; older ones show three, then "19 more · Show all 22" (caps defer, never hide).
    Subagents with no call, or whose call is not in the held history, group under "Earlier in the conversation"; "Show older subagents" reads the next page from the provider's record.
    The keycap foot reads "Esc close · ↑ ↓ move · ↵ open", and at its end "Names from each prompt, Utility model" while a listed name came from the Utility model.
    Background commands (every one the provider reports, but not a shell its agent waits on, such as a subagent's ordinary command) and Fusion turns (read from the provider's record each time the list opens and when a live turn ends, the live one as it runs) join a message's group: a command the message whose reply span holds its start, a Fusion turn the message it routed (the first sent at or after its route, which comes before Copilot records the message); a group lists the turn's phases first, then the subagents, then the commands, each row as in the live rows; the counts and status chips count them too, a planned phase only in All.
    While the list holds more than one kind, kind chips follow the status chips after a hairline ("Fusion 3", "Subagents 2", "Commands 1", `aria-pressed`; pressed again, all kinds); the search reads a phase's name, model, effort and caption and a command's text and description, and the search box says "Search 7" over mixed rows.
    A command row opens its output in the command output panel (the sheet closes); a phase row opens its reader beside the sheet as a subagent's does: its state glyph, "Critic · GPT-6 Luna" as its `h2`, then "Done · Fusion High critic · high · 4.2K tokens · 0.07 AI units · 21s"; then a reviewer's verdict ("Approved", "Asked for changes" in 500 `ink`), its feedback in Markdown and "Defect: …", "Reviewing the draft…" while it runs, its reason in `error` when it failed, or for a working phase "Its thinking, messages and steps are the conversation's."; the route's reason in `caption` `muted`; at its foot **Show in conversation** (to its turn).
- **Subagent view:** a subagent opens in the Conversation pane in its Thread's place, from any row (live rows, the sheet's list, a crumb) or its name (a reply, a todo row); the Thread's conversation stays mounted beneath (inert), where it was.
  Its address is the Thread's plus `&agent=<id>` (`#task=t8&agent=a3`), so a reload or a shared link lands on it; Back, Esc (not while typing, in a side panel or with a popup open) and **←** return to the Thread, ← and the Thread crumb also scrolling it to where the subagent was spawned (its row, else the chip or turn line holding its call, flashed), or saying above the composer, focused, why that is not in the retained history.
  - **Bar:** the Thread header's card (Thread header) swaps its content: left **←** ("Back to <Thread> · Esc"), then the trail: the Thread's badge and name, each spawning subagent (`Workflow` in the 16px identity box, its name), every crumb `ui` regular and a button (the Thread back to the spawn point, a subagent opening it), `ChevronRight` between, then the subagent itself (`Workflow`, its name, `ui` medium, `aria-current="page"`).
    Right: its type when the provider reports one ("explore", `caption` `muted`), "·" and its time (ticking in `accent` while it runs), then **Stop** while it runs (the same confirmed stop as before; a failed stop says why in its tooltip and under its live row).
    No Changes, Charts, Terminal or "…".
    The card's still edge follows the subagent: running `accent`, waiting on the owner (a request of its own pending, the Thread's rule) `warning` and "Needs permission" or "Needs answer", failed `error`, done `success`, idle and stopped none; the card is named "State: Running" (Needs permission, Needs answer, Done, Failed, Stopped, Idle).
    A phone folds the levels above it into a "…" menu (`← … › name`), shows its state glyph after the name, Stop as a glyph, and gives the drawer toggle's place to ←.
  - **Transcript:** a `region` named "Transcript of <name>", read as a Thread's conversation, at its sizes: "Asked by <spawner> · 11:19 AM" (`caption` `muted`, right-aligned) over its first message as the user bubble once the window reaches its start, its work, "Working · follows its end" (`caption` `accent`) while it runs, then at the end **Result** in a `tint-well` card (`CornerUpLeft`, "returned to <spawner> · time", a copy button): the `task` call's output, or a background launch's own last message (left out above when it says the same, so it is drawn once); a failed one has **Error** there ("to <spawner> · time", the error in `error`), a stopped one "Stopped before it finished.".
    A running one follows its end; older and newer pages load as it scrolls.
    It takes the focus on opening (no ring).
  - **Composer:** the Thread's own composer, read-only (never a lookalike): its text area disabled, and above it a `Lock` and "Subagents take no messages.
    **Write to <Thread> ↖**" (the link returns to the Thread); the model and effort pickers show the subagent's own, each with a `Lock` in its chevron's place and "Set when the Thread spawned it; a subagent cannot change it." on hover; permissions show the Thread's mode with "inherited from the Thread" and a `Lock`; Send is shown, disabled ("Subagents take no messages"); attach, the Thread's Stop, its queue, background tasks and More leave.
    **Tools** is read-only and scoped to the subagent ("Read only · <name>" in its head): Usage (tokens, tool calls, time, runs) and Agent (name, type, description, **Copy agent ID**, and with more than one run its runs as `tint-well` pills, "Run 2 · ✓ 1m 12s", the outcome in its state's tone, what started it and when in the tooltip, "Earlier runs not kept · latest runs" when the record lacks them; a run closes Tools and scrolls the transcript to its first item, paging older history in, the first run to the start, a running one with nothing recorded yet to the end, or says "That run is not in the retained transcript."); no context meter, since none is reported per subagent.
    The strip keeps its subagents section, the same as in the Thread: its sheet is how to switch to another subagent (owner, 2026-10-29).
    The Thread's todo list and its history leave the strip, since they are not the subagent's; the progress line stays.
- **Interaction card (pending):** `raised`, `lg`, the `float` shadow (it is the one thing in the transcript that asks for a hand); the `ShieldQuestion`/`MessageCircleQuestion` glyph in `attention` leads its title, the card's one orange, with no "Needs permission" or "Needs answer" chip (the title carries the request; the Thread list's row says the state); the request in a `sunken` mono well; buttons right-aligned (Deny `danger`, Allow for thread `secondary`, Allow once `primary`; stacked full-width on phone).
  A question with one question, from a provider that takes answers, is not a card: it is the composer's extension (Composer, answer mode).
  A request with several questions keeps its own form on the card: the rows, a "Your answer" field for each question that takes text, Decline and Answer.
- **Form card (`uam_form`):** uam's own form for an agent is always the interaction card, never the composer's extension, whatever its field count: the title (`title` `ink`) behind its `attention` glyph, the agent's note as plain `ui` `body` text (no markdown, no links, no images; every string on the card is plain text), then each field in the agent's order, then the buttons.
  Field kinds are named after A2UI v0.9 components. A TextField is a labelled `Input` (`shortText`) or a text box with the same `inputVariants` (`longText`, three rows, resizable); a ChoicePicker is a fieldset of choice rows, radios for one option and checkboxes for several; a CheckBox is one checkbox row whose name is the label. A `caption` `muted` "Required" follows a required label; the field's help line sits under it in `caption` `muted` and is its description.
  The footer holds Dismiss (`secondary`, it cancels without an answer) and the agent's actions in order, the first `primary` and the default for Enter in a line, the rest `secondary`; there is no Decline. On a phone the buttons share the row.
  Pressing an action with a required field empty sends nothing: each such field shows "Fill this in to continue." or "Choose an option to continue." under itself in `caption` `error` (its description, with `aria-invalid` on a line), and focus moves to the first. Tab order is the field order, then the buttons. On a fine pointer the first field takes focus when the card appears unless the person is typing elsewhere; never on a touch screen.
  Once settled it is the question block: the form's title as the question and "You answered" with the button's label and each field's label and value joined by " · ", "Dismissed" when closed, read from the tool's input and JSON result so it reads the same after a restart.
  Once decided it collapses in place (its last pending look, inert, fading out over `fast`) and its record moves to its tool row (the approval mark) or its turn (the quiet row); nothing above it moves.
- **Cards (`uam_surface`):** an agent draws an interactive card with A2UI v1.0 messages on uam's own components (catalog `urn:uam:catalog:v1`): Text (`title`, `body`, `caption`), Row, Column, List, Card, Tabs, Divider, Button, CheckBox, TextField, ChoicePicker, Slider, DateTimeInput, Image, Video, AudioPlayer, Icon, Modal, and uam's Status (a state chip in the status tones) and Progress (a meter); `weight` shares a Row.
  The card stands in the answer for the tool row that created it (the row carries `surface_id`); update-only and failed calls stay activity rows, and a surface the server does not know draws nothing. It follows the agent's updates live; inputs write a local copy, and an update keeps the owner's unsent edits unless the agent changed that same value (the agent wins, the field says "Updated by the agent" in `caption` `muted` until edited); a send clears them. A failed refresh keeps the card with a `caption` `muted` "May be out of date" line and **Retry** under it. Every string is plain text; media load only through the Thread's raw file route.
  Provenance: the card's first line, and the description of every dialog it opens, is uam's own `caption` `muted` "Card from the agent", which the agent cannot move or restyle. Nothing a card draws looks like uam's prompts: no `attention` chip (Status has only the status tones), no mono block on `sunken`, no float shadow, and a row of only buttons always starts at the start (uam's prompts end theirs at the right).
  A card that would draw more than 2,000 components (a shared child counted per reference, a template per item) draws only "This card is too large to show" under that line; counting stops at the budget.
  The renderer keeps it designed whatever the model sends: the root is one `raised` `lg` card on the `raised` shadow (20px sides, 16px on a phone); the root Card and the Cards directly inside it draw flat, so there is never a box in a box, and a Card inside one of those is a group with a `hairline` edge and `md` corners; the first `title` Text, or a short first line of the root column without a sentence stop, is the `title` `ink` line, a `caption` under a line of text hugs it, and a short `caption` (no sentence stop) over an Image, Video, AudioPlayer or Row names it and hugs that instead; body text is `ui` `body`, long text wraps anywhere, figures are tabular.
  A Row of three or more short items (icons, a few words, chips, or groups of only those) packs to the start with the 16px gap (8px between an icon and its words) even when the agent spread it with `justify` or with weights (the weights are dropped); two items, or words with a control, keep the spread, and `center` and `end` are kept except for a row of only buttons. Beside a Text in a Row an input's own label is read, not shown, and the Text takes the room; an input with no label is named by the first words of its row (a template item's own words), through any Column, Row, List or Card around it. A segmented picker is as wide as its segments' words (at least 192px), never the card's width.
  Rows repeated from a template line up as one grid: a Row per item, a Column per item with a Status or a Progress, or a Column per item of lines of text over one compact control (a CheckBox, a Button, a single choice of up to five) whose text is one cell and the control a trailing column aligned down the card. A Progress takes the room left (else the first text cell), the rest keep their width (weights dropped), a missing value keeps its cell; an input's label, the same on every row, is read with the row's words ("Decision: …"), not shown. On a card under 32rem each row wraps and its name takes a line of its own, so a chip before it sits above it.
  An Image without a size keeps its own shape up to the column's width and 448px high, so it is never letterboxed, with `md` corners (`sunken` shows only while it loads; `fit` and the catalog sizes win when given, `header` is a full-width 160px band, `icon` and `avatar` keep their size in a row); a Video likewise up to 320px high. An AudioPlayer whose description repeats the caption above it shows it once (the description still names the player). A Progress named "Progress" shows its share in `caption` instead.
  A Modal trigger opens the house dialog and sends nothing; the content's short first line titles it, else the trigger's words. A Button sends its action as the user's message and says "Sent to the agent" beside itself; one action is in flight per card (the other Buttons wait, disabled), and each press carries a new request id so a retry is queued once. A press that a `required` check blocks sends nothing: each empty field gets the `error` ring and a `caption` `error` "Required" under it, and the Button says the check's message in `error` beside itself, until filled (blank text, an unticked CheckBox and an empty list are empty; 0 is filled); a card the agent deleted leaves one `caption` `muted` line, "Removed by the agent". A polite live region in the card says "Updated by the agent" when the agent changes a value the owner had edited; an edit made while a press is in flight stays unsent and kept.
  The sent message is the one line the model reads (`[uam_surface action] {…}`); the transcript shows it as a compact `bubble-user` chip on the user's side, "Pressed <button> · <card title>" (the action's name when the card is not loaded), named from the words uam froze in the line at the press (`label`, `title`) or else the card as loaded, whose popover lists the values sent; Copy and the stored text stay the original line.
- **Handoff card:** a Thread that reached its budget ends, at the live end of its conversation and once the turn is over, with an `md` `tint-well` card on the `raised` shadow, like a settled question block: the "Handoff" eyebrow, one `ui` line ("The reply above is the agent’s handoff. uam recorded these facts:", or "The agent wrote no handoff (why). …"), uam's facts as Markdown without their own heading, then **Continue in a new Thread** (`primary` `sm`) and a `caption` `muted` line: it opens a draft in this Project with the handoff as its message, nothing is sent until you send it, and the budget is raised in Tools → Usage.
  Continue never creates or sends anything itself.
  The card goes when the Thread next works.
  While the Thread wraps up, it stays Working, with "Wrapping up" in the row tip and the header chip's hover (State marks); Tools → Usage → Budget says what is happening in a `warn` note.
- **Started thread card** (`ChildCard` in `Transcript.tsx`; owner, 2026-12-01, mock C): one card for each Thread this one started, after the turn that started it and updated in place: `md`, `tint-well`, the `raised` shadow, like a settled question block, at most 720px wide.
  Its head is the Thread's state mark (State marks; a still 6px `accent` dot while it works), its name as an underlined button that opens the Thread (`ui` 500, `ink`; it wraps on a phone), and the state word at the right, under the name on a phone: "Waiting for you" is the filled `attention` chip, "Working" is `accent`, and an end is a `muted` word ("Completed" beside the green check, "Stopped by you" beside a grey `CircleStop`, "Stopped", "Failed", "Interrupted", "Settled", "Archived").
  While the Thread waits for you, a `sunken` row holds its question (`ui`, `ink`) and **Answer** (`ink` `sm`, an up-right arrow; full width and 44px on a phone), which opens the Thread; nothing is answered in the card.
  The facts line is `caption` `muted`, its parts dotted and wrapping, stacked on a phone: "N questions answered", "Last turn stopped by you" only while the state is not itself an end, "N files changed" with the diff glyph, and the "N events" fold button with its chevron.
  The events are the turn timeline's clock-stamped rows on its rail, under a hairline: "Started by this Thread", each question with "· you answered <answer>" (`attention`, the answer `ink` 500), "· waiting for you" or "· expired" (`muted`; a question that ended unanswered), "Turn ended · completed · 4 files changed", "You sent it a message", and a dashed "· 13m idle" between events five minutes or more apart; a question wraps, with its clock on its first line.
  Above seven events it shows the first, "N earlier events · Show all N" and the last six; this cap is the card's own, lower than the turn timeline's (above 20 steps), because the card stands in the conversation.
  The events are open while the Thread waits for you and folded otherwise, until you fold or unfold them, and again from the next change of that state; an end folds them again.
  "Show all" replaces its own button, so the focus moves to the first event it revealed (the rows take focus from the script only, `tabIndex` -1).
  The state is the Thread's own when this instance lists it (Settled or Archived by its stage, else its state, so a turn its creator's message, a command or a wake started shows as Working), else what its events say: waiting while a question since its last end is neither answered nor expired, working unless an end is its last event.
  Where the browser does not anchor the scroll (`overflow-anchor` unsupported: iOS WebKit), a card above the conversation's view keeps everything it shows (name, state, question row, events, fold) and takes the changes when it scrolls into view, so nothing above the reading position changes height by itself; elsewhere the card always updates at once.
  With a card on the page, the Thread's `uam thread:` notes are not drawn as lines; without one (an older instance, an older Thread, a Thread past the kept cards, or its starting call outside the loaded history) they stay one `caption` line each.
- **Wake caption** (`WakeCaption`): the turn uam starts to deliver a started Thread's end note is not your message: in the bubble's place, one `caption` `muted` line with a 12px `Zap` in `faint`, "uam woke this Thread: <Thread> finished · 4:36 PM" ("was settled", "was archived"; several Threads joined with "and"), the name a button that opens the Thread and the clock in `meta`; a Thread that could not be created is plain words, "a thread it started was not created".
  It has no Edit and no copy foot, and the reply under it is the wake turn's.
- **Messages between Threads** (`Messages.tsx`): after the conversation, a held message is a `raised` card (the `attention` "Message waiting" chip, sender and receiver with their Projects, the quoted text, **Deny** and **Allow** or **Link and allow**); any other pair is one `Note` line, "Messages with <Thread> · 2 of 6 used · last <status> (<reason>)" with **Deny**, or "declined" with **Reset**.
  A message that settling or archiving a Thread of its pair left undelivered keeps one `Note` line on both Threads, "Message to <Thread> · Not delivered: "<Thread>" was settled" ("from" on the receiver, "archived" for an archive), after the pair is gone and across a reload; the Thread names are buttons that open them.

### Composer
The floating control plane: `raised`, `lg`, the `float` shadow, detached from the pane's foot by the gutters (16px below) and overlapping the transcript's last 40px, which fades out beneath it (the dock's gradient); the transcript's 48px bottom scroll padding clears it, so a row focused near the foot scrolls out from under the fade.
The composer keeps its normal shadow and fill on focus; the caret shows where typing goes.
One surface: the textarea (`chat`, `field-sizing: content`, 56px to 40dvh, to 30% of the visible height while the on-screen keyboard is open) above one control row.
From left: **Attach**, then the pickers; at the right the branch (below), then the actions, with the primary button always last so Stop and the other action rise in beside it and nothing else moves.
A Send that cannot act now is `aria-disabled`, not `disabled`, so hover and focus still show its tooltip saying why ("Type a message or attach a file first.").
A settled or archived Thread's composer is that row alone, 44px on `raised` with the float shadow (owner, 2026-11-09, revamp mock 1): no textarea and no pickers.
From left: `Archive` in `muted` and "Settled" (`ui` 500, `ink`) with a secondary `sm` **Reopen** beside it, the Thread menu's action (an archived Thread reads "Archived" and, in `caption` `muted`, "This thread is read-only."); at the right the model, effort and context, and permissions and execution as one line of `caption` `muted` text ("Claude Haiku 4.5 · Default · 200K · Safe"; values, not controls: its tip and its name list each with its label, the model the latest turn was routed to, and that the Thread is read-only), the live **Tools** button, a hairline, the background tasks, the branch and the time split.
Its warnings (uncertain, rejected, errors), a command's result, the queue and kept attachments stand above the row when there are any.
Once reopened the textarea is back and takes focus.
On a narrow row the text truncates, then the row folds as below and wraps; nothing overflows at 390px.
When the row runs short (side panels open beside the sidebar), it folds in a fixed order, the least important first, each fold keeping the ones before it (`lib/toolbarFold`): Permissions and execution drops the execution word ("Safe"); Effort and context becomes its glyph; Permissions and execution becomes its glyph; both move into the **More** menu; the Model picker becomes its glyph, and so does Tools; and only then does the row wrap: the branch and the time split take a row of their own under it, where the branch's name truncates before anything overflows, while the actions keep the first row's right end (owner, 2026-11-18: on a phone Send stays beside the pickers, with no gap above it).
A folded control keeps its accessible name and its tooltip leads with the value ("Model: GPT-5 mini").
The Model's name may truncate, but only once the other pickers have moved into More and never below 48px (about five letters); it folds to the glyph instead, so no label shows as one letter.
The row refolds when its width or contents change, by one attribute on the row, without rendering the composer.
On a phone the effort/context, permissions and execution pickers fold into a **More** (`Ellipsis`) menu that holds the same groups, the account allowance lives in Usage and the per-turn cost estimate stays in the Tools panel's Context tab; the row stays one row at 420px.
**The suggested reply** is ghost text in the empty textarea, in place of the placeholder: `chat` (`chat-lg` on a phone) in `muted` italic, so it never reads as typed text, in the textarea's own padding, on a layer over it and out of its flow, so it never changes the composer's height; it clamps to two lines with an ellipsis.
Right Arrow or End in the empty box takes it, and so does a `subtle` icon button at its end, an arrow alone named "Use suggestion", on every pointer (its tooltip names Right Arrow).
The textarea's accessible description carries it; the visible copy is `aria-hidden`.

- **Pickers** (on a phone their menus span the viewport less the 8px collision gutters, so a wide menu never hangs off its trigger; the Model's choices are a bottom sheet there instead, as Tools is: head `Cpu` + "Model" + close, each provider an eyebrow section of radio rows with their cost line, opened on the current choice; a choice saves and closes it): Model (`Cpu`, value in `caption`; its tooltip adds "Latest turn ran on ‹model›" when routing differed), combined Effort and Context (`Gauge`, e.g.
  "High · 200K"; effort levels read as words, "Extra high" for `xhigh`, while the value sent stays the provider's; it names only what can change, and for a model that fixes both it reads "Default", disabled, with the reason in its tooltip), and **Permissions and execution**, one menu for how freely the agent acts: a Permissions group (Safe, Yolo) and, where the provider reports execution modes, an Execution mode group under a separator (Interactive, Autopilot, with the objective, reasons and Retry). The Execution mode group shows only while Settings → Autopilot is on, or for a Thread that is in Autopilot (to leave it: Autopilot is then disabled, its description "Off in Settings"); `/autopilot` and a plan's autopilot actions are hidden with it, and a typed `/autopilot` then gets the refusal without the confirmation below.
  Its value reads both, "Safe · Interactive" (the mode as reported, so "Plan" too; "Execution unknown" in its place while the last reading is no longer current and the Execution mode group shows; permissions alone where there are no execution modes), and its glyph is a four-step ladder of how freely the agent acts: Safe · Interactive `ShieldCheck` in `success` (safest), Safe · Autopilot `ShieldHalf` in `warning`, Yolo · Interactive `ShieldOff` in `attention` (unsafe), Yolo · Autopilot `ShieldAlert` in `error` (highly risky; the glyph only, the control stays neutral).
  The menu's first line and the tooltip say the step in words, in the step's tone.
  The pickers are separated by hairlines.
  The combined menu has two named sections; unsupported choices show their reason.
  Model/effort/context changes stay disabled during a turn.
  Permissions can change during a turn.
  A subagent's values remain visible and cannot change; a settled or archived Thread's are text on its one row (above).
- **Tools:** one `subtle` `sm` button after Model for the Thread's context, usage and custom agent, in place of a control each: `SlidersHorizontal` in `faint`, "Tools", the context bar (below, once a limit is reported) and a `ChevronDown`.
  Its accessible name carries the context ("Tools.
  Context 84.3K of 200K tokens · 42%") and its tooltip lists its tools.
  It opens one anchored reader (480px, a bottom sheet on phones) over the dimmed backdrop with the button lifted: the head (`SlidersHorizontal`, "Tools", close) holds a tab row (Base UI tabs, `ui`; the chosen tab `tint-selected` under `ink`), one tab per tool the Thread has, in the order **Context**, **Usage**, **Agent**: Context only where usage is reported or the provider reads a context breakdown, Usage only with native usage metrics, Agent only where the provider selects custom agents; a Thread with none has no button.
  The body has one fixed height (min(440px, 60vh); 60dvh in the sheet) whichever tab shows, so switching never moves or resizes the panel; it scrolls inside.
  Context holds the latest report (used/limit/percentage, "Compacts at 80% (218K tokens)", prompt/cache counts, the Thread's AI units, the per-turn estimate) and, on a provider that reads it, the native breakdown; Usage (owner, 2026-10-22: the budget first, then logical tables that fit) holds **Budget** first: a set budget is a meter (`hairline` track, `accent` fill, capped at full) with "12.4 of 20 AI credits since set · 62%" under it and "stops at 20" at its end, a thinner `hairline-strong` meter for the account quota, its warn notes, and a `secondary` `sm` **Change** (or **Set a budget** without one) that opens the form under the meter and closes it once saved; then **This Thread**: six `tint-well` tiles three across (two on a phone), each a `caption` label, a `title` figure and a `caption` sub line: AI credits (recorded; requests), Model time (calls · share), Local time (runs · share), Tokens in (from cache), Tokens out (reasoning), Code (files; +added in `success`, −removed in `error`), "…" while a read runs and "Not available" where the native read cannot happen, the reason once under the grid (on a closed or inactive Thread Tokens in and Tokens out come from the Thread's session log instead, with their cache and reasoning sub lines only where its records have them, and the reason adds "tokens are from the session log"; Code stays "Not available"), with the section's Refresh and the waiting time in its line; then four native details, closed by default (a `faint` `ChevronRight`, no animation): By model, By agent, Local time by tool (each tool's local time on a thin `success` bar, the top five and the rest folded) and Tokens, each a small table with right-aligned figures; Agent holds the Default agent and the Project's agents as radio rows with their descriptions, disabled with the reason during a turn.
  A tab mounts its body only while shown, so its native read happens on open and stops on close.
  The foot carries `←` `→` tool (with more than one tab) and `Esc` close, and the tab's note; arrow keys move between tabs, Esc closes and returns focus to Tools.
  The panel keeps the last tab chosen; `/context` opens it on Context.
  A change of Thread, conversation, selection, stage or open state closes it.
- **Context bar:** a flat 36×4px bar (`hairline-strong` track, rounded) and its share ("42%", `caption` `tabular-nums` `muted`) on the Tools button, absent until the conversation reports usage; the last report stays on the button across a reopen and a restart until the next one, and a model change clears it.
  The fill is `accent`, `attention` at 80% and `error` at 95%, where the share gains the word and the tone: "84% context", "96% context".
  A 1.25×8px tick in `ink` crosses the bar where the conversation starts compacting (the open conversation's threshold, else Settings → New threads, 80% by default).
  A bar, not a ring: the Working mark is the only ring on screen (owner, 2026-11-26, composer mock B). A phone, or a row folded to `model`, keeps the bar (28px) and drops the share; the button's name keeps it ("Tools. Context 84.3K of 200K tokens · 42%").
- **Credits:** only when the provider reports usage.
  A quiet chip shows remaining allowance, `attention` at 20% and `error` at 5%; the popover shows used/entitlement, a future reset date, Thread AI units and stale state.
  The adjacent input-cost estimate uses current context, cache-read prices where known, and long-context pricing where applicable.
  It excludes output and stays absent when prices or context are unknown.
  Model choices carry the same estimate and reported cost tier/discount.
- **Background tasks:** the Thread's background shells, after the pickers and only while it has any: a quiet chip with the `Terminal` glyph (`accent` while any runs, else `faint`) and how many run in words ("1 shell", "3 shells"; a phone, or a row folded to `model`, keeps the number), or the `Terminal` glyph alone once none runs or the status is unavailable ("Background tasks: 1 running", "Background tasks: 0 running" as its name and tooltip, so the number and the name agree).
  A click or tap opens an anchored reader above it (up to 384px, the chip lifted above the dim, a bottom sheet on a phone; the list scrolling past 256px): its head "Background tasks" with how many run (or that the status is unavailable), each shell's description, its status in plain words (Running, Idle, Completed, Failed, Cancelled, else the reported word; the trigger's count already says how many run, so no chip), its command in `code-sm`, **Output** on a shell whose output can be read (the provider reports which; a Copilot attached shell has none), and **Stop** on a running one, which confirms first (Confirmations), then the Esc keycap foot. A shell the provider refused to stop keeps its row and status, has no **Stop**, is not counted, and says in one `caption` line under its command that UAM cannot stop it.
  **Output** closes the reader and opens the shell's output in the command output panel (`SquareTerminal` + the command): mono `code-sm` lines read from the start, 8 KB at most a read. While more waits, **Load more** and **Jump to latest** under the text; Jump to latest replaces what was read with the newest chunk, under the `muted` caption "Earlier output was skipped.", and the view moves to its end; once caught up with a running shell, the caption "Running. New output appears here." and a read every two seconds while the panel is open and the page visible, which keeps the view at the end only for a reader already there; at the end of a finished one, "End of output.". Output that cannot be read says so in one `caption` line ("This command’s output cannot be read here.", "The rest of this output is no longer kept.", or for a finished shell with nothing to show "No output. The command printed nothing, or its output is no longer kept."); a failed read shows its error with **Try again**.
  Unknown status says so and disables Stop.
  It stays on a phone, where the row still fits.
- **Project strip:** lives in the Thread header (branch, then the Changes opener with its count, or the no-Git warning in place of Changes and Files); the composer carries none.
  The Changes opener remains available on read-only Threads, and closing Changes returns focus to it.
- **Branch** (on the control row, left of the actions, 28px; it never spins; owner, 2026-11-09, revamp mock 2: the 32px row under the composer is gone and the composer sits 12px above the pane's edge): every fact once.
  First, where the Thread runs: in the Project folder the branch dropdown alone (`GitBranch`, the name in `ink`, `ChevronDown` in `faint`; it opens the branch menu, plain text when the Thread cannot switch), in its own worktree "Worktree" in `muted` and the branch in `ink` behind `FolderGit2`, read-only, the whole branch and the path on its tip (the folder, named for the branch, is left out).
  No "Current branch" label.
  A draft offers a segmented **Project folder | New worktree** (`Folder`, `FolderGit2`) before the branch dropdown, in a 32px row under its composer (`ComposerFoot`), outside the composer's surface.
  The routine form's **Runs in** field is the same control, for every run of the routine (owner, 2026-11-10): the same two segments, and in New worktree the same source branch dropdown.
  In Project folder it has no branch dropdown, since a run nobody watches takes the folder as it is; a `muted` `caption` line under it says what the choice does, and in a Project without Git the segments are off, on Project folder, with the reason on that line ("Not a Git repository: a run cannot have its own worktree.").
  A routine's card says the same in a **Runs in** row: "Project folder", "New worktree" or "New worktree from main".
  What the turn waits on now is not here: it is the status strip's live line (owner, 2026-10-21, r13 A).
  The time split is not on the row: Tools → Usage shows it (owner, 2026-11-26, composer mock B).
  The branch's name is capped at 192px with its picker (plain text carries the whole name in its `title`); when the control row has wrapped the name truncates further, so nothing overflows at 390px.
- **Actions** at right: while a turn runs, **Stop** (a round ink button like Send, square glyph; red is for errors and destructive confirmations, never a control at rest), then one primary split pill of two `icon-md` halves (44px on a coarse pointer) joined by a 1px `on-primary` rule: a glyph with no visible text, named (`aria-label`) and drawn for what Enter does (the setting: **Send now** (steer) by default with `ArrowUp`, the same arrow as Send, since it goes at once; or **After this turn** (queue) with `ListEnd`, the waiting strip's glyph, since that is where it lands), and a `ChevronDown` half ("More send options") that opens a menu above it holding the other action, in words, with its shortcut; on a phone it stays on the toolbar's row, wrapping under it only when the row cannot hold every 44px target.
  Otherwise **Send** (round primary, `ArrowUp`).
  Every action is a glyph; its name is for screen readers and its tooltip, which says what it does and carries the shortcuts: Enter does the named action, Ctrl+Enter (⌘+Enter on a Mac) the other, Shift+Enter adds a line.
  Up from the first line (or an empty textarea) recalls the Thread's previous prompts newest first, shell-style, with the caret at the end; Down from the last line comes forward and, past the newest, restores the draft, as does Escape.
  Editing a recalled prompt makes it the draft; chips and uploads are untouched.
  An open inline picker takes Up and Down first.
  When a steer is impossible (the provider cannot steer a running turn, or the draft's model settings differ from the turn's) Send becomes After this turn and Enter queues; Send now stays in the menu, disabled, with its reason under it, and a note above the textarea says why.
  Read-only Threads show no send controls.
- **Answer mode:** while a question with one question waits on the open Thread, the composer is its one place: the question is the composer's extension, above what answers it, on the same surface.
  From the top: the `chip-attention` with the `MessageCircleQuestion` glyph ("Needs answer", the card's cue), the question as markdown in `ui` (its header in `caption` `muted` above it), and its choices as selectable rows (a radio, or a checkbox where several may be chosen; 32px, 44px on a coarse pointer; the chosen row fills `tint-hover`); the chosen option shows there and nowhere else; the chosen radio's row ends in "Click again to answer" ("Tap again" on a coarse pointer, `caption` `muted`), and choosing it again sends it, so a recommended option is one click away and any option two.
  Where several may be chosen the chip row adds "Choose any that apply" in `caption` `muted`; for Copilot, whose `ask_user` has no such flag, the adapter marks a question whose text ends in "(Choose any that apply)" (the convention the Thread prompt and the `uam` skill give the agent), drops the marker, and hands the CLI the chosen labels joined by ", " as a free-form answer.
  Every question takes a typed answer (Copilot's `ask_user` accepts one even when the agent sent `allowFreeform: false`), and the answer is exactly one of the chosen options or the typed text: typing clears the chosen options, and choosing an option clears the typed text.
  An option whose label ends with "(Recommended)", in any case (the first, if several do), arrives chosen, else the first option of a single-choice question (a "choose any" question starts empty), once per question: a change, or a clear by typing, stands, and its label shows and is sent as offered.
  The question and its rows scroll inside a box capped at min(240px, 30dvh), never the surface, with no mask; a fading rule separates them from the textarea.
  The placeholder reads "Type your answer…" when nothing is chosen and "Or type your own answer…" when an option is ("Choose an option above…" for a question that takes no free text).
  The action row reads Stop · Decline · **Answer**: Decline is a round `icon-md` `danger` button with the `X` glyph, named "Decline" ("Decline to answer this question" its tooltip), that rises in beside Stop and leaves with the question (the same enter and exit as Stop); the primary is the round Send, named **Answer**, with `ArrowUp` (Enter; Ctrl+Enter does the same, Shift+Enter adds a line; the send-mode setting does not apply), enabled by a chosen option, or by typed text where free text is allowed.
  Nothing goes with an answer: Attach stays visible, dimmed and `aria-disabled` with "Answer the question first." as its reason, a dropped or pasted file is refused with the same words as a `warn` note (no drop overlay), and `@`, `/` and `$` open no picker (an answer is plain text, never a file or a command). The one exception is a question whose provider advertises image support (Copilot CLI 1.0.116+ sends limits on `ask_user`): Attach, paste and drop then take images of the advertised types, alone or with the answer, other files are left out with "An answer takes images only." as a `warn` note, and the service checks each image against the question's type, size and count limits.
  The mode has its own buffer: the Thread's draft is parked when the question arrives, is what the storage keeps meanwhile, and comes back when the question resolves, however it resolves (answered, declined, withdrawn, answered from another tab); an answer left unsent stays only where the draft was empty.
  Sending: the typed text is the answer, else the chosen options.
  A 409 or 410, on Answer or on Decline, shows the card's wording as a `warn` note here.
  A question arriving on a desktop focuses the composer when nothing else holds focus, never on a touch screen.
- Notices (uncertain, rejected, errors) sit in a strip above the textarea (above the one row of a settled or archived Thread), separated by spacing alone; the queue is a disclosure strip with numbered rows, a per-row edit (a pencil: the row's text becomes a Textarea with ghost **Cancel edit** and secondary **Save**) and cancel, Resume and Clear.
- **Waiting line:** a request out of view (a subagent fills the pane, or the conversation is scrolled away from its foot) is one `raised` `md` row above the composer, on the `raised` shadow, in `caption`: "1 request" or "N requests" in `attention` `tabular-nums` (never "waiting", the queue strip's word), then up to three rows of the kind (`ink`), who asked (`muted`, left out on a phone) and what is asked on one truncated line (`body`), "and N more" beyond them, and a `secondary` `sm` **Show** at its end, which returns to the Thread's foot where the request is answered.
  It answers nothing, and never shows while the request itself is in view: a request is said once per place.
- **Arrival guard:** a request that arrives over a draft takes no Enter for 600 ms, a card that just appeared takes no Enter or Space for 600 ms, and a card never puts focus on an action (a form card focuses its first field).
- **Edit strip:** while a past prompt is edited, a flat strip above the textarea: the `accent` pencil, "Editing your prompt from 10:42" in `ink`, what sending removes in `caption` `muted`, a `sm` Segmented (**Conversation only** first and chosen by default, **Conversation and files**), and an `icon-sm` close; under it one `caption` line names the files that Conversation and files restores (`mono`, `body`; a file outside the project in full with "(outside the project)" in `warning`), twelve at most and "and N more".
- **Inline pickers:** typing `/` or `$` as the first character or `@` at the start or after whitespace opens a level-2 listbox above the textarea, full width on phone and 440px from `sm` up, max height min(300px, 40dvh).
  Rows are 30px (44px on touch); the highlighted row is `hairline` under `ink`, its secondary text a step darker (`muted` to `body`, `faint` to `muted`) so it stays readable there; `/` groups rows under Commands and Skills, `$` offers only Skills, and `@` lists files and folders in `caption`.
  Focus never leaves the textarea, which drives the list through `aria-activedescendant`: Up and Down move, Enter or Tab picks, Escape dismisses.
  Loading, empty, and reason lines (for example, an unavailable provider catalogue) sit inside the popover.
- **Ask aside (`/btw`):** `/btw` is the first command in the `/` list wherever the Thread can take an aside (the provider answers asides, the Thread is not read-only, and it is not a new Thread); while the conversation is closed the entry is dimmed with "Ask aside needs the Thread's conversation open.
  Send a prompt to open it first."
  Its question is optional: Enter with `/btw ‹question›` asks aside instead of sending (Send reads "Ask aside"), clears the composer and opens the **Thread's asides reader**; a bare `/btw` (Send reads "Show asides") only opens it.
  The reader is an anchored reader on the composer (up to 640px, a bottom sheet on phones) over the dimmed backdrop: head `MessageCircleQuestion` + "Asides in this Thread" and "‹n› asides, oldest first.
  Answered from this conversation with its current model, without tools.", one eyebrow section per aside (its clock time, then "while the agent worked" or "after the turn ended" in `muted`), and the foot `Esc` close, `/btw` ask another and an `Info` tip, "Never sent to the agent.".
  It lists every aside kept with the Thread, oldest first, scrolled to the newest: each the question as typed (`ui` `ink` medium, `code` spans as code, long ones clamped) and its answer as Markdown, "Waiting for the answer…" in `caption` `muted` while it waits (words, no ring), or the error in `error`.
  With none yet it says "No asides yet.
  Type /btw and a question to ask one."
  Asides never interleave with the transcript: each turn with asides gets a **btw chip** in its reply's foot (`MessageCircleQuestion` + "btw" + the count, `stamp`, on `raised`; it keeps the foot in view like a todo count), or in its message's foot while the turn runs or if it ended without a reply.
  The chip shows the one ring while an aside of that turn waits.
  Pressing it lifts the chip above the dimmed page and opens the same reader under it, "Asides in this turn", with that turn's asides oldest first and no facts line.
  Esc or close hides a reader; a question still waiting goes on and lands in the history.
  One aside waits at a time; leaving the Thread drops it, and a failed one stays in the page only.
  A new aside carries up to five of the newest kept ones as context in its question, the oldest dropped first to stay within the service's 16 KiB; no reader shows that wrapping.
- **Command outcomes and execution:** alias search and literal argument choices reuse the inline picker.
  Disabled commands carry a reason and never fall through as prompts; catalogue failures hold slash input with Retry commands.
  Command results use a compact composer strip for text or explicit subcommand choices, or open existing controls.
  The strip holds only confirmations and choices, one short line or a list to pick from; a native command's longer output (Markdown, or text of more than one short line: `/context`, `/usage`, `/env`, `/skills`) opens in the **command output panel** instead, a right side panel like Files (`SquareSlash` + the command, a close button; inline from the side-panel breakpoint, a sheet below it) that replaces the other right panels and is replaced by them, so the composer never grows with it.
  A press in the composer leaves it open (the next command is typed there), a press on the conversation's empty canvas closes it with the other inline panels, and closing it returns focus to the conversation only when focus was inside it; a polite status line says where the output went.
  Its plain output is terminal output: it keeps its line breaks and is set in `code-sm` mono like a tool's output; Markdown output renders as Markdown.
  The body is a labelled, keyboard-reachable scroll region; a new run replaces the output and starts at its top.
  Execution mode shares the Permissions and execution menu in the composer toolbar; its group shows objective state, reported turns, credits, limits and reasons.
  Unknown observations stay qualified.
  Stop remains available during autonomous continuation, including between turns, and never optimistically claims completion.
  Safe/Yolo remains the separate permission policy.
- **Chips row:** picked `@` files and uploads sit in a wrapping row above the textarea.
  An upload chip is a 44px `sunken` well holding a 36px thumbnail (or the kind's glyph), the name, and its state: `Uploading… 42%` with a 2px `accent` bar along the bottom edge, size and kind when done, or the refusal in `error` on an `error-wash`.
  A file-reference chip is a smaller chip with `@`.
  Each chip has a remove button.
  Queued prompts repeat these as 20px caption chips.
- **Attach:** a subtle `Paperclip` icon button opens the control row at the left.
  Its tooltip gives the model's media gate and the limits (images 3 MiB, PDF 10 MiB, text 256 KiB, 5 per message).
  It never disables for the model, since text is always allowed: the gate narrows the file picker and the tooltip names it.
  Once a message holds the most uploads it can carry, the button stays visible, dimmed, `aria-disabled`, and says why.
  Read-only Threads show no composer controls, so no Attach button.
  Paste and drag-and-drop also work; while files are dragged over the composer, a `raised` overlay with an inset dashed `accent` outline shows "Drop to attach" and the same note (`fade-in`).
- **Transcript attachments:** a user turn's images render as thumbnails up to 160px high; hover lifts the shadow and scales the image to 1.02.
  Clicking one opens the lightbox: a `raised` surface (`lg` corners, `modal` shadow, 12px padding) on the see-through `scrim` holding the image (max 94vw by 1400px, 78dvh, `sunken` fill for transparent images), its name and details above with the close button, **Open original** below; a press outside the surface closes it, and it scales from 0.98 and fades (`slow`).
  Other files are 32px chips with glyph, name, and size that open the stored copy; without a stored copy the chip is inert.
  A PDF the provider did not pass to the model as a document (`not_native`, from the provider's own record of the message) adds one `caption` `warning` line with `TriangleAlert` under the chips: the agent got the file to read with the tools on this machine instead, which can miss scanned pages, images and layout, or fail without a PDF text tool.
  Images, text files and a PDF the model received get no line.
- Phone: the control row stays one row (More menu, glyph faces); controls have 44px coarse-pointer targets and the textarea is 16px.

### Since you left and the evidence review
**Since you left** is one line under the Thread header, outside the scroller, on an `info-wash` `md` strip: the `History` glyph in `info`, "**Since you left** (42 min): …" in `ui` `ink`, then **Jump to where you stopped** (`subtle`, `info`) and a dismiss ×.
It wraps to two lines on a phone.
It is built from the Thread's own record only (lib/evidence.ts).
**The evidence review** lives inside the Changes side panel after a completed turn.
The branch-named Changes button always opens that panel directly.
One button contains the branch icon, branch name, file count and status dot; there is no separate branch label or dot button.
The dot is always present: steady `faint` grey when nothing needs review, steady amber `warning` when files have changed or evidence is available; it never pulses.
Narrow headers keep the branch icon, file count and review dot.
A collapsible, scrollable evidence section above the file list is titled "Finished — check the evidence": a `warning-wash` chip counts unverified claims, followed by checks with commands, results and **Show output** (the main agent's and its subagents' alike: a subagent's result line ends "by subagent ‹name›", or "by a subagent" when the Thread no longer holds its record, and Show output opens that subagent's call; identical checks, the same kinds with the same outcome, share one row with a count, "Ran the tests ×4", that expands to each run in turn order with its own command, result and **Show output**; failing rows come first), claims with what backs them, and files changed in the turn.
A piped pytest run whose recorded output ends in pytest's own summary line ("4 passed in 0.01s") passes or fails on that line, since that line counts the whole run; other runners' piped output stays unclear, since their counts span lines a pipe can drop.
Evidence takes at most 35% of the panel height.
Commit messages, file selection and commit actions remain in Changes.
No model writes any of it.

### Menus, context menus, tooltips, selects, dialogs
All Base UI.
Menus: `raised`, `md`, 4px padding, the `float` shadow (its ring is the edge), 30px items (44 on coarse pointers), highlighted item one surface step, destructive item in `error` with `error-wash` highlight, disabled items dimmed with their reason in `caption` beneath (items in a row disabled for the same reason, such as Settle and Archive on a busy Thread, show it once under the last, and it describes each of them through `aria-describedby`), groups separated by a fading rule.
A menu never leaves the screen: taller than the room beside its trigger (a phone), it is capped to that room and scrolls.
A menu of choices (Model, Effort, Permissions) opens with its checked item highlighted, not its first, so Enter right after opening keeps the setting.
They scale from 0.97 and fade over 100ms from the transform origin, as do popovers, the selects' lists and tooltips.
Context menus open at the pointer (long-press on touch) and hold exactly the items of the matching "…" button.
An item's action runs once the menu has finished closing, and an action that takes focus itself (inline rename) tells the menu to leave focus alone (`takesFocus`), so the menu's focus return never undoes it.
Tooltips are `ink` on `on-primary`, 400ms delay, no delay while another is open; they are never the only name of a control, and while open a tip describes its trigger (`aria-describedby`) unless the trigger has its own description or the tip only repeats its name.
Selects (project dialogs, Settings) are filled `sunken` triggers like inputs and open below with a check on the chosen row.
Dialogs: `raised`, `lg`, 20px padding, 440px max (560px, `--spacing-sheet-wide`, while Add project browses folders), the `modal` shadow on the backdrop, scaling in from 0.97 with the backdrop's fade; a close button in the title row; on phone they become a bottom sheet with full-width buttons.
A dialog is never taller than the viewport (its part above an on-screen keyboard) less its 16px gutters: the title row and the footer (Cancel, the primary) stay and the body scrolls between them.
Confirmations (`AlertDialog`) focus **Cancel** first; Archive and Delete always confirm.

### Scrolling

Nothing on screen scrolls sideways, at any width:
- Every scroll area scrolls down only (`overflow-y-auto overflow-x-hidden`).
- Content that could widen a scroll area wraps instead: code blocks, tool input and output, file previews, the diff's code and request commands.
  All of these break anywhere.
- Table cells wrap between words only, so an identifier (`Inventory.restock`) stays whole; a table wider than its message scrolls sideways in its own keyboard-accessible box, never the page.
- The terminal fits its columns to the width.

Vertical scrollbars are thin, with no track and no buttons.
The thumb is faint (`hairline`) and darkens to `hairline-strong` while the pointer is over the scroll area or the thumb, or focus is inside the area.
Only its colour changes, so nothing moves. iOS draws its own overlay bars.

### Floating panels

Popovers and dialogs that carry more than one value are floating panels (components/ui/panel.tsx), read with the most useful thing first:
- **Head:** on the panel's surface with no rule; its fill starts 1px down, so a head flush with a reader's top edge leaves that surface's top highlight showing (Dark).
  Once the body scrolls beneath it, a short fade fades in below its edge, as the pane header does.
  It holds the way up or the title, the key value or state beside the title, and one line of facts.
- **Sections:** an `eyebrow` label in `muted` (uppercase), a `caption` `muted` line beside it, and an action at the end.
- **Long inputs:** collapsed to about three lines.
  The last lines fade into the surface under an overlay, never a mask.
  **Show the whole <noun>** opens them.
- **Foot:** a fading rule above it, key hints as keycaps at the start, and quiet side actions at the end.

Dialogs use the same head fade and foot rule.
Panels animate only opacity and scale.

### Confirmations
Every destructive action goes through an `AlertDialog` (`ui/dialog`; the state of one confirmation is `useConfirm`, which keeps its target through the exit so the copy never changes on screen).
It opens beside the control that asked for it, a modal popover (the level 2 surface, scaling in from 0.97 over `fast`) anchored to the last activated element, below it and flush with its end, so the pointer has nowhere to travel; a menu item's menu has closed by then, so its trigger stands for it, and a context menu's row stays the anchor.
Focus is trapped, a click outside cancels, and nothing dims.
On a phone, or once that control has left the screen, it is the centred dialog on the backdrop.
The copy is the same in both: the title in `ui` 500 `ink`, the consequence in `caption` `muted`, a fading rule, then the `sm` buttons at the end.
Destructive means data is lost or a running process is killed: **Delete thread**, **Remove project**, **Remove provider** and **Remove model** (Settings, custom models), **Cancel** a queued prompt and **Clear** the queue (their text is not kept; the dialog quotes the prompt), **Stop** a background task (it kills the shell; the dialog names the command), **Stop** a subagent (its work ends; the main agent gets no result) and **Unpin** a pinned chart (its saved command and rows are removed; the chart stays in its thread).
**Close conversation** and **Archive** confirm too; an archived Thread can return to Finished through **Unarchive**.
The copy is one shape: the title names the verb and the object ("Remove provider ollama?", "Stop subagent “Survey templates”?"), the description is one line on the consequence, the confirm button carries the verb in `danger` (a `sunken` fill), and **Cancel** (or **Keep**, where "Cancel" would be the action itself) takes focus first, so Enter never destroys by accident; Escape cancels.
One confirmation guards a risk rather than a loss: switching into **Yolo with Autopilot** (picking Yolo while autopilot runs, Autopilot while in yolo, a typed `/allow-all`, `/yolo`, `/permissions on` or `/autopilot` that lands there, or approving a plan with an autopilot action in yolo) asks "Switch to Yolo with Autopilot?" with **Switch**; the other three steps switch at once.
Nothing else confirms: **Stop turn** and Esc stay instant (they only interrupt, and the Thread can continue), a hidden model is a switch, and **Log out** is a click in **Settings → UAM and access → Access** (its This browser row), shown only when the server requires sign-in.
The sidebar has no Log out action.

### Folder picker
**Default project location** lives under **Settings → Projects & worktrees → Folders**.
It is saved on the selected instance, shared by its browsers.
An existing absolute directory starts Add project browsing there; an empty setting uses the service user's home.
A typed or recent project path takes precedence.
Browse opens the shared folder picker on that instance, starting at the field value; in a folder with more than 1,000 folders it shows **Filter folders**, which, like typing a name the list does not show, asks the server.
New folder creates a directory there; Use this folder saves the setting immediately and closes the picker.
Enter saves a manually typed path, including an empty value to restore home.
A failed save retains the chosen or typed path for retry.
Closing the picker leaves the setting unchanged.
The setting does not move existing projects.
Connected instances advertise `project-location-v1`; older instances do not show this setting.

Add project follows the approved **D: Guided steps** design in the shared 560px dialog.
**Choose folder** opens the selected instance's folder browser immediately at its default location.
The Instance select appears when connected instances are available; switching it clears the old path, selection and project name.
A **Folder path** field and **Open** action accept explicit paths, **Filter folders** narrows the current listing, and **Recent folders…** opens a recent path from the instance on screen.
An older instance without `files-v1` keeps a typed-path form.

The first step's footer shows the target path, **Cancel** and **Continue**.
Continue opens **Review project**, which shows the instance, full folder path and optional Project name.
**Back** restores the browser's listing, selection and filter and keeps the name.
Only the final **Add project** creates a project; an already-added directory selects its existing project.
The shared dialog keeps its header and footer visible while the body scrolls on phones.

- **Breadcrumb.**
  The folder being shown as `caption` segments, root first, each a 24px button (44 on coarse pointers; `muted`, the last `ink` with `aria-current="location"`), `/` separators in `faint`, wrapping when deep.
  At its right, a **Show hidden** toggle (`EyeOff`/`Eye`, ghost, `aria-pressed`) lists the folder again with dot-folders (`hidden=1`).
- **The well.**
  A `canvas` well (`sm`), fixed at `--spacing-picker` (min(320px, 40dvh)); on phone `--spacing-picker-phone` (40dvh).
  Its `role="listbox"` contains `role="option"` rows: a Folder glyph, the name, git and symbolic-link marks.
  Hidden names are muted.
  Rows are 32px (44 on coarse pointers); the selected row is raised.
  Each row is one button; the chevron at its end opens the folder.
  Status lines sit outside the listbox.
- **Selection is the target.**
  A click selects; a double-click or chevron opens.
  The target is the selected folder, or the current folder when nothing is selected.
  Navigating or filtering clears the selection.
  Continue stays disabled during loading, creation, listing errors, or while a typed path has not been opened.
  Explicit and recent paths report errors instead of silently selecting a different folder.
- **Folder actions.**
  **Up** is disabled at root.
  **New folder** opens an inline name field with Create/Cancel controls.
  Enter creates the folder on the selected instance; success selects it, clears the filter and shows it even when hidden.
  Creation errors stay beside the field.
  Settings retains **Use this folder**, which saves the default immediately and closes the inline picker.
  There is no separate Save button.
- **Keyboard.**
  Focus rests on the listbox: arrows move selection, Home/End jump, Enter opens, Backspace goes up, typing jumps to a name.
  Ctrl/Cmd+Enter advances a ready project target to review, or uses the folder in Settings.
  Escape cancels the New folder row first; otherwise it closes the project dialog or Settings' inline picker.
  Review focuses Project name; Back returns focus to the preserved listbox.
- **Quiet states.**
  Initial loading shows the Loading line; subsequent requests dim the previous rows.
  Empty listings say "No folders here" and filters with no results say "No matching folders".
  Unreadable or missing folders retain navigation and explain the error.
  In Settings, an invalid starting field falls back to the instance's default location, or home when unset.

### Buttons and inputs
Primary is the `accent-fill` with white text and the `highlight` inset (owner, 2026-11-22, Tactile); `ink` is the neutral strong fill, used by the composer's Stop; secondary is a filled `sunken` surface with no edge (`tint-hover` on hover, `hairline` pressed); ghost has no fill; danger is `error` text with `error-wash` hover; link is an action in words ("Show all 12 lines", "Open current changes"): `caption` `accent`, no fill, underlined on hover, 24px tall at every size with an invisible hit area (32px, 44px on a coarse pointer); icon buttons are 28px (32 in headers) `muted` glyphs.
Disabled is 45% opacity.
Inputs and select triggers are 36px filled `sunken` surfaces with the inset `well` ring and no edge; text fields keep their normal fill and shadow on focus, with no outline, highlight or glow, and the caret shows where typing goes; select triggers keep the 2px keyboard ring. `aria-invalid` draws a 1px `error` ring.
Labels sit above in `caption` `muted`.
Text-entry focus uses the caret without an added surface highlight, per the owner’s 2026-10-11 request.
Validation rings remain visible.

### State marks
| State | Mark | Row word | Chip |
|---|---|---|---|
| working / starting | sidebar row: quiet 14px ring, `accent`, 1s linear rotation; Thread header: a still 6px `accent` dot (the live line on the strip has the pane's one moving mark); still under reduced motion (Motion: Match system) | Working / Starting | "Working" `accent` |
| wrapping up (working at its budget, `budget.wrapping_up`) | the working mark, unchanged (no second spinner) | Working | "Working" `accent`; its hover says it is wrapping up: tools are denied and the agent is writing a handoff |
| needs permission / answer | shield or question bubble, `attention`, still | Needs permission / Needs answer | the filled tag: `attention` on `attention-wash` |
| compacting | the working mark; the strip's live line says "Compacting the conversation" | Working | "Working" |
| completed | circled check, `success` (green); unread sidebar rows use an eye, `badge-teal` | Finished (unread or not) | "Finished" in `muted` beside the green glyph; its hover names what the turn found failed (tests fail, a claim contradicted) |
| cancelled | square (`CircleStop` in `warning` in the Thread header when it was not your Stop), gray | Stopped | "Stopped", or "Stopped: credit limit" and the like when it was not your Stop (Status line), `muted` |
| failed | warning triangle, `error` | Error | "Error" `error`; its hover names the cause when the provider gave one (Rate limit reached, Sign-in needed, No access, Out of quota, Context full, Blocked by policy, Provider error) |
| interrupted | pause, `warning` | Interrupted | "Interrupted" `warning` |
| idle | clock, gray | Idle | "Idle" `muted` |
| closed | clock, gray | Idle | "Idle" `muted`; its hover says the conversation is closed, or that a new branch starts with your first message |

The Chip column is the state label of a row and of the Thread header (State labels under Thread row); the header uses the sidebar's glyphs at every width, and a phone shows the glyph alone, in its tone and with no fill.
Only the attention tag has a fill.
A failed Thread's conversation ends in one `error` Note (`role="alert"`): the cause in medium weight and the one thing to do ("Rate limit reached. Wait, then send your message again."), then the provider's own text in `muted` on its own line, unless its notice in the conversation already holds it; with no known cause the line is "Turn failed: <the provider's text>", as before.
Chrome icons are lucide, 12–16px, at one 1.5 stroke (`LucideProvider` in `UamApp.tsx`; a mark that sets its own heavier stroke keeps it).
The Copilot provider mark uses its official Primer SVG.
The working mark is one component (`WorkingMark` in `common.tsx`), and model work has its own, a 7px `ink` dot that breathes (`BreathingDot`, opacity and scale).
Besides the sidebar row's state glyph, exactly one ring turns in the pane: the status strip's **live line** (below), the one place that says what happens now (owner, 2026-10-21, r13 A).
The Thread header says "Working" beside a still dot; a running tool step and a running subagent's row carry the **step dots** instead (`StepDots`: three 3px `accent` dots in a 14px box that light in turn, opacity only, 1.2s; still under reduced motion; owner, 2026-10-26), a mark that moves without reading as a second ring; whatever else runs is still and says so in words and colour: the background tasks' "Running" chips carry a still `accent` dot, the status strip counts running subagents in a still `accent` block ("● 2"), and the background tasks' toolbar chip turns its glyph `accent`; a call waiting to start is a still dashed circle, a thought still streaming in the timeline is a still `accent` dot by "Thinking…", the turn's `btw` chip shows an `accent` hourglass while an aside waits, a Thread setting saving beside Send says "Saving…", and a stop says "Stopping…" there from the press until the turn ends (the provider may take seconds to wind down).
Buttons and request loading reuse `Spinner`; the adjacent label names the operation.
Input and finished states never move.
The foot of the transcript, where new output lands, holds the **live step**, the call in progress unfolded, and nothing else: no label, no verb, no mark.
A call running is its tool row (name, argument; the same row as in the timeline, so it expands and has its menu), alone: its newest output lines, and a streaming thought's text, are the status strip's peek (below), never the foot.
Each step rises in (`rise`, transform and opacity); when it ends it leaves the foot and the turn line counts it, and the next step takes its place.
Once a turn has shown a live step, the foot keeps that room (one step row: 24px, 44px on a coarse pointer) until the turn ends, so a step folding into the turn line never pulls the transcript up and stick-to-bottom never jumps.
A call waiting for permission or an answer, a question and a subagent's `task` call are not unfolded, and the foot names nothing: the live line says "Needs you", and their cards and rows stay where they were.
Between steps the foot stays, blank; it grows in when the turn starts and folds away when it ends through the height collapse, leaving only the turn line.
A subagent's transcript in its panel keeps its own foot with the same live step, blank between steps.
There are no filler verbs.

### Status line
One quiet strip just above the composer (32px; 44px on a coarse pointer), in the dock's 40px overlap and outside the scroller, so it stays in view at any scroll position and on any history page, and coming or going never moves the composer or the transcript (no scroll writes).
It spans the composer's width, aligned with its left edge, on a `canvas` fill that keeps the fading transcript from showing through, `tint-hover` on hover, with no edge or shadow.
Counts on it are **blocks** (components/ui/blocks.tsx): a 20px row of joined cells with `sm` corners, each a glyph and a number in `caption` 500 `tabular-nums`, a stage with nothing in it left out; its words are the cell's title and screen-reader text.
A block is a fact, so its fill is neutral (`tint-hover`) and its tone is on the glyph, with the number in `ink` (owner, 2026-11-09, revamp mock 5 L2: only a state that waits on the owner is filled); a warning, error or attention cell also sets its word in the tone, and a cell with no glyph carries its tone on the word.
Chips (`Chip`, the file chip aside) have `sm` corners like the blocks and the buttons.
It is three sections on one row (owner, 2026-10-22): the **todo** and **todo history** buttons at the left end, the **progress line** centred in the room after them, and the **subagents** button at the right end, with the **jump arrow** between the progress line and the subagents while the reader is away from the bottom.
The todo button is there while the Thread works and while it is idle (owner, 2026-10-22, S2a), except idle when the latest turn's card already states the same counts (each fact once per view, 2026-11-04), whenever the Thread has a todo list with rows: the one the agents keep (Copilot's session `todos` table, which uam asks them to keep), or, for a closed Thread whose list uam cannot read, the last list uam kept when a turn ended (`todos.json`, read once with the history): `ListChecks` and the counts as one sentence, "3 of 6 done · 1 in progress · 1 blocked" (`caption` `muted`, "3 of 6 done" in `body`, the blocked part in `warning`; a stage with no rows is left out, rows to do are the rest of the total, and counts kept before uam split in progress from to do add "· 3 open"; a phone reads "3 of 6 · 1 blocked"; owner, 2026-11-26, composer mock B); it opens the **todo reader** (below).
Beside it the **todo history** button: `History` and "3 turns" (`caption` `muted`; a phone reads "3"), the turns that changed the list (the timings with todo counts), there whenever there are any, working or idle; its name is "Todo history: 3 turns changed the list.
Show the history" and it opens the **history reader** (below).
The progress line is one slot.
While something is live the slot is the **live line**, `[mark] phase · detail · elapsed` in `ui` (phase `ink`, detail `body`, the elapsed `tabular-nums` `muted`, to the second: "41s", "1m 04s"), from `turn_activity.phase` and the main agent's newest items (`liveLine` in `StatusLine.tsx`): "Thinking" (breathing dot) while a thought streams in the model call; "Writing the reply · 52 tok/s" (breathing dot) while the reply streams, its rate from the turn's tokens; "Waiting for the model" while the call has sent nothing back, breathing until 60s, then a still `Clock` with its words `muted` (a wait, not work); "Running go test ./… · 41s" (the ring; the command's newest output lines are the peek's, never on the line; a call on a running background shell, a `read_bash`, counts from the shell's start, so the line and the shell's row in the live rows agree, both in whole seconds); "Reading 3 files", "Editing …", "Searching …" (the ring); "Waiting on you · 1m 12s" in `attention`, the phase 600, behind a still `ShieldQuestionMark`, while the Thread waits on a request shown where it is answered (the card or the composer says what is asked, so the line keeps only the wait's clock, which nothing else shows); "Needs answer · review plan · …" for a plan review, and "Needs permission · approve bash · …" when the request itself is not loaded; "Waiting on 3 subagents" behind a still `Workflow` while only subagents call the model or run tools (the main agent has no call of its own running); "Compacting the conversation · 18s" (breathing dot, `ink`, no violet).
Between a tool's end and the next model call nothing is live for a moment: the last live line holds for 1.5s, so the strip does not blink.
The mark pauses while the line is off screen and is still under reduced motion; a phone hides the elapsed.
While the live line shows, the current todo row is in the reader.
With nothing live the slot is "Now:" (`muted`) and the title of the row the work is at; without a list, or with no row in progress, what the agent says it is doing (Copilot's `assistant.intent`), else "Working"; never a made-up verb.
While a turn has not touched the list yet and the last one left rows open, the blocks dim (55% opacity) and "From the last turn" (`muted`) takes the slot; idle, the blocks never dim and the slot is empty (its room stays, so the row's layout holds).
How long the turn has worked is on the turn's sign-off, never repeated here: a working turn with nothing of its own to say (no list, intent, compaction, retry or background compaction), or one whose timing has not come yet, says "Working" without a clock, so the strip is never blank while the Thread works (2026-11-04).
Only subagents that outlived their turn keep their own clock, timed from the first running subagent to start ("Waiting on 3 subagents · 9m 02s", or "Working 9m" without a live line); only the clock re-renders each second.
A model call Copilot retries adds "· Retrying, attempt 2 · HTTP 429 · rate limited" with a `RotateCw` glyph (a phone drops the status and reason); it leaves once the call goes through.
While Copilot's automatic compaction runs beside the turn (the turn goes on, so the Thread is Working, not Compacting), the line keeps its slot and ends with "· Compacting in background" in its `muted` words: no glyph, ring or violet.
The progress line gives way first (truncating).
A phone keeps the todo count and shortens the subagents to `Workflow`, the failed cell when one failed and "3/5" (running of all, `caption` `muted` `tabular-nums`), so the live line keeps its room.
The strip's right end holds the Thread's **subagents** whenever it has any, working or not: `Workflow` and their blocks, ✗ failed (`X`, `error`), ● running (a still filled dot, `accent`), ✓ done (`Check`, `success`; idle ones count as done), ○ stopped (`Circle`, `none`); with no line to say, the strip holds these alone.
After a stop the line stays until the next turn and says so: "Stopped" behind a `muted` dash for your own Stop, or a `CircleStop` in `warning` and what did it: "Stopped: time limit" (a routine's), "Stopped: credit limit" (autopilot's; wide screens read "Autopilot stopped: credit limit reached · 300 of 300 credits used · 6 turns", the numbers `muted`), "Stopped: remote command" or "Stopped: MCP server".
A paused autopilot objective with a reason reads "Autopilot paused: …".
With nothing to say, no list or history and no subagents the strip is gone: a Thread that never kept a list draws neither todo button, while one with a list or history draws the row idle too, the two buttons alone at its left.
The same words name the stop in the header chip and the Thread row's tip, which says "You stopped it" only for a Stop uam recorded as yours (Copilot reports any stop as the user's, so a stop without a reason reads "Stopped").
Each section is lit (`tint-hover`) and lifted on its own, so the subagents never light the line (owner, 2026-10-18): the **todo** button (only as wide as its glyph, blocks and count) opens the todo reader; the **subagents** (only as wide as their glyph and blocks) open the strip sheet (below).
The **progress line** is plain words, except while it is a running command or a streaming thought: then it is a `<button>` (`aria-haspopup="dialog"`) with a **peek** (owner, 2026-10-22, B2): the pointer resting on it for 250ms (fine pointers only), a tap, a click, Enter or Space lift a non-modal popover above it (Base UI, the level 2 floating surface: `raised` fill, 10px radius, the `float` shadow, at most 36rem wide, `role="dialog"`, nothing in it moves), and the pointer leaving, Esc, a press outside or the step ending close it.
For a command its compact head is the eyebrow "OUTPUT", then "· 6 lines · 41s" `muted`, and an `Esc` keycap at the right; its body is the command's newest 6 output lines in `code-sm` on `code-bg` (`LiveOutput`; stderr keeps its `error` tone and its "err" gutter).
For a thought the eyebrow reads "THINKING · 12s" over the thought's text so far (`md-quiet`), its newest lines in a box at most 160px tall.
Waiting for the model, writing the reply, Needs you, waiting on subagents and compacting have no peek.
Without a line the subagents sit alone at the right end.
Each button's name is its own sentence ("Todo 2 of 7 done, 1 in progress, 1 blocked, 3 to do.
Show the list"; "Running go test ./…, under a minute.
Show the output"; "Subagents: 5, 1 failed, 3 running, 1 done.
Show the subagents"), the plain progress line's sentence is `sr-only` beside it ("Now: Build the index page"), and the blocks and words on screen are `aria-hidden`, so nothing is read twice.
A polite `role="status"` region beside it speaks only "Working" when a turn starts, "Compacting the conversation", a retry of the main agent's call ("Retrying: rate limited"), a todo row the turn finished ("3 of 7 done, 1 in progress, 3 to do", every open stage counted) or blocked ("Blocked: Sign in to the registry"), and a stop ("Stopped: credit limit"), each once, at most one every 5s (the latest waits), and never the clock or the intent.
Only the live line's mark moves on it.
While it shows, **Jump to bottom** is a 28px arrow-only button (same `secondary` fill and `float` shadow, "Jump to bottom" as its name and tooltip) on the row, between the progress line and the subagents (at the row's end without them); while the strip has something to say but draws no row (editing a message, answering a plan) the arrow stands alone at the row's end, and with no strip the button keeps its label and takes the centre.
It comes and goes through `Appear`; pressed while focused, it hands focus to the conversation region as it leaves.
A running subagent's retried call hangs under its row in `caption` `muted`, aligned with its name: "Retrying, attempt 2 · HTTP 429 · rate limited", in visible words, not a tooltip.

### Strip sheet and todo reader
Pressing the strip's subagents opens the **strip sheet** (the documented exception to anchored readers: fixed off the strip, never beside what opened it), the one home of subagents.
On a wide screen it is one modal box of fixed place and size: 560px wide and 70% of the viewport tall, its right edge flush with the strip's right end and its foot 10px above the strip, the subagents button lifted above a 160ms dim, so the counts stay in view and the sheet repeats none of them.
A reply's subagent chip in the conversation opens the same box (see Transcript, Subagent sheet); a subagent row opens the subagent in the Conversation pane instead (Subagent view).
Its compact head is `Workflow` and "Subagents" (`ui` 500, its `h2`) and the close button; the body is the subagent sheet's list, which keeps its own foot.
It opens with focus on the list; focus stays inside; Esc, the close button or a press outside closes it and gives focus back to what opened it, unless a jump into the conversation takes it on.
A phone (or a strip given way to another) gets it as a sheet from the bottom (grab handle, 70% of the screen, a Close button, no key hints).
It comes and goes on opacity and an 8px rise, or the sheet's slide, in 160ms; nothing in it moves while it is open.
Pressing the strip's todo button opens the live list as the **todo reader** (owner, 2026-10-22, P2), the same 440px anchored reader a reply's foot opens (below), above the button and aligned with its start, the button lifted above the dim: "Todo" (or "Plan" while it carries an approved plan) in its head with the meter and "2 done of 6", a facts line only when there is something to say ("Left by the last turn; this turn has not changed it yet" while a working turn has not touched it; idle, "As the last turn left it, 14:02", when the newest turn that changed the list ended; "N more not shown" for the rows past the first 100, and "3 turns" once the kept records are read), then the sections by turn (below), "now" in `accent` after the row the work is at (first among those in progress, only while the Thread works), and the foot "Esc close · Read only · to change it, ask in the chat".
It opens with focus on its heading.
A phone gets it as a sheet from the bottom, which covers the strip and so repeats the stage blocks on top.
Its rows: each its stage's glyph (never a ring), its title, wrapped rather than cut (in progress 500 `ink`, done `muted`), a blocked row's reason under its title in `warning`, and, when uam could tell, the subagent that first wrote it as its identity dot, with its name beside it unless the title already says it, a button that opens it once its name is known (see Transcript, A subagent by name); a screen reader hears ", by {name}" and ", In progress", ", Blocked", ", To do" or ", Done".
A row the agents reopened (uam saw it leave done) adds `RotateCw` and the count in `accent` after its title ("↻ 2"; a screen reader hears ", reopened 2 times").
**Sections by turn** (owner, 2026-11-09, mock 5 A): the live reader and the history reader read the Thread's kept records as they open and group the rows by the turn that added each, newest turn first: the first record holding a row's id is its turn, and a row no record holds yet is the latest turn's (the running turn has no record until it ends).
Until the records arrive, or when they cannot be read, the sections are the stages, as a reply's foot shows them.
A turn's head is the eyebrow "Turn 3 · 3:30 PM" (its 1-based number among the Thread's timings and when it started) with its tally at the end ("1 done · 2 open · 1 blocked", `caption` `muted`), then the first line of the prompt that started it, quoted on one line in `body` and cut with an ellipsis (the user message when the page holds it, else the record's intent, else nothing), and "Go to turn ↗" (`accent` link), which closes the reader and lands on that prompt as a subagent group's jump does.
Its rows follow by stage (in progress, blocked, to do, done), newest first within a stage, with no Show all.
A turn whose rows are all done folds to one line, "▸ Turn 1 · 2:41 PM 4 done “prompt…”", a button that opens it.
**Row detail** (mock 5 C): a row's title is a button that opens its detail under it, one row at a time, in a `tint-well` box: the row's note (a blocked row's already stands under its title), "Waits on" and "Unblocks" (the rows its `depends_on` names and the rows naming it, each its glyph and title, a button that opens that row's detail and takes the focus, unfolding its turn), "History" from the turn records then the live list ("added 3:31 PM · blocked 3:36 PM", one step per status change; "reopened" when it left done), then "Go to turn N ↗" and, when a subagent wrote it, "Open {name} ›", which shows the subagent.
Esc and the close button close the reader as before.
**Rails** (owner, 2026-10-27, r20 C): when a row waits on another (Copilot's `todo_deps` table, which uam asks the agents to fill), a reader by stage shows its open rows as one list (by stage, newest first; owner, 2026-10-28) with Done its own section below, and a reader by turn keeps its sections with one gutter down the whole list, crossing the section heads; the dependencies among the open rows shown are drawn in that gutter left of the glyphs (a link into a folded turn is not drawn; the row's detail still lists it): one 7px lane per row waited on, a trunk from it to an arrow at each row that waits; the two rows of a loop (rows waiting on each other, through any others) get lanes of their own beside the glyphs in `accent`, a blocked row's wait on a row not done is `warning`, any other link `faint`; loops take the inner lanes, then the shortest trunks.
At most 8 lanes; links past them are not drawn.
The facts line adds "1 loop" and "N more links not drawn".
Pointing at a row (a tap on a phone) lights its links and dims the others to 25%; a screen reader hears ", waits on {titles}" on each row.
A list without dependencies keeps its sections.
Every stage section lists its rows newest first (by their last status change, then the latest added), and Done shows its newest 8 until "Show all N" (owner, 2026-10-28: the list kept growing with the recent rows at the bottom).
The service keeps at most 100 rows of a long list: the latest open rows, then the latest done (`agentapi.RecentTodos`).
**Board** (owner, 2026-11-09, mock 5 D; it replaced the Mermaid graph of 2026-10-27): Settings → Appearance & alerts → **Todo dependencies** (Rails | Board, kept per browser in `uam.todoGraph`, whose stored "graph" now means the board, Rails by default) swaps the sections for a dependency board when rows wait on others, in the same reader widened to `min(60rem, 100vw − 2rem)`.
The board is a fixed grid, no layout engine: columns are the turns that added the rows, oldest first (their head the eyebrow "Turn 2 · 3:05 PM" and the prompt's first line, quoted and cut), lanes are the agent that wrote each row (the main agent first, then each subagent by its identity dot and name, a button that opens it, "subagent" under it), and each row is a card in its cell, in the turn sections' order.
The lane column is 152px and each turn column 256px, its left 40px a gutter for the arrows, so no title or prompt moves a column; many turns scroll sideways inside the reader.
A card is its stage's glyph and title in `caption` on `raised`, outlined `accent` in progress (2px for the row the work is at), `warning` blocked, `hairline` done with `muted` words; a screen reader hears its stage and ", waits on {titles}".
uam draws every dependency on the board in one SVG over the grid, measured once fonts are ready and whenever the grid resizes: an arrow from the row waited on to the row that waits, routed at right angles through the cell's left gutter within a column and as a curve across columns; a blocked row's wait on a row not done is `warning`, any other `faint`.
A legend follows ("→ waits on", "— blocked wait", "A card opens its row; a lane opens its subagent"), and the facts line adds "N turns" and "N links".
A card opens the row detail below the board (the 7a detail: note, Waits on, Unblocks, History, Go to turn, Open subagent), one card at a time, dimming the arrows not its own to 25%; a row named in the detail picks its card and takes the focus.
**Stages** look the same on every surface (the strip's blocks, the reader and a reply's foot): in progress `CircleDot` `accent`, blocked `Ban` `warning`, to do `Circle` `muted`, done `Check` `success`; no count is colour alone (its glyph, and its words on screen or in the name).
Opened from a reply's foot, the **todo reader** shows the list as that turn left it, below the foot, as a 440px anchored reader of its own: its compact head holds the `ListChecks` glyph, "Todo" (its `h2`), the meter, "2 done of 7" and the close button, then a facts line, "As this turn left it, 14:02 · 2 left open" (or "all done"); eyebrow sections follow, one per stage with rows, in the stages' order (In progress, Blocked, To do, Done), each eyebrow behind its stage's glyph and with its row count in its stage's colour; its rows are the live reader's, and its foot reads "Esc close · Kept by uam when the turn ended".
It opens with focus on its heading.
Pressing the strip's todo history button opens the **history reader** (owner, 2026-10-22, H3), the ledger: the same 440px anchored reader above its button (a phone's bottom sheet), every row uam ever kept for the Thread, merged by row id from the records of all its turns, which it reads afresh each time it opens (`GET /api/sessions/{id}/todos/history`: the last record per held turn, in the turns' order, and `live`, the open conversation's list or, for a closed Thread, the last list uam wrote to `todos.json` beside the records when a turn ended).
Its compact head is the `History` glyph, "Todo history" (its `h2`), "7 rows · 3 turns" (`caption` `tabular-nums` `muted`) and the close button; its facts line reads "Every row the agents kept, with when it changed; rows they removed stay here" ("…" while the read runs, the error's words when it fails).
The body is the sections by turn (above), each turn's rows by stage, each newest change first; each row is the todo reader's row with a **stamp** under its title (under a blocked row's reason) in `caption` `tabular-nums` `muted`: "done 13:58 · turn 2", "in progress since 14:03 · turn 3", "blocked 13:53 · turn 2", "added 13:40 · turn 1", when the row's status last changed and the 1-based turn, among the Thread's timings, whose record first showed it so (a change the running turn made has no record yet, so no turn).
The live list is the newest state: its rows win, and a row it no longer holds adds " · removed from the list since" in `faint`.
The subagent that wrote a row stands at the row's end as in the todo reader.
The foot reads "Esc close · Kept by uam when each turn ended" (a phone: the words only).
It opens with focus on its heading and gives it back to the button; Esc, the close button or a press outside close it.

## Motion

One set of values.
The easing is the `--ease-app` token in `index.css`; the durations are the bare `duration-100`, `duration-160` and `duration-240` utilities and nothing else (named here as fast, base and slow):

| Token | Value | Use |
|---|---|---|
| `fast` | 100ms | Hover and press steps, menu and tooltip enter/exit, the row slot cross-fade, a disclosure's closing fade |
| `base` | 160ms | Chevrons, disclosure rows, panel fade-in, anchored readers and their dim |
| `slow` | 240ms | Dialogs and the drawer, the sidebar fade, group and shelf expand, the meter fill |
| easing | `cubic-bezier(0.2, 0, 0, 1)` | Everything above (exponential ease-out) |
| `spring` | `--ease-spring`: a damped spring (ζ 0.78, 2% over) as CSS `linear()` | The segmented thumb (240ms) and the switch thumb (160ms), a small control entering its slot (`Appear`: Stop, Jump to bottom; 240ms), a state label's glyph when the state changes in place (`glyph-in`: scale 0.6→1 with the fade, 240ms) |
| `spin` | 1s linear | Quiet rings for the sidebar row's state glyph, the live line's local work and request loading |
| `breathe` | 2.4s ease-in-out | The live line's model work (opacity 0.25→1, scale 0.72→1); with `spin`, the only loops |

The spring (owner, 2026-11-09, revamp mock 4) is for those few small parts only: menus, readers, dialogs, panels and everything that enters or leaves the page keep `--ease-app`.
It runs one duration step longer than the curve it replaced, because a spring spends its tail settling, and only on transform, scale and opacity.
Where the browser does not parse `linear()` the token is `--ease-app` and the durations stay at 100 and 160ms (`--spring-fast`, `--spring-base`, set by an `@supports` rule), so nothing is lost; exits stay on `--ease-app`.
A state label's glyph springs only on a change, never when a list or a Thread first draws.

Authored moments:
- **Sidebar collapse** steps the shell's first `grid-template-columns` track 384px ↔ 48px at once (the width never animates); the sidebar keeps its width inside the clipped column, fades in (opacity, `slow`) when it opens and is `inert` once collapsed, and the rail fades in over it (`fade-in`).
- **Every disclosure that animates** (shelves, turn lines, tool rows, thinking, the folder picker, a decided card) opens and closes through one component, `Collapse`: its rows track switches 0fr ↔ 1fr at once, so the layout changes in one step and never per frame.
  Opening, the content fades and slides 4px in (opacity and transform, `slow`); closing, the track holds at 1fr while the content fades out on opacity (`fast`), then steps to 0fr once and reports `onClosed` (reopened during the fade, it fades back in place).
  Collapsed content is `inert`, a closing owner stays mounted until `onClosed`, and the Settled shelf moves its selected row to the pinned copy at that step, not before.
  The track never transitions anywhere (the sidebar shelves and the queue strip included): a height that glides is a per-frame reflow.
  A turn line, tool row and panel row mount their content on the first open (`appear`), so the closed transcript carries none of the hidden code blocks.
  Chevrons rotate (`base`).
  A few small folds are native `<details>` and open in one step, with no fade: Settings' Advanced settings, Create with AI and a built-in output style's text, the Tools reader's Context groups and its "more tools" fold, the Finish evidence, a GitLab review's draft and context, two transcript notes, and the queue strip.
  Each draws the app's chevron through `Summary` (common.tsx), which turns with its own `<details>`; the browser's marker is hidden, so every engine shows the same one. The queue strip's summary is a toolbar row and has none.
- **Rows** step surfaces in `fast`; the meta text and the "…" button cross-fade in place; inline rename swaps without layout shift (the row keeps its 46px); a settled row leaves at once and, while the shelf is closed, the **Settled** header flashes `accent-wash` for 1.4s (the locate flash's overlay).
  A **state change** fades the new state glyph in over the old one's 16px slot and steps the status word's and the chip's colour (`base`, `StateLabel` on the attention `Chip`'s classes), so a row turning from Working to Needs permission changes without a snap.
- **Buttons:** the filled ones (primary, secondary, danger; an action) press to 0.97 (`fast`); ghost and subtle buttons only tint.
- **Lift** (`.lift`): Settings cards and image thumbnails rise 1px on hover (transform, `base`) while the `float` shadow drawn on their pseudo-element fades in (opacity); the shadow itself never animates.
  **Switch** and **segmented** thumbs slide on their transform (the spring: 160ms / 240ms).
- **Menus, context menus, pickers, selects, popovers and tooltips** scale from 0.97 at their transform origin and fade (`fast`); **dialogs** scale from 0.97 and fade with the backdrop (`slow`); the **drawer** slides from the left (`slow`); overlay panels slide in from the right and back out, with the backdrop fading both ways; inline panels slide over their committed space and slide out before they leave, unless another inline panel replaces them: then the outgoing one leaves at once and only the incoming one slides; the terminal dock's content slides up into its band and back down the same way.
  **Anchored readers** scale from 0.98 and fade with their dim (`base`); the lifted copy of their anchor stands above the dim from the first frame to the last, with no fade of its own.
  A popup that mounts already open (a reader, a confirmation, a dialog, an overlay or bottom sheet) enters the way it leaves: Base UI marks `data-starting-style` only when a mounted Root opens, so each of those values is repeated as Tailwind's `starting:` (CSS `@starting-style`); an engine without `@starting-style` shows it at once and still runs its exit.
- **Thread switching:** selection and snapshots render immediately, without a view transition or a pane entrance animation.
  The previous Thread stays mounted but inert while the selected Thread loads and renders, then gives way in one swap; the skeleton shows only once the wait passes 600ms.
- **Thread list:** rows update without view-transition snapshots, cross-fades or movement animations.
  Automatic moves into Settled, including changes in shelf order, are batched after five seconds without another placement change or list interaction.
  A pointer or keyboard focus inside the list holds the batch; leaving starts a fresh five-second period.
  Thread text, status and action eligibility stay live.
  Initial snapshots, new Threads, resumed work, explicit settlement, archive and source removal take effect immediately.
  The first load of the list is a skeleton; the list fades in (`base`) once it fills.
- **Transcript:** new rows rise in, tool rows one by one as they arrive; streaming text appends without animation; a running turn's sign-off follows what the turn has so far and its counts change in place, then "Took" takes its place after the reply; "Thinking…" stays steady; besides the sidebar row's ring one mark moves, the live line's (breathing for model work, the ring for local work, still for a long wait, you and subagents), and the rest of the strip is words, the clock and still blocks; and the background-threads chip turns its glyph `accent` while any runs (its list says "Running" by a still dot); the locate action (a subagent's row) flashes `accent-wash` for 1.4s (an overlay behind the row's content fading out on its opacity); a rendered diagram fades in (`base`) over the code it replaces; the status line fades in (`fade-in`) and the "Jump to bottom" button appears and leaves through `Appear`.
- **Appear** (`ui/appear.tsx`) is the one enter/exit for a small control in a fixed slot: it fades and scales in from 0.9 on the spring (240ms) and out on `--ease-app` (`base`), stays mounted and inert through its exit, and takes the control's place in a row so nothing beside it moves.
- **Notes and strips** (`Note`, the connection, update and error strips at the top of the pane) fade in (`base`); nothing slides.
  The loading veil fades in and out (`base`).
- **Connected instances:** another machine's Thread rows follow the same quiet-period regrouping as this instance's, keyed by machine and Thread ID; disabled sources disappear immediately without animation; the machine label on a row has no entrance of its own.
  Switching the instance in Settings keeps the header in place and cross-fades the body (`base`) instead of the view rising in.
  A connection's status line steps its colour (`base`), and **Open its GitHub Copilot settings** comes and goes through `Appear`.
  In GitHub Copilot, the device code and its actions rise in, the status dot steps its colour, and the result is a `Note` fading in; the waiting mark is the quiet ring.
  In Usage, choosing another machine or the other view cross-fades the model rows (`base`) while the totals change in place, and a "not included" line is a `Note`.
  The account-mismatch block is an empty pane, rising in like the others; popover heights are never animated.
- **Composer:** Stop appears beside the fixed primary when a turn starts and leaves when it ends (`Appear`); the queue strip opens and closes through `Collapse` (its content fades and slides in, `slow`, and fades out, `fast`), holding its last list through the exit, and never grows in when the composer mounts with one; "Resend last prompt" rises in; the send button presses like every primary; the `/` and `@` picker scales in from its corner as a menu does (`fast`), already at its full height while its first page loads, and leaves at once, since typing drives it; a choice in the Model picker closes its menu (or sheet) through the exit, and focus returns to the picker.
- **Reduced motion:** honoured only when Settings → Motion is **Match system**, the default on a coarse pointer (phones and tablets); **Always on**, the default elsewhere, animates even when the OS asks for reduced motion (Windows with animation effects off, Remote Desktop).
  An explicit choice wins over either default.
  The choice is kept per browser (`uam.motion`) and applied as `data-motion="system"` on `<html>` by the entry module before the first render and at once when changed.
  Then `@media (prefers-reduced-motion: reduce)` disables every transition and animation, view-transition pseudo-elements included, and the `motion-reduce:` variant (redefined with `@custom-variant` to require the attribute) applies; the working mark stands still, disclosures, panels and the sidebar snap, and every exit still reports on its timer so nothing lingers.

No motion library; everything is CSS transitions and keyframes through Tailwind (`animate-rise`, `animate-fade-in`, `animate-spin`, `animate-flash`) and two presence components, `Collapse` and `Appear`.
Only `transform`, `opacity` and colours animate: never a shadow, a filter, a position or a size (the upload bar fills on `scale-x`, the resize handles thicken on `scale-x` and `scale-y`); nothing reflows the transcript per frame, no moment adds layout shift, and no surface uses `backdrop-filter` (remote desktops).


## Accessibility

- **Focus:** a plain ring, never a glow. `:focus-visible` is the 2px `focus` outline, 1px out, with no halo; inside rows the ring is inset.
  Text fields and the composer keep their normal surface and shadow, with the caret indicating text-entry focus; select triggers keep the ring.
  Base UI traps focus in dialogs and the drawer and returns it to the opener.
- **Keyboard:** the sidebar as described; Ctrl/Cmd+B collapses it to its rail and expands it (the drawer on a narrow screen), and focus on the sidebar or the rail follows the toggle so nobody is left on an inert element; Alt+N opens the New thread palette, where arrows, Enter, Esc and Alt+1…9 work as in the filter dropdown; Alt+I opens the instance switcher (with connected instances, while the sidebar shows); Esc closes the topmost popup, then a panel, then the Changes sheet (inline panels only from inside them or with nothing focused), and closes Settings and Routines; Enter/Shift+Enter/Ctrl+Enter in the composer, following the send default; arrow keys on the panel handle and the segmented control; in the folder picker, arrows, Enter, Backspace, type-ahead and Ctrl/Cmd+Enter as described.
- **Names:** every icon button has an `aria-label`; pickers put the value and any reason in theirs; the meter has `aria-valuetext`; the connection has `role="status"` text, shown only while the stream is lost.
- **Live regions:** the transcript is `role="log"` with `aria-live="off"` (a streamed reply would be read again on every delta) and a running tool's progress is plain text; the status line's polite status is the one announcer; errors are `role="alert"`.
  A tool row's accessible name is "name argument, state" plus its approval's full resolution; a chosen answer is marked "(chosen)".
- **Targets:** ≥44×44 on coarse pointers (rows, buttons, menu items, pickers, choice rows); the segmented control is the one exception, 36px tall there.
- **Colour is never the only signal:** every state has a glyph and a word; add/del rows carry `+`/`−`.
- **Zoom:** the layout holds at 200% (the sidebar becomes the drawer under 960px).

## CSP constraints

The server sends `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`.
Consequences:

- **No `<style>` elements at runtime.**
  This is why the primitives are Base UI: it creates none (its scroll lock and positioning go through CSSOM), and the app wraps itself in `<CSPProvider disableStyleElements>` so the two parts that could render one (Select and ScrollArea) never do.
  Radix was rejected because its modal layers inject `<style>` through react-remove-scroll.
- **No inline `style=""` markup.**
  Dynamic values that cannot be classes (the panel width, the meter fill, Base UI's popup position) are set through the CSSOM (`element.style.setProperty`, React's `style` prop), which `style-src` does not govern.
  The browser checks record zero `securitypolicyviolation` events.
- **No inline scripts, no `eval`.**
  Vite emits external chunks only.
- **Web images load at once only from trusted origins; any other origin waits for a click (owner, 2026-11-10; replaces 2026-10-18).**
  A Markdown image with an `https:` address (a reply, a note, a GitLab comment or description, a Markdown file in the viewer) loads at once when its address is this uam server (the page's own origin) or an enabled connected uam server (both compared by scheme, host and port), or the Thread's GitLab host (compared exactly).
  Any other origin draws the link card in its place: the alt text, the host (linking to the full address) and a Load image button named for the host. Loading draws the image as before, with `referrerpolicy="no-referrer"`, lazily, linking to itself; one that fails to load falls back to the link card.
  A loaded image stays loaded for the page's lifetime (in memory only, never stored), so a remounted row keeps it. An address that does not parse is never loaded; `http:` images stay the card; images from the Thread's own files and `data:`/`blob:` images are unchanged.
  The gate is in the renderer: `img-src` still allows `https:` so the click can load any image. A `<picture>`'s `<source>` elements in GitLab HTML are dropped so every image passes the gate.
- **Fonts and icons from `'self'`:** fontsource woff2 files hashed into `/assets/`; icons are lucide SVG in the markup.
- **A push-only service worker.**
  The app manifest (`/manifest.webmanifest`, served as `application/manifest+json`, `no-cache`) and the icons are enough for Chromium to offer install (`Page.getInstallabilityErrors` is empty on desktop and mobile). `/sw.js` (`no-cache`, `script-src 'self'`) is registered only once notifications are turned on, and handles `push` and `notificationclick` alone: no fetch handler and no cache, so the interface stays a live view of the service and nothing sits between the page and `/api/*`, the event stream or the immutable `/assets/`.
  Updates come from the service's version in `/api/meta` (see Layout, Shell).
  The manifest link carries `crossorigin="use-credentials"`: without it a browser fetches the manifest with no cookies, so a sign-in proxy in front of the service answers with a redirect to its login page, which `default-src 'self'` blocks.
- **The terminal draws with WebGL, never xterm.js's DOM renderer.**
  The DOM renderer styles its rows through `<style>` elements, which the policy blocks, so its text comes out unstyled.
  The WebGL addon loads before the terminal opens, so the DOM renderer is never created, and a WebGL2 probe runs first, because xterm.js falls back to it silently when WebGL fails as it opens.
  There is no fallback: without WebGL the panel says so. xterm.js's viewport still appends one `<style>` holding the scrollbar slider's colours as the terminal opens; for the length of `open` a `style` element is created as an inert `<template>` instead, so nothing is blocked or reported, and index.css carries the same rules, from the theme's `ink`.
- **Mermaid runs in a sandboxed frame, not in the page.**
  It cannot render without a `<style>` element and `style` attributes, so it lives in `/diagram-frame.html`, embedded as `<iframe sandbox="allow-scripts">` (opaque origin: no cookies, no storage) and served with its own policy: `default-src 'none'; script-src 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`.
  The page posts the source, gets the SVG string back and shows it only as a `data:` image, which `img-src` already allows.
  The page's own policy is unchanged, and the frame's script is a classic script, since a module script from an opaque origin needs CORS, inline in the document and allowed by its hash, since the frame's own requests carry no cookie and a sign-in proxy would redirect a separate script to its login page ([web design notes](docs/reference/web-design-notes.md#diagrams-in-a-sandboxed-frame), "Diagrams in a sandboxed frame").

## Do / Don't

### Do
- Step surfaces by one shade and one elevation level to show depth; a seam that must still be a rule fades out at its ends.
- Keep the assistant flat and give the user the bubble.
- Reserve `attention` for states that need a human: a dot, a row word, a chip.
  Never a button fill.
- Use a badge tone only inside a Project badge, a chart's series or a subagent's identity; a tone never stands for a state.
- Set code in the conversation (code blocks, inline code, tool rows, request commands, native command output) and diffs in JetBrains Mono at 11–13px; everything else, identifiers included, in Figtree.
- Truncate rows; wrap nothing there.
  Put every context-menu action on a "…" button too.
- Collapse turn lines and thinking by default, collapse the ledger once everything is done, keep the shelves collapsed.
- Keep a turn's paragraphs uninterrupted: thoughts and routine calls are counts on the turn line; only a question, a permission, the turn's edits and what a call produced for the person (its images or charts, never the call's own row) stand in the answer; a failure is the turn line's `error` count.
- Let the transcript and the composer fill the main pane; only the gutters and a user bubble's own cap bound them.

### Don't
- Don't draw a border at all: a surface has a ring in its shadow, a field is filled, a seam fades.
  A card's children use indents and sunken wells.
- Don't add a second coloured button: the primary is the one `accent-fill`; Stop and other neutral strong actions are `ink`.
- Don't use pills for controls.
  The composer Send/Stop circles and the transcript's activity and tool rows are the explicit exceptions; other controls keep the shared rectangular shapes.
  Don't fill a control at rest with `error`: Stop is ink.
- Don't use a serif, weights outside 400–600, an eyebrow above a heading, or scaled markdown headings in chat.
- Don't fill chips except the attention chip.
- Don't show heuristics or previews in rows; rows show server state.
- Don't put a colour on a ready row; ready is a time.
- Don't put the transcript or the composer back in a centred fixed-width column, or make the sidebar resizable; it is fixed or collapsed to its rail, nothing between.
- Don't animate a shadow, a filter or a size, add `backdrop-filter`, mask a scroll container, or add per-row shadows to a long list; lift and deepen shadows through a pseudo-element's opacity, never add a coloured glow, and fade scroll edges with small overlays.
- Don't put New thread or Add project in the main pane; the placeholder stays quiet.
- Don't show an empty state before its data has loaded once (a skeleton until then), and don't run a destructive action without its confirmation.
- Don't use `<style>` elements or `style=""` markup; classes first, CSSOM custom properties for measured values.
- Don't inline provider SVG or HTML; a diagram is a `data:` image rendered in the sandboxed frame.

## Iteration guide

1. Add a token before you add a value: colours, sizes, radii, shadows and the easing live in `web/packages/ui/src/index.css` under `@theme`, mirrored here; durations are the bare `duration-100/160/240` utilities.
   A new surface picks a level from the elevation ladder; it does not get a border.
2. Add a component here before adding one there; use the Base UI wrapper in `components/ui/` rather than a raw primitive.
3. A new state extends the State marks table; do not invent a fifth semantic colour.
4. Check contrast for every new text/surface pair before merging.
5. Screenshot at 420×900 and 1440×900 for any change to layout tokens; keep `securitypolicyviolation` at zero.
6. Write this file's prose one sentence per line, list items included, with continuation lines indented under their bullet.
   It renders the same, and edits to different sentences merge without conflicts.

The Changes panel lists only the Thread's own files.
Its summary ("3 files by this thread · +17 −1 · 1 committed · 0 of 3 viewed") wraps between its parts rather than truncating.
When some files are wholly committed, they sit below the rest under their commits, and an All | Not committed | Committed switch narrows the list to one group.
A file card's head truncates the path first; on a narrow column its trailing controls (Open file, "…", Viewed) wrap to a second row rather than leave the card.
On a touch screen the icon buttons' hit areas grow to 44px.
The diff's code always wraps, breaking anywhere, so no line scrolls sideways (see Scrolling).
A turn's **View changes** opens Changes scrolled to the first file that turn edited.


### Account allowance in Usage
In the expanded sidebar the Usage button is the footer's Usage and AI button (see Sidebar, Footer).
On the collapsed rail it is a flat 40px button that stacks the share left as text ("93%", `caption` medium; `ink` when healthy, else in its tone) over a 24px meter in the pace tone, then the `Cpu` glyph with the model calls in flight (the glyph alone, `faint`, while idle) and the terminal glyph with the local count, so it reads without a hover; its tip and accessible description carry the whole sentence.
The number is the share of the allowance left (`remaining_percent`), never the share used.
It replaces the composer account-credits control; the composer's context bar remains.
Pace compares average consumption so far with the allowance budget per working day.
Time counts working days only, Monday to Friday in the browser's time zone, with no holidays: the current one by the share of it gone, while a Saturday or Sunday adds nothing (use made then still counts), so the pace holds from Friday's end to Monday and there is none before the period's first working day.
Under pace (spending slower than the budget, so allowance is left at the reset) and on pace are green, and ahead of pace is red; within 5% of the budget is on pace.
An exhausted allowance stays red.
When Copilot omits the reset date, use its fixed first-of-month UTC reset.
Stale data, missing quota and unknown billing periods are grey.
Unlimited shows ∞ and unavailable shows —.
Usage is an anchored reader (see Floating panels):
- **Head:** "Usage" (`display-sm`) with its help tip, and the share left at the right.
- **Now** ("Model working now" beside the label), first, so a phone reaches by tap what the tip says on hover: one 32px row per Thread at work (44px to a touch), in the Thread list's order, a link that opens the Thread and closes Usage: a `Cpu` glyph in `accent` and "Model", "Model · subagents" or "Subagents", or a terminal glyph in `success` and "Local tool", the Thread's name between.
  Threads the service counts but does not name read "n more threads" in `muted`; Background AI calls follow as a row of their own.
  While idle, "Nothing running" sits beside the label and the section is that one row.
  An older service that names no Threads gets its counts in words.
  Absent when the service does not report `model_calls`.
- **Allowance** (provider and unit beside the label): the used count in `display-md` over "/ 1,500 used", plus the overage in `error`.
  The pace sits in a pill at the right: `success-wash` with a check, `error-wash` with a warning glyph.
- **Month bar:** shown for Copilot's calendar month only (`quotaBurn`).
  The account reports only the total so far, so it is one 8px bar, not a chart:
  - what is used, in the pace tone;
  - that pace carried on to the reset, the same tone at 30% (to the end when it runs out first);
  - a 2px `ink` tick at the even pace's budget to date.

  A `meta` legend line under it says "Used 101 · Budget to date 228 · At this pace ~602" and, at the right, the cap.
  The bar is an image named with the same.
- **Reset:** on the used line, "101 / 1,500 used · Resets Nov 1"; its title gives the date, time and days left.
  Where the pace lands is the bar's legend ("At this pace ~602", or "Runs out ~Oct 26" in `error`, a working day in local time; the reset date is UTC's).
  Another provider, without the bar, gets an At this pace row ("About n working days left").
- **Tokens** ("recorded by UAM"): the period tabs, the totals and the models by token usage.
  **Overview** shows the top five, the rest folded into an "Other n models" row; **All models** shows every model in the same rows.
  There is no model search.
  Total tokens has no model count under it; the All models tab carries it.
  Total tokens, Estimated cost and Cache saving sit three across; when the section is narrower than 22rem (a phone), Total tokens takes the first row and the other two share the second, so no label wraps.
- **Instances:** with an enabled connection, Tokens shows **All instances**: each instance's usage, read through its own client and priced with its own catalog, summed per model and period (their records never overlap).
  A compact 24px Instance select at the end of the section's label row picks All instances, Main Server or one connection, which shows that instance as a single instance does.
  An instance that cannot report (offline, missing `usage-v1`, a failed read) gets a quiet `caption` line, "B box not included: offline", and the total shows the rest.
  The Allowance is never summed: one Copilot account is linked on every instance.
- **Foot:** "Updated 1m ago" (under All instances, the oldest included instance's), unpriced models with **Add prices**, and **Estimates** with its tip.

From the sidebar footer's button it opens above the button (right of it on the collapsed rail), over the dimmed page with the button lifted above the dim; Esc, a press outside and its close button close it, and focus returns to the button.
On a phone it is a bottom sheet.
It is one 36rem column, as tall as its content up to 50rem, so a short model list leaves no blank space: the allowance above the tokens.
The overview's top five models (and their "Other n models" row) fit without scrolling.
In both views each model is one line, its name, then "$1.87 · 1.3M · 78% cached", with the whole wording in its tip, over its token-split bar.
In **All models** only the model list scrolls, and only vertically.
The body scrolls whole only when the screen is too short.
The quota comes from the provider, not UAM's token-cost estimates.
