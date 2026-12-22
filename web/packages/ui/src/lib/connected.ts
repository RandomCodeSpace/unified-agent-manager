import type { FlowGraph, FlowNodeState, FlowEdgeState } from './flowGraph.ts';

/**
 * A connected result: the records of one `uam_surface` List the agent opted in with
 * `data_model.uam_view`, read once per surface version. Nothing here guesses: a record's identity is its
 * `id`, its status is the word it carries, a route's state is the `route` it names, and the run total is
 * the one given or the span of fully timed rows. Data that does not hold together keeps the authored list.
 */

/** A status word as the record gives it, folded to the few the views tell apart. */
export type RecordStatus = 'passed' | 'failed' | 'skipped' | 'running' | 'pending' | 'canceled';
/** A route's state, only when the record names it. */
export type RouteState = FlowEdgeState;
export type ExplicitView = 'inline' | 'timeline' | 'flow' | 'table';

export interface ConnectedRecord {
  id: string;
  label: string;
  /** The folded status; absent for no status or a word the views do not know (`statusText` keeps it). */
  status?: RecordStatus;
  /** The status as written. */
  statusText?: string;
  /** Known values only, in the source's unit, as given. */
  start?: number;
  end?: number;
  duration?: number;
  /** A row of the tables: it has a status or a timing. A record with neither is a route-only node. */
  row: boolean;
}

export interface ConnectedEdge {
  /** Collision-safe: the encoded ends joined by `>`, which encoding never leaves in an end. */
  id: string;
  from: string;
  to: string;
  label?: string;
  route?: RouteState;
}

export interface ConnectedData {
  /** The List component the records fill. */
  listId: string;
  unit: 's' | 'ms';
  /** Every record, in source order. */
  records: ConnectedRecord[];
  /** The table rows, in source order. */
  rows: ConnectedRecord[];
  edges: ConnectedEdge[];
  /** The run total: given, or the span from the earliest start to the latest end of fully timed rows. */
  total?: number;
  /** Where the timeline's 0 is: the earliest known start. */
  origin: number;
  /** The format the agent says the owner asked for. */
  view?: ExplicitView;
  /** Inline: at least two rows and a known duration. */
  measured: boolean;
  /** Timeline: every row that ran is timed, and at least two are. */
  timed: boolean;
  /** Flow: a resolved dependency, no cycle, at most GRAPH_MAX nodes. */
  graph: boolean;
}

export const MIN_RECORDS = 2;
export const MAX_RECORDS = 60;
export const GRAPH_MAX = 24;
const MAX_ID = 128;

/** Display components a connected list may replace; anything else (a control, a nested list) keeps the authored one. */
const READ_ONLY = new Set(['Text', 'Icon', 'Status', 'Progress', 'Row', 'Column', 'Card', 'Divider']);
const FIELD_KEYS = ['id', 'label', 'status', 'start', 'end', 'duration', 'needs'] as const;
type FieldKey = (typeof FIELD_KEYS)[number];
type Fields = Record<FieldKey, string>;

const STATUS: Record<string, RecordStatus> = {
  passed: 'passed',
  success: 'passed',
  succeeded: 'passed',
  failed: 'failed',
  failure: 'failed',
  error: 'failed',
  skipped: 'skipped',
  running: 'running',
  in_progress: 'running',
  pending: 'pending',
  queued: 'pending',
  waiting: 'pending',
  created: 'pending',
  scheduled: 'pending',
  manual: 'pending',
  canceled: 'canceled',
  cancelled: 'canceled',
};
const ROUTES = new Set<RouteState>(['taken', 'inactive', 'failed']);
const VIEWS = new Set<ExplicitView>(['inline', 'timeline', 'flow', 'table']);
/** Rows that did not run may have no timing. */
const UNRUN = new Set<RecordStatus | undefined>(['skipped', 'pending', 'canceled']);

type Obj = Record<string, unknown>;
const object = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

interface Component {
  id: string;
  component: string;
  [prop: string]: unknown;
}

function pointer(model: unknown, path: string): unknown {
  if (!path.startsWith('/')) return undefined;
  if (path === '/') return model;
  let at = model;
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined;
    at = (at as Obj)[key];
  }
  return at;
}

export const edgeId = (from: string, to: string) => `${encodeURIComponent(from)}>${encodeURIComponent(to)}`;

