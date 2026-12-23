import { useCallback, useEffect, useState } from 'react';
import { describeError, taskName, type ApiClient, type SessionSummary } from '../api';
import { Dot } from './common/status';
import type { UnsavedTarget } from '../lib/useUnsavedGuard';
import { Button } from './ui/button';

/** How long the line stays, as the Regenerate title toast it stands beside. */
const SHOWN_MS = 5000;
const WORD = { settle: 'Settled', archive: 'Archived' } as const;
const STAGE = { settle: 'settled', archive: 'archived' } as const;

/** A Settle or an Archive that asked nothing, the instance it was on, and the thread as it was before it. */
interface PutAway {
  api: ApiClient;
  kind: UnsavedTarget['kind'];
  was: SessionSummary;
}

/**
 * The thread back where it was: Unarchive and Reopen make it active and unpinned, so it is settled or pinned again.
 * Where that fails the thread is back all the same, as `back` has it, and `missed` says what it lacks.
 */
export async function bringBack({ api, kind, was }: PutAway): Promise<{ back: SessionSummary; missed?: string }> {
  const back = await api.stage(was.id, kind === 'archive' ? 'unarchive' : 'reopen');
  const settled = was.stage === 'settled';
  if (!settled && !was.pinned) return { back };
  try {
    return { back: await (settled ? api.stage(was.id, 'settle', { force: true }) : api.stage(was.id, 'pin')) };
  } catch (e) {
    const missed = settled ? ' and active. It was not settled again' : '. It was not pinned again';
    return { back, missed: `The thread is back${missed}: ${describeError(e)}` };
  }
}

/** What the line is about: the last thread put away, while it stays put away and `api` is the instance it is on. */
export function useUndoLine(api: ApiClient, sessions: readonly SessionSummary[]) {
  const [last, setLast] = useState<PutAway | null>(null);
  if (last && (last.api !== api || sessions.find((s) => s.id === last.was.id)?.stage !== STAGE[last.kind]))
    setLast(null);
  const show = useCallback((kind: PutAway['kind'], was: SessionSummary) => setLast({ api, kind, was }), [api]);
  const close = useCallback(() => setLast(null), []);
  return { last, show, close };
}

/**
 * "Archived · Undo", in place of a question, for 5 seconds. It waits while the pointer or the focus is on it, while
 * `covered` (the drawer or the sidebar over it), and while the thread comes back (`busy`): it goes once the thread is
 * back, and stays for another try when that failed. A screen reader hears it, and what brings the thread back.
 */
export function UndoLine({
  last,
  ...rest
}: Readonly<{
  last: PutAway | null;
  covered: boolean;
  busy: boolean;
  onClose: () => void;
  onUndo: (last: PutAway) => void;
}>) {
  return (
    <>
      <output data-undo-said="" className="sr-only">
        {last && `${WORD[last.kind]}: ${taskName(last.was) || 'New thread'}. Undo is at the top of the page.`}
      </output>
      {last && <Line key={`${last.kind}:${last.was.id}`} last={last} {...rest} />}
    </>
  );
}

function Line({
  last,
  covered,
  busy,
  onClose,
  onUndo,
}: Readonly<{
  last: PutAway;
  covered: boolean;
  busy: boolean;
  onClose: () => void;
  onUndo: (last: PutAway) => void;
}>) {
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const waits = over || focused || covered || busy;
  useEffect(() => {
    if (waits) return;
    const timer = window.setTimeout(onClose, SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [waits, onClose, last]);
  return (
    <div
      role="group"
      aria-label="Undo"
      title={taskName(last.was) || 'New thread'}
      className="flex min-w-0 items-center gap-2 rounded-full bg-raised px-3 py-1 text-caption text-body shadow-float animate-fade-in"
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <Dot tone="muted" />
      <span>{WORD[last.kind]}</span>
      <span aria-hidden="true" className="text-faint">
        ·
      </span>
      <Button
        variant="link"
        disabled={busy}
        onClick={(e) => {
          // The line goes with the thread's return: the focus stays in the pane.
          e.currentTarget.closest('main')?.focus({ preventScroll: true });
          onUndo(last);
        }}
      >
        Undo
      </Button>
    </div>
  );
}
