// Lays a flowchart (flowGraph.ts) out with ELK for the React Flow view: orthogonal edges, subgraphs
// as compound nodes, label boxes measured in the page's font. ELK runs in its own worker script,
// a hashed asset from this origin, so a layout never blocks the page.

import ELK, { type ElkExtendedEdge, type ElkNode } from 'elkjs/lib/elk-api.js';
import workerUrl from 'elkjs/lib/elk-worker.min.js?url';
import type { Edge, Node } from '@xyflow/react';
import type { FlowEdgeState, FlowGraph, FlowHead, FlowKind, FlowNode, FlowNodeState, FlowVariant } from './flowGraph';

let elk: InstanceType<typeof ELK> | undefined;

export interface Pt {
  x: number;
  y: number;
}

export interface FlowNodeData extends Record<string, unknown> {
  label: string;
  /** Wrapped first original line (the node's name). */
  title: string;
  /** Wrapped remaining original lines, only when the source label had explicit line breaks. */
  detail?: string;
  /** Original unwrapped label lines for accessible naming. */
  rawLabel: string;
  kind: FlowKind;
  dir: 'LR' | 'TB';
  state?: FlowNodeState;
  selectable: boolean;
}

export interface FlowEdgeData extends Record<string, unknown> {
  points: Pt[];
  label?: string;
  labelPos?: Pt;
  dashed: boolean;
  thick: boolean;
  head: FlowHead;
  /** Explicit route state when supplied by structured data; undefined for ordinary diagrams. */
  routeState?: FlowEdgeState;
  /** True when any edge in this diagram carries explicit route state. */
  hasRouteState?: boolean;
  /** The selected node; its edges light up and the rest dim when no explicit route state governs them. */
  hot?: string | null;
  /** An end was dragged: the edge follows its handles instead of ELK's route. */
  free?: boolean;
}

export interface FlowLayout {
  nodes: Node[];
  edges: Edge<FlowEdgeData>[];
  width: number;
  height: number;
  direction: 'LR' | 'TB';
}

export interface FlowLayoutOptions {
  variant?: FlowVariant;
  /** True for model-converted graphs whose lines after the first render as smaller left-aligned details below a rule. */
  detailed?: boolean;
  nodeStates?: Readonly<Record<string, FlowNodeState>>;
  edgeStates?: Readonly<Record<string, FlowEdgeState>>;
}

// Measure at selected bold weight (700) so selecting a node never wraps or shifts layout.
const FLOW_FONT = '700 14px "Figtree Variable", system-ui, sans-serif';
const INLINE_FONT = '700 13.5px "Figtree Variable", system-ui, sans-serif';
const DETAIL_FONT = '450 12px "Figtree Variable", system-ui, sans-serif';
const LABEL_FONT = '600 12px "Figtree Variable", system-ui, sans-serif';
const GROUP_FONT = '600 11px "Figtree Variable", system-ui, sans-serif';

const FLOW_LINE = 18;
const INLINE_LINE = 17;
const DETAIL_LINE = 16;
const EDGE_LABEL_LINE = 15;
/** FlowDiagram.css: .flow-details .flow-detail's margin, padding and rule. */
const DETAIL_RULE = 11;

const MAX_FLOW_TEXT = 216;
const MAX_INLINE_TEXT = 172;
const MAX_DECISION_TEXT = 168;
const MAX_EDGE_LABEL_TEXT = 148;

let measurer: CanvasRenderingContext2D | null | undefined;
let fontsAwaited = false;

async function waitForFonts(): Promise<void> {
  if (fontsAwaited) return;
  fontsAwaited = true;
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!fonts?.ready) return;
  await Promise.race([fonts.ready, new Promise<void>((resolve) => setTimeout(resolve, 120))]);
}

function fontPx(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match ? Number(match[1]) : 14;
}

export function measureLine(line: string, font: string): number {
  if (!line) return 0;
  if (measurer === undefined) {
    measurer = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  }
  if (!measurer) return Math.ceil(line.length * fontPx(font) * 0.62);
  measurer.font = font;
  return Math.ceil(measurer.measureText(line).width);
}

function measureLines(lines: readonly string[], font: string): number {
  let max = 0;
  for (const line of lines) {
    const w = measureLine(line, font);
    if (w > max) max = w;
  }
  return max;
}

