import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DiskLow } from '../api';
import { cn } from '../lib/cn';
import { readJSON, writeJSON } from '../lib/storage';
import { sizeText } from '../lib/worktrees';
import { Dot } from './common/status';
import { Button } from './ui/button';

const CLOSED_KEY = 'uam.disk.closed';

/**
 * A disk UAM writes to is nearly full: one line over every page, red once saving is about to fail, gone when there is
 * space. This browser remembers the line it closed, until the state gets worse or there was space again. `disk` is
 * undefined until the service has said how it is.
 */
export function DiskNotice({
  disk,
  onOpen,
}: Readonly<{ disk: DiskLow | null | undefined; onOpen: (page: 'worktrees' | 'health') => void }>) {
  const [closed, setClosed] = useState(() => readJSON<Pick<DiskLow, 'of' | 'state'> | null>(CLOSED_KEY, null));
  if (disk === null && closed) setClosed(null);
  useEffect(() => {
    if (disk === null) writeJSON(CLOSED_KEY, null);
  }, [disk]);
  const shown = disk && !(closed?.of === disk.of && (closed.state === 'broken' || disk.state === 'look')) ? disk : null;
  // One disk for everything needs no name.
  const name = shown && shown.of !== 'settings and worktrees' ? ` of the ${shown.of}` : '';
  const full = shown?.state === 'broken';
  return (
    <>
      {/* What a screen reader hears by itself: that the line is there, and which disk and state it is about. The bar is
          not live, as it would be read again with its buttons at each new number. */}
      <output className="sr-only">{shown && `${full ? 'Almost no' : 'Low'} space on the disk${name}.`}</output>
      {shown && (
        <div
          role="group"
          aria-label="Disk space"
          className={cn(
            // As high as a finger needs: what stands under it would take the rest of the buttons' touch area.
            'flex items-center gap-2 px-4 py-1 text-caption animate-fade-in pointer-coarse:min-h-11',
            full ? 'bg-error-wash text-error' : 'bg-warning-wash text-warning',
          )}
        >
          <Dot tone={full ? 'error' : 'warning'} />
          <span className="flex-1">
            The disk{name} has {sizeText(shown.free_bytes).replace(' ', '\u00a0')} left.
          </span>
          {shown.of === 'settings' ? (
            <Button size="sm" variant="secondary" onClick={() => onOpen('health')}>
              Open Health
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => onOpen('worktrees')}>
              Remove old worktrees
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label="Dismiss"
            className={
              full
                ? 'text-error hover:bg-error-wash hover:text-error'
                : 'text-warning hover:bg-warning-wash hover:text-warning'
            }
            onClick={() => {
              const line = { of: shown.of, state: shown.state };
              writeJSON(CLOSED_KEY, line);
              setClosed(line);
            }}
          >
            <X />
          </Button>
        </div>
      )}
    </>
  );
}
