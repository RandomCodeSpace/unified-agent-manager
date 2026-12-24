import { useApi } from '../ApiContext';
import { BarChart3, Check, Copy, Ellipsis, LineChart, Table2 } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeError, isStatus, type Chart } from '../api';
import { chartCsv, chartHeight, chartOption, formatCell, seriesColorIndexes, type ChartLook } from '../lib/chart';
import { sourceIds, type RowSelection } from '../lib/chart-selection';
import { isIdentifier } from '../lib/table-visual';
import { chartTable, type ChartTable } from '../lib/chart-table';
import { DataTable, useRovingFocus } from './DataTable';
import { useCopied } from '../lib/clipboard';
import { useScheme } from '../lib/theme';
import { cn } from '../lib/cn';
import { EChart } from './EChart';
import { Note, Skeleton, timeAgo, useMedia } from './common';
import { Button, corner } from './ui/button';
import { PHONE } from './ui/dialog';
import { Popover } from './ui/popover';

type ChartRows = Pick<Chart, 'title' | 'kind' | 'x_label' | 'y_label' | 'x' | 'labels' | 'series' | 'options'>;

/** Swatches in the order of SERIES_TOKENS (lib/chart), spelled out so the classes are generated. */
const SWATCHES = [
  'bg-badge-blue',
  'bg-badge-orange',
  'bg-badge-teal',
  'bg-badge-pink',
  'bg-badge-lime',
  'bg-badge-cyan',
  'bg-badge-green',
];

/** The chart's data is rendered directly. */
export function ChartImage({
  chart,
  look: { width, height },
  className,
  hidden,
  controlsContainer,
  legend,
  rowIds,
  selectedId,
  onSelect,
}: Readonly<
  RowSelection & {
    chart: ChartRows;
    look: ChartLook;
    className?: string;
    hidden?: ReadonlySet<string>;
    controlsContainer?: HTMLElement | null;
    legend?: ReactNode;
  }
>) {
  const compact = legend !== undefined;
  const scheme = useScheme();
  const ids = useMemo(
    () => (chart.kind === 'echarts' ? undefined : sourceIds(rowIds, chart.labels.length)),
    [chart.kind, chart.labels.length, rowIds],
  );
  const linked = !!ids;
  // Advanced charts take colours from the ECharts theme. Swapping it preserves zoom and legend state.
  const palette = chart.kind === 'echarts' ? null : scheme;
  const option = useMemo(
    () => chartOption(chart, { width, height, compact, linked }, hidden),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the option reads token colours from the page, which change with the scheme.
    [chart, width, height, compact, linked, hidden, palette],
  );
  const label =
    chart.kind === 'echarts'
      ? `Chart: ${chart.title}`
      : `${chart.kind === 'bar' ? 'Bar' : 'Line'} chart: ${chart.title}, ${chart.labels.length} ${chart.labels.length === 1 ? 'point' : 'points'}`;
  return (
    <EChart
      option={option}
      rowIds={ids}
      selectedId={selectedId}
      onSelect={onSelect}
      width={width}
      height={height}
      label={label}
      className={className}
      zoomControls
      controlsContainer={controlsContainer}
      legend={legend}
    />
  );
}

