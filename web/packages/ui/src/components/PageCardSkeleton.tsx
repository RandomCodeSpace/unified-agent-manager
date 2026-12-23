import { useState } from 'react';
import { pageHeight } from '../lib/pageHeights';
import { Skeleton } from './common';

/** The place of a published page's card while its code or its list loads: as high as the card, so nothing moves. */
export function PageCardSkeleton({ callId }: Readonly<{ callId: string }>) {
  const [known] = useState(() => pageHeight(callId));
  return (
    // The card's head is 44px high.
    <div className="overflow-hidden" style={{ maxHeight: known === undefined ? undefined : 44 + known }}>
      <Skeleton
        label="Loading the page…"
        rows={3}
        className="h-98.5 rounded-md bg-raised p-4 ring-1 ring-hairline ring-inset max-sm:h-81"
      />
    </div>
  );
}
