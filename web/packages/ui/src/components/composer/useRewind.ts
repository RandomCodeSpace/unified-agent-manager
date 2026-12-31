import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  errorCode,
  newRequestId,
  type RewindMode,
  type RewindPreview,
  type RewindReceipt,
  type SessionDetail,
} from '../../api';
import type { OwnQuestion } from '../../lib/ownQuestion';
import { REWIND_STALE, rewound } from '../Rewind';
import type { ComposerRequest } from './useRequest';

/** Files go back by themselves only with a rewind: for an edit the owner chooses it for this one prompt. */
const START: Record<OwnQuestion['kind'], RewindMode> = {
  rewind: 'conversation-and-files',
  edit: 'conversation',
  branch: 'conversation',
};

/** What a rewind to before the chosen message would take away, for Rewind and for Edit, and the choice of it. Read-only. */
export function useRewindRead(session: SessionDetail, own: OwnQuestion | null) {
  const api = useApi();
  const asked = own?.kind === 'branch' ? null : own;
  // Each opening is one question: the same message again starts as the first time.
  const [choice, setChoice] = useState<{ of: OwnQuestion | null; mode: RewindMode }>({
    of: null,
    mode: 'conversation',
  });
  if (choice.of !== asked) setChoice({ of: asked, mode: START[asked?.kind ?? 'edit'] });
  // Read again whenever it went stale.
  const [reads, setReads] = useState(0);
  const target = asked?.userItemId ?? '';
  const key = `${asked?.kind}:${target}:${reads}`;
  const [read, setRead] = useState<{ key: string; preview: RewindPreview | null; error: string; requestId: string }>({
    key: '',
    preview: null,
    error: '',
    requestId: '',
  });
  const [note, setNote] = useState<{ tone: 'warn' | 'error' | 'muted'; text: string } | null>(null);
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    api.rewindPreview(session.id, target, controller.signal).then(
      (preview) => {
        if (controller.signal.aborted) return;
        setRead({ key, preview, error: '', requestId: newRequestId() });
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setRead({
            key,
            preview: null,
            error: Array.from(describeError(e).slice(0, 512)).join(''),
            requestId: '',
          });
      },
    );
    return () => controller.abort();
  }, [api, session.id, target, key]);
  if (!target && note) setNote(null);
  const shown = read.key === key ? read : null;
  const preview = shown?.preview ?? null;
  return {
    preview,
    error: shown?.error ?? '',
    /** Names one confirmation of this preview. */
    requestId: shown?.requestId ?? '',
    mode: preview?.files_available === false ? 'conversation' : choice.mode,
    setMode: (mode: RewindMode) => setChoice({ of: asked, mode }),
    note,
    setNote,
    readAgain: () => setReads((n) => n + 1),
  };
}

export type RewindRead = ReturnType<typeof useRewindRead>;

/** Rewind: one confirmed preview, sent once. What came of it stays above the message field until the owner takes it away. */
export function useRewind({
  session,
  own,
  read: { preview, requestId, mode, readAgain },
  request: { busy, setBusy, setError },
}: {
  session: SessionDetail;
  own: OwnQuestion | null;
  read: RewindRead;
  request: ComposerRequest;
}) {
  const api = useApi();
  const [receipt, setReceipt] = useState<RewindReceipt | null>(null);
  if (own && receipt) setReceipt(null);
  async function confirm() {
    if (own?.kind !== 'rewind' || !preview || busy) return;
    setBusy('rewind');
    setError(null);
    try {
      const result = await api.rewind(session.id, {
        user_item_id: own.userItemId,
        mode,
        token: preview.token,
        request_id: requestId,
      });
      own.done(rewound(result));
      setReceipt(result);
    } catch (e) {
      const stale = errorCode(e) === 'rewind_stale';
      setError(stale ? REWIND_STALE : describeError(e));
      if (stale) readAgain();
    } finally {
      setBusy(null);
    }
  }
  return { receipt, dismiss: () => setReceipt(null), confirm };
}

export type ComposerRewind = ReturnType<typeof useRewind>;
