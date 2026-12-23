// A subagent's view comes back where the reader left it, for each Thread and subagent, while the page lives.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import type { ApiClient, HistoryPage, Item, SessionDetail, Subagent } from '../../src/api';
import { DetailsProvider } from '../../src/components/Details';
import { AgentTranscriptView } from '../../src/components/subagents/transcript';
import { itemCursor } from '../../src/lib/historyWindow';

const VIEW = 500,
  ROW = 100;
const messages = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, i) => {
    const id = `m${String(from + i).padStart(2, '0')}`;
    return { id, kind: 'user', time: '2026-12-23T10:00:00Z', text: id, agent_id: 'counter' };
  });

/** The transcript as the browser lays it out: rows of 100px in a 500px view. */
let top = 0;
const view = () => screen.getByRole('region', { name: 'Transcript of Counter' });
const rows = () => [...view().querySelectorAll('[data-history-anchor]')];
const height = () => rows().length * ROW;
beforeEach(() => {
  top = 0;
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'region') return new DOMRect(0, 0, 800, VIEW);
    if (this.hasAttribute('data-history-window')) return new DOMRect(0, -top, 800, height());
    const at = this.hasAttribute('data-history-anchor') ? rows().indexOf(this) : -1;
    return at < 0 ? rect.call(this) : new DOMRect(0, at * ROW - top, 800, ROW);
  });
  for (const [name, value] of Object.entries({
    clientHeight: { get: () => VIEW },
    scrollHeight: { get: () => height() },
    scrollTop: { get: () => top, set: (v: number) => (top = Math.max(0, Math.min(v, height() - VIEW))) },
  }))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...value });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const name of ['clientHeight', 'scrollHeight', 'scrollTop']) Reflect.deleteProperty(HTMLElement.prototype, name);
});

const pending = () => new Promise<never>(() => {});
interface Shown {
  thread: string;
  id?: string;
  status?: Subagent['status'];
  items?: Item[];
}
const transcript = ({ thread, id = 'counter', status = 'completed', items }: Shown) => (
  <AgentTranscriptView
    name="Counter"
    provider="copilot"
    sessionId={thread}
    workdir="/w"
    subagent={{ id, name: 'Counter', status, background: true } as Subagent}
    interactions={[]}
    transcript={items && { items, loading: false }}
    snapshotSeq={0}
    spawner="Thread"
  />
);
const show = (shown: Shown) =>
  render(
    <ApiContext.Provider value={{ subagent: pending } as unknown as ApiClient}>
      {transcript(shown)}
    </ApiContext.Provider>,
  );

/** The reader scrolls to `to`, as a wheel does. */
function scroll(to: number) {
  fireEvent.wheel(view(), { deltaY: to - top });
  view().scrollTop = to;
  fireEvent.scroll(view());
}

test('a finished subagent opens at its start, then where it was left; another one, or another Thread, has its own place', () => {
  const items = messages(0, 20);
  const first = show({ thread: 'a', items });
  expect(top).toBe(0);
  scroll(730);
  first.unmount();
  top = 0;
  const other = show({ thread: 'a', id: 'other', items });
  expect(top).toBe(0);
  other.unmount();
  show({ thread: 'b', items }).unmount();
  expect(top).toBe(0);
  // Rows came above the place meanwhile: the same row is at the same height.
  const again = show({ thread: 'a', items: [...messages(90, 93), ...items] });
  expect(top).toBe(1030);
  // Back at its start there is no place to keep.
  scroll(0);
  again.unmount();
  show({ thread: 'a', items: [...messages(80, 83), ...items] });
  expect(top).toBe(0);
});

test('a running subagent left at its end follows its end, and one left above it stays there', () => {
  const first = show({ thread: 'run', status: 'running', items: messages(0, 20) });
  expect(top).toBe(1500);
  first.unmount();
  const second = show({ thread: 'run', status: 'running', items: messages(0, 30) });
  expect(top).toBe(2500);
  scroll(640);
  second.unmount();
  show({ thread: 'run', status: 'running', items: messages(0, 40) });
  expect(top).toBe(640);
});

/** A detail stream the test feeds the newest page into. */
class Stream {
  static CLOSED = 2;
  static last: Stream;
  readyState = 1;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: { data: string }) => void>();
  constructor() {
    Stream.last = this;
  }
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    this.listeners.set(name, listener);
  }
  close() {
    this.readyState = Stream.CLOSED;
  }
}

/** Shows a compact subagent: its newest page comes on the stream, the pages before it from `history`. */
async function showCompact(thread: string, history: (before: string) => Promise<HistoryPage>, from = 20) {
  vi.stubGlobal('EventSource', Stream);
  const opened = Stream.last;
  const api = {
    detailEventsUrl: () => '/api/events/detail',
    subagentHistory: vi.fn((_s: string, _a: string, before: string) => history(before)),
  };
  const session = { id: thread, epoch: 'e1', representation: 'compact-v1', detail_stream: true, items: [] };
  const page = render(
    <ApiContext.Provider value={api as unknown as ApiClient}>
      <DetailsProvider
        session={session as unknown as SessionDetail}
        active
        generation={0}
        versions={{}}
        onAuthLost={() => {}}
      >
        {transcript({ thread, status: 'running' })}
      </DetailsProvider>
    </ApiContext.Provider>,
  );
  await waitFor(() => expect(Stream.last).not.toBe(opened));
  const items = messages(from, 40);
  const frame = (name: string, data: object = {}) =>
    Stream.last.listeners.get(name)!({
      data: JSON.stringify({ session_id: thread, epoch: 'e1', agent_id: 'counter', seq: 5, ...data }),
    });
  act(() => {
    frame('detail_snapshot', { items, before: from ? itemCursor(items[0].id) : '' });
    frame('detail_ready');
  });
  return { page, api };
}
const hidden = () => view().querySelector('[data-history-window]')!.closest('.invisible') !== null;

test('a place on an earlier page: the pages up to it are read first, with nothing else shown meanwhile', async () => {
  const older = async (): Promise<HistoryPage> =>
    ({ items: messages(0, 20), before: '', after: '', seq: 4, epoch: 'e1' }) as unknown as HistoryPage;
  const first = await showCompact('paged', older, 0);
  expect(top).toBe(3500);
  scroll(530);
  first.page.unmount();
  let answer: (page: HistoryPage) => void = () => {};
  const { api } = await showCompact('paged', () => new Promise((resolve) => (answer = resolve)));
  expect(hidden()).toBe(true);
  await waitFor(() => expect(api.subagentHistory).toHaveBeenCalledTimes(1));
  expect(hidden()).toBe(true);
  answer(await older());
  await waitFor(() => expect(hidden()).toBe(false));
  expect(top).toBe(530);
  vi.unstubAllGlobals();
});

test('a place that is gone, or whose page cannot be read, gives way to the end of a running subagent', async () => {
  const first = await showCompact('gone', pending, 0);
  scroll(530);
  first.page.unmount();
  await showCompact('gone', () => Promise.reject(new Error('offline')));
  await waitFor(() => expect(hidden()).toBe(false));
  expect(await screen.findByText('offline')).toBeTruthy();
  expect(top).toBe(1500);
  vi.unstubAllGlobals();
});
