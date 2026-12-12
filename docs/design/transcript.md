---
id: design/transcript
kind: design
summary: Following live work, inspecting evidence and acting on the right request.
status: current
topics: [design, transcript, subagents, cards, receipts, rich-replies, activity]
covers:
  - web/packages/ui/src/components/Transcript.tsx
  - web/packages/ui/src/components/Surface.tsx
  - web/packages/ui/src/components/Receipts.tsx
  - web/packages/ui/src/components/Subagents.tsx
  - web/packages/ui/src/components/SubagentView.tsx
  - web/packages/ui/src/components/Interactions.tsx
  - web/packages/ui/src/components/Chart.tsx
  - web/packages/ui/src/components/Diagram.tsx
  - web/packages/ui/src/components/FilePreview.tsx
  - web/packages/ui/src/components/GitLabStrip.tsx
  - web/packages/ui/src/components/Messages.tsx
  - web/packages/ui/src/components/TurnChanges.tsx
  - web/packages/ui/src/lib/transcript.ts
  - web/packages/ui/src/lib/richMarkdown.ts
  - web/packages/ui/src/lib/subagents.ts
  - web/packages/ui/src/lib/references.ts
---

# Transcript

## Turns, steps, and process notes

People read for the answer first and inspect the work when something is
unclear. Keep each prompt, reply, action and outcome associated with the
right turn. A failed tool call and the final result can differ. Make both
discoverable without requiring people to read the entire tool log.

Let readers follow new output or read earlier messages undisturbed. When
history loads or a detail expands, keep the passage they were reading in
view. Distinguish missing or truncated output from an empty result.

## Rich replies, code, diagrams, and charts

Preserve the meaning of code, links, tables and diffs when space is tight.
If a diagram fails, its source can still be useful. Keep untrusted content
inside the [[design/motion-accessibility-csp#CSP constraints|rendering boundary]].

### Receipts

Separate what the agent says it did from what UAM can verify. Let the
reader inspect the supporting record and recognise gaps in the evidence.
See [[guide/conversation#Receipts]].

## Subagents

Identify who produced an answer or requested permission. Opening a
subagent's history should leave a clear path back to the parent and make
it obvious which agent a follow-up or Stop will affect.

## Prompts, agent cards, and cross-thread notices

A request can arrive while someone is typing or reading older work.
Surface it without turning their next keystroke into consent. Show the
action, scope and requesting Thread. Once answered, keep the decision
readable and prevent a second submission.

Messages and links to other Threads need enough context to distinguish
a report from a pending action. See [[guide/agents-and-automation]].
