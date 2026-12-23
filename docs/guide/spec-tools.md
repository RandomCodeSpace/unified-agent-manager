---
id: guide/spec-tools
kind: guide
summary: Build a feature with Spec Kit from one message, with a stop before the code if you want it, and with files of your company.
status: current
topics: [spec-kit, threads, composer]
covers:
  - internal/web/spec_kit.go
  - internal/web/speckit/
  - web/e2e/spec-kit.spec.ts
  - web/packages/ui/src/components/SpecKit.tsx
  - web/packages/ui/src/lib/specKit.ts
---

# Spec Kit

Part of [[guide/index]].

With [GitHub Spec Kit](https://github.com/github/spec-kit) an agent writes a
specification, a plan and a list of tasks before it writes code. UAM prepares Spec Kit
in the folder of the Thread, sends one good message, and shows the documents. The agent
does the steps by itself.

## Start

1. Install Spec Kit on the server. You need this once:

   ```sh
   uv tool install specify-cli --from git+https://github.com/github/spec-kit.git
   ```

2. Turn on **Settings → Features → Spec Kit**. It is off by default. The page tells you
   when UAM does not find the program `specify`.
3. Start a new Thread and write what you want to build. On top of the message box,
   choose **Use**.
4. Choose how far the agent goes, then send the message.

| Choice | What the agent does |
|---|---|
| **All steps** | It writes the documents, then builds the feature, in one turn. |
| **Stop after the tasks** | It writes the documents, then stops. You read them before there is code. |

The row is there for the first message of a Thread, in a Project with Git. The cross
leaves Spec Kit out.

## What UAM does

1. **It prepares the folder.** If the folder of the Thread, for example a
   [[guide/git-and-gitlab#Branches and worktrees|new worktree]], does not have Spec Kit,
   UAM runs `specify init` there. This takes a few seconds, at most two minutes. Then it
   opens the conversation again, so that the agent knows the new skills.
2. **It asks for the constitution**, if the Project has none. The constitution has the
   rules of the Project. The agent writes a short one, in a turn of its own.
3. **It sends your message.** Your text comes first. UAM adds one part that names the
   steps. In the conversation this part is the folded line **Spec Kit: all steps**.
   Select the line to read it.

If the preparation fails, the conversation shows the command and its last lines. Your
message waits in the queue. Correct the problem, then choose **Resume** on the queue.
**Stop** also ends the preparation and keeps your message. While your message waits, its
**Edit** shows and changes your own words; the part with the steps stays.

If an extension cannot be installed, **Resume** goes on without it. You can add it by
hand with `specify extension add`.

## Build it

When the tasks are written and some are open, the row shows **Build it**. It sends one
message: go on with analyze, implement and converge, and do the tasks that converge adds.
You can also write this in your own words, for example "go", or ask for changes to the
plan first.

**Build it** also helps after you stopped the agent in the middle of the work. The cross
hides the row.

## The block "Spec"

The work column shows the feature that this Thread writes: its name, its documents and
the number of finished tasks. Select a document to read it. UAM reads this from the
files in `specs/`. A document that is still the empty template is not there.

Each Thread shows its own feature, also when two Threads work in one folder. But Spec
Kit itself remembers only one current feature for each folder. For two features at the
same time, let each Thread start in its own worktree, which is the default.

If `specs/` or the folder of the feature is a link, the block does not show it.

## Single steps

You can run one step yourself: type `/` in a Thread and choose a command that starts
with `speckit-`. These commands come from the Project. UAM adds nothing to them.

## Files of your company

Both settings are optional. They are below the switch in **Settings → Features → Spec
Kit**.

- **Company constitution** is a text file: a full path on the server, or an `https://`
  address that needs no sign-in. A web page is refused. The file can have 256 KB. UAM
  copies it to a Project whose constitution is missing or still the template. UAM never
  replaces a constitution that somebody wrote.
- **Extensions to install** has one name in a line. UAM installs them when it runs
  `specify init`. The extension `git` makes a branch of its own for each feature, so the
  Thread then leaves the branch that UAM made.

## What to commit

UAM commits nothing. Commit these folders, so that each branch and each new worktree has
them:

- `.specify/`, with the constitution, the templates and the scripts;
- `.github/skills/speckit-*`, with the commands for Copilot;
- `specs/`, with the documents of your features, if your team wants to keep them.

A new Thread starts in a worktree from the default branch of origin. Until the first two
folders are on that branch, UAM prepares each new worktree again, and the agent writes
the constitution again. After that, new Threads start faster and do not need `specify`
on the server.

Files that are in no commit are work that can be lost. So UAM
[[guide/git-and-gitlab#Cleanup and recovery|keeps the worktree]] of a settled Thread
until they are in a commit.
