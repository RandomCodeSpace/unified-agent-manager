// A connected result: one opted-in list of records shown as Inline, Timeline or Flow,
// chosen locally (lib/presentation.ts), with one selection shared by its rows, bars, segments and graph
// nodes (lib/selection.ts). Everything here is display: no request, no model call, no action.
// The authored list stays one switch away ("List") and is the fallback if drawing fails.

import './ConnectedResult.css';
import {
  ArrowRight,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  Clock3,
  LoaderCircle,
} from 'lucide-react';
import { Suspense, lazy, useContext, useMemo, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import {
  amount,
  clock,
  durationOf,
  ROUTE_WORD,
  routeLines,
  share,
  span,
  statusWord,
  type ConnectedData,
  type ConnectedRecord,
} from '../lib/connected';
import {
  choosePresentation,
  VIEW_LABEL,
  VIEW_ORDER,
  type PresentationAsk,
  type ShownView,
  type ViewKind,
} from '../lib/presentation';
import { PresentationAskContext } from '../lib/presentationAsk';
import { useResultSelection, type SortKey } from '../lib/selection';
import { VisualBoundary } from './VisualBoundary';
import { Segmented } from './ui/segmented';

const ConnectedFlow = lazy(() => import('./ConnectedFlow').then((m) => ({ default: m.ConnectedFlow })));

type Select = (id: string) => void;
interface Shared {
  data: ConnectedData;
  selectedId: string | null;
  onSelect: Select;
}

const pct = (n: number, of: number) => `${of > 0 ? Math.min(100, Math.max(0, (100 * n) / of)) : 0}%`;

/* ---------- status ---------- */

const MARKS = {
  passed: CircleCheck,
  failed: CircleX,
  skipped: CircleMinus,
  running: LoaderCircle,
  pending: CircleDashed,
  canceled: CircleSlash,
} as const;

/** A status as a shape of its own (never colour alone); its word is said once in the row. */
function StatusMark({ r }: Readonly<{ r: ConnectedRecord }>) {
  const Icon = r.status ? MARKS[r.status] : Circle;
  return <Icon aria-hidden="true" className="cr-mark" data-status={r.status ?? 'other'} strokeWidth={1.8} />;
}

/** The words a row button says: its label, status, range and duration. */
function rowLabel(data: ConnectedData, r: ConnectedRecord): string {
  const parts = [r.label];
  const word = statusWord(r);
  if (word) parts.push(word);
  const s = span(r);
  if (s && r.status !== 'skipped')
    parts.push(`${clock(s.start - data.origin, data.unit)} to ${clock(s.end - data.origin, data.unit)}`);
  const d = durationOf(r);
  if (d !== undefined) parts.push(amount(d, data.unit));
  return parts.join(', ');
}

/** The row header: one button that selects the row; arrows move between a table's rows. */
function RowButton({
  data,
  r,
  selected,
  tabbable,
  onSelect,
}: Readonly<{
  data: ConnectedData;
  r: ConnectedRecord;
  selected: boolean;
  tabbable: boolean;
  onSelect: Select;
}>) {
  const word = statusWord(r);
  // A row without numbers says its status in its cells; one with numbers says it here, once.
  const says = word && r.status !== 'passed' && durationOf(r) !== undefined;
  return (
    <button
      type="button"
      className="cr-row-button"
      data-row-button=""
      aria-pressed={selected}
      aria-label={rowLabel(data, r)}
      title={r.label}
      tabIndex={tabbable ? 0 : -1}
      onKeyDown={rove}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(r.id);
      }}
    >
      <StatusMark r={r} />
      <span className="cr-name">{r.label}</span>
      {says && <span className="cr-word">{word}</span>}
    </button>
  );
}

/** Up, Down, Home and End move focus between the row buttons of one table. */
function rove(e: KeyboardEvent<HTMLButtonElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  const body = e.currentTarget.closest('tbody');
  if (!keys.includes(e.key) || !body) return;
  const buttons = [...body.querySelectorAll<HTMLButtonElement>('[data-row-button]')];
  const at = buttons.indexOf(e.currentTarget);
  if (at < 0) return;
  e.preventDefault();
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
  buttons[next]?.focus();
}

