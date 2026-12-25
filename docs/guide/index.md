---
id: guide/index
kind: guide
summary: What UAM is, the words it uses, and which page of the guide helps with a task.
status: current
topics: [web, guide, overview]
covers:
  - cmd/uam/
  - internal/cli/web.go
---

# Web interface

UAM runs GitHub Copilot on your Linux machine and shows the work in your
browser. The work continues when you close the browser. Later you open the
same conversation again, also from another computer or a phone.

New here? Do the steps in [[guide/getting-started]]. They end with the first
answer.

## The words

| Word | Meaning |
|---|---|
| Project | One folder on the Linux machine. |
| Thread | One conversation with Copilot in a Project. |
| Turn | Copilot's work from your message to its reply. |
| Safe, Assisted, Allow all | Who approves what Copilot wants to do: you, a reviewer model and you, or UAM. |

## What do you want to do?

| Task | Page |
|---|---|
| Install UAM, get the first answer, use a phone, update, remove | [[guide/getting-started]] |
| Add Projects, start, find, stop and put away Threads | [[guide/threads]] |
| Write messages, attach files, queue, rewind, check a result | [[guide/conversation]] |
| Decide what Copilot may do without you | [[guide/approvals-and-safety]] |
| Work on branches and worktrees, review and revert changes, merge with one click, use GitLab and issues | [[guide/git-and-gitlab]] |
| Split work between agents, run a prompt on a schedule, react to failed pipelines | [[guide/agents-and-automation]] |
| Sign in to Copilot, choose models, add your own models, use MCP servers | [[guide/copilot]] |
| See and limit what the work costs | [[guide/usage-and-budgets]] |
| Get alerts, check the service, sign out a lost device, open UAM from other machines | [[guide/running-the-service]] |
| Start Threads from a script, cron or CI | [[guide/scripts]] |
| Write a specification and a plan before the code, with Spec Kit | [[guide/spec-tools]] |
| Let agents use the browser on your own computer, with your sign-ins, or one on the server | [[guide/my-browser]] |
| Let agents run PowerShell commands on your own Windows computer | [[guide/my-computer]] |
| Move UAM to another machine or go back to earlier data | [[guide/backups]] |
| Find a setting | [[guide/settings]] |

Read [[guide/limitations]] before you rely on UAM for work that must not stop.
[[reference/web-commands]] lists the commands of the message box.
