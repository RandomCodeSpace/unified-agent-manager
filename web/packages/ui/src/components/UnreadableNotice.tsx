import { Banner } from '@nodaic/ui';
import { useState } from 'react';

const SEEN_KEY = 'uam.unreadable.seen';

function seenEntries(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Saved entries this UAM version keeps but cannot use, such as "1 routine and 2 custom models" after going back to
 * an earlier version. Said once: this browser remembers what it dismissed, until other entries are counted.
 */
export function UnreadableNotice({ entries }: Readonly<{ entries: string }>) {
  const [seen, setSeen] = useState(seenEntries);
  if (!entries || entries === seen) return null;
  return (
    <Banner
      role="status"
      aria-label="Saved entries"
      tone="warning"
      open
      onOpenChange={() => {
        try {
          localStorage.setItem(SEEN_KEY, entries);
        } catch {
          // Storage refused: the notice comes back on the next visit.
        }
        setSeen(entries);
      }}
    >
      This UAM version cannot use {entries}. They stay saved unchanged. Update UAM to use them again.
    </Banner>
  );
}
