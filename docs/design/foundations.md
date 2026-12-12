---
id: design/foundations
kind: design
summary: Reading, identifying work and keeping your place across themes and screen sizes.
status: current
topics: [design, themes, typography, layout, badges, contrast]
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

UAM is used for long conversations and quick checks across many Threads.
Make the reply easy to read and urgent requests easy to find, even while
several agents are streaming updates.

## Principles

A person scanning a list needs to distinguish where work belongs, what is
running and which action needs a decision. Keep these signals consistent
when the same Thread appears elsewhere. Leave enough context to tell
similarly named Projects, branches and commands apart.

## Colors

### Theme

Light, Dark and Match system are browser preferences. Check new interactions
in both schemes, including selection, disabled controls and keyboard focus.

### Lines

Use spacing or a separator to clarify which actions belong together.
Keep that distinction visible in both themes.

### Badges

A badge identifies a Project. Keep the name available so people can
distinguish Projects with the same colour. Pair status colours with words
or recognisable symbols.

### Contrast (WCAG 2.x, computed)

When using a new foreground and background together, include the pair in
the [[design/tokens|theme checks]]. A translucent
fill can read differently over another surface.

## Typography

People alternate between reading prose and checking exact commands, paths
and diffs. Preserve significant spacing and make the full text available
when a label is shortened.

## Layout

### Shell

On desktop people can resize or collapse navigation. On a phone they can
open it temporarily. Changing the available space should leave the same
Thread selected and its draft intact.

### Side panels (Changes, File preview, Charts, Published pages, Command output)

Keep the route back to the conversation obvious. Let people inspect a
wide diff or long output without pushing the composer off screen or
losing their place in the conversation.

### Breakpoints

Choose the arrangement that fits the available space, including when zoom
or an on-screen keyboard reduces it. See [[design/controls-and-status#Scrolling]].

## Elevation & Depth

A reader should be able to tell which surface owns an action and where
focus will return when it closes.
