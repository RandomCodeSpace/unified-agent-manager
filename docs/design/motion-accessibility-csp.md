---
id: design/motion-accessibility-csp
kind: design
summary: Respecting motion preferences, keeping controls accessible and isolating untrusted content.
status: current
topics: [design, motion, accessibility, csp, keyboard]
covers:
  - web/packages/ui/src/index.css
  - web/packages/ui/src/lib/motion.ts
  - web/packages/ui/src/components/ui/appear.tsx
  - web/packages/ui/src/components/ui/collapse.tsx
  - internal/web/server.go
  - internal/web/artifacts.go
---

# Motion, accessibility and safe rendering

## Motion

Motion can draw attention to live work. State changes must still be
understandable with motion off. Respect the browser's chosen setting,
including the system preference in Match system mode.
See [[guide/settings#This browser]].

## Accessibility

Keep focus visible and reading order meaningful. People using a keyboard,
touch or a screen reader need to be able to find pending requests, decide
and resume typing. A stream of tool output should neither steal focus nor
drown out a question.

Check that controls remain reachable with zoom, long names and the phone
keyboard open. Use text or shape alongside colour.

## CSP constraints

Treat agent output and workspace files as untrusted. Reading a reply must
not give its author script access to UAM or silently contact an arbitrary
image host. Preserve the main page's content security policy and the
isolation of diagrams and published pages.

See [[architecture/composer-and-media#Diagrams in a sandboxed frame]] and
[[guide/conversation#Images in replies]].
