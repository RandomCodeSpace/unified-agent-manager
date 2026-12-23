import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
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
  const asked = fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 20, clientY: 20, button: 2 });
  // The browser's own menu stays away meanwhile.
  expect(asked).toBe(false);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
  await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
});

test('lifting the finger that long-pressed a row runs nothing under it; a new tap on an item runs it', async () => {
  await import('../../src/components/ui/menu');
  const settle = vi.fn();
  render(<Row items={[{ key: 'settle', label: 'Settle', onSelect: settle }]} />);
  const row = screen.getByTestId('row');
  fireEvent.touchStart(row, { touches: [{ clientX: 20, clientY: 20 }] });
  await wait(600);
  const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' });
  fireEvent.touchEnd(row, { touches: [] });
  // The click a browser may send for the lifted finger lands on the item the menu placed under it.
  fireEvent.click(item);
  await wait(50);
  expect(settle).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.pointerDown(item, { pointerType: 'touch' });
  fireEvent.click(item);
  await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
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
