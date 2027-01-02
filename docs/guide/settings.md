---
id: guide/settings
kind: guide
summary: Find a setting, turn features on or off, and configure Threads, models, accounts and the server.
status: current
topics: [settings, preferences, output-styles, task-defaults, configuration]
covers:
  - internal/store/trusted_domains.go
  - internal/web/settings.go
  - internal/web/trusted_domains.go
  - internal/web/agent_prompt.go
  - internal/web/output_style.go
  - web/e2e/settings*.spec.ts
  - web/packages/ui/src/components/Settings.tsx
  - web/packages/ui/src/components/SettingsNav.tsx
  - web/packages/ui/src/components/settings/
  - web/packages/ui/src/components/OutputStyles.tsx
---

# Settings

Part of [[guide/index]].

Open **Settings** with the gear at the foot of the sidebar. It is a window over your
Thread, on the page that you looked at last. The Thread goes on behind it. The list has 16
pages, always in the same order. The cross, Escape, the Back button of the browser and a
press beside the window bring you back to your Thread, at the same place. On a phone the
window fills the screen: you see the list first, then a page.

Type what you look for into **Find a setting** and press Enter to go there. This changes
nothing. **Search** finds settings too.

The small **i** after a name tells what the setting does. A line at a row tells only what
is so now: why it is off, or what a change ends, for example "2 threads ship now. Off ends
that." at **Ship**.

UAM saves a change at once and says so at its row, with **Undo** for a moment. If the
server refuses the change, the row tells you why, and **Try again** sends it once more. A
change applies to the server, so to all your browsers. Only **Appearance**, and the first
switch of **Alerts**, apply to one browser.

If you type a text and open another page or a Thread before you save, the text is still
there when you come back in the same window. A key, a token or a passphrase is not kept,
so a press beside the window does not close it while you have typed one.
While a form has unsaved edits, Escape leaves it open; choose **Cancel** to discard them.

A word at the end of a page in the list tells you that the page needs you, or that its
feature is **Off**.

## Features

**Settings → Features** turns large parts of UAM on or off. If you turn one off, UAM
hides its controls and keeps your choices.

