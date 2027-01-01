import { useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, newRequestId, type PromptSettings, type SpecKitChoice } from '../../api';
import { askedAside } from '../../lib/aside';
import { kindOf } from '../../lib/attachments';
import { leaveFiles, namesOf } from '../../lib/draftFiles';
import { keepAside, keepEdit, keptAside, keptEdit } from '../../lib/editDraft';
import type { Editing } from '../../lib/ownQuestion';
import { asideWith } from '../../lib/quote';
import { ASIDE_COMMAND } from '../AskAside';
import {
  NO_DRAFT,
  copyDraft,
  hasFile,
  joinDrafts,
  keepDraft,
  keepOpen,
  sentOf,
  sentWith,
  takeBack,
  writeDraft,
  type Draft,
  type SentMessage,
} from '../../lib/drafts';
import type { Pending } from '../Attachments';
import { DRAFT_DELAY, storedUpload, type ComposerTask } from './shared';
import type { CommandResults } from './useCommandResults';
import type { ComposerAttachments } from './useComposerAttachments';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { AnswerPicks } from './usePicks';
import type { ComposerRequest } from './useRequest';

/** What the storage can keep of the box: its text, its `@` files, its finished uploads and the names of its other files. */
const draftOf = (
  { text, files, uploads }: { text: string; files: string[]; uploads: Pending[] },
  settings: PromptSettings | null,
  specKit: SpecKitChoice | null,
  sent: SentMessage | undefined,
  notStored = namesOf(uploads),
): Draft => ({
  text,
  files,
  ...(notStored.length && { notStored }),
  ...(settings ? { settings } : {}),
  ...(specKit && { specKit }),
  // A draft that waits keeps its own, whatever has the box.
  ...(sent?.text === text.trim() && { sentAs: sent.id, sentWith: sent.with }),
  attachments: uploads.flatMap((u) =>
    u.status === 'done' && u.id ? [{ id: u.id, name: u.name, size: u.size, kind: u.kind }] : [],
  ),
});

const NO_UPLOADS: Pending[] = [];

/** The side question in the text, with its command; '' when it has no words. */
const questionIn = (text: string) => (askedAside(text)?.trim() ? text : '');

/**
 * The Task's draft: what the storage keeps of it, and where it waits while something else has the box. A question is
 * answered from its own buffer: the draft (text, `@` files, uploads) is parked when the question arrives and comes
 * back when it resolves, however it resolves. The parked draft is what the storage keeps meanwhile. An answer left
 * unsent stays only where the draft was empty. Editing a past prompt parks the draft the same way; the edit's buffer
 * starts as that prompt. So does asking aside about a part of a reply; its buffer is done when it is empty.
 */
