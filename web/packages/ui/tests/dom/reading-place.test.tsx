// A Thread left above its end comes back at the message the reader was at, once the pages up to it are read. In a browser,
// with its real sizes: e2e/transcript-place.spec.ts.
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type HistoryPage, type Item } from '../../src/api';
import { itemCursor } from '../../src/lib/historyWindow';
import { MAX_PAGES, openAtTurn, turnTarget } from '../../src/lib/turnTarget';
import { landedAt } from './details';
import { PIECE, layOut, rest, scrollTo, seen, viewOf } from './layout';
import { Reader, message } from './reader';

const messages = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => message(`m${String(from + i).padStart(2, '0')}`));

/** The view has room for ten messages. */
beforeEach(() => layOut(10 * PIECE));
afterEach(() => vi.restoreAllMocks());

async function open(thread: ReactElement) {
  const page = render(thread);
  await rest();
  return page;
}
const seeking = () => !!screen.queryByText('Loading earlier messages…');

test('a place older than the page a Thread opens with is reached before anything shows', async () => {
  const first = await open(<Reader id="far" items={messages(0, 40)} />);
  await scrollTo(5 * PIECE);
  expect(seen()).toEqual(['m05', 0]);
  first.unmount();

  const page = Promise.withResolvers<HistoryPage>();
  vi.spyOn(api, 'history').mockReturnValueOnce(page.promise);
  render(<Reader id="far" items={messages(20, 40)} before="older" />);
  expect(seeking()).toBe(true);
  expect(viewOf().closest('.invisible')).toBeTruthy();
  page.resolve({ seq: 1, items: messages(0, 20), before: '' });
  await waitFor(() => expect(seeking()).toBe(false));
  await rest();
  // The message is on screen again, near the start of the view.
  expect(['m03', 'm04', 'm05']).toContain(seen()[0]);
});

test('a place the history no longer holds, or cannot read, opens the Thread at its end', async () => {
  const first = await open(<Reader id="gone" items={messages(0, 40)} />);
  await scrollTo(5 * PIECE);
  first.unmount();
  const second = await open(<Reader id="gone" items={messages(10, 40)} />);
  await waitFor(() => expect(seen()).toEqual(['m30', 0]));
  expect(seeking()).toBe(false);
  await scrollTo(7 * PIECE);
  second.unmount();

  vi.spyOn(api, 'history').mockRejectedValueOnce(new Error('offline'));
  render(<Reader id="gone" items={messages(20, 40)} before="older" />);
  await waitFor(() => expect(seeking()).toBe(false));
  await rest();
  expect(seen()).toEqual(['m30', 0]);
});

/** A record of `count` items, one a second: the message "ask" and what its turn did. The service gives it in pages of 50. */
function record(count: number) {
  const items = Array.from({ length: count }, (_, i): Item => ({
    id: i ? `s${i}` : 'ask',
    kind: i ? 'assistant' : 'user',
    text: i ? `Text ${i}.` : 'ask',
    time: new Date(i * 1000).toISOString(),
  }));
  const cursor = (i: number) => (i > 0 && i < count ? itemCursor(items[i].id) : '');
  const history = vi.spyOn(api, 'history').mockImplementation((_id, before, _signal, direction) => {
    const at = items.findIndex((item) => itemCursor(item.id) === before);
    const [from, to] = direction === 'newer' ? [at + 1, Math.min(count, at + 51)] : [Math.max(0, at - 50), at];
    return Promise.resolve({
      seq: 1,
      items: items.slice(from, to),
      before: cursor(from),
      after: to < count ? cursor(to - 1) : '',
    });
  });
  return {
    turn: { message: 'ask', ended_at: new Date(count * 1000).toISOString() },
    newest: items.slice(-50),
    before: cursor(count - 50),
    ways: () => history.mock.calls.map((call) => call[3]),
  };
}
const lit = () => document.querySelector('.nd-talk-list [data-nd-flash]');

test('a hit in a turn longer than the window is read towards its message, never to and fro', async () => {
  const { turn, newest, before, ways } = record(400);
  openAtTurn('long', turn);
  render(<Reader id="long" items={newest} before={before} />);
  await waitFor(() => expect(landedAt()).toBe('ask'));
  expect(ways()).toEqual(Array(7).fill('older'));
  expect(seeking()).toBe(false);
});

test('a hit too far back is not read for ever: the Thread shows the nearest place', async () => {
  const { newest, before, ways } = record(4000);
  openAtTurn('old', { message: 'Another one', ended_at: new Date(1000).toISOString() });
  render(<Reader id="old" items={newest} before={before} />);
  await waitFor(() => expect(lit()).toBeTruthy(), { timeout: 4000 });
  // The page after the last is read ahead, as after any.
  expect(ways()).toEqual(Array(MAX_PAGES + 1).fill('older'));
  expect(viewOf().querySelector('.nd-talk-words')!.contains(lit())).toBe(true);
  expect(seeking()).toBe(false);
  expect(turnTarget('old')).toBeUndefined();
});

test('a hit not reached when the reader leaves is not gone to at the next visit', async () => {
  const { turn, newest, before } = record(400);
  const reads = vi.spyOn(api, 'history').mockReturnValue(new Promise(() => {}));
  openAtTurn('left', turn);
  const first = render(<Reader id="left" items={newest} before={before} />);
  await waitFor(() => expect(reads).toHaveBeenCalled());
  first.unmount();
  await waitFor(() => expect(turnTarget('left')).toBeUndefined());
  reads.mockClear();
  render(<Reader id="left" items={newest} before={before} />);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(reads).not.toHaveBeenCalled();
  expect(seeking()).toBe(false);
});

test('a read that failed ends its own search, and not the next one, which does not wait either', async () => {
  const { turn, newest, before, ways } = record(120);
  vi.mocked(api.history).mockRejectedValueOnce(new Error('offline'));
  openAtTurn('failed', turn);
  render(<Reader id="failed" items={newest} before={before} />);
  await waitFor(() => expect(turnTarget('failed')).toBeUndefined());
  expect(screen.getByText(/offline/)).toBeTruthy();
  expect(ways()).toEqual(['older']);
  act(() => openAtTurn('failed', turn));
  await waitFor(() => expect(landedAt()).toBe('ask'));
  expect(turnTarget('failed')).toBeUndefined();
});

test('a render that mounts the Thread twice still goes to the hit', async () => {
  const { turn, newest, before } = record(120);
  openAtTurn('twice', turn);
  render(
    <StrictMode>
      <Reader id="twice" items={newest} before={before} />
    </StrictMode>,
  );
  await waitFor(() => expect(landedAt()).toBe('ask'));
});