/** A finite number at least 0, null for unknown, or `false` for a value that is neither. */
function measure(v: unknown): number | null | false {
  if (v === undefined || v === null) return null;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : false;
}

/** Equal up to float noise in the source's own scale. */
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Every `@path` a component's props read, with the component and prop that read it. */
function bindings(value: unknown, out: string[], depth = 0): string[] {
  if (depth > 8 || value === null || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    for (const v of value) bindings(v, out, depth + 1);
    return out;
  }
  const o = value as Obj;
  if (typeof o['@path'] === 'string') out.push(o['@path']);
  else if ('@call' in o) out.push('\u0000call');
  else for (const v of Object.values(o)) bindings(v, out, depth + 1);
  return out;
}

/**
 * Whether the template under `rootId` only shows what a connected view shows: display components, and
 * relative bindings to the mapped fields. A Status's `tone` is presentational and may read any field.
 */
function readOnlyTemplate(byId: Map<string, Component>, rootId: string, fields: Fields): boolean {
  const allowed = new Set(Object.values(fields));
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    if (depth > 12 || seen.has(id)) return false;
    seen.add(id);
    const c = byId.get(id);
    if (!c || !READ_ONLY.has(c.component)) return false;
    for (const [prop, value] of Object.entries(c)) {
      if (prop === 'id' || prop === 'component' || prop === 'weight') continue;
      if (prop === 'children' || prop === 'child') {
        const kids = typeof value === 'string' ? [value] : value;
        // A template inside the template is a nested list.
        if (!Array.isArray(kids) || !kids.every((k) => typeof k === 'string')) return false;
        if (!kids.every((k) => visit(k, depth + 1))) return false;
        continue;
      }
      // Literal notes cannot be recovered from the records. Keep those rows in their original form.
      if ((prop === 'text' || prop === 'label') && typeof value === 'string' && value.trim()) return false;
      for (const path of bindings(value, [])) {
        if (path.startsWith('/') || path === '' || path === '.' || path.startsWith('\u0000')) return false;
        if (c.component === 'Status' && prop === 'tone') continue;
        const first = path.replace(/^\.\//, '').split('/')[0].replaceAll('~1', '/').replaceAll('~0', '~');
        if (!allowed.has(first)) return false;
      }
    }
    return true;
  };
  return visit(rootId, 0);
}

function fieldsOf(spec: unknown): Fields | null {
  const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, k])) as Fields;
  if (spec === undefined) return fields;
  const o = object(spec);
  if (!o) return null;
  for (const [key, value] of Object.entries(o)) {
    if (!(FIELD_KEYS as readonly string[]).includes(key) || typeof value !== 'string' || !value) return null;
    fields[key as FieldKey] = value;
  }
  return new Set(Object.values(fields)).size === FIELD_KEYS.length ? fields : null;
}

/** The dependency graph has no cycle (Kahn's algorithm over the resolved edges). */
function acyclic(ids: string[], edges: ConnectedEdge[]): boolean {
  const incoming = new Map(ids.map((id) => [id, 0]));
  const out = new Map<string, string[]>();
  for (const e of edges) {
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
    out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  }
  const ready = ids.filter((id) => incoming.get(id) === 0);
  let done = 0;
  while (ready.length) {
    const id = ready.pop()!;
    done++;
    for (const to of out.get(id) ?? []) {
      const n = incoming.get(to)! - 1;
      incoming.set(to, n);
      if (n === 0) ready.push(to);
    }
  }
  return done === ids.length;
}

/** A record's known start and end, when it has both (an end may come from start + duration). */
export function span(r: ConnectedRecord): { start: number; end: number } | null {
  if (r.start === undefined) return null;
  const end = r.end ?? (r.duration === undefined ? undefined : r.start + r.duration);
  return end === undefined ? null : { start: r.start, end };
}

/** A row's duration when known and it ran: given, or end − start. A skipped row has none, never 0. */
export function durationOf(r: ConnectedRecord): number | undefined {
  if (r.status === 'skipped') return undefined;
  if (r.duration !== undefined) return r.duration;
  return r.start !== undefined && r.end !== undefined ? r.end - r.start : undefined;
}

/**
 * The connected data of one opted-in List, or null when anything does not hold: the authored list then
 * renders as drawn. `model` is the surface's data model.
 */
