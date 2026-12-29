import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useReducer, useRef, useState } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, type HistoryPage, type Item, type SessionDetail } from '../../src/api';
import { useTaskHistory } from '../../src/components/task/useTaskHistory';
import { Collapse } from '../../src/components/ui/collapse';
import { ACTIVE_BYTES } from '../../src/lib/historyWindow';
import { openAtTurn } from '../../src/lib/turnTarget';
import { initialState, reducer } from '../../src/state';
import { composer, openTask } from './render';

const message = (id: string): Item => ({ id, time: '', kind: 'user', text: id });

function Reader({
  legacy = false,
  items,
  before = 'cursor',
  after,
  more,
}: Readonly<{ legacy?: boolean; items?: Item[]; before?: string; after?: string; more?: Partial<SessionDetail> }>) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  const [state, dispatch] = useReducer(reducer, {
    ...initialState,
    selectedId: 'task',
    detail: {
      id: 'task',
      representation: legacy ? undefined : 'compact-v1',
      history_before: before,
      history_after: after,
      items: items ?? (legacy ? Array.from({ length: 120 }, (_, i) => message(String(i))) : [message('call')]),
      interactions: [],
      subagents: [],
      ...more,
    } as SessionDetail,
  });
  const history = useTaskHistory({
    session: state.detail!,
    compactWindow: !legacy,
    active: true,
    working: false,
    snapshotSeq: 0,
    historyGeneration: 0,
    itemSeq: 0,
    historyRequest: state.historyRequest,
    dispatch,
    scrollerRef,
    onHistoryReset: vi.fn(),
    onClearSince: vi.fn(),
  });
  return (
    <div
      ref={scrollerRef}
      {...history.scrollHandlers}
      data-testid="reader"
      data-history-after={state.detail!.history_after ?? ''}
    >
      <output>{history.jump ? 'Away from the foot' : 'At the foot'}</output>
      <button type="button" onClick={history.scrollToBottom}>
        Jump to bottom
      </button>
      <button type="button" onClick={() => void history.locate('target')}>
        Locate
      </button>
      <button type="button" onClick={() => void history.locate('call')}>
        Locate call
      </button>
      <button type="button" onClick={() => void history.jumpToMessage('target')}>
        Go to message
      </button>
      <button type="button" onClick={() => void history.jumpToMessage('here')}>
        Go to the loaded one
      </button>
      <div ref={history.log}>
        <button type="button" data-history-items='["call"]' aria-expanded={open} onClick={() => setOpen(!open)}>
          Activity
        </button>
        <Collapse open={open}>
          <div id="item-call">Call</div>
        </Collapse>
        {history.visibleItems
          .filter((item) => item.id !== 'call')
          .map((item) => (
            <div key={item.id} data-history-anchor={item.id}>
              {item.id}
            </div>
          ))}
      </div>
      {history.locateError}
    </div>
  );
}

test("the service's first page of a long Thread paints its newest turn first, then the rest", async () => {
  // Three turns of eight items: 24, the service's first page (internal/web firstPageItems).
  const items = Array.from({ length: 3 }, (_, turn) => [
    message(`ask-${turn}`),
    ...Array.from({ length: 7 }, (_, i): Item => ({
      id: `reply-${turn}-${i}`,
      time: '',
      kind: 'assistant',
      text: 'x'.repeat(300),
    })),
  ]).flat();
  render(<Reader items={items} />);
  const shown = () => document.querySelectorAll('[data-history-anchor]').length;
  expect(shown()).toBe(8);
  await waitFor(() => expect(shown()).toBe(24));
});

test('Locate reopens a previously expanded activity before focusing its row', async () => {
  render(<Reader />);
  fireEvent.click(screen.getByText('Activity'));
  const call = screen.getByText('Call');
  expect(call.closest('[inert]')).toBeTruthy();
  fireEvent.click(screen.getByText('Locate call'));
  await waitFor(() => expect(document.activeElement).toBe(call));
  expect(call.closest('[inert]')).toBeNull();
});

