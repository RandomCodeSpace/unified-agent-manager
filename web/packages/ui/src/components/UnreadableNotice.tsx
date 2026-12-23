import { X } from 'lucide-react';
import { useState } from 'react';
import { Dot } from './common';
import { Button } from './ui/button';
import { Uam } from './ui/uam';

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
    <output className="flex items-center gap-2 bg-warning-wash px-4 py-1 text-caption text-warning animate-fade-in">
      <Dot tone="warning" />
      <span className="flex-1">
        This <Uam /> version cannot use {entries}. They stay saved unchanged. Update <Uam /> to use them again.
      </span>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Dismiss"
        className="text-warning hover:bg-warning-wash hover:text-warning"
        onClick={() => {
          try {
            localStorage.setItem(SEEN_KEY, entries);
          } catch {
            // Storage refused: the notice comes back on the next visit.
          }
          setSeen(entries);
        }}
      >
        <X />
      </Button>
    </output>
  );
}