export function readConnected(components: readonly Component[], model: unknown): ConnectedData | null {
  const view = object(object(model)?.uam_view);
  if (!view || typeof view.list !== 'string') return null;
  const byId = new Map(components.map((c) => [c.id, c]));
  const list = byId.get(view.list);
  const template = object(list?.children);
  if (!list || list.component !== 'List' || list.direction === 'horizontal' || !template) return null;
  const { componentId, path } = template;
  if (typeof componentId !== 'string' || typeof path !== 'string' || !path.startsWith('/')) return null;
  const fields = fieldsOf(view.fields);
  if (!fields || !readOnlyTemplate(byId, componentId, fields)) return null;
  const unit = view.unit === undefined ? 's' : view.unit;
  if (unit !== 's' && unit !== 'ms') return null;
  const items = pointer(model, path);
  if (!Array.isArray(items) || items.length < MIN_RECORDS || items.length > MAX_RECORDS) return null;

  const records: ConnectedRecord[] = [];
  const needs: { to: string; raw: unknown }[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    const o = object(item);
    if (!o) return null;
    const id = o[fields.id];
    const label = o[fields.label];
    if (typeof id !== 'string' || !id || id.length > MAX_ID || ids.has(id)) return null;
    if (typeof label !== 'string' || !label.trim()) return null;
    ids.add(id);
    const rawStatus = o[fields.status];
    if (rawStatus !== undefined && rawStatus !== null && typeof rawStatus !== 'string') return null;
    const statusText = typeof rawStatus === 'string' && rawStatus.trim() ? rawStatus.trim() : undefined;
    const start = measure(o[fields.start]);
    const end = measure(o[fields.end]);
    const duration = measure(o[fields.duration]);
    if (start === false || end === false || duration === false) return null;
    if (start !== null && end !== null && end < start) return null;
    if (start !== null && end !== null && duration !== null && !same(end - start, duration)) return null;
    const record: ConnectedRecord = {
      id,
      label,
      status:
        statusText && Object.hasOwn(STATUS, statusText.toLowerCase()) ? STATUS[statusText.toLowerCase()] : undefined,
      statusText,
      row: false,
    };
    if (start !== null) record.start = start;
    if (end !== null) record.end = end;
    if (duration !== null) record.duration = duration;
    record.row = !!statusText || start !== null || end !== null || duration !== null;
    records.push(record);
    const n = o[fields.needs];
    if (n !== undefined && n !== null) needs.push({ to: id, raw: n });
  }

  const edges: ConnectedEdge[] = [];
  const edgeIds = new Set<string>();
  for (const { to, raw } of needs) {
    if (!Array.isArray(raw)) return null;
    for (const entry of raw) {
      const o = object(entry);
      const from = typeof entry === 'string' ? entry : o?.id;
      if (typeof from !== 'string' || !ids.has(from) || from === to) return null;
      const label = o?.label;
      const route = o?.route;
      if (label !== undefined && label !== null && typeof label !== 'string') return null;
      if (route !== undefined && route !== null && !ROUTES.has(route as RouteState)) return null;
      const id = edgeId(from, to);
      if (edgeIds.has(id)) return null;
      edgeIds.add(id);
      const edge: ConnectedEdge = { id, from, to };
      if (typeof label === 'string' && label.trim()) edge.label = label.trim();
      if (typeof route === 'string') edge.route = route as RouteState;
      edges.push(edge);
    }
  }
  if (!acyclic([...ids], edges)) return null;

  const rows = records.filter((r) => r.row);
  const spans = rows.map(span);
  const ran = rows.filter((r) => !UNRUN.has(r.status) || durationOf(r) !== undefined);
  const timedRows = rows.filter((_, i) => spans[i] && rows[i].status !== 'skipped');
  const timed = rows.length >= MIN_RECORDS && timedRows.length >= MIN_RECORDS && ran.every((r) => span(r) !== null);
  const origin = timed ? Math.min(...timedRows.map((r) => r.start!)) : 0;
  const reach = timed ? Math.max(...timedRows.map((r) => span(r)!.end)) - origin : undefined;

  let total: number | undefined;
  const given = object(view.total)?.['@path'];
  const rawTotal = typeof given === 'string' ? pointer(model, given) : view.total;
  if (rawTotal !== undefined) {
    const t = measure(rawTotal);
    if (t === false) return null;
    if (t !== null) total = t;
  }
  const longest = Math.max(0, ...rows.map((r) => durationOf(r) ?? 0));
  // A given total shorter than what it holds does not hold together.
  if (total !== undefined && (total < longest || (reach !== undefined && !same(total, reach) && total < reach)))
    return null;
  if (total === undefined && reach !== undefined && rows.every((r) => r.status === 'skipped' || span(r))) total = reach;

  const explicit = typeof view.view === 'string' && VIEWS.has(view.view as ExplicitView) ? view.view : undefined;
  return {
    listId: view.list,
    unit,
    records,
    rows,
    edges,
    total,
    origin,
    view: explicit as ExplicitView | undefined,
    measured: rows.length >= MIN_RECORDS && rows.some((r) => durationOf(r) !== undefined),
    timed: timed && total !== undefined,
    graph: edges.length > 0 && records.length <= GRAPH_MAX,
  };
}

