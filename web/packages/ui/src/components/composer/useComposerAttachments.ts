import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type DragEvent,
  type SetStateAction,
} from 'react';
import { useApi } from '../../ApiContext';
import { describeError, isStatus, newRequestId } from '../../api';
import { LIMITS, checkUpload, fileKind, kindOf, mediaNote, mediaRefusal, type Kind } from '../../lib/attachments';
import { changeChip, filesAway, openingChips, showFiles } from '../../lib/draftFiles';
import { NO_DRAFT } from '../../lib/drafts';
import { imageWork, smallerImage } from '../../lib/smallerImage';
import { type Pending } from '../Attachments';
import { ANSWER_FIRST, IMAGES_ONLY, hasFiles, sentence, storedUpload, type ComposerTask } from './shared';
import { type MessageBoxState } from './useMessageBox';
import { type NextSettings } from './useNextSettings';
import { useStableHandlers } from './stable';

/** The files that go with the message: added by the button, a drop or a paste, uploaded, and refused with a reason. */
export function useComposerAttachments({
  task: { session, newTask, answering, shut },
  box,
  settings: { selectedModel, modelLabel, selection },
  setNotice,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  settings: NextSettings;
  setNotice: Dispatch<SetStateAction<string | null>>;
}) {
  const { storageKey, draft, files } = box;
  const answerFirst = answering?.kind === 'plan' ? 'Review the plan first.' : ANSWER_FIRST;
  // A question whose provider takes images lets its answer carry them; any other answer carries no files. A form
  // of several questions takes none: an image would answer no one question.
  const answerImages =
    answering?.kind === 'question' && answering.questions.length === 1 ? answering.questions[0].images : undefined;
  const api = useApi();
  const fileInput = useRef<HTMLInputElement>(null);
  // Finished uploads come back from the draft as done chips, an image with its stored copy; other files as the page kept
  // them while this Thread was not on screen.
  const [before] = useState(() => filesAway(storageKey));
  const [uploads, setUploads] = useState<Pending[]>(() =>
    openingChips(draft ?? NO_DRAFT, before, (a) => storedUpload(api, session.id, a)),
  );
  // The service drops an upload left unsent for a day, so a draft's chip may be gone when Send names it.
  const [restored] = useState(() => new Set((draft?.attachments ?? []).map((a) => a.id)));
  const [dragging, setDragging] = useState(0);
  const media = selectedModel?.media;
  const gateNote = mediaNote(media, modelLabel);
  const activeKinds = uploads.filter((u) => u.status !== 'error').map((u) => u.kind);
  // What happens to a file goes to its chip wherever that is by then: this composer can have closed (lib/draftFiles).
  const patch = (key: string, p: Partial<Pending>) => changeChip(storageKey, key, (x) => ({ ...x, ...p }));
  // How each upload ended, by chip key: a chip parked while it uploaded (a question or Edit took the composer) comes back finished.
  const [settled, setSettled] = useState<ReadonlyMap<string, (x: Pending) => Pending>>(() => new Map());
  const settle = (key: string, end: (x: Pending) => Pending) => changeChip(storageKey, key, end, true);
  /** Parked chips as their uploads ended meanwhile; one still running is patched live once it is back. */
  const restoreUploads = useCallback(
    (list: Pending[]) => list.map((x) => (x.status === 'uploading' ? (settled.get(x.key)?.(x) ?? x) : x)),
    [settled],
  );
  // A new Task's attachments wait here, by chip key, until its first Send uploads them.
  const [held] = useState(() => before?.held ?? new Map<string, File>());
  useEffect(
    () =>
      showFiles(
        storageKey,
        {
          change: (key, to, ended) => {
            if (ended) setSettled((m) => new Map(m).set(key, to));
            setUploads((u) => u.map((x) => (x.key === key ? to(x) : x)));
          },
          add: ({ chips, held: files }) => {
            for (const [key, file] of files) held.set(key, file);
            setUploads((u) => [...chips, ...u]);
          },
        },
        before,
      ),
    [storageKey, before, held],
  );

  /** Sends `file` for the chip `key`, or holds it for a new Task's first Send. `note`: what was done to it before. */
  function begin(key: string, file: File, kind: Kind, note?: string): Pending {
    const chip = { key, name: file.name, size: file.size, kind, note };
    if (kind === 'image') {
      const reader = new FileReader();
      // Only while the chip is still an image: the upload may have come back as text first.
      reader.onload = () => {
        const preview = reader.result;
        if (typeof preview === 'string')
          changeChip(storageKey, key, (x) => (x.kind === 'image' ? { ...x, preview } : x));
      };
      reader.readAsDataURL(file);
    }
    if (newTask) {
      held.set(key, file);
      return { ...chip, progress: 1, status: 'done' };
    }
    const up = api.upload(session.id, file, (p) => patch(key, { progress: p }), selection.model);
    up.done
      .then((a) => {
        // The service sniffs the bytes: what it stored is the kind, whatever the name said (a text file named .png is text).
        // An image the name did not reveal has no thumbnail of its own yet; it shows the stored copy.
        const stored = kindOf(a.mime);
        settle(key, (x) => ({
          ...x,
          status: 'done',
          id: a.id,
          progress: 1,
          name: a.name,
          size: a.size ?? file.size,
          kind: stored,
          note,
          working: undefined,
          preview: stored === 'image' ? (x.preview ?? api.attachmentUrl(session.id, a.id)) : undefined,
          abort: undefined,
        }));
      })
      .catch((e) => {
        if (isStatus(e, 0) && e.message === 'Upload cancelled') return;
        const error = sentence(describeError(e));
        settle(key, (x) => ({ ...x, status: 'error', error, working: undefined, abort: undefined }));
      });
    return { ...chip, progress: 0, status: 'uploading', abort: up.abort };
  }

  /**
   * An image over the limit is made smaller first, and a HEIC photo becomes one a model reads. What the browser cannot
   * do so goes by the rules of any file: the image is refused, and the photo goes as a file.
   */
  function prepare(key: string, file: File, work: 'shrink' | 'convert'): Pending {
    const left = new AbortController();
    const abort = () => left.abort();
    void smallerImage(file, answerImages?.mime_types, left.signal).then((smaller) => {
      if (left.signal.aborted) return;
      const error = smaller ? null : checkUpload(file, media, [], modelLabel);
      // Also where a question parked the chip meanwhile: it comes back as this upload, which its Remove stops.
      const next: Partial<Pending> = error
        ? { status: 'error', error, abort: undefined }
        : begin(key, smaller?.file ?? file, smaller ? 'image' : fileKind(file), smaller?.note);
      settle(key, (x) => ({ ...x, ...next, working: undefined }));
    });
    return {
      key,
      name: file.name,
      size: file.size,
      kind: 'image',
      progress: 0,
      status: 'uploading',
      working: work === 'shrink' ? 'Making it smaller…' : 'Converting…',
      abort,
    };
  }

  /** `pastedText` is the paste a chip of a long paste holds, for Keep as text. */
  function addFiles(list: File[], pastedText?: string) {
    if (shut || !list.length) return;
    // An answer carries no files unless its question takes images: a drop or paste is refused with the Attach button's reason.
    if (answering && !answerImages) {
      setNotice(answerFirst);
      return;
    }
    const picked = answerImages ? list.filter((f) => answerImages.mime_types.includes(f.type)) : list;
    if (picked.length < list.length) setNotice(IMAGES_ONLY);
    const kinds: Kind[] = [...activeKinds];
    const next: Pending[] = [];
    for (const file of picked) {
      const key = newRequestId();
      let kind = fileKind(file);
      let work = imageWork(file);
      // A model without images reads a HEIC photo no better as a JPEG: it goes as a file.
      if (work === 'convert') {
        if (mediaRefusal('image', media, modelLabel)) work = null;
        else kind = 'image';
      }
      const size = work ? 1 : file.size;
      const reason = checkUpload(
        { name: work ? 'image.png' : file.name, type: work ? 'image/png' : file.type, size },
        media,
        kinds,
        modelLabel,
      );
      if (reason) {
        next.push({ key, name: file.name, size: file.size, kind, progress: 0, status: 'error', error: reason });
        continue;
      }
      kinds.push(kind);
      next.push(work ? prepare(key, file, work) : begin(key, file, kind));
    }
    setUploads((u) => [...u, ...(pastedText === undefined ? next : next.map((n) => ({ ...n, text: pastedText })))]);
  }

  function removeUpload(key: string) {
    uploads.find((u) => u.key === key)?.abort?.();
    held.delete(key);
    setUploads((u) => u.filter((x) => x.key !== key));
  }

  /** Marks the draft's chip that a refused Send names as expired, and returns the notice that names its file; null for any other refusal. */
  function expireRestored(e: unknown): string | null {
    if (!isStatus(e, 400) || !e.message.includes('is not an upload of this thread')) return null;
    const gone = uploads.find((u) => u.id && restored.has(u.id) && e.message.includes(`"${u.id}"`));
    if (!gone) return null;
    patch(gone.key, { status: 'error', error: 'Expired: attach the file again' });
    return `"${gone.name}" is no longer stored. Remove it and attach the file again.`;
  }

  /** Keep as text: the paste goes into the message at the caret, as the paste itself would have. */
  function keepAsText(u: Pending, updateText: (next: string, nextCaret: number) => void) {
    const pasted = u.text ?? '';
    removeUpload(u.key);
    const { text, caret } = box;
    box.placeCaret(caret + pasted.length);
    updateText(text.slice(0, caret) + pasted + text.slice(caret), caret + pasted.length);
    box.textarea.current?.focus();
  }

  const dragProps = {
    onDragEnter: (e: DragEvent) => {
      if (shut || !hasFiles(e)) return;
      e.preventDefault();
      setDragging((d) => d + 1);
    },
    onDragOver: (e: DragEvent) => {
      if (shut || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (shut || !hasFiles(e)) return;
      setDragging((d) => Math.max(0, d - 1));
    },
    onDrop: (e: DragEvent) => {
      if (shut || !hasFiles(e)) return;
      e.preventDefault();
      setDragging(0);
      addFiles(Array.from(e.dataTransfer.files));
    },
  };

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (shut) return;
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length) {
      // A spreadsheet range or a document selection carries its text beside an image of it: the text pastes too.
      if (!e.clipboardData.types.includes('text/plain')) e.preventDefault();
      addFiles(pasted);
      return;
    }
    // A long paste goes as a file the agent reads in parts; an answer carries no files, so it keeps the text.
    const t = e.clipboardData.getData('text/plain');
    const file = new File([t], 'pasted-text.txt', { type: 'text/plain' });
    if (answering || file.size <= LIMITS.pasteFile) return;
    e.preventDefault();
    addFiles([file], t);
  }

  const uploadsFull = activeKinds.length >= LIMITS.count;
  const fullReason = uploadsFull ? `A message carries at most ${LIMITS.count} attachments.` : '';
  const attachReason = answering && !answerImages ? answerFirst : fullReason;
  const uploading = uploads.some((u) => u.status === 'uploading');
  const refused = uploads.some((u) => u.status === 'error');
  // A model chosen after the chips finished may refuse them: Send says why, and the chips stay.
  let modelRefusal = '';
  for (const u of uploads) if (u.status === 'done') modelRefusal ||= mediaRefusal(u.kind, media, modelLabel) ?? '';
  const attachmentIds = uploads.flatMap((u) => (u.status === 'done' && u.id ? [u.id] : []));
  const extras = {
    ...(files.length ? { files } : {}),
    ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
  };

  return {
    answerImages,
    /** What the Attach button needs. */
    attach: { fileInput, answerImages, reason: attachReason, gateNote, ...useStableHandlers({ addFiles }) },
    uploads,
    setUploads,
    restoreUploads,
    dragging,
    gateNote,
    held,
    removeUpload,
    expireRestored,
    keepAsText,
    dragProps,
    onPaste,
    uploading,
    refused,
    modelRefusal,
    attachmentIds,
    extras,
  };
}

export type ComposerAttachments = ReturnType<typeof useComposerAttachments>;
export type AttachControl = ComposerAttachments['attach'];