/** The rows of a table, each selectable by its button or a press anywhere on it. */
function Rows({
  shared,
  rows,
  cells,
}: Readonly<{ shared: Shared; rows: readonly ConnectedRecord[]; cells: (r: ConnectedRecord) => ReactNode }>) {
  const { data, selectedId, onSelect } = shared;
  const focus = rows.some((r) => r.id === selectedId) ? selectedId : rows[0]?.id;
  return (
    <tbody>
      {rows.map((r) => (
        <tr
          key={r.id}
          data-record-id={r.id}
          data-status={r.status ?? 'other'}
          className={cn(r.id === selectedId && 'is-selected')}
          onClick={() => onSelect(r.id)}
        >
          <th scope="row">
            <RowButton data={data} r={r} selected={r.id === selectedId} tabbable={r.id === focus} onSelect={onSelect} />
          </th>
          {cells(r)}
        </tr>
      ))}
    </tbody>
  );
}

/* ---------- Inline ---------- */

function sorted(rows: readonly ConnectedRecord[], sort: SortKey): readonly ConnectedRecord[] {
  if (sort === 'source') return rows;
  // Longest first; rows without a duration keep their order after the rest.
  return [...rows].sort((a, b) => (durationOf(b) ?? -1) - (durationOf(a) ?? -1));
}

function InlineTable({
  shared,
  sort,
  setSort,
}: Readonly<{ shared: Shared; sort: SortKey; setSort: (s: SortKey) => void }>) {
  const { data } = shared;
  const rows = useMemo(() => sorted(data.rows, sort), [data.rows, sort]);
  const max = Math.max(0, ...data.rows.map((r) => durationOf(r) ?? 0));
  const shares = data.total !== undefined && data.total > 0;
  return (
    <table className="cr-table cr-inline" aria-label="Duration by row">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col" className="cr-extents">
            <span className="sr-only">Duration bar</span>
            <span aria-hidden="true">{amount(0, data.unit)}</span>
            <span aria-hidden="true">{amount(max, data.unit)}</span>
          </th>
          <th scope="col" className="cr-num cr-h-time" aria-sort={sort === 'duration' ? 'descending' : 'none'}>
            <button
              type="button"
              className="cr-sort"
              title={sort === 'duration' ? 'Back to the source order' : 'Longest first'}
              onClick={() => setSort(sort === 'duration' ? 'source' : 'duration')}
            >
              Duration
            </button>
          </th>
          {shares && (
            <th scope="col" className="cr-num cr-h-share">
              Share
            </th>
          )}
        </tr>
      </thead>
      <Rows
        shared={shared}
        rows={rows}
        cells={(r) => {
          const d = durationOf(r);
          return (
            <>
              <td className="cr-barcell" aria-hidden="true">
                {d !== undefined ? (
                  <span className="cr-track">
                    <span className="cr-bar" data-zero={d === 0 || undefined} style={{ width: pct(d, max) }} />
                  </span>
                ) : (
                  <span className="cr-skip">{statusWord(r)}</span>
                )}
              </td>
              <td className="cr-num cr-time">{d === undefined ? '—' : amount(d, data.unit)}</td>
              {shares && <td className="cr-num cr-share">{share(d, data.total) ?? '—'}</td>}
            </>
          );
        }}
      />
    </table>
  );
}

/* ---------- Timeline ---------- */

const STEPS_S = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 43200, 86400];

/** Axis ticks: 0, round steps, the end; `rank` says from which width a tick shows (0 always). */
export function ticks(axis: number, unit: string): { value: number; rank: number }[] {
  if (!(axis > 0)) return [{ value: 0, rank: 0 }];
  const steps = unit === 's' ? STEPS_S : Array.from({ length: 12 }, (_, k) => [1, 2, 5].map((m) => m * 10 ** k)).flat();
  const step = steps.find((s) => axis / s <= 4) ?? axis;
  const out = [{ value: 0, rank: 0 }];
  for (let i = 1, v = step; v < axis - step * 0.4; i++, v += step) out.push({ value: v, rank: i % 2 === 0 ? 1 : 2 });
  out.push({ value: axis, rank: 0 });
  return out;
}

