// The React Flow view of a Mermaid or structured graph (Diagram.tsx loads it on demand): Pele reads
// a flowchart's source (lib/flowGraph.ts), or a caller supplies a structured FlowGraph directly, or
// the Utility model converts a diagram Pele cannot read; ELK lays it out (lib/flowLayout.ts), and
// the nodes render in UAM's live light/dark tokens.

import '@xyflow/react/dist/style.css';
import './FlowDiagram.css';
import {
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flowGraph, type FlowEdgeState, type FlowGraph, type FlowNodeState, type FlowVariant } from '../lib/flowGraph';
import { layoutFlow, type FlowEdgeData, type FlowLayout, type FlowNodeData, type Pt } from '../lib/flowLayout';
import { useScheme } from '../lib/theme';
import { Spinner } from './common';
import type { FlowMiss } from './Diagram';

/** The card's height bounds; the diagram is fitted to the card's width inside them. */
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 560;
const INLINE_MIN_HEIGHT = 96;
const INLINE_MAX_HEIGHT = 280;
const PAD = 24;
const INLINE_PAD = 16;
/** Below this zoom a chart's text is too small to read, so the other direction is tried. */
const READABLE = 0.75;
// A small chart keeps its own size; only a large one shrinks to the card.
const FIT = { padding: `${PAD / 2}px` as const, maxZoom: 1 };
const INLINE_FIT = { padding: `${INLINE_PAD / 2}px` as const, maxZoom: 1 };

export interface FlowDiagramProps {
  /** Mermaid source. Optional when `graph` is provided directly. */
  source?: string;
  /** Direct structured graph input. Bypasses Mermaid parsing and never calls `convert`. */
  graph?: FlowGraph;
  /** Called if `source` cannot be drawn in React Flow. Optional when `graph` is provided. */
  onUnavailable?: (why: FlowMiss) => void;
  /** The height to stand at until the layout is in (default: the card's least). */
  reserve?: number;
  /** Told the height the card takes once it is laid out, and again when it changes. */
  onHeight?: (height: number) => void;
  /** Optional model conversion callback for non-flowchart Mermaid sources. */
  convert?: () => Promise<FlowGraph>;
  /** Layout framing: `'flow'` (dot grid, bordered nodes, controls) or `'inline'` (compact, canvas-integrated). */
  variant?: FlowVariant;
  /** Enable mouse drag, pan and zoom controls. Defaults to `true` for `'flow'`, `false` for `'inline'`. */
  interactive?: boolean;
  /** Accessible figure label. Default: `'Diagram'`. */
  ariaLabel?: string;
  /** Controlled selected node ID (stable `FlowNode.id`). Missing or non-selectable IDs clear selection. */
  selectedId?: string | null;
  /** Fired with the stable `FlowNode.id` when the user selects a selectable node via pointer or keyboard. */
  onSelect?: (id: string) => void;
  /** Optional explicit node status overrides keyed by stable `FlowNode.id`. */
  nodeStates?: Readonly<Record<string, FlowNodeState>>;
  /** Optional explicit edge route state overrides keyed by `FlowEdge.id` (or `e${index}`). */
  edgeStates?: Readonly<Record<string, FlowEdgeState>>;
}

/** The zoom the card draws `layout` at: fitted to the card's width and its tallest height, never above 1. */
function fitScale(layout: Pick<FlowLayout, 'width' | 'height'>, width: number, maxHeight: number, pad: number): number {
  if (layout.width <= 0 || layout.height <= 0) return 1;
  return Math.min(1, Math.max(0.1, (width - pad) / layout.width), Math.max(0.1, (maxHeight - pad) / layout.height));
}

function cardHeight(layout: Pick<FlowLayout, 'width' | 'height'>, width: number, variant: FlowVariant): number {
  const minH = variant === 'inline' ? INLINE_MIN_HEIGHT : MIN_HEIGHT;
  const maxH = variant === 'inline' ? INLINE_MAX_HEIGHT : MAX_HEIGHT;
  const pad = variant === 'inline' ? INLINE_PAD : PAD;
  const scale = fitScale(layout, width, maxH, pad);
  return Math.round(Math.min(maxH, Math.max(minH, layout.height * scale + pad)));
}

