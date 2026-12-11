---
id: design/tokens
kind: design
title: UAM Web Design System (Tokens & Index)
summary: Canonical YAML design tokens for uam web (@theme) and top-level index of all UI design specs under docs/design/.
status: current
topics: [design, tokens, colors, typography, shadows, ui]
covers:
  - web/packages/ui/src/index.css
  - web/packages/ui/src/components/
split_into:
  - docs/design/foundations.md
  - docs/design/shell-and-navigation.md
  - docs/design/transcript.md
  - docs/design/composer-and-review.md
  - docs/design/controls-and-status.md
  - docs/design/motion-accessibility-csp.md
version: 8
name: uam-web-workbench
description: Design system for `uam web`, the browser workbench for running coding agents. A dense, calm, borderless tool used for hours at a time, on a laptop over SSH and at 420px on a phone. One neutral near-white canvas with a pure-black dark scheme on the same tokens, one ink ladder for every piece of chrome, elevation instead of drawn borders (surfaces float on soft ink shadows, seams fade out at their ends), Gunmetal selection, violet activity, teal references, orange requests, amber pending work, green submissions and success, and red destructive actions and failures. Figtree everywhere in the app; JetBrains Mono only for code in the conversation (code blocks, inline code, tool rows, commands in requests) and diffs. No serif, no gradients but the fades at seams and scroll edges; the only pills are the activity and tool rows. Everything is a row or a column of text; surfaces step by one shade and one shadow level, never by borders inside borders. Built with Tailwind v4 (this file's tokens are the `@theme`) and Base UI primitives (menus, context menus, dialogs, tooltips, selects) under a strict CSP.

colors:
  rail: "#ededed"
  canvas: "#f5f5f5"
  surface: "#ededed"
  raised: "#ffffff"
  sunken: "#e9e9e9"
  bubble: "#e9e9e9"
  ink: "#1c1c1c"
  body: "#444444"
  muted: "#5a5a5a"
  faint: "#686868"
  hairline: "#dcdcdc"
  hairline-strong: "#c2c2c2"
  primary: "#1c1c1c"
  on-primary: "#ffffff"
  accent: "#21292f"
  on-accent: "#ffffff"
  accent-wash: "#e2e8ec"
  link: "#006965"
  file-link: "#006965"
  focus: "#21292f"
  selection: "#d4dce2"
  attention: "#a04200"
  attention-wash: "#ffe8d7"
  success: "#006c40"
  success-wash: "#ddf6e8"
  warning: "#795600"
  warning-wash: "#ffefbf"
  error: "#b10a20"
  error-wash: "#ffe5e9"
  activity: "#7032bf"
  activity-wash: "#eee5ff"
  positive: "#007e49"
  on-positive: "#ffffff"
  destructive: "#cb1331"
  on-destructive: "#ffffff"
  info: "#1c1c1c"
  info-wash: "#e9e9e9"
  code-bg: "#ededed"
  diff-add-bg: "#ddf6e8"
  diff-add-text: "#006c40"
  diff-del-bg: "#ffe5e9"
  diff-del-text: "#b10a20"
  backdrop: "rgba(17, 17, 17, 0.35)"
  scrim: "rgba(10, 10, 10, 0.8)"
  tint-hover: "#e8e8e8"
  tint-selected: "#e2e2e2"
  tint-well: "#fafafa"
  float: "#ffffff"
  fill-hover: "rgba(110, 110, 110, 0.08)"
  fill: "rgba(110, 110, 110, 0.12)"
  fill-strong: "rgba(110, 110, 110, 0.18)"
  fill-press: "rgba(110, 110, 110, 0.26)"
  accent-fill: "#21292f"
  accent-fill-hover: "#35434f"
  accent-fill-press: "#11181d"
  on-accent-fill: "#ffffff"
  accent-tint: "rgba(33, 41, 47, 0.1)"
  accent-tint-hover: "rgba(33, 41, 47, 0.16)"
  accent-tint-press: "rgba(33, 41, 47, 0.22)"
  error-tint: "rgba(200, 18, 25, 0.1)"
  error-tint-hover: "rgba(200, 18, 25, 0.16)"
  error-tint-press: "rgba(200, 18, 25, 0.22)"
  warning-tint: "rgba(134, 99, 2, 0.14)"
  track: "#878787"
  switch-thumb: "#ffffff"
  badge-red: "#c60b15"
  badge-orange: "#9c4c05"
  badge-amber: "#7e5d05"
  badge-lime: "#626602"
  badge-green: "#3e6e02"
  badge-teal: "#086e67"
  badge-cyan: "#006c80"
  badge-blue: "#0464ab"
  badge-violet: "#754db1"
  badge-pink: "#a7386b"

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
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0
  chat:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: 0
  chat-lg:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.6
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
  stamp:
    fontFamily: "'Figtree Variable', system-ui, sans-serif"
    fontSize: 10px
    fontWeight: 400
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
  base: 120ms
  slow: 160ms
  easing: "cubic-bezier(0.16, 1, 0.3, 1)"
  exit: "cubic-bezier(0.4, 0, 1, 1)"
  spring: "critically damped cubic-bezier(0.16, 1, 0.3, 1) at 100ms / 140ms (zero overshoot jitter at 30 FPS)"
  spin: "800ms steps(8, end)"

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
    size: 8px
    slotSize: 16px
    rounded: "{rounded.full}"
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
    backgroundColor: "{colors.track}"
    checkedColor: "{colors.accent-fill}"
    thumbColor: "{colors.switch-thumb}"
    rounded: "{rounded.full}"
    size: "34px × 20px"
    shadow: "{shadows.thumb}"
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
    backgroundColor: "{colors.bubble}"
    textColor: "{colors.ink}"
    typography: "{typography.chat}"
    rounded: "{rounded.lg}"
    padding: "6px 14px"
    maxWidth: "min(88%, 720px)"
  message-assistant:
    backgroundColor: transparent
    textColor: "{colors.body}"
    typography: "{typography.chat}"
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
    backgroundColor: "{colors.accent-fill}"
    textColor: "{colors.on-accent-fill}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
    shadow: "{shadows.highlight}"
  button-positive:
    backgroundColor: "{colors.positive}"
    textColor: "{colors.on-positive}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
    shadow: "{shadows.highlight}"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.on-destructive}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
    shadow: "{shadows.highlight}"
  button-secondary:
    backgroundColor: "{colors.fill}"
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: 32px
    shadow: "{shadows.highlight-tonal}"
  button-tinted:
    backgroundColor: "{colors.accent-tint}"
    textColor: "{colors.accent}"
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
    backgroundColor: "{colors.error-tint}"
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
    backgroundColor: "{colors.fill}"
    focusBackgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: 36px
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
    heightPhone: 40dvh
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
  focus: "#21292f"
  focus-float: "0 0 0 1px rgba(60, 60, 67, 0.16), 0 10px 28px rgba(0, 0, 0, 0.14)"
  highlight: "inset 0 1px 0 rgba(255, 255, 255, 0.26), inset 0 -1px 0 rgba(0, 0, 0, 0.1)"
  highlight-tonal: "inset 0 1px 0 rgba(255, 255, 255, 0.7)"
  thumb: "0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.16)"
