// Exercise the real surface card with a button for each selectable graph node.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Surface } from '../../src/api';
import { SurfaceView } from '../../src/components/Surface';
import { applyMessage } from '../../src/lib/surface';
import { PresentationAskContext } from '../../src/lib/presentationAsk';
import { forgetAll } from '../../src/lib/selection';
import type { FlowDiagramProps } from '../../src/components/FlowDiagram';
import passed from './fixtures/connected/pipeline-passed.json';
import failed from './fixtures/connected/pipeline-failed.json';
import reordered from './fixtures/connected/pipeline-reordered.json';

type ConnectedFlowProps = FlowDiagramProps & Required<Pick<FlowDiagramProps, 'graph'>>;
const stub = vi.hoisted(() => ({ graphs: [] as unknown[], explode: false }));
const graphs = stub.graphs as ConnectedFlowProps[];
vi.mock('../../src/components/FlowDiagram', () => ({
  default: function StubFlow(props: ConnectedFlowProps) {
    if (stub.explode) throw new Error('draw failed');
    stub.graphs.push(props);
    return (
      <div role="group" aria-label={props.ariaLabel} data-variant={props.variant}>
        {props.graph.nodes.map((n) =>
          n.selectable === false ? (
            <span key={n.id} data-node={n.id}>
              {n.label}
            </span>
          ) : (
            <button
              key={n.id}
              type="button"
              data-node={n.id}
              data-state={props.nodeStates?.[n.id]}
              aria-pressed={props.selectedId === n.id}
              onClick={() => props.onSelect?.(n.id)}
            >
              {n.label}
            </button>
          ),
        )}
      </div>
    );
  },
}));

type Payload = { messages: object[] };
const build = (from: Surface | null, ...payloads: Payload[]) =>
  payloads.flatMap((p) => p.messages).reduce<Surface | null>((s, m) => applyMessage(s, m, 'call-run'), from)!;
const v1 = build(null, passed);
const v2 = build(v1, failed);
const v3 = build(v2, reordered);
const media = (path: string) => path;

function draw(surface: Surface, question?: string) {
  // Selecting, sorting and switching views are display only: the card never sends an action.
  const onAction = vi.fn();
  const ui = (s: Surface) => (
    <PresentationAskContext value={question}>
      <SurfaceView surface={s} onAction={onAction} media={media} sessionId="thread-1" />
    </PresentationAskContext>
  );
  const view = render(ui(surface));
  return { ...view, onAction, update: (s: Surface) => view.rerender(ui(s)) };
}

const viewOf = async () =>
  (
    await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-connected-view]');
      if (!el) throw new Error('no connected view yet');
      return el;
    })
  ).dataset.connectedView;
const row = (id: string) => document.querySelector<HTMLTableRowElement>(`tr[data-record-id="${id}"]`)!;
const rowButton = (name: RegExp) => screen.getByRole('button', { name });
const pressed = () =>
  [...document.querySelectorAll('tr[data-record-id] [data-row-button][aria-pressed="true"]')].map(
    (b) => b.closest('tr')!.dataset.recordId,
  );
const order = () =>
  [...document.querySelectorAll('tbody tr[data-record-id]')].map((r) => (r as HTMLElement).dataset.recordId);
const chooseView = (name: string) =>
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'View' })).getByText(name));

afterEach(() => {
  forgetAll();
  graphs.length = 0;
});