test("a jump to a message reads the page that holds it and lands on the message, not on its turn's reply", async () => {
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({ seq: 2, items: [message('target'), message('other')], before: '', after: 'next' })
    .mockResolvedValue({ seq: 3, items: [], before: '', after: '' });
  onTestFinished(() => read.mockRestore());
  render(<Reader />);
  const view = screen.getByTestId('reader');
  const scrollTo = vi.fn();
  view.scrollTo = scrollTo;
  fireEvent.click(screen.getByText('Go to message'));
  const row = await screen.findByText('target');
  await waitFor(() => expect(row.classList.contains('animate-flash')).toBe(true));
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(document.activeElement).not.toBe(row);
});

test('a jump reads toward a newer message also when the index holds neither it nor the loaded page', async () => {
  // Read back past the newest 2,000 items, which are all the index holds: the outline knows every message.
  const at = (id: string, minute: number) => ({
    ...message(id),
    time: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  });
  const [oldest, target, newest] = [at('oldest', 0), at('target', 5), at('newest', 9)];
  const read = vi
    .spyOn(api, 'history')
    .mockImplementation(async (_task, _before, _signal, direction) =>
      direction === 'newer'
        ? { seq: 2, items: [target], before: 'older', after: '' }
        : { seq: 2, items: [], before: '', after: 'newer' },
    );
  onTestFinished(() => read.mockRestore());
  const more = { history_index: [newest], outline: [oldest, target, newest] };
  render(<Reader items={[oldest, { ...at('step', 1), kind: 'tool' }]} after="newer" more={more} />);
  fireEvent.click(screen.getByText('Go to message'));
  const row = await screen.findByText('target');
  await waitFor(() => expect(row.classList.contains('animate-flash')).toBe(true));
  expect(read.mock.calls.map((call) => call[3])).toEqual(['newer']);
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('a jump reads toward a newer message also after the reader scrolled back past what the index holds', async () => {
  const at = (n: number): Item => ({
    ...message(`m${n}`),
    time: new Date(Date.UTC(2026, 11, 1) + n * 1000).toISOString(),
  });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => at(from + i));
  const target = { ...at(2500), id: 'target' };
  const newest = range(1000, 3000).map((item) => (item.time === target.time ? target : item));
  // The reader is 900 items before the oldest one of the full index, and reads one page forward by scrolling.
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({ seq: 2, items: range(100, 124), before: 'older', after: 'next' })
    .mockImplementation(async (_task, _before, _signal, direction) => ({
      seq: 2,
      items: direction === 'newer' ? [target] : [],
      before: '',
      after: '',
    }));
  onTestFinished(() => read.mockRestore());
  const more = { history_index: newest, outline: [...range(0, 1000), ...newest] };
  render(<Reader items={range(50, 100)} after="newer" more={more} />);
  fireEvent.wheel(screen.getByTestId('reader'), { deltaY: 100 });
  await screen.findByText('m123');
  fireEvent.click(screen.getByText('Go to message'));
  const row = await screen.findByText('target');
  await waitFor(() => expect(row.classList.contains('animate-flash')).toBe(true));
  expect(read.mock.calls.map((call) => call[3])).toEqual(['newer', 'newer']);
});

test.each([
  ['Home', () => fireEvent.keyDown(screen.getByTestId('reader'), { key: 'Home' })],
  ['Locate', () => fireEvent.click(screen.getByText('Locate'))],
])('a jump to a message made while %s reads a page lands, and last', async (_, first) => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const page = Promise.withResolvers<HistoryPage>();
  const read = vi.spyOn(api, 'history').mockReturnValueOnce(page.promise);
  onTestFinished(() => read.mockRestore());
  render(<Reader items={[message('here')]} />);
  first();
  await pass(0);
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Go to the loaded one'));
  const landed: string[] = [];
  const flashes = new MutationObserver((changes) => {
    for (const { target } of changes)
      if (target instanceof Element && target.matches('.animate-flash')) landed.push(target.textContent!);
  });
  flashes.observe(document.body, { subtree: true, attributeFilter: ['class'] });
  onTestFinished(() => flashes.disconnect());
  await act(async () => page.resolve({ seq: 1, items: [message('target')], before: '', after: 'cursor' }));
  await pass(600);
  expect(landed).toEqual(['here']);
});

