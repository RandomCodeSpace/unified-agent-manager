import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Question } from '../../api';
import { answered, recommendedChoices } from '../../lib/answer';
import { LATE_CLICK_MS } from '../Interactions';
import { COARSE, NO_CHOICES, type Answering, type ComposerTask } from './shared';
import type { MessageBoxState } from './useMessageBox';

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
  /** Whether the text typed for a question is its answer; false once an option was chosen after it. The text stays. */
  own: boolean[];
  seen: boolean[];
}
const NO_PICKS: Picks = { id: '', tab: 0, choices: [], typed: [], own: [], seen: [] };

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Picks kept in the tab's storage, or none. A pick kept before forms had tabs is one question's options. */
function readPicks(saved: unknown): Picks {
  if (!saved || typeof saved !== 'object' || !('id' in saved) || typeof saved.id !== 'string') return NO_PICKS;
  const s = saved as Partial<Record<keyof Picks, unknown>>;
  if (strings(s.choices)) return { ...NO_PICKS, id: saved.id, choices: [s.choices], seen: [true] };
  if (!Array.isArray(s.choices) || !s.choices.every(strings)) return NO_PICKS;
  return {
    id: saved.id,
    tab: typeof s.tab === 'number' && Number.isInteger(s.tab) && s.tab >= 0 ? s.tab : 0,
    choices: s.choices,
    typed: strings(s.typed) ? s.typed : [],
    own: Array.isArray(s.own) ? s.own.map((v) => v !== false) : [],
    seen: Array.isArray(s.seen) ? s.seen.map((v) => v === true) : [],
  };
}

/** A request's first picks: the options the agent recommends, on its first question. */
function firstPicks(answering: Answering): Picks {
  const { id } = answering.interaction;
  if (answering.kind === 'plan') {
    const first = answering.plan.actions?.includes(answering.plan.recommended!)
      ? answering.plan.recommended
      : undefined;
    return { ...NO_PICKS, id, choices: [first ? [first] : NO_CHOICES], seen: [true] };
  }
  // Only the agent's own questions start on its recommendation; another MCP server's form starts empty.
  const agentAsks = !answering.interaction.elicitation?.source;
  const qs = answering.questions;
  return {
    id,
    tab: 0,
    choices: qs.map((q) => (agentAsks ? recommendedChoices(q) : NO_CHOICES)),
    typed: qs.map(() => ''),
    own: [],
    seen: qs.map((_, i) => i === 0),
  };
}

/** `list` with item `i` set to `v`, padded with `empty` up to it. */
function put<T>(list: readonly T[], i: number, v: T, empty: T): T[] {
  const out = list.slice();
  while (out.length < i) out.push(empty);
  out[i] = v;
  return out;
}

/**
 * What the owner has picked and typed on the request the composer answers, and the question of its form that is open:
 * each question starts with the options the agent recommends picked, and the owner opens the questions of a form one
 * tab at a time (owner, 2026-12-17); a plan stages its recommended action.
 */
export function usePicks({
  task: { session, answering },
  box: { text, put: putText, textarea },
  busy,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  busy: string | null;
}) {
  const answeringId = answering?.interaction.id ?? null;
  // The first picks are staged once per request, so a pick the owner changes or clears stays that way: the tab's
  // storage keeps it per Task (one request at a time), so leaving the Task or reloading restores it.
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
  if (answering && picks.id !== answering.interaction.id) setPicks(firstPicks(answering));
  const own = !!answeringId && picks.id === answeringId;
  const questions = answering?.kind === 'question' ? answering.questions : NO_QUESTIONS;
  // The open question; the textarea holds the text typed for it, and `picks.typed` the others'.
  const tab = own ? Math.min(picks.tab, Math.max(questions.length - 1, 0)) : 0;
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
  /**
   * What question `i` answers now: the text typed for it, or its picked options, whichever the owner used last. The other
   * one stays and comes back: choosing deletes no text, and text that is deleted gives the options back.
   */
  const pickOf = (i: number): { choices: string[]; typed: string } => {
    const typed = i === tab ? text : own ? (picks.typed[i] ?? '') : '';
    const takesText = answering?.kind === 'plan' || !!questions[i]?.custom;
    const counts = takesText && !!typed.trim() && picks.own[i] !== false;
    return { choices: own && !counts ? (picks.choices[i] ?? NO_CHOICES) : NO_CHOICES, typed: counts ? typed : '' };
  };
  const open = pickOf(tab);
  /** The options picked on the open question; choosing replaces them, and they answer in place of a typed text. */
  function choose(choices: string[]) {
    if (!answeringId) return;
    setPicks((p) =>
      p.id === answeringId
        ? { ...p, choices: put(p.choices, tab, choices, NO_CHOICES), own: put(p.own, tab, !choices.length, true) }
        : p,
    );
  }
  /** The owner types: the text answers the open question. */
  function typing() {
    if (own && picks.own[tab] === false) setPicks((p) => ({ ...p, own: put(p.own, tab, true, true) }));
  }
  /** Changes the text typed for each question but the open one, which the textarea holds. */
  function retype(change: (text: string) => string) {
    if (own) setPicks((p) => ({ ...p, typed: p.typed.map(change) }));
  }
  /** When the open question opened: an Enter right after it was not meant for it. */
  const openedAt = useRef(-Infinity);
  /** Opens question `i`: the textarea gives up the open question's text and takes `i`'s. */
  function openTab(i: number) {
    if (!own || i === tab || i < 0 || i >= questions.length) return;
    setAdvancing(null);
    openedAt.current = performance.now();
    setPicks((p) => ({ ...p, tab: i, typed: put(p.typed, tab, text, ''), seen: put(p.seen, i, true, false) }));
    putText(picks.typed[i] ?? '');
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
  function enter(held: boolean): boolean {
    if (questions.length < 2) return false;
    return held || performance.now() - openedAt.current < LATE_CLICK_MS || confirm();
  }
  return {
    answeringId,
    /** The request the composer answers now, for what goes on after a wait: null once none is left. */
    askedNow: () => askedId.current,
    /** The options that answer the open question, and the text that does. */
    staged: open.choices,
    ownText: open.typed.trim(),
    choose,
    typing,
    retype,
    tab,
    /** The question the composer shows: a form's open tab. */
    asked: answering?.kind === 'question' ? answering.questions[tab] : undefined,
    /** The text kept for the open question, before the textarea has it. */
    keptText: own ? (picks.typed[tab] ?? '') : '',
    /** Something is typed on the form, on the open question as it was kept. */
    hasTyped: own && picks.typed.some((t) => t.trim()),
    seen,
    unopened: unseen >= 0,
    formPicks: questions.map((_, i) => pickOf(i)),
    openTab,
    picked,
    stay,
    confirm,
    enter,
  };
}

export type AnswerPicks = ReturnType<typeof usePicks>;
