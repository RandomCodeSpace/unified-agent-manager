---
id: design/tokens
kind: design
title: UAM web design
summary: What people need to see and control while work runs, and where to find the live theme.
status: current
topics: [design, tokens, themes, navigation, accessibility]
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
---

# UAM Web Design System

People leave UAM running while they do other work. When they return, they
should be able to find the right Thread, see what changed, tell whether
anything needs their attention and decide what happens next.

Use the existing interface as a starting point. An interaction can change
shape if it keeps those decisions clear on a phone, at a desk and with a
keyboard. For instance, a phone can put one send action in a menu as long as
people can tell whether their message will interrupt work or wait.

- [[design/foundations]] covers reading and navigating a busy workspace.
- [[design/shell-and-navigation]] covers switching contexts without losing work.
- [[design/transcript]] covers following a turn and checking its evidence.
- [[design/composer-and-review]] covers sending, stopping and reviewing changes.
- [[design/controls-and-status]] covers choices, confirmations and progress.
- [[design/motion-accessibility-csp]] covers access and safe rendering.

The live theme is in `web/packages/ui/src/index.css`. The tests in
`web/packages/ui/tests/theme.test.mjs` check both schemes and contrast
for the combinations they cover.
