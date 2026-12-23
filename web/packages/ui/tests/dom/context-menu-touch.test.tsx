import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AppContextValue } from '../../src/components/common/primitives';
import { ContextActions, useLazyContextMenu } from '../../src/components/ui/contextMenu';
import type { ActionItem } from '../../src/components/ui/menu';

// Base UI reads the platform once at load; on macOS a right-click, drag and release picks the item under the pointer.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
});

function Row({ items }: Readonly<{ items: ActionItem[] }>) {
  const context = useLazyContextMenu();
  return (
    <div {...context.shell} data-testid="row">
      Row
      {context.menu(<ContextActions items={items} />)}
    </div>
  );
}

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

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
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
  await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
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
  fireEvent.touchStart(row, { touches: [{ clientX: 20, clientY: 20 }] });
  await wait(600);
  const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' });
  // The row under the finger gets no click: it would open its thread. A lift later on is an ordinary one again.
  expect(fireEvent.touchEnd(row, { touches: [] })).toBe(false);
  // The click a browser may send for the lifted finger lands on the item the menu placed under it.
  fireEvent.click(item);
  await wait(50);
  expect(settle).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.pointerDown(item, { pointerType: 'touch' });
  fireEvent.click(item);
  await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.touchStart(row, { touches: [{ clientX: 20, clientY: 20 }] });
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
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
  await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20, button: 2 });
  const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' });
  // The release counts once the press has been held past Base UI's long-press delay.
  await wait(600);
  fireEvent.mouseUp(item, { clientX: 60, clientY: 80, button: 2 });
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
  expect(settle).toHaveBeenCalledTimes(1);
});

/** A row on a page of its own, right-clicked while the code of the menu comes in as `load` says. */
async function pressed(load: () => Promise<unknown>) {
  vi.resetModules();
  vi.doMock('../../src/components/ui/menu', load);
  const { ContextActions: Actions, useLazyContextMenu: useMenu } = await import('../../src/components/ui/contextMenu');
  const { AppProvider } = await import('../../src/components/common/primitives');
  const { DEFAULT_SETTINGS } = await import('../../src/state');
  function Target() {
    const context = useMenu();
    return (
      <div {...context.shell} data-testid="row">
        {context.menu(<Actions items={[{ key: 'settle', label: 'Settle', onSelect: () => {} }]} />)}
      </div>
    );
  }
  const lost = vi.fn();
  render(
    <AppProvider value={{ settings: DEFAULT_SETTINGS } as AppContextValue} onCodeLost={lost}>
      <Target />
    </AppProvider>,
  );
  fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 20, clientY: 30, button: 2 });
  return { lost };
}

test.each([
  ['a press', () => fireEvent.pointerDown(document.body)],
  ['a key', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
  ['a step back', () => fireEvent.popState(window)],
])('%s before the code of the menu is here drops the right-click', async (_, next) => {
  let come = () => {};
  const wait = new Promise<void>((resolve) => (come = resolve));
  let here: Promise<unknown> = wait;
  const load = () => (here = wait.then(() => vi.importActual('../../src/components/ui/menu')));
  await pressed(load);
  next();
  await act(async () => {
    come();
    await here;
  });
  // The menu's own code too, however long it takes: only then would the menu open.
  await act(async () => void (await vi.dynamicImportSettled()));
  expect(screen.queryByRole('menu')).toBeNull();
  // The next right-click has the code.
  fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 20, clientY: 30, button: 2 });
  expect(await screen.findByRole('menu')).toBeTruthy();
});

test('a right-click whose code does not come says so once, after a second try', async () => {
  const load = vi.fn(() => Promise.reject(new Error('a file of the last version')));
  const { lost } = await pressed(load);
  await waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
  expect(load).toHaveBeenCalledTimes(2);
});
