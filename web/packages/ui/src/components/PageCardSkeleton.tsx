import { Card } from '@nodaic/ui';
import { useState } from 'react';
import { pageHeight } from '../lib/pageHeights';
import { Skeleton } from './common';

/** The place of a published page's card while its code or its list loads: as high as the card, so nothing moves. */
export function PageCardSkeleton({ callId }: Readonly<{ callId: string }>) {
  const [known] = useState(() => pageHeight(callId));
  return (
    // The card has a 44px head and a 1px edge on each side.
    <div
      // Cut only to a known height: else the card keeps the edge that stands outside it.
      className={known === undefined ? undefined : 'overflow-hidden'}
      style={{ maxHeight: known === undefined ? undefined : 46 + known }}
    >
      <Card aria-busy="true" className="h-99 max-sm:h-81.5">
        <Skeleton label="Loading the page…" rows={3} />
      </Card>
    </div>
  );
}
