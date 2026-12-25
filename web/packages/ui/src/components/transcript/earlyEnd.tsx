// How a turn ended early: its word, the cause and what to do.
import type { TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { retryText } from '../../lib/failure';
import { useSecond } from '../common';
import type { TurnEnding } from './shared';

/** The word for a turn that ended early, and its tone: the owner's stop, uam's restart, the provider's failure. */
export function earlyEnd(timing: TurnTiming | undefined, ending?: TurnEnding): TurnEnding | undefined {
  if (ending) return ending;
  if (timing?.state === 'cancelled') return { word: 'Stopped' };
  if (timing?.state === 'failed') return { word: 'Failed' };
  return undefined;
}
export const EARLY_TONE = {
  Stopped: 'text-ink',
  Interrupted: 'text-warning',
  Retrying: 'text-warning',
  Failed: 'text-error',
} as const;

/**
 * An early end on the end line, in its tone: "Failed: <the cause and what to do>", on a phone over more than one line. A
 * failure that is not retried is announced; one that is says "<the cause>. Retrying in 28s (1 of 3)." alone.
 */
export function Early({ early }: Readonly<{ early: TurnEnding }>) {
  return (
    <span
      className={cn('min-w-0 truncate max-sm:line-clamp-4 max-sm:whitespace-normal', EARLY_TONE[early.word])}
      title={early.sentence}
    >
      {!early.retry && early.word}
      {early.sentence && (
        <>
          {!early.retry && ': '}
          <span role={early.alert ? 'alert' : undefined}>{early.sentence}</span>
          {early.retry && <RetryIn retry={early.retry} />}
        </>
      )}
    </span>
  );
}

/** " Retrying in 28s (1 of 3).", counted down each second on its own, so nothing around it draws again. */
export function RetryIn({ retry }: Readonly<{ retry: NonNullable<TurnEnding['retry']> }>) {
  return ` ${retryText(retry, useSecond())}.`;
}
