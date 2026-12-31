// What a click costs: a Thread switch leaves the outgoing pane's style alone until someone reaches for it, a list of
// Threads has only the rows near its view in the page, and a wheel scroll opens no row tips.
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { EarlyText, WorkspacePane } from '../../src/components/Panes';
import { Tip, TooltipProvider } from '../../src/components/ui/tooltip';
import { draftKey, readDraft, writeDraft } from '../../src/lib/drafts';
import { useTypeToCompose } from '../../src/lib/useTypeToCompose';
import { renderApp, sidebar } from './render';

function Pane({
  stale,
  covered = false,
  onPress,
}: Readonly<{ stale: boolean; covered?: boolean; onPress?: () => void }>) {
  return (
    <WorkspacePane stale={stale} covered={covered}>
      <button type="button" onPointerDown={onPress} onClick={onPress}>
        Old Thread action
      </button>
    </WorkspacePane>
  );
}

const pane = () => screen.getByRole('button', { name: 'Old Thread action', hidden: true }).parentElement!;

test('the outgoing Thread stays uninert through a switch until a press reaches it; the press goes nowhere', () => {
  const pressed = vi.fn();
  const view = render(<Pane stale={false} onPress={pressed} />);
  view.rerender(<Pane stale onPress={pressed} />);
  // Setting inert restyles every node under the pane: a quick switch never pays it.
  expect(pane().inert).toBe(false);
  expect(pane().getAttribute('aria-busy')).toBe('true');
  expect(pane().hasAttribute('data-stale')).toBe(true);
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Old Thread action' }));
  expect(pressed).not.toHaveBeenCalled();
  expect(pane().inert).toBe(true);
  // The new Thread is on screen: the pane takes input again.
  view.rerender(<Pane stale={false} onPress={pressed} />);
  expect(pane().inert).toBe(false);
  expect(pane().hasAttribute('data-stale')).toBe(false);
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Old Thread action' }));
  expect(pressed).toHaveBeenCalledTimes(1);
});

test('focus reaching the outgoing Thread, or already in it when the switch starts, makes it inert', () => {
  const view = render(<Pane stale={false} />);
  view.rerender(<Pane stale />);
  act(() => screen.getByRole('button', { name: 'Old Thread action' }).focus());
  expect(pane().inert).toBe(true);
  // WebKit leaves the focus in what turns inert, and keys would still reach it.
  expect(document.activeElement).toBe(document.body);
  view.rerender(<Pane stale={false} />);
  expect(pane().inert).toBe(false);
  act(() => screen.getByRole('button', { name: 'Old Thread action' }).focus());
  view.rerender(<Pane stale />);
  expect(pane().inert).toBe(true);
  expect(document.activeElement).toBe(document.body);
});

test('a covering view takes the pane out of reach without a new style for each part of it, stale or not', async () => {
  const behind = () => ['data-behind', 'aria-hidden', 'inert'].map((name) => pane().hasAttribute(name));
  const view = render(<Pane stale={false} />);
  act(() => screen.getByRole('button', { name: 'Old Thread action' }).focus());
  const looks = pane().className;
  view.rerender(<Pane stale={false} covered />);
  expect(behind()).toEqual([true, true, false]);
  expect(pane().className).toBe(looks);
  // WebKit leaves the focus there, and the keys would go on to it.
  await waitFor(() => expect(document.activeElement).toBe(document.body));
  view.rerender(<Pane stale covered={false} />);
  expect(behind()).toEqual([false, false, false]);
  view.rerender(<Pane stale covered />);
  expect(behind()).toEqual([true, true, false]);
});

function Composer({ stale }: Readonly<{ stale: boolean }>) {
  useTypeToCompose('in');
  return (
    <>
      <button type="button">Next Thread</button>
      <WorkspacePane stale={stale} covered={false}>
        <textarea id="composer-text" aria-label="Message" />
      </WorkspacePane>
    </>
  );
}

test("typing right after a switch does not land in the outgoing Thread's message box", () => {
  const view = render(<Composer stale />);
  const next = screen.getByRole('button', { name: 'Next Thread' });
  next.focus();
  fireEvent.keyDown(next, { key: 'a' });
  expect(document.activeElement).toBe(next);
  view.rerender(<Composer stale={false} />);
  fireEvent.keyDown(next, { key: 'a' });
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
});

function OwnPane({ stale, own }: Readonly<{ stale: boolean; own: boolean }>) {
  useTypeToCompose('in');
  return (
    <>
      <button type="button">Next Thread</button>
      <WorkspacePane stale={stale} own={own} covered={false}>
        <header>
          <button type="button">Thread action</button>
        </header>
        <form>
          <textarea id="composer-text" aria-label="Message" />
          <button type="button">Send</button>
        </form>
      </WorkspacePane>
    </>
  );
}

