import { DescriptionList, Meter, MeterColor, ShareMeter, Stat, Table } from '@nodaic/ui';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  modelDisplayName,
  ranModelName,
  readOnly,
  type SessionDetail,
  type TaskUsageMetrics,
  type UsageMetricAgent,
  type UsageMetricModel,
} from '../api';
import { formatCredits } from '../lib/cost';
import { LineCounts, Note, Num, useApp } from './common';
import { plural } from '../lib/plural';
import { PanelFold } from './PanelFold';
import { shares, time, ToolTimes, useTimeSplit } from './TimeSplit';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { PanelSection } from './ui/panel';
import { HelpTip } from './ui/tooltip';

const number = new Intl.NumberFormat('en-US');
const requestCost = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });
/** The budget's own figures as typed: a limit of 12.4 is not "12". */
const budgetNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const count = (n: number | undefined) => (n === undefined ? 'Not reported' : <Num value={n} />);
const units = (n: number | undefined) => (n === undefined ? 'Not reported' : <Num value={n} format={formatCredits} />);
const duration = (n: number) => `${number.format(n)} ms`;
/** The models' sum, or undefined while none reports the figure. */
const total = (models: readonly UsageMetricModel[], key: 'input' | 'output' | 'cache_read' | 'reasoning') =>
  models.some((m) => m[key] !== undefined) ? models.reduce((n, m) => n + (m[key] ?? 0), 0) : undefined;
const premium = (
  <span className="inline-flex items-center gap-0.5">
    Premium<HelpTip label="Premium request cost">A multiplier, not USD.</HelpTip>
  </span>
);

export function Counts({ rows }: Readonly<{ rows: readonly (readonly [ReactNode, ReactNode])[] }>) {
  return <DescriptionList compact items={rows.map(([label, value], i) => ({ key: `${i}`, label, value }))} />;
}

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