function breakToken(token: string, font: string, maxWidth: number): string[] {
  const parts: string[] = [];
  let cur = '';
  for (const ch of token) {
    const next = cur + ch;
    if (cur && measureLine(next, font) > maxWidth) {
      parts.push(cur);
      cur = ch;
    } else {
      cur = next;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Wraps lines wider than `maxWidth` on word boundaries so ELK box sizes match rendered text. */
export function wrapLabel(text: string, font: string, maxWidth: number): string {
  const out: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (!rawLine || measureLine(rawLine, font) <= maxWidth) {
      out.push(rawLine);
      continue;
    }
    const words = rawLine.trim().split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureLine(candidate, font) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) out.push(current);
      if (measureLine(word, font) <= maxWidth) {
        current = word;
      } else {
        const chunks = breakToken(word, font, maxWidth);
        out.push(...chunks.slice(0, -1));
        current = chunks.at(-1) ?? '';
      }
    }
    if (current) out.push(current);
  }
  return out.join('\n');
}

function wrapNodeLabel(
  label: string,
  kind: FlowKind,
  variant: FlowVariant,
  detailed: boolean,
): { wrapped: string; nameLines: string[]; detailLines: string[] } {
  const font = variant === 'inline' ? INLINE_FONT : FLOW_FONT;
  const maxWidth = kind === 'decision' ? MAX_DECISION_TEXT : variant === 'inline' ? MAX_INLINE_TEXT : MAX_FLOW_TEXT;
  const [rawName, ...rawRest] = label.split('\n');
  const wrappedName = wrapLabel(rawName ?? '', font, maxWidth);
  const nameLines = wrappedName.split('\n');
  if (rawRest.length === 0) return { wrapped: wrappedName, nameLines, detailLines: [] };
  const detailFont = detailed ? DETAIL_FONT : font;
  const wrappedRest = wrapLabel(rawRest.join('\n'), detailFont, maxWidth);
  const detailLines = wrappedRest.split('\n');
  return {
    wrapped: `${wrappedName}\n${wrappedRest}`,
    nameLines,
    detailLines,
  };
}

export function nodeSize(
  n: Pick<FlowNode, 'label' | 'kind'>,
  options: { variant?: FlowVariant; detailed?: boolean; state?: FlowNodeState } = {},
): { width: number; height: number; wrappedLabel: string; title: string; detail?: string } {
  const variant = options.variant ?? 'flow';
  const detailed = options.detailed ?? false;
  const font = variant === 'inline' ? INLINE_FONT : FLOW_FONT;
  const lineHeight = variant === 'inline' ? INLINE_LINE : FLOW_LINE;
  const { wrapped, nameLines, detailLines } = wrapNodeLabel(n.label, n.kind, variant, detailed);
  const title = nameLines.join('\n');
  const detail = detailLines.length > 0 ? detailLines.join('\n') : undefined;

  const nameWidth = measureLines(nameLines, font);
  const detailWidth = detailLines.length > 0 ? measureLines(detailLines, detailed ? DETAIL_FONT : font) : 0;
  const textWidth = Math.max(nameWidth, detailWidth);
  const textHeight =
    nameLines.length * lineHeight +
    detailLines.length * (detailed ? DETAIL_LINE : lineHeight) +
    (detailLines.length > 0 && detailed ? DETAIL_RULE : 0);

  const hasStateIcon = options.state !== undefined && options.state !== 'pending';

  if (n.kind === 'decision') {
    const iconSpace = hasStateIcon ? 20 : 0;
    const bw = textWidth + iconSpace + 24;
    const bh = textHeight + 16;
    const width = Math.max(136, Math.ceil(bw * 1.7 + bh * 0.65));
    const height = Math.max(68, Math.ceil(bh / Math.max(0.32, 0.9 - bw / width)));
    return { width, height, wrappedLabel: wrapped, title, detail };
  }

  const padX = variant === 'inline' ? 24 : n.kind === 'terminal' ? 36 : 28;
  const storeSpace = n.kind === 'store' ? 22 : 0;
  const stateSpace = hasStateIcon ? 22 : 0;
  const minW = variant === 'inline' ? 84 : n.kind === 'terminal' ? 104 : 96;
  const minH = variant === 'inline' ? 40 : 44;
  const padY = variant === 'inline' ? 22 : 24;

  return {
    width: Math.max(minW, padX + storeSpace + stateSpace + textWidth),
    height: Math.max(minH, padY + textHeight),
    wrappedLabel: wrapped,
    title,
    detail,
  };
}

function edgeLabelMetrics(label: string): { wrapped: string; width: number; height: number } {
  const wrapped = wrapLabel(label, LABEL_FONT, MAX_EDGE_LABEL_TEXT);
  const lines = wrapped.split('\n');
  return {
    wrapped,
    width: measureLines(lines, LABEL_FONT) + 14,
    height: 6 + lines.length * EDGE_LABEL_LINE,
  };
}

