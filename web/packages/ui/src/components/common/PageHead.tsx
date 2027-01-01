import { InfoTip } from '@nodaic/ui';
import { X } from 'lucide-react';
import type { ReactElement, ReactNode, Ref } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';

/**
 * The head of a page beside the thread list: where it belongs, its name, what can be done with it (`children`) and Close.
 * It has the measures of the head of a thread (task/TaskHeader.tsx), so nothing moves from a thread to a page.
 */
export function PageHead({
  leading,
  above,
  title,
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
  /** The small line above the name. */
  above?: ReactNode;
  title: string;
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
        'flex shrink-0 flex-wrap items-center gap-x-2 border-b border-hairline py-1.5 pr-1.5 pl-3 sm:pr-3 [@media(max-height:40rem)]:py-0.5',
        !leading && 'sm:pl-6',
        !above && 'min-h-14',
        className,
      )}
    >
      {leading}
      <div className="flex min-w-0 flex-1 flex-col">
        {above && <div className="flex h-5 min-w-0 items-center gap-1.5 text-meta text-muted">{above}</div>}
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="min-w-0 truncate text-heading text-ink max-sm:text-title sm:leading-7" title={title}>
            {title}
            {count !== undefined && <span className="font-medium text-muted tabular-nums"> {count}</span>}
          </h1>
          {info && <InfoTip label={title}>{info}</InfoTip>}
        </div>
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
