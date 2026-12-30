// Nodaic draws a chart when it is near the view and has a size. happy-dom measures nothing, so a test that
// wants the drawing imports this file: a chart's place is near the view and 480 by 300.
import { vi } from 'vitest';

/** The box that a chart's drawing is in, and nothing else on the page. */
const isChartPlace = (element: Element) => element.parentElement?.tagName === 'FIGURE';

const NativeResize = window.ResizeObserver;
vi.stubGlobal(
  'ResizeObserver',
  class extends NativeResize {
    private readonly tell: ResizeObserverCallback;
    constructor(tell: ResizeObserverCallback) {
      super(tell);
      this.tell = tell;
    }
    observe(target: Element, options?: ResizeObserverOptions) {
      if (!isChartPlace(target)) return super.observe(target, options);
      const entry = { target, contentRect: new DOMRect(0, 0, 480, 300) } as unknown as ResizeObserverEntry;
      setTimeout(() => this.tell([entry], this));
    }
  },
);

const NativeIntersection = window.IntersectionObserver;
vi.stubGlobal(
  'IntersectionObserver',
  class extends NativeIntersection {
    private readonly tell: IntersectionObserverCallback;
    constructor(tell: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      super(tell, options);
      this.tell = tell;
    }
    observe(target: Element) {
      if (!isChartPlace(target)) return super.observe(target);
      const entry = { target, isIntersecting: true } as unknown as IntersectionObserverEntry;
      setTimeout(() => this.tell([entry], this));
    }
  },
);

/** The drawing, which is in the shadow root of the chart's image. */
export const drawingOf = (image: Element) => image.shadowRoot;
/** The lines and shapes of a drawing. */
export const shapesOf = (image: Element) =>
  [...(image.shadowRoot?.querySelectorAll('path') ?? [])]
    .filter((path) => !path.closest('defs'))
    .map((path) => path.getAttribute('d'));
/** The words of a drawing. */
export const textsOf = (image: Element) =>
  [...(image.shadowRoot?.querySelectorAll('text') ?? [])].map((text) => text.textContent);
