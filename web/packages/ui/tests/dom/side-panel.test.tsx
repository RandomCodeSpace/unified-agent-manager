import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { SidePanel } from '../../src/components/ui/side-panel';

afterEach(() => vi.restoreAllMocks());

function panel(inline = true, open = true, onClosed = vi.fn()) {
  return (
    <AppContext.Provider value={{ narrow: false } as AppContextValue}>
      <SidePanel id="changes" label="Changes" inline={inline} open={open} onClose={vi.fn()} onClosed={onClosed}>
        Changes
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
  expect(handle.getAttribute('aria-valuenow')).toBe('440');
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(handle.getAttribute('aria-valuenow')).toBe('424');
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
