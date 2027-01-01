import {
  Chart as NdChart,
  ChartControls,
  chartTable,
  FreeChart,
  useChartView,
  type ChartTable,
} from '@nodaic/graph/charts';
import '@nodaic/graph/styles.css';
import { Card, Popover, Text } from '@nodaic/ui';
import { BarChart3, Check, Copy, Ellipsis, LineChart, Table2 } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, isStatus, type Chart } from '../api';
import { chartCsv, formatCell } from '../lib/chart';
import type { RowSelection } from '../lib/chart-selection';
import { useCopied } from '../lib/clipboard';
import { isIdentifier } from '../lib/table-visual';
import { CodeBlock, Note, Skeleton, timeAgo } from './common';
import { DataTable } from './DataTable';
import { Button } from './ui/button';

type ChartSource = Readonly<{ sessionId: string; callId: string }>;

/** The chart's rows as Nodaic's charts take them. */
const simple = (chart: Chart) => ({
  kind: chart.kind === 'bar' ? ('bar' as const) : ('line' as const),
  title: chart.title,
  xTitle: chart.x_label || chart.x,
  yTitle: chart.y_label ?? '',
  categories: chart.labels,
  series: chart.series,
});

function RowsTable({ data, chart, ...selection }: Readonly<RowSelection & { data: ChartTable; chart: Chart }>) {
  const advanced = chart.kind === 'echarts';
  const columns = useMemo(
    () =>
      data.columns.map(({ header, numeric }, index) => ({
        name: header,
        category: !advanced && index === 0,
        measure: !advanced && index > 0,
        align: numeric ? ('right' as const) : ('left' as const),
      })),
    [data, advanced],
  );
  const rows = useMemo(
    () =>
      data.rows.map(({ cells }, id) => ({
        id,
        values: cells,
        cells: cells.map((value, i) =>
          typeof value === 'number' && !isIdentifier(data.columns[i].header) ? formatCell(value) : (value ?? '—'),
        ),
      })),
    [data],
  );
  const unit = !advanced && chart.y_label && !data.columns.some(({ header }) => header === chart.y_label);
  return (
    <>
      {unit && <Text caption>{chart.y_label}</Text>}
      <DataTable {...selection} columns={columns} rows={rows} label={`Rows of ${chart.title}`} visual={!advanced} />
    </>
  );
}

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
  const [chart, setChart] = useState<Chart | null>(null);
  const [error, setError] = useState('');
  const [table, setTable] = useState(false);
  // The place of a row in the saved result; a fresh read clears it.
  const [selected, setSelected] = useState<number | null>(null);
  const view = useChartView();
  const advanced = chart?.kind === 'echarts';
  const drawing = useMemo(() => (chart && chart.kind !== 'echarts' ? simple(chart) : null), [chart]);
  const data = useMemo(() => chart && chartTable(drawing ?? { option: chart.options ?? {} }), [chart, drawing]);
  const [copied, copy] = useCopied();
  const [gone, setGone] = useState(false);
  // Bumped by Retry to read the chart again.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.chart(sessionId, callId, controller.signal).then(
      (snapshot) => {
        if (controller.signal.aborted) return;
        setSelected(null);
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
    return (
      <Card>
        <Skeleton label="Loading the chart…" rows={3} />
      </Card>
    );
  const Icon = chart.kind === 'line' ? LineChart : BarChart3;
  const rows = chart.labels.length;
  const json = () => JSON.stringify(chart.options, null, 2);
  return (
    <figure aria-label={`Chart: ${chart.title}`}>
      <Card
        mark={<Icon />}
        title={<span className="line-clamp-2">{chart.title}</span>}
        aside={
          <Popover
            openOnHover
            align="end"
            title="Chart tools"
            hideTitle
            className="w-56"
            trigger={
              <Button size="icon-sm" aria-label="Chart tools" tone="neutral">
                <Ellipsis />
              </Button>
            }
          >
            <div className="flex flex-col gap-2">
              <div className="flex flex-col items-stretch gap-1">
                <Button
                  size="md"
                  aria-pressed={table}
                  className="justify-start"
                  tone="neutral"
                  onClick={() => setTable((t) => !t)}
                >
                  {table ? <Icon /> : <Table2 />}
                  <span>{table ? 'Chart' : data ? 'Table' : 'Data'}</span>
                </Button>
                <Button
                  size="md"
                  className="justify-start"
                  tone="neutral"
                  onClick={() => copy(advanced ? json() : chartCsv(chart))}
                >
                  {copied ? <Check /> : <Copy />}
                  <span>{copied ? 'Copied' : advanced ? 'Copy JSON' : 'Copy CSV'}</span>
                </Button>
              </div>
              {!table && <ChartControls view={view} />}
            </div>
          </Popover>
        }
      >
        <div className="flex flex-col gap-2">
          {!table &&
            (drawing ? (
              <NdChart {...drawing} hideTitle view={view} selected={selected} onSelectedChange={setSelected} />
            ) : (
              <FreeChart option={chart.options ?? {}} title={chart.title} hideTitle view={view} />
            ))}
          {table &&
            (data ? (
              <RowsTable
                data={data}
                chart={chart}
                {...(drawing && {
                  rowIds: data.rows.map(({ id }) => id),
                  selectedId: selected === null ? null : String(selected),
                  onSelect: (id) => setSelected(Number(id)),
                })}
              />
            ) : (
              <CodeBlock language="json" title={`Data for ${chart.title || 'the chart'}`} code={json()} />
            ))}
          <p className="flex flex-wrap items-center gap-x-1 gap-y-1 text-meta text-muted">
            {chart.command && <span>From a command ·</span>}
            {!advanced && (
              <span>
                {rows} {rows === 1 ? 'row' : 'rows'} ·
              </span>
            )}
            <span>{timeAgo(chart.at)}</span>
          </p>
        </div>
      </Card>
    </figure>
  );
}
