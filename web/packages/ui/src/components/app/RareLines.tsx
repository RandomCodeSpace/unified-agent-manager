// The lines that the page seldom has to say: a full disk, entries of a newer version, the one about branches on origin,
// and the offer of notifications. They come with the code after the page, which shows nothing here: `onLines` gets them.
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { usePage } from '../../lib/page';
import { useDiskLine, useRemoteNotice, useUnreadableLine } from '../../lib/usePageLines';
import { NotifyOffer, type Offer } from '../NotifyOffer';
import type { SettingsPage } from '../SettingsNav';
import { Button } from '../ui/button';
import { NO_LINES, type Line, type Rare } from './PageNotices';

export function RareLines({
  onError,
  onSettingsPage,
  onLines,
}: Readonly<{
  onError: (notice: string | null) => void;
  onSettingsPage: (page: SettingsPage, setting?: string) => void;
  onLines: (lines: Rare) => void;
}>) {
  const sessions = usePage((s) => s.sessions);
  const connected = usePage((s) => s.connection === 'connected');
  const [offer, setOffer] = useState<Offer | null>(null);
  const disk = useDiskLine();
  const unreadable = useUnreadableLine();
  const remote = useRemoteNotice();
  const lines = useMemo<Rare>(() => {
    const facts: (Line | null)[] = [
      disk && {
        id: 'disk',
        tone: disk.full ? 'danger' : 'warning',
        title: disk.title,
        text: disk.text,
        short: disk.short,
        said: disk.said,
        onClose: disk.close,
        action: disk.settings ? (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('health')}>
            Open Health
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('worktrees')}>
            Remove old worktrees
          </Button>
        ),
      },
      unreadable && {
        id: 'unreadable',
        tone: 'warning',
        text: `This UAM version cannot use ${unreadable.entries}. They stay saved unchanged. Update UAM to use them again.`,
        onClose: unreadable.close,
      },
      remote && {
        id: 'remote',
        tone: 'info',
        text: 'When UAM deletes a merged branch that it made, it now deletes it on origin too. New threads now start in a worktree from origin.',
        onClose: remote.close,
        action: (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('worktrees', 'delete-remote-branches')}>
            Open the settings
          </Button>
        ),
      },
    ];
    return {
      facts: facts.filter((line) => !!line),
      offer: offer && {
        id: 'offer',
        tone: 'neutral',
        text: offer.text,
        action: (
          <>
            <Button size="sm" onClick={offer.later}>
              Not now
            </Button>
            {offer.turnOn && (
              <Button size="sm" variant="secondary" onClick={offer.turnOn}>
                Turn on
              </Button>
            )}
          </>
        ),
      },
    };
  }, [disk, unreadable, remote, offer, onSettingsPage]);
  // Before the page is painted: with its state, as the other lines are.
  useLayoutEffect(() => onLines(lines.facts.length || lines.offer ? lines : NO_LINES), [lines, onLines]);
  useEffect(() => () => onLines(NO_LINES), [onLines]);
  return <NotifyOffer sessions={sessions} connected={connected} onError={onError} onOffer={setOffer} />;
}
