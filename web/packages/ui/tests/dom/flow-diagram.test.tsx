import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { ApiClient } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { SessionContext } from '../../src/components/common';
import { DiagramCard } from '../../src/components/Diagram';
import FlowDiagram from '../../src/components/FlowDiagram';
import { drawnHeight, keepDrawnHeight } from '../../src/lib/diagramHeights';
import type { FlowGraph } from '../../src/lib/flowGraph';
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

const card = (source: string, api: Partial<ApiClient> = {}, sessionId?: string) =>
  render(
    <ApiContext.Provider value={api as ApiClient}>
      <SessionContext.Provider value={sessionId}>
        <DiagramCard source={source} ready>
          <pre>{source}</pre>
        </DiagramCard>
      </SessionContext.Provider>
    </ApiContext.Provider>,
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
    expect(figure.classList.contains('flow-details')).toBe(false);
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

  test('another diagram opens in Mermaid, with no React Flow tab outside a Thread', () => {
    card('sequenceDiagram\n  A->>B: hi');
    card('stateDiagram-v2\n  [*] --> Idle');
    expect(screen.getAllByRole('group', { name: 'View' }).map((g) => g.textContent)).toEqual([
      'StaticSource',
      'StaticSource',
    ]);
  });

  test('in a Thread, a state diagram opens in Mermaid; in React Flow the Utility model draws it, once per source', async () => {
    const graph: FlowGraph = {
      direction: 'TB',
      groups: [],
      nodes: [
        { id: 'idle', label: 'Idle\nwaits for a prompt', kind: 'step' },
        { id: 'busy', label: 'Busy', kind: 'step' },
      ],
      edges: [{ from: 'idle', to: 'busy', label: 'start', dashed: false, thick: false, head: 'end' }],
    };
    const diagramGraph = vi.fn(async () => graph);
    const user = userEvent.setup();
    card('stateDiagram-v2\n  Idle --> Busy: start', { diagramGraph }, 'thread-1');
    // Mermaid draws a state diagram's start marker and order; React Flow is a click away.
    expect(pressed()).toEqual(['Static']);
    expect(diagramGraph).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Diagram' }));
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Busy')).toBeTruthy());
    // The model's further lines are details under the name.
    expect(figure.classList.contains('flow-details')).toBe(true);
    expect(figure.querySelector('.flow-detail')?.textContent).toBe('waits for a prompt');
    expect(diagramGraph).toHaveBeenCalledWith('thread-1', 'stateDiagram-v2\n  Idle --> Busy: start');
    await user.click(screen.getByRole('button', { name: 'Source' }));
    await user.click(screen.getByRole('button', { name: 'Diagram' }));
    await waitFor(() => expect(within(screen.getByRole('figure', { name: 'Diagram' })).getByText('Busy')).toBeTruthy());
    expect(diagramGraph).toHaveBeenCalledTimes(1);
  });

  test('a chart waiting for its layout shows a spinner, not an empty box', async () => {
    vi.mocked(layoutFlow).mockImplementationOnce(() => new Promise(() => {}));
    card('flowchart LR\n  a --> b');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    expect(figure.getAttribute('aria-busy')).toBe('true');
    expect(figure.querySelector('[data-spinner]')).toBeTruthy();
    expect(figure.textContent).toBe('');
  });

  test('a fitted chart fits its card again when the card changes width', async () => {
    const observers: { cb: ResizeObserverCallback; target: Element }[] = [];
    const Observer = globalThis.ResizeObserver;
    vi.stubGlobal(
      'ResizeObserver',
      class extends Observer {
        constructor(cb: ResizeObserverCallback) {
          super(cb);
          observers.push({ cb, target: document.body });
        }
        observe(target: Element) {
          observers.at(-1)!.target = target;
          super.observe(target);
        }
      },
    );
    let width = 640;
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    try {
      card('flowchart LR\n  a[Alpha] --> b[Beta] --> c[Gamma] --> d[Delta]');
      const figure = await screen.findByRole('figure', { name: 'Diagram' });
      await waitFor(() => expect(within(figure).getByText('Delta')).toBeTruthy());
      const viewport = figure.querySelector<HTMLElement>('.react-flow__viewport')!;
      await waitFor(() => expect(viewport.style.transform).toMatch(/scale/));
      const pane = figure.querySelector('.react-flow')!;
      const resize = () => observers.filter((o) => o.target === pane).forEach((o) => o.cb([], {} as ResizeObserver));
      const before = viewport.style.transform;
      width = 200;
      resize();
      await waitFor(() => expect(viewport.style.transform).not.toBe(before));
    } finally {
      clientWidth.mockRestore();
      vi.stubGlobal('ResizeObserver', Observer);
    }
  });

  test('a failed conversion goes back to Mermaid and says why', async () => {
    const diagramGraph = vi.fn(async () => {
      throw new Error('the model could not turn this diagram into a graph');
    });
    const user = userEvent.setup();
    card('classDiagram\n  Animal <|-- Duck', { diagramGraph }, 'thread-2');
    expect(
      await screen.findByText('Diagram view unavailable: the model could not turn this diagram into a graph'),
    ).toBeTruthy();
    expect(pressed()).toEqual(['Static']);
    // React Flow stays a click away, and asks again.
    await user.click(screen.getByRole('button', { name: 'Diagram' }));
    await waitFor(() => expect(diagramGraph).toHaveBeenCalledTimes(2));
  });

  test('ordinary Mermaid terminals named Stop stay neutral with no assumed success or status mark', async () => {
    card('flowchart LR\n  a[Test] -->|Pass| b[Publish]\n  a -->|Fail| c([Stop])');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Stop')).toBeTruthy());
    const stopNode = figure.querySelector<HTMLElement>('.flow-terminal[data-node-id="c"]')!;
    expect(stopNode).toBeTruthy();
    expect(stopNode.getAttribute('data-state')).toBeNull();
    expect(stopNode.querySelector('.flow-state-icon')).toBeNull();
    const wrapper = stopNode.closest('.react-flow__node');
    expect(wrapper?.getAttribute('aria-label')).toBe('Stop');
  });

  test('direct graph supports controlled selection by stable ID, duplicate labels, keyboard Enter/Space, non-selectable terminals and explicit route states with zero conversion calls', async () => {
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [],
      nodes: [
        { id: 'rec-install', label: 'Install', kind: 'step', state: 'passed' },
        { id: 'rec-build-a', label: 'Check', kind: 'step', state: 'passed' },
        { id: 'rec-build-b', label: 'Check', kind: 'step', state: 'failed' },
        { id: 'rec-publish', label: 'Publish', kind: 'step', state: 'skipped' },
        { id: 'rec-stop', label: 'Stop', kind: 'terminal', state: 'failed', selectable: false },
      ],
      edges: [
        {
          id: 'rec-install->rec-build-a',
          from: 'rec-install',
          to: 'rec-build-a',
          dashed: false,
          thick: false,
          head: 'end',
          state: 'taken',
        },
        {
          id: 'rec-build-a->rec-build-b',
          from: 'rec-build-a',
          to: 'rec-build-b',
          dashed: false,
          thick: false,
          head: 'end',
          state: 'taken',
        },
        {
          id: 'rec-build-b->rec-publish',
          from: 'rec-build-b',
          to: 'rec-publish',
          label: 'Pass',
          dashed: false,
          thick: false,
          head: 'end',
          state: 'inactive',
        },
        {
          id: 'rec-build-b->rec-stop',
          from: 'rec-build-b',
          to: 'rec-stop',
          label: 'Fail',
          dashed: false,
          thick: false,
          head: 'end',
          state: 'failed',
        },
      ],
    };
    const convert = vi.fn(async () => graph);
    const onSelect = vi.fn();

    const { rerender } = render(
      <FlowDiagram graph={graph} convert={convert} selectedId="rec-build-b" onSelect={onSelect} />,
    );
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(figure.querySelectorAll('.flow-edge')).toHaveLength(4));
    expect(convert).not.toHaveBeenCalled();

    // Only the node matching stable ID `rec-build-b` is selected, not the duplicate-labelled `rec-build-a`.
    expect(figure.querySelector('[data-node-id="rec-build-b"]')?.classList.contains('is-selected')).toBe(true);
    expect(figure.querySelector('[data-node-id="rec-build-a"]')?.classList.contains('is-selected')).toBe(false);

    // Non-colour status icons and accessible status labels render for explicit states.
    expect(figure.querySelector('[data-node-id="rec-install"] .flow-state-icon.is-passed')).toBeTruthy();
    expect(figure.querySelector('[data-node-id="rec-build-b"] .flow-state-icon.is-failed')).toBeTruthy();
    expect(figure.querySelector('[data-node-id="rec-publish"] .flow-state-icon.is-skipped')).toBeTruthy();
    expect(figure.querySelector('.react-flow__node[data-id="rec-publish"]')?.getAttribute('aria-label')).toBe(
      'Publish, skipped',
    );

    // Explicit route states stay intact while a node is selected.
    expect(
      figure.querySelector('[data-edge-id="rec-build-b->rec-publish"]')?.classList.contains('is-route-inactive'),
    ).toBe(true);
    expect(figure.querySelector('[data-edge-id="rec-build-b->rec-stop"]')?.classList.contains('is-route-failed')).toBe(
      true,
    );
    expect(
      figure.querySelector('[data-edge-id="rec-install->rec-build-a"]')?.classList.contains('is-route-taken'),
    ).toBe(true);

    // Clicking a selectable node fires onSelect with its stable ID.
    const installWrapper = figure.querySelector<HTMLElement>('.react-flow__node[data-id="rec-install"]')!;
    fireEvent.click(installWrapper);
    expect(onSelect).toHaveBeenLastCalledWith('rec-install');

    // Keyboard Enter and Space select the focused node.
    const checkAWrapper = figure.querySelector<HTMLElement>('.react-flow__node[data-id="rec-build-a"]')!;
    fireEvent.keyDown(checkAWrapper, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith('rec-build-a');
    fireEvent.keyDown(installWrapper, { key: ' ' });
    expect(onSelect).toHaveBeenLastCalledWith('rec-install');

    // Non-selectable terminal Stop does not fire onSelect on click or keyboard.
    onSelect.mockClear();
    const stopWrapper = figure.querySelector<HTMLElement>('.react-flow__node[data-id="rec-stop"]')!;
    fireEvent.click(stopWrapper);
    fireEvent.keyDown(stopWrapper, { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();

    // Missing or non-selectable controlled selectedId clears visual selection cleanly.
    rerender(<FlowDiagram graph={graph} convert={convert} selectedId="missing-id" onSelect={onSelect} />);
    expect(figure.querySelectorAll('.is-selected')).toHaveLength(0);
    rerender(<FlowDiagram graph={graph} convert={convert} selectedId="rec-stop" onSelect={onSelect} />);
    expect(figure.querySelectorAll('.is-selected')).toHaveLength(0);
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

  test('inline variant omits dot grid and zoom controls while remaining selectable', async () => {
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [],
      nodes: [
        { id: 't', label: 'Test', kind: 'step' },
        { id: 'p', label: 'Publish', kind: 'step' },
      ],
      edges: [
        { id: 't->p', from: 't', to: 'p', label: 'Pass', dashed: false, thick: false, head: 'end', state: 'taken' },
      ],
    };
    const onSelect = vi.fn();
    render(<FlowDiagram graph={graph} variant="inline" selectedId="t" onSelect={onSelect} />);
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Publish')).toBeTruthy());
    expect(figure.classList.contains('is-inline')).toBe(true);
    expect(figure.querySelector('.flow-dots')).toBeNull();
    expect(figure.querySelector('.flow-controls')).toBeNull();
    fireEvent.click(figure.querySelector<HTMLElement>('.react-flow__node[data-id="p"]')!);
    expect(onSelect).toHaveBeenCalledWith('p');
  });

  test('Escape on an unselected focused node does not select it and leaves selection empty', async () => {
    const onSelect = vi.fn();
    card('flowchart LR\n  a[Install] --> b[Build]');
    const figure = await screen.findByRole('figure', { name: 'Diagram' });
    await waitFor(() => expect(within(figure).getByText('Build')).toBeTruthy());
    const node = figure.querySelector<HTMLElement>('.react-flow__node[data-id="a"]')!;
    node.focus();
    fireEvent.keyDown(node, { key: 'Escape' });
    expect(figure.querySelectorAll('.is-selected')).toHaveLength(0);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test('direct graph layout failure without onUnavailable clears spinner and reports unavailable status', async () => {
    vi.mocked(layoutFlow).mockRejectedValueOnce(new Error('ELK worker unavailable'));
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [],
      nodes: [{ id: 'a', label: 'Install', kind: 'step' }],
      edges: [],
    };
    render(<FlowDiagram graph={graph} />);
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('Diagram unavailable: ELK worker unavailable');
    const figure = screen.getByRole('figure', { name: 'Diagram' });
    expect(figure.getAttribute('aria-busy')).toBe('false');
    expect(figure.querySelector('[data-spinner]')).toBeNull();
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
    expect(drawnHeight(source)).toBe(drawn);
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