export function Tile({
  label,
  value,
  sub,
  muted,
}: Readonly<{ label: string; value: ReactNode; sub?: ReactNode; muted?: boolean }>) {
  return (
    <Stat
      tile
      size="small"
      label={label}
      value={muted ? <span className="text-muted">{value}</span> : value}
      change={sub && <span className="font-normal text-muted">{sub}</span>}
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

/** A limit field's number: empty is no limit (0); anything else must be a finite number of at least 0. */
function limit(text: string): number {
  return text.trim() === '' ? 0 : Number(text);
}

/**
 * The Thread's budget, set or changed while it runs: AI credits it may still spend, and how much of the account quota
 * may be used. At either the Thread wraps up with a handoff; it then takes no messages until the budget changes.
 * A set budget is a meter; the form opens under it on Change (Set a budget without one) and closes once saved.
 */
export function Budget({
  session,
  onBudget,
}: Readonly<{
  session: SessionDetail;
  /** A draft's: the budget is held for the launch instead of saved on the service. */
  onBudget?: (budget: { credits: number; quota_percent: number }) => void;
}>) {
  const api = useApi();
  const id = useId();
  const b = session.budget;
  const set = !!(b?.credits || b?.quota_percent);
  const [editing, setEditing] = useState(false);
  const [credits, setCredits] = useState(b?.credits ? String(b.credits) : '');
  const [quota, setQuota] = useState(b?.quota_percent ? String(b.quota_percent) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = (budget: { credits: number; quota_percent: number }) => {
    if (onBudget) {
      onBudget(budget);
      setEditing(false);
      return;
    }
    setSaving(true);
    api
      .settings(session.id, { budget })
      .then(
        () => {
          setError('');
          setEditing(false);
        },
        (e: unknown) => setError(describeError(e)),
      )
      .finally(() => setSaving(false));
  };
  const parsed = { credits: limit(credits), quota_percent: limit(quota) };
  const invalid = !(parsed.credits >= 0) || !(parsed.quota_percent >= 0 && parsed.quota_percent <= 100);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // In the composer's Tools this form sits inside the composer's form, and React passes a submit on through the portal.
    e.stopPropagation();
    if (!invalid && !saving) save(parsed);
  };
  return (
    <PanelSection
      label="Budget"
      meta={onBudget ? 'Starts with the first message' : undefined}
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-expanded={editing}
          onClick={() => setEditing((o) => !o)}
        >
          {set ? 'Change' : 'Set a budget'}
        </Button>
      }
    >
      {b?.credits ? (
        <>
          <Meter
            aria-hidden="true"
            label="AI credits spent"
            value={b.spent}
            max={b.credits}
            tone={b.spent >= b.credits ? 'danger' : b.spent >= b.credits * 0.8 ? 'warning' : 'success'}
            size="large"
          />
          <p className="flex justify-between gap-4 text-ui tabular-nums text-muted">
            <span>
              <span className="font-medium text-ink">{budgetNumber.format(b.spent)}</span> of{' '}
              {budgetNumber.format(b.credits)} AI credits since set · {Math.round((b.spent / b.credits) * 100)}%
            </span>
            <span className="shrink-0">stops at {budgetNumber.format(b.credits)}</span>
          </p>
        </>
      ) : null}
      {b?.quota_percent ? (
        <>
          <Meter
            aria-hidden="true"
            label="Account quota used"
            value={b.quota_used ?? 0}
            max={b.quota_percent}
            tone="neutral"
            size="small"
          />
          <p className="flex justify-between gap-4 text-caption tabular-nums text-muted">
            <span>
              Account quota {b.quota_used === undefined ? 'not read yet' : `${formatCredits(b.quota_used)}% used`}
            </span>
            <span className="shrink-0">stops at {b.quota_percent}%</span>
          </p>
        </>
      ) : null}
      {!set && (
        <p className="text-ui text-muted">
          No limit. Set how many AI credits this thread may still spend, or at what account quota it stops.
        </p>
      )}
      {b?.wrapping_up ? (
        <Note tone="warn" role="status" className="mt-2">
          Budget reached: the thread is wrapping up. A tool already running finishes; UAM denies new ones and has the
          agent write a handoff.
        </Note>
      ) : (
        b?.reached && (
          <Note tone="warn" role="status" className="mt-2">
            Budget reached:{' '}
            {session.handoff ? 'the handoff is at the end of the conversation.' : 'UAM stopped this thread.'} Raise or
            remove the budget to send more.
          </Note>
        )
      )}
      {editing && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={onSubmit}>
          {/* One grid, so both fields line up whatever their labels' widths. */}
          <div className="grid grid-cols-[auto_6rem_1fr] items-center gap-x-2 gap-y-2 text-ui text-body">
            <label htmlFor={`${id}-credits`}>Stop after</label>
            <Input
              id={`${id}-credits`}
              inputMode="decimal"
              className="tabular-nums"
              placeholder="No limit"
              value={credits}
              aria-invalid={!(parsed.credits >= 0)}
              onChange={(e) => setCredits(e.target.value)}
            />
            <span className="min-w-0">more AI credits</span>
            <label htmlFor={`${id}-quota`}>Stop at</label>
            <Input
              id={`${id}-quota`}
              inputMode="decimal"
              className="tabular-nums"
              placeholder="No limit"
              value={quota}
              aria-invalid={!(parsed.quota_percent >= 0 && parsed.quota_percent <= 100)}
              onChange={(e) => setQuota(e.target.value)}
            />
            <span className="min-w-0">% account quota used</span>
          </div>
          <p className="text-caption text-muted">
            Near the limit the agent is told to wrap up. At it, UAM denies new tools and has the agent write a handoff,
            then holds the thread. Changing the budget counts AI credits from then.
          </p>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={saving || invalid || (parsed.credits === 0 && parsed.quota_percent === 0)}
            >
              Set budget
            </Button>
            {b && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  setCredits('');
                  setQuota('');
                  save({ credits: 0, quota_percent: 0 });
                }}
              >
                Remove
              </Button>
            )}
          </div>
          {error && (
            <Note tone="error" role="alert">
              {error}
            </Note>
          )}
        </form>
      )}
    </PanelSection>
  );
}

/**
 * The Tools panel's Usage tab: the budget first, then the figures for this Thread and four folded breakdowns. Mounted
 * only while shown. The native metrics live only inside the open reader: close/navigation aborts and drops them, and
 * they are read again when the Thread's pushed usage, context report or state changes, so the counts stay current.
 */
