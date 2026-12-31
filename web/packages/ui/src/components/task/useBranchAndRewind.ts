// Branch and Rewind on one of the person's messages: which message was chosen, and the button that the picker or the
// panel stands at.

import { useCallback, useState } from 'react';
import { useLeave } from '../../lib/visit';

interface ChosenMessage {
  userItemId: string;
  anchor: HTMLElement | null;
}

export function useBranchAndRewind() {
  const [fork, setFork] = useState<ChosenMessage | null>(null);
  const chooseFork = useCallback(
    (userItemId: string, anchor: HTMLElement | null) => setFork({ userItemId, anchor }),
    [],
  );
  const [rewindAt, setRewindAt] = useState<ChosenMessage | null>(null);
  const chooseRewind = useCallback(
    (userItemId: string, anchor: HTMLElement | null) => setRewindAt({ userItemId, anchor }),
    [],
  );
  useLeave(() => {
    if (fork) setFork(null);
    if (rewindAt) setRewindAt(null);
  });
  return {
    fork,
    chooseFork,
    closeFork: () => setFork(null),
    rewindAt,
    chooseRewind,
    closeRewind: () => setRewindAt(null),
  };
}