/** `readConnected` for a surface: its one opted-in List (keyed by id), or an empty map. */
export function connectedLists(components: readonly Component[], model: unknown): ReadonlyMap<string, ConnectedData> {
  const data = readConnected(components, model);
  return data ? new Map([[data.listId, data]]) : new Map();
}

/* ---------- display ---------- */

const NUMBER = new Intl.NumberFormat('en', { maximumFractionDigits: 20, useGrouping: false });

/** A value exactly as given, with its unit: `64 s`, `8.25 s`, `350 ms`. */
export const amount = (n: number, unit: string) => `${NUMBER.format(n)} ${unit}`;

/** A whole-second offset as a clock (`1:41`); any other value as an amount. */
export function clock(n: number, unit: string): string {
  if (unit !== 's' || !Number.isInteger(n)) return amount(n, unit);
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = String(n % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** A share of the total, one decimal (`56.6%`); null without a positive total. */
export function share(n: number | undefined, total: number | undefined): string | null {
  if (n === undefined || total === undefined || total <= 0) return null;
  return `${((100 * n) / total).toFixed(1)}%`;
}

export const STATUS_WORD: Record<RecordStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  running: 'Running',
  pending: 'Pending',
  canceled: 'Canceled',
};

/** The status as words: the folded word, or the record's own when the views do not know it. */
export const statusWord = (r: ConnectedRecord) => (r.status ? STATUS_WORD[r.status] : (r.statusText ?? ''));

export const ROUTE_WORD: Record<RouteState, string> = { taken: 'Taken', inactive: 'Not taken', failed: 'Failed' };

/** One text line per route, for the text alternative: `Test → Publish, when Pass: Not taken`. */
export function routeLines(data: ConnectedData): { id: string; text: string; route?: RouteState }[] {
  const name = new Map(data.records.map((r) => [r.id, r.label]));
  return data.edges.map((e) => ({
    id: e.id,
    route: e.route,
    text: `${name.get(e.from)} → ${name.get(e.to)}${e.label ? `, when ${e.label}` : ''}${e.route ? `: ${ROUTE_WORD[e.route]}` : ''}`,
  }));
}

/* ---------- adapters ---------- */

/**
 * The records as a FlowGraph with explicit states only: a node's state is its own status, an edge's
 * state its own `route`. A route-only node (no row) cannot be selected.
 */
export function toFlowGraph(data: ConnectedData, direction: 'LR' | 'TB' = 'LR') {
  const nodeStates: Record<string, FlowNodeState> = Object.fromEntries(
    data.records.flatMap((r) => (r.status && r.status !== 'canceled' ? [[r.id, r.status]] : [])),
  );
  const edgeStates: Record<string, RouteState> = Object.fromEntries(
    data.edges.flatMap((e) => (e.route ? [[e.id, e.route]] : [])),
  );
  const graph: FlowGraph = {
    direction,
    groups: [],
    nodes: data.records.map((r) => ({
      id: r.id,
      label: r.label,
      // The kind is the shape only; no shape is read as a status, and a route-only node is a plain step.
      kind: 'step',
      selectable: r.row,
    })),
    edges: data.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      label: e.label,
      // The line style is the author's; route state reaches the view through `edgeStates`.
      dashed: false,
      thick: false,
      head: 'end',
    })),
  };
  return { graph, nodeStates, edgeStates };
}
