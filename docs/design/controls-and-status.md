---
id: design/controls-and-status
kind: design
summary: Making actions, progress, decisions and reported usage understandable.
status: current
topics: [design, menus, dialogs, scrolling, confirmations, folder-picker, buttons, status-line, todo-reader, state-marks, usage]
covers:
  - web/packages/ui/src/components/ui/
  - web/packages/ui/src/components/FolderPicker.tsx
  - web/packages/ui/src/components/StatusLine.tsx
  - web/packages/ui/src/components/Todos.tsx
  - web/packages/ui/src/components/LiveOutput.tsx
  - web/packages/ui/src/components/Usage.tsx
  - web/packages/ui/src/components/UsageButton.tsx
  - web/packages/ui/src/components/UsageModels.tsx
  - web/packages/ui/src/components/common.tsx
  - web/packages/ui/src/lib/todos.ts
  - web/packages/ui/src/lib/stop.ts
  - web/packages/ui/src/lib/failure.ts
---

# Controls and status

## Components overview

Use familiar controls for familiar actions. People should recognise an
action and its consequences wherever it appears.

## Menus, context menus, tooltips, selects, dialogs

Keep actions reachable by keyboard and touch, including those offered on
right-click. Make the trigger and current choice identifiable without
hover. Restore focus to a useful place after dismissal.

## Scrolling

Let people read long output, reach the last option and get back to their
draft. New activity should leave earlier text in place for someone reading
history. Contain wide content so it cannot hide unrelated controls.

## Floating panels

Keep the target visible or named. Make it clear whether the user can keep
working behind a panel and which view Escape will close.

## Confirmations

Name the affected item and explain what will be removed, stopped or
retained. Make cancellation easy. When the user can grant permission
beyond one call, show the wider scope before they decide.

## Folder picker

These are directories on the service host. Let people verify the path
before choosing it and distinguish an unreadable folder from an empty one.

## Buttons and inputs

Keep the action understandable without its icon. Explain unavailable
choices and preserve input when a submission fails.

## State marks

Distinguish work in progress, work waiting on a person, and work that
ended. A finished turn can still need review. See
[[guide/threads#States shown for each session]].

## Status line

Help readers answer “What is happening now?” When the foreground turn
ends, make any remaining background work discoverable.

## Strip sheet and todo reader

Keep progress tied to the turn and agent that reported it. A previous
turn's checklist can help explain history without implying current work.

## Account allowance in Usage

Distinguish the account's remaining allowance from a Thread's budget
and from estimated cost. Missing usage is unknown. See
[[guide/usage-and-budgets]].
