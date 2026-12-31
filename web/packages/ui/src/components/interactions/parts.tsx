// What the cards of a request share: its outcome as a quiet row, who asks, and the command behind an approval.
import { Notice } from '@nodaic/chat';
import { CodeBlock, Disclosure } from '@nodaic/ui';
import { MessageCircleQuestion, Shield, ShieldCheck, ShieldX, type LucideIcon } from 'lucide-react';
import type { Interaction } from '../../api';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import { approvalMark } from '../../lib/transcript';
import { askedFor } from '../../lib/transcript/interactions';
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
  const detail = askedFor(interaction);
  return (
    <Notice className={className} title={full} icon={<Icon aria-hidden="true" />} time={word}>
      {interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}{' '}
      {detail && (
        <span className="font-mono text-caption text-muted" title={detail}>
          {detail}
        </span>
      )}
      <span className="sr-only">: {full}</span>
    </Notice>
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
    <Disclosure summary="View command and affected work">
      <CodeBlock translate="no" variant="quiet" copy="none" wrap code={detail} />
    </Disclosure>
  );
}
