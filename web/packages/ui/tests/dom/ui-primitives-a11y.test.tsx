import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import { AlertDialog, Sheet } from '../../src/components/ui/dialog';
import { Menu } from '../../src/components/ui/menu';
import { Tip, TooltipProvider } from '../../src/components/ui/tooltip';

test('an open tip describes its trigger, so text the accessible name lacks reaches a screen reader', async () => {
  render(
    <TooltipProvider>
      <Tip
        label={
          <>
            Model: Auto<span>Latest turn ran on Flash</span>
          </>
        }
      >
        {/* An explicit undefined, as the sidebar row passes when it has no machine label. */}
        <button type="button" aria-label="Model: Auto" aria-describedby={undefined}>
          Auto
        </button>
      </Tip>
    </TooltipProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'Model: Auto' });
  expect(trigger.hasAttribute('aria-describedby')).toBe(false);
  await userEvent.tab();
  const tip = await screen.findByRole('tooltip');
  expect(tip.textContent).toBe('Model: AutoLatest turn ran on Flash');
  expect(trigger.getAttribute('aria-describedby')).toBe(tip.id);
});

test('a trigger that carries its own description keeps it while the tip is open', async () => {
  render(
    <TooltipProvider>
      <span id="own">Own description</span>
      <Tip label="Usage">
        <button type="button" aria-label="Usage" aria-describedby="own">
          U
        </button>
      </Tip>
    </TooltipProvider>,
  );
  await userEvent.tab();
  await screen.findByRole('tooltip');
  expect(screen.getByRole('button', { name: /^Usage/ }).getAttribute('aria-describedby')).toBe('own');
});

test('a tip that only repeats the accessible name adds no description', async () => {
  render(
    <TooltipProvider>
      <Tip label="Copy message">
        <button type="button" aria-label="Copy message">
          C
        </button>
      </Tip>
    </TooltipProvider>,
  );
  await userEvent.tab();
  await screen.findByRole('tooltip');
  expect(screen.getByRole('button', { name: 'Copy message' }).hasAttribute('aria-describedby')).toBe(false);
});

test('a tip whose press-to-open turns on and off keeps opening both ways', async () => {
  const errors = vi.spyOn(console, 'error');
  const tip = (blocked: boolean) => (
    <TooltipProvider>
      <Tip label={blocked ? 'Wait for the turn' : 'Edit message'} openOnClick={blocked}>
        <button type="button" aria-label="Edit">
          E
        </button>
      </Tip>
    </TooltipProvider>
  );
  const { rerender } = render(tip(true));
  // A press shows the reason, and a second press hides it.
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect((await screen.findByRole('tooltip')).textContent).toBe('Wait for the turn');
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  (document.activeElement as HTMLElement).blur();
  rerender(tip(false));
  await userEvent.tab();
  expect((await screen.findByRole('tooltip')).textContent).toBe('Edit message');
  (document.activeElement as HTMLElement).blur();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  rerender(tip(true));
  await userEvent.hover(screen.getByRole('button', { name: 'Edit' }));
  expect((await screen.findByRole('tooltip')).textContent).toBe('Wait for the turn');
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  expect(errors.mock.calls.filter((c) => /controlled/.test(String(c[0])))).toEqual([]);
  errors.mockRestore();
});

test('a press closes the tip, and the pointer coming back as the pressed button is re-enabled does not reopen it', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  function Queue() {
    const [busy, setBusy] = useState(false);
    return (
      <TooltipProvider>
        <Tip label="Queue: sent when the current turn ends">
          <button type="button" disabled={busy} onClick={() => setBusy(true)}>
            Queue
          </button>
        </Tip>
        <button type="button" onClick={() => setBusy(false)}>
          Done
        </button>
      </TooltipProvider>
    );
  }
  render(<Queue />);
  const queue = screen.getByRole('button', { name: 'Queue' });
  fireEvent.pointerEnter(queue);
  await act(async () => vi.advanceTimersByTime(500));
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.pointerDown(queue);
  fireEvent.click(queue);
  // Chrome moves the pointer out of a button that turns disabled, and back in once it is enabled, without a move.
  fireEvent.pointerLeave(queue);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.pointerEnter(queue);
  await act(async () => vi.advanceTimersByTime(1000));
  expect(screen.queryByRole('tooltip')).toBeNull();
  // A real leave and return shows it again.
  fireEvent.pointerLeave(queue);
  fireEvent.pointerEnter(queue);
  await act(async () => vi.advanceTimersByTime(500));
  expect(screen.getByRole('tooltip')).toBeTruthy();
});

