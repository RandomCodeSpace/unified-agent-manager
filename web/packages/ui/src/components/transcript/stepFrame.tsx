import { ChevronRight } from 'lucide-react';
import type { HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { cn } from '../../lib/cn';
import type { StepWords, WordTone } from '../../lib/transcript';
import { clockTime, dateTime } from '../common';
import { rowClass } from '../ui/button';

const WORD_TONE: Record<WordTone, string> = {
  muted: 'text-muted',
  error: 'text-error',
  attention: 'text-attention',
  positive: 'text-positive',
};

/** A step's grid (DESIGN.md steps): its clock, the rail's icon column, the step, its duration; what it opens spans the last two. A phone's clock drops the seconds. */
export const STEP_GRID =
  'grid grid-cols-[76px_14px_minmax(0,1fr)_auto] gap-x-2 max-sm:grid-cols-[56px_14px_minmax(0,1fr)_auto]';
/** One 24px line of a step (44px under a coarse pointer). */
export const STEP_LINE = 'flex min-h-6 items-center pointer-coarse:min-h-11';

export interface Edge {
  first: boolean;
  last: boolean;
}
/** The four edges as constants: a new object per row would defeat the steps' memo. */
export const EDGES: Edge[] = [
  { first: false, last: false },
  { first: true, last: false },
  { first: false, last: true },
  { first: true, last: true },
];
export const edgeOf = (first: boolean, last: boolean) => EDGES[Number(first) + 2 * Number(last)];

/** The rail down the icon column: a 1px hairline from the first step's glyph to the last one's, dashed across a gap; the glyph sits on it. */
export function Rail({
  icon,
  edge,
  dashed = false,
  className,
}: Readonly<{ icon?: ReactNode; edge: Edge; dashed?: boolean; className?: string }>) {
  const line = dashed ? 'w-0 border-l border-dashed border-hairline-strong' : 'w-px bg-hairline-strong';
  return (
    <span aria-hidden="true" className="row-span-2 flex flex-col items-center">
      {icon ? (
        <>
          <span className={cn('mb-0.5 h-[3px] shrink-0 pointer-coarse:h-[13px]', !edge.first && line)} />
          <span className={cn('flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5', className)}>
            {icon}
          </span>
          <span className={cn('mt-0.5 flex-1', !edge.last && line)} />
        </>
      ) : (
        <span className={cn('flex-1', line)} />
      )}
    </span>
  );
}

/** One step on the rail: its clock (blank for an intent), glyph, label slot and duration, and under them what it opens. */
export function StepFrame({
  at,
  icon,
  iconClass,
  edge,
  dur,
  under,
  children,
  ref,
  ...rest
}: Readonly<
  {
    at?: string;
    icon: ReactNode;
    iconClass?: string;
    edge: Edge;
    dur?: string | null;
    under?: ReactNode;
    children: ReactNode;
    ref?: Ref<HTMLDivElement>;
  } & Omit<HTMLAttributes<HTMLDivElement>, 'children'>
>) {
  return (
    <div ref={ref} role="listitem" className={STEP_GRID} {...rest}>
      <span
        className={cn(STEP_LINE, 'text-caption whitespace-nowrap tabular-nums text-muted')}
        title={at ? dateTime(at) : undefined}
      >
        {at && (
          <>
            <span className="max-sm:hidden">{clockTime(at, true)}</span>
            <span className="sm:hidden">{clockTime(at)}</span>
          </>
        )}
      </span>
      <Rail icon={icon} edge={edge} className={iconClass} />
      <div className="min-w-0">{children}</div>
      <span className={cn(STEP_LINE, 'justify-end text-caption whitespace-nowrap tabular-nums text-muted')}>{dur}</span>
      {under && <div className="col-span-2 col-start-3 min-w-0">{under}</div>}
    </div>
  );
}

/** A step's words as its button: the step, then its result words (`muted`, failures `error`, a person's decision `attention`); a phone puts the result under the step. */
export function StepButton({
  label,
  file,
  result,
  open,
  onClick,
  fold = false,
  intent = false,
  ink = false,
  lead,
  title,
  buttonRef,
  className,
}: Readonly<{
  label: ReactNode;
  /** The file the step names, after its label. */
  file?: ReactNode;
  result: StepWords['result'];
  open: boolean;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  fold?: boolean;
  intent?: boolean;
  ink?: boolean;
  lead?: ReactNode;
  title?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  className?: string;
}>) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-expanded={open}
      title={title}
      onClick={onClick}
      className={cn(
        rowClass,
        '-mx-1.5 min-h-6 w-[calc(100%+0.75rem)] gap-0 gap-x-1 px-1.5 py-0 text-caption max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:py-0.5 pointer-coarse:min-h-11',
        className,
      )}
    >
      <span className="flex max-w-full min-w-0 shrink-0 items-center gap-1.5">
        {lead}
        <span className={cn(file ? 'shrink-0' : 'min-w-0 truncate', intent && 'text-muted italic', ink && 'text-ink')}>
          {label}
        </span>
        {file}
        {fold && (
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 text-faint transition-transform duration-120 ease-app',
              open && 'rotate-z-90',
            )}
          />
        )}
      </span>
      {result.length > 0 && (
        <span className="max-w-full min-w-0 truncate max-sm:text-meta">
          {result.map((r, i) => (
            <span key={i} className={WORD_TONE[r.tone]}>
              <span aria-hidden="true" className={cn('text-faint', i === 0 && 'max-sm:hidden')}>
                {i ? ' · ' : '· '}
              </span>
              <span className="sr-only">, </span>
              {r.text}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/** The time between two steps on the rail, dashed: "· 41s model", or "· 1m 12s waiting on you" in `attention`; the cap's "N earlier steps · Show all N calls" in the same place. */
export function StepGap({ children, you = false }: Readonly<{ children: ReactNode; you?: boolean }>) {
  return (
    <div role="listitem" className={STEP_GRID}>
      <span />
      <Rail edge={EDGES[0]} dashed />
      <span
        className={cn(
          'col-span-2 flex min-h-[22px] items-center text-meta tabular-nums',
          you ? 'text-attention' : 'text-muted',
        )}
      >
        {children}
      </span>
    </div>
  );
}
