// What is open beside a Thread holds still while the conversation streams, on a slow remote desktop above all.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { seed } from '../../src/mock/data';
import { log, openFromMenu, openTask, openWhole, wide } from './render';

/** How often each tab, a tab's line and the row of tabs, the rows of the diff and the code of a file were drawn. */
const drawn = vi.hoisted(() => ({ count: {} as Record<string, number> }));
const rowsOf = vi.hoisted(() => new Set<unknown>());
const counted = vi.hoisted(() => (name: string) => {
  drawn.count[name] = (drawn.count[name] ?? 0) + 1;
});
vi.mock('../../src/components/Changes', async (original) => {
  const actual = await original<typeof import('../../src/components/Changes')>();
  return {
    ...actual,
    ChangesSheet: (props: Parameters<typeof actual.ChangesSheet>[0]) => {
      counted('Changes');
      return actual.ChangesSheet(props);
    },
  };
});
vi.mock('../../src/components/FilePreview', async (original) => {
  const actual = await original<typeof import('../../src/components/FilePreview')>();
  return {
    ...actual,
    FilePreview: (props: Parameters<typeof actual.FilePreview>[0]) => {
      counted(`File ${props.target.name}`);
      return actual.FilePreview(props);
    },
  };
});
vi.mock('../../src/components/ui/side-panel', async (original) => {
  const actual = await original<typeof import('../../src/components/ui/side-panel')>();
  return {
    ...actual,
    PanelBar: (props: Parameters<typeof actual.PanelBar>[0]) => {
      counted('head');
      return actual.PanelBar(props);
    },
  };
});
vi.mock('../../src/components/task/ThreadTabs', async (original) => {
  const actual = await original<typeof import('../../src/components/task/ThreadTabs')>();
  return {
    ...actual,
    ThreadTabs: (props: Parameters<typeof actual.ThreadTabs>[0]) => {
      counted('tabs');
      return actual.ThreadTabs(props);
    },
  };
});
// Nodaic draws the lines of a file again only for new hunks: the ones it was given are kept here.
vi.mock('@nodaic/ui', async (original) => {
  const actual = await original<typeof import('@nodaic/ui')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    CodeFiles: (props: Parameters<typeof actual.CodeFiles>[0]) => {
      counted('lines');
      const files = props.groups?.flatMap((group) => group.files) ?? props.files ?? [];
      for (const file of files) if ('hunks' in file) rowsOf.add(file.hunks);
      return createElement(actual.CodeFiles, props);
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

/** t1 with Changes, and one of its files whole in Files, both at rest. */
async function twoTabs() {
  wide();
  const { mock, user } = await openTask('t1');
  const diffs = vi.spyOn(api, 'changeFile');
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  await openWhole(user, path);
  const file = await screen.findByRole('tabpanel', { name: 'Files' });
  await within(file).findByText(/^1 of \d/);
  // The colours of the code come later, and draw it again. It is at rest once nothing was drawn for ten frames.
  await import('../../src/lib/highlight');
  for (let still = 0, was = ''; still < 10;) {
    await frame();
    const now = JSON.stringify(drawn.count);
    still = now === was ? still + 1 : 0;
    was = now;
  }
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
    await waitFor(() =>
      expect(document.querySelector('.nd-conversation-view')!.textContent).toContain(` ${from + 24}`),
    );
    return drawn.count;
  };
  expect(await stream(100)).toEqual({});
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  await frame(200);
  expect(await stream(200)).toEqual({});
  await user.click(screen.getByRole('tab', { name: 'Files' }));
  expect(await screen.findByText(/^1 of \d/)).toBeTruthy();
  await frame(200);
  expect(await stream(300)).toEqual({});
  await user.click(screen.getByRole('tab', { name: /^Work/ }));
  await frame(200);
  expect(await stream(400)).toEqual({});
  expect(diffs).toHaveBeenCalledTimes(read);
});

test('a press on a tab draws the panel that comes and the one that leaves once each', async () => {
  const { user } = await twoTabs();
  drawn.count = {};
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Changes/ }));
  await frame(100);
  expect(drawn.count['File redraw_test.go']).toBe(1);
  expect(drawn.count.Changes).toBe(1);
});

test('another fact of the thread draws the panel in front, and leaves the rows of its diff alone', async () => {
  const { mock, user } = await twoTabs();
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  await frame(200);
  drawn.count = {};
  const before = new Set(rowsOf);
  const session = seed().tasks.find((t) => t.id === 't1')!;
  mock.broadcast('session', { session: { ...session, artifacts: 7 } });
  await waitFor(() => expect(drawn.count.Changes).toBeGreaterThan(0));
  await frame(100);
  expect(before.size).toBeGreaterThan(0);
  expect([...rowsOf].filter((hunks) => !before.has(hunks))).toEqual([]);
});
