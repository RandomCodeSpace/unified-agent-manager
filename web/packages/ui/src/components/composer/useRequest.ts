import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { describeError } from '../../api';

/** A click this soon after one that sent something, and this near to it, is its second click: another button came under it. */
const SECOND_CLICK_MS = 1000;
const SECOND_CLICK_PX = 24;

/**
 * Puts the focus where the owner goes on: the text field, or the first field of a form that stands in its place, or else
 * the form itself, where no key answers anything.
 */
export function focusField(form: HTMLFormElement | null) {
  if (!form) return;
  const first =
    'hide' in form.dataset
      ? form.querySelector<HTMLInputElement>('[data-request] :is(input, textarea, select):not(:disabled)')
      : form.querySelector<HTMLElement>('#composer-text');
  const chosen =
    first instanceof HTMLInputElement && first.type === 'radio'
      ? form.querySelector<HTMLElement>(`input[type=radio][name="${CSS.escape(first.name)}"]:checked`)
      : null;
  (chosen ?? first ?? form).focus({ preventScroll: true });
}

/** The one request of the composer that runs now, and what the last one said. */
export function useRequest(form: RefObject<HTMLFormElement | null>) {
  /** What runs, by the word a screen reader hears ("send", "stop"); null when nothing does. */
  const [busy, setLabel] = useState<string | null>(null);
  /** When the last request but a stop began. */
  const actedAt = useRef(-Infinity);
  const setBusy = useCallback((label: string | null) => {
    if (label && label !== 'stop') actedAt.current = performance.now();
    setLabel(label);
  }, []);
  /** The last two clicks in the composer. */
  const clicks = useRef<{ x: number; y: number }[]>([]);
  const onClickCapture = useCallback((e: MouseEvent) => {
    // The keyboard and a screen reader press a button, not a place.
    if (e.detail && (e.clientX || e.clientY))
      clicks.current = [...clicks.current.slice(-1), { x: e.clientX, y: e.clientY }];
    else clicks.current = [];
  }, []);
  /** Whether the click that runs now is the second one of the click that sent the last request. */
  const isSecondClick = useCallback(() => {
    const [first, second] = clicks.current;
    return (
      !!second &&
      performance.now() - actedAt.current < SECOND_CLICK_MS &&
      Math.hypot(second.x - first.x, second.y - first.y) < SECOND_CLICK_PX
    );
  }, []);
  const [error, setError] = useState<string | null>(null);
  /** A warning, not a failure: the question was answered elsewhere or withdrawn after the note went. */
  const [notice, setNotice] = useState<string | null>(null);
  const refocus = useRef(false);
  const startedAt = useRef<Element | null>(null);
  /** The fields are off while a request runs, which drops focus: the one that starts gives it back at its end. */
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
    // Nodaic gives the whole form the focus of a button that went with its request.
    const left = active === document.body || active === form.current || active === startedAt.current;
    if (active && !left && !active.matches(':disabled')) return;
    focusField(form.current);
  }, [busy, form]);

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
  return { busy, setBusy, onClickCapture, isSecondClick, error, setError, notice, setNotice, giveFocusBack, action };
}

export type ComposerRequest = ReturnType<typeof useRequest>;
