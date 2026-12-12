---
id: reference/settings-management
kind: reference
summary: Reference for managing Copilot agents, skills, hooks, and instruction files from UAM.
status: current
topics: [settings, agents, skills, hooks, instructions]
covers:
  - internal/web/configuration.go
  - internal/web/configuration_discovery.go
  - internal/web/configuration_draft.go
  - internal/web/skills_setup.go
  - web/packages/ui/src/components/ConfigurationSettings.tsx
  - web/e2e/settings-toolkit.spec.ts
---

# Configure agents, skills, hooks, and instructions

## Choose the scope

Open **Settings → Agent toolkit**. Check the selected Project or **Global**
before saving. These are native Copilot files on the service host. Global
edits can affect other Copilot sessions under the same account, including
ones outside UAM. Reopen a conversation to pick up file changes.

## Add and edit configuration

Use **View** to check the file and its actual path. A Project and Global
can define the same name. Different symlinks may point at one shared
skill, so changing the target affects every alias. Built-in definitions
are read-only.

Editing agents, skills and hooks requires Terminal because these files
can grant permissions or run commands. Only install code you trust.
Use the full-file editor for native fields the form doesn't expose.
If another editor saved first, copy your draft before reloading the
saved version, then reconcile the changes.

**Disable** preserves the file under a different name. **Enable** restores
it if that name is free. Removing a skill deletes its definition while
leaving supporting files on disk. Those files can prevent reinstallation
into the same directory.

## Draft configuration with AI

Describe the agent, skill or hook you want. Generation uses the Utility
model and counts toward the [[guide/usage-and-budgets#Background AI]]
limit. Review the draft, especially scripts and tool permissions, before
saving. Generating the draft alone leaves configuration unchanged.

## Install skills with npx

Enable Terminal and make Node.js 22.20 or newer, npx and Git available
to the service. In **Skills**, select the destination and enter a trusted
GitHub `owner/repo` or HTTPS repository URL. Choose **List skills**, enter
the exact names one per line and choose **Install skills**. Both actions
run npx on the host. Installation stages the files first and refuses to
replace an existing destination.
