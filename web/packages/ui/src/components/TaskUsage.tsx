// What a Thread used, on the page "Context and usage": its credits, its time, its tokens and its code, and four folded
// tables. The native metrics live only while the page is open.
import { Group, MeterColor, Separator, ShareMeter, Table, InfoTip } from '@nodaic/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  modelDisplayName,
  readOnly,
  type SessionDetail,
  type TaskUsageMetrics,
  type UsageMetricAgent,
  type UsageMetricModel,
} from '../api';
import { formatCredits } from '../lib/cost';
import { LineCounts, Num, useApp } from './common';
import { plural } from '../lib/plural';
import { time, ToolTimes, useTimeSplit } from './TimeSplit';
import { Facts, ItemFold, Quiet, type Fact } from './workColumn/facts';

const number = new Intl.NumberFormat('en-US');
const requestCost = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });
const NOT_REPORTED = 'Not reported';
const count = (n: number | undefined) => (n === undefined ? NOT_REPORTED : <Num value={n} />);
const units = (n: number | undefined) => (n === undefined ? NOT_REPORTED : <Num value={n} format={formatCredits} />);
/** The models' sum, or undefined while none reports the figure. */
const total = (models: readonly UsageMetricModel[], key: 'input' | 'output' | 'cache_read' | 'reasoning') =>
  models.some((m) => m[key] !== undefined) ? models.reduce((n, m) => n + (m[key] ?? 0), 0) : undefined;

/** The first column names the row, `numeric` columns are figures. */
function UsageTable({
  caption,
  head,
  rows,
  numeric = (i) => i > 0,
}: Readonly<{
  caption: string;
  head: readonly ReactNode[];
  rows: readonly (readonly ReactNode[])[];
  numeric?: (column: number) => boolean;
}>) {
  return (
    <Table
      caption={caption}
      size="small"
      columns={head.map((header, i) => ({
        key: `${i}`,
        header,
        numeric: numeric(i),
        cell: (row: { cells: readonly ReactNode[] }) => row.cells[i],
      }))}
      rows={rows.map((cells, i) => ({ key: `${i}`, cells }))}
      rowKey={(row) => row.key}
    />
  );
}

/** A row Copilot keys by subagent type: its ID is the type, and it holds every subagent of that type. */
const byType = (agent: UsageMetricAgent) => agent.id === agent.name || agent.id === agent.display_name;

/**
 * An agent row's name: the main agent, else what its subagent was asked to do with its kind beside it, else the type
 * of a row keyed by type, else the reported name and ID.
 */
function AgentName({ agent, session }: Readonly<{ agent: UsageMetricAgent; session: SessionDetail }>) {
  if (agent.id === 'main') return <>Main agent</>;
  const asked = session.subagents?.find((s) => s.id === agent.id)?.description?.trim();
  const kind = agent.display_name || agent.name;
  if (asked)
    return (
      <>
        {asked}
        {kind && <span className="ml-1 text-caption text-muted">({kind})</span>}
      </>
    );
  if (byType(agent)) return <>{kind}</>;
  return (
    <>
      {kind || 'Subagent'}
      <span className="ml-1 text-caption text-muted">({agent.id})</span>
    </>
  );
}

/** The picker's name for a reported model id; the raw id stays in the tooltip. */
function ModelName({ id }: Readonly<{ id: string }>) {
  const { meta } = useApp();
  return <span title={id}>{modelDisplayName(meta, id)}</span>;
}

/**
 * The native metrics, read as the page opens and again when the Thread's pushed usage, context report or state changes,
 * so the counts stay current. Closing the page or another Thread ends the read and drops them.
 */
function useMetrics(session: SessionDetail, asked: number) {
  const api = useApi();
  const inactive = readOnly(session);
  const native = !!session.capabilities.usage_metrics && session.open && !inactive;
  const [read, setSnapshot] = useState<TaskUsageMetrics | null>(null);
  const [error, setError] = useState('');
  const live = [session.usage?.ai_units, session.context?.used, session.state].join('\u0000');
  useEffect(() => {
    if (!native) return;
    const controller = new AbortController();
    api.taskUsageMetrics(session.id, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setSnapshot(data);
          setError('');
        }
      },
      // Copy bounded code units so a substring cannot retain a large remote error.
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err).slice(0, 512).split('').join(''));
      },
    );
    return () => controller.abort();
  }, [api, session.id, native, live, asked]);
  // A read taken while the Thread was open is not shown once it closes.
  const snapshot = native ? read : null;
  return { native, snapshot, error: native ? error : '', loading: native && !snapshot && !error };
}

