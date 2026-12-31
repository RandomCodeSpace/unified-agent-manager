import { useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { movable } from '../../lib/movable';

/**
 * Where the message field stands: below the conversation, or at the foot of the panel while that covers the conversation.
 * It is the same field, which keeps its text and its focus on the way.
 */
export function useMessagePlace(inPanel: boolean) {
  const [{ host, place }] = useState(() => movable({ focus: true }));
  const at = useMemo(() => <div ref={place} className="min-w-0 flex-1" />, [place]);
  return {
    /** Its place in the panel. */
    foot: inPanel ? at : undefined,
    /** Draws it, with its place below the conversation. */
    draw: (field: ReactNode) => (
      <>
        {!inPanel && at}
        {createPortal(field, host)}
      </>
    ),
  };
}
