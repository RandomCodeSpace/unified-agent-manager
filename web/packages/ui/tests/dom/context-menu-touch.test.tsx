import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppContextValue } from '../../src/components/common/primitives';
import { ContextActions, useLazyContextMenu } from '../../src/components/ui/contextMenu';
import type { ActionItem } from '../../src/components/ui/menu';

// Base UI reads the platform once at load; on macOS a right-click, drag and release picks the item under the pointer.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
});

// Time passes only where a test says so. Not clock.ts: it has the code of the menu.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Until all code that was asked for is here (or is not to come), and what it opens is on screen. */
const loaded = async () => {
  await act(async () => void (await vi.dynamicImportSettled()));
  await pass(50);
};
const menuItem = (name: string) => within(screen.getByRole('menu')).getByRole('menuitem', { name });
const touch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });

function Row({ items }: Readonly<{ items: ActionItem[] }>) {
  const context = useLazyContextMenu();
  return (
    <div {...context.shell} data-testid="row">
      Row
      {context.menu(<ContextActions items={items} />)}
    </div>
  );
}

test('a right-click made before the code of the menu is here opens it where it was made', async () => {
  const settle = vi.fn();
  render(<Row items={[{ key: 'settle', label: 'Settle', onSelect: settle }]} />);
  const row = screen.getByTestId('row');
  const places: number[][] = [];
  row.addEventListener('contextmenu', (e) => places.push([e.clientX, e.clientY]));
  const asked = fireEvent.contextMenu(row, { clientX: 20, clientY: 30, button: 2 });
  // The browser's own menu stays away meanwhile.
  expect(asked).toBe(false);
  expect(screen.queryByRole('menu')).toBeNull();
  await loaded();
  fireEvent.click(menuItem('Settle'));
  await pass(50);
  expect(settle).toHaveBeenCalledTimes(1);
  // The press itself, then the one the menu opens at.
  expect(places).toEqual([
    [20, 30],
    [20, 30],
  ]);
});

test('lifting the finger that long-pressed a row runs nothing under it; a new tap on an item runs it', async () => {
  await import('../../src/components/ui/menu');
  const settle = vi.fn();
  render(<Row items={[{ key: 'settle', label: 'Settle', onSelect: settle }]} />);
  const row = screen.getByTestId('row');
  fireEvent.touchStart(row, touch(20, 20));
  await pass(600);
  const item = menuItem('Settle');
  // The row under the finger gets no click: it would open its thread. A lift later on is an ordinary one again.
  expect(fireEvent.touchEnd(row, { touches: [] })).toBe(false);
  // The click a browser may send for the lifted finger lands on the item the menu placed under it.
  fireEvent.click(item);
  await pass(50);
  expect(settle).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.pointerDown(item, { pointerType: 'touch' });
  fireEvent.click(item);
  await pass(50);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.touchStart(row, touch(20, 20));
  expect(fireEvent.touchEnd(row, { touches: [] })).toBe(true);
});

test('a right-click menu runs an item on click, and on a right-click, drag and release', async () => {
  const settle = vi.fn();
  const archive = vi.fn();
  render(
    <Row
      items={[
        { key: 'settle', label: 'Settle', onSelect: settle },
        { key: 'archive', label: 'Archive', onSelect: archive },
      ]}
    />,
  );
  const row = screen.getByTestId('row');
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20, button: 2 });
  await loaded();
  fireEvent.click(menuItem('Settle'));
  await pass(50);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20, button: 2 });
  // The release counts once the press has been held past Base UI's long-press delay.
  await pass(600);
  fireEvent.mouseUp(menuItem('Archive'), { clientX: 60, clientY: 80, button: 2 });
  await pass(50);
  expect(archive).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledTimes(1);
});

/** A row on a page of its own, where the code of the menu comes in as `load` says. */
async function fresh(load: () => Promise<unknown>) {
  vi.resetModules();
  vi.doMock('../../src/components/ui/menu', load);
  const { ContextActions: Actions, useLazyContextMenu: useMenu } = await import('../../src/components/ui/contextMenu');
  const { AppProvider } = await import('../../src/components/common/primitives');
  const { DEFAULT_SETTINGS } = await import('../../src/state');
  const settle = vi.fn();
  function Target() {
    const context = useMenu();
    return (
      <div {...context.shell} data-testid="row">
        {context.menu(<Actions items={[{ key: 'settle', label: 'Settle', onSelect: settle }]} />)}
      </div>
    );
  }
  const lost = vi.fn();
  render(
    <AppProvider value={{ settings: DEFAULT_SETTINGS } as AppContextValue} onCodeLost={lost}>
      <Target />
    </AppProvider>,
  );
  return { row: screen.getByTestId('row'), lost, settle };
}

/** The code of the menu, which stays away until `come`. */
function awaited() {
  let arrive = () => {};
  const wait = new Promise<void>((resolve) => (arrive = resolve));
  const load = () => wait.then(() => vi.importActual('../../src/components/ui/menu'));
  return {
    load,
    come: async () => {
      arrive();
      await loaded();
    },
  };
}

test.each([
  ['a press', () => fireEvent.pointerDown(document.body)],
  ['a key', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
  ['a step back', () => fireEvent.popState(window)],
])('%s before the code of the menu is here drops the right-click', async (_, next) => {
  const code = awaited();
  const { row } = await fresh(code.load);
  fireEvent.contextMenu(row, { clientX: 20, clientY: 30, button: 2 });
  next();
  await code.come();
  expect(screen.queryByRole('menu')).toBeNull();
  // The next right-click has the code.
  fireEvent.contextMenu(row, { clientX: 20, clientY: 30, button: 2 });
  await pass(50);
  expect(screen.getByRole('menu')).toBeTruthy();
});

test('a right-click whose code does not come says so once, after a second try', async () => {
  const load = vi.fn(() => Promise.reject(new Error('a file of the last version')));
  const { row, lost } = await fresh(load);
  fireEvent.contextMenu(row, { clientX: 20, clientY: 30, button: 2 });
  await loaded();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(2);
});

describe('the first long press, before the code of the menu is here', () => {
  test.each([
    ['iOS has no right-click for it', null],
    ['Android has one, before the code', 'before'],
    ['Android has one, after the code', 'after'],
  ])('opens the menu, and its lift is no press: %s', async (_, rightClick) => {
    const code = awaited();
    const { row, settle } = await fresh(code.load);
    fireEvent.touchStart(row, touch(20, 20));
    await pass(300);
    if (rightClick === 'before') fireEvent.contextMenu(row);
    await code.come();
    if (rightClick === 'after') fireEvent.contextMenu(row);
    await pass(600);
    const item = menuItem('Settle');
    expect(fireEvent.touchEnd(row, { touches: [] })).toBe(false);
    fireEvent.click(item);
    await pass(50);
    expect(settle).not.toHaveBeenCalled();
    fireEvent.pointerDown(item, { pointerType: 'touch' });
    fireEvent.click(item);
    await pass(50);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['lifted', (row: HTMLElement) => void expect(fireEvent.touchEnd(row, { touches: [] })).toBe(true)],
    ['taken over by the browser', (row: HTMLElement) => void fireEvent.touchCancel(row, { touches: [] })],
    ['moved on, as to scroll', (row: HTMLElement) => void fireEvent.touchMove(row, touch(20, 60))],
  ])('opens nothing for a finger that was %s', async (_, next) => {
    const code = awaited();
    const { row } = await fresh(code.load);
    fireEvent.touchStart(row, touch(20, 20));
    next(row);
    await code.come();
    await pass(1000);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
