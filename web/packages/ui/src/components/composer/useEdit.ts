import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  errorCode,
  newRequestId,
  type RewindMode,
  type RewindPreview,
  type SessionDetail,
} from '../../api';
import { keepEdit } from '../../lib/editDraft';
import type { Editing } from '../EditResend';
import { UNCERTAIN_REWIND, rewindOutcome, rewound } from '../Rewind';
import { BUDGET_REACHED, type ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { CommandResults } from './useCommandResults';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { ComposerRequest } from './useRequest';

/** The strip over an edit of a past prompt: what the rewind before it would do, and the choice of it. */
export function useEditPreview(session: SessionDetail, editing: Editing | null) {
  const api = useApi();
  // Read-only, and read again whenever it went stale.
  const [read, setRead] = useState<{ key: string; preview: RewindPreview | null; error: string }>({
    key: '',
    preview: null,
    error: '',
  });
  const [note, setNote] = useState<{ tone: 'warn' | 'error' | 'muted'; text: string } | null>(null);
  const [reads, setReads] = useState(0);
  const target = editing?.userItemId ?? '';
  // Every edit starts as Conversation only: files are restored only when the owner chose that for this prompt.
  const [choice, setChoice] = useState<{ target: string; mode: RewindMode }>({ target: '', mode: 'conversation' });
  // The choice lasts one edit: opening the same prompt again starts on Conversation only.
  if (choice.target && choice.target !== target) setChoice({ target: '', mode: 'conversation' });
  const key = `${target}:${reads}`;
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    api.rewindPreview(session.id, target, controller.signal).then(
      (preview) => {
        if (controller.signal.aborted) return;
        setRead({ key, preview, error: '' });
        if (!preview.files_available) setChoice({ target, mode: 'conversation' });
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setRead({ key, preview: null, error: Array.from(describeError(e).slice(0, 512)).join('') });
      },
    );
    return () => controller.abort();
  }, [api, session.id, target, key]);
  if (!target && note) setNote(null);
  const shown = read.key === key ? read : { preview: null, error: '' };
  return {
    editing,
    preview: shown.preview,
    error: shown.error,
    mode: choice.target === target ? choice.mode : ('conversation' as RewindMode),
    setMode: (mode: RewindMode) => setChoice({ target, mode }),
    note,
    setNote,
    readAgain: () => setReads((n) => n + 1),
  };
}

export type ComposerEdit = ReturnType<typeof useEditPreview>;

/** Edit and resend: one confirmed rewind, then the edit as one ordinary send. The edit stays here unless it was sent. */
export function useSendEdited({
  task: { session },
  edit: { editing, preview, mode, setNote, readAgain },
  box: { text, files },
  attachments: { attachmentIds, extras },
  settings: { selection, setPromptSettings },
  request: { setBusy, setError, giveFocusBack },
  results,
  refuseAtBudget,
  clearBuffer,
}: {
  task: ComposerTask;
  edit: ComposerEdit;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  settings: NextSettings;
  request: ComposerRequest;
  results: CommandResults;
  refuseAtBudget: () => void;
  clearBuffer: () => void;
}) {
  const api = useApi();
  // rewound: the rewind landed and this prompt was surely not sent, so a changed edit keeps the rewind and gets a new prompt ID.
  const pending = useRef<{
    key: string;
    rewindKey: string;
    rewind: string;
    prompt: string;
    rewound?: boolean;
  } | null>(null);
  return async function sendEdited(cannotSubmit: boolean) {
    if (!editing || !preview || cannotSubmit) return;
    const t = text.trim();
    const rewindKey = JSON.stringify([editing.userItemId, mode, preview.token]);
    const key = JSON.stringify([rewindKey, t, files, attachmentIds, selection]);
    let ids = pending.current;
    if (ids?.key !== key)
      ids = pending.current =
        ids?.rewound && ids.rewindKey === rewindKey
          ? { ...ids, key, prompt: newRequestId(), rewound: false }
          : { key, rewindKey, rewind: newRequestId(), prompt: newRequestId() };
    giveFocusBack();
    setBusy('send');
    setError(null);
    setNote(null);
    try {
      const r = await api.resend(session.id, {
        rewind: { user_item_id: editing.userItemId, mode, token: preview.token, request_id: ids.rewind },
        prompt: { text: t, request_id: ids.prompt, ...extras, settings: selection },
      });
      if (r.submission) results.setOutcome(r.submission);
      if (r.submission?.status === 'accepted' || r.submission?.status === 'queued') {
        pending.current = null;
        keepEdit(session.id, editing.userItemId, null);
        clearBuffer();
        setPromptSettings(null);
        editing.onDone();
        return;
      }
      if (rewound(r.rewind) && (!r.submission || r.submission.status === 'rejected'))
        pending.current = { ...ids, rewound: true };
      if (r.rewind.state === 'uncertain' || r.rewind.state === 'pending')
        setNote({ tone: 'warn', text: `${UNCERTAIN_REWIND} Your edited prompt was not sent.` });
      else if (r.submission)
        setNote({
          tone: 'error',
          text: 'The conversation was rewound, but your edited prompt was not accepted. It is still here; nothing is resent automatically.',
        });
      else
        setNote({
          tone: r.send_error ? 'error' : 'muted',
          text: `${rewindOutcome(r.rewind)} Your edited prompt was not sent${r.send_error ? `: ${r.send_error}` : '.'}`,
        });
    } catch (e) {
      if (errorCode(e) === 'rewind_stale') {
        pending.current = null;
        readAgain();
        setError('The conversation or its files changed. Check the strip, then send again.');
        return;
      }
      if (errorCode(e) === BUDGET_REACHED) {
        refuseAtBudget();
        return;
      }
      setError(
        `${describeError(e)}. Nothing will be retried automatically. Sending this edit again uses the same requests (${ids.rewind.slice(0, 8)}).`,
      );
    } finally {
      setBusy(null);
    }
  };
}
