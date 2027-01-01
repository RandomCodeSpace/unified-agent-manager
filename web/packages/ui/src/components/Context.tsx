// What fills the context of the open conversation, on the page "Context and usage": the bar with its parts, where it
// compacts, Compact now, and the details, which are read as their fold opens.
import { DescriptionList, Group, MeterColor, ShareMeter, Text, InfoTip } from '@nodaic/ui';
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import {
  DEFAULT_COMPACT_THRESHOLD,
  LIVE,
  describeError,
  newRequestId,
  ranModelName,
  type ContextAttribution,
  type Model,
  type SessionDetail,
} from '../api';
import { contextText, estimateTurnCost, formatCount, formatCredits } from '../lib/cost';
import { plural } from '../lib/plural';
import { Num, useApp, useSettings } from './common';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { Facts, ItemFold, Quiet } from './workColumn/facts';

const tokens = (n: number) => (
  <>
    <Num value={n} /> tokens
  </>
);

/** Names and what each one takes. */
function Amounts({
  label,
  rows,
}: Readonly<{
  label: string;
  rows: readonly { key: string; name: ReactNode; note?: ReactNode; amount: ReactNode }[];
}>) {
  return (
    <DescriptionList
      aria-label={label}
      orientation="between"
      items={rows.map(({ key, name, note, amount }) => ({
        key,
        label: (
          <>
            {name}
            {note && (
              <Text as="div" size="xs" tone="neutral">
                {note}
              </Text>
            )}
          </>
        ),
        value: <Text tone="neutral">{amount}</Text>,
      }))}
    />
  );
}

/** Native entries overlap their parents. Grouping is for navigation, never an additive rollup. */
function Sources({ attribution }: Readonly<{ attribution: ContextAttribution }>) {
  const groups = new Map<string, ContextAttribution['entries']>();
  const names = new Map(attribution.entries.map((entry) => [entry.id, entry.label || entry.kind || 'Source']));
  for (const entry of attribution.entries) {
    const kind = entry.kind || 'Other';
    groups.set(kind, [...(groups.get(kind) ?? []), entry]);
  }
  return (
    <>
      <Quiet>
        The rows overlap{' '}
        <InfoTip label="why the rows overlap">
          A source includes those inside it, so the sum is more than the total.
        </InfoTip>
      </Quiet>
      {[...groups].map(([kind, entries]) => (
        <ItemFold key={kind} label={kind} right={entries.length} openAtStart={groups.size === 1}>
          <Amounts
            label={kind}
            rows={entries.map((entry) => ({
              key: entry.id,
              name: entry.label || entry.kind || 'Source',
              note: entry.parent_id && `Included in ${names.get(entry.parent_id) || 'another source'}`,
              amount: tokens(entry.tokens),
            }))}
          />
        </ItemFold>
      ))}
      {!attribution.entries.length && <Quiet>No source entries reported.</Quiet>}
      {attribution.truncated && <Quiet>Some source entries are not shown. The reported total remains unchanged.</Quiet>}
    </>
  );
}

/** Read as its fold opens and when `key` changes, never polled. */
function useContextLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const read = useEffectEvent(load);
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setData(next);
          setError('');
        }
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err));
      },
    );
    return () => controller.abort();
  }, [key]);
  return { data, error };
}

function Heaviest({ session, version }: Readonly<{ session: SessionDetail; version: number }>) {
  const api = useApi();
  const { data, error } = useContextLoad(
    (signal) => api.contextHeaviest(session.id, signal),
    `${session.id}:${version}`,
  );
  if (error || data === undefined || !data?.messages.length)
    return (
      <Quiet role="status">
        {error || (data === undefined ? 'Loading the largest messages…' : 'No messages reported.')}
      </Quiet>
    );
  return (
    <Amounts
      label="Largest messages"
      rows={data.messages.map((m) => ({
        key: m.id,
        name: m.label || m.role || 'Message',
        amount: tokens(m.tokens),
      }))}
    />
  );
}

const LOCATIONS: Record<string, string> = {
  repository: 'Repository',
  user: 'User',
  'working-directory': 'Working directory',
  plugin: 'Plugin',
};

/**
 * What every model call carries before the conversation: MCP tool definitions per server and the loaded instruction
 * files. A half the runtime cannot report is left out, not shown as an error.
 */
