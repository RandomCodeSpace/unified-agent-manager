// One event stream per page: a Thread switch moves it (POST /api/events/watch) instead of reopening it, so the
// workspace is not sent again; a stream that drops or a service that cannot move it still ends on the selected Thread.
import { act, render, waitFor } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError, type ApiClient, type SessionDetail, type SessionSummary } from '../../src/api';
import { RecentTasks } from '../../src/lib/recentTasks';
import { useEventStream, type SweptMembership } from '../../src/lib/useEventStream';
import { Page, usePage } from '../../src/lib/page';
import { initialState, type State } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';

class FakeSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static opened: FakeSource[] = [];
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeSource.opened.push(this);
  }
  get session() {
    return new URL(this.url, 'http://uam.test').searchParams.get('session');
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {
    this.readyState = FakeSource.CLOSED;
    this.closed = true;
  }
  emit(name: string, data: object) {
    act(() => {
      for (const listener of this.listeners.get(name) ?? [])
        listener(new MessageEvent(name, { data: JSON.stringify(data) }));
    });
  }
  /** The browser gave up on the stream (a non-200 answer). */
  fail() {
    this.readyState = FakeSource.CLOSED;
    act(() => this.onerror?.(new Event('error')));
  }
}

const summary = (id: string) =>
  ({ id, project_id: 'p1', name: id, updated_at: '2026-12-13T10:00:00Z' }) as SessionSummary;
const detail = (id: string) =>
  ({
    ...summary(id),
    representation: 'compact-v1',
    epoch: 'e1',
    detail_stream: true,
    items: [],
    interactions: [],
    subagents: [],
    history_truncated: false,
    last_submission: null,
  }) as unknown as SessionDetail;
const snapshot = (seq: number, session: string | null, stream?: string) => ({
  seq,
  representation: 'compact-v1',
  epoch: 'e1',
  detail_stream: true,
  projects: [],
  sessions: ['t1', 't2', 't3'].map(summary),
  session: session && detail(session),
  ...(stream ? { stream } : {}),
});
const thread = (seq: number, session: string | null) => ({
  seq,
  representation: 'compact-v1',
  epoch: 'e1',
  detail_stream: true,
  session: session && detail(session),
});

let saved: typeof EventSource;
beforeEach(() => {
  saved = window.EventSource;
  window.EventSource = FakeSource as unknown as typeof EventSource;
  FakeSource.opened = [];
  // What the page reports it shows (POST /api/viewing) when a stream opens.
  vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
});
afterEach(() => {
  window.EventSource = saved;
  vi.unstubAllGlobals();
});

function setup(
  watch: (stream: string, id: string | null, order: number) => Promise<void>,
  session: (id: string) => Promise<SessionDetail> = async (id) => detail(id),
) {
  const watchEvents = vi.fn(watch);
  const api = {
    eventsUrl: (id: string | null) => `/api/events?${id ? `session=${id}&` : ''}watch=1`,
    watchEvents,
    auth: async () => ({ authenticated: true, required: true }),
    session,
  } as unknown as ApiClient;
  const setNotice = vi.fn();
  const store = createPageStore({ ...initialState, selectedId: 't1' }, { append: noop, set: noop, delete: noop });
  /** What a part of the page draws from the state. */
  const view = {} as { state: State };
  function Reader() {
    const state = usePage((s) => s);
    useLayoutEffect(() => {
      view.state = state;
    });
    return null;
  }
  function Harness() {
    const sweptMembership = useRef<SweptMembership>(null);
    const recentTasks = useRef(new RecentTasks()).current;
    useEventStream({
      api,
      auth: 'in',
      store,
      recentTasks,
      sweptMembership,
      checkVersion: noop,
      markLooked: noop,
      setAuth: noop,
      setNotice,
      setFilter: noop,
      FILTER_KEY: 'filter',
      LOOKED_KEY: 'looked',
    });
    return null;
  }
  render(
    <Page value={store}>
      <Harness />
      <Reader />
    </Page>,
  );
  const select = (id: string | null) => act(() => store.dispatch({ type: 'select', id }));
  return { view, select, watchEvents, setNotice };
}
const noop = () => {};

test('a Thread switch moves the open stream: no reopen, the new Thread detail arrives as a thread frame', async () => {
  const { view, select, watchEvents } = setup(async () => {});
  expect(FakeSource.opened).toHaveLength(1);
  const stream = FakeSource.opened[0];
  expect(stream.session).toBe('t1');
  stream.emit('snapshot', snapshot(5, 't1', 'stream-a'));
  expect(view.state.detail?.id).toBe('t1');
  const sessions = view.state.sessions;

  select('t2');
  expect(watchEvents).toHaveBeenLastCalledWith('stream-a', 't2', 1);
  expect(view.state.connection).toBe('connecting');
  stream.emit('thread', thread(7, 't2'));
  expect(view.state.detail?.id).toBe('t2');
  expect(view.state.detailSeq).toBe(7);
  expect(view.state.snapshotSeq).toBe(5);
  expect(view.state.connection).toBe('connected');
  // The workspace stayed: no snapshot, the same rows.
  expect(view.state.sessions).toBe(sessions);
  expect(FakeSource.opened).toHaveLength(1);
  expect(stream.closed).toBe(false);

  // Quick switches: each watch is ordered; a frame for a Thread left since is ignored.
  select('t3');
  select(null);
  expect(watchEvents.mock.calls.slice(1)).toEqual([
    ['stream-a', 't3', 2],
    ['stream-a', null, 3],
  ]);
  stream.emit('thread', thread(8, 't3'));
  expect(view.state.detail).toBeNull();
  stream.emit('thread', thread(9, null));
  expect(view.state.connection).toBe('connected');
  expect(FakeSource.opened).toHaveLength(1);
});