export function UsagePart({
  session,
  asked,
}: Readonly<{ session: SessionDetail; /** Counts the presses on Refresh. */ asked: number }>) {
  const { native, snapshot, error, loading } = useMetrics(session, asked);
  const { split, error: splitError } = useTimeSplit(session, asked);
  // With no native read (a closed or inactive Thread), the tokens come from the Thread's session log, the time split's read.
  const logged = native ? undefined : split?.tokens;
  const waited = split && split.waiting_ms >= 1000;
  const times =
    split && !splitError && split.model_ms !== null
      ? [
          { label: 'Model', value: split.model_ms, valueText: time(split.model_ms) },
          { label: 'Tools', value: split.local_ms, valueText: time(split.local_ms) },
          ...(waited ? [{ label: 'Waited for you', value: split.waiting_ms, valueText: time(split.waiting_ms) }] : []),
        ]
      : [];
  const mark = (part: 1 | 2 | 3) => times.length > 0 && <MeterColor part={part} tone="neutral" />;
  const none = (value: string) => ({ value, none: true });
  const timed = (ms: number | null | undefined, more: string) => {
    if (splitError) return none('Not available');
    if (!split) return none('…');
    return ms === null || ms === undefined ? { ...none('Not recorded'), more } : { value: time(ms), more };
  };
  const reported = (value: (s: TaskUsageMetrics) => ReactNode, more?: (s: TaskUsageMetrics) => ReactNode) =>
    snapshot ? { value: value(snapshot), more: more?.(snapshot) } : none(loading ? '…' : 'Not available');
  const part = (n: number | undefined, words: string) =>
    n === undefined ? undefined : (
      <>
        <Num value={n} /> {words}
      </>
    );
  const tokens = (key: 'input' | 'output', sub: 'cache_read' | 'reasoning', words: string) =>
    logged
      ? { value: count(logged[key]), more: part(logged[sub], words) }
      : reported(
          (s) => count(total(s.models, key)),
          (s) => part(total(s.models, sub), words),
        );
  const ways: Fact[] = [
    { label: 'Model', mark: mark(1), ...timed(split?.model_ms, plural(split?.model_calls ?? 0, 'call')) },
    { label: 'Tools', mark: mark(2), ...timed(split?.local_ms, plural(split?.local_runs ?? 0, 'run')) },
    ...(waited && !splitError
      ? [
          {
            label: 'Waited for you',
            mark: mark(3),
            value: time(split.waiting_ms),
            more: plural(split.waits, 'request'),
          },
        ]
      : []),
  ];
  const amounts: Fact[] = [
    { label: 'Tokens in', ...tokens('input', 'cache_read', 'from cache') },
    { label: 'Tokens out', ...tokens('output', 'reasoning', 'reasoning') },
    {
      label: 'Code',
      ...reported(
        (s) => <LineCounts additions={s.code_changes.added} deletions={s.code_changes.removed} />,
        (s) => plural(s.code_changes.files, 'file'),
      ),
    },
  ];
  const reason = !session.capabilities.usage_metrics
    ? ''
    : !native
      ? `The provider reports no usage of a closed thread${logged ? '. The tokens are from the session log' : ''}.`
      : error;
  return (
    <Group
      size="pane"
      level={3}
      role="region"
      title="This thread"
      aside={
        <bdi>
          {session.usage ? <>{units(session.usage.ai_units)} AI credits</> : 'No AI credits reported yet'}
          {snapshot && `, ${plural(snapshot.user_requests, 'request')}`}
        </bdi>
      }
    >
      {times.some((t) => t.value > 0) && <ShareMeter tone="neutral" label="Time in this thread" parts={times} />}
      <Facts rows={ways} />
      <Separator />
      <Facts rows={amounts} />
      {reason && <Quiet role={error ? 'status' : undefined}>{reason}</Quiet>}
      {splitError && <Quiet>{splitError}</Quiet>}
      {snapshot?.truncated && <Quiet>Some rows of the tables are not shown. The numbers above have them all.</Quiet>}
      <div className="flex flex-col">
        {split && split.tools.length > 0 && (
          <ItemFold label="Time by tool" right="runs, time">
            <ToolTimes split={split} />
          </ItemFold>
        )}
        {snapshot && (
          <>
            <ItemFold label="By model" right={snapshot.current_model && <ModelName id={snapshot.current_model} />}>
              <NowOn session={session} model={snapshot.current_model} />
              <ByModel snapshot={snapshot} />
            </ItemFold>
            <ItemFold label="By agent" right={plural(snapshot.agents.length, 'agent')}>
              <ByAgent snapshot={snapshot} session={session} />
            </ItemFold>
            <ItemFold label="Tokens by model and type">
              <TokenTypes snapshot={snapshot} />
            </ItemFold>
          </>
        )}
      </div>
    </Group>
  );
}

