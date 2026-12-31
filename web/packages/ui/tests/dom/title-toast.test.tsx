import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { useTitleToast } from '../../src/lib/useTitleToast';
import { pageOf } from './page';

type Row = Pick<SessionSummary, 'id' | 'name' | 'title' | 'title_pending' | 'title_job' | 'title_kept'>;
type Props = { api: object; sessions: Row[] };

const row = (id: string, patch: Partial<Row> = {}): Row => ({
  id,
  name: '',
  title: `Old ${id}`,
  title_job: 1,
  ...patch,
});
/** The Thread while job `job` runs, and once it ended with a new title or kept the old one. */
const running = (id: string, job: number) => row(id, { title_pending: true, title_job: job });
const made = (id: string, job: number) => row(id, { title: `New ${id}`, title_job: job });
const kept = (id: string, job: number) => row(id, { title_job: job, title_kept: true });

function setup() {
  const props: Props = { api: {}, sessions: [row('a'), row('b')] };
  const listed = () => ({ sessions: props.sessions as unknown as SessionSummary[] });
  const page = pageOf(listed());
  const hook = renderHook((api: object) => useTitleToast(api), { initialProps: props.api, wrapper: page.wrapper });
  const set = (patch: Partial<Props>) =>
    act(() => {
      Object.assign(props, patch);
      page.set(listed());
      // A new list is the hook's own to hear.
      if (patch.api) hook.rerender(props.api);
    });
  const start = (id: string) => {
    let watch!: ReturnType<typeof hook.result.current.start>;
    act(() => {
      watch = hook.result.current.start(
        id,
        props.sessions.find((s) => s.id === id)!,
      );
    });
    return {
      accepted: (job: number) => act(() => watch.accepted({ title_job: job })),
      rejected: () => act(() => watch.rejected()),
    };
  };
  /** The newest toast. */
  const shown = () => hook.result.current.toasts.at(-1) ?? null;
  return { hook, set, start, shown };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useTitleToast', () => {
  test('a new title is told as updated', () => {
    const t = setup();
    const w = t.start('a');
    expect(t.hook.result.current.watched.a).toBeTruthy();
    t.set({ sessions: [running('a', 2), row('b')] });
    w.accepted(2);
    expect(t.shown()).toBeNull();
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toEqual({ id: 'a', kept: false, title: 'New a' });
    expect(t.hook.result.current.watched.a).toBeUndefined();
  });

  test('a toast that was shown is not kept, a newer one is', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [made('a', 2), row('b')] });
    const first = t.hook.result.current.toasts;
    t.start('b').accepted(2);
    t.set({ sessions: [made('a', 2), made('b', 2)] });
    act(() => t.hook.result.current.told(first));
    expect(t.hook.result.current.toasts.map((x) => x.id)).toEqual(['b']);
  });

  test('the bound of a watch is cleared on unmount', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [kept('a', 2), row('b')] });
    expect(t.shown()).toMatchObject({ kept: true, title: 'Old a' });
    expect(vi.getTimerCount()).toBe(1);
    t.hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a job that ended before the reply shows once the reply lands', () => {
    const t = setup();
    const w = t.start('a');
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toBeNull();
    w.accepted(2);
    expect(t.shown()).toMatchObject({ kept: false, title: 'New a' });
  });

  test('frames batched so that title_pending never showed still end the watch', () => {
    const t = setup();
    const w = t.start('a');
    w.accepted(2);
    // The frame that started the job and the one that ended it commit together: only the second is seen.
    t.set({ sessions: [kept('a', 2), row('b')] });
    expect(t.shown()).toMatchObject({ kept: true });
  });

  test('a snapshot from before the job, before or after the reply, does not end the watch', () => {
    const t = setup();
    const w = t.start('a');
    t.set({ sessions: [row('a', { title_job: 1 }), row('b')] });
    w.accepted(2);
    t.set({ sessions: [row('a', { title_job: 1, title_kept: true }), row('b')] });
    expect(t.shown()).toBeNull();
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toMatchObject({ kept: false, title: 'New a' });
  });

  test('a second click keeps the first watch, and its refusal does not end it', () => {
    const t = setup();
    const first = t.start('a');
    const second = t.start('a');
    first.accepted(2);
    second.rejected();
    second.accepted(3);
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toMatchObject({ id: 'a', kept: false });
  });

  test('a refused request ends the watch', () => {
    const t = setup();
    t.start('a').rejected();
    expect(t.hook.result.current.watched.a).toBeUndefined();
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toBeNull();
  });

  test('two Threads done together each have a toast, in turn', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.start('b').accepted(4);
    t.set({ sessions: [made('a', 2), kept('b', 4)] });
    expect(t.hook.result.current.toasts).toMatchObject([
      { id: 'a', kept: false },
      { id: 'b', kept: true, title: 'Old b' },
    ]);
  });

  test('a rename that won shows the name as kept', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [row('a', { title_pending: true, title_job: 2, name: 'Mine' }), row('b')] });
    t.set({ sessions: [row('a', { title_job: 2, title_kept: true, name: 'Mine' }), row('b')] });
    expect(t.shown()).toMatchObject({ kept: true, title: 'Mine' });
  });

  test('a lower title_job than the click saw means the service restarted: the watch ends without a toast', () => {
    const t = setup();
    t.set({ sessions: [row('a', { title_job: 3 }), row('b')] });
    t.start('a').accepted(4);
    t.set({ sessions: [running('a', 4), row('b')] });
    // After a restart the counter starts again at 0.
    t.set({ sessions: [row('a', { title_job: 0 }), row('b')] });
    expect(t.hook.result.current.watched.a).toBeUndefined();
    t.set({ sessions: [made('a', 4), row('b')] });
    expect(t.shown()).toBeNull();
  });

  test('a watch still open after 2 minutes ends without a toast, and another instance clears its bound', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [running('a', 2), row('b')] });
    act(() => vi.advanceTimersByTime(119_999));
    expect(t.hook.result.current.watched.a).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(t.hook.result.current.watched.a).toBeUndefined();
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    t.start('b');
    expect(vi.getTimerCount()).toBe(1);
    t.set({ api: {} });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a Thread removed while its title is made gets no toast', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [row('b')] });
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).toBeNull();
  });

  test('another instance clears the watches and the toast, and a late reply from the old one is ignored', () => {
    const t = setup();
    t.start('a').accepted(2);
    t.set({ sessions: [made('a', 2), row('b')] });
    expect(t.shown()).not.toBeNull();
    const w = t.start('b');
    t.set({ api: {}, sessions: [row('a'), running('b', 4)] });
    expect(t.shown()).toBeNull();
    expect(t.hook.result.current.watched).toEqual({});
    w.accepted(4);
    t.set({ sessions: [row('a'), made('b', 4)] });
    expect(t.shown()).toBeNull();
  });
});
