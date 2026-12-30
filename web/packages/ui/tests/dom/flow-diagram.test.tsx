// The diagram card: what UAM adds to Nodaic's diagram block (src/components/Diagram.tsx).
// The drawing, the views, the large view, the faults and hostile text are tested in Nodaic.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DiagramCard } from '../../src/components/Diagram';
import { drawnHeight, keepDrawnHeight } from '../../src/lib/diagramHeights';

/** happy-dom reports no element as near the view; a diagram is drawn only there. */
function see(near: boolean) {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly tell: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (near)
          setTimeout(() =>
            this.tell(
              [{ target, isIntersecting: true } as unknown as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          );
      }
      unobserve() {}
      disconnect() {}
    },
  );
}
afterEach(() => vi.unstubAllGlobals());

/**
 * happy-dom lays nothing out, so a test tells the sizes. Nodaic makes one size watcher for the page and keeps it, so
 * this one stands for the whole file.
 */
const observers: { tell: () => void }[] = [];
window.ResizeObserver = globalThis.ResizeObserver = class {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    const entry = { target, contentRect: { width: 640, height: 214 } } as unknown as ResizeObserverEntry;
    observers.push({ tell: () => this.callback([entry], this as unknown as ResizeObserver) });
  }
  unobserve() {}
  disconnect() {}
};

const card = (source: string, ready = true) => render(<DiagramCard source={source} ready={ready} />);
const view = (name: string) => screen.queryByRole('radio', { name });
const text = () => screen.queryByRole('group', { name: 'Text of the diagram' });
const flowchart =
  'flowchart LR\n  a([Start]) -->|go| b{Ok?}\n  subgraph s[Store]\n    c[(Orders)]\n  end\n  b -.-> c\n  b <==> a';

describe('diagram card', () => {
  test('a flowchart is live, and shows as a picture or as its text on request', async () => {
    see(true);
    const user = userEvent.setup();
    card(flowchart);
    expect(view('Live')).toHaveProperty('checked', true);
    await waitFor(() => expect(document.querySelector('figure')?.textContent).toContain('Orders'));
    await user.click(view('Text')!);
    expect(text()?.textContent).toContain('a([Start]) -->|go| b{Ok?}');
    await user.click(view('Picture')!);
    await waitFor(() => expect(document.querySelector('figure svg[role]')?.textContent).toContain('Orders'));
  });

  test.each([
    ['sequenceDiagram\n  A->>B: hello', 'hello'],
    ['stateDiagram-v2\n  [*] --> Idle', 'Idle'],
    ['classDiagram\n  Animal <|-- Duck', 'Duck'],
    ['erDiagram\n  CUSTOMER ||--o{ ORDER : places', 'CUSTOMER'],
    ['C4Context\n  Person(owner, "Owner")', 'Owner'],
    ['block-beta\n  a["Client"] --> b["API"]', 'Client'],
    ['mindmap\n  root((UAM))\n    Threads', 'Threads'],
    ['architecture-beta\n  service db(database)[Database]', 'Database'],
    ['gantt\n  dateFormat YYYY-MM-DD\n  section S\n  Build :a1, 2026-01-01, 3d', 'Build'],
    ['pie title Share\n  "Go" : 3\n  "Web" : 1', 'Share'],
  ])('another kind of diagram is a picture: %s', async (source, word) => {
    see(true);
    card(source);
    await waitFor(() => expect(document.querySelector('figure')?.textContent).toContain(word));
    await waitFor(() => expect(document.querySelector('figure svg[role]')).not.toBeNull());
    expect(view('Live')).toBeNull();
    expect(screen.queryByText(/could not be drawn/)).toBeNull();
  });

  test('the text shows while the fence is open', () => {
    see(true);
    card('flowchart LR\n  a --> b', false);
    expect(text()?.textContent).toContain('a --> b');
    expect(view('Live')).toBeNull();
  });

  test('a diagram that is not correct shows its text and the reason, and a correct one draws after it', async () => {
    see(true);
    const page = card('graph TD; A-->');
    expect(await screen.findByText(/^The diagram could not be drawn: .+/)).toBeTruthy();
    expect(text()?.textContent).toContain('graph TD; A-->');
    page.rerender(<DiagramCard source={'graph TD; A-->B'} ready />);
    await waitFor(() => expect(view('Live')).toHaveProperty('checked', true));
    expect(screen.queryByText(/could not be drawn/)).toBeNull();
  });

  test('the large view opens, and focus goes back to its button', async () => {
    see(true);
    const user = userEvent.setup();
    card('---\ntitle: Release path\n---\nflowchart LR\n  a[Build] --> b[Ship]');
    const open = await screen.findByRole('button', { name: 'Large view' });
    await waitFor(() => expect(open).toHaveProperty('disabled', false));
    await user.click(open);
    const viewer = await screen.findByRole('dialog', { name: 'Release path' });
    await waitFor(() => expect(viewer.textContent).toContain('Ship'));
    await user.click(within(viewer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(open));
  });
});

describe('height before the drawing', () => {
  /** The room that the place of the drawing keeps free. */
  const room = () =>
    Number(document.querySelector('figure svg[aria-hidden][height]:not([viewBox])')?.getAttribute('height'));

  test('a diagram far from the view is not drawn: it keeps the room it had', () => {
    see(false);
    const page = card('flowchart TD\n  a[Far] --> b[Away]');
    expect(room()).toBeGreaterThan(0);
    expect(page.container.textContent).not.toContain('Away');
    page.unmount();

    const source = 'stateDiagram-v2\n  Idle --> Busy';
    keepDrawnHeight(source, 262);
    card(source);
    expect(room()).toBe(262);
  });

  test('the height of a drawn diagram is kept for the next visit', async () => {
    see(true);
    const source = 'flowchart TD\n  a[One] --> b[Two]';
    card(source);
    await waitFor(() => expect(document.querySelector('figure')?.textContent).toContain('Two'));
    // By the clock, not by DOM changes: a size callback of Nodaic changes the DOM, which would call this again at once.
    await vi.waitFor(() => {
      for (const { tell } of observers.splice(0)) tell();
      expect(drawnHeight(source)).toBe(214);
    });
  });
});
