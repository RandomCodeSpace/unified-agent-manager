// The status line renders only when what it says changes: a streamed thought or a command's output renders it not.
import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Item, SessionDetail, TurnTiming } from '../../src/api';

// The line reads the background commands on every render of it: a count of these reads is a count of the line's renders.
const reads = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/lib/subagents', async (original) => {
  const actual = await original<typeof import('../../src/lib/subagents')>();
  return {
    ...actual,
    backgroundCommands: (...args: Parameters<typeof actual.backgroundCommands>) => {
      reads.n++;
      return actual.backgroundCommands(...args);
    },
  };
});

const { StatusLine, statusLine } = await import('../../src/components/StatusLine');

const timing = { id: 'turn', user_item_id: 'u1', state: 'working', started_at: '2026-09-28T12:00:00Z' } as TurnTiming;
const base = {
  id: 't',
  state: 'working',
  interactions: [],
  subagents: [],
  turn_timings: [timing],
  turn_activity: { todos: { known: false } },
} as unknown as SessionDetail;
const draw = (items: Item[]) => {
  const session = { ...base, items, recent_items: items } as SessionDetail;
  return <StatusLine line={statusLine(session, true, false)} session={session} hidden={false} />;
};

test('a streamed thought and command output leave the status line alone', () => {
  const thought = (text: string): Item => ({ id: 'r', kind: 'reasoning', time: timing.started_at, text });
  const command = (tail: string[]): Item =>
    ({
      id: 'c',
      kind: 'tool',
      time: timing.started_at,
      tool: { name: 'bash', status: 'running', tail },
    }) as unknown as Item;
  const view = render(draw([thought('Look')]));
  const first = reads.n;
  expect(first).toBeGreaterThan(0);
  view.rerender(draw([thought('Looking at the files')]));
  view.rerender(draw([thought('Looking at the files'), command(['ok 1'])]));
  view.rerender(draw([thought('Looking at the files'), command(['ok 1', 'ok 2'])]));
  expect(reads.n).toBe(first);
  // What it says does change it.
  view.rerender(<StatusLine line={null} session={{ ...base, items: [] } as SessionDetail} hidden={false} />);
  expect(reads.n).toBeGreaterThan(first);
});