/** "Auto, now GPT-5.5": what runs now, where the owner chose something else. */
function NowOn({ session, model }: Readonly<{ session: SessionDetail; model?: string }>) {
  const { meta } = useApp();
  if (!model || !session.model) return null;
  const now = modelDisplayName(meta, model);
  const chosen = modelDisplayName(meta, session.model);
  return chosen === now ? null : (
    <Quiet>
      {chosen}, now {now}
    </Quiet>
  );
}

function ByModel({ snapshot }: Readonly<{ snapshot: TaskUsageMetrics }>) {
  return (
    <>
      {snapshot.models.length ? (
        <UsageTable
          caption="Usage by model"
          head={['Model', 'Requests', 'Premium', 'AI credits', 'In', 'Out']}
          rows={snapshot.models.map((m) => [
            <ModelName key="model" id={m.model} />,
            count(m.requests),
            requestCost.format(m.premium_request_cost),
            units(m.ai_units),
            count(m.input),
            count(m.output),
          ])}
        />
      ) : (
        <Quiet>No model metrics reported.</Quiet>
      )}
      {snapshot.models.map(
        (m) =>
          m.cache_expires_at && (
            <Quiet key={m.model}>
              <ModelName id={m.model} />: last reported prompt cache expiry{' '}
              {new Date(m.cache_expires_at).toLocaleString()}
            </Quiet>
          ),
      )}
      <Quiet>
        Native AI credits {units(snapshot.ai_units)}, premium request cost{' '}
        {requestCost.format(snapshot.premium_request_cost)}, model API time {number.format(snapshot.api_duration_ms)} ms{' '}
        <InfoTip label="premium request cost">The premium request cost is a multiplier, not USD.</InfoTip>
      </Quiet>
    </>
  );
}

function ByAgent({ snapshot, session }: Readonly<{ snapshot: TaskUsageMetrics; session: SessionDetail }>) {
  const { meta } = useApp();
  if (!snapshot.agents.length) return <Quiet>No agent metrics reported.</Quiet>;
  return (
    <>
      <UsageTable
        caption="Usage by agent"
        head={['Agent', 'AI credits', 'Model time', 'Model']}
        numeric={(i) => i === 1 || i === 2}
        rows={snapshot.agents.map((a) => [
          <AgentName key="name" agent={a} session={session} />,
          units(a.ai_units),
          time(a.api_duration_ms),
          <span key="models" className="text-muted">
            {a.models.map((m) => modelDisplayName(meta, m.model)).join(', ')}
          </span>,
        ])}
      />
      {snapshot.agents.some((a) => a.id !== 'main' && byType(a)) && (
        <Quiet>
          Subagents by type{' '}
          <InfoTip label="subagents by type">Copilot reports all subagents of one type together, in one row.</InfoTip>
        </Quiet>
      )}
    </>
  );
}

function TokenTypes({ snapshot }: Readonly<{ snapshot: TaskUsageMetrics }>) {
  const { meta } = useApp();
  return (
    <>
      {snapshot.models.length > 0 && (
        <UsageTable
          caption="Tokens by model and type"
          head={['Model', 'In', 'Out', 'Cache read', 'Cache write', 'Reasoning']}
          rows={snapshot.models.map((m) => [
            <ModelName key="model" id={m.model} />,
            count(m.input),
            count(m.output),
            count(m.cache_read),
            count(m.cache_write),
            count(m.reasoning),
          ])}
        />
      )}
      <Facts
        rows={[
          ...snapshot.token_details.map((row) => ({ label: row.type, value: count(row.tokens) })),
          ...snapshot.models.flatMap((m) =>
            m.token_details.map((row) => ({
              label: `${modelDisplayName(meta, m.model)}, ${row.type}`,
              value: count(row.tokens),
            })),
          ),
          { label: 'Latest main input tokens', value: count(snapshot.last_input) },
          { label: 'Latest main output tokens', value: count(snapshot.last_output) },
        ]}
      />
    </>
  );
}
