// When the steps of a turn worked: a call without the time that it waited for the owner, and the first run of a subagent.
import type { Interaction, Item, Subagent } from '../../api';
import { formatMs, spansMs, spansWithin, waitSpans } from './activity.ts';
import { firstLine } from './tools.ts';

/** When a step worked, in milliseconds since 1970, and how long. */
export interface Work {
  at?: number;
  to?: number;
  took?: number;
}
/** The time of work that nothing stopped. */
export function workFrom(at: number, end: string | undefined): Work {
  const to = end ? Date.parse(end) : Number.NaN;
  return to >= at ? { at, to, took: to - at } : { at };
}
/** The time of a call or of a question, and how long it waited for the owner in it. */
export function workOf(item: Item, approvals: Interaction[] | undefined): { work: Work; waited: number } {
  const work = workFrom(Date.parse(item.time), item.ended_at);
  const waits = spansWithin(waitSpans(approvals), work.at!, work.to ?? Number.POSITIVE_INFINITY);
  if (!waits.length) return { work, waited: 0 };
  const waited = spansMs(waits);
  return { work: { ...work, at: waits.at(-1)![1], took: work.took && work.took - waited }, waited };
}
export const waitedWords = (ms: number) => ms >= 1000 && `waited ${formatMs(ms)} for you`;
/**
 * What the start of a subagent began: its first run, also when it goes on after the call. Runs that came later, when it
 * was used again, are not of this step.
 */
export function firstRun(item: Item, agent: Subagent) {
  const [run = agent, ...later] = agent.runs ?? [];
  const { status, started_at: since = agent.started_at ?? item.time } = run;
  return {
    status,
    since,
    work: workFrom(Date.parse(since), status === 'running' ? undefined : run.ended_at),
    error: status === 'failed' ? firstLine(later.length ? undefined : agent.error) || 'failed' : undefined,
  };
}
