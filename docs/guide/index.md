---
id: guide/index
kind: guide
summary: Entry point and topic map for the uam web user guide.
status: current
topics: [web, guide, overview]
covers:
  - cmd/uam/
  - internal/cli/web.go
---

# Web interface

UAM lets you start GitHub Copilot work on a Linux host, leave and come
back to the same conversation from a browser. The service keeps working
while you are away as long as the host keeps it running.
See [[guide/limitations]] before relying on it across logout or restart.

## Guide

1. [[guide/getting-started|Start UAM and connect]]. Sign in to
   [[guide/copilot|Copilot]] and choose a model.
2. [[guide/threads|Choose a Project and start a Thread]]. Threads can
   share files. Use [[guide/git-and-gitlab#Branches and worktrees|a worktree]]
   when changes need to stay separate.
3. [[guide/conversation|Send a prompt]], attach context or use
   [[reference/web-commands|a command]]. Choose whether a follow-up
   should reach the current turn or wait.
4. [[guide/approvals-and-safety|Review requests and control permissions]].
   From **Needs you**, return to work waiting for your decision.
5. [[guide/git-and-gitlab|Inspect changes]] and
   [[guide/conversation#Receipts|check the evidence]]. When you are
   done, [[guide/threads#Settle, archive, and delete|settle the Thread]].

## More ways to work

- [[guide/agents-and-automation]] covers subagents, messages and routines.
- [[guide/scripts]] starts and follows Threads from a shell, cron or CI.
- [[guide/usage-and-budgets]] explains limits, credits and cost estimates.
- [[guide/spec-tools]] guides a Thread through Spec Kit or OpenSpec steps.
- [[guide/settings]] covers preferences.
- [[guide/backups]] moves UAM to another machine or back to earlier data.
- [[guide/running-the-service]] covers reconnecting, notifications, remote
  access and upgrades.
