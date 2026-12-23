// What the sections of the work column share: their classes, their head, their folds and the way to a row.
import { ChevronRight } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { useDisclosure } from '../Details';
import { rowClass } from '../ui/button';

export const SECTION = 'flex min-w-0 flex-col pb-4';
const HEAD = 'flex h-7 min-w-0 items-center gap-2 rounded-sm text-caption font-semibold text-ink';
export const ROW = cn(
  rowClass,
  '-mx-2 w-[calc(100%+--spacing(4))] items-start py-1 text-ui pointer-coarse:py-3 pointer-coarse:has-[.text-meta]:py-1',
);
export const RIGHT = 'ml-auto shrink-0 pl-2 text-caption font-normal tabular-nums text-muted';
export const GLYPH = 'mt-[3px] size-3.5 shrink-0';

/** A section's head: its name in ink, its count quiet at the right; a button when it opens something. */
export function Head({
  label,
  right,
  onOpen,
  title,
  popup,
  action,
}: Readonly<{
  label: string;
  right?: ReactNode;
  onOpen?: (e: HTMLElement) => void;
  title?: string;
  /** The head opens a dialog (the agents sheet) rather than a panel. */
  popup?: 'dialog';
  /** What the head button opens, read after its words. */
  action?: string;
}>) {
  const inner = (
    <>
      <span className="min-w-0 truncate">{label}</span>{' '}
      {right !== undefined && <span className="ml-auto shrink-0 font-normal tabular-nums text-muted">{right}</span>}
    </>
  );
  if (!onOpen) return <h3 className={cn(HEAD, 'mb-0.5')}>{inner}</h3>;
  return (
    <h3 className="mb-0.5">
      <button
        type="button"
        data-work-head=""
        aria-haspopup={popup}
        title={title}
        className={cn(
          HEAD,
          rowClass,
          '-mx-2 w-[calc(100%+--spacing(4))] px-2 text-caption font-semibold pointer-coarse:h-11',
        )}
        onClick={(e) => onOpen(e.currentTarget)}
      >
        {inner}
        {action && <span className="sr-only">. {action}</span>}
      </button>
    </h3>
  );
}

/** A fold: its chevron, its words, and what it holds under it while `open`. */
export function Fold({
  label,
  right,
  children,
  name,
  open,
  onOpen,
  className,
}: Readonly<{
  label: string;
  right?: ReactNode;
  children: ReactNode;
  /** The button's name, when its words alone do not say what it unfolds. */
  name?: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  className?: string;
}>) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={name}
        className={cn(ROW, 'items-center text-muted', className)}
        onClick={() => onOpen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 text-faint transition-transform duration-100', open && 'rotate-90')}
        />
        <span className="min-w-0 truncate">{label}</span>
        {right !== undefined && <span className={RIGHT}>{right}</span>}
      </button>
      {open && (
        <div id={id} className="flex flex-col">
          {children}
        </div>
      )}
    </>
  );
}

/** A fold closed at first, kept for the page while the column closes and opens again. */
export function KeptFold({
  storageKey,
  ...fold
}: Readonly<{ label: string; children: ReactNode; storageKey: string }>) {
  const [open, setOpen] = useDisclosure(`work:${storageKey}`);
  return <Fold {...fold} open={open} onOpen={setOpen} />;
}

/** Brings a row or a section into view and moves the focus to its first control. */
export function showRow(el?: HTMLElement | null) {
  el?.scrollIntoView?.({ block: 'nearest' });
  el?.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true });
}
