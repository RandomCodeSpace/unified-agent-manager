// What a failed turn says in its Thread: the failure as one sentence, with the one thing to do about it. The list of
// threads has only its cause (lib/failure.ts). Pure, so the unit tests run in node.

import type { Item, SessionSummary } from '../api';
import { failureCause, lastTurnItems, wordedFailure, type FailureKind } from './failure.ts';

/** `account`: the provider's sign-in in Settings; `providers`: Settings, Models, where a custom provider's key is. */
type FailureRecovery = 'account' | 'providers';

export interface FailureWords {
  /** lib/failure.ts `failureCause`. */
  cause: string;
  /** The failure as one plain sentence for the transcript. */
  sentence: string;
  /** Real recovery action before Resend, when one exists. */
  recovery?: FailureRecovery;
  /** Button label for the recovery action, when one exists. */
  recoveryLabel?: string;
}

const WORDS: Partial<Record<FailureKind, Omit<FailureWords, 'cause'>>> = {
  rate_limit: {
    sentence: 'Rate limit reached; wait a moment, then send your message again.',
  },
  authentication: {
    sentence: 'Sign in to your account in Settings, then send your message again.',
    recovery: 'account',
    recoveryLabel: 'Sign in again',
  },
  authorization: {
    sentence: 'This account does not have access; check which account is signed in in Settings.',
    recovery: 'account',
    recoveryLabel: 'Check account',
  },
  quota: { sentence: 'Out of quota; check your Copilot plan and usage.' },
  context_limit: { sentence: 'Context is full; run /compact or start a new thread.' },
  policy: { sentence: 'Blocked by your Copilot policy.' },
  query: { sentence: 'The provider stopped with an error; send your message again.' },
};

// On a custom provider's model a Copilot sign-in fixes nothing: its key and limits are in Settings, Models.
const CUSTOM_WORDS: Partial<Record<FailureKind, Omit<FailureWords, 'cause'>>> = {
  authentication: {
    sentence:
      'The custom provider refused its API key; check the key in Settings, Models, then send your message again.',
    recovery: 'providers',
    recoveryLabel: 'Check provider',
  },
  authorization: {
    sentence:
      'The custom provider refused access with this key; check the key in Settings, Models, then send your message again.',
    recovery: 'providers',
    recoveryLabel: 'Check provider',
  },
  quota: {
    sentence: 'The custom provider is out of quota; check your plan and usage with that provider.',
    recovery: 'providers',
    recoveryLabel: 'Check provider',
  },
};

/** Fallback sentence for a failed Thread when the service gave no known cause. */
export const UNKNOWN_FAILURE_SENTENCE = 'Stopped with an error.';

/** A failed Thread's cause, one-sentence summary and recovery action, or null (lib/failure.ts `wordedFailure`). */
export function failureWords(...of: Parameters<typeof wordedFailure>): FailureWords | null {
  const worded = wordedFailure(...of);
  if (!worded) return null;
  const words = (worded.onCustom && CUSTOM_WORDS[worded.kind]) || WORDS[worded.kind];
  return words ? { ...words, cause: failureCause(...of)! } : null;
}

/**
 * The failed turn's notice that already holds `state_detail`, so the transcript can fold
 * it into the failure's disclosure instead of showing the raw error twice.
 */
export function failureNoticeItem(
  s: Pick<SessionSummary, 'state' | 'state_detail'>,
  items: readonly Item[],
): Item | null {
  if (s.state !== 'failed') return null;
  const detail = s.state_detail?.trim().toLowerCase();
  if (!detail) return null;
  const turn = lastTurnItems(items);
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i];
    if (!it.agent_id && it.kind === 'notice' && (it.text ?? '').toLowerCase().includes(detail)) return it;
  }
  return null;
}

/** A pending continuation of the failed turn as the failure notice says it: "Retrying in 2m (1 of 3)", from an hour on the time of day. */
export function retryText(retry: NonNullable<SessionSummary['retry']>, now: number): string {
  const secs = Math.ceil((Date.parse(retry.at) - now) / 1000);
  let when = 'now';
  const mins = Math.ceil(secs / 60);
  if (mins >= 60)
    when = `at ${new Date(retry.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  else if (secs >= 60) when = `in ${mins}m`;
  else if (secs > 0) when = `in ${secs}s`;
  return `Retrying ${when} (${retry.attempt} of ${retry.of})`;
}
