import { useApi } from '../ApiContext';
import {
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  LineChart,
  Pin,
  PinOff,
  RefreshCw,
  Table2,
  X,
} from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeError, isStatus, type Chart, type PinnedChart, type Project } from '../api';
import { useInlineEscape } from '../lib/overlays';
import { ChartPinsContext } from '../lib/previewContext';
import {
  chartCsv,
  chartHeight,
  chartOption,
  formatCell,
  headline,
  seriesColorIndexes,
  type ChartLook,
} from '../lib/chart';
import { sourceIds, type RowSelection } from '../lib/chart-selection';
import { isIdentifier } from '../lib/table-visual';
import { chartTable, type ChartTable } from '../lib/chart-table';
import { DataTable, useRovingFocus } from './DataTable';
import { useCopied } from '../lib/clipboard';
import { useScheme } from '../lib/theme';
import { cn } from '../lib/cn';
import { EChart } from './EChart';
import { Note, Skeleton, Spinner, timeAgo, useMedia } from './common';
import { PanelHeader, SidePanel } from './ui/side-panel';
import { Button, corner } from './ui/button';
import { AlertDialog, PHONE, useConfirm } from './ui/dialog';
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

/** The chart's data is rendered directly, with the same drawing used for pinned sparklines. */
export function ChartImage({
  chart,
  look: { width, height, spark },
  className,
  hidden,
  zoomControls = true,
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
    zoomControls?: boolean;
    controlsContainer?: HTMLElement | null;
    legend?: ReactNode;
  }
>) {
  const compact = legend !== undefined;
  const scheme = useScheme();
  const ids = useMemo(
    () => (chart.kind === 'echarts' || spark ? undefined : sourceIds(rowIds, chart.labels.length)),
    [chart.kind, chart.labels.length, spark, rowIds],
  );
  const linked = !!ids;
  // Advanced charts take colours from the ECharts theme. Swapping it preserves zoom and legend state.
  const palette = chart.kind === 'echarts' ? null : scheme;
  const option = useMemo(
    () => chartOption(chart, { width, height, spark, compact, linked }, hidden),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the option reads token colours from the page, which change with the scheme.
    [chart, width, height, spark, compact, linked, hidden, palette],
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
      zoomControls={zoomControls && !spark}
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

/** Pin asks first: pinning approves the command Refresh will run again. */
function PinButton({
  sessionId,
  callId,
  chart,
  onPinned,
}: Readonly<{ sessionId: string; callId: string; chart: Chart; onPinned: (id: string) => void }>) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (chart.pinned_id) {
    return (
      <span className="inline-flex h-8 items-center gap-1.5 px-2 text-ui font-medium text-success [&_svg]:size-4">
        <Check aria-hidden="true" />
        <span>Pinned</span>
      </span>
    );
  }
  const pin = async () => {
    setBusy(true);
    setError('');
    try {
      onPinned((await api.pinChart(sessionId, callId)).id);
      setOpen(false);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError('');
      }}
    >
      <Popover.Trigger render={<Button size="md" className="w-full justify-start px-2 text-muted" />}>
        <Pin />
        <span>Pin to project</span>
      </Popover.Trigger>
      <Popover.Content side="bottom" align="end" className="max-w-80 gap-2">
        <Popover.Title>Pin to project</Popover.Title>
        {chart.command ? (
          <>
            <Popover.Description>
              Refresh runs this command again in the project folder, with no agent and no model call, where the instance
              records who pinned the chart:
            </Popover.Description>
            <pre
              translate="no"
              className="max-h-60 overflow-y-auto overflow-x-hidden rounded-xs bg-code-bg px-2 py-1 font-mono text-code-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]"
            >
              {chart.command}
            </pre>
          </>
        ) : (
          <Popover.Description>
            {chart.kind === 'echarts'
              ? 'The agent supplied this chart’s data'
              : `The agent gave these ${chart.labels.length} rows itself`}
            , so the pinned chart is a snapshot: it has no command and does not refresh.
          </Popover.Description>
        )}
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
        <div className="flex justify-end gap-1.5 pt-1">
          <Button size="md" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="md" variant="positive" loading={busy} disabled={busy} onClick={() => void pin()}>
            Pin
          </Button>
        </div>
      </Popover.Content>
    </Popover.Root>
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
 * demand, Copy CSV and Pin to project, and where the rows came from. The rows are kept with
 * the Task, so the card reads the same after a reload.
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
  // them to one session and call. A fresh read clears selection, a pin change keeps it.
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
  // Agents pin and unpin too: a change in the Project's pinned count reads the pin again, and only the pin.
  const pins = useContext(ChartPinsContext);
  const pinsRead = useRef(pins);
  useEffect(() => {
    if (pinsRead.current === pins) return;
    pinsRead.current = pins;
    const controller = new AbortController();
    api.chart(sessionId, callId, controller.signal).then(
      (next) => setChart((c) => (c && c.pinned_id !== next.pinned_id ? { ...c, pinned_id: next.pinned_id } : c)),
      () => {},
    );
    return () => controller.abort();
  }, [pins, sessionId, callId, api]);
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
              <PinButton
                sessionId={sessionId}
                callId={callId}
                chart={chart}
                onPinned={(id) => setChart({ ...chart, pinned_id: id })}
              />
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
        <span>
          {chart.command ? 'From a command' : advanced ? 'From data the agent gave' : 'From rows the agent gave'},{' '}
          {timeAgo(chart.at)}
        </span>
        {!advanced && (
          <span>
            · Drawn from {rows} {rows === 1 ? 'row' : 'rows'}
          </span>
        )}
      </p>
    </figure>
  );
}

