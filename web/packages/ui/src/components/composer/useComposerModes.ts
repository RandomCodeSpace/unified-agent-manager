import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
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
import { answered, formAnswers, recommendedChoices, type QuestionPick } from '../../lib/answer';
import { useArrivalGuard } from '../../lib/arrivalGuard';
import { kindOf } from '../../lib/attachments';
import { autopilotAction } from '../../lib/composer';
import { NO_DRAFT, joinDrafts, takeBack, writeDraft, type Draft } from '../../lib/drafts';
import { type Browsing } from '../../lib/history';
import { rememberFormAnswers } from '../../lib/transcript';
import { type Pending } from '../Attachments';
import { type Editing } from '../EditResend';
import { LATE_CLICK_MS } from '../Interactions';
import { UNCERTAIN_REWIND, rewindOutcome, rewound } from '../Rewind';
import {
  BUDGET_REACHED,
  COARSE,
  DRAFT_DELAY,
  NO_CHOICES,
  reportRespondError,
  storedUpload,
  type Answering,
  type NewTask,
} from './shared';

/** A click's pick waits this long before the next question opens, so a double click can confirm it instead. */
export const ADVANCE_MS = 350;
const NO_QUESTIONS: Question[] = [];
const NO_SEEN: boolean[] = [];

/**
 * A request's picks as the composer holds them: the open question, the options picked on each question, the text
 * typed for each but the open one (the textarea holds that), and the questions the owner has opened.
 */
interface Picks {
  id: string;
  tab: number;
  choices: string[][];
  typed: string[];
  seen: boolean[];
}
const NO_PICKS: Picks = { id: '', tab: 0, choices: [], typed: [], seen: [] };

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Picks kept in the tab's storage, or none. A pick kept before forms had tabs is one question's options. */
function readPicks(saved: unknown): Picks {
  if (!saved || typeof saved !== 'object' || !('id' in saved) || typeof saved.id !== 'string') return NO_PICKS;
  const s = saved as Partial<Record<keyof Picks, unknown>>;
  if (strings(s.choices)) return { id: saved.id, tab: 0, choices: [s.choices], typed: [], seen: [true] };
  if (!Array.isArray(s.choices) || !s.choices.every(strings)) return NO_PICKS;
  return {
    id: saved.id,
    tab: typeof s.tab === 'number' && Number.isInteger(s.tab) && s.tab >= 0 ? s.tab : 0,
    choices: s.choices,
    typed: strings(s.typed) ? s.typed : [],
    seen: Array.isArray(s.seen) ? s.seen.map((v) => v === true) : [],
  };
}

