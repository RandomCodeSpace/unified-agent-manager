// A turn's head draws again for what it reads, and only for that.
import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Item, TurnTiming } from '../../src/api';

// The head asks once a render how to find an item: a count of the asks is a count of its renders.
const drawn = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/components/Subagents', async (original) => {
  const actual = await original<typeof import('../../src/components/Subagents')>();
  return {
    ...actual,
    useLocateItem: () => {
      drawn.n++;
      return actual.useLocateItem();
    },
  };
});

const { Transcript } = await import('../../src/components/Transcript');
const { sameProps } = await import('../../src/components/transcript/shared');

test("an ended turn's head holds while the turn draws again for something else", () => {
  const items = [
    { id: 'u', kind: 'user', text: 'Edit it.', time: '2026-12-18T12:00:00Z' },
    {
      id: 'edit',
      kind: 'tool',
      time: '2026-12-18T12:00:01Z',
      tool: { name: 'edit', status: 'completed', path: '/w/a.go' },
    },
    { id: 'done', kind: 'assistant', text: 'Edited.', time: '2026-12-18T12:00:02Z' },
  ] as Item[];
  const turnTimings = [
    { id: 't', user_item_id: 'u', started_at: items[0].time, ended_at: '2026-12-18T12:00:04Z', state: 'completed' },
  ] as TurnTiming[];
  const draw = (planVersion: number, planPath?: string) => (
    <Transcript
      sessionId="s"
      workdir="/w"
      items={items}
      turnTimings={turnTimings}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      planVersion={planVersion}
      planPath={planPath}
      changedLine={false}
    />
  );
  const view = render(draw(1));
  const first = drawn.n;
  expect(first).toBeGreaterThan(0);
  view.rerender(draw(2));
  // The plan file is known, and the turn did not edit it: the count says the same.
  view.rerender(draw(2, '/state/plan.md'));
  expect(drawn.n).toBe(first);
  view.rerender(draw(2, '/w/a.go'));
  expect(drawn.n).toBeGreaterThan(first);
});

test('props compare by identity unless a rule says how, also one that only one side has', () => {
  type Props = { list: number[]; at: number; extra?: string };
  const list = { list: (a: number[], b: number[]) => a.join() === b.join() };
  const props: Props = { list: [1], at: 1 };
  expect(sameProps<Props>(props, { list: [1], at: 1 }, list)).toBe(true);
  expect(sameProps<Props>(props, { list: [1], at: 1 }, {})).toBe(false);
  expect(sameProps<Props>(props, { list: [2], at: 1 }, list)).toBe(false);
  expect(sameProps<Props>(props, { list: [1], at: 2 }, list)).toBe(false);
  expect(sameProps<Props>(props, { list: [1], at: 1, extra: 'new' }, list)).toBe(false);
});