test('a second jump ends the first at the page it reads, and only the second lands', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = vi
    .spyOn(api, 'history')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ seq: 2, items: [message('target')], before: '', after: 'next' });
  onTestFinished(() => read.mockRestore());
  render(<Reader items={[message('here')]} />);
  const scrollTo = vi.fn();
  screen.getByTestId('reader').scrollTo = scrollTo;
  fireEvent.click(screen.getByText('Go to message'));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Go to the loaded one'));
  await act(async () => first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' }));
  await waitFor(() => expect(screen.getByText('here').classList.contains('animate-flash')).toBe(true));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  // The one page that may follow is read ahead (`readOlder`), and never shown.
  expect(screen.queryByText('target')).toBeNull();
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('of a search hit and a jump to a message, the later one wins', async () => {
  const at = (id: string, second: number) => ({ ...message(id), time: new Date(second * 1000).toISOString() });
  const page = Promise.withResolvers<HistoryPage>();
  const read = vi.spyOn(api, 'history').mockReturnValueOnce(page.promise);
  read.mockResolvedValue({ seq: 2, items: [at('target', 1)], before: '', after: 'next' });
  onTestFinished(() => read.mockRestore());
  // The hit's turn is in a page that is being read when the reader picks a message.
  openAtTurn('task', { message: 'target', ended_at: new Date(2000).toISOString() });
  const view = render(<Reader items={[at('here', 5)]} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Go to the loaded one'));
  await act(async () => page.resolve({ seq: 1, items: [at('middle', 3)], before: 'next', after: 'cursor' }));
  await waitFor(() => expect(screen.getByText('here').classList.contains('animate-flash')).toBe(true));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByText('target')).toBeNull();
  view.unmount();

  // The other way round: a hit in the loaded page ends the jump that still reads.
  const second = Promise.withResolvers<HistoryPage>();
  read.mockReturnValueOnce(second.promise);
  render(<Reader items={[at('here', 5)]} />);
  fireEvent.click(screen.getByText('Go to message'));
  await waitFor(() => expect(screen.getByTestId('reader').textContent).toContain('here'));
  act(() => openAtTurn('task', { message: 'here', ended_at: new Date(6000).toISOString() }));
  await act(async () => second.resolve({ seq: 3, items: [at('middle', 3)], before: 'next', after: 'cursor' }));
  await waitFor(() => expect(screen.getByText('here').classList.contains('animate-flash')).toBe(true));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByText('target')).toBeNull();
});

test('a jump to a message that is gone says so', async () => {
  render(<Reader before="" />);
  fireEvent.click(screen.getByText('Go to message'));
  expect(await screen.findByText('That message is not in the retained history.')).toBeTruthy();
});

test('Locate waits for the scrolling page to commit, then continues at its next cursor', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = vi
    .spyOn(api, 'history')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({
      seq: 2,
      items: [message('target')],
      before: '',
      after: 'next',
    });
  onTestFinished(() => read.mockRestore());
  render(<Reader />);
  fireEvent.wheel(screen.getByTestId('reader'), { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Locate'));
  await act(async () => first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' }));
  await waitFor(() => expect(document.activeElement?.textContent).toBe('target'));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][1]).toBe('next');
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('Home reads every older page in one press, as End reaches the latest', async () => {
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' })
    .mockResolvedValueOnce({ seq: 2, items: [message('first')], before: '', after: 'next' });
  onTestFinished(() => read.mockRestore());
  render(<Reader />);
  fireEvent.keyDown(screen.getByTestId('reader'), { key: 'Home' });
  expect(await screen.findByText('first')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.map((call) => call[1])).toEqual(['cursor', 'next']);
});

test('Home on a Thread with no older page jumps to its top at once, not by the smooth scroll that stops short', async () => {
  render(<Reader before="" />);
  const view = screen.getByTestId('reader');
  view.scrollTop = 500;
  // fireEvent returns false when the handler took the key from the browser.
  expect(fireEvent.keyDown(view, { key: 'Home' })).toBe(false);
  await waitFor(() => expect(view.scrollTop).toBe(0));
});

/** Gives the reader a pane `height` px tall whose rows are `row` px each; happy-dom lays out nothing. */
function sizePane(height: number, row: number) {
  const pane = (el: Element) => el instanceof HTMLElement && el.dataset.testid === 'reader';
  const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return pane(this) ? height : 0;
  });
  const scroll = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return pane(this) ? this.querySelectorAll('[data-history-anchor]').length * row : 0;
  });
  onTestFinished(() => {
    client.mockRestore();
    scroll.mockRestore();
  });
}

