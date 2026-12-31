// The asides (`/btw`) this page knows, by Thread: the event stream keeps them, and AskAside.tsx shows them.
import type { ApiClient, Aside, AsideAnswer } from '../api';
import { keptMap } from './kept';

/** Its answer is still on the way. */
export const waits = (a: LocalAside | null) => !!a && !a.answer && a.error === undefined;

/** An aside this page asked that the Task has not kept: waiting, failed, or answered when keeping it failed. */
export interface LocalAside {
  question: string;
  asked_at: string;
  /** The turn it will belong to, as this page sees the transcript; the kept record's is the service's. */
  turn: string;
  working: boolean;
  answer?: AsideAnswer;
  error?: string;
}

/** A Task's kept asides, oldest first, read once per page (and again after the stream reconnects), and this page's own one. */
export interface TaskAsides {
  kept: readonly Aside[];
  read: 'no' | 'reading' | 'yes' | 'failed';
  local: LocalAside | null;
}

export const NONE: TaskAsides = { kept: [], read: 'no', local: null };
let pages = new WeakMap<object, Map<string, TaskAsides>>();
const listeners = new Set<() => void>();
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const readOf = (owner: object, task: string) => pages.get(owner)?.get(task) ?? NONE;
/** `silent`: what changed is not on the page. */
export function write(owner: object, task: string, change: (t: TaskAsides) => TaskAsides, silent = false) {
  let page = pages.get(owner);
  // One the Task has not kept is the owner's own question: it stays.
  if (!page) pages.set(owner, (page = keptMap<TaskAsides>(100, (t) => !!t.local)));
  page.set(task, change(readOf(owner, task)));
  if (!silent) listeners.forEach((fn) => fn());
}
/** Forgets every page's asides, as a reload does (tests start from an empty page). */
export function forgetAsides() {
  pages = new WeakMap();
}

const asked = (a: { asked_at: string }) => Date.parse(a.asked_at);
/** `kept` with `more` it lacks, oldest first. Kept asides never change, so one seen twice is the same. */
export function merged(kept: readonly Aside[], more: readonly Aside[]): readonly Aside[] {
  const ids = new Set(kept.map((a) => a.id));
  const add = more.filter((a) => !ids.has(a.id));
  return add.length ? [...kept, ...add].sort((a, b) => asked(a) - asked(b)) : kept;
}

/** A kept aside: the Task's `aside` event. It can come before the reply to this page's own question, which it then stands for. */
export function keepAside(owner: ApiClient, task: string, aside: Aside) {
  write(owner, task, (t) => ({
    ...t,
    kept: merged(t.kept, [aside]),
    local: waits(t.local) && t.local?.question === aside.question ? null : t.local,
  }));
}

/** The event stream reconnected and may have missed asides: each Task read is read again when next shown. */
export function rereadAsides(owner: ApiClient) {
  const page = pages.get(owner);
  if (!page) return;
  for (const [task, t] of [...page]) if (t.read !== 'no') page.set(task, { ...t, read: 'no' });
  listeners.forEach((fn) => fn());
}
