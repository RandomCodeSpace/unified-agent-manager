import { useState, type RefObject } from 'react';
import type { SessionDetail } from '../../api';
import { TaskAsideReader, useAsides } from '../AskAside';
import { PHONE } from '../ui/dialog';

/** The Task's asides, and the card that shows them once `/btw` opened it. */
export function useAsideCard(session: SessionDetail, live: boolean) {
  const asides = useAsides(session, live);
  const [card, setCard] = useState<{ open: boolean; phone: boolean; task: string } | null>(null);
  if (card && card.task !== session.id) setCard(null);
  return {
    asides,
    card,
    setCard,
    /** `/btw <question>`: the aside goes to the open conversation, never to the agent, and the asides open on it. A bare `/btw` only opens them. */
    ask: (question: string) => {
      asides.ask(question);
      setCard({ open: true, phone: window.matchMedia(PHONE).matches, task: session.id });
    },
  };
}

export type ComposerAsides = ReturnType<typeof useAsideCard>;

export function AsideCard({
  asides: { asides, setCard },
  card,
  anchor,
  textarea,
}: Readonly<{
  asides: ComposerAsides;
  card: NonNullable<ComposerAsides['card']>;
  anchor: HTMLElement | null;
  textarea: RefObject<HTMLTextAreaElement | null>;
}>) {
  return (
    <TaskAsideReader
      asides={asides}
      at={{ open: card.open, phone: card.phone, anchor }}
      // A question still waiting goes on: its turn's chip shows it, and its answer is kept.
      onClose={() => setCard((c) => c && { ...c, open: false })}
      onClosed={() => setCard(null)}
      finalFocus={() => textarea.current}
    />
  );
}
