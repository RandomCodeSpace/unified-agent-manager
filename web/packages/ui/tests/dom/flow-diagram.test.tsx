import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { DiagramCard } from '../../src/components/Diagram';
import { drawnHeight, keepDrawnHeight } from '../../src/lib/diagramHeights';
import { layoutFlow } from '../../src/lib/flowLayout';
import { applyTheme } from '../../src/lib/theme';

// ELK lays out in this thread here: happy-dom has no Worker for its worker script.
vi.mock('elkjs/lib/elk-api.js', async () => {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  return {
    default: class {
      layout = (graph: object) => new ELK().layout(graph);
    },
  };
});
// Watched so a test can tell which directions a chart was laid out in.
vi.mock('../../src/lib/flowLayout', async (real) => {
  const m = await real<typeof import('../../src/lib/flowLayout')>();
  return { ...m, layoutFlow: vi.fn(m.layoutFlow) };
});
// The Mermaid view's frame does not draw here; these tests are about the React Flow view.
vi.mock('../../src/lib/diagram', async (real) => ({
  ...(await real<object>()),
  renderDiagram: () => new Promise(() => {}),
}));

// React Flow measures its nodes before it draws edges; happy-dom lays nothing out, so a node
// measures as its style says and a mouse counts as a fine pointer (React Flow's testing guide).
const sizes = ['offsetWidth', 'offsetHeight'] as const;
const real = sizes.map((k) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, k));
beforeAll(() => {
  for (const k of sizes) {
    Object.defineProperty(HTMLElement.prototype, k, {
      configurable: true,
      get(this: HTMLElement) {
        return Number.parseFloat(k === 'offsetWidth' ? this.style.width : this.style.height) || 1;
      },
    });
  }
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly cb: ResizeObserverCallback) {}
      // Later, as a real one reports: React Flow registers its pane after its nodes mount.
      observe(target: Element) {
        setTimeout(() => this.cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m22: number;
      constructor(transform?: string) {
        this.m22 = Number(/scale\(([\d.]+)\)/.exec(transform ?? '')?.[1] ?? 1);
      }
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterAll(() => {
  sizes.forEach((k, i) => real[i] && Object.defineProperty(HTMLElement.prototype, k, real[i]));
  vi.unstubAllGlobals();
});

const card = (source: string) =>
  render(
    <DiagramCard source={source} ready>
      <pre>{source}</pre>
    </DiagramCard>,
  );

const pressed = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent);

describe('React Flow view', () => {
  test('a flowchart opens in React Flow, laid out with its kinds, groups and labels', async () => {
    card(
      'flowchart LR\n  a([Start]) -->|go| b{Ok?}\n  subgraph s[Store]\n    c[(Orders)]\n  end\n  b -.-> c\n  b <==> a\n  u["User<br>id PK<br>name"]',
    );
    expect(pressed()).toEqual(['Diagram']);
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Orders')).toBeTruthy());
    expect(figure.querySelector('.flow-terminal')?.textContent).toBe('Start');
    expect(figure.querySelector('.flow-decision')?.textContent).toBe('Ok?');
    expect(figure.querySelector('.flow-store .flow-icon')).toBeTruthy();
    expect(figure.querySelector('.flow-group-title')?.textContent).toBe('Store');
    // Pele's line breaks only wrap a label.
    expect(figure.querySelector('.flow-step .flow-detail')?.textContent).toBe('id PK\nname');
    // Edges follow ELK's route, dashed and thick as the source says, with arrow heads and labels.
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge')).toHaveLength(3));
    expect(figure.querySelector('.flow-edge.is-dashed')).toBeTruthy();
    expect(figure.querySelector('.flow-edge.is-thick')?.querySelectorAll('.flow-edge-head')).toHaveLength(2);
    expect(within(figure).getByText('go')).toBeTruthy();

    // Selecting a node lights its edges and dims the rest.
    const start = figure.querySelector<HTMLElement>('.react-flow__node:has(.flow-terminal)')!;
    fireEvent.click(start);
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge.is-hot')).toHaveLength(2));
    expect(figure.querySelectorAll('.flow-edge.is-dim')).toHaveLength(1);

    // A dragged node frees its edges from ELK's route until Reset layout.
    const at = { clientX: 10, clientY: 10, button: 0, view: window };
    fireEvent.mouseDown(start, at);
    fireEvent.mouseMove(window, { ...at, clientX: 60, clientY: 40 });
    fireEvent.mouseUp(window, { ...at, clientX: 60, clientY: 40 });
    fireEvent.click(await within(figure).findByRole('button', { name: 'Reset layout' }));
    await waitFor(() => expect(within(figure).queryByRole('button', { name: 'Reset layout' })).toBeNull());
  });

  test('a chart on the page leaves Space to page the conversation', async () => {
    card('flowchart LR\n  a[One] --> b[Two]');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Two')).toBeTruthy());
    const space = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    document.body.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false);
  });

  test('a chart too wide to read top to bottom is laid out left to right; a small one is laid out once', async () => {
    vi.mocked(layoutFlow).mockClear();
    // A mindmap's shape: a root, 5 branches and 15 leaves, all leaves in one row top to bottom.
    const branches = [1, 2, 3, 4, 5]
      .map((b) => `  r --> b${b}\n` + [1, 2, 3].map((l) => `  b${b} --> l${b}${l}\n`).join(''))
      .join('');
    card(`flowchart TB\n${branches}`);
    let figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(figure.querySelector('.react-flow__node')).toBeTruthy());
    expect(vi.mocked(layoutFlow).mock.calls.map(([, dir]) => dir)).toEqual(['TB', 'LR']);
    expect(figure.querySelector('.react-flow__handle-left')).toBeTruthy();
    expect(figure.querySelector('.react-flow__handle-top')).toBeNull();
    // The card grows toward its tallest for the taller layout.
    expect(Number.parseFloat(figure.style.height)).toBe(560);
    cleanup();

    vi.mocked(layoutFlow).mockClear();
    card('flowchart TB\n  a --> b\n  a --> c');
    figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(figure.querySelector('.react-flow__node')).toBeTruthy());
    expect(vi.mocked(layoutFlow).mock.calls.map(([, dir]) => dir)).toEqual(['TB']);
    expect(figure.querySelector('.react-flow__handle-top')).toBeTruthy();
  });

  test.each([
    'sequenceDiagram\n  A->>B: hi',
    'stateDiagram-v2\n  [*] --> Idle',
    'classDiagram\n  Animal <|-- Duck',
    'erDiagram\n  CUSTOMER ||--o{ ORDER : places',
    'C4Context\n  Person(owner, "Owner")',
    'block-beta\n  a["Client"] --> b["API"]',
    'mindmap\n  root((UAM))\n    Threads',
    'architecture-beta\n  service db(database)[Database]',
  ])('another diagram opens in Mermaid, with no React Flow tab: %s', (source) => {
    card(source);
    expect(pressed()).toEqual(['Static']);
    expect(screen.getByRole('group', { name: 'View' }).textContent).toBe('StaticSource');
  });

  test('a flowchart Pele cannot read goes back to Mermaid, without its React Flow tab', async () => {
    card('graph TD; A-->');
    await waitFor(() => expect(pressed()).toEqual(['Static']));
    expect(screen.getByRole('group', { name: 'View' }).textContent).toBe('StaticSource');
  });

  test('a chart waiting for its layout shows a spinner, not an empty box', async () => {
    vi.mocked(layoutFlow).mockImplementationOnce(() => new Promise(() => {}));
    card('flowchart LR\n  a --> b');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    expect(figure.getAttribute('aria-busy')).toBe('true');
    expect(figure.querySelector('[data-spinner]')).toBeTruthy();
    expect(figure.textContent).toBe('');
  });

  /** Runs `drawn` with a card whose width it sets; `resize` tells an element's observers of it. */
  const withWidth = async (
    drawn: (setWidth: (px: number) => void, resize: (element: Element) => void) => Promise<void>,
  ) => {
    const observers: { cb: ResizeObserverCallback; target: Element }[] = [];
    const Observer = globalThis.ResizeObserver;
    vi.stubGlobal(
      'ResizeObserver',
      class extends Observer {
        private readonly seen: { cb: ResizeObserverCallback; target: Element };
        constructor(cb: ResizeObserverCallback) {
          super(cb);
          this.seen = { cb, target: document.body };
          observers.push(this.seen);
        }
        observe(target: Element) {
          this.seen.target = target;
          super.observe(target);
        }
      },
    );
    let width = 640;
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    try {
      await drawn(
        (px) => (width = px),
        (element) => observers.filter((o) => o.target === element).forEach((o) => o.cb([], {} as ResizeObserver)),
      );
    } finally {
      clientWidth.mockRestore();
      vi.stubGlobal('ResizeObserver', Observer);
    }
  };

  test('a fitted chart fits its card again when the card changes width', () =>
    withWidth(async (setWidth, resize) => {
      card('flowchart LR\n  a[Alpha] --> b[Beta] --> c[Gamma] --> d[Delta]');
      const figure = await screen.findByRole('figure', { name: 'Diagram' });
      await waitFor(() => expect(within(figure).getByText('Delta')).toBeTruthy());
      const viewport = figure.querySelector<HTMLElement>('.react-flow__viewport')!;
      await waitFor(() => expect(viewport.style.transform).toMatch(/scale/));
      const before = viewport.style.transform;
      setWidth(200);
      resize(figure.querySelector('.react-flow')!);
      await waitFor(() => expect(viewport.style.transform).not.toBe(before));
    }));

  test('a chart is laid out again for a narrow card with its chosen node, but not after a zoom until Fit View', () =>
    withWidth(async (setWidth, resize) => {
      card('flowchart LR\n  a[Alpha] --> b[Beta] --> c[Gamma]');
      const figure = await screen.findByRole('figure', { name: 'Diagram' });
      await waitFor(() => expect(within(figure).getByText('Gamma')).toBeTruthy());
      const leftToRight = () => !!figure.querySelector('.react-flow__handle-left');
      const selected = () => figure.querySelector('.is-selected')?.getAttribute('data-node-id');
      const press = (name: RegExp) => fireEvent.click(within(figure).getByRole('button', { name }));
      expect(leftToRight()).toBe(true);
      fireEvent.keyDown(figure.querySelector('.react-flow__node[data-id="b"]')!, { key: 'Enter' });
      expect(selected()).toBe('b');

      // What the reader zoomed stays as it is.
      press(/zoom in/i);
      press(/zoom out/i);
      vi.mocked(layoutFlow).mockClear();
      setWidth(200);
      resize(figure);
      await new Promise((r) => setTimeout(r, 200));
      expect(vi.mocked(layoutFlow)).not.toHaveBeenCalled();
      expect(leftToRight()).toBe(true);

      press(/fit view/i);
      setWidth(220);
      resize(figure);
      await waitFor(() => expect(leftToRight()).toBe(false));
      expect(selected()).toBe('b');
    }));

  test('a terminal named Stop is read by its label alone', async () => {
    card('flowchart LR\n  a[Test] -->|Pass| b[Publish]\n  a -->|Fail| c([Stop])');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Stop')).toBeTruthy());
    const stopNode = figure.querySelector<HTMLElement>('.flow-terminal[data-node-id="c"]')!;
    expect(stopNode).toBeTruthy();
    const wrapper = stopNode.closest('.react-flow__node');
    expect(wrapper?.getAttribute('aria-label')).toBe('Stop');
  });

  test('Enter and Space select the focused node by its ID, also when labels repeat', async () => {
    card('flowchart LR\n  a[Install] --> b[Check]\n  b --> c[Check]\n  c --> d([Stop])');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge')).toHaveLength(3));
    const selected = () =>
      [...figure.querySelectorAll('.is-selected')].map((node) => node.getAttribute('data-node-id'));
    const node = (id: string) => figure.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
    fireEvent.keyDown(node('c'), { key: 'Enter' });
    expect(selected()).toEqual(['c']);
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge.is-hot')).toHaveLength(2));
    fireEvent.keyDown(node('a'), { key: ' ' });
    expect(selected()).toEqual(['a']);
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge.is-hot')).toHaveLength(1));
    fireEvent.keyDown(node('a'), { key: 'Escape' });
    expect(selected()).toEqual([]);
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge.is-hot, .flow-edge.is-dim')).toHaveLength(0));
  });

  test('live theme switches update React Flow color mode without re-running ELK layout', async () => {
    vi.mocked(layoutFlow).mockClear();
    applyTheme('light');
    card('flowchart LR\n  a[Install] --> b[Build]');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Build')).toBeTruthy());
    const rf = figure.querySelector('.react-flow')!;
    expect(rf.classList.contains('light')).toBe(true);
    const layoutCalls = vi.mocked(layoutFlow).mock.calls.length;

    applyTheme('dark');
    await waitFor(() => expect(rf.classList.contains('dark')).toBe(true));
    expect(vi.mocked(layoutFlow).mock.calls.length).toBe(layoutCalls);

    applyTheme('light');
    await waitFor(() => expect(rf.classList.contains('light')).toBe(true));
    expect(vi.mocked(layoutFlow).mock.calls.length).toBe(layoutCalls);
  });

  test('Escape on an unselected focused node does not select it and leaves selection empty', async () => {
    card('flowchart LR\n  a[Install] --> b[Build]');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Build')).toBeTruthy());
    const node = figure.querySelector<HTMLElement>('.react-flow__node[data-id="a"]')!;
    node.focus();
    fireEvent.keyDown(node, { key: 'Escape' });
    expect(figure.querySelectorAll('.is-selected')).toHaveLength(0);
  });

  test('a flowchart ELK cannot lay out goes back to Mermaid, without its React Flow tab', async () => {
    vi.mocked(layoutFlow).mockRejectedValueOnce(new Error('ELK worker unavailable'));
    card('flowchart LR\n  a[Install] --> b[Build]');
    await waitFor(() => expect(pressed()).toEqual(['Static']));
    expect(screen.getByRole('group', { name: 'View' }).textContent).toBe('StaticSource');
    expect(screen.queryByRole('figure', { name: 'Diagram' })).toBeNull();
  });
});

