// The code of a Thread's view: when it is asked for, asked for again, and what an attempt that is over may still say.
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useThreadViews, type ThreadViews } from '../../src/lib/useThreadViews';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const code = { Task: 'Task', NewTaskPane: 'NewTaskPane' } as unknown as ThreadViews;

/** The hook on a page, with each load it starts in the test's hands. */
function page(first: Partial<Parameters<typeof useThreadViews>[0]> = {}) {
  vi.stubGlobal('requestIdleCallback', (run: () => void) => (run(), 1));
  vi.stubGlobal('cancelIdleCallback', () => {});
  const lost = vi.fn();
  const loads: { come: () => Promise<void>; fail: () => Promise<void> }[] = [];
  const load = () =>
    new Promise<ThreadViews>((resolve, reject) =>
      loads.push({
        come: () => act(async () => resolve(code)),
        fail: () => act(async () => reject(new Error('no answer'))),
      }),
    );
  let props: Parameters<typeof useThreadViews>[0] = {
    wanted: null,
    dialog: false,
    loaded: true,
    connected: true,
    onLost: lost,
    ...first,
  };
  const hook = renderHook((p: typeof props) => useThreadViews(p, load), { initialProps: props });
  return {
    loads,
    lost,
    now: () => hook.result.current,
    set: (next: Partial<typeof props>) => hook.rerender((props = { ...props, ...next })),
  };
}

test('a load that failed is tried again when the connection is back, and when another Thread is chosen', async () => {
  const { loads, now, set } = page({ wanted: 'a' });
  expect(loads).toHaveLength(1);
  await loads[0].fail();
  expect(now().failed).toBe(true);
  // The connection goes, and comes back: each is news about the service. While a try runs, nothing says it failed.
  set({ connected: false });
  await loads[1].fail();
  expect(now().failed).toBe(true);
  set({ connected: true });
  expect(loads).toHaveLength(3);
  expect(now().failed).toBe(false);
  await loads[2].fail();
  set({ wanted: 'b' });
  expect(loads).toHaveLength(4);
  expect(now().failed).toBe(false);
  await loads[3].fail();
  set({ wanted: 'new 1' });
  await loads[4].come();
  expect(now()).toMatchObject({ views: code, failed: false });
  // Here once, it is not asked for again.
  set({ wanted: 'c', connected: false });
  expect(loads).toHaveLength(5);
});

test('Try again asks for the code first, and calls it lost only when the service is there and has it not', async () => {
  const { loads, lost, now, set } = page({ wanted: 'a', connected: false });
  await loads[0].fail();
  act(() => now().retry());
  expect(loads).toHaveLength(2);
  expect(now().failed).toBe(false);
  // Without the service it may only be late: Try again stays.
  await loads[1].fail();
  expect(lost).not.toHaveBeenCalled();
  expect(now().failed).toBe(true);
  act(() => now().retry());
  await loads[2].fail();
  expect(now().failed).toBe(true);
  set({ connected: true });
  // Its own try after the connection is back is not a press.
  await loads[3].fail();
  expect(lost).not.toHaveBeenCalled();
  expect(now().failed).toBe(true);
  act(() => now().retry());
  expect(lost).not.toHaveBeenCalled();
  await loads[4].fail();
  expect(lost).toHaveBeenCalledTimes(1);
  // The page may stay, for unsent text on it: the view still says that it failed.
  expect(now().failed).toBe(true);
});

test('a press whose try was overtaken by another view does not call the code lost', async () => {
  const { loads, lost, now, set } = page({ wanted: 'a' });
  await loads[0].fail();
  act(() => now().retry());
  set({ wanted: 'b' });
  await loads[1].fail();
  expect(lost).not.toHaveBeenCalled();
  expect(now().failed).toBe(false);
  await loads[2].come();
  expect(now().views).toBe(code);
});

test('a load that is over changes nothing for the one after it', async () => {
  // Ahead of need, then needed: the first fails last.
  const { loads, now, set } = page();
  expect(loads).toHaveLength(1);
  set({ wanted: 'a' });
  await loads[1].fail();
  expect(now().failed).toBe(true);
  await loads[0].fail();
  expect(now().failed).toBe(true);
  // One Thread, then another: the first fails while the second loads.
  set({ wanted: 'b' });
  set({ wanted: 'c' });
  await loads[2].fail();
  expect(now().failed).toBe(false);
  await loads[3].fail();
  expect(now().failed).toBe(true);
});

test('a view that waits another time says nothing of its failure before, while its new try runs', async () => {
  const { loads, now, set } = page({ wanted: 'search' });
  await loads[0].fail();
  expect(now().failed).toBe(true);
  set({ wanted: null });
  set({ wanted: 'search' });
  expect(loads).toHaveLength(3);
  expect(now().failed).toBe(false);
  await loads[2].fail();
  expect(now().failed).toBe(true);
});

test('ahead of need the code is asked for once the page is up, and a failure then is said by nobody', async () => {
  const { loads, now, set } = page({ loaded: false });
  expect(loads).toHaveLength(0);
  set({ loaded: true });
  expect(loads).toHaveLength(1);
  await loads[0].fail();
  expect(now().failed).toBe(false);
  set({ wanted: 'a' });
  await loads[1].come();
  expect(now().views).toBe(code);
});

test.each([true, false])('a dialog is asked for twice at once, and is then lost, connected: %s', async (connected) => {
  const { loads, lost, set } = page({ connected });
  // Ahead of need nothing waits: one try, and nothing is lost.
  await loads[0].fail();
  expect(loads).toHaveLength(1);
  set({ dialog: true });
  await loads[1].fail();
  expect(lost).not.toHaveBeenCalled();
  await loads[2].fail();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(loads).toHaveLength(3);
});

test('a dialog pressed over a view whose code did not load asks for it again', async () => {
  const { loads, now, set } = page({ wanted: 'a' });
  await loads[0].fail();
  set({ dialog: true });
  await loads[1].come();
  expect(now().views).toBe(code);
});
