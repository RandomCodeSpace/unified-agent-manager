import { X } from 'lucide-react';
import { useEffect } from 'react';
import { useApi } from '../ApiContext';
import { Dot } from './common/status';
import { Button } from './ui/button';

/**
 * Said once: on the first page after an update that brought it, or before UAM deletes the first merged branch on
 * origin. The service starts that only some minutes after a page has shown this line, so there is time to turn it off.
 * It stays until somebody closes it. `onOpen` opens the page with both settings.
 */
export function RemoteNotice({ due, onOpen }: Readonly<{ due: boolean; onOpen: () => void }>) {
  const api = useApi();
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
  if (!due) return null;
  return (
    <output className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-info-wash px-4 py-1 text-caption text-body animate-fade-in pointer-coarse:py-2">
      <Dot tone="accent" />
      <span className="min-w-48 flex-1">
        When UAM deletes a merged branch that it made, it now deletes it on origin too. New threads now start in a
        worktree from origin.
      </span>
      <span className="ml-auto flex items-center gap-1 pointer-coarse:gap-2">
        <Button size="sm" variant="secondary" onClick={onOpen}>
          Open the settings
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Dismiss"
          onClick={() => void api.remoteNotice(true).catch(() => {})}
        >
          <X />
        </Button>
      </span>
    </output>
  );
}