| Feature | At first | What it does |
|---|---|---|
| **Spec Kit** | Off | Offers new Threads to [[guide/spec-tools|write a specification and a plan]] before the code. |
| **Check gate** | Off | Runs the Project's [[guide/conversation#Check gate|tests after a turn]] in Allow all. |
| **Thread messaging** | On | Lets Threads [[guide/agents-and-automation#Messages between Threads|send messages to each other]], each only to one that you tagged with `@`. |
| **Event triggers for routines** | Off | Lets [[guide/agents-and-automation#Event routines|events of the repository]] start routines. |
| **Backups** | Off | Turns on the page [[guide/backups|Backups]]. |

**High risk** has all switches that let an agent act without your word, or with your
rights. One that is on has a warning colour.

| Feature | At first | What it does |
|---|---|---|
| **Start threads without confirmation** | On | Lets an agent in Allow all start Threads [[guide/approvals-and-safety#Launch confirmations|without a card]]. |
| **Autopilot** | Off | Lets a Thread [[guide/approvals-and-safety#Autopilot is a high-risk setting, off by default|continue turn after turn]]. |
| **Merge when green** | Off | Lets UAM [[guide/agents-and-automation#Review comments and merging|merge a request]] when its checks pass. |
| **My browser** | Off | Lets agents use the [[guide/my-browser|Edge or Chrome on your own computer]], with your sign-ins. |
| **My computer** | Off | Lets agents run [[guide/my-computer|PowerShell commands on your own Windows computer]]. UAM asks you before each command that is not on your list. |

## New threads

**Start with** sets the approval mode, the model, the effort and the context size with
which a Thread starts, and when Copilot
[[guide/usage-and-budgets#Compacting|compacts]]. **Open issues on the new thread page**,
off by default, lets you start
[[guide/git-and-gitlab#Threads from open issues|Threads from issues]].

**Use the instructions of UAM**, off by default, gives the main agent a shorter text in
place of Copilot's own working rules, so each request has fewer tokens. **Change** opens
that text. You can change all of it, and **Reset to default** puts the text of UAM back.
These stay as they are: your `AGENTS.md` and other instruction files, the skills, the
output style, Copilot's safety rules, and what the agent must know to use UAM itself.
Subagents keep Copilot's instructions. An open Thread takes a change when it opens again.
Copilot outside UAM does not change.

**Output styles** has instructions for how the agent answers, for example short or in
simple English. A new Thread uses its own choice, else the one of its Project, else the
default. A started Thread keeps its style.

## Conversation

| Setting | At first | What it does |
|---|---|---|
| **Enter while a thread is running** | Send now | [[guide/conversation#Messages while a turn runs|Adds your message to the running turn]], or queues it. |
| **Suggest replies** | On | [[guide/conversation#Suggested reply|Suggests your next message]]. |
| **Suggest settling** | On | [[guide/threads#Settle suggestion|Marks Threads that you can settle]]. |
| **Limit the threads that work at the same time** | Off | Lets further Threads [[guide/threads#Threads that wait to start|wait to start]]. |
| **Retry failed turns** | On | [[guide/conversation#Failure recovery|Continues]] after a rate limit or a full context. |
| **Offer Fusion when a model is rate-limited** | Off | Asks you if Fusion may [[guide/conversation#Failure recovery|finish the request]]. |
| **Resume interrupted turns** | In Allow all | [[guide/running-the-service#Resume interrupted turns|Continues work]] that a stop of UAM cut. |

## Projects and Git

- **Projects and worktrees** has the disk space and the choices for new Threads: a [[guide/git-and-gitlab#Branches and worktrees|new worktree]] or the Project
  folder, the branch prefix, the first folder for **Add project**, the
  [[guide/git-and-gitlab#Worktree setup|setup command]] of each Project, and (while
  **Check gate** is on) the [[guide/conversation#Check gate|check command]] of each Project.
  **Delete merged branches on the remote too** is on by default. Below them, tabs have all
  worktrees that UAM made, the largest first, the branches without a worktree, and what was
  removed. **Clean up merged…** removes the ones that are
  [[guide/git-and-gitlab#Cleanup and recovery|merged]].
- **Archived threads** lists the [[guide/threads#Archived|archived Threads]].
- **Git and pipelines** has what UAM does by itself with a Thread's branch: send
  failed pipelines or review comments back, and investigate failed GitLab pipelines.
  **Ship** adds a button that takes a Thread's work to a merged request. While it is on,
  **Review by a second model** has another model look for real faults before the merge.
  Each switch is off by default. See [[guide/agents-and-automation#Failed pipelines]] and
  [[guide/git-and-gitlab#Ship]]. **Texts** has your
  [[guide/copilot#Copilot configuration|rules for commits and pull requests]], for all
  Projects.

## Models and accounts

- **Models** hides models from the menus and has the token price of each model. The models
  of the menus are in view. **Not in the menus** opens the others. It also adds providers with
  [[guide/copilot#Custom models (bring your own model)|your own models]].
- **Background AI** has the two models that UAM uses itself, their daily limit and
  their log. See [[guide/usage-and-budgets#Background AI]].
- **Accounts** has the [[guide/copilot#GitHub Copilot sign-in|sign-in to GitHub Copilot]],
  the update of the Copilot CLI, the restart of Copilot, and the
  [[guide/git-and-gitlab#GitLab authentication and settings|sign-in for each GitLab
  host]].
- **Browser and computer** is there while **My browser** or **My computer** is on. It
  checks what the [[guide/my-browser|browsers for agents]] need and shows how many threads
  use them. It has the
  [[guide/my-computer|script and the key of your Windows computer]], the list of allowed
  commands and what ran.

## Server

- **Health** shows [[guide/running-the-service#Health|what works and what does not]], and
  the version of UAM with its restart.
- **Access** signs out browsers and
  [[guide/running-the-service#Replace the access token|makes a new access token]].
- **Alerts** has the [[guide/running-the-service#Notifications|notifications]] of this
  browser and the [[guide/running-the-service#Alerts to a web address|web address]] that
  gets the same notices, for example ntfy, Slack, Teams or a script.
- **Backups** makes and restores [[guide/backups|backups]]. It is there while the feature
  is on.
- **Session stats** shows [[guide/usage-and-budgets#Session stats|counts over all
  sessions]].

**Trusted domains**, on the page **Access**, lets published pages and opened HTML
files load from other hosts. Add a host such as `grafana.example.com`, a
wildcard such as `*.example.com`, or an IPv4 address, with a port if necessary.
**These pages can also send data to the hosts you add.** UAM refuses a wildcard such as
`*.com` or `*.github.io`, because it covers sites of anybody. Reopen a page to use a
change.

## Appearance

This page has the look, the theme and the motion of this browser. **Look** is **Paper**,
which is warm and quiet, or **Transit**, which has strong lines and signal colours.
**Theme** is **Match system**, **Light** or **Dark**. If Windows High Contrast is on, the
page uses its colours. Only one thing moves on the page: the dot of the running step in
the open Thread. **Motion** is **Match system**, **On** or **Off**. **Match system**
follows your system, which can ask for less movement. **Off** holds the dot still, and
**On** always moves it.
