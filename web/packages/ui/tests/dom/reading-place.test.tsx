// A Thread left above its end comes back at the row the reader was on: at once from what is held, else once the pages up to it are read.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useReducer, useRef, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type HistoryPage, type Item, type SessionDetail } from '../../src/api';
import { useLiveDock } from '../../src/components/transcript/liveLine';
import { useTaskHistory } from '../../src/components/task/useTaskHistory';
import { itemCursor } from '../../src/lib/historyWindow';
import { MAX_PAGES, openAtTurn, turnTarget } from '../../src/lib/turnTarget';
import { initialState, reducer } from '../../src/state';

const VIEW = 500,
  ROW = 100;
const message = (id: string): Item => ({ id, time: '', kind: 'user', text: id });
const messages = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => message(`m${String(from + i).padStart(2, '0')}`));

/** The conversation as the browser lays it out: rows of 100px in a 500px view. */
let top = 0;
const view = () => screen.getByTestId('reader');
const rows = () => [...view().querySelectorAll('[data-history-anchor]')];
const height = () => rows().length * ROW;
beforeEach(() => {
  top = 0;
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if ((this as HTMLElement).dataset.testid === 'reader') return new DOMRect(0, 0, 800, VIEW);
    const at = this.hasAttribute('data-history-anchor') ? rows().indexOf(this) : -1;
    return at < 0 ? rect.call(this) : new DOMRect(0, at * ROW - top, 800, ROW);
  });
});
afterEach(() => vi.restoreAllMocks());

