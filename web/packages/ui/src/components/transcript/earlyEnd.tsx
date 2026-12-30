// How a turn ended early: its word, the cause and what to do.
import { Notice, type TurnState } from '@nodaic/chat';
import type { Tone } from '@nodaic/ui';
import type { TurnTiming } from '../../api';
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
const EARLY_TONE = { Stopped: undefined, Interrupted: 'warning', Retrying: 'warning', Failed: 'danger' } as const;

/** The most characters of a cause that the line of the turn says itself: it fits a phone in one line. */
const SHORT = 40;
/** Whether the line of the turn has room for the cause. */
export const inLine = (early: TurnEnding) =>
  !early.retry && early.word === 'Failed' && (early.sentence?.length ?? 0) <= SHORT;

/** How the line of a turn says an early end that has no line of its own. */
export function earlyState(early: TurnEnding | undefined): { state: TurnState; stateLabel?: string; tone?: Tone } {
  if (!early || early.sentence) return { state: 'done' };
  if (early.word === 'Failed') return { state: 'failed' };
  return { state: 'stopped', stateLabel: early.word, tone: EARLY_TONE[early.word] };
}

/**
 * An early end in a line of its own, in its tone: "Failed: <the cause and what to do>". A failure that is not retried is
 * announced; one that is says "<the cause>. Retrying in 28s (1 of 3)." alone.
 */
export function Early({ early }: Readonly<{ early: TurnEnding }>) {
  return (
    <Notice tone={EARLY_TONE[early.word]}>
      {!early.retry && early.word}
      {early.sentence && (
        <>
          {!early.retry && ': '}
          <span role={early.alert ? 'alert' : undefined}>{early.sentence}</span>
          {early.retry && <RetryIn retry={early.retry} />}
        </>
      )}
    </Notice>
  );
}

/** " Retrying in 28s (1 of 3).", counted down each second on its own, so nothing around it draws again. */
function RetryIn({ retry }: Readonly<{ retry: NonNullable<TurnEnding['retry']> }>) {
  return ` ${retryText(retry, useSecond())}.`;
}
