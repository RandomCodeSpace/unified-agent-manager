// What the spec row, its panel and its dialogs share: the words for each tool, its badge, an agent's name and a state pill.
import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import type { SpecTool } from '../../api';
import { cn } from '../../lib/cn';
import { SPEC_TOOL_LABEL } from '../../lib/spec';

export const CLI: Record<SpecTool, string> = { speckit: 'specify', openspec: 'openspec' };
export const WORK: Record<SpecTool, { thing: string; steps: string }> = {
  speckit: { thing: 'feature', steps: 'Specify, Plan, Tasks and Implement' },
  openspec: { thing: 'change', steps: 'Propose, Apply and Archive' },
};

/** The tool's name on a quiet tile with a page glyph: the row's, the panel's and the dialog's lead. */
export function ToolBadge({ tool, className }: Readonly<{ tool: SpecTool; className?: string }>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm bg-fill px-2 text-ui font-medium text-ink',
        className,
      )}
    >
      <FileText aria-hidden="true" className="size-3.5" />
      {SPEC_TOOL_LABEL[tool]}
    </span>
  );
}

export const agentCode = (name: string) => (
  <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm text-ink">{name}</code>
);

export function Pill({ tone, children }: Readonly<{ tone: 'attention' | 'activity'; children: ReactNode }>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center rounded-full px-2 text-ui whitespace-nowrap max-sm:px-1.5',
        tone === 'attention' ? 'bg-attention-wash text-attention' : 'bg-activity-wash text-activity',
      )}
    >
      {children}
    </span>
  );
}
