// What is open beside a Thread holds still while the conversation streams, on a slow remote desktop above all.
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { useResizable } from '../../src/lib/useResizable';
import { seed } from '../../src/mock/data';
import { changedRow, log, openFromMenu, openTask, wide } from './render';

/** How often each panel, a panel's head and its row of tabs, the rows of the diff and the code of a file were drawn. */
const drawn = vi.hoisted(() => ({ count: {} as Record<string, number> }));
const counted = vi.hoisted(() => (name: string) => {
  drawn.count[name] = (drawn.count[name] ?? 0) + 1;
});
vi.mock('../../src/components/ui/side-panel', async (original) => {
  const actual = await original<typeof import('../../src/components/ui/side-panel')>();
  return {
    ...actual,
    SidePanel: (props: Parameters<typeof actual.SidePanel>[0]) => {
      counted(props.label);
      return actual.SidePanel(props);
    },
    PanelHeader: (props: Parameters<typeof actual.PanelHeader>[0]) => {
      counted('head');
      return actual.PanelHeader(props);
    },
  };
});
vi.mock('../../src/components/task/TabStrip', async (original) => {
  const actual = await original<typeof import('../../src/components/task/TabStrip')>();
  return {
    ...actual,
    TabStrip: (props: Parameters<typeof actual.TabStrip>[0]) => {
      counted('tabs');
      return actual.TabStrip(props);
    },
  };
});
vi.mock('../../src/components/changes/hunk', async (original) => {
  const actual = await original<typeof import('../../src/components/changes/hunk')>();
  return {
    ...actual,
    renderHunk: (...args: Parameters<typeof actual.renderHunk>) => {
      counted('diff');
      return actual.renderHunk(...args);
    },
  };
});
vi.mock('../../src/components/CodeView', async (original) => {
  const actual = await original<typeof import('../../src/components/CodeView')>();
  return {
    ...actual,
    CodeView: (props: Parameters<typeof actual.CodeView>[0]) => {
      counted('code');
      return actual.CodeView(props);
    },
  };
});

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Past the next animation frame, where queued deltas land, and the render after it. */
const frame = (ms = 25) => act(() => vi.advanceTimersByTimeAsync(ms));
const path = 'internal/vterm/redraw_test.go';

/** t1 with Changes on a file, and that file whole in a second tab, both at rest. */
async function twoTabs() {
  wide();
  const { mock, user } = await openTask('t1');
  const diffs = vi.spyOn(api, 'changeFile');
  await openFromMenu(user, /^Changes/);
  const changes = within(await screen.findByRole('complementary', { name: 'Changes' }));
  await user.click(await changedRow(path));
  await user.click(await changes.findByRole('button', { name: `Open ${path}` }));
  const file = await screen.findByRole('complementary', { name: 'Preview redraw_test.go' });
  await within(file).findByText(/^Change 1 of/);
  mock.broadcast('item', {
    session_id: 't1',
    append: true,
    item: { id: 'streamed', kind: 'assistant', time: new Date().toISOString(), text: 'Word' },
  });
  await log().findByText('Word');
  await frame(200);
  return { mock, user, diffs };
}

test('streamed words draw no panel, whichever tab is in front, and no tab reads its diff again', async () => {
  const { mock, user, diffs } = await twoTabs();
  const read = diffs.mock.calls.length;
  const stream = async (from: number) => {
    drawn.count = {};
    for (let i = from; i < from + 25; i++) {
      mock.broadcast('delta', { session_id: 't1', item_id: 'streamed', kind: 'assistant', text: ` ${i}` });
      await frame();
    }
    await waitFor(() => expect(document.querySelector('[role="log"]')!.textContent).toContain(` ${from + 24}`));
    return drawn.count;
  };
  expect(await stream(100)).toEqual({});
  await user.click(screen.getByRole('tab', { name: 'Changes' }));
  await frame(200);
  expect(await stream(200)).toEqual({});
  await user.click(screen.getByRole('tab', { name: 'redraw_test.go' }));
  expect(await screen.findByText(/^Change 1 of/)).toBeTruthy();
  await frame(200);
  expect(await stream(300)).toEqual({});
  await user.click(screen.getByRole('tab', { name: 'Work' }));
  await frame(200);
  expect(await stream(400)).toEqual({});
  expect(diffs).toHaveBeenCalledTimes(read);
});

test('a press on a tab draws the panel that comes and the one that leaves once each', async () => {
  const { user } = await twoTabs();
  drawn.count = {};
  await user.click(screen.getByRole('tab', { name: 'Changes' }));
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Changes' }));
  await frame(100);
  expect(drawn.count['Preview redraw_test.go']).toBe(1);
  expect(drawn.count.Changes).toBe(1);
});

test('another fact of the thread draws the panel in front, and leaves the rows of its diff alone', async () => {
  const { mock, user } = await twoTabs();
  await user.click(screen.getByRole('tab', { name: 'Changes' }));
  await frame(200);
  drawn.count = {};
  const session = seed().tasks.find((t) => t.id === 't1')!;
  mock.broadcast('session', { session: { ...session, artifacts: 7 } });
  await waitFor(() => expect(drawn.count.Changes).toBeGreaterThan(0));
  await frame(100);
  expect(drawn.count.diff).toBeUndefined();
});

test('the width of the panels is one value until it changes', () => {
  const { result, rerender } = renderHook(() => useResizable('changes', 600));
  const first = result.current;
  rerender();
  expect(result.current).toBe(first);
  act(() => first.toggleWide());
  expect(result.current).not.toBe(first);
});
