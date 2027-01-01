import { Tag, type Tone } from '@nodaic/ui';
import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * DESIGN.md blocks: a few tags in a row, each a glyph and a number (or a short word).
 * A tag is a fact, so it is neutral and its tone is on the glyph; a broken or act-now one (warning, error, attention)
 * is a tag of that tone, and so is one with no glyph.
 * The status strip's todo and subagent counts, the footer's phase and time split and a turn's
 * outcome (Todo, GitLab state, a step's result) all speak this one language, so a count reads
 * the same wherever it appears. The glyph keeps a cell readable without its colour.
 */
export type BlockTone = 'success' | 'accent' | 'warning' | 'error' | 'attention' | 'none';

export interface Block {
  key: string;
  tone: BlockTone;
  Icon?: LucideIcon;
  label: ReactNode;
  /** What the cell means in words, for screen readers and the hover title. */
  title: string;
}

const TONES: Record<BlockTone, string> = {
  success: 'text-success',
  accent: 'text-accent',
  warning: 'text-warning',
  error: 'text-error',
  attention: 'text-attention',
  none: 'text-muted',
};
/** The tones whose word stays `ink` beside a toned glyph: what is done and what is in motion. */
const QUIET: ReadonlySet<BlockTone> = new Set<BlockTone>(['success', 'accent']);

const TAG: Record<BlockTone, Tone> = {
  success: 'success',
  accent: 'info',
  warning: 'warning',
  error: 'danger',
  attention: 'attention',
  none: 'neutral',
};

export function Blocks({ items, className, ...props }: { items: Block[] } & ComponentProps<'span'>) {
  if (!items.length) return null;
  return (
    <span className={cn('inline-flex shrink-0 gap-0.5 align-middle', className)} {...props}>
      {items.map(({ key, tone, Icon, label, title }) => {
        const quiet = !!Icon && QUIET.has(tone);
        return (
          <Tag key={key} title={title} tone={quiet ? 'neutral' : TAG[tone]} className="tabular-nums">
            {Icon && <Icon aria-hidden className={cn('size-3 shrink-0', quiet && TONES[tone])} strokeWidth={2.5} />}
            <span aria-hidden>{label}</span>
            <span className="sr-only">{title}</span>
          </Tag>
        );
      })}
    </span>
  );
}
