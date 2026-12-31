import { useState } from 'react';
import type { Asking } from './shared';

/** Whether the owner writes in the message field now. */
const writes = (text: string) => !!text.trim() && document.activeElement?.id === 'composer-text';

/**
 * A request takes the message field for its answer. One that comes while the owner writes there waits: else the rest of
 * the sentence would land in the answer, and Enter would send it to the agent. It takes the field when the owner goes to
 * it (`take`), or once the field is empty. `answers`: the text in the field is an answer on its way to the request before.
 */
export function useHeldRequest(asking: Asking | null, text: string, answers: boolean) {
  const id = asking?.interaction.id ?? null;
  const [seen, setSeen] = useState<{ id: string | null; held: boolean }>({ id: null, held: false });
  let { held } = seen;
  if (seen.id !== id) {
    held = !!id && !answers && writes(text);
    setSeen({ id, held });
  } else if (held && !text.trim()) {
    held = false;
    setSeen({ id, held });
  }
  return {
    /** The request that has the field. */
    asking: held ? null : asking,
    /** The one that waits beside it. */
    held: held ? asking : null,
    take: () => setSeen({ id, held: false }),
  };
}
