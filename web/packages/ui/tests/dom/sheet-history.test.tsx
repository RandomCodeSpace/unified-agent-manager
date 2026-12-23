// The history entries of open sheets on a phone (lib/sheetHistory.ts): Back closes the top one, and a closed one leaves none.
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onSheetsPopstate, settleSheets, useBackCloses, writeView } from '../../src/lib/sheetHistory';

/** The tab's history: `go` lands later, as a browser's does. */
let stack: unknown[];
let at: number;
let phone: boolean;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  stack = ['home', 'view'];
  at = 1;
  phone = true;
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: phone, media: query }) as MediaQueryList);
  vi.spyOn(history, 'state', 'get').mockImplementation(() => stack[at]);
  vi.spyOn(history, 'pushState').mockImplementation((state) => {
    stack.splice(++at, Infinity, state);
  });
  vi.spyOn(history, 'go').mockImplementation((by = 0) => {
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
