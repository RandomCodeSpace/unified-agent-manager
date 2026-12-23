// What the cards of a request share: its outcome as a quiet row, who asks, and the command behind an approval.
import { MessageCircleQuestion, Shield, ShieldCheck, ShieldX, type LucideIcon } from 'lucide-react';
import type { Interaction } from '../../api';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import { approvalMark } from '../../lib/transcript';
import { Summary } from '../common';
import { ToolText, uamText } from '../ui/uam';
import { SubagentTag, useScope } from '../Subagents';

/** The shield for a decided permission: crossed when denied, plain when it lapsed, checked otherwise. */
export const APPROVAL_ICONS: Record<'ok' | 'denied' | 'gone', LucideIcon> = {
  ok: ShieldCheck,
  denied: ShieldX,
  gone: Shield,
};

/**
 * A decided request that no tool row claims: one quiet row of the tool rows' kind, in its
 * turn at its time. The title, the first line of the request, and the outcome word; the
 * full resolution in the tooltip and the accessible name.
 */
export function DecidedRow({ interaction, className }: Readonly<{ interaction: Interaction; className?: string }>) {
  const { word, full, tone } = approvalMark(interaction);
  const Icon = interaction.kind === 'question' ? MessageCircleQuestion : APPROVAL_ICONS[tone];
  const detail = interaction.detail
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (
    <div className={cn('flex h-6 items-center gap-2 rounded-sm pl-1 text-code-sm text-muted', className)} title={full}>
      <span className="flex size-4 shrink-0 items-center justify-center">
        <Icon aria-hidden="true" className="size-3.5 text-faint" strokeWidth={2} />
      </span>
      <span className="shrink-0 text-ui text-body">
        {interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}
      </span>
      {detail && (
        <span className="min-w-0 truncate font-mono" title={detail}>
          {detail}
        </span>
      )}
      <span className="ml-auto shrink-0 pr-1 text-caption">{word}</span>
      <span className="sr-only">: {full}</span>
    </div>
  );
}

/** The subagent that asks, as its row names it: its dot and its name. */
export function AskedBy({ agentId, className }: Readonly<{ agentId: string; className?: string }>) {
  const agent = useScope((d) => d.subagents.find((s) => s.id === agentId));
  return (
    <span className={cn('flex min-w-0 items-center gap-1 text-caption text-muted', className)}>
      Asked by
      <SubagentTag
        id={agentId}
        name={agent ? subagentName(agent) : 'a subagent'}
        still
        className="min-w-0 truncate text-accent"
      />
    </span>
  );
}

// Branch names, paths and commit subjects are data, never Markdown.
export function ApprovalDetails({ detail }: Readonly<{ detail?: string }>) {
  if (!detail) return null;
  return (
    <details className="my-1 text-ui">
      <Summary className="text-muted">View command and affected work</Summary>
      <pre translate="no" className="mt-1 whitespace-pre-wrap font-mono text-code-sm [overflow-wrap:anywhere]">
        {detail}
      </pre>
    </details>
  );
}
