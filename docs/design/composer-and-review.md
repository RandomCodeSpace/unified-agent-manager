---
id: design/composer-and-review
kind: design
summary: Keeping drafts, answers and queued work separate and reviewing what changed.
status: current
topics: [design, composer, answer-mode, background-tasks, evidence-review, since-you-left]
covers:
  - web/packages/ui/src/components/Composer.tsx
  - web/packages/ui/src/components/ComposerTools.tsx
  - web/packages/ui/src/components/BackgroundTasks.tsx
  - web/packages/ui/src/components/Finish.tsx
  - web/packages/ui/src/components/Changes.tsx
  - web/packages/ui/src/components/PlacePicker.tsx
  - web/packages/ui/src/components/AskAside.tsx
  - web/packages/ui/src/components/WaitingLine.tsx
  - web/packages/ui/src/components/Attachments.tsx
  - web/packages/ui/src/components/CommandOutput.tsx
  - web/packages/ui/src/lib/toolbarFold.ts
  - web/packages/ui/src/lib/answer.ts
  - web/packages/ui/src/lib/review.ts
---

# Composer and review

## Composer

People may be drafting a prompt when a question arrives or a turn ends.
Keep unsent work with its Thread. Show whether sending will answer a
question, steer the running turn, queue work or start a new turn. An answer
should never send an unrelated draft or its attachments.

Keep the selected destination, model and permission scope discoverable.
If a file or command cannot be used, explain why while the user can
still fix the draft. When delivery is uncertain, offer the recovery
described in [[guide/conversation#Prompt delivery]].

### Background tasks

Keep Stop reachable while work is running. Distinguish stopping a single
shell from stopping the Thread, and a stop request from a confirmed end.
See [[guide/threads#Stop turn]].

## Since you left and the evidence review

Help returning readers find new work, unresolved requests and failures.
Let them inspect the evidence behind a summary and return to the
conversation. A missing check leaves the result unknown.

## Changes panel

Reviewers move between the file list, a diff and the conversation.
Preserve their selection, place and unsent comments across these views.
Keep the scope of the diff visible, especially in a shared workspace.
See [[guide/git-and-gitlab#Changes]].
