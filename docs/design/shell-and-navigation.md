---
id: design/shell-and-navigation
kind: design
summary: Finding work that needs attention and switching Threads, settings and terminals safely.
status: current
topics: [design, sidebar, home, settings, thread-header, terminal, navigation]
covers:
  - web/packages/ui/src/components/Sidebar.tsx
  - web/packages/ui/src/components/Home.tsx
  - web/packages/ui/src/components/Settings.tsx
  - web/packages/ui/src/components/SettingsNav.tsx
  - web/packages/ui/src/components/Task.tsx
  - web/packages/ui/src/components/Panes.tsx
  - web/packages/ui/src/components/CommandRunner.tsx
  - web/packages/ui/src/components/ProjectPicker.tsx
  - web/packages/ui/src/components/Projects.tsx
  - web/packages/ui/src/components/ArchivedTasks.tsx
  - web/packages/ui/src/components/CopilotAccount.tsx
  - web/packages/ui/src/components/ConfigCards.tsx
  - web/packages/ui/src/components/ConfigurationSettings.tsx
  - web/packages/ui/src/components/McpServers.tsx
  - web/packages/ui/src/components/OutputStyles.tsx
  - web/packages/ui/src/components/Routines.tsx
  - web/packages/ui/src/components/Login.tsx
---

# Shell and navigation

## Sidebar

People switch between Threads while work continues elsewhere. Keep Project
identity, unread results and pending requests distinguishable. A filter or
collapsed sidebar should leave a way to reach **Needs you**. Resizing,
searching or opening a menu should preserve the selected Thread and draft.

See [[guide/threads#Sidebar]] for navigation and shortcuts.

## Home and loading states

Home brings together requests that need a response. Show which Thread a
decision belongs to before someone acts. Distinguish a quiet inbox from a
connection that has yet to deliver its first snapshot. If a request was
handled elsewhere, retire the action.

## Settings view

Help people find a setting, understand who it affects and return to their
work. A change in this browser, a service-wide default and an edit to a
Project file have different consequences. See [[guide/settings]].

## Thread header

Make the current Thread, working location and state apparent before
someone sends a prompt or acts on files. Keep a way back from a child
Thread or subagent to the conversation that started it.

## Terminal

Make the target directory and the fact that commands run on the host
clear. Closing a view and stopping a command have different consequences.
See [[guide/approvals-and-safety#Terminal]].
