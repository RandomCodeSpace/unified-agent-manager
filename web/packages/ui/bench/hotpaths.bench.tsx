// Hot paths of a streaming reply on the mock's 2,000-item Thread (mock/data.ts perfTask):
//   pnpm --dir web exec vitest bench --run packages/ui/bench
// The reducer applies 1,000 deltas in 20 `updates` batches of 50 frames; the transcript helpers and
// the Transcript render run on the 150-item active window with the 2,000-item identity index.
import { render } from '@testing-library/react';
import { test } from 'vitest';
import type { Item, SessionDetail, UpdateData } from '../src/api';
import { replyEnds, thoughtEnds, Transcript } from '../src/components/Transcript';
import { foregroundItems, mergeByTime, summarizeTurn, type Entry } from '../src/lib/transcript';
import { isRealUserTurn } from '../src/lib/turnState';
import { perfTask } from '../src/mock/data';
import { initialState, reducer, type State } from '../src/state';

const COUNT = 2000;
const DELTAS = 1000;
const BATCH = 50;
/** Bounded runs: the slow paths take about a second each. */
const SLOW = { time: 1000, iterations: 10 };
const TIMEOUT = 300_000;

const task = perfTask('/w', COUNT);
const { agentItems: _agentItems, ...session } = task;
const detail: SessionDetail = { ...session, state: 'working', open: true };

/** The selected Thread after its snapshot, with the per-item seqs and body versions a long session holds, and a reply streaming. */
function streamingState(): State {
  let state = reducer(
    { ...initialState, selectedId: detail.id },
    { type: 'snapshot', data: { seq: 1, sessions: [detail], session: detail } as never },
  );
  const historyItemSeq = Object.fromEntries(state.detail!.items.map((item, i) => [item.id, 2 + i]));
  const bodyVersions = Object.fromEntries(task.items.map((item, i) => [JSON.stringify(['', item.id]), 2 + i]));
  state = { ...state, historyItemSeq, bodyVersions };
  const reply: Item = { id: 'stream', kind: 'assistant', time: new Date().toISOString(), text: '', partial: true };
  return reducer(state, {
    type: 'update',
    data: { name: 'item', seq: 5000, session_id: detail.id, item: reply, append: true } as UpdateData,
  });
}

const base = streamingState();
const batches: UpdateData[][] = Array.from({ length: DELTAS / BATCH }, (_, b) =>
  Array.from(
    { length: BATCH },
    (_, i) =>
      ({
        name: 'delta',
        seq: 5001 + b * BATCH + i,
        session_id: detail.id,
        item_id: 'stream',
        kind: 'assistant',
        text: 'token ',
      }) as UpdateData,
  ),
);

test('reducer', { timeout: TIMEOUT }, async ({ bench }) => {
  await bench(`${DELTAS} deltas in batches of ${BATCH} on a ${COUNT}-item Thread`, SLOW, () => {
    let state = base;
    for (const data of batches) state = reducer(state, { type: 'updates', data });
    if (!state.detail!.items.at(-1)!.text!.startsWith('token')) throw new Error('deltas lost');
  }).run();
});

const window = base.detail!.items;
const index = base.detail!.history_index!;
const timings = detail.turn_timings ?? [];
const turns = (() => {
  const out: Entry[][] = [];
  let group: Entry[] = [];
  for (const entry of mergeByTime(window, [])) {
    if (entry.item && isRealUserTurn(entry.item)) {
      if (group.length) out.push(group);
      group = [];
    } else group.push(entry);
  }
  if (group.length) out.push(group);
  return out;
})();

test('lib/transcript', { timeout: TIMEOUT }, async ({ bench }) => {
  await bench.compare(
    bench(`replyEnds over the ${index.length}-item index`, () => void replyEnds(index, timings, true)),
    bench(`thoughtEnds over the ${window.length}-item window`, () => void thoughtEnds(window)),
    bench('foregroundItems', () => void foregroundItems(window)),
    bench('mergeByTime', () => void mergeByTime(window, [])),
    bench(`summarizeTurn over ${turns.length} turns`, () => {
      for (const group of turns) summarizeTurn(group, { live: false });
    }),
  );
});

test('Transcript render', { timeout: TIMEOUT }, async ({ bench }) => {
  const props = {
    sessionId: detail.id,
    identityItems: index,
    turnTimings: [
      ...timings,
      {
        id: 'tt-stream',
        user_item_id: window.findLast(isRealUserTurn)?.id,
        started_at: new Date().toISOString(),
        state: 'working' as const,
      },
    ],
    interactions: [],
    subagents: [],
    live: true,
    working: true,
    liveCard: true,
    provider: 'copilot',
    workdir: '/w',
  };
  let items = window;
  const view = render(<Transcript {...props} items={items} />);
  await bench('one streamed delta re-renders the 150-item window', SLOW, () => {
    const last = items.at(-1)!;
    items = [...items.slice(0, -1), { ...last, text: `${last.text}token ` }];
    view.rerender(<Transcript {...props} items={items} />);
  }).run();
  view.unmount();
});
