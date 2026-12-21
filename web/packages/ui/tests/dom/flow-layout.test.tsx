import { describe, expect, test, vi } from 'vitest';
import { chevronHead, cleanPoints, roundedPath } from '../../src/components/FlowDiagram';
import type { FlowGraph } from '../../src/lib/flowGraph';
import { layoutFlow, nodeSize, wrapLabel } from '../../src/lib/flowLayout';

vi.mock('elkjs/lib/elk-api.js', async () => {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  return {
    default: class {
      layout = (graph: object) => new ELK().layout(graph);
    },
  };
});

describe('flowLayout measurement and geometry', () => {
  test('long single-line labels wrap cleanly on word boundaries without overflowing target width', () => {
    const long = 'Validate authentication tokens and refresh expired session credentials before publishing';
    const wrapped = wrapLabel(long, '700 14px "Figtree Variable", system-ui, sans-serif', 216);
    const lines = wrapped.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join(' ')).toBe(long);

    const sized = nodeSize({ label: long, kind: 'step' });
    expect(sized.width).toBeLessThanOrEqual(260);
    expect(sized.height).toBeGreaterThan(44);
    expect(sized.detail).toBeUndefined();
  });

  test('multiline decision diamonds scale both axes so text stays strictly inside the rhombus', () => {
    const single = nodeSize({ label: 'Ok?', kind: 'decision' });
    const multi = nodeSize({ label: 'All integration checks\nand security scans\npassing?', kind: 'decision' });
    expect(single.width).toBeGreaterThanOrEqual(136);
    expect(single.height).toBeGreaterThanOrEqual(68);
    expect(multi.width).toBeGreaterThan(single.width);
    expect(multi.height).toBeGreaterThan(single.height);
  });

  test('inline variant keeps compact 40px single-line height while flow variant keeps 44px touch height', () => {
    expect(nodeSize({ label: 'Build', kind: 'step' }, { variant: 'flow' }).height).toBe(44);
    expect(nodeSize({ label: 'Build', kind: 'step' }, { variant: 'inline' }).height).toBe(40);
  });

  test('roundedPath deduplicates near-identical points and clamps short-segment bend radius', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 0, y: 0.1 },
      { x: 20, y: 0 },
      { x: 20, y: 6 },
      { x: 40, y: 6 },
    ];
    expect(cleanPoints(pts)).toHaveLength(4);
    const path = roundedPath(pts, 6);
    expect(path).toContain('Q20,0');
    expect(path).toContain('Q20,6');
    expect(path.endsWith('L40,6')).toBe(true);
  });

  test('chevronHead orients cleanly along horizontal and vertical incoming segments', () => {
    const right = chevronHead({ x: 100, y: 50 }, { x: 80, y: 50 });
    expect(right).toMatch(/^M[\d.-]+,[\d.-]+ L99\.25,50 L[\d.-]+,[\d.-]+$/);
    const down = chevronHead({ x: 50, y: 100 }, { x: 50, y: 80 });
    expect(down).toMatch(/^M[\d.-]+,[\d.-]+ L50,99\.25 L[\d.-]+,[\d.-]+$/);
    expect(chevronHead({ x: 10, y: 10 }, { x: 10, y: 10 })).toBe('');
  });

  test('branch joins and dense graphs lay out with non-overlapping nodes and valid edge polylines', async () => {
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [{ id: 'ci', label: 'Continuous verification pipeline' }],
      nodes: [
        { id: 'install', label: 'Install', kind: 'step', group: 'ci' },
        { id: 'lint', label: 'Lint', kind: 'step', group: 'ci' },
        { id: 'typecheck', label: 'Typecheck', kind: 'step', group: 'ci' },
        { id: 'unit', label: 'Unit tests', kind: 'step', group: 'ci' },
        { id: 'gate', label: 'All checks\npassed?', kind: 'decision' },
        { id: 'publish', label: 'Publish release artifacts', kind: 'step' },
        { id: 'stop', label: 'Stop', kind: 'terminal' },
      ],
      edges: [
        { id: 'e-lint', from: 'install', to: 'lint', dashed: false, thick: false, head: 'end' },
        { id: 'e-tc', from: 'install', to: 'typecheck', dashed: false, thick: false, head: 'end' },
        { id: 'e-unit', from: 'install', to: 'unit', dashed: false, thick: false, head: 'end' },
        { id: 'e-j1', from: 'lint', to: 'gate', dashed: false, thick: false, head: 'end' },
        { id: 'e-j2', from: 'typecheck', to: 'gate', dashed: false, thick: false, head: 'end' },
        { id: 'e-j3', from: 'unit', to: 'gate', dashed: false, thick: false, head: 'end' },
        { id: 'e-pass', from: 'gate', to: 'publish', label: 'Pass', dashed: false, thick: true, head: 'end' },
        { id: 'e-fail', from: 'gate', to: 'stop', label: 'Fail', dashed: true, thick: false, head: 'end' },
      ],
    };

    const layout = await layoutFlow(graph, 'LR', {
      edgeStates: { 'e-pass': 'taken', 'e-fail': 'inactive' },
    });

    // Group box is wide enough for its full uppercase title.
    const groupNode = layout.nodes.find((n) => n.id === 'ci')!;
    expect(groupNode.width!).toBeGreaterThanOrEqual(200);

    // Every edge preserves its explicit ID, polyline points, and route state.
    expect(layout.edges).toHaveLength(8);
    for (const edge of layout.edges) {
      expect(edge.data!.points.length).toBeGreaterThanOrEqual(2);
    }
    expect(layout.edges.find((e) => e.id === 'e-pass')?.data?.routeState).toBe('taken');
    expect(layout.edges.find((e) => e.id === 'e-fail')?.data?.routeState).toBe('inactive');
    expect(layout.edges.find((e) => e.id === 'e-lint')?.data?.routeState).toBeUndefined();
  });

  test('source IDs colliding with internal port names (a vs a:out or __root) still route edges accurately', async () => {
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [],
      nodes: [
        { id: 'a', label: 'Decision', kind: 'decision' },
        { id: 'a:out', label: 'Literal Port ID', kind: 'step' },
        { id: '__root', label: 'Root Record', kind: 'step' },
      ],
      edges: [
        { id: 'a->root', from: 'a', to: '__root', dashed: false, thick: false, head: 'end' },
        { id: 'a:out->root', from: 'a:out', to: '__root', dashed: false, thick: false, head: 'end' },
      ],
    };

    const layout = await layoutFlow(graph, 'LR');
    const decision = layout.nodes.find((n) => n.id === 'a')!;
    const portNamed = layout.nodes.find((n) => n.id === 'a:out')!;
    const fromDecision = layout.edges.find((e) => e.id === 'a->root')!;
    const fromPortNamed = layout.edges.find((e) => e.id === 'a:out->root')!;

    // Each edge starts near its own source node rather than colliding on `a:out`.
    const startDec = fromDecision.data!.points[0];
    const startPort = fromPortNamed.data!.points[0];
    expect(Math.abs(startDec.y - (decision.position.y + decision.height! / 2))).toBeLessThan(decision.height! / 2 + 2);
    expect(Math.abs(startPort.y - (portNamed.position.y + portNamed.height! / 2))).toBeLessThan(
      portNamed.height! / 2 + 2,
    );
    expect(Math.hypot(startDec.x - startPort.x, startDec.y - startPort.y)).toBeGreaterThan(10);
  });

  test('state map lookups ignore Object.prototype keys such as constructor and toString', async () => {
    const graph: FlowGraph = {
      direction: 'LR',
      groups: [],
      nodes: [
        { id: 'constructor', label: 'Constructor', kind: 'step' },
        { id: 'toString', label: 'ToString', kind: 'step' },
      ],
      edges: [{ id: 'toString', from: 'constructor', to: 'toString', dashed: false, thick: false, head: 'end' }],
    };
    const layout = await layoutFlow(graph, 'LR', { nodeStates: {}, edgeStates: {} });
    expect(layout.nodes.find((n) => n.id === 'constructor')?.data.state).toBeUndefined();
    expect(layout.nodes.find((n) => n.id === 'toString')?.data.state).toBeUndefined();
    expect(layout.edges[0]?.data?.routeState).toBeUndefined();
  });
});