function Reader({
  id,
  items,
  before = '',
  active = true,
  history: record = 'loaded',
}: Readonly<{ id: string; items: Item[]; before?: string; active?: boolean; history?: string }>) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [state, dispatch] = useReducer(reducer, {
    ...initialState,
    selectedId: id,
    detail: {
      id,
      representation: 'compact-v1',
      history_before: before,
      items,
      interactions: [],
      subagents: [],
    } as unknown as SessionDetail,
  });
  const liveDock = useLiveDock();
  const history = useTaskHistory({
    session: { ...state.detail!, history: record } as SessionDetail,
    compactWindow: true,
    active,
    working: false,
    snapshotSeq: 0,
    historyGeneration: 0,
    itemSeq: 0,
    historyRequest: state.historyRequest,
    dispatch,
    liveDock,
    scrollerRef,
    onHistoryReset: vi.fn(),
    onClearSince: vi.fn(),
  });
  return (
    <div
      ref={(el) => {
        scrollerRef.current = el;
        if (!el) return;
        Object.defineProperties(el, {
          clientHeight: { configurable: true, get: () => VIEW },
          scrollHeight: { configurable: true, get: () => height() },
          scrollTop: {
            configurable: true,
            get: () => top,
            set: (v: number) => (top = Math.max(0, Math.min(v, height() - VIEW))),
          },
        });
      }}
      {...history.scrollHandlers}
      data-testid="reader"
      data-seeking={history.seeking}
      data-jump={history.jump}
      data-error={state.historyRequest?.error}
    >
      <button type="button" onClick={history.scrollToBottom}>
        Jump to bottom
      </button>
      <div ref={history.log}>
        {history.visibleItems.map((item) => (
          <div key={item.id} data-history-anchor={item.id}>
            {item.id}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The reader scrolls to `to`, as a wheel does. */
function scroll(to: number) {
  fireEvent.wheel(view(), { deltaY: to - top });
  view().scrollTop = to;
  fireEvent.scroll(view());
}
/** Opens a Thread and waits for all of its rows: a long one draws its last first. */
async function open(thread: ReactElement<{ items: Item[] }>) {
  const page = render(thread);
  await waitFor(() => expect(rows()).toHaveLength(thread.props.items.length));
  fireEvent.scroll(view());
  return page;
}
const seeking = () => view().dataset.seeking === 'true';

test('a Thread comes back where it was left, and at its end when it was left there', async () => {
  const items = messages(0, 20);
  const first = await open(<Reader id="near" items={items} />);
  expect(top).toBe(1500);
  scroll(730);
  first.unmount();

  // Two more messages came; rows above and below do not matter, the row the reader was on does.
  top = 0;
  const again = await open(<Reader id="near" items={messages(0, 22)} />);
  expect(top).toBe(730);
  expect(seeking()).toBe(false);
  expect(view().dataset.jump).toBe('true');
  fireEvent.click(screen.getByText('Jump to bottom'));
  expect(top).toBe(1700);
  again.unmount();

  top = 0;
  await open(<Reader id="near" items={messages(0, 24)} />);
  expect(top).toBe(1900);
  expect(view().dataset.jump).toBe('false');
});

test('a place older than the page a Thread opens with is reached before anything shows', async () => {
  const first = await open(<Reader id="far" items={messages(0, 30)} />);
  scroll(250);
  first.unmount();

  const page = Promise.withResolvers<HistoryPage>();
  vi.spyOn(api, 'history').mockReturnValueOnce(page.promise);
  render(<Reader id="far" items={messages(20, 30)} before="older" />);
  expect(seeking()).toBe(true);
  page.resolve({ seq: 1, items: messages(0, 20), before: '' });
  await waitFor(() => expect(seeking()).toBe(false));
  expect(rows()).toHaveLength(30);
  expect(top).toBe(250);
});

test('a place the history no longer holds, or cannot read, opens the Thread at its end', async () => {
  const first = await open(<Reader id="gone" items={messages(0, 30)} />);
  scroll(250);
  first.unmount();
  const second = await open(<Reader id="gone" items={messages(10, 30)} />);
  await waitFor(() => expect(top).toBe(1500));
  expect(seeking()).toBe(false);
  scroll(700);
  second.unmount();

  vi.spyOn(api, 'history').mockRejectedValueOnce(new Error('offline'));
  render(<Reader id="gone" items={messages(20, 30)} before="older" />);
  await waitFor(() => expect(seeking()).toBe(false));
  expect(top).toBe(500);
});

test('the copy held of a Thread shows the place first, and the fresh one keeps where the reader went from there', async () => {
  const items = messages(0, 20);
  const first = await open(<Reader id="copy" items={items} />);
  scroll(730);
  first.unmount();

  top = 0;
  const copy = render(<Reader id="copy" items={items} active={false} />);
  expect(top).toBe(730);
  // Rows taking their height scroll the view too; that is no new place.
  fireEvent.scroll(view());
  scroll(420);
  top = 0;
  copy.rerender(<Reader id="copy" items={items} />);
  expect(top).toBe(420);
  scroll(610);
  copy.unmount();

  // Left again before the fresh copy came: the place stays. A record still being read is waited for.
  top = 0;
  const left = render(<Reader id="copy" items={[]} active={false} history="loading" />);
  expect(seeking()).toBe(false);
  left.unmount();
  const unread = render(<Reader id="copy" items={[]} active={false} />);
  expect(seeking()).toBe(true);
  unread.unmount();
  render(<Reader id="copy" items={items} />);
  expect(top).toBe(610);
});

/** A record of `count` items, one a second: the message "ask" and what its turn did. The service gives it in pages of 50. */
function record(count: number) {
  const items = Array.from({ length: count }, (_, i): Item => ({
    id: i ? `s${i}` : 'ask',
    kind: i ? 'assistant' : 'user',
    text: i ? 'ok' : 'ask',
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
const flashed = () => document.querySelector('[data-nd-flash]')?.getAttribute('data-history-anchor');

test('a hit in a turn longer than the window is read towards its message, never to and fro', async () => {
  const { turn, newest, before, ways } = record(400);
  openAtTurn('long', turn);
  render(<Reader id="long" items={newest} before={before} />);
  await waitFor(() => expect(flashed()).toBe('ask'));
  expect(ways()).toEqual(Array(7).fill('older'));
  expect(seeking()).toBe(false);
});

test('a hit too far back is not read for ever: the Thread shows the nearest place', async () => {
  const { newest, before, ways } = record(4000);
  openAtTurn('old', { message: 'Another one', ended_at: new Date(1000).toISOString() });
  render(<Reader id="old" items={newest} before={before} />);
  await waitFor(() => expect(flashed()).toBeTruthy(), { timeout: 4000 });
  // The page after the last is read ahead, as after any.
  expect(ways()).toEqual(Array(MAX_PAGES + 1).fill('older'));
  expect(flashed()).toBe(rows()[0].getAttribute('data-history-anchor'));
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
  expect(view().dataset.error).toContain('offline');
  expect(ways()).toEqual(['older']);
  act(() => openAtTurn('failed', turn));
  await waitFor(() => expect(flashed()).toBe('ask'));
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
  await waitFor(() => expect(flashed()).toBe('ask'));
});

test('without scroll anchoring (WebKit) the place is held while the rows around it settle, until a touch; a turn out of view takes its own height first', async () => {
  const observers: { run: () => void; off: boolean }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      entry: { run: () => void; off: boolean };
      constructor(run: () => void) {
        this.entry = { run, off: false };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() {
        this.entry.off = true;
      }
    },
  );
  vi.stubGlobal('CSS', { ...CSS, supports: () => false, escape: (id: string) => id });
  vi.resetModules();
  try {
    const { showPlace } = await import('../../src/components/HistoryAnchor');
    const page = document.createElement('div');
    page.innerHTML =
      '<div data-reply="a"><p id="item-a"></p></div><div data-reply="b"></div><div data-reply="c"></div>';
    document.body.append(page);
    const [a, b, c] = [...page.querySelectorAll<HTMLElement>('[data-reply]')];
    const row = page.querySelector<HTMLElement>('#item-a')!;
    let scrolled = 0,
      above = 1000;
    Object.defineProperties(page, {
      clientHeight: { value: VIEW },
      scrollTop: { get: () => scrolled, set: (v: number) => (scrolled = v) },
    });
    page.getBoundingClientRect = () => new DOMRect(0, 40, 800, VIEW);
    for (const el of [a, row]) el.getBoundingClientRect = () => new DOMRect(0, 40 + above - scrolled, 800, 180);
    b.getBoundingClientRect = () => new DOMRect(0, 40 + above + 180 - scrolled, 800, 180);
    c.getBoundingClientRect = () => new DOMRect(0, 40 + above + 900 - scrolled, 800, 180);

    showPlace(page, page, row, -60);
    expect(scrolled).toBe(1060);
    expect([a, b, c].map((turn) => turn.style.contentVisibility)).toEqual(['visible', 'visible', '']);
    // A row above takes 80px more: the view follows it, and does not move when nothing did.
    above += 80;
    observers.at(-1)!.run();
    expect(scrolled).toBe(1140);
    observers.at(-1)!.run();
    expect(scrolled).toBe(1140);
    // Another place takes over; a touch lets it go.
    showPlace(page, page, row, 0);
    expect(observers.at(-2)!.off).toBe(true);
    expect(observers.at(-1)!.off).toBe(false);
    fireEvent.touchStart(page);
    expect(observers.at(-1)!.off).toBe(true);
    page.remove();
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
