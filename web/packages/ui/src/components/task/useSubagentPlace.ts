// A subagent shown in the thread's place (DESIGN.md subagent view): the way back to the thread, and where the focus goes.

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Subagent } from '../../api';

export function useSubagentPlace(
  viewed: Subagent | undefined,
  onSubagent: (agentId: string | null) => void,
  scroller: RefObject<HTMLElement | null>,
) {
  const backToThread = useCallback(() => onSubagent(null), [onSubagent]);
  // Back from one, the conversation takes the focus the view had (the Thread crumb's locate then moves it to the row).
  const wasViewed = useRef(false);
  useLayoutEffect(() => {
    if (wasViewed.current && !viewed && (!document.activeElement || document.activeElement === document.body))
      scroller.current?.focus({ preventScroll: true });
    wasViewed.current = !!viewed;
  }, [viewed, scroller]);
  return backToThread;
}