test('a first page too short to fill the pane reads earlier pages until the pane can scroll, and stays at its foot', async () => {
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({ seq: 1, items: [message('b')], before: 'p2', after: 'cursor' })
    .mockResolvedValueOnce({ seq: 2, items: [message('a')], before: 'p3', after: 'p2' })
    .mockResolvedValueOnce({ seq: 3, items: [message('first')], before: '', after: 'p3' });
  onTestFinished(() => read.mockRestore());
  // One or two rows leave nothing to scroll in the pane; three do.
  sizePane(600, 250);
  render(<Reader items={[message('tail')]} />);
  const view = screen.getByTestId('reader');
  expect(await screen.findByText('a')).toBeTruthy();
  expect(screen.getByText('b')).toBeTruthy();
  // The page that made the pane scroll ends it: the next one is only read ahead, never shown.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByText('first')).toBeNull();
  expect(read.mock.calls.map((call) => call[1])).toEqual(['cursor', 'p2', 'p3']);
  expect(view.scrollTop).toBe(750);
  expect(screen.getByText('At the foot')).toBeTruthy();
});

test('Home pressed while a short first page reads an earlier one reads each page once and lands at the top', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = vi
    .spyOn(api, 'history')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ seq: 2, items: [message('first')], before: '', after: 'next' });
  onTestFinished(() => read.mockRestore());
  sizePane(600, 100);
  render(<Reader items={[message('tail')]} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const view = screen.getByTestId('reader');
  fireEvent.keyDown(view, { key: 'Home' });
  await act(async () => first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' }));
  expect(await screen.findByText('first')).toBeTruthy();
  await waitFor(() => expect(view.scrollTop).toBe(0));
  expect(read.mock.calls.map((call) => call[1])).toEqual(['cursor', 'next']);
});