function Prefix({ session }: Readonly<{ session: SessionDetail }>) {
  const api = useApi();
  const { data, error } = useContextLoad((signal) => api.contextPrefix(session.id, signal), session.id);
  if (error || !data) return <Quiet role="status">{error || 'Loading what each request carries…'}</Quiet>;
  const { mcp_servers: servers, instructions } = data;
  return (
    <>
      {servers && (
        <section aria-label="MCP tool cost" className="flex flex-col">
          <Quiet>
            {servers.length ? (
              <>
                In every model call{' '}
                <InfoTip label="what is in every model call">
                  The definitions of these tools. A tool on demand costs nothing until it is used.
                </InfoTip>
              </>
            ) : (
              "No MCP tools in this thread's tool set."
            )}
          </Quiet>
          {servers.map((server) => (
            <ItemFold key={server.name} label={`${server.name} (${server.tools.length})`} right={tokens(server.tokens)}>
              <Amounts
                label={`${server.name} tools`}
                rows={server.tools.map((tool) => ({
                  key: tool.name,
                  name: tool.name,
                  amount: tool.deferred ? 'On demand' : tokens(tool.tokens),
                }))}
              />
            </ItemFold>
          ))}
        </section>
      )}
      {instructions && (
        <section aria-label="Instruction files" className="flex flex-col gap-1.5">
          {instructions.length ? (
            <Amounts
              label="Instruction files"
              rows={instructions.map((file, i) => ({
                key: `${file.path}\u0000${i}`,
                name: file.path || file.label || 'Instructions',
                note: `${LOCATIONS[file.location] ?? file.location}${file.conditional ? ', only for matching files' : ''}`,
                amount: (
                  <>
                    <Num value={file.chars} /> chars
                  </>
                ),
              }))}
            />
          ) : (
            <Quiet>No instruction files loaded.</Quiet>
          )}
        </section>
      )}
      {data.truncated && <Quiet>Some prompt prefix entries are not shown.</Quiet>}
    </>
  );
}

/** Runs the Thread's own `/compact` command (the CLI's command calls the same history.compact RPC). */
function CompactNow({
  session,
  total,
  onDone,
}: Readonly<{ session: SessionDetail; total: number; onDone: () => void }>) {
  const api = useApi();
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState('');
  const turn = LIVE.includes(session.state) || !!session.compacting;
  async function run() {
    setRunning(true);
    setNote('');
    try {
      const sub = await api.command(session.id, 'compact', '', newRequestId());
      if (sub.status === 'accepted') {
        const after = await api.contextBreakdown(session.id).catch(() => undefined);
        const now = (after?.info ?? after?.attribution)?.total_tokens;
        setNote(
          now === undefined
            ? 'Compacted.'
            : `Compacted: ${formatCount(total)} → ${formatCount(now)} tokens in context.`,
        );
        onDone();
      } else setNote(sub.error || 'The compaction outcome is unknown.');
    } catch (err: unknown) {
      setNote(describeError(err));
    } finally {
      setRunning(false);
    }
  }
  return (
    <>
      <Tip label="Summarizes older messages, which uses model tokens. Between turns only.">
        <Button
          size="sm"
          variant="secondary"
          className="justify-self-start"
          disabled={turn || running}
          onClick={() => void run()}
        >
          {running ? 'Compacting…' : 'Compact now'}
        </Button>
      </Tip>
      {turn && <Quiet>Compact now waits for the end of the turn.</Quiet>}
      {note && <Quiet role="status">{note}</Quiet>}
    </>
  );
}

/**
 * The parts of the context, read as the page opens and again when the pushed report or the state changes, so that they
 * stay current. Closing the page, another conversation or another selection ends the read.
 */
function useBreakdown(session: SessionDetail, asked: number) {
  const api = useApi();
  const [view, setView] = useState<{ attribution?: ContextAttribution } | null>(null);
  const [error, setError] = useState('');
  const reads = !!session.capabilities.context_breakdown;
  const live = [session.context?.used, session.context?.limit, session.state, session.compacting].join('\u0000');
  useEffect(() => {
    if (!session.open || !reads) return;
    const controller = new AbortController();
    api.contextBreakdown(session.id, true, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setView(data);
          setError('');
        }
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err));
      },
    );
    return () => controller.abort();
  }, [api, session.id, session.open, reads, live, asked]);
  if (!reads) return { status: '' };
  if (!session.open) return { status: 'The parts are not available for a closed conversation.' };
  if (error) return { status: error };
  if (!view) return { status: 'Reading the parts…' };
  const shown = view.attribution;
  return { shown, status: shown ? '' : 'This conversation has not reported its context yet.' };
}

/** From light to dark: what grows is the last one, beside the free part. */
const PARTS = [
  ['System prompt', 'system_prompt', 5],
  ['Custom instructions', 'custom_instructions', 4],
  ['System tools', 'system_tools', 3],
  ['MCP tools', 'mcp_tools', 2],
  ['Messages', 'messages', 1],
] as const;

