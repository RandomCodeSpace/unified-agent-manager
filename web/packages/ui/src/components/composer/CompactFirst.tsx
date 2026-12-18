import { useEffect, useState } from 'react';

/**
 * Whether the time `at` has come. It turns true when it does, with no reload: a Thread's prompt cache can
 * expire while its composer is open.
 */
export function usePassed(at: string | undefined): boolean {
  const [passed, setPassed] = useState<string>();
  useEffect(() => {
    const wait = at ? Date.parse(at) - Date.now() : NaN;
    // A timer holds less than 2^31 ms; a time that far away, or none, never comes here.
    if (!(wait < 2 ** 31)) return;
    const timer = window.setTimeout(() => setPassed(at), Math.max(wait, 0));
    return () => window.clearTimeout(timer);
  }, [at]);
  return !!at && passed === at;
}
