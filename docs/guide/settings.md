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

Part of [[guide/index]].

Open **Settings** with the gear at the foot of the sidebar. Type what you look for
into **Find a setting** and press Enter to go there. This changes nothing.

UAM saves a change at once. It applies to the server, so to all your browsers. Only
the page under **This browser** applies to one browser.

## Features

**Settings → Features** turns large parts of UAM on or off. If you turn one off, UAM
hides its controls and keeps your choices.

| Feature | At first | What it does |
|---|---|---|
| **Spec-driven development** | On | Guides a Thread through [[guide/spec-tools|Spec Kit or OpenSpec]]. |
| **Check gate** | Off | Runs the Project's [[guide/conversation#Check gate|tests after a turn]] in Allow all. |
| **Thread messaging** | Off | Lets Threads [[guide/agents-and-automation#Messages between Threads|send messages to each other]], each only to one with the same or fewer permissions. |
| **Autopilot** | Off | Lets a Thread [[guide/approvals-and-safety#Autopilot is a high-risk setting, off by default|continue turn after turn]]. **High risk.** |
| **Event triggers for routines** | Off | Lets [[guide/agents-and-automation#Event routines|events of the repository]] start routines. |
| **Terminal** | Off | Gives each person who is signed in a [[guide/approvals-and-safety#Terminal|shell]] on the server. **High risk.** |
| **Backups** | Off | Shows the page [[guide/backups|Backups]]. |

## Threads

- **New threads** sets the model, the effort, the context size and the mode with which
  a Thread starts, and when Copilot [[guide/usage-and-budgets#Compacting|compacts]].
  **Open issues on the new thread page**, off by default, lets you start
  [[guide/git-and-gitlab#Threads from open issues|Threads from issues]].
- **Conversation** has the settings in the [[#Conversation|table below]].
- **Output styles** has instructions for how the agent answers, for example short
  or in simple English. A new Thread uses its own choice, else the one of its
  Project, else the default. A started Thread keeps its style.
- **Projects & worktrees** has the first folder for **Add project**, the branch
  prefix, whether new Threads start in a
  [[guide/git-and-gitlab#Branches and worktrees|new worktree]] or in the Project
  folder, the [[guide/git-and-gitlab#Worktree setup|setup command]] of each Project,
  the disk space, and all worktrees and branches that UAM made.
  **Clean up merged** removes the ones that are
  [[guide/git-and-gitlab#Cleanup and recovery|merged]]. **Delete merged branches on
  the remote too** is on by default.
- **SDD** has the settings for [[#SDD|Spec Kit and OpenSpec]].
- **Archived** lists the [[guide/threads#Archived|archived Threads]].
- **Commits & pull requests** has your
  [[guide/copilot#Copilot configuration|rules for commits and pull requests]], for
  all Projects.
- **Pipelines & reviews** has what UAM does by itself with a Thread's branch:
  send failed pipelines or review comments back, merge when green, and
  investigate failed GitLab pipelines. **Ship** adds a button that takes a Thread's work
  to a merged request. While it is on, **Review by a second model** has another model look
  for real faults before the merge. Each switch is off by default. See
  [[guide/agents-and-automation#Failed pipelines]] and [[guide/git-and-gitlab#Ship]].

### Conversation

| Setting | At first | What it does |
|---|---|---|
| **Enter while a thread is running** | Send now | [[guide/conversation#Messages while a turn runs|Adds your message to the running turn]], or queues it. |
| **Suggest replies** | On | [[guide/conversation#Suggested reply|Suggests your next message]]. |
| **Suggest settling** | On | [[guide/threads#Settle suggestion|Marks Threads that you can settle]]. |
| **Threads that work at the same time** | Off | Lets further Threads [[guide/threads#Threads that wait to start|wait to start]]. |
| **Show provider icons on threads** | Off | Shows the [[guide/threads#Sidebar|model providers]] in the sidebar. |
| **Retry failed turns** | On | [[guide/conversation#Failure recovery|Continues]] after a rate limit or a full context. |
| **Offer Fusion when a model is rate-limited** | Off | Asks you if Fusion may [[guide/conversation#Failure recovery|finish the request]]. |
| **Resume interrupted turns** | In Allow all | [[guide/running-the-service#Resume interrupted turns|Continues work]] that a stop of UAM cut. |
| **Report child threads' checks and merge conflicts** | Off | Adds them to the [[guide/agents-and-automation#Threads started by an agent|note for the creator]]. |
| **Type secrets for agents' commands** | Off | Lets you give a [[guide/approvals-and-safety#Passwords and tokens|password or token]] to one command. |
| **Start threads without confirmation in Allow all** | On | Lets an agent start Threads [[guide/approvals-and-safety#Launch confirmations|without a card]]. **High risk.** |

## SDD

This page is there when a workflow that you selected in **Features** has its command
on the server: `specify` for Spec Kit, `openspec` for OpenSpec. All switches are off
by default.

| Setting | What it does |
|---|---|
| **Start the next step by itself** | UAM sends the next step when one ends. See [[guide/spec-tools#Steps that start by themselves]]. |
| **Start specs from GitLab issues** | The first step can take a GitLab issue. See [[guide/spec-tools#From a GitLab issue]]. |
| **Send steps to agents** | Each step names the agent that does it. See [[guide/spec-tools#Step agents]]. |
| **Constitution**, **Extension catalogs**, **Project config** | Files of your organization that a setup adds. See [[guide/spec-tools#Org files]]. |
| **First step for existing code**, **First step for a new project** | Text that goes with the first step after a setup. See [[guide/spec-tools#First step text]]. |
| **Show extension hooks and commands** | Shows what Spec Kit extensions add. See [[guide/spec-tools#Extension steps]]. |
| **Spec Kit extensions**, **Suggest extensions for each Project** | Installs and removes extensions. See [[guide/spec-tools#Extensions]]. |
| **Allow a specs repo** | A Project can keep its specs in another repository. See [[guide/spec-tools#Specs repo]]. |

## Models & AI

- **Models** hides models from the menus and has the token prices.
- **Background AI** has the two models that UAM uses itself, their daily limit and
  their log. See [[guide/usage-and-budgets#Background AI]].
- **Custom providers** adds
  [[guide/copilot#Custom models (bring your own model)|your own models]].

## Accounts

- **GitHub Copilot** has the [[guide/copilot#GitHub Copilot sign-in|sign-in]], the
  update of the Copilot CLI and the restart of Copilot.
- **GitLab** has the [[guide/git-and-gitlab#GitLab authentication and settings|sign-in
  for each host]].

## Server

- **UAM and access** restarts UAM, signs out browsers and
  [[guide/running-the-service#Replace the access token|makes a new access token]].
- **Health** shows [[guide/running-the-service#Health|what works and what does not]].
- **Alerts to a web address** sends notices to
  [[guide/running-the-service#Alerts to a web address|ntfy, Slack, Teams or a script]].
- **Backups** makes and restores [[guide/backups|backups]].
- **Session stats** shows [[guide/usage-and-budgets#Session stats|counts over all
  sessions]].

**Trusted domains**, on the page **UAM and access**, lets published pages, opened HTML
files and diagrams load from other hosts. Add a host such as `grafana.example.com`, a
wildcard such as `*.example.com`, or an IPv4 address, with a port if necessary.
**These pages can also send data to the hosts you add.** UAM refuses a wildcard such as
`*.com` or `*.github.io`, because it covers sites of anybody. Reopen a page to use a
change.

## This browser

**Appearance & notifications** has the
[[guide/running-the-service#Notifications|notifications]], the theme and the motion of
this browser. If Windows High Contrast is on, the page uses its colours.
