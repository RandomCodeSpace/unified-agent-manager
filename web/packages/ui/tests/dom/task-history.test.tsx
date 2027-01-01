import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type HistoryPage, type Item } from '../../src/api';
import { clearKept } from '../../src/lib/kept';
import { ACTIVE_BYTES, ACTIVE_ITEMS } from '../../src/lib/historyWindow';
import { openAtTurn } from '../../src/lib/turnTarget';
import { stepCalled } from './details';
import { PIECE, layOut, rest, seen, viewOf } from './layout';
import { Page } from '../../src/lib/page';
import { initialState } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';
import { Reader, message } from './reader';
import { composer, openTask } from './render';

const at = (id: string, second: number): Item => ({ ...message(id), time: new Date(second * 1000).toISOString() });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => at(`m${from + i}`, from + i));
/** Fills a view, so that nothing more is read by itself. */
const filled = (...items: Item[]) => [...range(9000, 9100), ...items];
const pages = (...all: (HistoryPage | Promise<HistoryPage>)[]) => {
  const read = vi.spyOn(api, 'history').mockResolvedValue({ seq: 9, items: [], before: '', after: '' });
  for (const page of all) read.mockReturnValueOnce(Promise.resolve(page));
  onTestFinished(() => read.mockRestore());
  return read;
};
/** What a jump lit up, in the order that it did. */
const lit: string[] = [];
beforeEach(() => {
  clearKept();
  layOut(10 * PIECE);
  lit.length = 0;
  const watch = new MutationObserver((changes) => {
    for (const { target } of changes)
      if (target instanceof HTMLElement && target.matches('[data-nd-flash]'))
        lit.push(target.closest<HTMLElement>('[data-id]')!.dataset.id!);
  });
  watch.observe(document.body, { subtree: true, attributeFilter: ['data-nd-flash'] });
  onTestFinished(() => watch.disconnect());
});
const pause = (ms = 50) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const press = (name: string) => fireEvent.click(screen.getByText(name));
const has = (id: string) => !!viewOf().querySelector(`[data-id="${id}"]`);
const directions = (read: ReturnType<typeof pages>) => read.mock.calls.map((call) => call[3]);
const cursors = (read: ReturnType<typeof pages>) => read.mock.calls.map((call) => call[1]);
/** The reader goes to an end of what is loaded, with a wheel. */
async function wheel(direction: 'up' | 'down') {
  const view = viewOf();
  fireEvent.wheel(view, { deltaY: direction === 'up' ? -100 : 100 });
  view.scrollTop = direction === 'up' ? 0 : view.scrollHeight;
  fireEvent.scroll(view);
  await pause();
}

test('Locate opens the steps of the turn that holds the call', async () => {
  const call: Item = {
    id: 'target',
    time: at('', 2).time,
    kind: 'tool',
    tool: { name: 'bash', status: 'completed', input: '{"command":"make"}' },
  };
  render(<Reader items={[at('ask', 1), call, { ...at('reply', 3), kind: 'assistant' }]} />);
  expect(stepCalled('Ran make')).toBeNull();
  press('Locate');
  await waitFor(() => expect(lit).toEqual(['step:target']));
  expect(stepCalled('Ran make')).toBeTruthy();
});

test("a jump to a message reads the page that holds it and lands on the message, not on its turn's reply", async () => {
  pages({ seq: 2, items: [message('target'), message('other')], before: '', after: 'next' });
  render(<Reader items={filled()} before="cursor" />);
  press('Go to message');
  await waitFor(() => expect(lit).toEqual(['target']));
});