test('a short window away from the latest reads no page until the reader scrolls', async () => {
  const read = vi.spyOn(api, 'history').mockRejectedValue(new Error('No read expected'));
  onTestFinished(() => read.mockRestore());
  sizePane(600, 100);
  render(<Reader items={[message('middle')]} after="newer" />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(read).not.toHaveBeenCalled();
});

test('folded steps that never fill the pane stop the reads before a page would push the latest reply out', async () => {
  const step = (id: string): Item => ({ id, time: '', kind: 'tool', tool: { name: 'bash', status: 'completed' } });
  const read = vi.spyOn(api, 'history').mockImplementation(async (_task, before) => {
    const page = Number(before.slice(1)) + 1;
    const items = Array.from({ length: 50 }, (_, i) => step(`p${page}-${i}`));
    return { seq: page, items, before: `p${page}`, after: before };
  });
  onTestFinished(() => read.mockRestore());
  // Folded steps draw no row, so no page read makes the pane scroll.
  sizePane(600, 0);
  const steps = Array.from({ length: 23 }, (_, i) => step(`p0-${i}`));
  render(<Reader items={[...steps, { id: 'reply', time: '', kind: 'assistant', text: 'reply' }]} before="p0" />);
  const view = screen.getByTestId('reader');
  // Ten pages leave the window less than one page short of its bound, so reading stops; the eleventh read is the read-ahead.
  await waitFor(() => expect(read).toHaveBeenCalledTimes(11));
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(read).toHaveBeenCalledTimes(11);
  expect(screen.getByText('reply')).toBeTruthy();
  expect(view.dataset.historyAfter).toBe('');
  expect(screen.getByText('At the foot')).toBeTruthy();
  fireEvent.click(screen.getByText('Jump to bottom'));
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(read).toHaveBeenCalledTimes(11);
  expect(screen.getByText('reply')).toBeTruthy();
  expect(view.dataset.historyAfter).toBe('');
});

test('Locate pages beyond the initially hidden rows of a legacy transcript', async () => {
  const read = vi.spyOn(api, 'history').mockResolvedValueOnce({ seq: 1, items: [message('target')], before: '' });
  onTestFinished(() => read.mockRestore());
  render(<Reader legacy />);
  fireEvent.click(screen.getByText('Locate'));
  await waitFor(() => expect(document.activeElement?.textContent).toBe('target'));
});

test('a failed forward read shows how to retry at the newer edge even with no older page', async () => {
  await openTask('t15');
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({
      seq: 1,
      // A single oversized item fills the window and leaves only a newer edge.
      items: [
        {
          id: 'old',
          kind: 'tool',
          time: '',
          tool: { name: 'bash', status: 'completed', output: 'x'.repeat(ACTIVE_BYTES / 2) },
        },
      ],
      before: '',
      after: 'newer',
    })
    .mockRejectedValueOnce(new Error('Read failed'));
  onTestFinished(() => read.mockRestore());
  const view = screen.getByRole('region', { name: 'Conversation' });
  fireEvent.wheel(view, { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('Scroll down for newer messages')).toBeTruthy();
  expect(screen.queryByText('Scroll up for earlier messages')).toBeNull();
  fireEvent.wheel(view, { deltaY: 100 });
  expect(await screen.findByText('Read failed. Scroll down to retry.')).toBeTruthy();
});

/** Reads of older pages that wait for an answer, as over a slow network. */
function slowPages() {
  const read = vi.spyOn(api, 'history').mockImplementation(() => new Promise(() => {}));
  onTestFinished(() => read.mockRestore());
  return read;
}

test('Jump to bottom while an older page loads ends that read, and the next scroll up reads it again', async () => {
  const read = slowPages();
  render(<Reader />);
  const view = screen.getByTestId('reader');
  fireEvent.wheel(view, { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  // A jump that waits for that read ends with it: the reader wants the latest now.
  fireEvent.click(screen.getByText('Go to message'));
  fireEvent.click(screen.getByText('Jump to bottom'));
  expect(read.mock.calls[0][2]?.aborted).toBe(true);
  await act(async () => {});
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValue({ seq: 2, items: [message('older')], before: '', after: '' });
  fireEvent.wheel(view, { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[1][1]).toBe('cursor');
  expect(await screen.findByText('older')).toBeTruthy();
});

test('a prompt sent while an older page loads leaves the older pages readable', async () => {
  const { user } = await openTask('t15');
  const read = slowPages();
  const view = screen.getByRole('region', { name: 'Conversation' });
  fireEvent.wheel(view, { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(await screen.findByText('Loading earlier messages…')).toBeTruthy();
  await user.type(composer(), 'Next step');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByText('Loading earlier messages…')).toBeNull());
  fireEvent.wheel(view, { deltaY: -100 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test('Space pages toward newer history after older pages loaded, as PageDown does', async () => {
  await openTask('t15');
  const read = vi
    .spyOn(api, 'history')
    .mockResolvedValueOnce({
      seq: 1,
      items: [
        {
          id: 'old',
          kind: 'tool',
          time: '',
          tool: { name: 'bash', status: 'completed', output: 'x'.repeat(ACTIVE_BYTES / 2) },
        },
      ],
      before: '',
      after: 'newer',
    })
    .mockRejectedValueOnce(new Error('Read failed'));
  onTestFinished(() => read.mockRestore());
  const view = screen.getByRole('region', { name: 'Conversation' });
  fireEvent.wheel(view, { deltaY: -100 });
  expect(await screen.findByText('Scroll down for newer messages')).toBeTruthy();
  fireEvent.keyDown(view, { key: ' ', shiftKey: true });
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(view, { key: ' ' });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[1][3]).toBe('newer');
});

test('a prompt sent while scrolled up lands on the latest; a steer leaves the reader where they are', async () => {
  const { user, mock } = await openTask('t20');
  const view = screen.getByRole('region', { name: 'Conversation' });
  Object.defineProperties(view, {
    scrollHeight: { configurable: true, value: 5000 },
    clientHeight: { configurable: true, value: 600 },
  });
  const scrollUp = () => {
    view.scrollTop = 4400;
    fireEvent.scroll(view);
    view.scrollTop = 1000;
    fireEvent.scroll(view);
  };
  scrollUp();
  await user.type(composer(), 'Next step');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.map((r) => r.route)).toEqual(['prompt']));
  await waitFor(() => expect(view.scrollTop).toBe(5000));
  // The turn now runs: Enter steers it.
  await waitFor(() => expect(screen.getByRole('button', { name: /^Send now/ })).toBeTruthy());
  scrollUp();
  await user.type(composer(), 'Also this');
  await user.click(screen.getByRole('button', { name: /^Send now/ }));
  await waitFor(() => expect(mock.received).toHaveLength(2));
  expect(mock.received[1].body.mode).toBe('steer');
  expect(view.scrollTop).toBe(1000);
});

test('the conversation marks focus only when the keyboard brought it there, not after a click and a paging key', async () => {
  const { user } = await openTask('t15');
  const view = screen.getByRole('region', { name: 'Conversation' });
  await user.click(view);
  expect(document.activeElement).toBe(view);
  await user.keyboard('{Home}');
  expect(view.hasAttribute('data-keyed')).toBe(false);
  // Tab out to a control and Shift+Tab back.
  composer().focus();
  fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
  act(() => view.focus());
  expect(view.hasAttribute('data-keyed')).toBe(true);
  // Focus moving on to a control inside drops the mark, and a click brings none back.
  const inner = view.querySelector<HTMLElement>('button')!;
  act(() => inner.focus());
  expect(document.activeElement).toBe(inner);
  expect(view.hasAttribute('data-keyed')).toBe(false);
  await user.click(view);
  expect(view.hasAttribute('data-keyed')).toBe(false);
});

test('a control the keyboard focuses outside the view scrolls the conversation to it; a click or a control in view does not', async () => {
  await openTask('t15');
  const view = screen.getByRole('region', { name: 'Conversation' });
  const [first, second] = view.querySelectorAll<HTMLElement>('button');
  const box = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
  vi.spyOn(view, 'getBoundingClientRect').mockReturnValue(box(100, 700));
  vi.spyOn(second, 'getBoundingClientRect').mockReturnValue(box(400, 430));
  const at = (top: number) => vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(box(top, top + 30));
  // The reader scrolled up a long conversation, away from the newest message.
  Object.defineProperties(view, {
    scrollHeight: { configurable: true, value: 5000 },
    clientHeight: { configurable: true, value: 600 },
  });
  const from = (top: number) => {
    act(() => second.focus());
    view.scrollTop = top + 400;
    fireEvent.scroll(view);
    view.scrollTop = top;
    fireEvent.scroll(view);
  };
  const tab = () => {
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    act(() => first.focus());
    expect(document.activeElement).toBe(first);
  };
  // Tab reaches a control in the oldest loaded row, far above the view: the conversation scrolls just enough to show it.
  from(4000);
  at(-1500);
  tab();
  expect(view.scrollTop).toBe(2400);
  // A control below the view lines up with the view's foot.
  from(1000);
  at(900);
  tab();
  expect(view.scrollTop).toBe(1230);
  // A control already in view stays where it is.
  from(1000);
  at(300);
  tab();
  expect(view.scrollTop).toBe(1000);
  // A pointer that focuses a control leaves the view alone.
  from(1000);
  at(-1500);
  fireEvent.pointerDown(first);
  act(() => first.focus());
  expect(view.scrollTop).toBe(1000);
  // Another key, as Enter on a link that lands a tall row a quarter down and focuses it without scrolling, leaves it there.
  from(1000);
  vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(box(250, 1250));
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
  act(() => first.focus({ preventScroll: true }));
  expect(view.scrollTop).toBe(1000);
});