/** Each series' colour and name, when there is more than one; a bar chart's first series is its bars. */
function Legend({
  chart,
  hidden,
  onToggle,
}: Readonly<{ chart: ChartRows; hidden: ReadonlySet<string>; onToggle: (name: string) => void }>) {
  const roving = useRovingFocus(chart.series.length);
  if (chart.series.length < 2) return null;
  const colors = seriesColorIndexes(chart.series);
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys move focus between the list's toggles.
    <ul
      className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 text-caption font-medium text-body"
      aria-label="Series"
      onKeyDown={roving.onKeyDown}
    >
      {chart.series.map((s, i) => (
        <li key={s.name} className="min-w-0 max-w-full">
          <button
            type="button"
            {...roving.item(i)}
            aria-pressed={!hidden.has(s.name)}
            aria-label={`Show ${s.name} series`}
            className={cn(
              'flex min-h-7 max-w-full items-center gap-1.5 px-1 text-left pointer-coarse:min-h-11',
              corner.sm,
              hidden.has(s.name) && 'text-muted line-through',
            )}
            onClick={() => onToggle(s.name)}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-block shrink-0 rounded-full',
                chart.kind === 'bar' && i === 0 ? 'h-2.5 w-2.5 rounded-xs' : 'h-0.5 w-3',
                SWATCHES[colors[i]],
              )}
            />
            <span className="[overflow-wrap:anywhere]">{s.name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function RowsTable({ data, chart, ...selection }: Readonly<RowSelection & { data: ChartTable; chart: ChartRows }>) {
  const advanced = chart.kind === 'echarts';
  const columns = useMemo(
    () =>
      data.columns.map((name, index) => ({
        name,
        category: !advanced && index === 0,
        measure: !advanced && index > 0,
        align:
          data.rows.some((row) => typeof row[index] === 'number') &&
          data.rows.every((row) => row[index] == null || typeof row[index] === 'number')
            ? ('right' as const)
            : ('left' as const),
      })),
    [data, advanced],
  );
  const rows = useMemo(
    () =>
      data.rows.map((values, id) => ({
        id,
        values,
        cells: values.map((value, i) =>
          typeof value === 'number' && !isIdentifier(data.columns[i]) ? formatCell(value) : (value ?? '—'),
        ),
      })),
    [data],
  );
  return (
    <div className="px-3">
      {!advanced && chart.y_label && !data.columns.includes(chart.y_label) && (
        <p className="px-2.5 text-caption text-muted [overflow-wrap:anywhere]">{chart.y_label}</p>
      )}
      <DataTable
        {...selection}
        columns={columns}
        rows={rows}
        label={`Rows of ${chart.title}`}
        rowHeaders
        visual={!advanced}
      />
    </div>
  );
}

/** The original data and chart configuration remain available to inspect and copy. */
function ChartData({ chart }: Readonly<{ chart: ChartRows }>) {
  return (
    <div
      role="region"
      aria-label={`Data for ${chart.title}`}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The labelled data region accepts keyboard scrolling.
      tabIndex={0}
      className="max-h-80 overflow-y-auto overflow-x-hidden px-5"
    >
      <pre className="font-mono text-code-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
        {JSON.stringify(chart.options, null, 2)}
      </pre>
    </div>
  );
}

/**
 * The width a chart is drawn at: its box's, in 40px steps so a resize redraws rarely and the
 * label density changes in steps, so text keeps its size as the drawing follows the box.
 */
function useDrawWidth(fallback: number) {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!el) return;
    observer.current = new ResizeObserver(([entry]) =>
      setWidth(Math.max(160, Math.floor(entry.contentRect.width / 40) * 40)),
    );
    observer.current.observe(el);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, width || fallback] as const;
}

type ChartSource = Readonly<{ sessionId: string; callId: string }>;

/**
 * A `uam_chart` call's card in the transcript: the title, the chart, the rows as a table on
 * demand, Copy CSV, and where the rows came from. The rows are kept with the Task, so the card
 * reads the same after a reload.
 */
export const ChartCard = memo(function ChartCard(source: ChartSource) {
  return <ChartSnapshot key={JSON.stringify([source.sessionId, source.callId])} {...source} />;
});

function ChartSnapshot({ sessionId, callId }: ChartSource) {
  const api = useApi();
  const phone = useMedia(PHONE);
  const [box, width] = useDrawWidth(phone ? 360 : 840);
  const [chart, setChart] = useState<Chart | null>(null);
  const [error, setError] = useState('');
  const [table, setTable] = useState(false);
  // Only an immutable saved result can use source positions as IDs. The keyed card scopes
  // them to one session and call. A fresh read clears the selection.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rowIds = useMemo(
    () => (chart && chart.kind !== 'echarts' ? chart.labels.map((_, index) => String(index)) : undefined),
    [chart],
  );
  const selection = rowIds ? { rowIds, selectedId, onSelect: setSelectedId } : undefined;
  const [controlsContainer, setControlsContainer] = useState<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const data = useMemo(() => (chart ? chartTable(chart) : null), [chart]);
  const [copied, copy] = useCopied();
  const [gone, setGone] = useState(false);
  // Bumped by Retry to read the chart again.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.chart(sessionId, callId, controller.signal).then(
      (snapshot) => {
        if (controller.signal.aborted) return;
        setSelectedId(null);
        setChart(snapshot);
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        if (isStatus(err, 404)) setGone(true);
        else setError(describeError(err));
      },
    );
    return () => controller.abort();
  }, [sessionId, callId, api, attempt]);
  if (gone) return <Note>This chart is no longer kept.</Note>;
  // A failed read says what failed and reads it again on request.
  if (error)
    return (
      <Note tone="error" role="alert">
        Could not load this chart: {error}{' '}
        <Button
          size="sm"
          onClick={() => {
            setError('');
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </Note>
    );
  if (!chart)
    return <Skeleton label="Loading the chart…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />;
  const advanced = chart.kind === 'echarts';
  const Icon = chart.kind === 'line' ? LineChart : BarChart3;
  const rows = chart.labels.length;
  // Keep the plotted area after removing the toolbar row and excess axis padding.
  const height = chartHeight(chart, (phone ? 260 : 320) - (advanced ? 0 : 56));
  const legend = advanced ? undefined : (
    <Legend
      chart={chart}
      hidden={hidden}
      onToggle={(name) =>
        setHidden((previous) => {
          const next = new Set(previous);
          if (next.has(name)) next.delete(name);
          else next.add(name);
          return next;
        })
      }
    />
  );
  return (
    <figure
      aria-label={`Chart: ${chart.title}`}
      className="flex flex-col gap-2 rounded-lg bg-raised pt-2 shadow-raised"
    >
      <header className="flex items-center gap-2 pr-2 pl-5">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-accent" />
        <figcaption className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={chart.title}>
          {chart.title}
        </figcaption>
        <Popover.Root>
          <Popover.Trigger
            openOnHover
            render={<Button size="icon-md" aria-label="Chart tools" className="text-muted" />}
          >
            <Ellipsis />
          </Popover.Trigger>
          <Popover.Content side="bottom" align="end" className="w-56 gap-2">
            <Popover.Title className="sr-only">Chart tools</Popover.Title>
            <div className="flex flex-col items-stretch gap-1">
              <Button
                size="md"
                aria-pressed={table}
                className="justify-start px-2 text-muted"
                onClick={() => setTable((t) => !t)}
              >
                {table ? <Icon /> : <Table2 />}
                <span>{table ? 'Chart' : data ? 'Table' : 'Data'}</span>
              </Button>
              <Button
                size="md"
                className="justify-start px-2 text-muted"
                onClick={() => copy(advanced ? JSON.stringify(chart.options, null, 2) : chartCsv(chart))}
              >
                {copied ? <Check className="animate-glyph-in" /> : <Copy />}
                <span>{copied ? 'Copied' : advanced ? 'Copy JSON' : 'Copy CSV'}</span>
              </Button>
            </div>
            <div ref={setControlsContainer} className="border-t border-hairline pt-2 empty:hidden" />
          </Popover.Content>
        </Popover.Root>
      </header>
      {table ? (
        data ? (
          <RowsTable data={data} chart={chart} {...selection} />
        ) : (
          <ChartData chart={chart} />
        )
      ) : (
        <div ref={box} className="px-3">
          <ChartImage
            {...selection}
            chart={chart}
            look={{ width, height }}
            hidden={hidden}
            legend={legend}
            controlsContainer={controlsContainer}
          />
        </div>
      )}
      <p className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-hairline px-5 py-2.5 text-meta text-muted">
        {chart.command && <span>From a command ·</span>}
        {!advanced && (
          <span>
            {rows} {rows === 1 ? 'row' : 'rows'} ·
          </span>
        )}
        <span>{timeAgo(chart.at)}</span>
      </p>
    </figure>
  );
}
