import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { PanelWidthButton, SidePanel } from '../../src/components/ui/side-panel';

afterEach(() => vi.restoreAllMocks());

function panel(inline = true, open = true, onClosed = vi.fn()) {
  return (
    <AppContext.Provider value={{ narrow: false } as AppContextValue}>
      <SidePanel id="changes" label="Changes" inline={inline} open={open} onClose={vi.fn()} onClosed={onClosed}>
        Changes
        <PanelWidthButton />
      </SidePanel>
    </AppContext.Provider>
  );
}

test('panel width still changes when the browser blocks storage', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Blocked', 'SecurityError');
  });
  render(panel());
  const handle = screen.getByRole('separator');
  // About half of the pane (1280px before it is measured): 52%, the conversation keeping its least room.
  expect(handle.getAttribute('aria-valuenow')).toBe('666');
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  expect(handle.getAttribute('aria-valuenow')).toBe('682');
});

test('removing the drag handle releases the page cursor and selection', () => {
  const { rerender } = render(panel());
  const handle = screen.getByRole('separator');
  handle.setPointerCapture = vi.fn();
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0 });
  expect(document.body.classList.contains('select-none')).toBe(true);
  rerender(panel(false));
  expect(document.body.classList.contains('cursor-col-resize')).toBe(false);
  expect(document.body.classList.contains('select-none')).toBe(false);
});

test('switching to a sheet during an inline exit completes the close', async () => {
  const closed = vi.fn();
  const { rerender } = render(panel(true, true, closed));
  rerender(panel(true, false, closed));
  rerender(panel(false, false, closed));
  await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
});

test('widen and restore are temporary, and a divider edit takes over while wide', () => {
  const key = 'uam.panel.changes';
  localStorage.setItem(key, '400');
  const { rerender } = render(panel());
  const handle = screen.getByRole('separator');
  const width = () => Number(handle.getAttribute('aria-valuenow'));
  expect(width()).toBe(400);
  const button = screen.getByRole('button', { name: 'Widen details' });
  fireEvent.click(button);
  expect(width()).toBeGreaterThan(400);
  expect(localStorage.getItem(key)).toBe('400');
  expect(screen.getByRole('button', { name: 'Restore details width' })).toBe(button);
  fireEvent.click(button);
  expect(width()).toBe(400);
  fireEvent.click(button);
  const wide = width();
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(width()).toBe(wide - 16);
  expect(localStorage.getItem(key)).toBe(String(width()));
  expect(screen.getByRole('button', { name: 'Widen details' })).toBe(button);
  fireEvent.doubleClick(handle);
  expect(width()).toBe(666);
  rerender(panel(false));
  expect(screen.queryByRole('button', { name: 'Widen details' })).toBeNull();
});

test('a divider click and a switch to a sheet keep the temporary width', () => {
  localStorage.removeItem('uam.panel.changes');
  const { rerender } = render(panel());
  fireEvent.click(screen.getByRole('button', { name: 'Widen details' }));
  const handle = screen.getByRole('separator');
  const width = handle.getAttribute('aria-valuenow');
  handle.setPointerCapture = vi.fn();
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 640 });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 640 });
  expect(localStorage.getItem('uam.panel.changes')).toBeNull();
  rerender(panel(false));
  rerender(panel());
  expect(screen.getByRole('complementary').style.getPropertyValue('--panel-w')).toBe(`${width}px`);
  fireEvent.click(screen.getByRole('button', { name: 'Restore details width' }));
  expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('666');
});

test('a panel can grow until the conversation keeps 380px, and shrink to 320px', () => {
  render(panel());
  const handle = screen.getByRole('separator');
  expect(handle.getAttribute('aria-valuemax')).toBe(String(1280 - 380));
  expect(handle.getAttribute('aria-valuemin')).toBe('320');
});
