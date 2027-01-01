// Component test environment: happy-dom plus the few browser APIs it lacks or leaves inert.
// Every test starts with fresh storage, an empty URL fragment and no rendered tree.
import { act, cleanup, configure } from '@testing-library/react';
import { forgetShelves } from '../../src/lib/useShelves';
import { createElement, type ComponentProps } from 'react';
import { afterEach, beforeEach, vi } from 'vitest';
import { closeUsage } from '../../src/lib/usageWindow';
import { PIECE, piecesOf, topOf } from './layout';

// The conversation remembers what was open in a thread and where its reader was, as long as the page lives. Here each
// test is a page of its own.
const pages = vi.hoisted(() => ({ n: 0 }));
vi.mock('@nodaic/chat/next', async (original) => {
  const next = await original<typeof import('@nodaic/chat/next')>();
  const Conversation = (props: ComponentProps<typeof next.Conversation>) =>
    createElement(next.Conversation, { ...props, memory: props.memory && `${pages.n} ${props.memory}` });
  return { ...next, Conversation };
});

// Under Vitest the in-browser mock drops its demo latencies, but tests that ask for `?slow=` still wait,
// and a flow of several requests under a loaded runner can pass the default 1 s.
configure({
  asyncUtilTimeout: 4000,
  // Failures name what was missing; the whole-document dump would bury it.
  getElementError: (message) =>
    Object.assign(new Error(message?.split('\n\n')[0] ?? ''), { name: 'TestingLibraryElementError' }),
});

// Happy DOM 20.14.5 queues hashchange from History.replaceState via Location.setURL.
// Browsers do not: https://html.spec.whatwg.org/dev/browsing-the-web.html#url-and-history-update-steps
// Suppress only those synthetic events; location.hash navigation still reaches the app.
const replacedHashes: { oldURL: string; newURL: string }[] = [];
const replaceState = history.replaceState.bind(history);
history.replaceState = (...args: Parameters<History['replaceState']>) => {
  const oldURL = window.location.href;
  replaceState(...args);
  const newURL = window.location.href;
  if (new URL(oldURL).hash !== new URL(newURL).hash) replacedHashes.push({ oldURL, newURL });
};
window.addEventListener(
  'hashchange',
  (event) => {
    const index = replacedHashes.findIndex((entry) => entry.oldURL === event.oldURL && entry.newURL === event.newURL);
    if (index < 0) return;
    replacedHashes.splice(index, 1);
    event.stopImmediatePropagation();
  },
  { capture: true },
);

// The page has a doctype, which happy-dom does not know: KaTeX draws nothing without one.
Object.defineProperty(document, 'compatMode', { configurable: true, value: 'CSS1Compat' });

// The mock draws stored screenshots on a 2D canvas; the environment has no canvas backend.
// WebGL stays absent (getContext('webgl2') is null), as on a browser with it turned off.
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
  if (kind !== '2d') return getContext.call(this, kind as '2d', ...(rest as []));
  return new Proxy(
    {},
    {
      get: (_t, key) =>
        key === 'canvas'
          ? this
          : key === 'measureText'
            ? // ECharts uses text metrics even with its SVG renderer; layout assertions run in a real browser.
              (text: string) => ({
                width: String(text).length * 7,
                actualBoundingBoxAscent: 10,
                actualBoundingBoxDescent: 3,
              })
            : () => undefined,
      set: () => true,
    },
  );
} as typeof HTMLCanvasElement.prototype.getContext;

// A large live graph keeps its lines as paths of that canvas, which happy-dom lacks too.
globalThis.Path2D ??= class {} as unknown as typeof Path2D;

// The terminal waits for its font through the CSS Font Loading API, which happy-dom lacks.
Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });

// happy-dom has an empty ResizeObserver. A browser tells the size of each observed element one time in its first frame,
// also if nothing changes later, and Nodaic waits for this to know that a panel shows.
window.ResizeObserver = globalThis.ResizeObserver = class implements ResizeObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly tell: ResizeObserverCallback) {}
  observe(target: Element) {
    this.targets.add(target);
    queueMicrotask(() => {
      if (!this.targets.has(target) || !target.isConnected) return;
      const contentRect = target.getBoundingClientRect();
      act(() => this.tell([{ target, contentRect } as unknown as ResizeObserverEntry], this));
    });
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
};

// happy-dom has no async clipboard (nor execCommand for the app's fallback): Copy gets a granted write.
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async () => {}, readText: async () => '' },
});

// happy-dom does not say whether the person used the page. In a test they do.
Object.defineProperty(navigator, 'userActivation', {
  configurable: true,
  writable: true,
  value: { hasBeenActive: true, isActive: true },
});

// happy-dom loads no picture, but says that each one is done with no width: Nodaic would take it for a broken one.
Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => false });

// happy-dom lays nothing out, so no element has a box. The parts of the page ask for one to know that they are in view:
// what nothing hides has one.
const inView = (el: Element) =>
  el.isConnected && !el.closest('[hidden], [style*="display: none"], [data-hide] > .nd-composer-field');