export function useKeptDraft({
  task: { session, newTask },
  box,
  attachments: { uploads, setUploads, restoreUploads, held },
  picks: { answeringId, keptText },
  waits,
  specKit,
  editing,
  settings: { promptSettings, setPromptSettings, selection },
  pickers,
  results,
  request: { busy, setBusy, setError, setNotice },
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  picks: AnswerPicks;
  /** The requests that wait, by their ID: one can give the box to another and get it back. */
  waits: readonly string[];
  specKit: SpecKitChoice | null;
  editing: Editing | null;
  settings: NextSettings;
  pickers: ComposerPickers;
  results: CommandResults;
  request: ComposerRequest;
}) {
  const api = useApi();
  const { storageKey, text, files, setFiles, sent } = box;
  const [parked, setParked] = useState<{ id: string; text: string; files: string[]; uploads: Pending[] } | null>(null);
  /** A side question that has the box while a draft waits, and its text when it got the box last. */
  const [aside, setAside] = useState<{ id: string; text: string } | null>(null);
  const asideDone = !!aside && parked?.id === aside.id && !(text.trim() || files.length || uploads.length);
  if (asideDone) setAside(null);
  const bufferOwner =
    answeringId ?? (editing ? `edit:${editing.userItemId}` : null) ?? (aside && !asideDone ? aside.id : null);
  const hasParkedDraft = !!(parked?.text || parked?.files.length || parked?.uploads.length);
  /** The images added to the answer of a request that waits while another one has the box; its text is in its picks. */
  const [images, setImages] = useState<Record<string, Pending[]>>({});
  const leaves = parked && parked.id !== bufferOwner && waits.includes(parked.id) ? parked.id : null;
  if (leaves && (images[leaves] ?? NO_UPLOADS) !== uploads) setImages({ ...images, [leaves]: uploads });
  if (bufferOwner && parked?.id !== bufferOwner) {
    setParked(parked ? { ...parked, id: bufferOwner } : { id: bufferOwner, text, files, uploads });
    // A side question that a question or an edit interrupts goes on after it.
    if (aside && parked?.id === aside.id) setAside({ ...aside, text });
    // A question's buffer comes back as the open question's text, if the storage kept one, and an edit's with the changes it was left with.
    const changed = !answeringId && editing ? keptEdit(session.id, editing.userItemId) : undefined;
    if (changed !== undefined) setNotice('Your changes from before are here again.');
    box.put(answeringId ? keptText : (changed ?? editing?.text ?? aside?.text ?? ''));
    setFiles([]);
    setUploads(
      answeringId || !editing
        ? restoreUploads(images[answeringId ?? ''] ?? NO_UPLOADS)
        : editing.attachments.flatMap((a) =>
            a.id
              ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
              : [],
          ),
    );
    box.setBrowsing(null);
    pickers.reopen();
  } else if (!bufferOwner && parked) {
    setParked(null);
    // An answer's failure is stale once the question is gone, answered elsewhere or withdrawn.
    if (!parked.id.startsWith('edit:')) setError(null);
    else setNotice(null);
    // Leaving an edit always takes its buffer away, and so does a request that still waits: the parked draft comes back as it was.
    if (parked.id.startsWith('edit:') || leaves || hasParkedDraft || !(text.trim() || files.length || uploads.length)) {
      box.put(parked.text);
      setFiles(parked.files);
      setUploads(restoreUploads(parked.uploads));
    }
  }

  // The changes of an edit last until it is sent: Escape, and a question that takes the box, only leave it.
  const edited = editing && bufferOwner === `edit:${editing.userItemId}` ? editing : null;
  useEffect(() => {
    if (edited) keepEdit(session.id, edited.userItemId, text.trim() && text !== edited.text ? text : null);
  }, [edited, session.id, text]);

  /** A side question that was left, by its form or with the thread: it can come back. */
  const [left, setLeft] = useState(() => keptAside(session.id));
  // One beside a draft is not in the storage of the draft.
  const asked = aside && bufferOwner === aside.id ? questionIn(text) : null;
  useEffect(() => {
    if (asked !== null) keepAside(session.id, asked || left);
  }, [asked, left, session.id]);

  // The draft follows the text, the picked files and the finished uploads once typing pauses;
  // leaving the Task writes it at once. An accepted send clears it (see useSend).
  const buffer = useMemo(() => ({ text, files, uploads }), [text, files, uploads]);
  const kept = useMemo(
    () => (parked ? { ...parked, uploads: restoreUploads(parked.uploads) } : buffer),
    [parked, buffer, restoreUploads],
  );
  const draftNow = useMemo(() => draftOf(kept, promptSettings, specKit, sent), [kept, promptSettings, specKit, sent]);
  /** `first` goes before what the composer has. */
  const putBefore = (first: Draft) => {
    const back = joinDrafts(first, { ...NO_DRAFT, text: kept.text, files: kept.files });
    const files = [
      ...first.attachments.filter((a) => !hasFile(kept.uploads, a.id)).map((a) => storedUpload(api, session.id, a)),
      ...kept.uploads,
    ];
    if (parked) return setParked({ ...parked, text: back.text, files: back.files, uploads: files });
    box.put(back.text);
    setFiles(back.files);
    setUploads(files);
  };
  const takeOther = useEffectEvent((other: Draft) => {
    putBefore(other);
    setNotice('What you wrote in another window is here too, before this text.');
  });
  const latestDraft = useRef(draftNow);
  const latestChips = useRef(kept.uploads);
  useImperativeHandle(
    newTask?.moveDraft,
    () => (to: string) => {
      const result = copyDraft(to, draftNow);
      // Closing the field clears this window's old draft only after the copy succeeded.
      if (result === 'copied') latestDraft.current = NO_DRAFT;
      return result;
    },
    [draftNow],
  );
  useEffect(() => {
    latestDraft.current = draftNow;
    latestChips.current = kept.uploads;
    const timer = window.setTimeout(() => {
      const other = keepDraft(storageKey, draftNow);
      if (other) takeOther(other);
    }, DRAFT_DELAY);
    return () => window.clearTimeout(timer);
  }, [draftNow, kept, storageKey]);
  useEffect(() => {
    // A page that goes away, by a reload for example, does not wait for the pause.
    const write = () => void keepDraft(storageKey, latestDraft.current);
    window.addEventListener('pagehide', write);
    // Another new Thread starts beside this one, so what is typed here has to be known.
    const close = keepOpen(storageKey, () => {
      const other = keepDraft(storageKey, latestDraft.current);
      if (!other) return;
      latestDraft.current = joinDrafts(other, latestDraft.current);
      takeOther(other);
    });
    return () => {
      window.removeEventListener('pagehide', write);
      write();
      close();
      leaveFiles(storageKey, { chips: latestChips.current, held });
    };
  }, [storageKey, held]);

  // A message sent from here before a switch away and back, and refused since: it goes before what was typed meanwhile.
  const takeSent = useEffectEvent((message: Draft, why: string) => {
    // With nothing beside it, it is the same message: the one that may have arrived, with its settings.
    if (!kept.text.trim() && !kept.files.length && !kept.uploads.length) {
      box.setSent(sentOf(message));
      if (message.settings) setPromptSettings(message.settings);
    }
    putBefore(message);
    setError(`Your last message was not sent: ${why}`);
  });
  useEffect(() => takeBack(storageKey, (message, why) => takeSent(message, why)), [storageKey]);

  /** Puts a side question in the box: beside a draft, which waits until the question is asked or taken out. */
  function putAside(question: string) {
    if (text.trim() || files.length || uploads.length) setAside({ id: `aside:${newRequestId()}`, text: question });
    else {
      box.placeCaret(question.length);
      box.put(question);
    }
  }

  /** Asks aside about `quote`, or also about it when a side question is in the box. */
  function askAside(quote: string) {
    if (!aside && askedAside(text) === undefined) return putAside(asideWith(ASIDE_COMMAND, '', quote));
    const next = asideWith(ASIDE_COMMAND, text, quote);
    box.placeCaret(next.length);
    box.put(next);
  }

  function keepLeft(question: string) {
    keepAside(session.id, question);
    setLeft(question);
  }

  /** Leaves the side question unasked. What was written of it can come back. */
  function leaveAside() {
    const question = questionIn(text);
    if (question) keepLeft(question);
    if (aside) setAside(null);
    else box.put('');
  }

  /** The question in the box was asked. It carries no files: those added beside it go with the draft, as they do without one. */
  function asideAsked() {
    keepAside(session.id, left);
    box.put('');
    if (!parked) return;
    setParked({ ...parked, uploads: [...parked.uploads, ...uploads] });
    setFiles([]);
    setUploads([]);
  }

  /** The draft is done: its text went, so leaving the Task writes nothing. */
  function clearLatest() {
    latestDraft.current = NO_DRAFT;
    latestChips.current = [];
    writeDraft(storageKey, latestDraft.current);
  }

  const queueOff = kept.uploads.some((u) => u.status === 'uploading')
    ? 'Wait for the upload to finish'
    : kept.uploads.some((u) => u.status !== 'done' || !u.id)
      ? 'Check the attachment after you answer'
      : '';

  /** A question can take the field before an upload finishes. Queue the files as they are now. */
  async function queueParked() {
    if (!parked || parked.id.startsWith('edit:') || busy || queueOff) return;
    const t = parked.text.trim();
    const attachments = kept.uploads.map((u) => u.id!);
    if (!t && !parked.files.length && !attachments.length) return;
    setBusy('queue');
    setError(null);
    setNotice(null);
    const id = box.requestFor(t, sentWith(parked.files, attachments, selection));
    try {
      const sub = await api.prompt(session.id, box.linked(t), id, 'queue', {
        ...(parked.files.length ? { files: parked.files } : {}),
        ...(attachments.length ? { attachments } : {}),
        settings: selection,
      });
      results.setOutcome(sub);
      if (sub.status !== 'uncertain') box.setSent(undefined);
      if (sub.status === 'accepted' || sub.status === 'queued')
        setParked((p) => p && { id: p.id, text: '', files: [], uploads: [] });
    } catch (e) {
      setError(`${describeError(e)}. Your draft is still kept.`);
    } finally {
      setBusy(null);
    }
  }

  return {
    parked,
    hasParkedDraft,
    draftNow,
    /** What a Send takes: the box, not the draft that waits for it. */
    sending: (as: SentMessage) => draftOf(buffer, promptSettings, specKit, as),
    clearLatest,
    queueOff,
    queueParked,
    askAside,
    asideAsked,
    leaveAside,
    left,
    putLeftBack: () => {
      putAside(left);
      keepLeft('');
    },
    dropLeft: () => keepLeft(''),
  };
}

export type KeptDraft = ReturnType<typeof useKeptDraft>;
