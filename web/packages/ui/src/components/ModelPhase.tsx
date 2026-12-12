import { createContext } from 'react';
import type { ModelCalls } from '../api';
import { plural } from './TimeSplit';

/**
 * The service's model calls in flight across its Threads (`model_calls`); null until a snapshot carries them, as from
 * an older service. Its own context keeps sidebar updates local to the activity counters.
 */
export const ModelCallsContext = createContext<ModelCalls | null>(null);

/** Tooltip and accessible description for model calls and local tool activity. */
export function modelCallsLines(calls: ModelCalls): string[] {
  const count = calls.threads + calls.subagents + calls.background;
  const lines = [count ? 'Model working now' : 'No model calls now'];
  if (count) {
    const parts = [
      calls.threads && plural(calls.threads, 'Thread'),
      calls.subagents && plural(calls.subagents, 'subagent'),
    ].filter(Boolean);
    parts.push(calls.background ? `Background AI: ${plural(calls.background, 'call')}` : 'Background AI idle');
    lines.push(parts.join(' · '));
  }
  if (calls.local) lines.push(`Local: ${plural(calls.local, 'Thread')} running a tool`);
  return lines;
}
