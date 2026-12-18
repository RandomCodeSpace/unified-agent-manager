import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { useTitleToast } from '../../src/lib/useTitleToast';

type Row = Pick<SessionSummary, 'id' | 'name' | 'title' | 'title_pending'>;
type Props = { api: object; sessions: Row[]; seq: number };

const row = (id: string, patch: Partial<Row> = {}): Row => ({ id, name: '', title: `Old ${id}`, ...patch });

function setup(initial: Partial<Props> = {}) {
  const props: Props = { api: {}, sessions: [row('a'), row('b')], seq: 1, ...initial };
  const hook = renderHook((p: Props) => useTitleToast(p.api, p.sessions as unknown as SessionSummary[], p.seq), {
    initialProps: props,
  });
  const set = (patch: Partial<Props>) => {
    Object.assign(props, patch);
    hook.rerender({ ...props });
  };
  const start = (id: string) => {
    const s = props.sessions.find((x) => x.id === id)!;
    let watch!: ReturnType<typeof hook.result.current.start>;
    act(() => {
      watch = hook.result.current.start(id, s);
    });
    return { accepted: () => act(() => watch.accepted()), rejected: () => act(() => watch.rejected()) };
  };
  const shown = () => hook.result.current.toast;
  return { hook, props, set, start, shown };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useTitleToast', () => {
  test('a new title shows "updated" for 5 seconds, then the toast hides', () => {
    const t = setup();
    const w = t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    w.accepted();
    expect(t.shown()).toBeNull();
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toEqual({ id: 'a', kept: false, title: 'New a' });
    act(() => vi.advanceTimersByTime(4999));
    expect(t.shown()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(t.shown()).toBeNull();
  });

  test('the hide timer is cleared on unmount', () => {
    const t = setup();
    t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a'), row('b')] });
    expect(t.shown()?.kept).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    t.hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('the stream may clear title_pending before the request resolves', () => {
    const t = setup();
    const w = t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()?.title).toBe('New a');
    w.accepted();
    expect(t.shown()?.title).toBe('New a');
  });

  test('a stale frame without title_pending right after the request does not end the watch', () => {
    const t = setup();
    const w = t.start('a');
    w.accepted();
    // A frame deferred from before the request: the old title, not pending.
    t.set({ sessions: [row('a'), row('b')] });
    expect(t.shown()).toBeNull();
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toMatchObject({ kept: false, title: 'New a' });
  });

  test('a snapshot after the request was accepted ends the watch; one from before it does not', () => {
    const t = setup();
    const w = t.start('a');
    t.set({ seq: 2 });
    expect(t.shown()).toBeNull();
    w.accepted();
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toBeNull();
    t.set({ seq: 3 });
    expect(t.shown()).toMatchObject({ kept: false, title: 'New a' });
  });

  test('a refused request ends the watch', () => {
    const t = setup();
    const w = t.start('a');
    w.rejected();
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toBeNull();
  });

  test('two Threads done together each show for 5 seconds, in turn', () => {
    const t = setup();
    t.start('a');
    t.start('b');
    t.set({ sessions: [row('a', { title_pending: true }), row('b', { title_pending: true })] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toMatchObject({ id: 'a', kept: false });
    act(() => vi.advanceTimersByTime(5000));
    expect(t.shown()).toMatchObject({ id: 'b', kept: true, title: 'Old b' });
    act(() => vi.advanceTimersByTime(5000));
    expect(t.shown()).toBeNull();
  });

  test('a rename while the title is made is kept', () => {
    const t = setup();
    t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a', { title_pending: true, name: 'Mine' }), row('b')] });
    t.set({ sessions: [row('a', { name: 'Mine' }), row('b')] });
    expect(t.shown()).toMatchObject({ kept: true, title: 'Mine' });
  });

  test('a Thread removed while its title is made gets no toast', () => {
    const t = setup();
    t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('b')] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).toBeNull();
  });

  test('another instance clears the watches and the toast, and a late reply from the old one is ignored', () => {
    const t = setup();
    t.start('a');
    t.set({ sessions: [row('a', { title_pending: true }), row('b')] });
    t.set({ sessions: [row('a', { title: 'New a' }), row('b')] });
    expect(t.shown()).not.toBeNull();
    const w = t.start('b');
    t.set({ api: {}, sessions: [row('a'), row('b', { title_pending: true })] });
    expect(t.shown()).toBeNull();
    w.accepted();
    t.set({ sessions: [row('a'), row('b', { title: 'New b' })], seq: 9 });
    expect(t.shown()).toBeNull();
  });
});
