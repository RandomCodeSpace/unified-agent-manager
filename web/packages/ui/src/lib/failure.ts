// Why a failed Thread's turn failed, in a few words (DESIGN.md Thread states); lib/failureWords.ts has what to do about it,
// for an open Thread. Pure, so the unit tests run in node.

import type { CustomModel, Item, SessionSummary } from '../api';

export type FailureKind = NonNullable<SessionSummary['failure_kind']>;
type FailedThread = Pick<SessionSummary, 'state' | 'failure_kind' | 'state_detail'> &
  Partial<Pick<SessionSummary, 'model'>>;

const CAUSES: Partial<Record<FailureKind, string>> = {
  rate_limit: 'Rate limit reached',
  authentication: 'Sign-in needed',
  authorization: 'No access',
  quota: 'Out of quota',
  context_limit: 'Context full',
  policy: 'Blocked by policy',
  query: 'Provider error',
};

// The CLI reports a custom provider's quota and context errors as provider (query) errors; the provider's text says which.
const QUOTA_ERROR = /\b(?:http\s*)?402\b|\binsufficient_quota\b|\bexceeded your current quota\b/i;
const CONTEXT_ERROR = /\bcontext_length_exceeded\b|\bmaximum context length\b/i;

// shortcut: message matching, upgrade when the backend sends an error kind
const AUTH_ERROR = /\b(?:http\s*)?401\b|bad credentials|\bsigned out\b|\bnot signed in\b|\bunauthenticated\b/i;

/** Items from the latest top-level turn (after the last user message). */
export function lastTurnItems(items: readonly Item[] | undefined): readonly Item[] {
  if (!items?.length) return [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'user' && !it.agent_id) return items.slice(i + 1);
  }
  return items;
}

/**
 * Classifies a failed Thread's error kind: prefers the backend's `failure_kind`,
 * falling back to message matching on `state_detail` and the failed turn's notices
 * or failed tool outputs when the backend did not send a specific cause.
 */
export function classifyFailure(
  s: Pick<SessionSummary, 'state' | 'failure_kind' | 'state_detail'>,
  items?: readonly Item[],
): FailureKind | null {
  if (s.state !== 'failed') return null;
  if (s.failure_kind && s.failure_kind !== 'other' && s.failure_kind !== 'query') {
    return CAUSES[s.failure_kind] ? s.failure_kind : null;
  }
  // shortcut: message matching, upgrade when the backend sends an error kind
  if (s.state_detail && AUTH_ERROR.test(s.state_detail)) return 'authentication';
  for (const it of lastTurnItems(items)) {
    if (it.agent_id) continue;
    if (it.kind === 'notice' && it.text && AUTH_ERROR.test(it.text)) return 'authentication';
    if (it.kind === 'tool' && it.tool?.status === 'failed' && it.tool.output && AUTH_ERROR.test(it.tool.output))
      return 'authentication';
  }
  if (s.failure_kind && CAUSES[s.failure_kind]) return s.failure_kind;
  return null;
}

/**
 * The kind a failed Thread is worded as; null when it did not fail or the service gave no known kind (`other`, an older
 * service, a conversation that could not open). `custom` is Settings' custom models: a Thread on one of them (its
 * `model`, which the failed turn ran on) is worded for that provider (`onCustom`).
 */
export function wordedFailure(
  s: FailedThread,
  items?: readonly Item[],
  custom?: readonly Pick<CustomModel, 'name' | 'model_id'>[],
): { kind: FailureKind; onCustom: boolean } | null {
  const kind = classifyFailure(s, items);
  if (!kind) return null;
  const onCustom = !!s.model && !!custom?.some((c) => `${c.name}/${c.model_id}` === s.model);
  if (onCustom && kind === 'query') {
    if (QUOTA_ERROR.test(s.state_detail ?? '')) return { kind: 'quota', onCustom };
    if (CONTEXT_ERROR.test(s.state_detail ?? '')) return { kind: 'context_limit', onCustom };
  }
  return { kind, onCustom };
}

/** Why a failed Thread failed: the headline, the row tip and the header chip's hover words, "Rate limit reached". */
export function failureCause(...of: Parameters<typeof wordedFailure>): string | undefined {
  const worded = wordedFailure(...of);
  if (!worded) return undefined;
  // On a custom provider's model a Copilot sign-in fixes nothing.
  return worded.onCustom && worded.kind === 'authentication' ? 'Provider key refused' : CAUSES[worded.kind];
}
