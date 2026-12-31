import { useState } from 'react';
import type { Answering } from './shared';

/** Whether the owner writes in the message field now. */
const writes = (text: string) => !!text.trim() && document.activeElement?.id === 'composer-text';

/**
 * A question, a plan or a password request takes the message field, for its answer. One that comes while the owner
 * writes there waits: else the rest of the sentence would land in the answer, and Enter would send it to the agent. It
 * takes the field when the owner goes to it (`take`), or once the field is empty.
 */
export function useHeldRequest(answering: Answering | null, text: string) {
  const id = answering?.interaction.id ?? null;
  const [seen, setSeen] = useState<{ id: string | null; held: boolean }>({ id: null, held: false });
  let { held } = seen;
  if (seen.id !== id) {
    held = !!id && writes(text);
    setSeen({ id, held });
  } else if (held && !text.trim()) {
    held = false;
    setSeen({ id, held });
  }
  return {
    /** The request that has the field. */
    answering: held ? null : answering,
    /** The one that waits beside it. */
    held: held ? answering : null,
    take: () => setSeen({ id, held: false }),
  };
}
