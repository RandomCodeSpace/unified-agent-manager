import { useEffect, useRef, useState } from 'react';
import type { Question } from '../../api';
import type { QuestionPick } from '../../lib/answer';
import { onePress, usesMessageField } from '../../lib/requests';
import { sameData } from '../../lib/sameProps';
import { NO_CHOICES, type Asking, type ComposerTask } from './shared';
import type { MessageBoxState } from './useMessageBox';

const NO_QUESTIONS: Question[] = [];

/** What the owner has picked and typed on each question of one request. */
interface Picks {
  choices: string[][];
  typed: string[];
  /** Whether the text typed for a question is its answer; false once an option was chosen after it. The text stays. */
  own: boolean[];
}
const NO_PICKS: Picks = { choices: [], typed: [], own: [] };

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The picks kept in the tab's storage, by the ID of their request. A version before this one kept those of one request. */
function readPicks(saved: unknown): Record<string, Picks> {
  if (!saved || typeof saved !== 'object') return {};
  const all = 'id' in saved && typeof saved.id === 'string' ? { [saved.id]: saved } : saved;
  return Object.fromEntries(
    Object.entries(all).flatMap(([id, kept]: [string, Partial<Record<keyof Picks, unknown>>]) =>
      Array.isArray(kept?.choices) && kept.choices.every(strings)
        ? [
            [
              id,
              {
                choices: kept.choices,
                typed: strings(kept.typed) ? kept.typed : [],
                own: Array.isArray(kept.own) ? kept.own.map((v) => v !== false) : [],
              },
            ],
          ]
        : [],
    ),
  );
}