describe('connected result in a uam_surface card', () => {
  test('an explicit bar chart opens Inline: exact values, shares of the given 113 s, the longest row selected, the small graph', async () => {
    draw(v1, 'Show a bar chart');
    expect(await viewOf()).toBe('inline');
    const table = screen.getByRole('table', { name: 'Duration by row' });
    expect(
      within(table)
        .getAllByRole('row')
        .map((r) => r.textContent),
    ).toEqual([
      'NameDuration bar0 s64 sDurationShare',
      'Install 8 s7.1%',
      'Build 29 s25.7%',
      'Test 64 s56.6%',
      'Publish 12 s10.6%',
    ]);
    expect(document.querySelector('[data-connected-total]')!.textContent).toBe('Total 113 s');
    expect(document.querySelector('[data-connected-total]')!.getAttribute('data-value')).toBe('113');
    expect(pressed()).toEqual(['test']);
    // Stop is in the graph only: no row, not selectable, no state assumed.
    expect(row('stop')).toBeNull();
    const graph = await screen.findByRole('group', { name: /Routes/ });
    expect(graph.dataset.variant).toBe('inline');
    expect(within(graph).getByText('Stop').tagName).toBe('SPAN');
    expect(graphs.at(-1)!.nodeStates).toEqual({
      install: 'passed',
      build: 'passed',
      test: 'passed',
      publish: 'passed',
    });
    // The authored list is not drawn twice.
    expect(document.querySelector('div[role="list"]')).toBeNull();
  });

  test('keyboard: one tab stop per table, arrows move, Enter selects, the pick is announced', async () => {
    const user = userEvent.setup();
    const { onAction } = draw(v1);
    await viewOf();
    await user.tab();
    // The radio group comes first; the next stop is the table's selected row.
    while (!document.activeElement?.hasAttribute('data-row-button')) await user.tab();
    expect(document.activeElement!.closest('tr')!.dataset.recordId).toBe('test');
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement!.closest('tr')!.dataset.recordId).toBe('build');
    expect(pressed()).toEqual(['test'], 'focus alone does not select');
    await user.keyboard('{Enter}');
    expect(pressed()).toEqual(['build']);
    expect(document.querySelector('.cr > [role="status"]')!.textContent).toBe(
      'Build selected. Passed. 29 s. 25.7% of total',
    );
    await user.keyboard('{End}');
    expect(document.activeElement!.closest('tr')!.dataset.recordId).toBe('publish');
    await user.keyboard(' ');
    expect(pressed()).toEqual(['publish']);
    expect(onAction).not.toHaveBeenCalled();
  });

  test('touch: a press anywhere on a row, on a graph node or on the strip selects the same record', async () => {
    const user = userEvent.setup();
    const { onAction } = draw(v1, 'Show a bar chart');
    await viewOf();
    await user.pointer({ keys: '[TouchA]', target: row('install').querySelector('.cr-time')! });
    expect(pressed()).toEqual(['install']);
    const graph = await screen.findByRole('group', { name: /Routes/ });
    await user.pointer({ keys: '[TouchA]', target: within(graph).getByRole('button', { name: 'Build' }) });
    expect(pressed()).toEqual(['build']);
    expect(graphs.at(-1)!.selectedId).toBe('build');
    chooseView('Flow');
    expect(await viewOf()).toBe('flow');
    const strip = screen.getByRole('group', { name: 'Time by row' });
    await user.pointer({ keys: '[TouchA]', target: within(strip).getByRole('button', { name: 'Test, 64 s' }) });
    expect(pressed()).toEqual(['test']);
    expect(within(strip).getByRole('button', { name: 'Test, 64 s' }).getAttribute('aria-pressed')).toBe('true');
    expect(onAction).not.toHaveBeenCalled();
  });

  test('selection survives sorting and view changes; each view keeps the exact values', async () => {
    const user = userEvent.setup();
    draw(v1, 'Show a table');
    await viewOf();
    await user.click(rowButton(/^Build,/));
    const sort = screen.getByRole('button', { name: 'Duration' });
    expect(sort.closest('th')!.getAttribute('aria-sort')).toBe('none');
    await user.click(sort);
    expect(sort.closest('th')!.getAttribute('aria-sort')).toBe('descending');
    expect(order()).toEqual(['test', 'build', 'publish', 'install']);
    expect(pressed()).toEqual(['build']);

    chooseView('Timeline');
    expect(await viewOf()).toBe('timeline');
    expect(pressed()).toEqual(['build']);
    expect(order()).toEqual(['install', 'build', 'test', 'publish'], 'the timeline keeps run order');
    expect(screen.getByText('0:08 – 0:37')).toBeTruthy();
    expect(screen.getByText('25.7% of total')).toBeTruthy();
    const routes = screen.getByRole('list', { name: 'Routes from Test' });
    expect(
      within(routes)
        .getAllByRole('listitem')
        .map((li) => li.dataset.routeState),
    ).toEqual(['taken', 'inactive']);
    expect([...document.querySelectorAll('.cr-tick-label')].map((t) => t.textContent)).toEqual([
      '0:00',
      '0:30',
      '1:00',
      '1:30',
      '1:53',
    ]);

    chooseView('Flow');
    expect(await viewOf()).toBe('flow');
    expect(pressed()).toEqual(['build']);
    const exact = screen.getByRole('table', { name: 'Exact values by row' });
    expect(
      within(row('test'))
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['0:37', '1:41', '0:37 – 1:41', '64 s', '56.6%']);
    expect(exact).toBeTruthy();
    await waitFor(() => expect(graphs.at(-1)!.variant).toBe('flow'));
    expect(graphs.at(-1)!.selectedId).toBe('build');
    expect(graphs.at(-1)!.interactive).toBe(false);
  });

  test('updates: Test fails, Publish is skipped (never 0), 101 s; a reorder and a rename keep the pick', async () => {
    const user = userEvent.setup();
    const { update } = draw(v1, 'Show a bar chart');
    await viewOf();
    await user.click(rowButton(/^Build,/));
    update(v2);
    await waitFor(() => expect(document.querySelector('[data-connected-total]')!.textContent).toBe('Total 101 s'));
    expect(pressed()).toEqual(['build']);
    const publish = row('publish');
    expect(publish.dataset.status).toBe('skipped');
    expect(within(publish).getByText('Skipped')).toBeTruthy();
    expect(publish.textContent).not.toMatch(/\b0 s\b/);
    expect(within(row('test')).getByText('63.4%')).toBeTruthy();
    expect(rowButton(/^Test, Failed,/)).toBeTruthy();
    const routeText = [...document.querySelectorAll('[data-connected-routes] li')].map((li) => [
      li.textContent,
      (li as HTMLElement).dataset.routeState ?? null,
    ]);
    expect(routeText).toContainEqual(['Test → Stop, when Fail: Failed', 'failed']);
    expect(graphs.at(-1)!.edgeStates).toMatchObject({ 'test>stop': 'failed', 'test>publish': 'inactive' });

    update(v3);
    await waitFor(() => expect(order()).toEqual(['build', 'install', 'test', 'publish']));
    expect(pressed()).toEqual(['build']);
    expect(rowButton(/^Compile,/).getAttribute('aria-pressed')).toBe('true');
  });

  test('a picked record that leaves the data clears, and stays cleared when it comes back', async () => {
    const user = userEvent.setup();
    const { update } = draw(v2);
    await viewOf();
    await user.click(rowButton(/^Build,/));
    const without = build(v2, {
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'run',
            path: '/stages',
            value: (v2.data_model.stages as { id: string }[])
              .filter((s) => s.id !== 'build')
              .map((s) => (s.id === 'test' ? { ...s, needs: [] } : s)),
          },
        },
      ],
    });
    update(without);
    await waitFor(() => expect(row('build')).toBeNull());
    expect(pressed()).toEqual([]);
    update(build(without, failed));
    await waitFor(() => expect(row('build')).not.toBeNull());
    expect(pressed()).toEqual([]);
  });

  test('a timed pipeline offers just Timeline and Flow and keeps every route as accessible text', async () => {
    draw(v2);
    expect(await viewOf()).toBe('timeline');
    const views = screen.getByRole('radiogroup', { name: 'View' });
    expect(
      within(views)
        .getAllByRole('radio')
        .map((button) => button.textContent),
    ).toEqual(['Timeline', 'Flow']);
    expect(document.querySelector('div[role="list"]')).toBeNull();
    const routes = screen.getByRole('list', { name: 'Routes' });
    expect(routes.classList.contains('sr-only')).toBe(true);
    expect([...routes.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Install → Build: Taken',
      'Build → Test: Taken',
      'Test → Publish, when Pass: Not taken',
      'Test → Stop, when Fail: Failed',
    ]);
  });

  test('a remount of the same source restores its view and pick; another Thread starts fresh', async () => {
    const user = userEvent.setup();
    const first = draw(v1);
    await viewOf();
    await user.click(rowButton(/^Install,/));
    chooseView('Flow');
    expect(await viewOf()).toBe('flow');
    first.unmount();
    draw(v1);
    expect(await viewOf()).toBe('flow');
    expect(pressed()).toEqual(['install']);
  });

  test("the owner's question picks the view; a request for one number keeps the authored list", async () => {
    const one = draw(v1, 'Where did the time go?');
    expect(await viewOf()).toBe('timeline');
    one.unmount();
    forgetAll();
    const two = draw(v1, 'Do not show a timeline, draw the flow');
    expect(await viewOf()).toBe('flow');
    two.unmount();
    forgetAll();
    draw(v1, 'Just the number please');
    await waitFor(() => expect(document.querySelectorAll('div[role="list"] > [role="listitem"]')).toHaveLength(5));
    expect(document.querySelector('[data-connected-view]')).toBeNull();
  });

  test('data that does not hold together keeps the authored list', async () => {
    const broken = build(v1, {
      messages: [
        {
          version: '1.0',
          updateDataModel: { surfaceId: 'run', path: '/stages/1/id', value: 'install' },
        },
      ],
    });
    draw(broken);
    await waitFor(() => expect(document.querySelectorAll('div[role="list"] > [role="listitem"]')).toHaveLength(5));
    expect(document.querySelector('[data-connected-view]')).toBeNull();
  });

  test('an asynchronous layout failure shows the routes and a new version can draw again', async () => {
    const { update } = draw(v1, 'Draw the flow');
    await waitFor(() => expect(graphs.at(-1)?.onUnavailable).toBeDefined());
    act(() => graphs.at(-1)!.onUnavailable!('unreadable'));
    expect(document.querySelector('.cr-routes[aria-hidden="true"]')!.textContent).toContain('Test → Publish');
    expect(row('publish')).toBeTruthy();
    update(v2);
    await waitFor(() => expect(document.querySelector('[data-node="publish"]')).toBeTruthy());
  });

  test('a graph that cannot draw leaves its routes as text; the tables stay', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    draw(v2);
    await viewOf();
    stub.explode = true;
    try {
      chooseView('Flow');
      await waitFor(() => expect(document.querySelector('.cr-routes[aria-hidden="true"]')).not.toBeNull());
      expect(screen.getByRole('table', { name: 'Exact values by row' })).toBeTruthy();
      expect(document.querySelector('.cr-routes[aria-hidden="true"]')!.textContent).toContain(
        'Test → Stop, when Fail: Failed',
      );
      // The screen reader list is still the one route list it hears.
      expect(document.querySelectorAll('[data-connected-routes]')).toHaveLength(1);
    } finally {
      stub.explode = false;
      quiet.mockRestore();
    }
  });

  test('a view that cannot draw falls back to the authored list', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    draw(v1, 'Draw the flow');
    await viewOf();
    // The timeline's clock labels pad their seconds: make that throw, so the view's own drawing fails.
    const spy = vi.spyOn(String.prototype, 'padStart').mockImplementation(() => {
      throw new Error('draw failed');
    });
    try {
      chooseView('Timeline');
      await waitFor(() => expect(document.querySelectorAll('div[role="list"] > [role="listitem"]')).toHaveLength(5));
      expect(screen.getByRole('radiogroup', { name: 'View' })).toBeTruthy();
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
  });
});
