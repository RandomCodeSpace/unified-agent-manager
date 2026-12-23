// What a message that ran a spec step shows in the conversation.
import { Bot, FileText } from 'lucide-react';
import { SPEC_TOOL_LABEL, issueStart, type AgentLine, type SpecCommand } from '../../lib/spec';
import { IssueLink } from './FromIssue';
import { agentCode } from './SpecParts';

/** A message that ran a step: "Spec Kit · Clarify" in place of the command, which stays in its hover and its Copy. */
export function SpecMessageBadge({ spec }: Readonly<{ spec: SpecCommand }>) {
  return (
    <span
      title={spec.command}
      className="mr-1.5 inline-flex h-6 items-center gap-1.5 rounded-full bg-raised px-2 align-[-0.2em] text-ui font-medium whitespace-nowrap text-ink shadow-raised"
    >
      <FileText aria-hidden="true" className="size-3.5" />
      {SPEC_TOOL_LABEL[spec.tool]}
      {spec.step && (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span className="sr-only">, </span>
          {spec.step}
        </>
      )}
    </span>
  );
}

/** The agent lines UAM added to a step's message, each with an agent glyph and the agent's name as code. */
export function SpecAgentLines({ lines }: Readonly<{ lines: AgentLine[] }>) {
  return (
    <span className="mt-1 flex flex-col gap-0.5 text-ui text-body">
      {lines.map((l) => (
        <span key={`${l.before}${l.name}`} className="flex min-w-0 items-center gap-1.5">
          <Bot aria-hidden="true" className="size-3.5 shrink-0 text-activity" />
          <span className="min-w-0">
            {l.before}
            {agentCode(l.name)}
            {l.after}
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * A first step started from a GitLab issue (f2 shared): its badge and "From issue #N", then a line that says the issue
 * went in as quoted data, and the owner's notes. The message's Copy and hover keep the whole turn.
 */
export function IssueStartMessage({ spec }: Readonly<{ spec: SpecCommand }>) {
  const start = issueStart(spec.rest);
  if (!start) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1">
        <SpecMessageBadge spec={spec} />
        {start.url ? (
          <IssueLink issue={{ iid: start.iid, url: start.url }} />
        ) : (
          <span className="text-ui text-activity">From issue #{start.iid}</span>
        )}
      </span>
      <span className="text-caption text-muted">
        Issue #{start.iid} title, labels and description went in as quoted data
        {start.notes ? `, then your notes: "${start.notes}"` : '.'}
      </span>
    </div>
  );
}
