// The shields of a decided request, and the command behind an approval of UAM.
import { CodeBlock, Disclosure } from '@nodaic/ui';
import { Shield, ShieldCheck, ShieldX, type LucideIcon } from 'lucide-react';

/** The shield for a decided permission: crossed when denied, plain when it lapsed, checked otherwise. */
export const APPROVAL_ICONS: Record<'ok' | 'denied' | 'gone', LucideIcon> = {
  ok: ShieldCheck,
  denied: ShieldX,
  gone: Shield,
};

// Branch names, paths and commit subjects are data, never Markdown.
export function ApprovalDetails({ detail }: Readonly<{ detail?: string }>) {
  if (!detail) return null;
  return (
    <Disclosure summary="View command and affected work">
      <CodeBlock translate="no" variant="quiet" copy="none" wrap code={detail} />
    </Disclosure>
  );
}
