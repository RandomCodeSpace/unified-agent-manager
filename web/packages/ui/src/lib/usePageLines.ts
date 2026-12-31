// The lines of the page that this browser closes for some time: a full disk, entries of a newer version, and the one
// about branches on origin. components/app/PageNotices.tsx shows them.
import { useEffect, useMemo, useState } from 'react';
import type { DiskLow } from '../api';
import { useApi } from '../ApiContext';
import { usePage } from './page';
import { readJSON, writeJSON } from './storage';
import { sizeText } from './worktrees';

const DISK_KEY = 'uam.disk.closed';

/**
 * A disk UAM writes to is nearly full: red once saving is about to fail, gone when there is space. This browser
 * remembers the line it closed, until the state gets worse or there was space again.
 */
export function useDiskLine() {
  // Undefined until the service has said how it is.
  const disk = usePage((s) => (s.loaded ? s.diskLow : undefined));
  const [closed, setClosed] = useState(() => readJSON<Pick<DiskLow, 'of' | 'state'> | null>(DISK_KEY, null));
  if (disk === null && closed) setClosed(null);
  useEffect(() => {
    if (disk === null) writeJSON(DISK_KEY, null);
  }, [disk]);
  return useMemo(() => {
    if (!disk || (closed?.of === disk.of && (closed.state === 'broken' || disk.state === 'look'))) return null;
    const full = disk.state === 'broken';
    // One disk for everything needs no name.
    const name = disk.of === 'settings and worktrees' ? '' : ` of the ${disk.of}`;
    const free = sizeText(disk.free_bytes).replace(' ', '\u00a0');
    return {
      full,
      settings: disk.of === 'settings',
      title: full ? 'Disk almost full:' : 'Disk space low:',
      short: `${free} free.`,
      text: `${free} free. ${disk.of === 'settings' ? 'UAM needs space to save threads.' : 'New worktrees need space.'}`,
      // Which disk and state it is about: the line would be read again at each new number.
      said: `${full ? 'Almost no' : 'Low'} space on the disk${name}.`,
      close: () => {
        const line = { of: disk.of, state: disk.state };
        writeJSON(DISK_KEY, line);
        setClosed(line);
      },
    };
  }, [disk, closed]);
}

const UNREADABLE_KEY = 'uam.unreadable.seen';

/**
 * Saved entries this UAM version keeps but cannot use, such as "1 routine and 2 custom models" after going back to
 * an earlier version. Said once: this browser remembers what it dismissed, until other entries are counted.
 */
export function useUnreadableLine() {
  const entries = usePage((s) => s.unreadable);
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(UNREADABLE_KEY);
    } catch {
      return null;
    }
  });
  return useMemo(() => {
    if (!entries || entries === seen) return null;
    return {
      entries,
      close: () => {
        try {
          localStorage.setItem(UNREADABLE_KEY, entries);
        } catch {
          // Storage refused: the notice comes back on the next visit.
        }
        setSeen(entries);
      },
    };
  }, [entries, seen]);
}

/**
 * Said once: on the first page after an update that brought it, or before UAM deletes the first merged branch on
 * origin. The service starts that only some minutes after a page has shown this line, so there is time to turn it off.
 * It stays until somebody closes it.
 */
export function useRemoteNotice() {
  const api = useApi();
  const due = usePage((s) => s.loaded && !!s.settings.remote_notice);
  useEffect(() => {
    if (!due) return;
    // A page nobody looks at has shown nothing yet.
    const shown = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', shown);
      api.remoteNotice(false).catch(() => {}); // Not saved: UAM still waits, and the next page says it again.
    };
    document.addEventListener('visibilitychange', shown);
    shown();
    return () => document.removeEventListener('visibilitychange', shown);
  }, [due, api]);
  return useMemo(() => (due ? { close: () => void api.remoteNotice(true).catch(() => {}) } : null), [due, api]);
}