/** A request's first picks: the recommended action of a plan, and the answers that a form starts with. An option that the agent recommends only says so (owner, 2027-01-01). */
function firstPicks(asking: Asking): Picks {
  if (asking.kind === 'permission') return NO_PICKS;
  if (asking.kind === 'plan') {
    const { actions, recommended } = asking.plan;
    return { ...NO_PICKS, choices: [recommended && actions?.includes(recommended) ? [recommended] : NO_CHOICES] };
  }
  const starts = asking.questions.map((q) => q.field?.default ?? NO_CHOICES);
  return {
    choices: asking.questions.map((q, i) => (q.custom && !q.choices?.length ? NO_CHOICES : starts[i])),
    typed: asking.questions.map((q, i) => (q.custom && !q.choices?.length ? (starts[i][0] ?? '') : '')),
    own: [],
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
 * What the owner has picked and typed on each request that waits: the one on the message field, and those that wait beside
 * it. A question starts with nothing picked, and a plan with its recommended action. The tab's storage keeps them, so leaving the Thread, opening another request or loading the page again loses nothing.
 */
export function usePicks({
  task: { session, asking, answering },
  waits,
  box: { text },
}: {
  task: ComposerTask;
  /** The requests that wait, by their ID. */
  waits: readonly string[];
  box: MessageBoxState;
}) {
  const id = asking?.interaction.id ?? null;
  const answeringId = answering?.interaction.id ?? null;
  const key = `uam:question-choices:${session.id}`;
  const [all, setAll] = useState<Record<string, Picks>>(() => {
    try {
      return readPicks(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
    } catch {
      /* Nothing kept: each request starts as it arrives. */
      return {};
    }
  });
  const questions = answering?.kind === 'question' ? answering.questions : NO_QUESTIONS;
  /** The question whose text the message field holds: 0, or -1 when the field holds none. */
  const inField = answering && usesMessageField(answering.interaction) ? 0 : -1;
  const kept = id ? all[id] : undefined;
  if (asking && id && !kept) setAll((a) => ({ ...a, [id]: firstPicks(asking) }));
  const picks = kept ?? (asking ? firstPicks(asking) : NO_PICKS);
  // The composer itself marks the text in the message field as unsent.
  const answersOf = (p: Picks) => ({ choices: p.choices, typed: inField < 0 ? p.typed : [] });

  // The field goes over to another request: the text in it stays with the one before while that one waits.
  const [last, setLast] = useState({ id, inField });
  if (last.id !== id) {
    setLast({ id, inField });
    if (last.id && last.inField >= 0 && waits.includes(last.id)) {
      const before = last.id;
      setAll((a) => (a[before] ? { ...a, [before]: { ...a[before], typed: put(a[before].typed, 0, text, '') } } : a));
    }
  }
  // A request that waits no more takes its picks with it. Only one that this page saw waiting: the page can be behind.
  const [seen, setSeen] = useState(waits);
  if (!sameData(seen, waits)) {
    setSeen(waits);
    const gone = seen.filter((one) => !waits.includes(one));
    if (gone.length) setAll((a) => Object.fromEntries(Object.entries(a).filter(([one]) => !gone.includes(one))));
  }
  useEffect(() => {
    // The first drawing of another request still has the text of the one before.
    if (last.id !== id) return;
    const now =
      id && inField >= 0 && all[id] ? { ...all, [id]: { ...all[id], typed: put(all[id].typed, 0, text, '') } } : all;
    try {
      if (Object.keys(now).length) sessionStorage.setItem(key, JSON.stringify(now));
      else sessionStorage.removeItem(key);
    } catch {
      /* The picks hold until the composer leaves. */
    }
  }, [all, id, inField, last.id, text, key]);

  // The request that the composer answers now, for what goes on after a wait: null once none is left.
  const askedId = useRef(answeringId);
  useEffect(() => {
    askedId.current = answeringId;
  }, [answeringId]);

  const change = (next: (p: Picks) => Picks) => {
    if (id && asking) setAll((a) => ({ ...a, [id]: next(a[id] ?? firstPicks(asking)) }));
  };
  /** A press on a choice sends it, so nothing stays picked. The storage can have a pick from a version before this one. */
  const presses = !!answering && onePress(answering.interaction);
  const typedOn = (i: number) => (i === inField ? text : (picks.typed[i] ?? ''));
  /**
   * What question `i` answers now: the text typed for it, or its picked options, whichever the owner used last. The other
   * one stays and comes back: choosing deletes no text, and text that is deleted gives the options back.
   */
  const pickOf = (i: number): QuestionPick => {
    const typed = typedOn(i);
    const takesText = answering?.kind === 'plan' || !!questions[i]?.custom;
    const counts = takesText && !!typed.trim() && (presses || picks.own[i] !== false);
    return { choices: counts || presses ? NO_CHOICES : (picks.choices[i] ?? NO_CHOICES), typed: counts ? typed : '' };
  };
  const field = pickOf(0);
  return {
    answeringId,
    askedNow: () => askedId.current,
    /** The options that answer a request with one question, or the action of a plan, and the text that does. */
    staged: field.choices as string[],
    ownText: field.typed.trim(),
    /** What each question of a form answers now. */
    formPicks: questions.map((_, i) => pickOf(i)),
    /** The text in the own field of question `i`, also while an option answers it. */
    typedOn,
    /** The options picked on question `i`: choosing replaces them, and they answer in place of a typed text. */
    choose: (i: number, choices: string[]) =>
      change((p) => ({
        ...p,
        choices: put(p.choices, i, choices, NO_CHOICES),
        own: put(p.own, i, !choices.length, true),
      })),
    /** The text typed in the own field of question `i`, which answers it. */
    type: (i: number, typed: string) =>
      change((p) => ({ ...p, typed: put(p.typed, i, typed, ''), own: put(p.own, i, true, true) })),
    /** The owner types in the message field: that text answers. */
    typing: () => {
      if (picks.own[0] === false) change((p) => ({ ...p, own: put(p.own, 0, true, true) }));
    },
    /** Changes each text that is typed in an own field. */
    retype: (next: (text: string) => string) => {
      if (inField < 0) change((p) => ({ ...p, typed: p.typed.map(next) }));
    },
    /** The text kept for the message field, before the field has it. */
    keptText: inField < 0 ? '' : (picks.typed[0] ?? ''),
    /** Whether the open request has picks or texts that it did not start with. */
    changed: !!asking && !sameData(answersOf(picks), answersOf(firstPicks(asking))),
  };
}

export type AnswerPicks = ReturnType<typeof usePicks>;
