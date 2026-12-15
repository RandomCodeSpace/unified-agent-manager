import { useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  errorCode,
  newRequestId,
  type PermissionMode,
  type PromptSettings,
  type Question,
  type RewindMode,
  type RewindPreview,
  type SessionDetail,
  type Submission,
} from '../../api';
import { answerFromComposer } from '../../lib/answer';
import { useArrivalGuard } from '../../lib/arrivalGuard';
import { kindOf } from '../../lib/attachments';
import { autopilotAction } from '../../lib/composer';
import { type Draft } from '../../lib/drafts';
import { type Browsing } from '../../lib/history';
import { rememberFormAnswers } from '../../lib/transcript';
import { type Pending } from '../Attachments';
import { type Editing } from '../EditResend';
import { UNCERTAIN_REWIND, rewindOutcome, rewound } from '../Rewind';
import {
  BUDGET_REACHED,
  COARSE,
  DRAFT_DELAY,
  NO_CHOICES,
  reportRespondError,
  storedUpload,
  writeDraft,
  type Answering,
  type NewTask,
} from './shared';

export function useComposerModes({
  session,
  newTask,
  answering,
  answerImages,
  editProp,
  storageKey,
  promptSettings,
  setPromptSettings,
  text,
  setText,
  setCaret,
  files,
  setFiles,
  uploads,
  setUploads,
  restoreUploads,
  setBrowsing,
  setDismissed,
  textarea,
  refocusRef,
  busy,
  setBusy,
  setError,
  setNotice,
  setOutcome,
  setBudgetRefused,
  budgetKey,
  selection,
  mode,
  autopilot,
  attachmentIds,
  extras,
  askRiskConfirm,
  clearBuffer,
}: {
  session: SessionDetail;
  newTask?: NewTask;
  answering: Answering | null;
  answerImages: Question['images'] | undefined;
  editProp: Editing | null;
  storageKey: string;
  promptSettings: PromptSettings | null;
  setPromptSettings: Dispatch<SetStateAction<PromptSettings | null>>;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setCaret: Dispatch<SetStateAction<number>>;
  files: string[];
  setFiles: Dispatch<SetStateAction<string[]>>;
  uploads: Pending[];
  setUploads: Dispatch<SetStateAction<Pending[]>>;
  restoreUploads: (list: Pending[]) => Pending[];
  setBrowsing: Dispatch<SetStateAction<Browsing | null>>;
  setDismissed: Dispatch<SetStateAction<string | null>>;
  textarea: RefObject<HTMLTextAreaElement | null>;
  refocusRef: RefObject<boolean>;
  busy: string | null;
  setBusy: Dispatch<SetStateAction<string | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setOutcome: Dispatch<SetStateAction<Submission | null>>;
  setBudgetRefused: Dispatch<SetStateAction<string>>;
  budgetKey: string;
  selection: PromptSettings;
  mode: PermissionMode;
  autopilot: boolean;
  attachmentIds: string[];
  extras: { files?: string[]; attachments?: string[] };
  askRiskConfirm: (run: () => void) => void;
  clearBuffer: (prefill?: string) => void;
}) {
  const api = useApi();
  // A question is answered from its own buffer: the Task's draft (text, `@` files, uploads) is parked
  // when the question arrives and comes back when it resolves, however it resolves. The parked draft
  // is what the storage keeps meanwhile. An answer left unsent stays only where the draft was empty.
  const answeringId = answering?.interaction.id ?? null;
  // The options chosen on the question, its own: a question starts with nothing staged, even an option the agent
  // recommends (its card marks that one); a plan stages its recommended action. Once per question, so a pick the owner changes or clears stays that way: the
  // tab's storage keeps it per Task (one question at a time), so leaving the Task or reloading restores it.
  const choicesKey = `uam:question-choices:${session.id}`;
  const [chosen, setChosen] = useState<{ id: string; choices: string[] }>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(choicesKey) ?? 'null');
      if (
        saved &&
        typeof saved === 'object' &&
        'id' in saved &&
        'choices' in saved &&
        typeof saved.id === 'string' &&
        Array.isArray(saved.choices)
      ) {
        return { id: saved.id, choices: saved.choices.filter((c): c is string => typeof c === 'string') };
      }
    } catch {
      /* Nothing kept: the question stages as it arrives. */
    }
    return { id: '', choices: NO_CHOICES };
  });
  useEffect(() => {
    if (!chosen.id) return;
    try {
      sessionStorage.setItem(choicesKey, JSON.stringify(chosen));
    } catch {
      /* The pick holds until the composer leaves. */
    }
  }, [chosen, choicesKey]);
  // Resolved here, the question's pick goes with it.
  const askedId = useRef(answeringId);
  useEffect(() => {
    if (askedId.current && !answeringId) {
      try {
        sessionStorage.removeItem(choicesKey);
      } catch {
        /* Overwritten by the next question. */
      }
    }
    askedId.current = answeringId;
  }, [answeringId, choicesKey]);
  if (answering && chosen.id !== answering.interaction.id) {
    const first =
      answering.kind === 'plan' && answering.plan.actions?.includes(answering.plan.recommended!)
        ? answering.plan.recommended
        : undefined;
    setChosen({ id: answering.interaction.id, choices: first ? [first] : NO_CHOICES });
  }
  const staged = answeringId && chosen.id === answeringId ? chosen.choices : NO_CHOICES;
  const [parked, setParked] = useState<{ id: string; text: string; files: string[]; uploads: Pending[] } | null>(null);
  // Editing a past prompt parks the draft the same way; the edit's buffer starts as that prompt.
  const editing = answering || newTask || !editProp || editProp.sessionId !== session.id ? null : editProp;
  const bufferOwner = answeringId ?? (editing ? `edit:${editing.userItemId}` : null);
  const hasParkedDraft = !!(parked?.text || parked?.files.length || parked?.uploads.length);
  if (bufferOwner && parked?.id !== bufferOwner) {
    setParked(parked ? { ...parked, id: bufferOwner } : { id: bufferOwner, text, files, uploads });
    const t = answeringId ? '' : (editing?.text ?? '');
    setText(t);
    setCaret(t.length);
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
    setBrowsing(null);
    setDismissed(null);
  } else if (!bufferOwner && parked) {
    setParked(null);
    // An answer's failure is stale once the question is gone, answered elsewhere or withdrawn.
    if (!parked.id.startsWith('edit:')) setError(null);
    // Leaving an edit always discards its buffer: the parked draft comes back as it was.
    if (parked.id.startsWith('edit:') || hasParkedDraft || !(text.trim() || files.length || uploads.length)) {
      setText(parked.text);
      setCaret(parked.text.length);
      setFiles(parked.files);
      setUploads(restoreUploads(parked.uploads));
    }
  }
  // The edit strip's preview: read-only, again whenever it went stale.
  const [editPreview, setEditPreview] = useState<{ key: string; preview: RewindPreview | null; error: string }>({
    key: '',
    preview: null,
    error: '',
  });
  const [editNote, setEditNote] = useState<{ tone: 'warn' | 'error' | 'muted'; text: string } | null>(null);
  const [editReads, setEditReads] = useState(0);
  const editTarget = editing?.userItemId ?? '';
  // Every edit starts as Conversation only: files are restored only when the owner chose that for this prompt.
  const [editChoice, setEditChoice] = useState<{ target: string; mode: RewindMode }>({
    target: '',
    mode: 'conversation',
  });
  const editMode = editChoice.target === editTarget ? editChoice.mode : 'conversation';
  const setEditMode = (nextMode: RewindMode) => setEditChoice({ target: editTarget, mode: nextMode });
  // The choice lasts one edit: opening the same prompt again starts on Conversation only.
  if (editChoice.target && editChoice.target !== editTarget) setEditChoice({ target: '', mode: 'conversation' });
  const editKey = `${editTarget}:${editReads}`;
  useEffect(() => {
    if (!editTarget) return;
    const controller = new AbortController();
    api.rewindPreview(session.id, editTarget, controller.signal).then(
      (preview) => {
        if (controller.signal.aborted) return;
        setEditPreview({ key: editKey, preview, error: '' });
        if (!preview.files_available) setEditChoice({ target: editTarget, mode: 'conversation' });
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setEditPreview({ key: editKey, preview: null, error: Array.from(describeError(e).slice(0, 512)).join('') });
      },
    );
    return () => controller.abort();
  }, [api, session.id, editTarget, editKey]);
  if (!editTarget && editNote) setEditNote(null);
  const shownPreview = editPreview.key === editKey ? editPreview : { key: editKey, preview: null, error: '' };
  // rewound: the rewind landed and this prompt was surely not sent, so a changed edit keeps the rewind and gets a new prompt ID.
  const editPending = useRef<{
    key: string;
    rewindKey: string;
    rewind: string;
    prompt: string;
    rewound?: boolean;
  } | null>(null);

  // A request that arrives over what the owner was writing takes no Enter for a moment: that key was for their own
  // message, not for an option staged before they could read it. A request arriving on an empty composer answers at once.
  const answerGuard = useArrivalGuard(answeringId, !!(text.trim() || files.length || uploads.length));
  const answerInFlight = useRef(false);

  // A question arriving on a desktop is an invitation to answer: the composer takes focus when nothing
  // else holds it. Never on a touch screen, where the keyboard would rise over the conversation.
  useEffect(() => {
    if (!answeringId || window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    if (!active || active === document.body) textarea.current?.focus();
  }, [answeringId, textarea]);

  // The draft follows the text, the picked files and the finished uploads once typing pauses;
  // leaving the Task writes it at once. An accepted send clears it (see `send`).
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

  function clearLatestDraft() {
    latestDraft.current = { text: '', files: [], attachments: [] };
    writeDraft(storageKey, latestDraft.current);
  }

  /** Answer mode's send: the staged options or the typed text, and nothing else. */
  async function sendAnswer(cannotSubmit: boolean, confirmed = false) {
    // One answer per question: a second Enter or press before the first one's render finds the answer on its way.
    if (!answering || cannotSubmit || answerInFlight.current) return;
    const answer =
      answering.kind === 'plan'
        ? {
            plan: text.trim()
              ? { feedback: text.trim() }
              : { action: answering.plan.actions?.find((a) => staged.includes(a)) },
          }
        : {
            answers:
              answerFromComposer(answering.question, text, staged) ??
              (answerImages && attachmentIds.length ? [[]] : undefined),
            ...(answerImages && attachmentIds.length ? { attachments: attachmentIds } : {}),
          };
    if (!answer.plan && !answer.answers) return;
    // A plan approved into autopilot on an Allow all Thread lands on the riskiest pair: confirmed first, as every other way in.
    if (
      !confirmed &&
      answer.plan &&
      'action' in answer.plan &&
      autopilotAction(answer.plan.action) &&
      mode === 'yolo' &&
      !autopilot
    ) {
      askRiskConfirm(() => void sendAnswer(cannotSubmit, true));
      return;
    }
    refocusRef.current = true;
    answerInFlight.current = true;
    setBusy('answer');
    setError(null);
    setNotice(null);
    try {
      const answered = await api.respond(session.id, answering.interaction.id, answer);
      if (!answer.plan) rememberFormAnswers(answering.interaction, answer.answers);
      // If the stream settled first, the disabled composer holds either the restored draft or the submitted answer.
      if (askedId.current === answering.interaction.id || (askedId.current === null && !hasParkedDraft)) clearBuffer();
      answering.onAnswered(answered);
    } catch (e) {
      reportRespondError(e, setNotice, setError);
    } finally {
      answerInFlight.current = false;
      setBusy(null);
    }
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
      setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'queued')
        setParked((p) => p && { id: p.id, text: '', files: [], uploads: [] });
    } catch (e) {
      setError(`${describeError(e)}. Your draft is still kept.`);
    } finally {
      setBusy(null);
    }
  }

  /** Declines the question (or cancels a form) from the action row; the card's rules (a 409 or 410 is a note, not a failure). */
  async function decline(how: 'decline' | 'cancel' = 'decline') {
    if (!answering || answering.kind !== 'question' || busy || answerInFlight.current) return;
    answerInFlight.current = true;
    setBusy(how);
    setError(null);
    setNotice(null);
    try {
      answering.onAnswered(
        await api.respond(session.id, answering.interaction.id, how === 'cancel' ? { cancel: true } : { reject: true }),
      );
    } catch (e) {
      reportRespondError(e, setNotice, setError);
    } finally {
      answerInFlight.current = false;
      setBusy(null);
    }
  }

  /** Edit and resend: one confirmed rewind, then the edit as one ordinary send. The edit stays here unless it was sent. */
  async function sendEdited(cannotSubmit: boolean) {
    const preview = shownPreview.preview;
    if (!editing || !preview || cannotSubmit) return;
    const t = text.trim();
    const rewindKey = JSON.stringify([editing.userItemId, editMode, preview.token]);
    const key = JSON.stringify([rewindKey, t, files, attachmentIds, selection]);
    let ids = editPending.current;
    if (ids?.key !== key)
      ids = editPending.current =
        ids?.rewound && ids.rewindKey === rewindKey
          ? { ...ids, key, prompt: newRequestId(), rewound: false }
          : { key, rewindKey, rewind: newRequestId(), prompt: newRequestId() };
    refocusRef.current = true;
    setBusy('send');
    setError(null);
    setEditNote(null);
    try {
      const r = await api.resend(session.id, {
        rewind: { user_item_id: editing.userItemId, mode: editMode, token: preview.token, request_id: ids.rewind },
        prompt: { text: t, request_id: ids.prompt, ...extras, settings: selection },
      });
      if (r.submission) setOutcome(r.submission);
      if (r.submission?.status === 'accepted' || r.submission?.status === 'queued') {
        editPending.current = null;
        clearBuffer();
        setPromptSettings(null);
        editing.onDone();
        return;
      }
      if (rewound(r.rewind) && (!r.submission || r.submission.status === 'rejected'))
        editPending.current = { ...ids, rewound: true };
      if (r.rewind.state === 'uncertain' || r.rewind.state === 'pending')
        setEditNote({ tone: 'warn', text: `${UNCERTAIN_REWIND} Your edited prompt was not sent.` });
      else if (r.submission)
        setEditNote({
          tone: 'error',
          text: 'The conversation was rewound, but your edited prompt was not accepted. It is still here; nothing is resent automatically.',
        });
      else
        setEditNote({
          tone: r.send_error ? 'error' : 'muted',
          text: `${rewindOutcome(r.rewind)} Your edited prompt was not sent${r.send_error ? `: ${r.send_error}` : '.'}`,
        });
    } catch (e) {
      if (errorCode(e) === 'rewind_stale') {
        editPending.current = null;
        setEditReads((n) => n + 1);
        setError('The conversation or its files changed. Check the strip, then send again.');
        return;
      }
      if (errorCode(e) === BUDGET_REACHED) {
        setBudgetRefused(budgetKey);
        return;
      }
      setError(
        `${describeError(e)}. Nothing will be retried automatically. Sending this edit again uses the same requests (${ids.rewind.slice(0, 8)}).`,
      );
    } finally {
      setBusy(null);
    }
  }

  return {
    staged,
    setChosen,
    parked,
    editing,
    editMode,
    setEditMode,
    shownPreview,
    editNote,
    answerGuard,
    clearLatestDraft,
    sendAnswer,
    queueParked,
    decline,
    sendEdited,
  };
}