test('the anchored confirmation is a modal alert dialog', async () => {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  anchor.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
  render(
    <AlertDialog
      open
      onOpenChange={() => {}}
      title="Settle?"
      confirmLabel="Settle"
      onConfirm={() => {}}
      anchor={anchor}
    />,
  );
  const dialog = await screen.findByRole('alertdialog', { name: 'Settle?' });
  // The anchored popover, not the centred dialog: no backdrop sits behind it.
  expect(dialog.className).toContain('max-w-80');
  await waitFor(() => expect(dialog.getAttribute('aria-modal')).toBe('true'));
  anchor.remove();
});

test('programmatic focus without :focus-visible does not open a tooltip, while keyboard focus does', async () => {
  render(
    <TooltipProvider>
      <Tip label="All changed files">
        <button type="button" aria-label="Back">
          Back
        </button>
      </Tip>
    </TooltipProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'Back' });
  const matches = vi.spyOn(trigger, 'matches').mockImplementation((selector) => selector !== ':focus-visible');
  trigger.focus();
  expect(screen.queryByRole('tooltip')).toBeNull();
  trigger.blur();

  // Keyboard focus (:focus-visible matches) opens the tooltip.
  matches.mockReturnValue(true);
  await userEvent.tab();
  expect((await screen.findByRole('tooltip')).textContent).toBe('All changed files');
  trigger.blur();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

  // Safe fallback when matches(':focus-visible') throws in an unsupported engine.
  matches.mockImplementation(() => {
    throw new Error('unsupported');
  });
  trigger.focus();
  expect((await screen.findByRole('tooltip')).textContent).toBe('All changed files');
  matches.mockRestore();
});

test('a phone confirmation sheet backdrop stacks above an open side-panel Sheet', async () => {
  const view = (confirmOpen: boolean) => (
    <Sheet open onOpenChange={() => {}} side="right" label="Changes">
      <div>Changes content</div>
      <AlertDialog
        open={confirmOpen}
        onOpenChange={() => {}}
        title="Revert file?"
        confirmLabel="Revert"
        onConfirm={() => {}}
        anchor={null}
      />
    </Sheet>
  );
  const { rerender } = render(view(false));
  const sheet = await screen.findByRole('dialog', { name: 'Changes' });
  rerender(view(true));
  const confirm = await screen.findByRole('alertdialog', { name: 'Revert file?' });
  const sheetZ = Number(/\bz-(\d+)\b/.exec(sheet.className)?.[1] ?? 0);
  const confirmViewport = confirm.parentElement!;
  const confirmBackdrop = confirmViewport.parentElement!.querySelector<HTMLElement>('.bg-backdrop');
  expect(confirmBackdrop).not.toBeNull();
  const backdropZ = Number(/\bz-(\d+)\b/.exec(confirmBackdrop!.className)?.[1] ?? 0);
  const viewportZ = Number(/\bz-(\d+)\b/.exec(confirmViewport.className)?.[1] ?? 0);
  expect(sheetZ).toBeGreaterThan(0);
  expect(backdropZ).toBeGreaterThan(sheetZ);
  expect(viewportZ).toBeGreaterThan(sheetZ);
});

