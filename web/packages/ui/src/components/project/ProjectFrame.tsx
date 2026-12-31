// The frame of the two pages of a project, as that of a thread: the head, the sheet with what the owner changes, and the
// quiet column with what belongs to it. In a narrow place the column stands below the sheet.
import { Heading, Pane, Separator } from '@nodaic/ui';
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { editing, keysTaken } from '../../lib/overlays';
import { Button } from '../ui/button';

export function ProjectFrame({
  label,
  leading,
  small,
  title,
  note,
  onClose,
  column,
  columnLabel,
  fixed = false,
  children,
}: Readonly<{
  /** The name of the page for a screen reader. */
  label: string;
  /** The button of the drawer, on a phone. */
  leading: ReactNode;
  /** The small line above the title. */
  small: ReactNode;
  title: string;
  /** Quiet words before Close, where there is room. */
  note?: string;
  onClose: () => void;
  column: ReactNode;
  columnLabel: string;
  /** The sheet scrolls in itself, and the column stays in view below it in a narrow place. */
  fixed?: boolean;
  children: ReactNode;
}>) {
  const page = useRef<HTMLElement>(null);
  // The keyboard and the screen reader are on the page that opened, also as it comes back.
  useEffect(() => {
    if (!page.current?.contains(document.activeElement)) page.current?.focus({ preventScroll: true });
  }, []);
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape in one of its fields closes the page, as it does everywhere else on it.
    <section
      ref={page}
      aria-label={label}
      tabIndex={-1}
      className="@container/page flex min-h-0 flex-1 flex-col bg-canvas outline-none"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || keysTaken() || !editing()) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          fixed
            ? '@2xl/page:grid @2xl/page:grid-cols-[minmax(0,1fr)_auto] @2xl/page:grid-rows-[auto_minmax(0,1fr)]'
            : 'overflow-x-hidden overflow-y-auto @3xl/page:grid @3xl/page:grid-cols-[minmax(0,1fr)_auto] @3xl/page:grid-rows-[auto_minmax(0,1fr)] @3xl/page:overflow-hidden',
        )}
      >
        {/* The measures of the head of a thread (task/TaskHeader.tsx). */}
        <header className="sticky top-0 z-10 flex shrink-0 border-b border-hairline bg-canvas px-1.5 py-1.5 sm:px-2 [@media(max-height:40rem)]:py-0.5">
          <div className={cn('flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:pr-1', !leading && 'sm:pl-4')}>
            {leading}
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex h-5 min-w-0 items-center gap-1.5 text-meta text-muted">{small}</div>
              <h1 className="min-w-0 truncate text-heading text-ink max-sm:text-title" title={title}>
                {title}
              </h1>
            </div>
            {note && <span className="shrink-0 px-2 text-caption text-muted max-sm:hidden">{note}</span>}
            <Button size="icon-md" aria-label="Close" title="Close (Esc)" tone="neutral" onClick={onClose}>
              <X />
            </Button>
          </div>
        </header>
        {children}
        <Separator className={fixed ? '@2xl/page:hidden' : '@3xl/page:hidden'} />
        <Pane
          label={columnLabel}
          className={
            fixed
              ? 'shrink-0 @max-2xl/page:-ms-px @max-2xl/page:max-h-1/2 @2xl/page:col-start-2 @2xl/page:row-span-2 @2xl/page:row-start-1 @2xl/page:w-70 @4xl/page:w-78 min-[85rem]:w-90'
              : 'shrink-0 grow @max-3xl/page:-ms-px @3xl/page:col-start-2 @3xl/page:row-span-2 @3xl/page:row-start-1 @3xl/page:w-78 min-[85rem]:w-90'
          }
        >
          <div className="flex flex-col gap-5 px-4 py-3 sm:px-4.5 sm:pt-2.5 sm:pb-4">{column}</div>
        </Pane>
      </div>
    </section>
  );
}

/** A part of the column: its title, how many things it has, and these. */
export function ColumnPart({
  title,
  count,
  className,
  children,
}: Readonly<{ title: string; count?: number; className?: string; children: ReactNode }>) {
  return (
    <section aria-label={title} className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex items-center gap-2">
        <Heading level={2} size="s" className="min-w-0 flex-1">
          {title}
        </Heading>
        {!!count && <span className="shrink-0 text-caption text-muted tabular-nums">{count}</span>}
      </div>
      {children}
    </section>
  );
}
