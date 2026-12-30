import { Banner } from '@nodaic/ui';
import { useEffect, useState } from 'react';
import type { DiskLow } from '../api';
import { readJSON, writeJSON } from '../lib/storage';
import { sizeText } from '../lib/worktrees';
import { Button } from './ui/button';

const CLOSED_KEY = 'uam.disk.closed';
/** On a phone the link is at the foot of the line: a finger's 44px need this much more under it than the bar has. */
const ROOM = 'pointer-coarse:mb-0.5';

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
        <Banner
          role="group"
          aria-label="Disk space"
          tone={full ? 'danger' : 'warning'}
          open
          onOpenChange={() => {
            const line = { of: shown.of, state: shown.state };
            writeJSON(CLOSED_KEY, line);
            setClosed(line);
          }}
          actions={
            shown.of === 'settings' ? (
              <Button size="sm" variant="secondary" className={ROOM} onClick={() => onOpen('health')}>
                Open Health
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className={ROOM}
                aria-label="Remove old worktrees"
                onClick={() => onOpen('worktrees')}
              >
                <span className="sm:hidden">Worktrees</span>
                <span className="max-sm:hidden">Remove old worktrees</span>
              </Button>
            )
          }
        >
          The disk{name} has {sizeText(shown.free_bytes).replace(' ', '\u00a0')} left.
        </Banner>
      )}
    </>
  );
}