// Edges are drawn from ELK's points; the handles exist only because React Flow anchors every edge end.
function Anchors({ dir }: Readonly<{ dir: 'LR' | 'TB' }>) {
  return (
    <>
      <Handle
        type="target"
        position={dir === 'LR' ? Position.Left : Position.Top}
        isConnectable={false}
        className="flow-anchor"
      />
      <Handle
        type="source"
        position={dir === 'LR' ? Position.Right : Position.Bottom}
        isConnectable={false}
        className="flow-anchor"
      />
    </>
  );
}

/** Restrained non-colour status marks, rendered only when explicit structured state is known. */
function StateMark({ state }: Readonly<{ state?: FlowNodeState }>) {
  if (!state || state === 'pending') return null;
  if (state === 'passed') {
    return (
      <svg viewBox="0 0 24 24" width="14" height="14" className="flow-state-icon is-passed" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M8.5 12.2l2.4 2.4 4.8-5.1" />
      </svg>
    );
  }
  if (state === 'failed') {
    return (
      <svg viewBox="0 0 24 24" width="14" height="14" className="flow-state-icon is-failed" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M9 9l6 6M15 9l-6 6" />
      </svg>
    );
  }
  if (state === 'skipped') {
    return (
      <svg viewBox="0 0 24 24" width="14" height="14" className="flow-state-icon is-skipped" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M8.5 12h7" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" className="flow-state-icon is-running" aria-hidden="true">
      <circle cx="12" cy="12" r="9" strokeDasharray="16 8" />
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** A label's first line is the node's name; explicit line breaks under it render in `.flow-detail`. */
function Label({ title, detail }: Readonly<{ title: string; detail?: string }>) {
  return (
    <span className="flow-label">
      {title}
      {detail && <span className="flow-detail">{detail}</span>}
    </span>
  );
}

const Box = memo(function Box({ id, data, selected }: NodeProps<Node<FlowNodeData>>) {
  const stateClass = data.state ? ` is-state-${data.state}` : '';
  const selectClass = selected ? ' is-selected' : '';
  const interactClass = data.selectable ? ' is-selectable' : ' is-static';
  return (
    <div
      data-node-id={id}
      data-kind={data.kind}
      data-state={data.state}
      data-selected={selected ? 'true' : undefined}
      className={`flow-node flow-${data.kind}${stateClass}${selectClass}${interactClass}`}
    >
      <StateMark state={data.state} />
      {data.kind === 'store' && (
        <svg viewBox="0 0 24 24" width="14" height="14" className="flow-icon" aria-hidden="true">
          <ellipse cx="12" cy="6" rx="7" ry="2.8" />
          <path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8" />
        </svg>
      )}
      <Label title={data.title} detail={data.detail} />
      <Anchors dir={data.dir} />
    </div>
  );
});

const Decision = memo(function Decision({
  id,
  data,
  selected,
  width = 140,
  height = 72,
}: NodeProps<Node<FlowNodeData>>) {
  const stateClass = data.state ? ` is-state-${data.state}` : '';
  const selectClass = selected ? ' is-selected' : '';
  const interactClass = data.selectable ? ' is-selectable' : ' is-static';
  return (
    <div
      data-node-id={id}
      data-kind="decision"
      data-state={data.state}
      data-selected={selected ? 'true' : undefined}
      className={`flow-decision${stateClass}${selectClass}${interactClass}`}
    >
      <svg width={width} height={height} aria-hidden="true">
        <path
          className="flow-decision-base"
          d={`M${width / 2} 1 L${width - 1} ${height / 2} L${width / 2} ${height - 1} L1 ${height / 2} Z`}
        />
        <path
          className="flow-decision-shape"
          d={`M${width / 2} 1 L${width - 1} ${height / 2} L${width / 2} ${height - 1} L1 ${height / 2} Z`}
        />
      </svg>
      <span className="flow-decision-content">
        <StateMark state={data.state} />
        <Label title={data.title} detail={data.detail} />
      </span>
      <Anchors dir={data.dir} />
    </div>
  );
});

const Group = memo(function Group({ data }: NodeProps<Node<{ label: string; dir: 'LR' | 'TB' }>>) {
  return (
    <div className="flow-group">
      <span className="flow-group-title">{data.label}</span>
      <Anchors dir={data.dir} />
    </div>
  );
});

/** Filters near-duplicate consecutive ELK points so rounded bends and arrow vectors stay stable. */
export function cleanPoints(points: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const pt of points) {
    const prev = out.at(-1);
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.25) out.push(pt);
  }
  return out;
}

/** An orthogonal polyline with rounded bends matching the UAM reference corner geometry. */
export function roundedPath(raw: readonly Pt[], r = 6): string {
  const p = cleanPoints(raw);
  if (p.length === 0) return '';
  if (p.length === 1) return `M${p[0].x},${p[0].y}`;
  let d = `M${p[0].x},${p[0].y}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [a, b, c] = [p[i - 1], p[i], p[i + 1]];
    const lenA = Math.hypot(b.x - a.x, b.y - a.y);
    const lenB = Math.hypot(c.x - b.x, c.y - b.y);
    const bend = Math.min(r, lenA / 2, lenB / 2);
    if (bend < 0.25) {
      d += ` L${b.x},${b.y}`;
      continue;
    }
    const sx = b.x + ((a.x - b.x) / lenA) * bend;
    const sy = b.y + ((a.y - b.y) / lenA) * bend;
    const ex = b.x + ((c.x - b.x) / lenB) * bend;
    const ey = b.y + ((c.y - b.y) / lenB) * bend;
    d += ` L${sx},${sy} Q${b.x},${b.y} ${ex},${ey}`;
  }
  const z = p.at(-1)!;
  return `${d} L${z.x},${z.y}`;
}

/** Open chevron arrowhead matching the UAM reference geometry, inset cleanly so the cap meets the node border. */
export function chevronHead(tip: Pt, from: Pt): string {
  const len = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (len < 0.01) return '';
  const ux = (tip.x - from.x) / len;
  const uy = (tip.y - from.y) / len;
  // Pull tip back 0.75px along incoming vector so stroke-linecap stays flush with node edge.
  const tx = tip.x - ux * 0.75;
  const ty = tip.y - uy * 0.75;
  const bx = tx - ux * 5.2;
  const by = ty - uy * 5.2;
  return `M${bx - uy * 3.8},${by + ux * 3.8} L${tx},${ty} L${bx + uy * 3.8},${by - ux * 3.8}`;
}

/** A point just outside a handle on `side`, so an arrow head at the handle points into the node. */
function behind(at: Pt, side: Position): Pt {
  const [dx, dy] = {
    [Position.Top]: [0, -10],
    [Position.Bottom]: [0, 10],
    [Position.Left]: [-10, 0],
    [Position.Right]: [10, 0],
  }[side];
  return { x: at.x + dx, y: at.y + dy };
}

const ElkEdge = memo(function ElkEdge({
  id,
  data,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
}: EdgeProps<Edge<FlowEdgeData>>) {
  const { points, label, labelPos, dashed, thick, head, routeState, hasRouteState, hot, free } = data!;
  const clean = useMemo(() => cleanPoints(points), [points]);
  if (!free && clean.length < 2) return null;

  const isIncident = !!hot && (hot === source || hot === target);
  // Explicit route states stay authoritative; selection highlights/dims ordinary edges without masking failed/inactive routes.
  const selectionClass = routeState ? '' : !hot ? '' : isIncident ? ' is-hot' : hasRouteState ? '' : ' is-dim';
  const routeClass = routeState ? ` is-route-${routeState}` : '';

  // ELK's route holds until an end is dragged; then the edge steps between the handles.
  const [d, labelX, labelY] = free
    ? getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 6 })
    : [roundedPath(clean, 6), labelPos?.x, labelPos?.y];
  const [start, end] = free
    ? [
        { x: sourceX, y: sourceY },
        { x: targetX, y: targetY },
      ]
    : [clean[0], clean.at(-1)!];
  const [afterStart, beforeEnd] = free
    ? [behind(start, sourcePosition), behind(end, targetPosition)]
    : [clean[1], clean.at(-2)!];
  const endHead = head !== 'none' ? chevronHead(end, beforeEnd) : '';
  const startHead = head === 'both' ? chevronHead(start, afterStart) : '';

  return (
    <>
      <g
        data-edge-id={id}
        data-route={routeState}
        className={`flow-edge${dashed ? ' is-dashed' : ''}${thick ? ' is-thick' : ''}${routeClass}${selectionClass}`}
      >
        <path id={id} d={d} className="flow-edge-line" />
        {endHead && <path d={endHead} className="flow-edge-head" />}
        {startHead && <path d={startHead} className="flow-edge-head" />}
      </g>
      {label && labelX !== undefined && labelY !== undefined && (
        <EdgeLabelRenderer>
          <div
            data-edge-label={id}
            className={`flow-edge-label nodrag nopan${routeClass}${selectionClass}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const nodeTypes = { box: Box, decision: Decision, group: Group };
const edgeTypes = { elk: ElkEdge };

function useFinePointer(): boolean {
  const [fine, setFine] = useState(() => globalThis.matchMedia?.('(pointer: fine)').matches ?? true);
  useEffect(() => {
    const mq = globalThis.matchMedia?.('(pointer: fine)');
    if (!mq) return;
    const onChange = () => setFine(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return fine;
}
/** `id` and every node inside it, when it is a group. */
function withInside(nodes: Node[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const n of nodes) if (n.parentId === out[i]) out.push(n.id);
  return out;
}

interface FlowInnerProps {
  layout: FlowLayout;
  height: number;
  variant: FlowVariant;
  interactive: boolean;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onUserAdjust: (adjusted: boolean) => void;
  onResetLayout: () => void;
}

function Flow({
  layout,
  height,
  variant,
  interactive,
  selectedId,
  onSelect,
  onUserAdjust,
  onResetLayout,
}: Readonly<FlowInnerProps>) {
  const scheme = useScheme();
  const controlled = selectedId !== undefined;
  const fitOptions = variant === 'inline' ? INLINE_FIT : FIT;

  // Selection and drags change the nodes (no connect); React Flow applies them through this state.
  const [nodes, setNodes, onNodesChange] = useNodesState(layout.nodes);
  const [prevLayout, setPrevLayout] = useState(layout);
  const [localHot, setLocalHot] = useState<string | null>(null);
  const [dragged, setDragged] = useState<ReadonlySet<string>>(new Set());
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  const lastReportedRef = useRef<string | null>(null);

  // Sync nodes when ELK re-lays out (e.g. graph/source/state update or responsive direction switch).
  if (prevLayout !== layout) {
    setPrevLayout(layout);
    setDragged(new Set());
    if (controlled) {
      setNodes(layout.nodes);
    } else {
      const prevSelected = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
      setNodes(
        layout.nodes.map((n) => (n.selectable !== false && prevSelected.has(n.id) ? { ...n, selected: true } : n)),
      );
    }
  }

  // Derive moved nodes from both drag-start tracking and position deltas so single drags, multi-node drags and keyboard arrow moves all stay synced.
  const moved = useMemo(() => {
    const origin = new Map(layout.nodes.map((n) => [n.id, n.position]));
    const out = new Set<string>(dragged);
    for (const n of nodes) {
      const base = origin.get(n.id);
      if (base && (Math.abs(n.position.x - base.x) > 0.5 || Math.abs(n.position.y - base.y) > 0.5)) {
        for (const id of withInside(layout.nodes, n.id)) out.add(id);
      }
    }
    return out;
  }, [layout.nodes, nodes, dragged]);

  useEffect(() => {
    if (moved.size > 0) onUserAdjust(true);
  }, [moved.size, onUserAdjust]);

  const selectableIds = useMemo(
    () => new Set(layout.nodes.filter((n) => n.type !== 'group' && n.selectable !== false).map((n) => n.id)),
    [layout.nodes],
  );
  const selectableIdsRef = useRef(selectableIds);
  useEffect(() => {
    selectableIdsRef.current = selectableIds;
  }, [selectableIds]);

  // Missing or non-selectable controlled IDs clear selection cleanly.
  const activeId = controlled
    ? selectedId != null && selectableIds.has(selectedId)
      ? selectedId
      : null
    : localHot != null && selectableIds.has(localHot)
      ? localHot
      : null;

  const displayNodes = useMemo(
    () =>
      controlled
        ? nodes.map((n) => {
            const want = n.type !== 'group' && n.selectable !== false && n.id === activeId;
            return n.selected === want ? n : { ...n, selected: want };
          })
        : nodes,
    [controlled, nodes, activeId],
  );

  const edges = useMemo(
    () =>
      layout.edges.map((e) => ({
        ...e,
        data: { ...e.data!, hot: activeId, free: moved.has(e.source) || moved.has(e.target) },
      })),
    [layout.edges, activeId, moved],
  );

  // A drag moves a node or pans with a mouse; on touch it scrolls the conversation, as over any other block.
  const fine = useFinePointer();
  const allowDragPan = interactive && fine;

  // When the card changes width (a window resize, a phone turned), the chart fits it again, unless the owner panned or zoomed.
  const pane = useRef<HTMLDivElement>(null);
  const flow = useRef<Pick<ReactFlowInstance, 'fitView'> | null>(null);
  const viewed = useRef(false);
  const movedSizeRef = useRef(moved.size);
  useEffect(() => {
    movedSizeRef.current = moved.size;
  }, [moved.size]);

  useEffect(() => {
    if (viewed.current || movedSizeRef.current > 0) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (!viewed.current && movedSizeRef.current === 0) void flow.current?.fitView(fitOptions);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [layout, height, fitOptions]);

  useEffect(() => {
    const element = pane.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let width = element.clientWidth;
    let paneHeight = element.clientHeight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width && element.clientHeight === paneHeight) return;
      width = element.clientWidth;
      paneHeight = element.clientHeight;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!viewed.current && movedSizeRef.current === 0) void flow.current?.fitView(fitOptions);
      }, 100);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [fitOptions]);

  const handleSelectionChange = useCallback(
    ({ nodes: selected }: { nodes: Node[] }) => {
      if (controlled) return;
      const id = selected[0]?.id ?? null;
      setLocalHot(id);
      if (id && selectableIdsRef.current.has(id)) {
        if (lastReportedRef.current !== id) {
          lastReportedRef.current = id;
          onSelectRef.current?.(id);
        }
      } else {
        lastReportedRef.current = null;
      }
    },
    [controlled],
  );

  const selectNode = useCallback(
    (id: string) => {
      if (!selectableIds.has(id)) return;
      if (controlled) {
        onSelectRef.current?.(id);
      } else {
        setNodes((prev) => prev.map((n) => ({ ...n, selected: n.id === id })));
        setLocalHot(id);
        lastReportedRef.current = id;
        onSelectRef.current?.(id);
      }
    },
    [controlled, selectableIds, setNodes],
  );

  // Handle Enter, Space and Escape in capture phase before React Flow's own node keydown handler,
  // so Escape clears/blurs without selecting an unselected node and Enter/Space never double-fire.
  const handleKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const nodeEl = target?.closest<HTMLElement>('.react-flow__node[data-id]');
      if (event.key === 'Escape') {
        if (nodeEl) event.stopPropagation();
        if (!controlled) {
          setNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
          setLocalHot(null);
          lastReportedRef.current = null;
        }
        nodeEl?.blur();
        return;
      }
      if (!nodeEl) return;
      if (event.key === 'Enter' || event.key === ' ') {
        const id = nodeEl.dataset.id;
        if (id && selectableIds.has(id)) {
          event.preventDefault();
          event.stopPropagation();
          selectNode(id);
        }
      }
    },
    [controlled, selectableIds, selectNode, setNodes],
  );

  return (
    <ReactFlow
      ref={pane}
      onKeyDownCapture={handleKeyDownCapture}
      onInit={(instance) => {
        flow.current = instance;
      }}
      // Only a move with an event is the owner's own: the fit itself moves without one.
      onMoveStart={(event) => {
        if (event) {
          viewed.current = true;
          onUserAdjust(true);
        }
      }}
      nodes={displayNodes}
      edges={edges}
      onNodesChange={onNodesChange}
      onNodeClick={(_, node) => {
        if (controlled && selectableIds.has(node.id)) onSelectRef.current?.(node.id);
      }}
      onSelectionChange={handleSelectionChange}
      onNodeDragStart={(_, node, draggedNodes) => {
        onUserAdjust(true);
        const ids = [node, ...(draggedNodes ?? [])].flatMap((n) => withInside(layout.nodes, n.id));
        setDragged((prev) => (ids.every((id) => prev.has(id)) ? prev : new Set([...prev, ...ids])));
      }}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      forceColorMode={scheme}
      nodesDraggable={allowDragPan}
      nodesConnectable={false}
      edgesFocusable={false}
      panOnDrag={allowDragPan}
      zoomOnPinch={allowDragPan}
      zoomOnScroll={false}
      zoomOnDoubleClick={false}
      preventScrolling={false}
      // Space is the page's: React Flow would take it on the whole document to pan, and the conversation would not page.
      panActivationKeyCode={null}
      deleteKeyCode={null}
      fitView
      fitViewOptions={fitOptions}
      minZoom={0.1}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
    >
      {variant === 'flow' && <Background variant={BackgroundVariant.Dots} gap={16} size={0.9} className="flow-dots" />}
      {interactive && (
        <Controls
          showInteractive={false}
          position="top-right"
          orientation="horizontal"
          className="flow-controls"
          onZoomIn={() => {
            viewed.current = true;
            onUserAdjust(true);
          }}
          onZoomOut={() => {
            viewed.current = true;
            onUserAdjust(true);
          }}
          onFitView={() => {
            viewed.current = false;
            if (moved.size === 0) onUserAdjust(false);
          }}
        >
          {moved.size > 0 && (
            <ControlButton
              title="Reset layout"
              aria-label="Reset layout"
              onClick={() => {
                viewed.current = false;
                onUserAdjust(false);
                setDragged(new Set());
                setNodes(layout.nodes);
                onResetLayout();
                requestAnimationFrame(() => void flow.current?.fitView(fitOptions));
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </ControlButton>
          )}
        </Controls>
      )}
    </ReactFlow>
  );
}

async function layoutForWidth(
  graph: FlowGraph,
  width: number,
  variant: FlowVariant,
  detailed: boolean,
  nodeStates?: Readonly<Record<string, FlowNodeState>>,
  edgeStates?: Readonly<Record<string, FlowEdgeState>>,
): Promise<{ layout: FlowLayout; height: number }> {
  const maxH = variant === 'inline' ? INLINE_MAX_HEIGHT : MAX_HEIGHT;
  const pad = variant === 'inline' ? INLINE_PAD : PAD;
  const opts = { variant, detailed, nodeStates, edgeStates };
  let layout = await layoutFlow(graph, graph.direction, opts);
  // A wide chart is often tall the other way, and the card can grow to maxH.
  if (fitScale(layout, width, maxH, pad) < READABLE) {
    const other = await layoutFlow(graph, graph.direction === 'LR' ? 'TB' : 'LR', opts);
    if (fitScale(other, width, maxH, pad) > fitScale(layout, width, maxH, pad)) layout = other;
  }
  return { layout, height: cardHeight(layout, width, variant) };
}

/** How tall the card draws `source` at `width`, found without drawing it; undefined for one this view cannot read itself. */
export async function flowHeight(source: string, width: number, variant: FlowVariant): Promise<number | undefined> {
  const graph = flowGraph(source);
  if (!graph || graph === 'too-big') return undefined;
  return (await layoutForWidth(graph, width, variant, false)).height;
}

/**
 * The diagram in `source` or structured `graph`, laid out for the card: a chart that would shrink
 * too far to read is laid out in the other direction when that draws it larger. A Mermaid source
 * Pele cannot read is converted by `convert` when given (in a Thread), else reported. `onUnavailable`
 * says why the view cannot draw it, so the card shows the Mermaid view.
 */
export function FlowDiagram({
  source,
  graph: directGraph,
  onUnavailable,
  reserve,
  onHeight,
  convert,
  variant = 'flow',
  interactive = variant !== 'inline',
  ariaLabel = 'Diagram',
  selectedId,
  onSelect,
  nodeStates,
  edgeStates,
}: Readonly<FlowDiagramProps>) {
  const read = useMemo(() => (directGraph ? directGraph : source ? flowGraph(source) : null), [directGraph, source]);
  const box = useRef<HTMLDivElement>(null);
  const [laid, setLaid] = useState<{ layout: FlowLayout; height: number; graph: FlowGraph; width: number } | null>(
    null,
  );
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const userAdjusted = useRef(false);
  const setUserAdjusted = useCallback((adjusted: boolean) => {
    userAdjusted.current = adjusted;
  }, []);

  // A direct graph or Pele-readable source never waits on, or reruns for, model conversion.
  const fallback = !directGraph && read === null ? convert : undefined;
  const detailed = !directGraph && read === null;
  const converting = !!fallback && !laid && !layoutError;
  const minHeight = reserve ?? (variant === 'inline' ? INLINE_MIN_HEIGHT : MIN_HEIGHT);
  const height = laid?.height;
  useEffect(() => {
    if (height) onHeight?.(height);
  }, [height, onHeight]);

  useEffect(() => {
    if (read === 'too-big' || (read === null && !fallback)) {
      onUnavailable?.(read ?? 'unreadable');
      return;
    }
    const width = box.current?.clientWidth || 640;
    let on = true;
    (async () => {
      const resolved = read ?? (await fallback!());
      const next = await layoutForWidth(resolved, width, variant, detailed, nodeStates, edgeStates);
      if (on) {
        setLayoutError(null);
        setLaid({ ...next, graph: resolved, width });
      }
    })().catch((err: unknown) => {
      if (!on) return;
      const reason = err instanceof Error ? err.message : 'Diagram layout failed';
      setLaid(null);
      setLayoutError(reason);
      onUnavailable?.(
        read === null ? { error: err instanceof Error ? err.message : 'Conversion failed' } : 'unreadable',
      );
    });
    return () => {
      on = false;
    };
  }, [read, fallback, onUnavailable, variant, detailed, nodeStates, edgeStates]);

  // Single-finger touch swipes always scroll the conversation instead of letting d3-zoom/d3-drag
  // intercept touchstart on touchscreens or desktop touch emulation; taps still fire click to select.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 1) event.stopPropagation();
    };
    element.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    return () => element.removeEventListener('touchstart', onTouchStart, { capture: true });
  }, []);

  // Adapt layout direction and card height when container width changes (desktop <-> phone or 200% zoom)
  // unless the user manually dragged, panned or zoomed.
  useEffect(() => {
    const element = box.current;
    if (!element || !laid || typeof ResizeObserver === 'undefined') return;
    let lastWidth = laid.width;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const observer = new ResizeObserver(() => {
      const nextWidth = element.clientWidth;
      if (!nextWidth || Math.abs(nextWidth - lastWidth) < 12) return;
      lastWidth = nextWidth;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!active || userAdjusted.current) return;
        const maxH = variant === 'inline' ? INLINE_MAX_HEIGHT : MAX_HEIGHT;
        const pad = variant === 'inline' ? INLINE_PAD : PAD;
        const currentScale = fitScale(laid.layout, nextWidth, maxH, pad);
        const needsDirectionCheck = currentScale < READABLE || laid.layout.direction !== laid.graph.direction;
        if (!needsDirectionCheck) {
          const nextHeight = cardHeight(laid.layout, nextWidth, variant);
          setLaid((cur) => (cur ? { ...cur, height: nextHeight, width: nextWidth } : cur));
          return;
        }
        void layoutForWidth(laid.graph, nextWidth, variant, detailed, nodeStates, edgeStates)
          .then((next) => {
            if (active && !userAdjusted.current) {
              setLaid((cur) => (cur ? { ...cur, ...next, width: nextWidth } : cur));
            }
          })
          .catch(() => {});
      }, 120);
    });
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [laid, variant, detailed, nodeStates, edgeStates]);

  const handleResetLayout = useCallback(() => {
    const element = box.current;
    if (!element || !laid) return;
    const nextWidth = element.clientWidth;
    if (!nextWidth || Math.abs(nextWidth - laid.width) < 12) return;
    void layoutForWidth(laid.graph, nextWidth, variant, detailed, nodeStates, edgeStates)
      .then((next) => {
        if (!userAdjusted.current) {
          setLaid((cur) => (cur ? { ...cur, ...next, width: nextWidth } : cur));
        }
      })
      .catch(() => {});
  }, [laid, variant, detailed, nodeStates, edgeStates]);

  const className = ['flow-diagram', variant === 'inline' ? 'is-inline' : 'is-flow', detailed ? 'flow-details' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={box}
      role="figure"
      aria-label={ariaLabel}
      aria-busy={!laid && !layoutError}
      data-variant={variant}
      className={className}
      style={{ height: height ?? minHeight }}
    >
      {laid && (
        <Flow
          layout={laid.layout}
          height={laid.height}
          variant={variant}
          interactive={interactive}
          selectedId={selectedId}
          onSelect={onSelect}
          onUserAdjust={setUserAdjusted}
          onResetLayout={handleResetLayout}
        />
      )}
      {!laid && layoutError && (
        <p role="status" className="flex h-full items-center justify-center px-3 text-caption text-muted">
          Diagram unavailable: {layoutError}
        </p>
      )}
      {/* Until the layout is in, the card shows a spinner, and says so while the Utility model converts. */}
      {!laid && !layoutError && (
        <p className="flex h-full items-center justify-center gap-2 text-caption text-muted">
          <Spinner className="border-muted" />
          {converting && 'Converting with the Utility model…'}
        </p>
      )}
    </div>
  );
}

export default FlowDiagram;
