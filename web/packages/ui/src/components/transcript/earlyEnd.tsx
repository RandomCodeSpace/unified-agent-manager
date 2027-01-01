// How a turn ended early: its word, the cause and what to do.
import { Notice, type TurnState } from '@nodaic/chat';
import type { Tone } from '@nodaic/ui';
import { retryText } from '../../lib/failureWords';
import { EARLY_TONE, type TurnEnding } from '../../lib/transcript/turns';
import { useSecond } from '../common';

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
