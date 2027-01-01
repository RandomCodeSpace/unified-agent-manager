// A subagent's view comes back where the reader left it, for each Thread and subagent, while the page lives.
import { createTexts } from '@nodaic/ui';
import { GrowingTexts } from '../../src/lib/growing';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import type { ApiClient, HistoryPage, Item, SessionDetail, Subagent } from '../../src/api';
import { DetailsProvider } from '../../src/components/Details';
import { AgentTranscriptView } from '../../src/components/subagents/transcript';
import { itemCursor } from '../../src/lib/historyWindow';
import { PIECE, layOut, rest, scrollTo, seen, viewOf } from './layout';

const messages = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, i) => {
    const id = `m${String(from + i).padStart(2, '0')}`;
    return { id, kind: 'user', time: '2026-12-23T10:00:00Z', text: id, agent_id: 'counter' };
  });

/** The line over the messages: who asked. */
const HEAD = PIECE;
/** The view has room for ten messages. */
beforeEach(() => layOut(10 * PIECE));
afterEach(() => vi.restoreAllMocks());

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
const show = async (shown: Shown) => {
  const page = render(
    <ApiContext.Provider value={{ subagent: pending } as unknown as ApiClient}>
      {transcript(shown)}
    </ApiContext.Provider>,
  );
  await rest();
  return page;
};

test('a finished subagent opens at its start, then where it was left; another one, or another Thread, has its own place', async () => {
  const items = messages(0, 20);
  const first = await show({ thread: 'a', items });
  expect(viewOf().scrollTop).toBe(0);
  await scrollTo(HEAD + 7 * PIECE + 13);
  expect(seen()).toEqual(['m07', 13]);
  first.unmount();
  const other = await show({ thread: 'a', id: 'other', items });
  expect(viewOf().scrollTop).toBe(0);
  other.unmount();
  const elsewhere = await show({ thread: 'b', items });
  expect(viewOf().scrollTop).toBe(0);
  elsewhere.unmount();
  // Rows came above the place meanwhile: the same row is at the same height.
  const again = await show({ thread: 'a', items: [...messages(90, 93), ...items] });
  expect(seen()).toEqual(['m07', 13]);
  // Left at its start, it opens there.
  await scrollTo(0);
  again.unmount();
  await show({ thread: 'a', items: [...messages(80, 83), ...items] });
  expect(viewOf().scrollTop).toBe(0);
});

test('a running subagent left at its end follows its end, and one left above it stays there', async () => {
  const first = await show({ thread: 'run', status: 'running', items: messages(0, 20) });
  expect(seen()).toEqual(['m10', 0]);
  first.unmount();
  const second = await show({ thread: 'run', status: 'running', items: messages(0, 30) });
  expect(seen()).toEqual(['m20', 0]);
  await scrollTo(HEAD + 6 * PIECE + 4);
  second.unmount();
  await show({ thread: 'run', status: 'running', items: messages(0, 40) });
  expect(seen()).toEqual(['m06', 4]);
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
async function showCompact(
  thread: string,
  history: (before: string) => Promise<HistoryPage>,
  from = 20,
  items = messages(from, 40),
) {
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
        <GrowingTexts value={createTexts()}>{transcript({ thread, status: 'running' })}</GrowingTexts>
      </DetailsProvider>
    </ApiContext.Provider>,
  );
  await waitFor(() => expect(Stream.last).not.toBe(opened));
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
/** The words that say it loads stand in place of the messages. */
const hidden = () => !!screen.queryByText('Loading the transcript…') && !viewOf().querySelector('[data-id]');

test('a place on an earlier page: the pages up to it are read first, with nothing else shown meanwhile', async () => {
  const older = async (): Promise<HistoryPage> =>
    ({ items: messages(0, 20), before: '', after: '', seq: 4, epoch: 'e1' }) as unknown as HistoryPage;
  const first = await showCompact('paged', older, 0);
  await rest();
  expect(seen()).toEqual(['m30', 0]);
  await scrollTo(HEAD + 5 * PIECE);
  first.page.unmount();
  let answer: (page: HistoryPage) => void = () => {};
  const { api } = await showCompact('paged', () => new Promise((resolve) => (answer = resolve)));
  expect(hidden()).toBe(true);
  await waitFor(() => expect(api.subagentHistory).toHaveBeenCalledTimes(1));
  expect(hidden()).toBe(true);
  answer(await older());
  await waitFor(() => expect(hidden()).toBe(false));
  await rest();
  // The message is on screen again, near the start of the view.
  expect(['m03', 'm04', 'm05']).toContain(seen()[0]);
  vi.unstubAllGlobals();
});

test('a place that is gone, or whose page cannot be read, gives way to the end of a running subagent', async () => {
  const first = await showCompact('gone', pending, 0);
  await rest();
  await scrollTo(HEAD + 5 * PIECE);
  first.page.unmount();
  await showCompact('gone', () => Promise.reject(new Error('offline')));
  await waitFor(() => expect(hidden()).toBe(false));
  await rest();
  expect(seen()).toEqual(['m30', 0]);
  // The failure stands above the messages.
  await scrollTo(0);
  expect(within(viewOf()).getByText('offline')).toBeTruthy();
  vi.unstubAllGlobals();
});

test('a partial reply on the compact detail stream is visible before it ends', async () => {
  const ask = messages(0, 1)[0];
  const reply: Item = { ...ask, id: 'a1', kind: 'assistant', text: 'Streaming words here', partial: true };
  await showCompact('partial', pending, 0, [ask, reply]);
  await waitFor(() => expect(viewOf().textContent).toContain('Streaming words here'));
});
