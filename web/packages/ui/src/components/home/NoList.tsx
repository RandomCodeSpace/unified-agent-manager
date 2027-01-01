// What Home shows in place of the list: that it loads, where the first thread can work, or that a search found nothing.
import { Skeleton } from '@nodaic/ui';
import { Suspense, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { lazyAgain } from '../../lib/lazyAgain';
import type { StartProps } from './HomeStart';

/** Only a page without a thread needs it. */
const HomeStart = lazyAgain(() => import('./HomeStart').then((m) => ({ default: m.HomeStart })));

/** `side`: the look of the part that the list has beside a thread too; none on a narrow page, which has only one part. */
export function NoList({
  side,
  loads,
  searched,
  ...start
}: StartProps & Readonly<{ side: string | undefined; loads: boolean; searched: ReactNode }>) {
  const starts = !loads && searched === undefined;
  return (
    <>
      {(side || loads) && (
        <div className={cn('min-h-0 min-w-0 px-2 pt-1', side)}>
          {loads && <Skeleton lines={14} size="row" />}
          {starts && <p className="px-2.5 pt-0.5 text-ui text-muted">Your threads stand here.</p>}
        </div>
      )}
      {starts && (
        <Suspense fallback={<div />}>
          <HomeStart {...start} />
        </Suspense>
      )}
      {searched && <p className="px-6 py-7 text-ui text-muted max-sm:px-4.5 max-sm:py-3">{searched}</p>}
      {loads && side && <div />}
    </>
  );
}
