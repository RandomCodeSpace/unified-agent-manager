import { useEffect, useRef, useState, type RefObject } from 'react';
import { describeError } from '../../api';

/** The one request of the composer that runs now, and what the last one said. */
export function useRequest(textarea: RefObject<HTMLTextAreaElement | null>) {
  /** What runs, by the word a screen reader hears ("send", "stop"); null when nothing does. */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A warning, not a failure: the question was answered elsewhere or withdrawn after the note went. */
  const [notice, setNotice] = useState<string | null>(null);
  const refocus = useRef(false);
  const startedAt = useRef<Element | null>(null);
  /** The textarea is disabled while a request runs, which drops focus: the one that starts gives it back at its end. */
  function giveFocusBack(yes = true) {
    refocus.current = yes;
    startedAt.current = document.activeElement;
  }
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // Where the owner went meanwhile keeps it: another field, or a menu. An opening menu closes when its button, which
    // has the focus until the menu takes it, loses it.
    const active = document.activeElement;
    if (active && active !== document.body && active !== startedAt.current && !active.matches(':disabled')) return;
    // A secret has its own field in the text's place, which is hidden and not away.
    (document.getElementById('composer-secret') ?? textarea.current)?.focus();
  }, [busy, textarea]);

  async function action(label: string, op: () => Promise<unknown>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    try {
      await op();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }
  return { busy, setBusy, error, setError, notice, setNotice, giveFocusBack, action };
}

export type ComposerRequest = ReturnType<typeof useRequest>;
