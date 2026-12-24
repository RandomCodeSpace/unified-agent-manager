// The cards at the end of the conversation for requests that wait (a permission, a form), and how a decided one leaves:
// it collapses in place (its last pending look, inert) instead of vanishing, and goes once the collapse has run.

import { useState } from 'react';
import type { Interaction, SessionDetail } from '../../api';
import { awaitsUser } from '../../lib/transcript';

/** `answeredId`: the request that the composer shows. */
export function useRequestCards(session: SessionDetail, answeredId: string | undefined) {
  // A request yolo mode is answering is never a card, nor is the question the composer answers.
  // Only the request the composer shows is left out: while a plan review holds it, a question waiting too is a card.
  // A request for a secret is never a card: it waits until the composer is free to show it.
  const carded = (i: Interaction) => awaitsUser(i) && i.kind !== 'plan_review' && !i.secret && i.id !== answeredId;
  const pendingIds = session.interactions
    .filter(carded)
    .map((i) => i.id)
    .join(',');
  const [seenPending, setSeenPending] = useState(pendingIds);
  const [lingering, setLingering] = useState<Interaction[]>([]);
  if (pendingIds !== seenPending) {
    setSeenPending(pendingIds);
    const gone = seenPending.split(',').filter((id) => id && !pendingIds.split(',').includes(id));
    const decided = gone
      .flatMap((id) => session.interactions.filter((i) => i.id === id))
      .map((i) => ({ ...i, state: 'pending' as const }));
    if (decided.length) setLingering((l) => [...l, ...decided.filter((i) => !l.some((x) => x.id === i.id))]);
  }
  const cards = [
    ...session.interactions.filter(carded),
    ...lingering.filter((i) => !session.interactions.some((x) => x.id === i.id && carded(x))),
  ];
  return { cards, carded, removeCard: (id: string) => setLingering((l) => l.filter((x) => x.id !== id)) };
}
