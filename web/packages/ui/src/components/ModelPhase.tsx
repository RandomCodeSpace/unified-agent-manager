import { createContext } from 'react';
import type { ModelCalls } from '../api';
import { plural } from '../lib/plural';

/**
 * The service's model calls in flight across its Threads (`model_calls`); null until a snapshot carries them, as from
 * an older service. Its own context keeps sidebar updates local to the activity counters.
 */
export const ModelCallsContext = createContext<ModelCalls | null>(null);

/** Live model calls include main agents, subagents and Background AI. */
export const callsInFlight = (calls: ModelCalls) => calls.threads + calls.subagents + calls.background;

/** Activity details for services without Thread lists. */
export function modelCallDetails(calls: ModelCalls): string[] {
  const lines: string[] = [];
  if (callsInFlight(calls)) {
    const parts = [
      calls.threads && plural(calls.threads, 'thread'),
      calls.subagents && plural(calls.subagents, 'subagent'),
    ].filter(Boolean);
    parts.push(calls.background ? `Background AI: ${plural(calls.background, 'call')}` : 'Background AI idle');
    lines.push(parts.join(' · '));
  }
  if (calls.local) lines.push(`Local: ${plural(calls.local, 'thread')} running a tool`);
  return lines;
}
