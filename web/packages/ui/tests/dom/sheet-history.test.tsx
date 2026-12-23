// The history entries of open sheets on a phone (lib/sheetHistory.ts): Back closes the top one, and a closed one leaves none.
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onSheetsPopstate, settleSheets, useBackCloses, writeView } from '../../src/lib/sheetHistory';
import { useHashRoute } from '../../src/lib/useHashRoute';

/** The tab's history: `go` lands later, as a browser's does. */
let stack: unknown[];
let at: number;
let phone: boolean;
let listeners: Set<() => void>;
/** The window becomes a phone's, or stops being one. */
const becomes = (is: boolean) => {
  phone = is;
  for (const change of [...listeners]) change();
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  stack = ['home', 'view'];
  at = 1;
  phone = true;
  listeners = new Set();
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        get matches() {
          return phone;
        },
        media: query,
        addEventListener: (_: string, change: () => void) => listeners.add(change),
        removeEventListener: (_: string, change: () => void) => listeners.delete(change),
      }) as unknown as MediaQueryList,
  );
  vi.spyOn(history, 'state', 'get').mockImplementation(() => stack[at]);
  vi.spyOn(history, 'length', 'get').mockImplementation(() => stack.length);
  vi.spyOn(history, 'replaceState').mockImplementation((state) => {
    stack[at] = state;
  });
  vi.spyOn(history, 'pushState').mockImplementation((state) => {
    stack.splice(++at, Infinity, state);
  });
  vi.spyOn(history, 'go').mockImplementation((by = 0) => {
    // Past an end of the history a browser does nothing, and says nothing.
    if (!(at + by in stack)) return;
    window.setTimeout(() => {
      at += by;
      onSheetsPopstate();
    }, 5);
  });
});
afterEach(async () => {
  cleanup();
  await settled();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const settled = () =>
  act(async () => {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
  });
/** The owner presses Back or Forward. */
const press = async (by: number) => {
  history.go(by);
  await settled();
};

function Sheet({ open, onClose }: Readonly<{ open: boolean; onClose: () => void }>) {
  useBackCloses(open, onClose);
  return null;
}
const entry = (n: number) => ({ sheets: n });

test('each open sheet has an entry; Back closes the top one, and a sheet closed otherwise takes its entry back', async () => {
  const closed: string[] = [];
  let open = { drawer: true, search: true };
  const sheets = () => (
    <StrictMode>
      <Sheet
        open={open.drawer}
        onClose={() => {
          closed.push('drawer');
          open = { ...open, drawer: false };
        }}
      />
      <Sheet
        open={open.search}
        onClose={() => {
          closed.push('search');
          open = { ...open, search: false };
        }}
      />
    </StrictMode>
  );
  const page = render(sheets());
  await settled();
  expect(stack).toEqual(['home', 'view', entry(1), entry(2)]);

  history.go(-1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5);
    page.rerender(sheets());
  });
  await settled();
  expect(closed).toEqual(['search']);
  expect(at).toBe(2);

  // The X, Esc or a tap outside: the entry goes, and Forward onto what is left of it comes straight back.
  open = { drawer: false, search: false };
  page.rerender(sheets());
  await settled();
  expect(at).toBe(1);
  expect(closed).toEqual(['search']);
  await press(1);
  expect(at).toBe(1);
});

test('a sheet that gives way to another keeps the entry, and one that will not close gets it again', async () => {
  const page = render(
    <>
      <Sheet open onClose={() => {}} />
      <Sheet open={false} onClose={() => {}} />
    </>,
  );
  await settled();
  page.rerender(
    <>
      <Sheet open={false} onClose={() => {}} />
      <Sheet open onClose={() => {}} />
    </>,
  );
  await settled();
  expect(history.pushState).toHaveBeenCalledTimes(1);
  expect(history.go).not.toHaveBeenCalled();
  await press(-1);
  expect(stack).toEqual(['home', 'view', entry(1)]);
  expect(at).toBe(2);
});

test("a move to another view takes the entries of the sheets that close with it, and its own follows the view's", async () => {
  const page = render(<Sheet open onClose={() => {}} />);
  await settled();
  page.rerender(<Sheet open={false} onClose={() => {}} />);
  writeView(() => history.pushState('next', ''));
  writeView(() => history.pushState('after', ''));
  expect(stack).toEqual(['home', 'view', entry(1)]);
  await settled();
  expect(stack).toEqual(['home', 'view', 'next', 'after']);
  writeView(() => history.pushState('last', ''));
  expect(stack.at(-1)).toBe('last');
});

test('a desktop dialog has no entry, and a reload on a sheet returns to the view', async () => {
  phone = false;
  render(<Sheet open onClose={() => {}} />);
  await settled();
  expect(stack).toEqual(['home', 'view']);
  stack.push(entry(1));
  at = 2;
  settleSheets();
  await settled();
  expect(at).toBe(1);
});

