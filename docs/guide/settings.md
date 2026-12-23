---
id: guide/settings
kind: guide
summary: Find a setting, turn features on or off, and configure Threads, models, accounts and the server.
status: current
topics: [settings, preferences, output-styles, task-defaults, configuration]
covers:
  - internal/store/trusted_domains.go
  - internal/web/settings.go
  - internal/web/spec.go
  - internal/web/spec_setup.go
  - internal/web/spec_extensions.go
  - internal/web/spec_agents.go
  - internal/web/sdd_first.go
  - internal/web/trusted_domains.go
  - internal/web/output_style.go
  - web/e2e/settings*.spec.ts
  - web/packages/ui/src/components/Settings.tsx
  - web/packages/ui/src/components/SettingsNav.tsx
  - web/packages/ui/src/components/settings/
  - web/packages/ui/src/components/OutputStyles.tsx
---

# Settings

Open **Settings** and type a control or option into **Find a setting**.
Press Enter to go there without changing it. Esc returns to your Thread.
Settings apply across browsers unless marked **This browser**.

## Features

Use **Settings → Features** to turn a feature on or off for the server.
Turning a feature off hides its controls and keeps its saved configuration.
Search for the feature in **Find a setting** to turn it back on.

- **Spec-driven development** controls [[#SDD]]. Choose Spec Kit, OpenSpec
  or both. Turning the main switch off keeps that choice.
- [[guide/conversation#Check gate]] runs project checks after edits in
  Allow all. Review each project's command before using it.
- [[guide/agents-and-automation|Thread messaging]] lets linked Threads
  exchange messages. Grouping a parent and its children does not grant
  permission to exchange messages.
- [[guide/approvals-and-safety#Autopilot is a high-risk setting, off by default|Autopilot]]
  lets a Thread keep working across turns. Routines have a separate setting.
- [[guide/agents-and-automation#Event routines|Event triggers for routines]]
  lets repository events start routines. Turning this off pauses those routines.
- [[guide/approvals-and-safety#Terminal|Terminal]] gives everyone signed
  in a shell as the service user.
- [[guide/backups|Backups]] makes **Settings → Server → Backups** available.

## Threads

- **New threads** sets the starting model, effort, context size and permissions
  across Projects. If Assisted is unavailable, the Thread starts in Safe.
  The [[guide/usage-and-budgets#Compacting|compaction threshold]] also
  applies to existing Threads when reopened. **Open issues on the new thread
  page**, off by default, lets you start
  [[guide/git-and-gitlab#Threads from open issues|Threads from issues]].
- **Conversation** controls whether Enter adds to a running turn (**Send now**)
  or queues the message (**After this turn**). Look here for suggestions
  and child Thread reports. **Show provider icons
  on Threads** adds the [[guide/threads#Sidebar|model providers]] a Thread
  used to its sidebar row. **Threads that work at the same time** limits
  how many work at once, from 1 to 20, and lets the others
  [[guide/threads#Threads that wait to start|wait to start]]. It is off by
  default. **Retry failed turns**
  waits for a rate limit to lift and continues, or compacts a full context and
  continues once. Your next message, Stop or settling cancels a pending retry.
  **Resume interrupted turns** chooses which Threads
  [[guide/running-the-service#Resume interrupted turns|continue after a restart]]:
  **Never**, **In Allow all** or **Always**. **Type
  secrets for agents' commands** lets you give a
  [[guide/approvals-and-safety#Passwords and tokens|password or token]]
  to one command in a masked field. **Offer
  Fusion when a model is rate-limited** lets Copilot offer to finish a
  rate-limited request on Fusion. UAM asks you each time. The
  [[guide/approvals-and-safety#Launch confirmations|launch preference]]
  under **High risk** lets you require confirmation for every new Thread in Allow all.
- **Output styles** saves instructions for how the agent should answer. A new
  Thread takes its own choice first, then the **Edit project** choice, then the
  global default. A change of the defaults leaves existing Threads on their
  style. **Copilot** is the provider's own style.
- **Projects & worktrees** sets the default folder, the branch prefix and each
  Project's [[guide/git-and-gitlab#Worktree setup|setup command]]. Review
  disk usage here. With [[guide/conversation#Check gate]] on, this page
  also shows the command each Project runs after edits.
- **SDD** configures [[guide/spec-tools|Spec Kit and OpenSpec]]. By
  default UAM reads a Project's Spec Kit (`.specify/`) or
  OpenSpec (`openspec/`) files to offer the tool's workflow in a Thread and
  show its steps. UAM does not install either tool. With the switch off,
  UAM does not read those files and does not show the workflow. When a
  tool's command is on UAM's `PATH`, UAM can set the tool up in a Project
  for Copilot. It runs `specify init` or `openspec init` in the Project's
  folder, with telemetry off and a 60 second limit, and never runs git.
  Check again reloads the Thread's skills and agents and reads the folder
  again. When OpenSpec's command is missing from UAM's `PATH` but your
  login shell finds it, Check again reports that UAM needs a restart.
- **Archived** lets you unarchive a Thread without starting work. See
  [[guide/threads#Settle, archive, and delete]] before deleting one.
- **Commits & pull requests** holds UAM's own
  [[guide/copilot#Copilot configuration|rules for commits and pull requests]].
  They apply to every Project.
- **Pipelines & reviews** has what UAM does by itself with a Thread's branch:
  send failed pipelines or review comments back, merge when green, and
  investigate failed GitLab pipelines. **Ship** offers
  [[guide/git-and-gitlab#Ship|Ship]] in each Thread's menu and in
  **Changes**: one click takes that Thread's work to a merged request. Each
  switch is off by default. See
  [[guide/agents-and-automation#Failed pipelines]].

## SDD

This section appears when a workflow selected in **Features** has its
command on UAM's `PATH`. Spec Kit uses `specify` and OpenSpec uses `openspec`.
UAM lists the commands it found and shows settings for the selected tools.

**Start the next step by itself** is off by default. With it on, an
Allow all Thread starts the next step when a guided step ends. An Assisted
Thread starts it when the Decision model finds no question left for you.
See [[guide/spec-tools#Steps that start by themselves]].

The setup defaults specify which org files UAM adds to a Project before
it runs the tool's [[guide/spec-tools#Setup|setup command]].

- **Constitution** becomes `.specify/memory/constitution.md` (Spec Kit).
- **Extension catalogs** becomes `.specify/extension-catalogs.yml` (Spec
  Kit). It replaces Spec Kit's public catalogs in that Project.
- **Project config** becomes `openspec/config.yaml` (OpenSpec).

A value is an absolute path, a path starting with `~/` (the home folder
of the user UAM runs as) or an `https://` address, such as
`https://git.corp.example/sdd/constitution.md`. UAM refuses `http://`
addresses, addresses with a user name or password, and relative paths.
UAM downloads an address at every setup and keeps no copy. Clear a field
to stop adding that file.

Each tool's block also has two first-step texts: **First step for
existing code** and **First step for a new project**. The setup dialog
offers the one that matches the folder, sent after the first step's
command. Spec Kit's text for existing code starts as "Review the
repository structure, README, and CI configuration..." and OpenSpec's as
"Read the repository structure, README, and CI configuration...". The
texts for a new project start empty, so the first step asks. A saved
empty text sends the command alone. **Reset to default** puts the
default back. A text holds at most 4000 bytes and no control characters
other than newline and tab.

When `specify` is found, **Show extension hooks and commands** shows the
hooks and commands of a Project's Spec Kit extensions in its Threads. It
is off by default. See [[guide/spec-tools#Extension steps]].

When `specify` is found, **Spec Kit extensions** lists the built-in
extensions and the entries of your org's catalogs. Pick a Project to
install or remove them there. See [[guide/spec-tools#Extensions]].
**Suggest extensions for each Project**, off by default, starts that list
with the extensions suggested for the picked Project. See
[[guide/spec-tools#Suggestions]].

**Send steps to agents**, off by default, adds a line to each step UAM
sends that names the custom agent to use. Its **Step agents** table has a
row for each Spec Kit step, with **Test tasks** and **Parallel [P] tasks**
under Implement, and a row for each OpenSpec step: Propose, Apply and
Archive. Each row picks an agent or **Copilot decides**, the default. The
table offers the agents Copilot lists outside a Project: User
(`~/.copilot/agents`), Plugin and Remote. It leaves out Spec Kit's own
`speckit.*` agents and agents the model may not start. **Edit project**
has the same rows, with the Project's own agents (`.github/agents`) too.
See [[guide/spec-tools#Step agents]].

**Allow a specs repo**, off by default, lets a Project keep its specs in
a separate git checkout that several Projects can share. Off, every
Project keeps its specs in its own folder. See
[[guide/spec-tools#Specs repo]].

**Start specs from GitLab issues**, off by default, offers **From issue**
on a Thread's first Spec Kit or OpenSpec step when the Project's GitLab
host has `glab` signed in. See [[guide/spec-tools#From a GitLab issue]].

## Models & AI

Use **Models** for picker visibility and token prices, and **Custom
providers** for your own endpoint. **Background AI** has the two models UAM
uses itself, the Utility model and the
[[guide/copilot#Decision model|Decision model]], with their daily limit and
their log. See [[guide/usage-and-budgets#Background AI]].

## Accounts

Use **GitHub Copilot** for [[guide/copilot#GitHub Copilot sign-in|sign-in]],
CLI updates and runtime restarts. Use [[guide/git-and-gitlab|GitLab]]
to configure and check access per host.

## Server

Use **UAM and access** to restart UAM with the current version or an installed update,
revoke this browser's session with **Log out**, sign out all other browsers,
[[guide/running-the-service#Replace the access token|make a new access token]] or manage **Trusted domains**.
Adding a host name, wildcard subdomain (`*.example.com`) or IPv4 address (with
an optional port) lets published pages, opened HTML files and Mermaid diagrams
load resources from and send data to that domain; a page already open uses a
change after you reopen it. A wildcard over a public suffix, such as `*.com` or
`*.github.io`, is refused because it would trust every site registered under
it. See [[guide/usage-and-budgets#Session stats]] for activity across sessions.

Use **Health** to see what works on the server, what to do about what does
not, and to download a report for someone who helps. See
[[guide/running-the-service#Health]].

Use **Alerts to a web address** to send UAM's notices also to ntfy, Slack, Teams or
a script. See [[guide/running-the-service#Alerts to a web address]].

Use **Backups** to make, download and restore backups of UAM's data; see
[[guide/backups]].

## This browser

Use **Appearance & notifications** to set this browser's notifications, theme and motion separately
on each browser. With Windows High Contrast on, the page takes the system's
colours: each control has an outline, and what is chosen a thick one.
