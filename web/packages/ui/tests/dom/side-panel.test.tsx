import { Activity } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { PanelClose, PanelHeader, PanelWidth, SidePanel } from '../../src/components/ui/side-panel';

afterEach(() => vi.restoreAllMocks());

function panel(inline = true, open = true, onClosed = vi.fn()) {
  return (
    <AppProvider value={{ narrow: false } as AppContextValue}>
      <PanelWidth>
        <SidePanel label="Changes" inline={inline} open={open} onClose={vi.fn()} onClosed={onClosed}>
          <PanelHeader title="Changes" end={null} />
        </SidePanel>
      </PanelWidth>
    </AppProvider>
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

test('the panel that came to the front follows the pointer, not the one behind it', () => {
  const two = (...shown: string[]) => (
    <AppProvider value={{ narrow: false } as AppContextValue}>
      <PanelWidth>
        {['One', 'Two'].map((label) => (
          <Activity key={label} mode={shown.includes(label) ? 'visible' : 'hidden'}>
            <SidePanel label={label} inline open onClose={() => {}} onClosed={() => {}}>
              {label}
            </SidePanel>
          </Activity>
        ))}
      </PanelWidth>
    </AppProvider>
  );
  const { rerender } = render(two('One'));
  for (const front of ['Two', 'One']) {
    // The one before it stays until it is drawn.
    rerender(two('One', 'Two'));
    rerender(two(front));
    const handle = screen.getByRole('separator');
    handle.setPointerCapture = vi.fn();
    const width = Number(handle.getAttribute('aria-valuenow'));
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 640 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
    expect(screen.getByRole('complementary', { name: front }).style.getPropertyValue('--panel-w')).toBe(
      `${width + 40}px`,
    );
    fireEvent.pointerCancel(handle, { pointerId: 1 });
  }
});

test('Esc closes the panel from inside it or with nothing focused, once; its Close says so where it does', () => {
  const close = vi.fn();
  render(
    <AppProvider value={{ narrow: false } as AppContextValue}>
      <input aria-label="Message" />
      <div hidden>
        <button>Opener</button>
      </div>
      <PanelWidth>
        <SidePanel label="Output" inline open onClose={close} onClosed={() => {}}>
          <PanelHeader title="Output" end={<PanelClose label="Close output" />} />
          <PanelClose label="Close later" esc={false} />
        </SidePanel>
      </PanelWidth>
    </AppProvider>,
  );
  const escape = (from: Element) => {
    if (from instanceof HTMLElement) from.focus();
    // Whether another handler of the page may still take the key.
    return fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  };
  expect(escape(screen.getByRole('textbox', { name: 'Message' }))).toBe(true);
  expect(close).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: 'Close output' });
  expect(escape(button)).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
  button.blur();
  escape(document.body);
  expect(close).toHaveBeenCalledTimes(2);
  // What opened it is hidden behind it: that is no place either.
  screen.getByText('Opener').focus();
  escape(document.body);
  expect(close).toHaveBeenCalledTimes(3);
  expect(button.title).toBe('Close output (Esc)');
  expect(screen.getByRole('button', { name: 'Close later' }).title).toBe('Close later');
});