---

# UAM Web Design System

The YAML block above holds the canonical `@theme` design tokens implemented in `web/packages/ui/src/index.css`.
The full component and interaction specifications are split by area under `docs/design/` so agents can query or load one section at a time (`./scripts/docs get DESIGN.md --section "<Section>"` resolves automatically across all files below):

| Area | Doc | Sections covered |
|---|---|---|
| Foundations | [[design/foundations]] | Overview, Principles, Colors (Theme, Surfaces, Text, Lines, Action and signal, Diff, Badges, Contrast), Typography, Layout (Shell, Side panels, Breakpoints, Spacing), Elevation & Depth, Shapes |
| Shell & navigation | [[design/shell-and-navigation]] | Sidebar, Home and loading states, Settings view, Thread header, Terminal |
| Transcript | [[design/transcript]] | Transcript (turns & process notes, rich replies & diagrams, subagents, interaction cards & cross-thread notices) |
| Composer & review | [[design/composer-and-review]] | Composer (layout, toolbar fold, answer mode, background tasks), Since you left and the evidence review, Changes panel |
| Controls & status | [[design/controls-and-status]] | Components overview, Menus/dialogs/tooltips, Scrolling, Floating panels, Confirmations, Folder picker, Buttons/inputs/switches/segmented, State marks, Status line, Strip sheet and todo reader, Account allowance in Usage |
| Motion, a11y & CSP | [[design/motion-accessibility-csp]] | Motion, Accessibility, CSP constraints, Do / Don't, Iteration guide |
