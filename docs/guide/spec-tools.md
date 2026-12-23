---
id: guide/spec-tools
kind: guide
summary: Set up Spec Kit or OpenSpec in a Project, follow their steps in a Thread, and use org files, step agents, extensions and a specs repo.
status: current
topics: [spec-kit, openspec, threads, composer]
covers:
  - web/packages/ui/src/components/spec/
  - web/packages/ui/src/lib/spec.ts
  - internal/spectools/orgfiles.go
  - internal/spectools/extensions.go
  - internal/spectools/hooks.go
  - internal/web/spec_extensions.go
  - internal/spectools/suggest.go
  - internal/web/spec_suggest.go
  - internal/web/spec_agents.go
  - internal/web/spec_issue.go
  - web/packages/ui/src/lib/specHooks.ts
  - internal/web/spec_auto.go
  - internal/spectools/specsrepo.go
  - internal/web/specs_repo.go
---

# Spec Kit and OpenSpec

Part of [[guide/index]].

[GitHub Spec Kit](https://github.com/github/spec-kit) and
[OpenSpec](https://github.com/Fission-AI/OpenSpec) split a feature into steps: write
the specification, plan, make tasks, build. UAM guides a Thread through these steps.
It shows the current step above the message box and sends the tool's command for you.

UAM works with Spec Kit 1.x and OpenSpec 2.x. It does not install them. If your
Project does not use one of them, you do not need this page.

## Start

1. Install `specify` (Spec Kit) or `openspec` (OpenSpec) on the server.
2. Start a new Thread. Above the message box, choose **Use Spec Kit** or **Use
   OpenSpec**. If the Project does not have the tool yet, UAM offers its
   [[#Setup]].
3. Write what you want to build. Choose **Run** for the first step. While the spec files
   are only in the Project folder and not on origin, the Thread starts in that folder.
4. Read the result. Choose **Run** for the next step.

**Settings → Features → Spec-driven development** turns this on or off, for one tool
or both. It is on by default. UAM reads files of the Project for it and calls no model,
apart from [[#Steps that start by themselves|the check in Assisted]] and
[[#Suggestions]]. When it is off, you can still use the commands of the tool yourself.

UAM turns off the telemetry and the update check of OpenSpec, also for the commands of
agents. Spec Kit has no telemetry.

## Offer

UAM offers a tool when the Project has `.specify/` or `openspec/config.yaml`. **Not
now** removes the offer for this Thread. To get it back, open **Tools → Agent** and
choose **Offer again**.

If the tool cannot work, the offer tells why.

| Problem | What to do |
|---|---|
| The command is not installed. | Install it, then choose **Check again**. |
| The command is installed, but UAM does not see it. | Choose **Restart UAM**. |
| The Project uses the tool with another agent. | Choose **Set up for Copilot**. This needs `specify`. |
| OpenSpec keeps the specs outside the repository. | UAM cannot guide this Project. |
| The version is not supported. | The **Feature** panel lists the files, but there are no steps. |

## Setup

UAM can set the tool up in a Project. Choose the offer in a new Thread. The dialog
shows the command, the new folders and the first step.

- **Set up and start** runs `specify init` or `openspec init` in the Project folder and
  sends the first step. The command can run for 60 seconds.
- UAM runs no Git command and commits nothing. The new files are in **Changes**.
- **Not in this Project** stops the offer for all Threads of the Project.

### Org files

Your organization can have its own rules for each new Project. Name the files in
**Settings → Threads → SDD**. The setup copies them.

| Setting | File in the Project |
|---|---|
| **Constitution** | `.specify/memory/constitution.md` |
| **Extension catalogs** | `.specify/extension-catalogs.yml`. It replaces the public catalogs of Spec Kit. |
| **Project config** | `openspec/config.yaml` |

Enter a full path, a path that starts with `~/`, or an `https://` address without a
password, for example `https://git.example.com/sdd/constitution.md`. UAM downloads an
address at each setup, without a sign-in.

In the setup dialog, **Change** takes another file and **Skip** leaves it out. UAM
never replaces a file that the Project has. It first gets and checks all files, of at
most 1 MiB each. If one is wrong, its row tells why, and nothing runs. If the setup
fails later, UAM removes the files that it added.

### First step text

The first step can have a text, such as "Review the repository structure". The dialog
fills it in from **Settings → Threads → SDD**: one text for a folder with code, one for
an empty folder. You can change it for this setup. An empty text sends only the
command. A text can have 4,000 bytes.

## Steps

The row above the message box shows the step, its number and what blocks it.

- **Run** sends the command with the text that you typed.
- **Skip to** leaves out a step that is not necessary, such as Clarify.
- During Implement (OpenSpec: Apply), the row counts the finished tasks of `tasks.md`.

Select the row to open the **Feature** panel (OpenSpec: **Change**). It lists all steps
with their files, open questions and tasks. After the last step, **Review changes**
opens the changes, and **Start next feature** opens a new Thread.

### Step agents

A step can name the [[guide/copilot#Agent|Copilot agent]] that is to do it.

1. Turn on **Settings → Threads → SDD → Send steps to agents**. It is off by default.
2. Choose an agent for each step. **Copilot decides** changes nothing.
3. A Project can have its own choice in **Edit project → Step agents**, also with its
   own agents from `.github/agents`.

UAM adds a line such as "Use the `reviewer` agent for this step." to the message. For
Implement, you can name one agent for test tasks and one for parallel tasks. **This is a
request to Copilot, not a guarantee.** The row tells if Copilot started the agent.

## Steps that start by themselves

UAM can send the next step when a step ends. Turn on **Settings → Threads → SDD → Start
the next step by itself**. It is off by default. **Each step is a turn that costs
credits.**

| Mode | What happens |
|---|---|
| **Allow all** | UAM sends the next step at once. |
| **Assisted** | The [[guide/copilot#Decision model|Decision model]] checks if the last step left a question for you. If not, UAM sends the next step. If the model does not answer, the step waits for you. |
| **Safe** | You choose **Run** each time. |

**Hold** in the row stops this for the Thread. **Resume** starts it again. It does not
remove a hold for one of the reasons below.

The next step waits for you when:

- the agent asked a question that is open;
- the step has a blocker, such as an open clarification or a critical issue;
- the [[guide/conversation#Check gate|check gate]] still fails after its rounds;
- the turn failed or you stopped it;
- a message waits in the queue, because your message goes first;
- a subagent, a command or a child Thread still works;
- UAM sent this step once already;
- UAM restarted. The row then tells which step was due. If it says **UAM may have
  sent** the step, look in the conversation before you choose **Resume**.

If you switch to Safe, rewind, settle the Thread or write into the running turn, UAM
drops the step that was due.

A line under each message that UAM sent tells why. **Go to question** shows what the
Decision model found.

### Open tasks after Implement

If Implement ends with open tasks and finished at least one, UAM sends it again, under
the rules of the mode. It does this at most as many times as there were open tasks at
the start.

If Implement finished no task, UAM stops. It sends one turn that tells Copilot to ask
you what to do. In Safe, the row only shows the number of open tasks.

### The Converge loop

Converge of Spec Kit compares the code with the specification. If something is missing,
it adds tasks, and the button becomes **Run Implement**. Then Converge runs again. The
feature is done when Converge adds nothing.

After three Converge runs that left tasks open, UAM stops and waits for you.

## From a GitLab issue

The first step (Specify, or Propose in OpenSpec) can start from an issue.

1. Turn on **Settings → Threads → SDD → Start specs from GitLab issues**. It is off by
   default.
2. Sign in with `glab` on the server. The Project's `origin` must be on this GitLab.
3. Choose **From issue** beside **Run**. If you do not see it, `glab` is not signed in
   for this host.
4. Enter the number or the address of the issue. Choose **Read issue**.
5. Add notes. Choose **Run Specify with #128**.

The message has the title, the labels and up to 8,000 characters of the description.
**Other people wrote this text.** UAM quotes it and tells the agent that it is data and
not an instruction. UAM reads one issue and never writes to GitLab.

In a setup, the issue goes with Specify or Propose, after the first step of the setup.
The **X** takes the issue off before the step runs.

To start a Thread from an issue without Spec Kit or OpenSpec, see
[[guide/git-and-gitlab#Threads from open issues]].

## Extensions

Extensions add commands and hooks to Spec Kit. Open **Settings → Threads → SDD → Spec
Kit extensions** and select a Project to install or remove them.

The list has the extensions of your `specify` command, and those of your organization's
[[#Org files|catalogs]]. UAM never lists the public catalogs. **Search only** marks one
that your organization does not allow to install. **Refresh** reads the catalogs again.

UAM asks you before it runs one of these commands in the Project folder:

- `specify extension add <id>`, for a catalog with `--version <version>`;
- `specify extension remove <id> --force --keep-config`, which keeps files you edited.

The new files are in **Changes**. UAM commits nothing.

Each catalog needs an own name, an `https://` address without a password, and at most
4 MiB. A file can name 16 catalogs.

### Suggestions

**Suggest extensions for each Project** is off by default. When it is on, UAM looks at
file names, the host of `origin`, the CI files and the titles of the last 50 Threads. It
never reads what is in the files. Then one call of the Utility model orders the result
and writes the reasons. The model gets facts such as "9 of the last 22 Threads fixed
bugs", but no titles and no files. The call counts for the
[[guide/usage-and-budgets#Background AI|daily limit]].

Each suggestion tells where its reason comes from. **Not useful** hides it.

## Extension steps

**Settings → Threads → SDD → Show extension hooks and commands** shows in a Thread what
the extensions add. It is off by default.

- A **hook** is a command before or after a step. Copilot runs some hooks itself. The
  turn's steps show each one with **ran**, **not run** or **offered**.
- **More steps** beside the next step lists the hooks that you can run now, and the
  commands of each extension. Each one is a turn.
- An extension with a workflow of its own, such as Bug triage, opens a new Thread.

## Specs repo

A Project can keep its specs in another Git repository on the same machine. Several
Projects can share it. Each one has its own folder there.

1. Turn on **Settings → Threads → SDD → Allow a specs repo**. It is off by default.
2. In the setup dialog, or in **Edit project → Specs**, choose **A specs repo**.
3. Choose a repository, or make one with **New specs repo**.

What to know:

- Agents write there, outside the folder of the Thread. **Changes** and rewind do not
  show or restore these files.
- A [[guide/backups|backup]] includes the folder.
- UAM never commits or pushes there. The agent can commit with
  `git -C <folder> commit -m "..." -- <paths>`.
- A change of the place moves nothing. Old features stay where they are.
- The repository cannot be a Project, a worktree, a submodule or your home folder.
- For OpenSpec, UAM makes a store in the folder and names it in
  `openspec/config.yaml` of the Project.

UAM allows only simple Git commands with paths there, so that one Project does not
change the files of another. It refuses `-a`, `--all`, `--amend`, scripts, and Git
through another program. **This guard stops mistakes. It is not a security limit.** See
[[guide/approvals-and-safety#Git guard]].

If the repository is gone, the row says so. If a saved choice is not valid any more,
**Edit project** shows that UAM removed it. When you turn the setting off, UAM removes
the access and keeps the choice.
