---
id: architecture/safety-and-workspace
kind: architecture
summary: Where authority comes from for agent actions, host files, remote access and commands.
status: current
topics: [architecture, permissions, allow-all, assisted, safety, git-branch, loopback, folders, terminal]
covers:
  - internal/web/mode.go
  - internal/web/auth.go
  - internal/web/projects.go
  - internal/web/command_runner.go
  - internal/web/dirs.go
  - internal/web/server.go
  - internal/adapter/copilot/sandbox.go
---

# Safety, networking, and workspace architecture

## Allow all and permission modes

Execution mode decides how work proceeds. Permission mode decides which
requests UAM can approve. Starting Autopilot does not grant permission.
An Assisted recommendation alone cannot override a guard requiring a
person. Permission to run a tool cannot answer a user question.

These checks act on requests UAM can see. They cannot isolate a process
from the host. See [[guide/approvals-and-safety]].

## Project branch

A branch is a property of the checkout. Another Thread or a shell can
change it. Use the Thread's actual working directory when deciding what
a Git operation will affect. See [[guide/git-and-gitlab#Branches and worktrees]].

## Listening beyond loopback

A client with access can direct work as the service user. Treat a proxy,
its public origin and the link to the service as part of that trust
boundary. See [[guide/running-the-service#Listen beyond loopback]].

## Browsing folders for a Project

The chooser operates on the host filesystem with the service user's
access. Selecting a directory sets the working context. It does not
grant exclusive use of the files or confine shell commands to them.

## Web terminal (opt-in)

Terminal gives an authenticated user direct shell access independent of
agent approvals. Each command has its own shell and lives with its
request. This differs from a provider turn, which survives a viewer
disconnect. See [[guide/approvals-and-safety#Terminal]].
