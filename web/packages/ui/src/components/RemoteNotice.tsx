import { Banner } from '@nodaic/ui';
import { useEffect } from 'react';
import { useApi } from '../ApiContext';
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
    <Banner
      role="status"
      open
      onOpenChange={() => void api.remoteNotice(true).catch(() => {})}
      actions={
        <Button size="sm" variant="secondary" onClick={onOpen}>
          Open the settings
        </Button>
      }
    >
      When UAM deletes a merged branch that it made, it now deletes it on origin too. New threads now start in a
      worktree from origin.
    </Banner>
  );
}
