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
---

# Spec Kit and OpenSpec

Part of [[guide/index]].

UAM can guide a Thread through [GitHub Spec Kit](https://github.com/github/spec-kit)
or [OpenSpec](https://github.com/Fission-AI/OpenSpec) when the Project
already uses one. UAM does not install either tool. It reads their files
in the Thread's folder and sends each step as the tool's own command. It
makes no model call of its own for this.

UAM guides Spec Kit 1.x and OpenSpec 2.x.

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

Select the row, or the step button in the Thread's header, to open the
**Feature** panel (**Change** for OpenSpec). It lists every step with its
files, open questions, task groups and spec changes. Selecting a file opens
it in the file preview.

When every step is done, **Review changes** opens Changes and
**Start next feature** opens a new Thread with the tool already chosen.

The [[guide/settings|Spec Kit and OpenSpec]] switch in **Projects &
worktrees** turns the feature off.
