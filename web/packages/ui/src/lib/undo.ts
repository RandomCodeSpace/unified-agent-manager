// The way back after a Settle or an Archive that asked nothing: in the row that was pressed (lib/rowLists.ts), or on the
// line above the message field (components/app/PageNotices.tsx).
import { Archive, CheckCheck } from 'lucide-react';
import { createElement, useCallback, useState } from 'react';
import { describeError, type ApiClient, type SessionSummary } from '../api';
import { usePage } from './page';
import type { UnsavedTarget } from './useUnsavedGuard';

export const STAGE = { settle: 'settled', archive: 'archived' } as const;
/** What stands in the place of the row, beside Undo. */
export const PUT_AWAY = {
  settle: { text: 'Settled', icon: createElement(CheckCheck) },
  archive: { text: 'Archived', icon: createElement(Archive) },
} as const;

/** A Settle or an Archive that asked nothing, the instance it was on, and the thread as it was before it. */
export interface PutAway {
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

/** The last thread put away without a row to say it in, while it stays put away and `api` is the instance it is on. */
export function useLastPutAway(api: ApiClient) {
  const [last, setLast] = useState<PutAway | null>(null);
  const stage = usePage((s) => last && s.sessions.find((thread) => thread.id === last.was.id)?.stage);
  if (last && (last.api !== api || stage !== STAGE[last.kind])) setLast(null);
  /** Another thread that was put away since then keeps its line. */
  const end = useCallback((away: PutAway) => setLast((now) => (now === away ? null : now)), []);
  return { last, show: setLast, end };
}
