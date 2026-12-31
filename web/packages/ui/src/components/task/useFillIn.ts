import { useCallback, useState } from 'react';
import { useLeave } from '../../lib/visit';
import type { Fill } from '../Composer';

/**
 * Words that something on the page puts into the message field, for example the start of a reply after a Deny ("Tell the
 * agent why"). `n` tells one press from the next.
 */
export function useFillIn() {
  const [fill, setFill] = useState<Fill | undefined>();
  const explain = useCallback(
    (text: string, how?: Fill['how']) => setFill((f) => ({ text, how, n: (f?.n ?? 0) + 1 })),
    [],
  );
  useLeave(() => fill && setFill(undefined));
  return { fill, explain };
}
