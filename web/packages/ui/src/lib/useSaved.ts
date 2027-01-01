// A value that is saved as soon as it changes, without a button for it: what was there before comes back with Undo, and
// what the service refuses stays with its reason, also while its page is not on the screen.
import type { Answer } from '@nodaic/ui';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { describeError, isStatus } from '../api';

/** A short save says nothing until it is done. */
const QUIET_MS = 500;

interface Change<T> {
  value: T;
  /** There is an Undo. It puts back what the service had before, unless `value` names another one. */
  back?: { value?: T };
  /** The words in the place of "Saved". */
  said?: string;
}

export function useSaved<T>({
  saved,
  save,
  clean = (value) => value,
  wrong,
  onLost,
  onOpen,
}: {
  /** The value of the service. */
  saved: T;
  save: (value: T) => Promise<unknown>;
  /** The value as it is saved, for example without the spaces around it. */
  clean?: (value: T) => T;
  /** Why a value cannot be saved, or nothing. */
  wrong?: (value: T) => string | false;
  /** The value was refused after its page went away. */
  onLost: (reason: string) => void;
  /** Something is not saved, or all is. Called at the change, as a page that is hidden runs no effects. */
  onOpen?: (open: boolean) => void;
}) {
  // What is not saved yet, or was refused.
  const [draft, setDraft] = useState<{ value: T } | null>(null);
  const [answer, setAnswer] = useState<{ is: Answer; at: number } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const running = useRef(false);
  /** The last change that came while another one was on its way. */
  const next = useRef<Change<T> | null>(null);
  const shown = useRef(true);
  const latest = useRef(saved);
  useEffect(() => {
    latest.current = saved;
  });
  /** What was sent last: a value that was refused is not sent again before it changes. */
  const sent = useRef<{ value: T } | null>(null);

  const hold = (next: { value: T } | null) => {
    setDraft(next);
    onOpen?.(next !== null);
  };
  const say = (is: Answer) => setAnswer({ is, at: performance.now() });
  const refuse = (reason: string, onRetry?: () => void) => {
    setInvalid(!onRetry);
    say({ kind: 'refused', text: `Not saved: ${reason}`, onRetry });
    if (!shown.current) onLost(reason);
  };
  /** `has`: what the service has as this goes out, also when `saved` does not say it yet. */
  const send = async (change: Change<T>, has = latest.current) => {
    const { value, back, said } = change;
    /** Nothing was written after it, so its answer is that of the value on the screen. */
    const newest = () => sent.current === change;
    running.current = true;
    const slow = window.setTimeout(() => newest() && say({ kind: 'saving' }), QUIET_MS);
    let now = has;
    try {
      await save(value);
      now = value;
      if (newest()) {
        hold(null);
        const before = back && 'value' in back ? back.value! : has;
        say({ kind: 'saved', text: said, onUndo: back && (() => put({ value: before, said: 'Undone' })) });
      }
    } catch (e) {
      // A wrong value has to be corrected; anything else can be tried again.
      const again = !isStatus(e, 400) && !isStatus(e, 422);
      if (newest()) refuse(describeError(e), again ? () => put(change) : undefined);
    } finally {
      window.clearTimeout(slow);
      running.current = false;
    }
    const then = next.current;
    next.current = null;
    if (then) await send(then, now);
  };
  /** Saves a value at once. */
  function put(change: Change<T>) {
    sent.current = change;
    hold({ value: change.value });
    setInvalid(false);
    if (running.current) next.current = change;
    else void send(change);
  }
  /** Saves what is written. */
  const commit = () => {
    if (!draft) return;
    const value = clean(draft.value);
    if (sent.current && clean(sent.current.value) === value) return;
    // While another value is on its way, the service does not have `saved` for long: this one goes after it.
    const same = value === saved;
    if (same && !running.current) return hold(null);
    const reason = wrong?.(value);
    if (reason) return refuse(reason);
    put({ value, back: same ? undefined : {} });
  };
  const leave = useEffectEvent(commit);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      leave();
    };
  }, []);
  return {
    value: draft ? draft.value : saved,
    invalid,
    answer: answer?.is ?? null,
    /** When the answer came, for the newest one of two values in one row. */
    answeredAt: answer?.at ?? 0,
    write: (value: T) => {
      sent.current = null;
      hold({ value });
      setAnswer(null);
      setInvalid(false);
    },
    commit,
    put,
    refuse,
  };
}

export type Saved<T> = ReturnType<typeof useSaved<T>>;
