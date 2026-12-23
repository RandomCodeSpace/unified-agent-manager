// A width change (the work column or a panel opening or closing) keeps the reader's place in the conversation:
// the first row in view stays where it was. At the bottom nothing is measured: the view stays at the bottom.
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { openTask } from './render';

const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
const Native = window.ResizeObserver;
afterEach(() => {
  window.ResizeObserver = Native;
  observers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A conversation 5000px tall in a 500px view, its rows 100px each from the top of the content. */
async function conversation() {
  window.ResizeObserver = class {
    entry: { callback: ResizeObserverCallback; targets: Element[] };
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, targets: [] };
      observers.push(this.entry);
    }
    observe(target: Element) {
      this.entry.targets.push(target);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  await openTask('t1');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const el = screen.getByRole('region', { name: 'Conversation' });
  const view = { width: 800, top: 0, shift: 0 };
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => view.width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 500 });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 5000 });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => view.top,
    set: (v: number) => {
      view.top = v;
    },
  });
  const rows = () => [...el.querySelectorAll('[data-history-anchor], [data-history-items], [id^="item-"]')];
  const measured: Element[] = [];
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === el) return DOMRect.fromRect({ x: 0, y: 0, width: view.width, height: 500 });
    const at = rows().indexOf(this);
    if (at < 0) return rect.call(this);
    measured.push(this);
    return DOMRect.fromRect({ x: 0, y: at * 100 - view.top + view.shift, width: view.width, height: 100 });
  });
  /** Scrolls to `top`, as the reader does: the place is read once the scroll rests. */
  const scrollTo = async (top: number, rest = 120) => {
    view.top = top;
    fireEvent.scroll(el);
    await act(() => vi.advanceTimersByTimeAsync(rest));
  };
  /** The pane narrows: the rows above reflow by `shift`, the scroller's observers run, and a move they made comes as a scroll. */
  const narrow = (shift: number) => {
    const { top } = view;
    view.width -= 50;
    view.shift = shift;
    act(() => {
      for (const o of observers) if (o.targets.includes(el)) o.callback([], {} as ResizeObserver);
    });
    if (view.top !== top) fireEvent.scroll(el);
  };
  return { el, view, rows, measured, scrollTo, narrow };
}

test('in the middle of a long conversation the first row in view keeps its place when the width changes', async () => {
  const { rows, view, scrollTo, narrow } = await conversation();
  expect(rows().length).toBeGreaterThan(2);
  // The second row is first in view, 50px above the top of the view.
  await scrollTo(150);
  // Narrower, the text above it takes 40px more: the view follows it by as much.
  narrow(40);
  expect(view.top).toBe(190);
  // The edge of a panel is dragged: each new width comes before the scroll rests.
  narrow(70);
  expect(view.top).toBe(220);
  narrow(20);
  expect(view.top).toBe(170);
});

test('while the reader scrolls nothing is measured, and a width that changes then moves nothing', async () => {
  const { view, measured, scrollTo, narrow } = await conversation();
  await scrollTo(450);
  measured.length = 0;
  for (const top of [350, 250, 150]) await scrollTo(top, 20);
  expect(measured).toEqual([]);
  // The place at the last rest is not the reader's any more.
  narrow(40);
  expect(view.top).toBe(150);
});

test('at the bottom nothing is measured, and the view stays at the bottom', async () => {
  const { view, measured, scrollTo, narrow } = await conversation();
  await scrollTo(4500);
  measured.length = 0;
  narrow(40);
  expect(measured).toEqual([]);
  expect(view.top).toBeGreaterThanOrEqual(4500);
});