test('an open tip does not follow its list while it scrolls, so a scrolled sidebar does not reposition it per event', async () => {
  const { container } = render(
    <TooltipProvider>
      <div style={{ overflow: 'auto', height: '40px' }}>
        <Tip label="Row">
          <button type="button" aria-label="Open row">
            R
          </button>
        </Tip>
      </div>
    </TooltipProvider>,
  );
  const list = container.querySelector('div')!;
  const listen = vi.spyOn(list, 'addEventListener');
  await userEvent.tab();
  await screen.findByRole('tooltip');
  expect(listen.mock.calls.filter(([type]) => type === 'scroll')).toEqual([]);
});

test('an open menu does not follow its trigger while its list scrolls', async () => {
  const { container } = render(
    <div style={{ overflow: 'auto', height: '40px' }}>
      <Menu.Root>
        <Menu.Trigger>Actions</Menu.Trigger>
        <Menu.Content>
          <Menu.Item>Rename</Menu.Item>
        </Menu.Content>
      </Menu.Root>
    </div>,
  );
  const list = container.querySelector('div')!;
  const listen = vi.spyOn(list, 'addEventListener');
  await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
  await screen.findByRole('menuitem', { name: 'Rename' });
  expect(listen.mock.calls.filter(([type]) => type === 'scroll')).toEqual([]);
});

test('focus handed back by code after Esc, Enter or a press opens no tip; Tab or an arrow key does (N-R1, V2-12)', async () => {
  render(
    <TooltipProvider>
      <Tip label="Hide sidebar">
        <button type="button" aria-label="Sidebar">
          S
        </button>
      </Tip>
    </TooltipProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'Sidebar' });
  // Chrome counts focus a script moves after a key press as :focus-visible.
  vi.spyOn(trigger, 'matches').mockReturnValue(true);
  const focus = () => act(async () => trigger.focus());
  for (const key of ['Escape', 'Enter', 'b']) {
    fireEvent.keyDown(document.body, { key });
    await focus();
    expect(screen.queryByRole('tooltip')).toBeNull();
    trigger.blur();
  }
  fireEvent.pointerDown(document.body);
  await focus();
  expect(screen.queryByRole('tooltip')).toBeNull();
  trigger.blur();
  fireEvent.keyDown(document.body, { key: 'ArrowDown' });
  await focus();
  expect((await screen.findByRole('tooltip')).textContent).toBe('Hide sidebar');
  trigger.blur();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  await userEvent.tab();
  expect((await screen.findByRole('tooltip')).textContent).toBe('Hide sidebar');
});

test('a button swapped in under a pointer that has not moved since its press opens no tip until the pointer moves (F-06)', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  function Answer() {
    const [answered, setAnswered] = useState(false);
    return (
      <TooltipProvider>
        {answered ? (
          <Tip label="Send now: the agent reads it before its next step">
            <button type="button">Send now</button>
          </Tip>
        ) : (
          <Tip label="Answer the question">
            <button type="button" onClick={() => setAnswered(true)}>
              Answer
            </button>
          </Tip>
        )}
      </TooltipProvider>
    );
  }
  render(<Answer />);
  const at = { clientX: 40, clientY: 20 };
  const answer = screen.getByRole('button', { name: 'Answer' });
  fireEvent.pointerDown(answer, at);
  fireEvent.pointerUp(answer, at);
  fireEvent.click(answer, at);
  // The browser reports the pointer over the new button without a move.
  const send = screen.getByRole('button', { name: 'Send now' });
  fireEvent.pointerEnter(send, at);
  await act(async () => vi.advanceTimersByTime(1000));
  expect(screen.queryByRole('tooltip')).toBeNull();
  // Moved off and back: a hover.
  fireEvent.pointerMove(send, { clientX: 41, clientY: 20 });
  fireEvent.pointerLeave(send);
  fireEvent.pointerEnter(send, { clientX: 42, clientY: 20 });
  await act(async () => vi.advanceTimersByTime(500));
  expect(screen.getByRole('tooltip').textContent).toBe('Send now: the agent reads it before its next step');
});