function groupMinWidth(label: string): number {
  const upper = label.toUpperCase();
  // Account for letter-spacing: 0.04em (~0.8px per char) + horizontal group padding.
  return Math.max(128, measureLine(upper, GROUP_FONT) + Math.ceil(upper.length * 0.9) + 44);
}

/** The flowchart laid out in `dir`, as React Flow nodes and edges in ELK's coordinates. */
export async function layoutFlow(
  graph: FlowGraph,
  dir: 'LR' | 'TB',
  options: FlowLayoutOptions = {},
): Promise<FlowLayout> {
  await waitForFonts();
  const variant = options.variant ?? 'flow';
  const detailed = options.detailed ?? false;
  const inline = variant === 'inline';

  const root: ElkNode = {
    id: '__root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': dir === 'LR' ? 'RIGHT' : 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': inline ? '38' : '48',
      'elk.spacing.nodeNode': inline ? '20' : '28',
      'elk.spacing.edgeNode': inline ? '16' : '20',
      'elk.spacing.edgeEdge': inline ? '10' : '14',
      'elk.layered.spacing.edgeNodeBetweenLayers': inline ? '16' : '22',
      'elk.layered.spacing.edgeEdgeBetweenLayers': inline ? '10' : '14',
      'elk.spacing.edgeLabel': inline ? '6' : '8',
      'elk.edgeLabels.inline': 'true',
      // Network simplex places nodes best but costs about 10x on compound graphs.
      'elk.layered.nodePlacement.strategy': graph.nodes.length <= 30 ? 'NETWORK_SIMPLEX' : 'BRANDES_KOEPF',
      // The source's order decides which edge of a cycle points back, as Mermaid's does.
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.cycleBreaking.strategy': 'GREEDY_MODEL_ORDER',
      'elk.padding': inline ? '[top=10,left=10,bottom=10,right=10]' : '[top=16,left=16,bottom=16,right=16]',
    },
    children: [],
    edges: [],
  };

  const elkNodes = new Map<string, ElkNode>();
  const elkIdOf = new Map<string, string>();
  const sourceIdOf = new Map<string, string>();
  let seq = 0;
  const allocId = (prefix: 'g' | 'n', sourceId: string): string => {
    const internal = `${prefix}${seq++}`;
    elkIdOf.set(sourceId, internal);
    sourceIdOf.set(internal, sourceId);
    return internal;
  };

  for (const g of graph.groups) {
    const internalId = allocId('g', g.id);
    elkNodes.set(internalId, {
      id: internalId,
      children: [],
      layoutOptions: {
        'elk.padding': '[top=38,left=16,bottom=16,right=16]',
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${groupMinWidth(g.label)}, 80)`,
      },
    });
  }

  const [inSide, outSide] = dir === 'LR' ? ['WEST', 'EAST'] : ['NORTH', 'SOUTH'];
  const sizedById = new Map<string, { wrappedLabel: string; title: string; detail?: string }>();
  const stateById = new Map<string, FlowNodeState | undefined>();

  for (const n of graph.nodes) {
    const state = options.nodeStates && Object.hasOwn(options.nodeStates, n.id) ? options.nodeStates[n.id] : n.state;
    stateById.set(n.id, state);
    const sized = nodeSize(n, { variant, detailed, state });
    sizedById.set(n.id, sized);
    const internalId = allocId('n', n.id);
    const node: ElkNode = { id: internalId, width: sized.width, height: sized.height };
    if (n.kind === 'decision') {
      // Edges meet a diamond at its tips, not anywhere along its box.
      node.layoutOptions = { 'elk.portConstraints': 'FIXED_SIDE', 'elk.portAlignment.default': 'CENTER' };
      node.ports = [
        { id: `${internalId}:in`, width: 1, height: 1, layoutOptions: { 'elk.port.side': inSide } },
        { id: `${internalId}:out`, width: 1, height: 1, layoutOptions: { 'elk.port.side': outSide } },
      ];
    }
    elkNodes.set(internalId, node);
  }

  for (const item of [...graph.groups, ...graph.nodes]) {
    const internalId = elkIdOf.get(item.id)!;
    const parentInternal = item.group ? elkIdOf.get(item.group) : undefined;
    ((parentInternal && elkNodes.get(parentInternal)) || root).children!.push(elkNodes.get(internalId)!);
  }

  const decisions = new Set(graph.nodes.filter((n) => n.kind === 'decision').map((n) => n.id));
  const edgeMeta: { id: string; wrappedLabel?: string; routeState?: FlowEdgeState }[] = [];
  let anyRouteState = false;

  graph.edges.forEach((e, i) => {
    const edgeId = e.id ?? `e${i}`;
    const routeState =
      options.edgeStates && Object.hasOwn(options.edgeStates, edgeId) ? options.edgeStates[edgeId] : e.state;
    if (routeState !== undefined) anyRouteState = true;
    const fromInternal = elkIdOf.get(e.from) ?? e.from;
    const toInternal = elkIdOf.get(e.to) ?? e.to;
    const edge: ElkExtendedEdge = {
      id: `edge_${i}`,
      sources: [decisions.has(e.from) ? `${fromInternal}:out` : fromInternal],
      targets: [decisions.has(e.to) ? `${toInternal}:in` : toInternal],
    };
    let wrappedLabel: string | undefined;
    if (e.label) {
      const metrics = edgeLabelMetrics(e.label);
      wrappedLabel = metrics.wrapped;
      edge.labels = [{ text: metrics.wrapped, width: metrics.width, height: metrics.height }];
    }
    edgeMeta.push({ id: edgeId, wrappedLabel, routeState });
    root.edges!.push(edge);
  });

  elk ??= new ELK({ workerUrl });
  const out = await elk.layout(root);

  // ELK places children relative to their parent and edges relative to their container.
  const abs = new Map<string, Pt>([['__root', { x: 0, y: 0 }]]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const groupLabel = new Map(graph.groups.map((g) => [g.id, g.label]));
  const nodes: Node[] = [];
  const walk = (parent: ElkNode, origin: Pt) => {
    const parentSourceId = parent.id === '__root' ? undefined : (sourceIdOf.get(parent.id) ?? parent.id);
    for (const c of parent.children ?? []) {
      const position = { x: c.x ?? 0, y: c.y ?? 0 };
      abs.set(c.id, { x: origin.x + position.x, y: origin.y + position.y });
      const sourceId = sourceIdOf.get(c.id) ?? c.id;
      const n = byId.get(sourceId);
      // A node dragged to its group's edge grows the group.
      const common = {
        id: sourceId,
        position,
        width: c.width,
        height: c.height,
        ...(parentSourceId === undefined ? {} : { parentId: parentSourceId, expandParent: true }),
      };
      if (n) {
        const state = stateById.get(n.id);
        const selectable = n.selectable !== false;
        const plainText = n.label.replaceAll('\n', ' ');
        const ariaLabel = state ? `${plainText}, ${state}` : plainText;
        const text = sizedById.get(n.id);
        nodes.push({
          ...common,
          type: n.kind === 'decision' ? 'decision' : 'box',
          selectable,
          focusable: selectable,
          data: {
            label: text?.wrappedLabel ?? n.label,
            title: text?.title ?? n.label,
            detail: text?.detail,
            rawLabel: n.label,
            kind: n.kind,
            dir,
            state,
            selectable,
          } satisfies FlowNodeData,
          ariaLabel,
        });
      } else {
        nodes.push({
          ...common,
          type: 'group',
          data: { label: groupLabel.get(sourceId) ?? sourceId, dir },
          selectable: false,
          focusable: false,
        });
      }
      walk(c, abs.get(c.id)!);
    }
  };
  walk(out, { x: 0, y: 0 });

  const edges = (out.edges ?? []).map((e, i): Edge<FlowEdgeData> => {
    const source = graph.edges[i];
    const meta = edgeMeta[i];
    const o = abs.get((e as { container?: string }).container ?? '__root') ?? { x: 0, y: 0 };
    const s = e.sections?.[0];
    const points = s
      ? [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => ({ x: p.x + o.x, y: p.y + o.y }))
      : [];
    const l = e.labels?.[0];
    return {
      id: meta.id,
      source: source.from,
      target: source.to,
      type: 'elk',
      selectable: false,
      focusable: false,
      data: {
        points,
        label: meta.wrappedLabel ?? source.label,
        labelPos: l
          ? { x: (l.x ?? 0) + o.x + (l.width ?? 0) / 2, y: (l.y ?? 0) + o.y + (l.height ?? 0) / 2 }
          : undefined,
        dashed: source.dashed,
        thick: source.thick,
        head: source.head,
        routeState: meta.routeState,
        hasRouteState: anyRouteState,
      },
    };
  });

  return { nodes, edges, width: out.width ?? 0, height: out.height ?? 0, direction: dir };
}