/** `list` with item `i` set to `v`, padded with `empty` up to it. */
function put<T>(list: readonly T[], i: number, v: T, empty: T): T[] {
  const out = list.slice();
  while (out.length < i) out.push(empty);
  out[i] = v;
  return out;
}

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
  // The picks on the form, its own: each question starts with the options the agent recommends picked, and the
  // owner opens the questions of a form one tab at a time (owner, 2026-12-17); a plan stages its recommended action.
  // Once per request, so a pick the owner changes or clears stays that way: the tab's storage keeps it per Task (one
  // request at a time), so leaving the Task or reloading restores it.
  const choicesKey = `uam:question-choices:${session.id}`;
  const [picks, setPicks] = useState<Picks>(() => {
    try {
      return readPicks(JSON.parse(sessionStorage.getItem(choicesKey) ?? 'null'));
    } catch {
      /* Nothing kept: the request stages as it arrives. */
    }
    return NO_PICKS;
  });
  // Resolved here, the request's picks go with it.
  const askedId = useRef(answeringId);
  useEffect(() => {
    if (askedId.current && !answeringId) {
      try {
        sessionStorage.removeItem(choicesKey);
      } catch {
        /* Overwritten by the next request. */
      }
    }
    askedId.current = answeringId;
  }, [answeringId, choicesKey]);
  if (answering && picks.id !== answering.interaction.id) {
    if (answering.kind === 'plan') {
      const first = answering.plan.actions?.includes(answering.plan.recommended!)
        ? answering.plan.recommended
        : undefined;
      setPicks({
        id: answering.interaction.id,
        tab: 0,
        choices: [first ? [first] : NO_CHOICES],
        typed: [],
        seen: [true],
      });
    } else {
      // Only the agent's own questions start on its recommendation; another MCP server's form starts empty.
      const agentAsks = !answering.interaction.elicitation?.source;
      const qs = answering.questions;
      setPicks({
        id: answering.interaction.id,
        tab: 0,
        choices: qs.map((q) => (agentAsks ? recommendedChoices(q) : NO_CHOICES)),
        typed: qs.map(() => ''),
        seen: qs.map((_, i) => i === 0),
      });
    }
  }
  const own = !!answeringId && picks.id === answeringId;
  const questions = answering?.kind === 'question' ? answering.questions : NO_QUESTIONS;
  // The open question; the textarea holds the text typed for it, and `picks.typed` the others'.
  const tab = own ? Math.min(picks.tab, Math.max(questions.length - 1, 0)) : 0;
  const staged = own ? (picks.choices[tab] ?? NO_CHOICES) : NO_CHOICES;
  // The open question is seen, whatever the storage kept.
  const seen = own ? put(picks.seen, tab, true, false) : NO_SEEN;
  /** The first question the owner never opened, or -1. */
  const unseen = own ? questions.findIndex((_, i) => !seen[i]) : -1;
  // The storage keeps the open question's text too, so leaving the Task or reloading restores it.
  useEffect(() => {
    if (!own) return;
    try {
      sessionStorage.setItem(choicesKey, JSON.stringify({ ...picks, typed: put(picks.typed, tab, text, '') }));
    } catch {
      /* The picks hold until the composer leaves. */
    }
  }, [own, picks, tab, text, choicesKey]);
  /** What question `i` holds now: for the open one, the textarea's text. */
  const pickOf = (i: number): QuestionPick => ({
    choices: own ? (picks.choices[i] ?? NO_CHOICES) : NO_CHOICES,
    typed: i === tab ? text : own ? (picks.typed[i] ?? '') : '',
  });
  const formPicks = questions.map((_, i) => pickOf(i));
  /** The options picked on the open question; choosing replaces them. */
  function choose(choices: string[]) {
    if (!answeringId) return;
    setPicks((p) => (p.id === answeringId ? { ...p, choices: put(p.choices, tab, choices, NO_CHOICES) } : p));
  }
  /** When the open question opened: an Enter right after it was not meant for it. */
  const openedAt = useRef(-Infinity);
  /** Opens question `i`: the textarea gives up the open question's text and takes `i`'s. */
  function openTab(i: number) {
    if (!own || i === tab || i < 0 || i >= questions.length) return;
    setAdvancing(null);
    openedAt.current = performance.now();
    const next = picks.typed[i] ?? '';
    setPicks((p) => ({ ...p, tab: i, typed: put(p.typed, tab, text, ''), seen: put(p.seen, i, true, false) }));
    setText(next);
    setCaret(next.length);
  }
  /** The next question after the open one, wrapping, still to answer: never opened, or opened and left empty. */
  function nextToAnswer(): number {
    for (let k = 1; k < questions.length; k++) {
      const j = (tab + k) % questions.length;
      if (!seen[j] || !answered(questions[j], pickOf(j))) return j;
    }
    return -1;
  }
  // A click on a single-choice option opens the next question to answer, a moment later: a double click on it is a
  // confirmation instead, and the moment shows the pick taking.
  const [advancing, setAdvancing] = useState<{ id: string; tab: number } | null>(null);
  /** Opens question `i` for a pick or a confirmation; focus the clicked option took goes to the textarea. */
  function moveOn(i: number) {
    openTab(i);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && !window.matchMedia(COARSE).matches) textarea.current?.focus();
    });
  }
  const advance = useEffectEvent(() => moveOn(nextToAnswer()));
  useEffect(() => {
    if (!advancing || advancing.id !== answeringId || advancing.tab !== tab || busy) return;
    const timer = window.setTimeout(() => {
      setAdvancing(null);
      advance();
    }, ADVANCE_MS);
    return () => window.clearTimeout(timer);
  }, [advancing, answeringId, tab, busy]);
  /** A pointer picked a single-choice option on the open question. */
  function picked() {
    if (answeringId && questions.length > 1) setAdvancing({ id: answeringId, tab });
  }
  /** Typing, sending or declining keeps the owner on the open question. */
  function stay() {
    if (advancing) setAdvancing(null);
  }
  /**
   * A double click confirmed the open question's option: the next question never opened opens at once, and once
   * every question has been opened it returns false, for the caller to send the form.
   */
  function confirm(): boolean {
    setAdvancing(null);
    if (unseen < 0) return false;
    moveOn(unseen);
    return true;
  }
  /**
   * Enter in a form of several questions does what a double click does (owner, 2026-12-22): it opens a question never
   * opened, so no key sends a recommendation nobody saw. True when the key is spent; false when it sends. A held key,
   * or a second press right after a question opened, does neither.
   */
  function enterAnswer(held: boolean): boolean {
    if (questions.length < 2) return false;
    return held || performance.now() - openedAt.current < LATE_CLICK_MS || confirm();
  }
  const [parked, setParked] = useState<{ id: string; text: string; files: string[]; uploads: Pending[] } | null>(null);
  // Editing a past prompt parks the draft the same way; the edit's buffer starts as that prompt.
  const editing = answering || newTask || !editProp || editProp.sessionId !== session.id ? null : editProp;
  const bufferOwner = answeringId ?? (editing ? `edit:${editing.userItemId}` : null);
  const hasParkedDraft = !!(parked?.text || parked?.files.length || parked?.uploads.length);
  if (bufferOwner && parked?.id !== bufferOwner) {
    setParked(parked ? { ...parked, id: bufferOwner } : { id: bufferOwner, text, files, uploads });
    // A question's buffer comes back as the open question's text, if the storage kept one.
    const t = answeringId ? (own ? (picks.typed[tab] ?? '') : '') : (editing?.text ?? '');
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

  // A request that arrives takes no Enter for a moment, on an empty composer too (owner, 2026-12-22): that key was for
  // something else, not for an option staged before the owner could read it.
  const answerGuard = useArrivalGuard(answeringId);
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

  // A message sent from here before a switch away and back, and refused since: it goes before what was typed meanwhile.
  const takeSent = useEffectEvent((sent: Draft, why: string) => {
    const back = joinDrafts(sent, { ...NO_DRAFT, text: kept.text, files: kept.files });
    const files = [...sent.attachments.map((a) => storedUpload(api, session.id, a)), ...kept.uploads];
    if (parked) setParked({ ...parked, text: back.text, files: back.files, uploads: files });
    else {
      setText(back.text);
      setCaret(back.text.length);
      setFiles(back.files);
      setUploads(files);
    }
    setError(`Your last message was not sent: ${why}`);
  });
  useEffect(() => takeBack(storageKey, (sent, why) => takeSent(sent, why)), [storageKey]);

  function clearLatestDraft() {
    latestDraft.current = NO_DRAFT;
    writeDraft(storageKey, latestDraft.current);
  }

  /** Answer mode's send: the staged options or the typed text, and nothing else; `secret`: the value a command waits for. */
  async function sendAnswer(cannotSubmit: boolean, confirmed = false, secret?: string) {
    // One answer per question: a second Enter or press before the first one's render finds the answer on its way.
    if (!answering || cannotSubmit || answerInFlight.current) return;
    stay();
    const answer =
      answering.kind === 'plan'
        ? {
            plan: text.trim()
              ? { feedback: text.trim() }
              : { action: answering.plan.actions?.find((a) => staged.includes(a)) },
          }
        : secret !== undefined
          ? { answers: [[secret]] }
          : {
              answers:
                formAnswers(answering.questions, formPicks) ??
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
      if (!answer.plan && secret === undefined) rememberFormAnswers(answering.interaction, answer.answers);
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
    stay();
    answerInFlight.current = true;
    // The pressed button goes with the question; a touch screen keeps its keyboard down.
    refocusRef.current = !window.matchMedia(COARSE).matches;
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
    choose,
    tab,
    picks: own ? picks : NO_PICKS,
    seen,
    unopened: unseen >= 0,
    formPicks,
    openTab,
    picked,
    stay,
    confirm,
    parked,
    editing,
    editMode,
    setEditMode,
    shownPreview,
    editNote,
    answerGuard,
    draftNow,
    clearLatestDraft,
    enterAnswer,
    sendAnswer,
    queueParked,
    decline,
    sendEdited,
  };
}