function PinnedCard({
  chart,
  busy,
  notice,
  onRefresh,
  onUnpin,
}: Readonly<{ chart: PinnedChart; busy: boolean; notice?: string; onRefresh: () => void; onUnpin: () => void }>) {
  const [expanded, setExpanded] = useState(false);
  // Unpinning removes the saved rows, so it is confirmed first (DESIGN.md Confirmations); Pin keeps its popover, which shows the command.
  const unpin = useConfirm<true>();
  const [box, width] = useDrawWidth(560);
  const head = headline(chart);
  const hasData = chart.kind === 'echarts' ? !!chart.options : chart.labels.length > 0;
  const refreshed = hasData && chart.at ? timeAgo(chart.at) : 'not read yet';
  return (
    <section aria-label={chart.title} className="flex flex-col gap-1 rounded-lg bg-raised p-3.5 shadow-raised">
      <div className="flex items-center gap-1">
        <h3 className="min-w-0 flex-1 truncate text-caption text-muted" title={chart.title}>
          {chart.title}
        </h3>
        {/* Only the owner's pin may re-run its command; a peer that does not say so gets none. */}
        {chart.by_owner && chart.command ? (
          <Button
            size="sm"
            aria-label={`Refresh ${chart.title}, refreshed ${refreshed}`}
            disabled={busy}
            className="px-1.5 text-meta font-normal text-muted"
            onClick={onRefresh}
          >
            {busy ? <Spinner /> : <RefreshCw className="size-3!" />}
            {refreshed}
          </Button>
        ) : (
          <span className="px-1.5 text-meta text-muted">Snapshot, {refreshed}</span>
        )}
        <Button size="icon" aria-label={`Unpin ${chart.title}`} className="text-muted" onClick={() => unpin.ask(true)}>
          <PinOff />
        </Button>
        <AlertDialog
          {...unpin.props}
          title="Unpin this chart?"
          description={
            chart.command
              ? 'Its saved command and rows are removed. The chart stays in its thread.'
              : 'Its rows are removed. The chart stays in its thread.'
          }
          confirmLabel="Unpin"
          onConfirm={() => {
            unpin.close();
            onUnpin();
          }}
        />
      </div>
      {head && (
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="text-display-sm text-ink tabular-nums">{head.value}</span>
          <span className="min-w-0 truncate text-meta text-muted">{head.note}</span>
        </p>
      )}
      {hasData && (
        <div ref={box} className="relative -mx-1 px-1 pt-1">
          <ChartImage
            chart={chart}
            look={
              expanded
                ? { width, height: 320 }
                : chart.kind === 'echarts'
                  ? { width, height: 180 }
                  : { width: 300, height: 64, spark: true }
            }
            zoomControls={expanded}
          />
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? `Show ${chart.title} small` : `Show ${chart.title} large`}
            className={cn(
              'group/spark absolute rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-focus',
              expanded ? 'right-0 bottom-0 grid size-7 place-items-center bg-raised pointer-coarse:size-11' : 'inset-0',
            )}
            onClick={() => setExpanded((e) => !e)}
          >
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-3.5 text-faint transition-[opacity,transform] duration-120 ease-app',
                expanded
                  ? 'rotate-z-180'
                  : 'absolute right-0 bottom-0 opacity-0 group-hover/spark:opacity-100 group-focus-visible/spark:opacity-100',
              )}
            />
          </button>
        </div>
      )}
      {chart.error && (
        <Note tone="warn" className="[overflow-wrap:anywhere]">
          Last refresh failed{chart.error_at ? `, ${timeAgo(chart.error_at)}` : ''}: {chart.error}
        </Note>
      )}
      {notice && (
        <Note tone="warn" role="status">
          {notice}
        </Note>
      )}
    </section>
  );
}

