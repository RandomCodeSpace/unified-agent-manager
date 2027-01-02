import { Breadcrumbs, InfoTip, type Crumb } from '@nodaic/ui';
import { X } from 'lucide-react';
import type { ReactElement, ReactNode, Ref } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';

/**
 * The head of a page beside the thread list, one line: where it belongs and its name as breadcrumbs, what can be done with it
 * (`children`) and Close.
 * It has the measures of the head of a thread (task/TaskHeader.tsx), so nothing moves from a thread to a page.
 */
export function PageHead({
  leading,
  crumbs = [],
  icon,
  title,
  note,
  info,
  count,
  close = 'Close',
  closeRef,
  onClose,
  className,
  children,
}: Readonly<{
  /** The way to the list on a phone. */
  leading?: ReactNode;
  /** What it belongs to, from the top. */
  crumbs?: readonly Crumb[];
  /** Before its name. */
  icon?: ReactElement;
  title: string;
  /** Quiet words after its name, for example its folder. */
  note?: string;
  /** What the page is about, behind an info icon after its name. */
  info?: ReactNode;
  count?: number;
  /** What the button says that closes the page, or the button of the window around it. */
  close?: string | ReactElement;
  closeRef?: Ref<HTMLButtonElement>;
  onClose?: () => void;
  className?: string;
  children?: ReactNode;
}>) {
  return (
    <header
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-2 min-h-header border-b border-hairline py-1 pr-1.5 pl-3 sm:pr-3 [@media(max-height:40rem)]:py-0.5',
        !leading && 'sm:pl-6',
        className,
      )}
    >
      {leading}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Breadcrumbs
          oneLine
          className="flex-initial"
          items={[
            ...crumbs,
            {
              id: 'title',
              icon,
              label: (
                <>
                  <h1 className="min-w-0 truncate text-title text-ink" title={title}>
                    {title}
                    {count !== undefined && <span className="font-medium text-muted tabular-nums"> {count}</span>}
                  </h1>
                  {info && <InfoTip label={title}>{info}</InfoTip>}
                </>
              ),
            },
          ]}
        />
        {note && (
          <span className="min-w-0 shrink-9999 truncate text-meta text-muted" title={note}>
            {note}
          </span>
        )}
      </div>
      {children}
      {typeof close === 'string' ? (
        <Tip label={close}>
          <Button size="icon-md" tone="neutral" ref={closeRef} aria-label={close} onClick={onClose}>
            <X />
          </Button>
        </Tip>
      ) : (
        close
      )}
    </header>
  );
}