export function UsageTab({ session }: Readonly<{ session: SessionDetail }>) {
  const api = useApi();
  const { meta } = useApp();
  // The picker's name for a reported model id; the raw id stays in the tooltip.
  const named = (id: string) => (
    <span key={id} title={id}>
      {modelDisplayName(meta, id)}
    </span>
  );
  const inactive = readOnly(session);
  // A draft (NewTaskPane) has no id yet: it is not closed, it has not started.
  const native = !!session.capabilities.usage_metrics && !!session.id && session.open && !inactive;
  const [read, setSnapshot] = useState<TaskUsageMetrics | null>(null);
  // A read taken while the Thread was open is not shown once it closes.
  const snapshot = native ? read : null;
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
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
  }, [api, session.id, native, attempt, live]);
  const { supported, split, error: splitError } = useTimeSplit(session);
  const refresh = () => {
    setSnapshot(null);
    setError('');
    setAttempt((n) => n + 1);
  };
  const loading = native && !snapshot && !error;
  const metric = (value: (s: TaskUsageMetrics) => ReactNode, sub?: (s: TaskUsageMetrics) => ReactNode) =>
    snapshot
      ? { value: value(snapshot), sub: sub?.(snapshot) }
      : { value: loading ? '…' : 'Not available', muted: true };
  const part = (n: number | undefined, words: string) =>
    n === undefined ? undefined : (
      <>
        <Num value={n} /> {words}
      </>
    );
  const pct = split && shares(split);
  const times = split &&
    !splitError &&
    split.model_ms !== null && [
      { label: 'Model', value: split.model_ms, valueText: time(split.model_ms) },
      { label: 'Tools', value: split.local_ms, valueText: time(split.local_ms) },
      ...(split.waiting_ms >= 1000
        ? [{ label: 'Waited for you', value: split.waiting_ms, valueText: time(split.waiting_ms) }]
        : []),
    ];
  const timed = (ms: number | null, sub: string) =>
    !supported || splitError
      ? { value: 'Not available', muted: true }
      : !split
        ? { value: '…', muted: true }
        : ms === null
          ? { value: 'Not recorded', muted: true, sub }
          : { value: time(ms), sub };
  // With no native read (a closed or inactive Thread), the tokens come from the Thread's session log, the time split's read.
  const logged = native ? undefined : split?.tokens;
  const tokens = (key: 'input' | 'output', sub: 'cache_read' | 'reasoning', words: string) =>
    logged
      ? { value: count(logged[key]), sub: part(logged[sub], words) }
      : metric(
          (s) => count(total(s.models, key)),
          (s) => part(total(s.models, sub), words),
        );
  const item = (
    label: string,
    { value, sub, muted }: { value: ReactNode; sub?: ReactNode; muted?: boolean },
    part?: 1 | 2 | 3,
  ) => ({
    key: label,
    label: (
      <>
        {part && times && <MeterColor part={part} tone="neutral" />}
        {label}
      </>
    ),
    value: (
      <span className="flex flex-wrap items-baseline justify-end gap-x-2 tabular-nums">
        <strong className={muted ? 'text-muted' : 'text-ink'}>{value}</strong>
        {sub && <span className="text-caption text-muted">{sub}</span>}
      </span>
    ),
  });
  const summary = [
    item('AI credits', {
      value: session.usage ? units(session.usage.ai_units) : 'Not reported yet',
      muted: !session.usage,
      sub: snapshot && plural(snapshot.user_requests, 'request'),
    }),
    item(
      'Model time',
      timed(split?.model_ms ?? null, `${plural(split?.model_calls ?? 0, 'call')}${pct ? ` · ${pct.model}%` : ''}`),
      1,
    ),
    item(
      'Local time',
      timed(split?.local_ms ?? 0, `${plural(split?.local_runs ?? 0, 'run')}${pct ? ` · ${pct.local}%` : ''}`),
      2,
    ),
    ...(split && split.waiting_ms >= 1000 && !splitError
      ? [item('Waited for you', { value: time(split.waiting_ms), sub: plural(split.waits, 'request') }, 3)]
      : []),
    item('Tokens in', tokens('input', 'cache_read', 'from cache')),
    item('Tokens out', tokens('output', 'reasoning', 'reasoning')),
    item(
      'Code',
      metric(
        (s) => plural(s.code_changes.files, 'file'),
        (s) => <LineCounts additions={s.code_changes.added} deletions={s.code_changes.removed} />,
      ),
    ),
  ];
  const tokenTypes = snapshot
    ? [
        ...snapshot.token_details.map((row) => [row.type, count(row.tokens)] as const),
        ...snapshot.models.flatMap((m) =>
          m.token_details.map(
            (row) => [`${modelDisplayName(meta, m.model)} · ${row.type}`, count(row.tokens)] as const,
          ),
        ),
      ]
    : [];
  return (
    <>
      {session.id && !inactive && <Budget session={session} />}
      <PanelSection
        label="This thread"
        action={
          <Button size="sm" variant="subtle" onClick={refresh} disabled={!snapshot && !error}>
            Refresh
          </Button>
        }
      >
        {times && times.some((t) => t.value > 0) && (
          <ShareMeter tone="neutral" label="Time in this thread" parts={times} />
        )}
        <DescriptionList compact items={summary} />
        {split && split.waiting_ms >= 1000 && pct && !splitError && (
          <p className="text-caption text-muted">The percentages exclude time waiting for you.</p>
        )}
        {session.capabilities.usage_metrics &&
          (!session.id ? (
            <p className="text-caption text-muted">Native usage metrics are reported once the thread starts.</p>
          ) : !session.open || inactive ? (
            <p className="text-caption text-muted">
              Native usage metrics are unavailable for a closed or inactive thread
              {logged ? '; tokens are from the session log' : ''}.
            </p>
          ) : (
            error && (
              <p role="status" className="text-caption text-muted">
                {error}
              </p>
            )
          ))}
        {splitError && <p className="text-caption text-muted">{splitError}</p>}
        {snapshot?.current_model && (
          <p title={snapshot.current_model} className="break-words text-caption text-muted">
            Current model: {ranModelName(meta, session.model, snapshot.current_model)}
          </p>
        )}
        {snapshot && (
          <p className="text-caption text-muted">
            Native AI credits {units(snapshot.ai_units)} · Premium request cost{' '}
            {requestCost.format(snapshot.premium_request_cost)} · Model API time {duration(snapshot.api_duration_ms)}
          </p>
        )}
        {snapshot?.truncated && (
          <p className="text-caption text-muted">
            Some breakdown rows are not shown. Reported session counters are unchanged.
          </p>
        )}
      </PanelSection>
      {(snapshot || split) && (
        <div className="flex flex-col">
          {snapshot && (
            <PanelFold label="By model" end={plural(snapshot.models.length, 'model')}>
              {snapshot.models.length ? (
                <UsageTable
                  caption="Usage by model"
                  head={['Model', 'Requests', premium, 'AI credits', 'In', 'Out']}
                  rows={snapshot.models.map((m) => [
                    named(m.model),
                    count(m.requests),
                    requestCost.format(m.premium_request_cost),
                    units(m.ai_units),
                    count(m.input),
                    count(m.output),
                  ])}
                />
              ) : (
                <p className="text-caption text-muted">No model metrics reported.</p>
              )}
              {snapshot.models.map(
                (m) =>
                  m.cache_expires_at && (
                    <p key={m.model} className="mt-1 text-caption text-muted">
                      {named(m.model)}: last reported prompt cache expiry{' '}
                      {new Date(m.cache_expires_at).toLocaleString()}
                    </p>
                  ),
              )}
            </PanelFold>
          )}
          {snapshot && (
            <PanelFold label="By agent" end={plural(snapshot.agents.length, 'agent')}>
              {snapshot.agents.length ? (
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
                    <p className="mt-1 text-caption text-muted">
                      Copilot reports all subagents of one type together, in one row.
                    </p>
                  )}
                </>
              ) : (
                <p className="text-caption text-muted">No agent metrics reported.</p>
              )}
            </PanelFold>
          )}
          {split && split.tools.length > 0 && (
            <PanelFold label="Local time by tool" end={plural(split.tools.length, 'tool')}>
              <ToolTimes split={split} />
            </PanelFold>
          )}
          {snapshot && (
            <PanelFold label="Tokens" end="by model and type">
              {snapshot.models.length > 0 && (
                <UsageTable
                  caption="Tokens by model and type"
                  head={['Model', 'In', 'Out', 'Cache read', 'Cache write', 'Reasoning']}
                  rows={snapshot.models.map((m) => [
                    named(m.model),
                    count(m.input),
                    count(m.output),
                    count(m.cache_read),
                    count(m.cache_write),
                    count(m.reasoning),
                  ])}
                />
              )}
              <div className="mt-2">
                <Counts
                  rows={[
                    ...tokenTypes,
                    ['Latest main input tokens', count(snapshot.last_input)],
                    ['Latest main output tokens', count(snapshot.last_output)],
                  ]}
                />
              </div>
            </PanelFold>
          )}
        </div>
      )}
    </>
  );
}