/**
 * The charts pinned to a Project, beside the conversation. Opening it runs nothing; Refresh re-runs
 * the saved command of a chart the owner pinned, on demand, at most once a minute, with no agent
 * or model.
 */
export function PinnedChartsPanel({
  project,
  inline,
  open,
  onClose,
  onClosed,
}: Readonly<{
  project: Project;
  inline: boolean;
  /** False while the panel leaves; `onClosed` follows, and the owner unmounts it. */
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const api = useApi();
  const [charts, setCharts] = useState<PinnedChart[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [notices, setNotices] = useState<Record<string, string>>({});
  const projectId = project.id;
  const count = project.charts ?? 0;

  const refresh = async (chart: PinnedChart) => {
    setBusy((b) => new Set(b).add(chart.id));
    setNotices((n) => Object.fromEntries(Object.entries(n).filter(([id]) => id !== chart.id)));
    try {
      const next = await api.refreshChart(projectId, chart.id);
      setCharts((list) => list?.map((c) => (c.id === next.id ? next : c)) ?? list);
    } catch (err) {
      setNotices((n) => ({ ...n, [chart.id]: describeError(err) }));
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(chart.id);
        return n;
      });
    }
  };

  // Read again when the count changes (a pin from a transcript). Opening runs no command.
  useEffect(() => {
    const controller = new AbortController();
    api.pinnedCharts(projectId, controller.signal).then(
      (list) => {
        setCharts(list);
        setError('');
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err));
      },
    );
    return () => controller.abort();
  }, [projectId, count, api]);

  useInlineEscape(inline && open, onClose);

  const unpin = async (chart: PinnedChart) => {
    try {
      await api.unpinChart(projectId, chart.id);
      setCharts((list) => list?.filter((c) => c.id !== chart.id) ?? list);
    } catch (err) {
      setNotices((n) => ({ ...n, [chart.id]: describeError(err) }));
    }
  };

  return (
    <SidePanel
      id="pinned-charts"
      inline={inline}
      open={open}
      onClose={onClose}
      onClosed={onClosed}
      label="Pinned charts"
      defaultWidth={380}
    >
      <PanelHeader>
        <Pin aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate text-title text-ink">Pinned for {project.name}</span>
        <span className="flex-1" />
        <Button size="icon-md" aria-label="Close pinned charts" className="text-muted" onClick={onClose}>
          <X />
        </Button>
      </PanelHeader>
      <div
        role="region"
        aria-label={`Charts pinned to ${project.name}`}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pt-1 pb-4"
      >
        {error && (
          <Note tone="error" role="alert">
            Could not load the pinned charts: {error}
          </Note>
        )}
        {!charts && !error && <Skeleton label="Loading the pinned charts…" rows={4} />}
        {charts?.length === 0 && (
          <Note>No charts are pinned to {project.name}. Pin one from a chart an agent drew in a thread.</Note>
        )}
        {charts?.map((c) => (
          <PinnedCard
            key={c.id}
            chart={c}
            busy={busy.has(c.id)}
            notice={notices[c.id]}
            onRefresh={() => void refresh(c)}
            onUnpin={() => void unpin(c)}
          />
        ))}
        <div className="rounded-md bg-sunken p-3 text-caption text-body">
          <p className="font-medium text-ink">What refreshing costs</p>
          <p className="mt-1">
            Refresh re-runs the saved command in the project folder and redraws. <b>No model call.</b> Only asking a
            thread a new question uses the agent.
          </p>
          <p className="mt-2 text-muted">
            Opening this panel runs nothing. Only a chart you pinned with a command has Refresh; others are snapshots.
          </p>
        </div>
      </div>
    </SidePanel>
  );
}
