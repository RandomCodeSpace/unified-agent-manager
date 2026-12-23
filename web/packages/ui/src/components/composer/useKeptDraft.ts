import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, newRequestId } from '../../api';
import { kindOf } from '../../lib/attachments';
import { NO_DRAFT, joinDrafts, takeBack, writeDraft, type Draft } from '../../lib/drafts';
import type { Pending } from '../Attachments';
import type { Editing } from '../EditResend';
import { DRAFT_DELAY, storedUpload, type ComposerTask } from './shared';
import type { CommandResults } from './useCommandResults';
import type { ComposerAttachments } from './useComposerAttachments';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { AnswerPicks } from './usePicks';
import type { ComposerRequest } from './useRequest';

/**
 * The Task's draft: what the storage keeps of it, and where it waits while something else has the box. A question is
 * answered from its own buffer: the draft (text, `@` files, uploads) is parked when the question arrives and comes
 * back when it resolves, however it resolves. The parked draft is what the storage keeps meanwhile. An answer left
 * unsent stays only where the draft was empty. Editing a past prompt parks the draft the same way; the edit's buffer
 * starts as that prompt.
 */
export function useKeptDraft({
  task: { session },
  box,
  attachments: { uploads, setUploads, restoreUploads },
  picks: { answeringId, keptText },
  editing,
  settings: { promptSettings, selection },
  pickers,
  results,
  request: { busy, setBusy, setError, setNotice },
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  picks: AnswerPicks;
  editing: Editing | null;
  settings: NextSettings;
  pickers: ComposerPickers;
  results: CommandResults;
  request: ComposerRequest;
}) {
  const api = useApi();
  const { storageKey, text, files, setFiles } = box;
  const [parked, setParked] = useState<{ id: string; text: string; files: string[]; uploads: Pending[] } | null>(null);
  const bufferOwner = answeringId ?? (editing ? `edit:${editing.userItemId}` : null);
  const hasParkedDraft = !!(parked?.text || parked?.files.length || parked?.uploads.length);
  if (bufferOwner && parked?.id !== bufferOwner) {
    setParked(parked ? { ...parked, id: bufferOwner } : { id: bufferOwner, text, files, uploads });
    // A question's buffer comes back as the open question's text, if the storage kept one.
    box.put(answeringId ? keptText : (editing?.text ?? ''));
    setFiles([]);
    setUploads(
      answeringId || !editing
        ? []
        : editing.attachments.flatMap((a) =>
            a.id
              ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
              : [],
          ),
    );
    box.setBrowsing(null);
    pickers.setDismissed(null);
  } else if (!bufferOwner && parked) {
    setParked(null);
    // An answer's failure is stale once the question is gone, answered elsewhere or withdrawn.
    if (!parked.id.startsWith('edit:')) setError(null);
    // Leaving an edit always discards its buffer: the parked draft comes back as it was.
    if (parked.id.startsWith('edit:') || hasParkedDraft || !(text.trim() || files.length || uploads.length)) {
      box.put(parked.text);
      setFiles(parked.files);
      setUploads(restoreUploads(parked.uploads));
    }
  }

  // The draft follows the text, the picked files and the finished uploads once typing pauses;
  // leaving the Task writes it at once. An accepted send clears it (see useSend).
  const buffer = useMemo(() => ({ text, files, uploads }), [text, files, uploads]);
  const kept = parked ?? buffer;
  const draftNow = useMemo<Draft>(
    () => ({
      text: kept.text,
      files: kept.files,
      ...(promptSettings ? { settings: promptSettings } : {}),
      attachments: kept.uploads.flatMap((u) =>
        u.status === 'done' && u.id ? [{ id: u.id, name: u.name, size: u.size, kind: u.kind }] : [],
      ),
    }),
    [kept, promptSettings],
  );
  const latestDraft = useRef(draftNow);
  useEffect(() => {
    latestDraft.current = draftNow;
    const timer = window.setTimeout(() => writeDraft(storageKey, draftNow), DRAFT_DELAY);
    return () => window.clearTimeout(timer);
  }, [draftNow, storageKey]);
  useEffect(() => () => writeDraft(storageKey, latestDraft.current), [storageKey]);

  // A message sent from here before a switch away and back, and refused since: it goes before what was typed meanwhile.
  const takeSent = useEffectEvent((sent: Draft, why: string) => {
    const back = joinDrafts(sent, { ...NO_DRAFT, text: kept.text, files: kept.files });
    const files = [...sent.attachments.map((a) => storedUpload(api, session.id, a)), ...kept.uploads];
    if (parked) setParked({ ...parked, text: back.text, files: back.files, uploads: files });
    else {
      box.put(back.text);
      setFiles(back.files);
      setUploads(files);
    }
    setError(`Your last message was not sent: ${why}`);
  });
  useEffect(() => takeBack(storageKey, (sent, why) => takeSent(sent, why)), [storageKey]);

  /** The draft is done: its text went, so leaving the Task writes nothing. */
  function clearLatest() {
    latestDraft.current = NO_DRAFT;
    writeDraft(storageKey, latestDraft.current);
  }

  /**
   * Queues the draft a question parked, as it is (its text, `@` files and finished uploads, with the composer's
   * settings): it goes when the turn ends, and the composer comes back empty once the question resolves.
   */
  async function queueParked() {
    if (!parked || parked.id.startsWith('edit:') || busy) return;
    const t = parked.text.trim();
    const attachments = parked.uploads.flatMap((u) => (u.status === 'done' && u.id ? [u.id] : []));
    if (!t && !parked.files.length && !attachments.length) return;
    setBusy('queue');
    setError(null);
    setNotice(null);
    try {
      const sub = await api.prompt(session.id, t, newRequestId(), 'queue', {
        ...(parked.files.length ? { files: parked.files } : {}),
        ...(attachments.length ? { attachments } : {}),
        settings: selection,
      });
      results.setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'queued')
        setParked((p) => p && { id: p.id, text: '', files: [], uploads: [] });
    } catch (e) {
      setError(`${describeError(e)}. Your draft is still kept.`);
    } finally {
      setBusy(null);
    }
  }

  return { parked, hasParkedDraft, draftNow, clearLatest, queueParked };
}

export type KeptDraft = ReturnType<typeof useKeptDraft>;