export function ContextPart({
  session,
  model,
  asked,
}: Readonly<{ session: SessionDetail; model?: Model; /** Counts the presses on Refresh. */ asked: number }>) {
  const settings = useSettings();
  const { shown, status } = useBreakdown(session, asked);
  const context = session.context && session.context.limit > 0 ? session.context : undefined;
  // The composer's meter counts against the live usage report's window; the bar uses it too, so the two agree.
  const limit = context?.limit || shown?.limit || 0;
  const used = shown?.total_tokens ?? context?.used ?? 0;
  // What the open conversation uses, else the setting that it will open with. The CLI's own threshold wins over both.
  const threshold = session.compact_threshold ?? settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD;
  const compactAt = shown?.compaction_threshold || Math.round((limit * threshold) / 100);
  // Each Compact now and each turn's end reads the largest messages again.
  const [reads, setReads] = useState(0);
  const again = () => setReads((n) => n + 1);
  const running = LIVE.includes(session.state);
  const [wasRunning, setWasRunning] = useState(running);
  if (running !== wasRunning) {
    setWasRunning(running);
    if (!running) again();
  }
  const { prompt, cached } = session.context ?? {};
  return (
    <Group
      size="pane"
      level={3}
      role="region"
      title="Context"
      aside={
        <bdi>
          {limit > 0 ? (
            <>
              <Num value={used} /> of {tokens(limit)}
            </>
          ) : shown ? (
            <>{tokens(used)}, limit not reported</>
          ) : (
            'Not reported yet'
          )}
        </bdi>
      }
    >
      {limit > 0 && (
        <ShareMeter
          label={`Context, ${contextText({ used, limit })}`}
          tone="neutral"
          parts={[
            ...(shown
              ? PARTS.map(([label, key, shade]) => ({ label, value: shown.categories[key], shade }))
              : [{ label: 'Used', value: used }]),
            { label: 'Free', value: Math.max(0, limit - used), free: true as const },
          ]}
          limit={compactAt}
          limitTone="attention"
        />
      )}
      {shown && (
        <Facts
          rows={PARTS.map(([label, key, shade]) => ({
            label,
            mark: <MeterColor shade={shade} tone="neutral" />,
            value: <Num value={shown.categories[key]} />,
          }))}
        />
      )}
      {(limit > 0 || prompt !== undefined) && (
        <Quiet>
          {limit > 0 && (
            <>
              Compacts at <Num value={compactAt} />.{' '}
            </>
          )}
          {prompt !== undefined && (
            <>
              Latest prompt <Num value={prompt} />
              {cached !== undefined && (
                <>
                  , <Num value={cached} /> of it from the cache
                </>
              )}
              .
            </>
          )}
        </Quiet>
      )}
      {status && <Quiet role="status">{status}</Quiet>}
      {shown && (
        <>
          <CompactNow session={session} total={shown.total_tokens} onDone={again} />
          <ItemFold label="Context in detail">
            <Detail session={session} model={model} shown={shown} reads={reads} />
          </ItemFold>
        </>
      )}
    </Group>
  );
}

function Detail({
  session,
  model,
  shown,
  reads,
}: Readonly<{ session: SessionDetail; model?: Model; shown: ContextAttribution; reads: number }>) {
  const { meta } = useApp();
  const cost = estimateTurnCost(model, session.context, session.context_size);
  return (
    <>
      <Facts
        rows={[
          ...(shown.model
            ? [
                {
                  label: 'Counted for',
                  value: <span title={shown.model}>{ranModelName(meta, session.model, shown.model)}</span>,
                },
              ]
            : []),
          { label: 'Effective prompt budget', value: <Num value={shown.prompt_token_limit} /> },
          { label: 'Output and compaction buffer', value: <Num value={shown.buffer_tokens} /> },
          { label: 'Free space', value: <Num value={shown.categories.free_space} /> },
        ]}
      />
      <Quiet>
        {plural(shown.compactions, 'compaction')} reported{' '}
        <InfoTip label="the numbers">
          The ring of the message field counts from the latest usage report, so it can differ from the sum of the parts.
        </InfoTip>
      </Quiet>
      {cost !== null && session.context && (
        <Quiet>
          ≈ <Num value={cost} format={formatCredits} /> AI credits for the input of one request{' '}
          <InfoTip label="the estimate">
            For the context of now. A message makes one or more requests. Cached tokens count with the price for a read
            from the cache. The real cost can differ.
          </InfoTip>
        </Quiet>
      )}
      <ItemFold label="Sources" right={shown.entries.length}>
        <Sources attribution={shown} />
      </ItemFold>
      <ItemFold label="MCP tools and instruction files">
        <Prefix session={session} />
      </ItemFold>
      <ItemFold label="Largest messages">
        <Heaviest session={session} version={reads} />
      </ItemFold>
    </>
  );
}
