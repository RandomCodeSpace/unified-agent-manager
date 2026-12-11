---
id: design/foundations
kind: design
summary: Core visual principles, Light/Dark color system, typography scale, shell/side-panel layout, elevation, and shapes.
status: current
topics: [design, colors, typography, layout, elevation, shapes, badges, breakpoints]
covers:
  - DESIGN.md
  - web/packages/ui/src/index.css
  - web/packages/ui/src/lib/cn.ts
  - web/packages/ui/src/lib/theme.ts
  - web/packages/ui/src/theme.js
  - web/packages/ui/src/lib/viewport.ts
  - web/packages/ui/src/lib/useResizable.ts
  - web/packages/ui/src/App.tsx
  - web/packages/ui/src/UamApp.tsx
---

# Design foundations

## Overview

`uam web` is a workbench, not a magazine: a person sits in this screen for hours and needs a launcher.
One ink ladder, one surface ladder, rows instead of cards, and colour that only appears when the agent is moving, broken, or needs a human.

Every surface is built from Tailwind v4 utilities on the canonical `@theme` tokens in [[design/tokens]] (`web/packages/ui/src/index.css`), with Base UI primitives for menus, context menus, dialogs, tooltips, selects, switches, and segmented controls.
The chrome is borderless (surfaces step on an elevation ladder of soft ink shadows with a 1px ring; seams that need a rule fade at both ends), supports Light, Dark, and Match system themes, fills the main pane without a centred column cap, and folds a turn's completed thoughts and tool calls into one turn line while keeping the running step live at the turn's foot.
Nothing animates but transform, opacity, and colour (see [[design/motion-accessibility-csp#Motion]]), with no `backdrop-filter` blur anywhere.

**Key characteristics**
- Two ladders carry the whole UI: surfaces (`rail` → `canvas` → `surface` → `raised`, plus `sunken` for wells) and text (`ink` → `body` → `muted` → `faint`).
  Chrome never uses a colour outside these ladders except the four semantic tones, the accent and the attention colour.
- Borderless.
  Nothing in the chrome draws a line: a surface that floats or is interactive gets an elevation level (a soft cool shadow with a 1px ring), a field is a tonal filled surface, and a seam that must still read as one is a rule that fades out at both ends.
  Nothing inside a card gets another edge; nested structure uses a `sunken` or `tint-well` well or an indent.
- Colour is reserved for act-now (`attention`), in-motion (`accent`) and broken (`error`, `warning`).
  Ready is unlabelled: a finished row shows its relative time, not a colour.
  The one exception is identity: the Project badge, an 8px dot in one of ten tones in a 16px slot that identifies a Project wherever it appears, and a subagent's name, which takes that tone as text (more colour on labels); the Project name on a Thread row is `muted` beside its badge.
  The permissions label takes its risk tone, like its shield.
- The assistant does not get a bubble.
  The user does.
- Density is a row: 46px Thread rows on a 48px pitch, 32px Settled rows, 28px shelf headers, 24px ledger rows, 44px headers, 28px composer pickers.
  A coarse pointer grows every target to 44px by padding, not by scaling type.
- Motion is functional, short and consistent (see [[design/motion-accessibility-csp#Motion]]); every animation is off under `prefers-reduced-motion` once Settings → Motion is "Match system", the default on a touch-first device; on a desktop the default, "Always on", runs it even then.

## Principles

1. **Stable data only.**
   Rows show state the server knows (thread state, stage, time, branch, model), never heuristics or previews.
2. **Typographic hierarchy before boxes.**
   Weight (400/500/600), then colour step (`ink`/`body`/`muted`), then indent, then a fading rule.
   A raised card is the last resort, and a drawn border never.
3. **One accent, one alarm.** `accent` is blue (`#0064ad` in Light, `#89c3fe` in Dark): the chrome stays neutral, and colour appears on labels for state and identity. `attention` is the only warm one and the only one that may fill (a chip wash).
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
   No `<style>` elements, no inline `style` markup, fonts from `'self'` (see [[design/motion-accessibility-csp#CSP constraints]]).

## Colors

### Theme
Two schemes on one token set.
**Light** (neutral grey surfaces, the values in this file's tables): grown from the owner's sample colours (`#444444` body text, `#498100` green and `#c81219` red, each darkened just enough to keep 4.5:1 as text on every surface and fill the contrast test checks: `badge-green` `#3e6e02`, `success` `#3d6e01`, `badge-red` `#c60b15`, `error` `#b10a0f`; `#1c1c1c` `ink` and `primary` button, `#ffffff` `raised` / `on-primary`), with neutral grey surfaces (`canvas` `#f5f5f5`, one-step-darker `#ededed` rail and `surface`, `#e9e9e9` sunken wells and user bubbles, `#d9d9d9` selection), an "Even" family of added hues, and a blue accent (`#0064ad`) for links, focus, and accent buttons. `info` stays `ink` (`#1c1c1c`).
**Dark** ("pure black, no extra colour"): `#000000` canvas and rail, neutral near-black surfaces (`raised` `#161616`, `surface`/`sunken`/`bubble` `#1c1c1c`, `float` `#232323`), the monochrome ink ladder inverted (`ink` `#f5f5f5`, `body` `#d4d4d4`, `muted` `#a9a9a9`, `faint` `#8a8a8a`), a light blue accent (`#89c3fe`), `#0469b5` `accent-fill` under the primary button's white text, and the Even family dark signal tones (`success` `#97d269`, `warning` `#dfb867`, `attention` `#fea66e`, `error` `#ffa195`); its values are the `:root[data-theme='dark']` block in `index.css`.
Every token has both values (`tests/theme.test.mjs` checks token parity and contrast).
Semantic status colors retain their meaning in both.
The accent blue is `#0064ad` in Light (`#89c3fe` in Dark), shared by `accent`, `link`, and `focus` (and `accent-fill`: `#0064ad` in Light, `#0469b5` in Dark).
The scheme is Settings → This browser → **Theme** (`Light` | `Dark` | `Match system`, Match system the default, kept per browser as `uam.theme`).
It is `data-theme="light|dark"` on `<html>`, set before the first paint by `src/theme.js` (a file, for the CSP; the build names it by its content hash) and kept current by `lib/theme.ts`, which follows the OS while Match system is chosen, sets `color-scheme` so native controls follow, and points `theme-color` at the canvas.
Views that draw with resolved token values (charts, diagrams, the terminal) redraw when the scheme changes.

In Tailwind the tokens are `--color-<name>` in `web/packages/ui/src/index.css` (`@theme`), used as `bg-raised`, `text-muted`, `border-hairline` and so on.
Tailwind's own palette is removed (`--color-*: initial`), so nothing outside this table can be written by accident.

### Surfaces
| Role | Value | Use |
|---|---|---|
| `rail` | #ededed | Sidebar and drawer floor |
| `canvas` | #f5f5f5 | Main pane: header, transcript, panels, login, empty states; the loading veil at 70% |
| `surface` | #ededed | Hover step on raised controls; a subagent's read-only composer |
| `raised` | #ffffff | Composer, interaction cards, menus, dialogs, inputs |
| `sunken` | #e9e9e9 | Wells: code blocks, thinking body, inline code, meter track |
| `bubble` | #e9e9e9 | User message bubble |
| `tint-well` | #fafafa | One step above `canvas`: activity and tool-row pills, chips and uploads on the well, the settled question block and the finish card (`muted` text 6.61:1, `faint` glyphs 5.34:1) |
| `tint-hover` | #e8e8e8 | Opaque hover surface on `rail`, `canvas`, and `raised` |
| `tint-selected` | #e2e2e2 | Selected row on the rail |
| `code-bg` | #ededed | Neutral background for code |
| `selection` | #d9d9d9 | `::selection` |
| `backdrop` | rgba(17,17,17,.35) | Behind dialogs, the drawer and overlay panels |
| `scrim` | rgba(10,10,10,.8) | Behind the image lightbox |
| `float` | #ffffff (dark #232323) | What floats: menus, popovers, selects' lists, dialogs |
| `fill-hover` / `fill` / `fill-strong` / `fill-press` | rgba(110,110,110, .08 / .12 / .18 / .26) (dark rgba(120,120,120, .18 / .24 / .32 / .42)) | The tonal ramp of a control: hover, at rest, selected, pressed. Translucent, so one value reads on `rail`, `canvas` and `raised`; never under a sticky head, where the opaque tints stay |
| `accent-tint` (`-hover`, `-press`) | rgba(4,105,181, .10 / .16 / .22) (dark rgba(137,195,254, .16 / .22 / .30)) | A tinted button and a question block's fill |
| `error-tint` (`-hover`, `-press`) | rgba(200,18,25, .10 / .16 / .22) (dark rgba(255,161,149, .15 / .22 / .30)) | A destructive button at rest, hover and pressed |
| `warning-tint` | rgba(134,99,2,.14) (dark rgba(223,184,103,.14)) | A warning block's fill |
| `track` | #878787 (dark #737373) | A switch's off track, 3:1 on every surface |

### Text
| Role | Value | Use |
|---|---|---|
| `ink` | #1c1c1c | Titles, selected and needs-you rows, user bubble text, code |
| `body` | #444444 | Assistant prose, default UI text, rows at rest |
| `muted` | #5a5a5a | Meta, captions, times, ledger rows, shelf headers, placeholders, thinking text |
| `faint` | #686868 | Glyphs only: chevrons, idle and closed marks, separators, version (≥3:1) |

### Lines
| Role | Value | Use |
|---|---|---|
| `hairline` | #dcdcdc | The sidebar's seam (`rail-edge`), markdown table rules and `hr` inside provider prose |
| `hairline-strong` | #c2c2c2 | The centre of every fading rule (`fade-rule`, `fade-rule-y`), the scrollbar thumb |

No chrome draws a full-width or full-height line, with one exception: the sidebar's seam (`rail-edge`) is a full-height 1px `hairline`.
Where a seam still needs a rule (menu groups, the shelf headers, the answer under a question block, the tool rows' indent, the thinking text's left edge, the Changes list's foot, a dialog's secondary actions, the panel handle) it is a 1px gradient that fades out over its first and last 18% (`.fade-rule` horizontal, `.fade-rule-y` vertical, in `index.css`).
Everywhere else separation is spacing, a surface step or an elevation level.

### Action and signal
| Role | Value | Use |
|---|---|---|
| `primary` / `on-primary` | #1c1c1c / #ffffff (dark #ffffff / #1c1c1c) | The ink fill: the `ink` button (the composer's Stop), tooltips, step marks. |
| `accent-fill` / `on-accent-fill` | #0064ad / #ffffff (dark #0469b5 / #ffffff) | The primary button. Hover #1974c1 (dark #1772bf), pressed #005b9e (dark #065ea1); white text keeps AA on all three in both schemes. |
| `accent` / `on-accent` | #0064ad / #ffffff (dark #89c3fe / #000000) | Working dot and word, spinners, meters, switches when on, selected radio check, panel handle when active, caret |
| `link` | #0064ad (dark #89c3fe) | Web links in prose, the same blue as `accent` and `focus` (links and file references must read apart from the text and from each other) |
| `file-link` | #086e66 (dark #73d1c5) | A resolved file reference in prose: the file chip's name and glyph, on its `tint-well` chip |
| `accent-wash` | #e3f0ff (dark #0f253b) | Locate flash in the transcript, the Settled shelf header's flash |
| `attention` / `attention-wash` | #9c4c07 / #ffeade (dark #fea66e / #371c0b) | "Needs you": permission and question states, the Needs permission / Needs answer row words, the glyph on a pending card's title, the composer question's chip, the yolo mode icon |
| `success` / `success-wash` | #3d6e01 / #e3f6d6 (dark #97d269 / #1a290e) | Completed mark and "Finished" row word, connected dot, diff `+` counts |
| `warning` / `warning-wash` | #7e5d06 / #f9edd6 (dark #dfb867 / #2f2203) | Interrupted state, reconnecting banner, context meter at ≥90% |
| `error` / `error-wash` | #b10a0f / #ffe9e6 (dark #ffa195 / #391a16) | Failed state, Deny and Delete, error lines, offline banner, diff `−` counts |
| `info` / `info-wash` | #1c1c1c / #e9e9e9 (dark #f5f5f5 / #262626) | Neutral informational tone (`ink` on `sunken`) |

### Diff
| Role | Value |
|---|---|
| `diff-add-bg` / `diff-add-text` | #e3f6d6 / #2e5403 (dark #1a290e / #bee6a2) |
| `diff-del-bg` / `diff-del-text` | #ffe9e6 / #85030a (dark #391a16 / #ffc8c1) |

### Badges
Each Project has a badge: an 8px dot in one of ten tones, in a 16px slot (the dot replaced two letters on a filled square, which were too small to read and outshouted the state pill). The service still picks two characters from the name (unique among Projects, kept across renames) and stores them with the palette key; the UI shows only the tone.
The tones belong to the Even family grown from the owner's `#c81219` red and `#498100` green anchors, each tone darkened just enough to keep 4.5:1 as text on rail, hover, selected and fill rows. The dot is decorative (`aria-hidden`): the Project name beside it carries the meaning, so colour is never the only cue.
They appear in sidebar Thread metadata (the Project name beside the badge is `muted`), Home, the Project filter, the Thread header and the Edit and Remove project dialogs; the Add project dialog says the colour is assigned when added, since available colours can change before creation.

| Token | Value | On `on-primary` text | Against `rail` | Against `canvas` |
|---|---|---|---|---|
| `badge-red` | #c60b15 | 6.07 | 5.18 | 5.57 |
| `badge-orange` | #9c4c05 | 6.09 | 5.20 | 5.58 |
| `badge-amber` | #7e5d05 | 6.08 | 5.19 | 5.58 |
| `badge-lime` | #626602 | 6.14 | 5.24 | 5.63 |
| `badge-green` | #3e6e02 | 6.11 | 5.22 | 5.61 |
| `badge-teal` | #086e67 | 6.11 | 5.22 | 5.61 |
| `badge-cyan` | #006c80 | 6.08 | 5.19 | 5.57 |
| `badge-blue` | #0464ab | 6.15 | 5.25 | 5.64 |
| `badge-violet` | #754db1 | 6.08 | 5.20 | 5.58 |
| `badge-pink` | #a7386b | 6.14 | 5.24 | 5.63 |

Every tone clears AA for white (`on-primary`) text on it (≥4.5:1; the tightest is `badge-green` at 4.75) and the 3:1 non-text minimum against the sidebar (`rail`, tightest 4.06) and the canvas (`canvas`, tightest 4.35).
A new tone must keep both.

### Contrast (WCAG 2.x, computed)
The neutral text ladder (`ink`, `body`, `muted`) clears AA (≥4.5:1) on every opaque surface in both schemes (`muted` on `tint-selected` is 5.36 in Light and 5.87 in Dark); `faint` is glyph-only and held at ≥3:1 (4.30 on `tint-selected` in Light, 4.05 in Dark).
`accent`, `link`, `file-link`, `attention`, `success`, `warning`, and `error` all clear AA on `raised`, `tint-well`, `canvas`, and `rail` in Light and on every opaque surface in Dark; `on-primary` on `primary`, `on-accent` on `accent`, `on-accent-fill` on `accent-fill`/`-hover`/`-press`, and both diff pairs clear AA in both schemes.
`tests/theme.test.mjs` checks opaque and translucent combinations across `rail`, `canvas`, `surface`, `raised`, `float`, and `sunken`.
A pressed step (`fill-press`, `error-tint-press`) lasts only while the pointer is down and is held at 3:1.
`accent-tint` and `warning-tint` have no caller and are not checked; the test fails when one gains a caller, and its pairs are added then.
Do not lighten text tokens or darken the light grounds carelessly.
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
A redeployed service shows the same way, once, as a snackbar floating over the pane 12px under the header bar (`raised` pill, `float` shadow, "UAM was updated." with an `accent` dot and a small primary **Reload**), so nothing above it moves: only while a draft, an upload or an open popup stops the page from reloading itself; never repeated.
A render error inside one transcript entry, the conversation, a side panel or the main pane stays there: one `ui` `muted` line in its place ("This message could not be shown.", "This conversation…", "This panel…", "This view…") until that part changes, and React logs the error to the console. Anywhere else, it replaces the whole page with one calm `canvas` screen (`role="alert"`): `display-md` "UAM could not show this page", the error's message in `ui` `muted` (never its stack; React logs the rest to the console) and a primary **Reload**.

**Safe areas.**
The page is an installable web app (`viewport-fit=cover`), so the shell pads all four sides with `env(safe-area-inset-*)`: the headers, the connection strip and the pinned composer keep clear of a notch, rounded corners and the home indicator, and the drawer and the side sheets, which are fixed to the viewport, pad their own top, bottom and outer edge.
Nothing else reads the insets.
While the on-screen keyboard is open (the visual viewport over 100px shorter than the page, not pinch-zoomed), the shell takes the visual viewport's height and its top in the page, scroll included (`lib/viewport`, `--app-height`, `--app-top`), and drops its bottom inset, so the composer sits on the keyboard whatever the browser panned or scrolled; mobile browsers resize neither the page nor `dvh` for it.
While it is open the composer's textarea stops at 30% of that height and scrolls inside, so a long prompt leaves the conversation and Send in view, and a phone's bottom-docked dialogs and bottom sheets rest on the keyboard (`--app-bottom`, the room it covers at the foot of the layout viewport) within the height it leaves; each takes one step with the keyboard, nothing animates.
Once it closes the page goes back to its top, which iOS can leave scrolled.
On iOS the drawer's dim starts at the drawer's edge rather than the screen's: iOS paints the status bar in the colour of a full-width fixed element at the top edge, and the dim there turned it grey.

### Side panels (Changes, File preview, Charts, Published pages, Command output)
From 1280px a panel sits inline to the right of the column and is **resizable**: an 8px handle on its inner edge (`role="separator"`, `aria-orientation="vertical"`, `aria-valuenow/min/max`), drag with pointer capture, arrow keys step 16px (64 with Shift), Home/End go to the limits, Enter or double-click resets to the default.
Width is clamped to 320px … min(880px, main pane − 480) so the chat column keeps at least 480px (the main pane is the viewport less the sidebar, open or collapsed to its rail), and saved per panel in `localStorage` (`uam.panel.changes`, etc.).
If the browser blocks storage, resizing still works for the life of the panel.
Removing the handle during a drag restores the cursor and text selection.
The width is applied as the `--panel-w` custom property through CSSOM during the drag, so nothing re-renders per pointer move.
Between 960 and 1279px a panel is a 440px overlay from the right; below 960px it is a full-screen sheet.
Overlays and sheets are Base UI dialogs (focus trap, Esc, a backdrop that fades both ways) that slide in and out over `slow`; an inline panel commits the column's width at once and slides over the space it left, and slides out before it leaves.
Switching to a sheet during an inline exit finishes the close immediately.
Overlays and sheets do not resize.
One panel is open at a time (`Changes`, `FilePreview`, `PinnedChartsPanel`, `ArtifactsPanel`, or `CommandOutputPanel`): inline, a panel replaced by another leaves at once (no slide-out), so the column takes one width step and only the incoming panel slides in; on a panel's first opening in the page, while its code loads, the outgoing one slides out instead, so the column never widens to full in between.
Inline, a press closes a side panel only when it lands on the conversation's empty canvas: the composer, the whole dock and any control in the conversation (a button, link, field, select or label, `[role=button]` or `[aria-expanded]`) leave it open, as does a press that ends with a text selection.
Reopened in the same Thread, Changes comes back on its scope, file and diff scroll; a turn's **View changes** opens on that turn instead, and another Thread starts on the defaults.
When the default scope has no files and **All changes** has some, Changes opens on **All changes**.
Inline, Esc closes a side panel only from inside the panel or with nothing focused (Esc in the conversation or the composer is theirs).
Closing a panel returns focus to what opened it (the header button, a turn's **View changes**, or the file chip).
The handle shows its grip on hover and focus: the fading rule turns into a solid `accent` line.
In `FilePreview`, a Markdown file renders with its headings stepping down (h1 `display-md`, h2 `display-sm`, h3 `chat-lg`; a reply's stay at body size) and an HTML page shows its source.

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
In Dark the Raised, Floating and Modal levels also carry a still 1px top highlight inside the ring (`inset 0 1px 0` white at 7–8%), so a float reads as lit from above instead of only outlined; Light is unchanged and nothing animates it.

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

One scale of three (each a step softer): `sm` 8px for controls (buttons, inputs, selects, menu items, chips, state tags and blocks, the segmented track, switches), `md` 12px for cards and popups (Thread rows, subagent cards, question blocks, code blocks, menus, popovers, the inline picker), `lg` 16px for the surfaces that float over the pane (the composer, the pending interaction card, dialogs, Settings cards, the user bubble). `xl` 20px is for dialogs. `xs` 6px stays for what is under 24px tall (inline code, the Project badge, a segment and the thumb inside a segmented control, the switch thumb). `full` is dots, spinners, the Send and Stop circles and the activity and tool-row pills.