test("the chosen Thread's own copy takes text in its box while it loads, and nothing beside the box", () => {
  const view = render(<OwnPane stale own />);
  const box = screen.getByRole('textbox', { name: 'Message' });
  const parts = () => ['header', 'form > button'].map((at) => view.container.querySelector<HTMLElement>(at)!.inert);
  const next = screen.getByRole('button', { name: 'Next Thread' });
  next.focus();
  fireEvent.keyDown(next, { key: 'a' });
  expect(document.activeElement).toBe(box);
  // Focus and a press in the box shut nothing.
  expect(fireEvent.pointerDown(box)).toBe(true);
  expect(parts()).toEqual([false, false]);
  // A press beside it is dropped, and everything but the way to the box takes no input.
  expect(fireEvent.pointerDown(screen.getByRole('button', { name: 'Thread action' }))).toBe(false);
  expect(parts()).toEqual([true, true]);
  expect(box.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(box);
  // Another Thread is chosen meanwhile: this one is left, its box too.
  view.rerender(<OwnPane stale own={false} />);
  expect(box.closest('[inert]')).not.toBeNull();
  view.rerender(<OwnPane stale={false} own />);
  expect(box.closest('[inert]')).toBeNull();
  expect(parts()).toEqual([false, false]);
});

test('text typed for a Thread with no box on screen goes into its draft, after what it held', () => {
  const kept = { text: 'Kept', files: ['a.go'], attachments: [] };
  writeDraft(draftKey('t'), kept);
  const chosen = { current: 't' };
  const view = render(
    <>
      <Composer stale />
      <EarlyText id="t" focusTask={chosen} />
    </>,
  );
  const early = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Type while the thread loads' });
  expect(document.activeElement).toBe(early);
  expect(early.value).toBe('Kept');
  fireEvent.change(early, { target: { value: 'Kept and more' } });
  expect(readDraft(draftKey('t'))).toEqual({ ...kept, text: 'Kept and more' });
  // A key meant to send adds no line; Shift+Enter does.
  expect(fireEvent.keyDown(early, { key: 'Enter' })).toBe(false);
  expect(fireEvent.keyDown(early, { key: 'Enter', shiftKey: true })).toBe(true);
  // A key pressed elsewhere goes there too, not to the Thread left.
  const next = screen.getByRole('button', { name: 'Next Thread' });
  next.focus();
  fireEvent.keyDown(next, { key: 'a' });
  expect(document.activeElement).toBe(early);
  view.unmount();
  // A Thread that nobody chose just now, as after a reload, takes no focus.
  render(<EarlyText id="t" focusTask={{ current: null }} />);
  expect(document.activeElement).toBe(document.body);
});

test('a long list of Threads has only the rows near its view in the page, and Settled opens in one step', async () => {
  const { user } = renderApp('?threads=330');
  const side = await sidebar();
  const rows = (name: string) => side.getByRole('list', { name }).querySelectorAll('[data-key]').length;
  // The view of the tests has room for about 46 rows (setup.ts).
  await waitFor(() => expect(rows('Unsettled threads')).toBeGreaterThan(20));
  expect(rows('Unsettled threads')).toBeLessThan(160);
  const shelf = side.getByRole('button', { name: /^Settled \d+/ });
  expect(shelf.getAttribute('aria-expanded')).toBe('false');
  expect(Number(/\d+/.exec(shelf.textContent ?? '')![0])).toBeGreaterThan(200);
  await user.click(shelf);
  expect(rows('Settled threads')).toBeGreaterThan(20);
  expect(rows('Settled threads')).toBeLessThan(160);
});

test('a wheel scroll closes the open tip, and rows the scroll brings under the pointer open none until it rests', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  onTestFinished(() => vi.useRealTimers());
  render(
    <TooltipProvider>
      <Tip label="First row tip">
        <button type="button">First row</button>
      </Tip>
      <Tip label="Second row tip">
        <button type="button">Second row</button>
      </Tip>
    </TooltipProvider>,
  );
  // Where the pointer is on the page: a scroll moves the rows under it, not the pointer.
  const under = (name: string, clientY = 10) =>
    fireEvent.pointerOver(screen.getByRole('button', { name }), { pointerType: 'mouse', clientX: 10, clientY });
  under('First row');
  await act(async () => vi.advanceTimersByTime(650));
  expect(screen.getByRole('tooltip').textContent).toBe('First row tip');
  // This environment's wheel event takes no position by itself.
  const wheel = createEvent.wheel(document.body, { deltaY: 120 });
  Object.defineProperties(wheel, { clientX: { value: 10 }, clientY: { value: 10 } });
  fireEvent(document.body, wheel);
  await act(async () => vi.advanceTimersByTime(20));
  expect(screen.queryByRole('tooltip')).toBeNull();
  // The scroll moved the second row under the still pointer.
  under('Second row');
  await act(async () => vi.advanceTimersByTime(650));
  expect(screen.queryByRole('tooltip')).toBeNull();
  // Once the pointer moves, it gets the row's tip as before.
  under('Second row', 12);
  await act(async () => vi.advanceTimersByTime(650));
  expect(screen.getByRole('tooltip').textContent).toBe('Second row tip');
});