function TimelineTable({ shared }: Readonly<{ shared: Shared }>) {
  const { data } = shared;
  const axis = data.total ?? 0;
  const marks = useMemo(() => ticks(axis, data.unit), [axis, data.unit]);
  const at = (v: number) => pct(v, axis);
  return (
    <table className="cr-table cr-timeline" aria-label="Elapsed time by row">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col" className="cr-axis">
            <span className="sr-only">Start to end</span>
            <span className="cr-plot" aria-hidden="true">
              {marks.map((t, i) => (
                <span
                  key={t.value}
                  className="cr-tick-label"
                  data-rank={t.rank}
                  data-edge={i === 0 ? 'first' : i === marks.length - 1 ? 'last' : undefined}
                  style={{ left: at(t.value) }}
                >
                  {clock(t.value, data.unit)}
                </span>
              ))}
            </span>
          </th>
          <th scope="col" className="cr-num cr-h-time">
            Duration
          </th>
        </tr>
      </thead>
      <Rows
        shared={shared}
        rows={data.rows}
        cells={(r) => {
          const s = r.status === 'skipped' ? null : span(r);
          const d = durationOf(r);
          return (
            <>
              <td className="cr-lane">
                <span className="cr-plot" aria-hidden="true">
                  {marks.map((t) => (
                    <i key={t.value} data-rank={t.rank} style={{ left: at(t.value) }} />
                  ))}
                  {s && (
                    <span
                      className="cr-bar"
                      style={{ left: at(s.start - data.origin), width: pct(s.end - s.start, axis) }}
                    />
                  )}
                </span>
                {s ? (
                  <>
                    <span className="sr-only">
                      {clock(s.start - data.origin, data.unit)} to {clock(s.end - data.origin, data.unit)}
                    </span>
                  </>
                ) : (
                  <span className="cr-skip">{statusWord(r) || 'No timing'}</span>
                )}
              </td>
              <td className="cr-num cr-time">{d === undefined ? '—' : amount(d, data.unit)}</td>
            </>
          );
        }}
      />
    </table>
  );
}

/** A record with two or more routes out of it: where the run branches. */
function branchPoints(data: ConnectedData) {
  const out = new Map<string, ConnectedData['edges']>();
  for (const e of data.edges) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const name = new Map(data.records.map((r) => [r.id, r.label]));
  return [...out.entries()]
    .filter(([, edges]) => edges.length > 1)
    .slice(0, 2)
    .map(([from, edges]) => ({ from, label: name.get(from) ?? from, edges, name }));
}