describe('height before the drawing', () => {
  const heightOf = (el: Element | null | undefined) => Number.parseFloat((el as HTMLElement)?.style.height);
  /** The card's body: what stands under its header. */
  const body = () => screen.getByRole('button', { name: 'Copy code' }).parentElement!.nextElementSibling;

  test('a diagram drawn before stands at its height from the start', async () => {
    const source = 'flowchart TD\n  a[One] --> b[Two] --> c[Three] --> d[Four]';
    card(source);
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Four')).toBeTruthy());
    const drawn = heightOf(figure);
    expect(drawn).toBeGreaterThan(120);
    // It is kept in an effect, after the drawing is on screen.
    await waitFor(() => expect(drawnHeight(source)).toBe(drawn));
    cleanup();
    card(source);
    expect(heightOf(screen.queryByRole('figure', { name: 'Diagram' }) ?? body())).toBe(drawn);
  });

  test('one far from the view is measured while the page is idle, without being drawn; one it cannot read keeps the least height', async () => {
    const Native = globalThis.IntersectionObserver;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, 5000, 640, 120));
    try {
      const source = 'flowchart TD\n  a[Far] --> b[Away] --> c[Below] --> d[Fold]';
      card(source);
      expect(heightOf(body())).toBe(120);
      await waitFor(() => expect(heightOf(body())).toBeGreaterThan(120));
      expect(drawnHeight(source)).toBe(heightOf(body()));
      expect(screen.queryByRole('figure', { name: 'Diagram' })).toBeNull();
      cleanup();

      const broken = 'graph TD; A-->';
      card(broken, {}, 's1');
      await new Promise((r) => setTimeout(r, 300));
      expect(heightOf(body())).toBe(120);
      expect(drawnHeight(broken)).toBeUndefined();
    } finally {
      rect.mockRestore();
      vi.stubGlobal('IntersectionObserver', Native);
    }
  });

  test('a Mermaid image drawn before keeps its room until it is drawn again; another view chosen shows as it comes', () => {
    const source = 'stateDiagram-v2\n  Idle --> Busy';
    keepDrawnHeight(source, 260);
    card(source);
    expect(heightOf(body())).toBe(260);
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(body()?.textContent).toContain('Idle --> Busy');
  });
});