test('a jump reads toward a newer message also when the index holds neither it nor the loaded page', async () => {
  // Read back past the newest 2,000 items, which are all the index holds: the outline knows every message.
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
  press('Go to message');
  await waitFor(() => expect(lit).toEqual(['target']));
  expect(directions(read)).toEqual(['newer']);
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('a jump reads toward a newer message also after the reader scrolled back past what the index holds', async () => {
  const target = at('target', 2500);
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
  await wheel('down');
  // The page after it is read ahead.
  await waitFor(() => expect(cursors(read)).toEqual(['newer', 'next']));
  press('Go to message');
  await waitFor(() => expect(lit).toEqual(['target']));
  expect(directions(read)).toEqual(['newer', 'newer']);
});

test.each([
  ['Home', () => fireEvent.keyDown(viewOf(), { key: 'Home' })],
  ['Locate', () => press('Locate')],
])('a jump to a message made while %s reads a page lands, and last', async (_, first) => {
  const page = Promise.withResolvers<HistoryPage>();
  const read = pages(page.promise);
  render(<Reader items={filled(message('here'))} before="cursor" />);
  first();
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  press('Go to the loaded one');
  page.resolve({ seq: 1, items: [message('target')], before: '', after: 'cursor' });
  await pause(300);
  expect(lit).toEqual(['here']);
});

test('a second jump ends the first at the page it reads, and only the second lands', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = pages(first.promise, { seq: 2, items: [message('target')], before: '', after: 'next' });
  render(<Reader items={filled(message('here'))} before="cursor" />);
  press('Go to message');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  press('Go to the loaded one');
  first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' });
  await waitFor(() => expect(lit).toEqual(['here']));
  await pause();
  // The one page that may follow is read ahead (`readOlder`), and never shown.
  expect(has('target')).toBe(false);
  expect(lit).toEqual(['here']);
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('of a search hit and a jump to a message, the later one wins', async () => {
  const page = Promise.withResolvers<HistoryPage>();
  const read = pages(page.promise, { seq: 2, items: [at('target', 1)], before: '', after: 'next' });
  // The hit's turn is in a page that is being read when the reader picks a message.
  openAtTurn('task', { message: 'target', ended_at: new Date(2000).toISOString() });
  const loaded = [...range(10, 90), at('here', 95), ...range(100, 130)];
  const view = render(<Reader items={loaded} before="cursor" />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  press('Go to the loaded one');
  page.resolve({ seq: 1, items: [at('middle', 3)], before: 'next', after: 'cursor' });
  await waitFor(() => expect(lit).toEqual(['here']));
  await pause();
  expect(has('target')).toBe(false);
  view.unmount();

  // The other way round: a hit in the loaded page ends the jump that still reads.
  lit.length = 0;
  const second = Promise.withResolvers<HistoryPage>();
  read.mockReturnValueOnce(second.promise);
  render(<Reader items={loaded} before="cursor" />);
  press('Go to message');
  act(() => openAtTurn('task', { message: 'here', ended_at: new Date(96_000).toISOString() }));
  second.resolve({ seq: 3, items: [at('middle', 3)], before: 'next', after: 'cursor' });
  await waitFor(() => expect(lit).toEqual(['here']));
  await pause();
  expect(has('target')).toBe(false);
});

test('a jump to a message that is gone says so', async () => {
  render(<Reader items={[message('call')]} />);
  press('Go to message');
  expect(await screen.findByText('That message is not in the retained history.')).toBeTruthy();
});

test('Locate waits for the scrolling page to commit, then continues at its next cursor', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = pages(first.promise, { seq: 2, items: [message('target')], before: '', after: 'next' });
  render(<Reader items={filled()} before="cursor" />);
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  press('Locate');
  first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' });
  await waitFor(() => expect(lit).toEqual(['target']));
  expect(cursors(read)).toEqual(['cursor', 'next']);
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});

test('Home reads every older page in one press, as End reaches the latest', async () => {
  const read = pages(
    { seq: 1, items: [message('middle')], before: 'next', after: 'cursor' },
    { seq: 2, items: [message('first')], before: '', after: 'next' },
  );
  render(<Reader items={filled()} before="cursor" />);
  // The key is taken from the browser: its own scroll would end at the first message that is loaded.
  expect(fireEvent.keyDown(viewOf(), { key: 'Home' })).toBe(false);
  await waitFor(() => expect(has('first')).toBe(true));
  expect(cursors(read)).toEqual(['cursor', 'next']);
  await waitFor(() => expect(viewOf().scrollTop).toBe(0));
});

test('a first page too short to fill the view reads earlier pages until the view can scroll', async () => {
  const read = pages(
    { seq: 1, items: range(90, 94), before: 'p2', after: 'cursor' },
    { seq: 2, items: range(0, 90), before: 'p3', after: 'p2' },
    { seq: 3, items: [message('first')], before: '', after: 'p3' },
  );
  render(<Reader items={[message('tail')]} before="cursor" />);
  await waitFor(() => expect(cursors(read)).toEqual(['cursor', 'p2', 'p3']));
  // Each page is read one time. That the reader stays at the end: e2e/transcript-history.spec.ts.
  await pause(100);
  expect(read).toHaveBeenCalledTimes(3);
});

test('Home pressed while a short first page reads an earlier one reads each page once and lands at the top', async () => {
  const first = Promise.withResolvers<HistoryPage>();
  const read = pages(first.promise, { seq: 2, items: [message('first')], before: '', after: 'next' });
  render(<Reader items={[message('tail')]} before="cursor" />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  fireEvent.keyDown(viewOf(), { key: 'Home' });
  first.resolve({ seq: 1, items: [message('middle')], before: 'next', after: 'cursor' });
  await waitFor(() => expect(has('first')).toBe(true));
  expect(viewOf().scrollTop).toBe(0);
  expect(cursors(read)).toEqual(['cursor', 'next']);
});

test('a short window away from the latest reads no page until the reader scrolls', async () => {
  const read = vi.spyOn(api, 'history').mockRejectedValue(new Error('No read expected'));
  onTestFinished(() => read.mockRestore());
  render(<Reader items={[message('middle')]} after="newer" />);
  await pause();
  expect(read).not.toHaveBeenCalled();
});

test('folded steps that never fill the view stop the reads before a page would push the latest reply out', async () => {
  const step = (id: string): Item => ({ id, time: '', kind: 'tool', tool: { name: 'bash', status: 'completed' } });
  const read = vi.spyOn(api, 'history').mockImplementation(async (_task, before) => {
    const page = Number(before.slice(1)) + 1;
    const items = Array.from({ length: 50 }, (_, i) => step(`p${page}-${i}`));
    return { seq: page, items, before: `p${page}`, after: before };
  });
  onTestFinished(() => read.mockRestore());
  const steps = Array.from({ length: 23 }, (_, i) => step(`p0-${i}`));
  render(<Reader items={[...steps, { id: 'reply', time: '', kind: 'assistant', text: 'reply' }]} before="p0" />);
  await pause(300);
  const reads = read.mock.calls.length;
  expect(reads).toBeLessThan(ACTIVE_ITEMS / 50);
  await pause(200);
  expect(read).toHaveBeenCalledTimes(reads);
  expect(screen.getByText('reply')).toBeTruthy();
  expect(screen.getByTestId('reader').dataset.historyAfter).toBe('');
  expect(screen.getByText('At the end')).toBeTruthy();
  press('Jump to the end');
  await pause(100);
  expect(read).toHaveBeenCalledTimes(reads);
  expect(screen.getByText('reply')).toBeTruthy();
});

/** An item that fills the window alone, so that only a newer edge stays. */
const oversized: Item = {
  id: 'old',
  kind: 'tool',
  time: '',
  tool: { name: 'bash', status: 'completed', output: 'x'.repeat(ACTIVE_BYTES / 2) },
};

test('a failed forward read shows how to retry at the newer end even with no older page', async () => {
  const read = pages({ seq: 1, items: [oversized], before: '', after: 'newer' });
  read.mockRejectedValueOnce(new Error('Read failed'));
  render(<Reader items={filled()} before="cursor" />);
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByTestId('reader').dataset.historyAfter).not.toBe(''));
  await wheel('down');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(directions(read)).toEqual(['older', 'newer']);
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(retry.dataset.act).toBe('newer');
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls[2][3]).toBe('newer');
});

/** Reads of older pages that wait for an answer, as over a slow network. None is read ahead: that starts 300 ms after the opening, which a busy machine can reach inside a test that counts the reads. */
function slowPages() {
  const later = window.setTimeout.bind(window);
  const timer = vi
    .spyOn(window, 'setTimeout')
    .mockImplementation((run, ms, ...rest) => (ms === 300 ? 0 : later(run, ms, ...rest)) as never);
  onTestFinished(() => timer.mockRestore());
  const read = vi.spyOn(api, 'history').mockImplementation(() => new Promise(() => {}));
  onTestFinished(() => read.mockRestore());
  return read;
}

test('Jump to the end while an older page loads ends that read, and the next scroll up reads it again', async () => {
  const read = slowPages();
  render(<Reader items={filled()} before="cursor" />);
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  // A jump that waits for that read ends with it: the reader wants the latest now.
  press('Go to message');
  press('Jump to the end');
  expect(read.mock.calls[0][2]?.aborted).toBe(true);
  await pause();
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValue({ seq: 2, items: [message('older')], before: '', after: '' });
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(cursors(read)[1]).toBe('cursor');
  await waitFor(() => expect(has('older')).toBe(true));
});

test('returning to the end with the wheel cancels an earlier read without a request for a newer page', async () => {
  const read = slowPages();
  render(<Reader items={filled()} before="cursor" />);
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(read.mock.calls[0][2]?.aborted).toBe(false);
  await wheel('down');
  await waitFor(() => expect(read.mock.calls[0][2]?.aborted).toBe(true));
  expect(directions(read)).toEqual(['older']);
});

test('a page that was given up is not asked for again until the reader moves, also when its end is in view', async () => {
  const read = slowPages();
  render(<Reader items={[message('tail')]} before="cursor" />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  press('Jump to the end');
  await pause(200);
  expect(read).toHaveBeenCalledOnce();
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test('a prompt sent while an older page loads leaves the older pages readable', async () => {
  const { user } = await openTask('t15');
  const read = slowPages();
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await user.type(composer(), 'Next step');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(read.mock.calls[0][2]?.aborted).toBe(true));
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test('Space pages toward newer history after older pages loaded, as PageDown does', async () => {
  const read = pages({ seq: 1, items: [oversized], before: '', after: 'newer' });
  read.mockRejectedValueOnce(new Error('Read failed'));
  render(<Reader items={filled()} before="cursor" />);
  await wheel('up');
  await waitFor(() => expect(screen.getByTestId('reader').dataset.historyAfter).not.toBe(''));
  fireEvent.keyDown(viewOf(), { key: ' ', shiftKey: true });
  await pause();
  expect(read).toHaveBeenCalledOnce();
  fireEvent.keyDown(viewOf(), { key: ' ' });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(directions(read)[1]).toBe('newer');
});

test('a prompt sent while scrolled up lands on the latest; a steer leaves the reader where they are', async () => {
  const { user, mock } = await openTask('t15');
  const view = viewOf();
  const end = () => view.scrollHeight - view.clientHeight;
  const scrollUp = async () => {
    for (let i = 0; i < 4; i++) {
      fireEvent.wheel(view, { deltaY: -5 * PIECE });
      view.scrollTop -= 5 * PIECE;
      fireEvent.scroll(view);
    }
    await rest();
  };
  await scrollUp();
  expect(view.scrollTop).toBeLessThan(end());
  await user.type(composer(), 'Next step');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.map((r) => r.route)).toContain('prompt'));
  await waitFor(() => expect(view.scrollTop).toBe(end()));
  // The turn now runs: Enter steers it.
  await waitFor(() => expect(screen.getByRole('button', { name: /^Send now/ })).toBeTruthy());
  await scrollUp();
  const place = seen();
  // At once: letter by letter, the turn of the mock can be over on a slow computer.
  await user.click(composer());
  await user.paste('Also this');
  await user.click(screen.getByRole('button', { name: /^Send now/ }));
  await waitFor(() => expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(2));
  expect(mock.received.filter((r) => r.route === 'prompt')[1].body.mode).toBe('steer');
  expect(seen()).toEqual(place);
});

/** The sign that an older page is on its way. */
const waits = () => !!viewOf().querySelector('[data-side="older"] .nd-spinner');

test('the page before the loaded ones is here before the reader goes up, and is not read again', async () => {
  const read = pages(
    { seq: 9, items: range(50, 100), before: 'second', after: '' },
    { seq: 9, items: range(20, 50), before: 'third', after: '' },
    { seq: 9, items: range(0, 20), before: '', after: '' },
  );
  render(<Reader items={filled(message('here'))} before="first" />);
  await waitFor(() => expect(cursors(read)).toEqual(['first', 'second']));
  await pause();
  // It waits outside the conversation.
  expect(viewOf().textContent).not.toContain('m99');
  await wheel('up');
  await waitFor(() => expect(cursors(read)).toEqual(['first', 'second', 'third']));
  await pause();
  expect(waits()).toBe(false);
  expect(read).toHaveBeenCalledTimes(3);
});

test('a read that ends as the thread goes behind another view does not leave its loading sign for good', async () => {
  const read = pages(new Promise<HistoryPage>(() => {}), { seq: 9, items: range(50, 100), before: '', after: '' });
  const items = filled(message('here'));
  const { rerender } = render(<Reader items={items} before="first" />);
  await wheel('up');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(waits()).toBe(true);
  rerender(<Reader items={items} before="first" active={false} />);
  await waitFor(() => expect(read.mock.calls[0][2]?.aborted).toBe(true));
  // The reader is still at the top: the page is read again, and this time it comes.
  rerender(<Reader items={items} before="first" />);
  await waitFor(() => expect(has('m99')).toBe(true));
  expect(waits()).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});

test('pages that only add work to a folded line come along with the next one, so a scroll is never without an answer', async () => {
  const step = (id: string): Item => ({ ...message(id), kind: 'tool', tool: { name: 'bash', status: 'completed' } });
  const steps = (page: string) => Array.from({ length: 50 }, (_, i) => step(`${page}-${i}`));
  const read = pages(
    { seq: 9, items: steps('a'), before: 'second', after: '' },
    { seq: 9, items: steps('b'), before: 'third', after: '' },
    { seq: 9, items: range(50, 100), before: 'fourth', after: '' },
  );
  render(<Reader items={filled(message('here'))} before="first" />);
  await wheel('up');
  await waitFor(() => expect(has('m99')).toBe(true));
  expect(cursors(read).slice(0, 3)).toEqual(['first', 'second', 'third']);
  expect(screen.getByTestId('reader').dataset.historyBefore).toBe('fourth');
});

test('a short first page is filled also where React makes each effect two times, as in development', async () => {
  const read = pages({ seq: 9, items: range(0, 100), before: '', after: '' });
  read.mockResolvedValue({ seq: 9, items: range(0, 100), before: '', after: '' });
  render(
    <StrictMode>
      <Reader items={[message('tail')]} before="first" />
    </StrictMode>,
  );
  await waitFor(() => expect(has('m99')).toBe(true));
  await pause();
  expect(waits()).toBe(false);
});

test('a page that was read ahead is read again when an item outside the loaded ones changed after it', async () => {
  const page: HistoryPage = { seq: 9, items: range(50, 100), before: '', after: '' };
  const read = pages(page, { ...page, seq: 12 });
  const store = createPageStore(initialState, { append: () => {}, set: () => {}, delete: () => {} });
  render(
    <Page value={{ ...store, now: () => ({ ...initialState, missedSeq: 11 }) }}>
      <Reader items={filled(message('here'))} before="first" />
    </Page>,
  );
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await pause();
  await wheel('up');
  await waitFor(() => expect(has('m99')).toBe(true));
  expect(read).toHaveBeenCalledTimes(2);
});

test('no page is read a second time as the reader goes up', async () => {
  const read = vi.spyOn(api, 'history').mockImplementation(async (_task, before) => {
    const page = Number(before.slice(1));
    return { seq: 9, items: range(page * 50, page * 50 + 50), before: page ? `p${page - 1}` : '', after: '' };
  });
  onTestFinished(() => read.mockRestore());
  render(<Reader items={filled(message('here'))} before="p9" />);
  for (let n = 0; n < 40 && !has('m0'); n++) {
    await wheel('up');
    await pause(60);
  }
  await waitFor(() => expect(has('m0')).toBe(true));
  const all = read.mock.calls.map((call) => `${call[3]} ${call[1]}`);
  expect(all).toEqual([...new Set(all)]);
});

test('a read ahead that takes too long is given up once, without another request', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  const read = vi
    .spyOn(api, 'history')
    .mockImplementation(
      (_task, _before, signal) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    );
  onTestFinished(() => read.mockRestore());
  render(<Reader items={filled(message('here'))} before="first" />);
  // It starts on its own, then the reader waits for it.
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(read).toHaveBeenCalledOnce();
  fireEvent.wheel(viewOf(), { deltaY: -100 });
  viewOf().scrollTop = 0;
  fireEvent.scroll(viewOf());
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(waits()).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(waits()).toBe(false);
  expect(screen.getAllByText(/took too long/).length).toBeGreaterThan(0);
  expect(read).toHaveBeenCalledOnce();
});