test('a stream that reconnects on the Thread it opened on is moved to the selected one', async () => {
  const { view, select, watchEvents } = setup(async () => {});
  const stream = FakeSource.opened[0];
  stream.emit('snapshot', snapshot(5, 't1', 'stream-a'));
  select('t2');
  stream.emit('thread', thread(6, 't2'));
  // The browser reconnected the dropped stream at its first URL: a new snapshot of t1, under a new name.
  stream.emit('snapshot', snapshot(9, 't1', 'stream-b'));
  expect(view.state.detail).toBeNull();
  expect(view.state.connection).toBe('connecting');
  expect(watchEvents).toHaveBeenLastCalledWith('stream-b', 't2', 2);
  stream.emit('thread', thread(10, 't2'));
  expect(view.state.detail?.id).toBe('t2');
  expect(view.state.connection).toBe('connected');

  // The browser gives up on that first URL (t1 deleted meanwhile): a new stream opens on the selected Thread at once.
  stream.fail();
  await waitFor(() => expect(FakeSource.opened).toHaveLength(2));
  expect(FakeSource.opened[1].session).toBe('t2');
  expect(stream.closed).toBe(true);
});

test('a failed watch reopens the stream on the selected Thread; a missing Thread is dropped with a notice', async () => {
  let answer: unknown = new ApiError(502, 'bad gateway');
  const { view, select, setNotice } = setup(async () => {
    throw answer;
  });
  FakeSource.opened[0].emit('snapshot', snapshot(5, 't1', 'stream-a'));
  select('t2');
  await waitFor(() => expect(FakeSource.opened).toHaveLength(2));
  expect(FakeSource.opened[1].session).toBe('t2');
  FakeSource.opened[1].emit('snapshot', snapshot(6, 't2', 'stream-b'));
  expect(view.state.detail?.id).toBe('t2');

  answer = new ApiError(404, 'session not found');
  select('t3');
  await waitFor(() => expect(setNotice).toHaveBeenCalledWith('That thread no longer exists.'));
  expect(view.state.selectedId).toBeNull();
  expect(FakeSource.opened).toHaveLength(2);
});

test('a stream opened on a deleted Thread is dropped with a notice and reopens at once on no Thread', async () => {
  const { view, setNotice } = setup(
    async () => {},
    async () => {
      throw new ApiError(404, 'session not found');
    },
  );
  // A cold open of a deleted Thread's address: the service answers the stream with 404 before any snapshot.
  FakeSource.opened[0].fail();
  await waitFor(() => expect(setNotice).toHaveBeenCalledWith('That thread no longer exists.'));
  expect(view.state.selectedId).toBeNull();
  // The Thread list and Home need a snapshot: a new stream opens without a Thread, not after the offline retry.
  await waitFor(() => expect(FakeSource.opened).toHaveLength(2));
  expect(FakeSource.opened[1].session).toBeNull();
  FakeSource.opened[1].emit('snapshot', snapshot(5, null, 'stream-b'));
  expect(view.state.sessions.map((s) => s.id)).toEqual(['t1', 't2', 't3']);
  expect(view.state.connection).toBe('connected');
});

test('a Thread chosen while the service looks for the one before stays: the late 404 opens the stream on it', async () => {
  let gone!: (reason: unknown) => void;
  const { view, select, setNotice } = setup(
    async () => {},
    () => new Promise((_, reject) => (gone = reject)),
  );
  FakeSource.opened[0].fail();
  select('t2');
  await act(async () => gone(new ApiError(404, 'session not found')));
  expect(view.state.selectedId).toBe('t2');
  expect(setNotice).not.toHaveBeenCalled();
  expect(FakeSource.opened).toHaveLength(2);
  expect(FakeSource.opened[1].session).toBe('t2');
});

test("a deleted Thread's draft and review marks leave this browser with it, not at the next snapshot", async () => {
  setup(async () => {});
  const stream = FakeSource.opened[0];
  stream.emit('snapshot', snapshot(5, 't1', 'stream-a'));
  localStorage.setItem('uam.draft.t2', JSON.stringify({ text: 'unsent', files: [], attachments: [] }));
  localStorage.setItem('uam.review.t2', JSON.stringify({ viewed: { 'a.go': 'M:1:0' }, comments: [] }));
  localStorage.setItem('uam.draft.t3', JSON.stringify({ text: 'kept', files: [], attachments: [] }));
  localStorage.setItem('uam.review.t3', JSON.stringify({ viewed: { 'b.go': 'M:1:0' }, comments: [] }));
  stream.emit('session_removed', { seq: 6, session_id: 't2' });
  expect(localStorage.getItem('uam.draft.t2')).toBeNull();
  expect(localStorage.getItem('uam.review.t2')).toBeNull();
  expect(localStorage.getItem('uam.draft.t3')).not.toBeNull();
  expect(localStorage.getItem('uam.review.t3')).not.toBeNull();
});

test('a service that cannot move a stream gets a new one on each switch, as before', async () => {
  const { view, select, watchEvents } = setup(async () => {});
  FakeSource.opened[0].emit('snapshot', snapshot(5, 't1'));
  select('t2');
  await waitFor(() => expect(FakeSource.opened).toHaveLength(2));
  expect(FakeSource.opened[0].closed).toBe(true);
  expect(FakeSource.opened[1].session).toBe('t2');
  FakeSource.opened[1].emit('snapshot', snapshot(6, 't2'));
  expect(view.state.detail?.id).toBe('t2');
  expect(watchEvents).not.toHaveBeenCalled();
});
