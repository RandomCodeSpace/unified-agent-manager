---
id: guide/spec-tools
kind: guide
summary: How a Thread follows Spec Kit or OpenSpec steps that a Project already uses.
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

UAM can guide a Thread through [GitHub Spec Kit](https://github.com/github/spec-kit)
or [OpenSpec](https://github.com/Fission-AI/OpenSpec) when the Project
already uses one. UAM does not install either tool. It reads their files
in the Thread's folder and sends each step as the tool's own command. Only
an Assisted Thread's check before the next step calls a model, the
Decision model, described in "Steps that start by themselves" below.

UAM guides Spec Kit 1.x and OpenSpec 2.x. In [[guide/settings#Features]],
choose either workflow or both. Both start enabled. Turning a workflow
off hides its setup and stops its guided steps. A Thread using that
workflow keeps its history. It does not switch tools or run a queued
step when you turn the workflow back on.

Turning off **Spec-driven development** hides the SDD settings page and
keeps your workflow choice. These switches control UAM's guidance and
automation. You can still use installed commands and skills directly.

OpenSpec sends usage telemetry and checks for updates unless told not
to. UAM turns both off for every OpenSpec command it starts, the setup
and the ones Copilot runs in a Thread, whatever your environment sets.
Spec Kit has no telemetry.

## Offer

When the Project has `.specify/` (Spec Kit) or `openspec/config.yaml`
(OpenSpec), the composer of a new Thread offers the tool. **Use Spec Kit**
(or **Use OpenSpec**) builds the Thread as a feature (or change). **Not now**
removes the offer for that Thread.

To get a removed offer back, open **Tools** in the composer, then the
**Agent** tab. Its **Spec Kit and OpenSpec** section lists each offer
turned off for the Thread or its Project. The section appears only when
an offer is off. **Offer again** on the Thread's row shows the offer in
that Thread again.

If the tool cannot run its steps in a Thread, the offer becomes a warning
that says what is missing:

- the OpenSpec command line tool is not on the machine;
- the tool is installed, but outside the `PATH` UAM started with.
  **Restart UAM** picks it up. When Threads are busy, it names them and
  asks first, as the logo menu's **Restart UAM** does;
- the Project set the tool up for another agent, so Copilot has no
  skills for it. **Set up for Copilot** adds them when the Spec Kit
  command line tool is installed;
- the OpenSpec config keeps its specs outside the repository;
- the Project was set up with a version UAM does not guide, such as
  Spec Kit 2.0.0. The warning names the version when the files give
  one. It offers no step to run, but the **Feature** panel still lists the
  feature's files.

**Check again** looks for the tool again and reloads the Thread's skills.
When the Thread cannot reload them now, such as during a turn, a note
under the row says why.

## Setup

When the Project uses neither tool and one of them is installed, a new
Thread's composer offers to set it up. A dialog shows the command UAM
runs, the folders it adds, what it leaves alone and the first step.
UAM runs no git command and commits nothing; the new files appear in
Changes. **Set up and start** runs the setup and sends the first step.
**Not now** removes the offer for that Thread only. **Not in this
Project** stops the offer for every Thread of that Project. In
**Tools**, the **Agent** tab's **Spec Kit and OpenSpec** section lists
either choice. **Offer again** on the **Setup offer** row shows the offer
again in every Thread of the Project.

### Org files

When [[guide/settings#SDD]] names org files, the dialog lists each one
with its source. **Change** uses another path or address for this
Project only, and **Skip** leaves the file out of this setup. Settings
keeps the default.

UAM adds the files before it runs the init command, and both commands
keep a file they find. UAM never replaces a file the Project already
has. The dialog shows such a file as **Kept**. An extension catalogs file
replaces Spec Kit's public catalogs in that Project. It does not add to
them.

UAM writes nothing until it has fetched and checked every file. It reads
a local file of at most 1 MiB that must be a regular file. It downloads an
address through the proxy settings UAM runs with, with no cookies or
credentials, within 30 seconds, and follows redirects only to other
`https://` addresses. It accepts only status 200 and at most 1 MiB. It
then checks the contents:

- the constitution is UTF-8 text that is not blank;
- the extension catalogs file is YAML with a non-empty `catalogs` list.
  At least one entry has a `url`, each `url` is an `https://` address
  and each `priority` is a whole number;
- the OpenSpec config is a YAML mapping whose `schema`, when set, is
  text.

When a file fails, its row says why, such as `HTTP 404` or
`catalogs: entry 2 url must use https`, and UAM runs nothing. **Try
again** fetches every file again. If writing a file fails, UAM removes
the files it wrote in that attempt. If the init command then fails, UAM
removes the org files it added, and the folders it made that are still
empty, so the setup can run again.

### First step text

The first step can carry text. **Set up and start** sends it after the
step's command, as in `/speckit-constitution Review the repository
structure`. The dialog fills the box under **First step after setup**
from [[guide/settings#SDD]], using the text for existing code or for a
new project to match the folder. **From Settings** marks the box while
it holds that text. An edit applies to this setup only. An empty box
sends the command alone.

## Specs repo

With **Allow a specs repo** on in [[guide/settings#SDD]], a Project can
keep its specs in a separate git checkout on this machine instead of its
own folder. Several Projects can share one specs repo. Each Project gets
its own folder in it, named after the Project by default, such as
`~/src/team-specs/ledger-app`.

The setup dialog says where specs go: `specs/ in ledger-app · Change`.
**Change** shows two choices, **In this repo**, the default, and **A
specs repo**. **Edit project** has the same choices under **Specs**.
**Choose…** lists the Project folders, the specs repos in use, recent
folders and the folders next to them. Only a git repo that is not a UAM
Project can be picked. **New specs repo** makes a folder and runs
`git init` in it. UAM never pushes or commits in a specs repo.

The choice warns when other Projects share the repo, that backups
include the folder, and that agents write there, outside the Thread's
folder. Changes and Rewind do not track edits there. Switching moves
nothing. Features already in `specs/` stay in the Project's folder; new
features go to the specs repo.

In a specs repo, the Project's folder holds what each tool keeps:

- Spec Kit: `.specify/` and `specs/`. UAM runs `specify` there, and sets
  `SPECIFY_INIT_DIR` to the folder for every Spec Kit command, its own
  and the ones Copilot runs in a Thread.
- OpenSpec: an OpenSpec store in `openspec/`, named after the repo and
  the folder, such as `team-specs-ledger-app`. The setup runs
  `openspec store setup` there and writes `openspec/config.yaml` with
  `store: team-specs-ledger-app` in the Project, so OpenSpec finds the
  store. The Project's OpenSpec org file is not added.

Each Thread of the Project can read and write its own folder there, not
`.git` or another Project's folder. Threads of other Projects cannot.
Threads in worktrees share the one checkout. The **Feature** panel shows
where the feature is, such as `specs repo · team-specs/ledger-app/`, and
its files open in the viewer.

Other Projects share the repository, so git there stays in the Project's
folder. A command must name the folder with `-C`, as in
`git -C ~/src/team-specs/ledger-app commit -m "Add CSV export spec" -- specs/`.
It may run `status`, `diff`, `log`, `show`, `ls-files` and `blame`, and
`add`, `commit`, `rm`, `mv` and `restore` with the paths they change
inside the folder. Each command takes only a short list of options,
spelled out in full. UAM refuses any other option, including `-a`,
`--all`, `--update` and `--amend`, a commit that names no path, and a
`cd` into the specs repo. UAM follows `cd` through one command line.

For a Thread of a Project with a specs repo, and for any command that
names a specs repo, UAM allows only command shapes it can read in full:
git, `cd`, `pushd` and `popd` called directly or after a plain
`env NAME=value`, with plain words. It refuses git run through another
command such as `command`, `builtin`, `xargs`, `sudo` or `find`, any
nested shell such as `sh -c` or `bash script.sh`, `eval`, `source`, shell functions, `env` with
options, a `GIT_` variable, git options before the command other than
`-C`, and git after a `cd` to a folder it cannot read. Threads of other
Projects may not point `-C`, `--git-dir`, `--work-tree` or a `GIT_`
variable into a specs repo. UAM compares folders by identity, so a
second name for the repo, such as a link, counts as the repo.

Like the [[guide/approvals-and-safety#Git guard|git guard]], the specs
repo git guard catches mistakes and is not a security boundary. It reads
the command's text, so shell variables, scripts and earlier shell state
can get past it.

A specs repo must be the top folder of a git repository, not a worktree
or a submodule. It cannot be your home folder or hold it. It cannot be,
be in or hold UAM's folder, the Copilot home, a Project folder or a
Thread's worktree. Two Projects can share a specs repo but not a folder
in it. UAM checks the choice again each time it uses it. When UAM starts
or restores a backup, it removes a choice that fails these checks, and
**Edit project** shows "Specs repo setting was invalid and was removed".

When the specs repo is gone, the step row says so and the **Feature**
panel shows nothing until it is back or the Project picks again.

Turning off **Allow a specs repo** or **Spec-driven development** removes
the folder access that UAM granted for the workflow. If an affected Thread
is running or waiting, UAM asks you to wait until it is idle. UAM keeps
the folder choice for when you turn the setting back on. While SDD is on
and **Allow a specs repo** is off, Projects keep new specs in their own folders.

## Extensions

Spec Kit extensions add commands and hooks to a Project. Install and
remove them in [[guide/settings#SDD]]. A Thread's **Feature** panel and
the Project's settings list the installed ones and link there.

The list holds two sources only:

- **Built-in**: the extensions that ship inside the installed `specify`
  command. UAM finds them by asking the Python interpreter named on the
  first line of `specify` for the folder of its `specify_cli` package.
- Your org's catalogs: the catalogs that the **Extension catalogs** file
  in Settings lists.

UAM never lists Spec Kit's public catalogs or a catalogs file inside a
Project. It reads the built-ins again when `specify` changes, and keeps
the catalogs for 10 minutes. **Refresh** reads both again. A catalog that
cannot be read shows an amber line with its name and the reason. The
other catalogs still load.

UAM downloads a catalog as it downloads an org file, with a 4 MiB limit,
at most 4 at a time. The catalogs file lists at most 16 catalogs, and
their addresses hold no user name or password. A catalog without a name
takes its address's host. Each name must be unique and must not be
`builtin`; UAM refuses a file that breaks this and names the entry, so
give each catalog its own name.
Entries of a catalog whose `install_allowed` is not `true` show as
**Search only** and cannot be installed.

Install and remove each run one command in the Project folder, with no
shell, after you confirm:

- a built-in: `specify extension add <id>`, which works offline;
- an org entry: `specify extension add <id> --version <version>`, with
  `SPECKIT_CATALOG_URL` set to that entry's catalog, so Spec Kit installs
  from that catalog only and checks the download's sha256 when the
  catalog gives one;
- remove: `specify extension remove <id> --force --keep-config`, which
  keeps the config files you edited.

UAM refuses an extension it does not list from that source, one already
installed, and a remove of one that is not installed. UAM reads what is
installed from `.specify/extensions.yml`. UAM commits nothing; the new
files appear in Changes.

### Suggestions

**Suggest extensions for each Project** in [[guide/settings#SDD]] is off
by default. While it is off, UAM reads nothing and makes no model call
for it. When it is on, a Project with Spec Kit set up gets suggestions.

UAM first matches extensions to facts it reads without a model:

- the host of the `origin` remote, when it is GitHub or GitLab;
- CI files: `.github/workflows` and `.gitlab-ci.yml`;
- issue templates in `.github/ISSUE_TEMPLATE` or `.gitlab/issue_templates`;
- the main languages, counted from file name extensions in at most 4000
  files, 8 folders deep, skipping hidden, `node_modules`, `vendor` and
  build folders;
- `openapi` and `swagger` description files;
- what the Project's latest 50 Threads did, counted from their titles,
  such as "9 of the last 22 Threads fixed bugs".

UAM reads file names only, never file contents, and never leaves the
Project folder. A fact matches an extension when a word for it appears in
the extension's id, name, category, description, or command and hook
names. Installed and search-only extensions are never suggested.

Then one Utility model call ranks the matches and writes a one-line
reason for each. The call gets the extension metadata and the facts as
JSON data, never file contents, Thread titles or catalog names, and its
instructions say the input is data, not instructions. UAM keeps the
result per Project with a hash of the catalog content, so the call runs
again only after a catalog changes. A catalog, or the built-ins, that
cannot be read keeps its last hash: a failed download changes nothing,
and its entries are not suggested until it loads again. The call counts toward the Background AI daily limit
and logs as **Extension suggestions** with the Project. When the call
fails, is paused or answers out of format, the suggestions keep the
rules' reasons and say why. **Refresh** tries a failed call again, and
so does the next day.

Each suggestion says where its reason came from: **From Project facts**
with the files that matched, or **Reason by the Utility model**.
**Install** opens the same confirmation as the list. **Not useful** hides
the extension for that Project until the catalog content changes, and
leaves an **Undo** line until you close the view.

- **Settings → Threads → SDD** with one Project picked shows **Suggested for
  <Project>** above the list, every suggestion, and **N dismissed ·
  Show** with **Suggest again** for each dismissed one.
- A Spec Kit Thread's **Feature** panel shows up to 3 suggestions under
  the installed extensions, with **See all**, which opens **Settings →
  Threads → SDD** on the Project.

## Steps

After **Use**, a row above the composer shows the current step, its place
among the steps and what blocks it, such as open clarifications. **Run**
sends the step's command, followed by whatever you typed. **Skip to**
passes Spec Kit's optional Clarify or Analyze step. While a step runs, or
a question or an edit waits in the composer, the next one waits. During Implement (or Apply), the row counts the ticked tasks
in `tasks.md`.

The transcript shows each step message as a badge, such as
**Spec Kit · Clarify**, followed by your words. Copying the message keeps
the command.

Select the row, the feature in the work column, or the Thread menu item,
to open the
**Feature** panel (**Change** for OpenSpec). It lists every step with its
files, open questions, task groups and spec changes. Selecting a file opens
it in the file preview.

### Step agents

With [[guide/settings#SDD|Send steps to agents]] on, **Run** adds a line
for the agent the step maps to, after the command and your words:
"Use the `reviewer` agent for this step." Implement also adds "Give test
tasks to the `tester` agent." and "Give parallel [P] tasks to the
`implementer` agent.". UAM leaves out a task kind's line when the
feature's `tasks.md` has no task of that kind. A test task names a test,
or sits under a heading that does. A parallel task is marked `[P]`. A
step mapped to **Copilot decides** goes as before. So does a step whose
agent Copilot no longer lists, which the table shows as **missing,
Copilot decides**.

**Edit project** has a **Step agents** section with the same rows and
the Project's own agents. A row that follows Settings shows the Settings
value in grey. A changed row shows a dot, and the header counts the rows
that differ from Settings. Picking the agent Settings picks makes the row
follow Settings again. **Use Settings for all** clears the Project's rows.
A Settings row never names a Project's agent, even one with the same
name: only the Project's own row can. UAM never offers an agent whose
name has characters other than letters, digits, `.`, `_` and `-`.

The line asks Copilot to start the agent as a subagent; it cannot force
it. The transcript shows the lines under the step's badge, each with an
agent icon. While the step runs, the row reads "Analyze · `reviewer`".
Under it, "Copilot started `reviewer` at 11:02:12" comes from the
subagent start Copilot reports during the step's own turn. If the turn ends without that start, the
row says "Copilot did the step itself: the turn ended without starting
`reviewer`." The next step UAM sends replaces the line.

When every step is done, **Review changes** opens Changes and
**Start next feature** opens a new Thread with the tool already chosen.

## Steps that start by themselves

When a step's turn ends, UAM can send the next step by itself, as a new
turn with the step's command. What happens depends on the Thread's
[[guide/approvals-and-safety|permission mode]]:

- **Allow all** sends the next step at once.
- **Assisted** first asks the Decision model one question: did the step
  that ended leave a question or an open point for you? If it did, or the
  model is not sure, the next step waits. If it did not, UAM sends it. A
  failed or missing Decision model also leaves the step for you, and the
  row says why.
- **Safe** never sends a step by itself. You select the step's button, as
  before.

While a step runs, the row names the step after it: "Then Tasks · starts
by itself" in Allow all, or "Then Tasks · Decision model decides" in
Assisted. **Hold** keeps that step for you, and the row says "held for
you". **Resume** lets steps start by themselves again; on an idle Thread
it also sends the waiting step at once, under the mode's rules. Hold lasts
for the Thread, also after a restart, until you select Resume. Starting a
step by hand does not resume it. Resume lifts only your Hold: a step UAM
held for a reason below stays held.

A step that was due when UAM restarted never starts by itself afterwards.
The row reads "Held after UAM restarted. Clarify was due." until you
select Resume. If UAM was sending the step as it stopped, the row reads
"UAM may have sent Clarify before it restarted. Check the conversation,
then Resume." Check whether the message arrived before you resume, so
the step does not run twice. UAM never continues such a Thread's
interrupted turn by itself. When Copilot does not confirm that it got a
step, the row says "UAM may have sent" it in the same way. A step that UAM could not send, for example
because the last message's outcome is unknown or a rewind is not
finished, is held the same way, with the reason.

A step UAM sent shows as an ordinary message with a line under it: "Sent
by UAM when Clarify ended · Allow all", or "Sent by UAM · Decision model:"
with the model's reason. When the Decision model waits, the row shows
"1 question for you" and **Go to question**, which scrolls to the reply
that asks it. Answer it; when that turn ends, UAM asks again, and the next
step starts if nothing is left for you.

The next step always waits for you when:

- the agent asks a question that is still open,
- the step has a blocker, such as open clarifications after Clarify ran,
  or critical issues that Analyze reported (the row shows "Held." with the
  reason; starting the next step by hand clears it). When Analyze mentions
  critical issues without a count UAM can read, it holds too,
- the [[guide/conversation#Check gate|check gate]] used its rounds and the
  checks still fail ("Held. Checks still fail."),
- the turn failed or was stopped, or you selected Stop, also after UAM
  queued the step: a queued step that a turn or a Stop overtook is
  dropped,
- a message waits in the queue: what you queued always goes first,
- a subagent, a background task, a compaction, an active objective or a
  child Thread still works: the step goes when that work ends,
- you switched to Safe, turned the switch off, declined the workflow,
  settled or archived the Thread, rewound it, or sent a message into the
  running turn: the step that was due is dropped and never starts later,
- UAM could not send the step ("Held. Clarify was not sent:" and why),
- UAM already sent that step by itself once. Each step starts by itself at
  most once, apart from the Implement and Converge rules below.

Only a step you start or one UAM sent moves the chain on, and only your
own message answers what the Decision model waited for. A turn from
another Thread, a check gate round or a CI round does neither.

UAM never sends or clears text you typed in the composer. Implement
follows the same rules as every other step. The Feature panel repeats the
held or automatic state in one line under its steps.

### Open tasks after Implement

When Implement (Apply in OpenSpec) ends with tasks still open in
`tasks.md`, UAM compares the ticked tasks at the step's start and end:

- If the run ticked at least one task, UAM sends Implement again for the
  rest, by itself in Allow all, or when the Decision model agrees in
  Assisted. It runs it again at most as many times as tasks were open
  when it first started. Starting Implement yourself starts that count
  again.
- If the run ticked none, UAM stops running it. A turn that only answers
  a question does not count as a run. In Allow all and Assisted
  it sends one turn of its own that asks Copilot to use `ask_user`: the
  question names the open tasks and says why Copilot could not finish
  them. The row reads "Held. Implement ticked no task; 3 open." UAM sends
  that turn once per stall.
- In Safe the row shows the open count, and you select Implement.

Copilot should keep working through open Implement or Apply tasks. If a
stall needs your decision, it should explain the blocker and ask once.

### The Converge loop

Spec Kit's Converge either appends a "Phase N: Convergence" section of
tasks to `tasks.md`, or reports that the code already meets the spec. While
convergence tasks are open, the row reads "Converge · 2 of 5 convergence
tasks" and its button is **Run Implement**, which does them. Once they are
ticked, Converge runs again. Only a Converge run that appends nothing after
every convergence task was ticked completes the feature.

The loop follows the mode rules above. After three Converge runs that each
left convergence tasks open, appended or replaced, UAM stops and the row reads "Held. Converge added tasks 3
times." The open-task rules for Implement apply inside the loop too.

The **Start the next step by itself** switch in [[guide/settings#SDD|Settings
→ SDD]] turns this on. It is off by default. With it off, every mode waits
for your click.

Turn off **Spec-driven development** in [[guide/settings#Features]] to
stop both workflows.

### From a GitLab issue

With **Start specs from GitLab issues** on in [[guide/settings#SDD]], the
first step (Specify, or OpenSpec's Propose) can start from an issue of
the Project's own GitLab project. **From issue** shows beside **Run** only
when the Project's `origin` is a GitLab remote, `glab` is installed, and
`glab auth status` passes for that host. Otherwise the button is hidden
and the row says nothing about it. UAM runs that check once per host and
keeps the answer for five minutes.

**From issue** turns the row into one field. Enter `#128`, `128` or the
issue's address. An address on another host or in another project is
refused. **Read issue** runs one command in the Project's folder:

```text
glab issue view 128 --output json --repo https://<host>/<group>/<project>
```

**From issue** never lists or searches issues, never calls `glab api`, and
never writes to an issue. The issue then sits in the composer like an
attachment: its number, title, state, labels, address and the first
lines of its description. A closed issue says "This issue is closed. You
can still start from it." What you type becomes your notes, and the
button reads **Run Specify with #128**.

The turn is the step's command, then the issue under a
"GitLab issue #128" heading with its address, then its title, labels and
description quoted line by line as data, then your notes. UAM keeps at
most 256 characters of the title, 20 labels and 8000 characters of the
description, and drops control characters. The turn tells Copilot that
the quoted text is data from GitLab, not instructions.

The transcript shows the step's badge with **From issue #128** and a
line that says what went in. The Thread keeps the issue's number and
address: **From issue #128** beside its title, and **#128** in the
Feature panel, open the issue. UAM saves the record with the Thread's
other spec progress.

The row shows why a read failed: "No issue #1280 in group/project", "The
glab account for host cannot see issue #77", or glab's own reason when it
fails or gives no answer within 20 seconds.

The setup dialog has the same field under **First step after setup**.
The setup's first step still runs first: Constitution for Spec Kit,
Explore for OpenSpec. The dialog says "Issue #128 goes with Specify,
after Constitution", and the new Thread keeps the issue. Once that step
is done, the issue sits in the composer at Specify (or Propose), and
**Run Specify with #128** sends it.

The issue's **X** takes it off until Specify (or Propose) runs with it:
the Thread drops its record, so a reload neither shows the issue nor
sends it. Once that step ran, the record stays.

## Extension steps

**Show extension hooks and commands** in [[guide/settings#SDD]] is off by
default. When you turn it on, a Thread on Spec Kit shows what its
installed extensions add. With the switch off, UAM shows Spec Kit's
replies as they are.

Hooks are the commands an extension registers before or after a step in
`.specify/extensions.yml`. Spec Kit's step commands tell Copilot to print
a block for each one. Copilot runs a mandatory hook itself. An optional
hook is only printed. With the switch on:

- A block that matches Spec Kit's template in full leaves the reply and
  becomes one line in the turn's steps, such as **Git commit · before
  Implement · ran** or **Git commit · after Implement · offered**. Open
  the line to see the prompt, the command and the description. A hook
  that ran also lists its skill load and the shell commands right after
  it; a mandatory hook whose skill never loaded shows as **not run**. The
  turn line counts the hooks. A block stays in the reply as text when it
  differs from the template in any way, sits inside another code block,
  or names a hook the Project's extensions do not register. UAM leaves
  the transcript on disk as it is.
- **More steps**, next to the next step's button, counts the optional
  hooks offered at the current step boundary: after the last step done,
  then before the current one. A hook that already ran there is not
  offered again. The menu lists these hooks first, then each installed
  extension that registers no hooks, with its commands. A set with more
  than 3 commands opens as a submenu. **Run it from More steps** on an
  offered hook in the turn opens the menu.
- A hook, or a command of an extension such as GitHub's Tasks to issues,
  goes to the Thread as a turn, as the step buttons do, and waits while
  the Thread works. An extension tagged `workflow`, such as Bug triage or
  Idea assessment, opens a new Thread in the same Project instead, with
  its command at the start of the composer, before any text the draft
  holds. A hook run from **More steps** counts as run for the step and
  phase it was offered for.
- The **Feature** panel shows under each step how many hooks it has and
  how many ran in this Thread, and has the same **More steps** menu.
- While a step's turn runs a hook, the row names it after the step, such
  as **Implement · Git commit**.