/** Under the timeline: the selected row's range and share, and each branch point's routes. */
function TimeNote({ shared }: Readonly<{ shared: Shared }>) {
  const { data, selectedId } = shared;
  const r = data.rows.find((x) => x.id === selectedId);
  const s = r && r.status !== 'skipped' ? span(r) : null;
  const of = r ? share(durationOf(r), data.total) : null;
  const branches = branchPoints(data);
  if (!r && !branches.length) return null;
  return (
    <div className="cr-note">
      {r && (
        <p className="cr-read">
          <Clock3 aria-hidden="true" />
          <b>{r.label}</b>
          {s ? (
            <span>
              {clock(s.start - data.origin, data.unit)} – {clock(s.end - data.origin, data.unit)}
            </span>
          ) : (
            <span>{statusWord(r) || 'No timing'}</span>
          )}
          {of && <span className="cr-of">{of} of total</span>}
        </p>
      )}
      {branches.map((b) => (
        <div key={b.from} className="cr-branches">
          <span className="cr-origin">{b.label}</span>
          <ul aria-label={`Routes from ${b.label}`}>
            {b.edges.map((e) => (
              <li key={e.id} data-route-state={e.route}>
                {e.label && <span className="cr-cond">{e.label}</span>}
                <ArrowRight aria-hidden="true" />
                <span>{b.name.get(e.to)}</span>
                {e.route && <span className="sr-only">, {ROUTE_WORD[e.route]}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/* ---------- Flow ---------- */

/** Timed rows that do not overlap, as one strip of the run; null when they overlap or are not timed. */
function stripRows(data: ConnectedData) {
  if (!data.timed || !data.total) return null;
  const rows = data.rows
    .filter((r) => r.status !== 'skipped')
    .map((r) => ({ r, s: span(r) }))
    .filter((x): x is { r: ConnectedRecord; s: { start: number; end: number } } => !!x.s)
    .sort((a, b) => a.s.start - b.s.start);
  for (let i = 1; i < rows.length; i++) if (rows[i].s.start < rows[i - 1].s.end) return null;
  return rows;
}

function Strip({ shared }: Readonly<{ shared: Shared }>) {
  const { data, selectedId, onSelect } = shared;
  const rows = useMemo(() => stripRows(data), [data]);
  if (!rows?.length) return null;
  const axis = data.total!;
  const chosen = data.rows.find((r) => r.id === selectedId);
  const d = chosen && durationOf(chosen);
  const of = chosen && share(d, data.total);
  return (
    <div className="cr-strip">
      <p className="cr-strip-label">
        <span>Time</span>
        {chosen && (
          <span>
            <b>{chosen.label}</b>
            {d === undefined ? ` · ${statusWord(chosen) || 'No timing'}` : ` · ${amount(d, data.unit)}`}
            {of ? ` · ${of}` : ''}
          </span>
        )}
      </p>
      <div className="cr-strip-plot" role="group" aria-label="Time by row">
        {rows.map(({ r, s }, i) => (
          <button
            key={r.id}
            type="button"
            data-record-id={r.id}
            data-alt={i % 2 === 1 || undefined}
            aria-pressed={r.id === selectedId}
            aria-label={`${r.label}, ${amount(s.end - s.start, data.unit)}`}
            title={`${r.label} · ${amount(s.end - s.start, data.unit)}`}
            style={{ left: pct(s.start - data.origin, axis), width: pct(s.end - s.start, axis) }}
            onClick={() => onSelect(r.id)}
          />
        ))}
      </div>
    </div>
  );
}

function ExactTable({ shared }: Readonly<{ shared: Shared }>) {
  const { data } = shared;
  const timed = data.timed;
  const measured = data.measured;
  const shares = measured && data.total !== undefined && data.total > 0;
  return (
    <table className="cr-table cr-exact" aria-label="Exact values by row">
      <thead>
        <tr>
          <th scope="col">Name</th>
          {timed && (
            <>
              <th scope="col" className="cr-num cr-wide cr-h-clock">
                Start
              </th>
              <th scope="col" className="cr-num cr-wide cr-h-clock">
                End
              </th>
              <th scope="col" className="cr-num cr-narrow">
                Start – end
              </th>
            </>
          )}
          {measured && (
            <th scope="col" className="cr-num cr-h-time">
              {/* One word shows at a time; the hidden one is not read either. */}
              <span className="cr-long">Duration</span>
              <span className="cr-short">Time</span>
            </th>
          )}
          {shares && (
            <th scope="col" className="cr-num cr-h-share">
              Share
            </th>
          )}
        </tr>
      </thead>
      <Rows
        shared={shared}
        rows={data.rows}
        cells={(r) => {
          const s = r.status === 'skipped' ? null : span(r);
          const d = durationOf(r);
          const range = s
            ? `${clock(s.start - data.origin, data.unit)} – ${clock(s.end - data.origin, data.unit)}`
            : statusWord(r) || '—';
          return (
            <>
              {timed &&
                (s ? (
                  <>
                    <td className="cr-num cr-wide">{clock(s.start - data.origin, data.unit)}</td>
                    <td className="cr-num cr-wide">{clock(s.end - data.origin, data.unit)}</td>
                  </>
                ) : (
                  <td colSpan={2} className="cr-num cr-wide cr-muted">
                    {statusWord(r) || '—'}
                  </td>
                ))}
              {timed && <td className="cr-num cr-narrow">{range}</td>}
              {measured && <td className="cr-num cr-time">{d === undefined ? '—' : amount(d, data.unit)}</td>}
              {shares && <td className="cr-num cr-share">{share(d, data.total) ?? '—'}</td>}
            </>
          );
        }}
      />
    </table>
  );
}

/** Every route as text: the keyboard and screen reader alternative to the graph. */
function RouteList({ data, hidden }: Readonly<{ data: ConnectedData; hidden: boolean }>) {
  const lines = useMemo(() => routeLines(data), [data]);
  if (!lines.length) return null;
  return (
    <ul className={hidden ? 'sr-only' : 'cr-routes'} data-connected-routes="" aria-label="Routes">
      {lines.map((l) => (
        <li key={l.id} data-route-state={l.route}>
          {l.text}
        </li>
      ))}
    </ul>
  );
}

function Graph({ shared, variant }: Readonly<{ shared: Shared; variant: 'flow' | 'inline' }>) {
  const lines = useMemo(() => routeLines(shared.data), [shared.data]);
  // A graph that cannot draw leaves its routes as text in its place; the rest of the view stays.
  const fallback = (
    <ul className="cr-routes" aria-hidden="true">
      {lines.map((l) => (
        <li key={l.id} data-route-state={l.route}>
          {l.text}
        </li>
      ))}
    </ul>
  );
  // Until the graph code loads, its space is kept so nothing below it moves; the route list is already in the text.
  return (
    <VisualBoundary fallback={fallback} resetKey={shared.data}>
      <Suspense fallback={<div aria-hidden="true" className="cr-graph cr-graph-wait" data-variant={variant} />}>
        <ConnectedFlow {...shared} variant={variant} fallback={fallback} />
      </Suspense>
    </VisualBoundary>
  );
}

/* ---------- the result ---------- */

/** What a screen reader hears after a pick: the row, its status, duration and share. */
function announce(data: ConnectedData, id: string | null): string {
  const r = data.rows.find((x) => x.id === id);
  if (!r) return '';
  const d = durationOf(r);
  const of = share(d, data.total);
  return [`${r.label} selected`, statusWord(r), d === undefined ? '' : amount(d, data.unit), of ? `${of} of total` : '']
    .filter(Boolean)
    .join('. ');
}

export function ConnectedResult({
  data,
  sourceKey,
  authored,
  ask,
}: Readonly<{
  data: ConnectedData;
  /** One per source (session, creation call, list), so view and selection come back after a remount. */
  sourceKey: string;
  /** The list as the agent drew it: the "List" view and the fallback. */
  authored: ReactNode;
  ask?: PresentationAsk;
}>) {
  const question = useContext(PresentationAskContext);
  const presentation = useMemo(
    () => choosePresentation(data, { question: ask?.question ?? question, view: ask?.view }),
    [data, ask?.question, ask?.view, question],
  );
  const state = useResultSelection(sourceKey, data.rows);
  if (presentation.primary === 'prose') return <>{authored}</>;
  const possible = VIEW_ORDER.filter((v) => v === presentation.primary || presentation.alternatives.includes(v));
  const chosen: ShownView =
    state.view === 'list' || (state.view && possible.includes(state.view)) ? state.view : presentation.primary;
  const options: ShownView[] = [...possible, 'list'];
  const shared: Shared = { data, selectedId: state.selectedId, onSelect: state.onSelect };
  const view: ViewKind | 'list' = chosen;
  return (
    <div className="cr" data-connected-view={view}>
      <div className="cr-head">
        {data.total !== undefined && (
          <span className="cr-total" data-connected-total="" data-value={String(data.total)}>
            Total {amount(data.total, data.unit)}
          </span>
        )}
        <Segmented
          size="sm"
          aria-label="View"
          className="cr-switch"
          value={view}
          onValueChange={(v) => state.setView(v as ShownView)}
          items={options.map((v) => ({ value: v, label: VIEW_LABEL[v] }))}
        />
      </div>
      <VisualBoundary fallback={authored} resetKey={data}>
        {view === 'inline' && (
          <>
            <InlineTable shared={shared} sort={state.sort} setSort={state.setSort} />
            {presentation.graph && <Graph shared={shared} variant="inline" />}
          </>
        )}
        {view === 'timeline' && (
          <>
            <TimelineTable shared={shared} />
            <TimeNote shared={shared} />
          </>
        )}
        {view === 'flow' && (
          <>
            <Graph shared={shared} variant="flow" />
            <Strip shared={shared} />
            <ExactTable shared={shared} />
          </>
        )}
        {view === 'list' && <div className="cr-authored">{authored}</div>}
        <RouteList data={data} hidden={view !== 'list'} />
      </VisualBoundary>
      <p className="sr-only" role="status">
        {state.picked ? announce(data, state.selectedId) : ''}
      </p>
    </div>
  );
}

export default ConnectedResult;
