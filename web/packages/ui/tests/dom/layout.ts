// The size of a conversation, which this DOM does not lay out.
import { act, fireEvent, waitFor } from '@testing-library/react';
import { onTestFinished } from 'vitest';

/** The height of each part. */
export const PIECE = 40;
/** What the list of a conversation measures: its messages, and the parts of each answer. */
export const piecesOf = (list: Element) =>
  [...list.children].flatMap((message) =>
    message.hasAttribute('data-talk-message')
      ? [...message.children].flatMap((part) => {
          const box = part.hasAttribute('data-talk-answer') ? part.firstElementChild! : part;
          return box.hasAttribute('data-talk-box') ? [...box.children] : [box];
        })
      : [message],
  );
const margin = (list: Element, side: 'start' | 'end') =>
  parseFloat((list as HTMLElement).style.getPropertyValue(`margin-block-${side}`)) || 0;
/** Where a part of the list `list` stands in its view. */
export const topOf = (list: Element, place: number) =>
  margin(list, 'start') + place * PIECE - list.parentElement!.scrollTop;

const isView = (el: Element) => el.classList.contains('nd-conversation-view');
export const viewOf = () => document.querySelector<HTMLElement>('.nd-conversation-view')!;

/** Gives a property of each element another value, for one test. */
function patch<T>(of: Element, name: string, make: (native: PropertyDescriptor) => PropertyDescriptor & ThisType<T>) {
  const native = Object.getOwnPropertyDescriptor(of, name)!;
  Object.defineProperty(of, name, { configurable: true, ...make(native) });
  onTestFinished(() => void Object.defineProperty(of, name, native));
}

/** Gives the conversation a view of `height` pixels, for one test: then it draws what is near, and scrolls. */
export function layOut(height: number) {
  const tops = new WeakMap<Element, number>();
  const total = (view: Element) => {
    const list = view.querySelector('.nd-talk-list');
    const all = list ? margin(list, 'start') + piecesOf(list).length * PIECE + margin(list, 'end') : 0;
    return Math.max(all, height);
  };
  patch<Element>(HTMLElement.prototype, 'clientHeight', (native) => ({
    get() {
      return isView(this) ? height : (native.get!.call(this) as number);
    },
  }));
  patch<Element>(Element.prototype, 'scrollHeight', (native) => ({
    get() {
      return isView(this) ? total(this) : (native.get!.call(this) as number);
    },
  }));
  patch<Element>(Element.prototype, 'scrollTop', (native) => ({
    get() {
      if (!isView(this)) return native.get!.call(this) as number;
      return Math.min(tops.get(this) ?? 0, total(this) - height);
    },
    set(top: number) {
      if (isView(this)) tops.set(this, Math.max(0, Math.min(top, total(this) - height)));
      else native.set!.call(this, top);
    },
  }));
}

/** The reader scrolls up, by half of the view each time, until `there`. */
export const scrollUpUntil = (there: () => boolean) =>
  waitFor(() => {
    if (there()) return;
    const view = viewOf();
    fireEvent.wheel(view, { deltaY: -view.clientHeight / 2 });
    view.scrollTop -= view.clientHeight / 2;
    fireEvent.scroll(view);
    throw new Error('It is not there yet.');
  });

/** The first message in view, and how much of it is above the view. */
export function seen() {
  const { top } = viewOf().getBoundingClientRect();
  const first = [...viewOf().querySelectorAll<HTMLElement>('[data-id]')].find(
    (one) => one.getBoundingClientRect().bottom > top,
  )!;
  return [first.dataset.id, top - first.getBoundingClientRect().top];
}
/** The conversation rests, which keeps the place. */
export const rest = () => act(() => new Promise((resolve) => setTimeout(resolve, 250)));
/** The reader scrolls to `top` as with a wheel, by half of the view each time at most, and rests there. */
export async function scrollTo(top: number) {
  const view = viewOf();
  const most = view.clientHeight / 2;
  for (let left = top - view.scrollTop, n = 0; left && n < 100; left = top - view.scrollTop, n++) {
    const deltaY = Math.max(-most, Math.min(most, left));
    fireEvent.wheel(view, { deltaY });
    view.scrollTop += deltaY;
    fireEvent.scroll(view);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  await rest();
}