// The styles of Nodaic are not loaded here. What one of them hides from everybody is hidden for a test too.
document.head.insertAdjacentHTML('beforeend', '<style>[data-hide] > .nd-composer-field { display: none; }</style>');
Element.prototype.checkVisibility = function (this: Element) {
  return inView(this);
};
// It also leaves out the value that each element has when no rule names one.
Object.defineProperty(CSSStyleDeclaration.prototype, 'visibility', {
  configurable: true,
  get(this: CSSStyleDeclaration) {
    return this.getPropertyValue('visibility') || 'visible';
  },
  set(this: CSSStyleDeclaration, value: string) {
    this.setProperty('visibility', value);
  },
});
Element.prototype.getClientRects = function (this: Element) {
  return (inView(this) ? [this.getBoundingClientRect()] : []) as unknown as DOMRectList;
};

// A list, or the lines of files, draws only what is near its view. Here it has room for every thread of the demo.
const { get: clientHeight } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  get(this: HTMLElement) {
    if (this.matches('.nd-items, .nd-listing')) return 2400;
    return this.classList.contains('nd-conversation-view') ? 100_000 : (clientHeight!.call(this) as number);
  },
});

// Their rows have a height and stand below each other, so each list knows which ones are in view.
const ROW = 52;
// So do the lines of a file, with the heads, the bars and what stands between them.
const LINE = 20;
const UNITS = '.nd-listing-head, .nd-listing-bar, .nd-listing-line, .nd-listing-place';
function lineRect(el: Element, view: Element): DOMRect | undefined {
  if (el === view) return new DOMRect(0, 0, 300, view.clientHeight);
  const body = view.querySelector<HTMLElement>('.nd-listing-body');
  if (!body?.contains(el)) return;
  const units = [...body.querySelectorAll(UNITS)];
  const own = units.filter((unit) => el.contains(unit) || unit.contains(el)).length;
  const above = units.filter((unit) => unit.compareDocumentPosition(el) === Node.DOCUMENT_POSITION_FOLLOWING).length;
  const start = Number.parseFloat(body.style.marginBlockStart) || 0;
  return new DOMRect(0, start + above * LINE - view.scrollTop, 300, own * LINE);
}
const rect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element) {
  const lines = this.closest('.nd-listing');
  const line = lines && lineRect(this, lines);
  if (line) return line;
  const list = this.closest('.nd-talk-list');
  const place = list ? piecesOf(list).indexOf(this) : -1;
  if (place >= 0) return new DOMRect(0, topOf(list!, place), 300, PIECE);
  if (!this.parentElement?.classList.contains('nd-items-list')) return rect.call(this);
  const above = Array.prototype.indexOf.call(this.parentElement.children, this) * ROW;
  return new DOMRect(0, above - (this.closest('.nd-items')?.scrollTop ?? 0), 300, ROW);
};
// A range of lines is as high as they are.
const rangeRect = Range.prototype.getBoundingClientRect;
Range.prototype.getBoundingClientRect = function (this: Range) {
  const [first, last] = [
    this.startContainer.childNodes[this.startOffset],
    this.endContainer.childNodes[this.endOffset - 1],
  ];
  if (!(first instanceof Element && last instanceof Element && first.closest('.nd-listing')))
    return rangeRect.call(this);
  const { top } = first.getBoundingClientRect();
  return new DOMRect(0, top, 300, last.getBoundingClientRect().bottom - top);
};

const saved = {
  fetch: window.fetch,
  EventSource: window.EventSource,
  WebSocket: window.WebSocket,
  XMLHttpRequest: window.XMLHttpRequest,
};
const noopOpen = () => null;
window.open = noopOpen;

beforeEach(() => {
  pages.n++;
  // No pointer rests where an earlier test's press ended (ui/tooltip.tsx gives a button that appears under it no tip).
  document.dispatchEvent(new Event('pointermove'));
  localStorage.clear();
  forgetShelves();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  window.open = noopOpen;
});

afterEach(() => {
  cleanup();
  // Whether Usage is open lives as long as the page.
  closeUsage();
  // A test that drew the wide desktop (render.tsx `wide`) leaves the default window to the next.
  if (window.innerWidth !== 1024) Object.assign(window, { innerWidth: 1024, innerHeight: 768 });
  Object.assign(window, saved);
  window.open = noopOpen;
});

// happy-dom has no `rows` on a table's sections; Nodaic's table reads them to mark its cells.
if (!('rows' in HTMLTableSectionElement.prototype))
  Object.defineProperty(HTMLTableSectionElement.prototype, 'rows', {
    configurable: true,
    get(this: HTMLTableSectionElement) {
      return this.querySelectorAll(':scope > tr');
    },
  });

// happy-dom rejects `finished` of a canceled animation also when nothing asked for it, which a browser takes as handled.
const cancelAnimation = window.Animation?.prototype.cancel;
if (cancelAnimation)
  window.Animation.prototype.cancel = function (this: Animation) {
    this.finished.catch(() => {});
    cancelAnimation.call(this);
  };