test.each(['push', 'replace'] as const)(
  'a move to another view (%s) while one of two sheets gives its entry back lands on the entry of the view',
  async (how) => {
    const sheets = (page: boolean, menu: boolean) => (
      <>
        <Sheet open={page} onClose={() => {}} />
        <Sheet open={menu} onClose={() => {}} />
      </>
    );
    const view = render(sheets(true, true));
    await settled();
    expect(stack).toEqual(['home', 'view', entry(1), entry(2)]);
    // The menu closes: its step back is on its way as its choice leaves the page under it.
    view.rerender(sheets(true, false));
    await act(async () => {});
    expect(history.go).toHaveBeenCalledTimes(1);
    view.rerender(sheets(false, false));
    writeView(() => (how === 'push' ? history.pushState('next', '') : history.replaceState('next', '')));
    await settled();
    expect(stack.slice(0, at + 1)).toEqual(how === 'push' ? ['home', 'view', 'next'] : ['home', 'next']);
  },
);

test('a move to another Thread stays while the entries of two sheets go one after the other', async () => {
  vi.mocked(history.go).mockImplementation((by = 0) => {
    window.setTimeout(() => {
      at += by;
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, 5);
  });
  vi.mocked(history.pushState).mockImplementation((state, _, url) => {
    stack.splice(++at, Infinity, state);
    if (url) window.location.hash = new URL(url, window.location.href).hash;
  });
  const select = vi.fn();
  const pushView = { current: false };
  function View({ id, page = false, menu = false }: Readonly<{ id: string; page?: boolean; menu?: boolean }>) {
    const none = () => {};
    useHashRoute({
      pushView,
      selectedId: id,
      shownAgent: null,
      settingsOpen: false,
      routinesFor: null,
      newTaskFor: null,
      select,
      showSettings: none,
      showRoutines: none,
      startTask: none,
      setAgentView: none,
    });
    useBackCloses(page, none);
    useBackCloses(menu, none);
    return null;
  }
  window.location.hash = '#task=a';
  const view = render(<View id="a" page menu />);
  await settled();
  view.rerender(<View id="a" page />);
  await act(async () => {});
  expect(history.go).toHaveBeenCalledTimes(1);
  pushView.current = true;
  view.rerender(<View id="b" />);
  await settled();
  // The first step lands on an entry that still has the address of the Thread before.
  expect(select).not.toHaveBeenCalled();
  expect(window.location.hash).toBe('#task=b');
  expect(stack).toEqual(['home', 'view', null]);
});

test('a sheet that is open while the window becomes a phone gets an entry, and gives it back as the window grows', async () => {
  phone = false;
  const onClose = vi.fn();
  const page = render(<Sheet open onClose={onClose} />);
  await settled();
  expect(stack).toEqual(['home', 'view']);
  act(() => becomes(true));
  await settled();
  expect(stack).toEqual(['home', 'view', entry(1)]);
  act(() => becomes(false));
  await settled();
  expect(at).toBe(1);
  act(() => becomes(true));
  await settled();
  await press(-1);
  expect(onClose).toHaveBeenCalledTimes(1);
  page.unmount();
  expect(listeners.size).toBe(0);
});

test('a duplicated tab, which has the state of a sheet and no entry before it, still follows the view', async () => {
  stack = [entry(1)];
  at = 0;
  settleSheets();
  await settled();
  expect(stack).toEqual([null]);
  writeView(() => history.pushState('next', ''));
  expect(stack).toEqual([null, 'next']);
});

test('a step back that never lands ends after a while, and what the view wrote meanwhile comes then', async () => {
  // Forward entries make the history long enough, but there is nothing before this one.
  stack = [entry(1), 'forward'];
  at = 0;
  settleSheets();
  writeView(() => history.replaceState('next', ''));
  await settled();
  expect(stack[0]).toEqual(entry(1));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(stack[at]).toBe('next');
  writeView(() => history.pushState('after', ''));
  expect(stack).toEqual(['next', 'after']);
});

test('a link opened while the page still starts shows its Thread, and the first view is not written over it', async () => {
  const none = vi.fn();
  const select = vi.fn();
  const pushView = { current: false };
  function View() {
    useHashRoute({
      pushView,
      selectedId: null,
      shownAgent: null,
      settingsOpen: false,
      routinesFor: null,
      newTaskFor: null,
      select,
      showSettings: none,
      showRoutines: none,
      startTask: none,
      setAgentView: none,
    });
    // After the first render has read the address, before the page listens to it.
    useLayoutEffect(() => {
      window.location.hash = '#task=late';
    }, []);
    return null;
  }
  window.location.hash = '';
  render(<View />);
  expect(history.replaceState).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith('late');
  await settled();
});
