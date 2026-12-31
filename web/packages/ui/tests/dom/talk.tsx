import type { ComponentProps } from 'react';
import type { Item, TurnTiming } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { LivePlace, useDocked, useLiveDock } from '../../src/components/transcript/liveLine';

/** The conversation, over the part of the message field that opens the steps of the running turn. */
export function Talk(props: Readonly<ComponentProps<typeof Transcript>>) {
  const dock = useLiveDock();
  const { open } = useDocked(dock);
  return (
    <LivePlace value={dock}>
      <Transcript {...props} />
      <div ref={dock.setSheet} data-live-sheet="" />
      {open !== null && (
        <button type="button" aria-expanded={open} onClick={() => dock.openSteps(!open)}>
          Show the steps
        </button>
      )}
    </LivePlace>
  );
}

const START = Date.UTC(2026, 9, 8, 9, 59);
const at = (s: number) => new Date(START + s * 1000).toISOString();

/** One turn, in which the agent did `items`, and answered when it is over (not `live`). */
export function OneTurn({
  items,
  live = false,
  ...rest
}: Readonly<{ items: Item[]; live?: boolean } & Partial<ComponentProps<typeof Transcript>>>) {
  const timing: TurnTiming = live
    ? { id: 't', user_item_id: 'u', started_at: at(0), state: 'working' }
    : { id: 't', user_item_id: 'u', started_at: at(0), ended_at: at(600), state: 'completed' };
  return (
    <Talk
      sessionId="s"
      workdir="/w"
      provider="copilot"
      items={[
        { id: 'u', kind: 'user', time: at(0), text: 'Do it.' },
        ...items,
        ...(live ? [] : [{ id: 'a', kind: 'assistant', time: at(600), text: 'It is done.' } as Item]),
      ]}
      turnTimings={[timing]}
      interactions={[]}
      subagents={[]}
      live={live}
      working={live}
      {...rest}
    />
  );
}
