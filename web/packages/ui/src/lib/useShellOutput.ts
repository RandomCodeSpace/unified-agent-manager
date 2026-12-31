import { useEffect, useRef, useState } from 'react';
import { BACKGROUND_OUTPUT_LATEST, describeError, isStatus } from '../api';
import { useApi } from '../ApiContext';

/** How often a running shell is read again once its output is caught up. */
const FOLLOW_MS = 2000;

export interface ShellOutput {
  text: string;
  /**
   * `more` has output that waits after what was read, `following` reads what a running shell prints next, `done` has all
   * of it, `cut` is not kept any more after what was read, and `unreadable` was never kept.
   */
  state: 'reading' | 'more' | 'following' | 'done' | 'unreadable' | 'cut' | 'failed';
  error: string;
  /** Output between the start and what shows was left out. */
  skipped: boolean;
}

/**
 * What a background shell printed, in chunks of 8 KB at most. A long one shows its end first, as the end says how it is;
 * then it is read every two seconds while the shell runs, this shows and the page is visible. `fromStart` reads it from
 * the first line instead, a chunk with each `next`.
 */
export function useShellOutput(sessionId: string, taskId: string) {
  const api = useApi();
  // shortcut: everything read stays in one text; cut it if multi-megabyte logs become common.
  const [out, setOut] = useState<ShellOutput>({ text: '', state: 'reading', error: '', skipped: false });
  /** Counted up to read the next chunk. */
  const [reads, setReads] = useState(0);
  const cursor = useRef('');
  /** Whether the next read skips to the newest chunk; it stays so for another try until one succeeds. */
  const jumping = useRef(false);
  /** The reader wants it from its first line, so the end does not come by itself. */
  const whole = useRef(false);
  /** The read that was answered last, and whether the shell can print more. */
  const answered = useRef({ read: '', runs: false });

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = [sessionId, taskId, reads].join(' ');
    const answer = (runs: boolean) => (answered.current = { read, runs });
    const follow = () => {
      if (document.hidden) timer = setTimeout(follow, FOLLOW_MS);
      else setReads((n) => n + 1);
    };
    // Back from behind something else, only what a running shell printed meanwhile is asked for.
    if (answered.current.read === read) {
      if (answered.current.runs) timer = setTimeout(follow);
      return () => clearTimeout(timer);
    }
    const jump = jumping.current;
    api.backgroundOutput(sessionId, taskId, (jump ? BACKGROUND_OUTPUT_LATEST : '') + cursor.current).then(
      (got) => {
        if (!live) return;
        const first = !cursor.current;
        cursor.current = got.cursor;
        answer(!got.done && !got.more);
        jumping.current = false;
        setOut((was) => ({
          text: jump ? got.text : was.text + got.text,
          state: got.done ? 'done' : got.more ? 'more' : 'following',
          error: '',
          skipped: was.skipped || jump,
        }));
        if (got.more && first && !whole.current) {
          // Longer than one chunk: its end is what the reader came for.
          jumping.current = true;
          setReads((n) => n + 1);
        } else if (!got.done && !got.more) timer = setTimeout(follow, FOLLOW_MS);
      },
      (e: unknown) => {
        if (!live) return;
        answer(false);
        const gone = isStatus(e, 404);
        setOut((was) => ({
          ...was,
          state: gone ? (cursor.current ? 'cut' : 'unreadable') : 'failed',
          error: describeError(e),
        }));
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, sessionId, taskId, reads]);

  const next = (jump = jumping.current) => {
    jumping.current = jump;
    setOut((was) => ({ ...was, state: 'reading' }));
    setReads((n) => n + 1);
  };
  return {
    out,
    next,
    fromStart: () => {
      whole.current = true;
      cursor.current = '';
      jumping.current = false;
      setOut({ text: '', state: 'reading', error: '', skipped: false });
      setReads((n) => n + 1);
    },
  };
}
