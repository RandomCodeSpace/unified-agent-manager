import { MessagesSquare, Minus, Plus } from 'lucide-react';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import {
  LIVE,
  describeError,
  type MessagePair,
  type PeerMessage,
  type PeerStatus,
  type SessionDetail,
  type SessionSummary,
} from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { Summary } from './common';
import { TaskList, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Meter } from './ui/meter';
import { PanelHead } from './ui/panel';
import { AnchoredReader } from './ui/reader';

/** The pairs of Threads that message each other (`message_pairs`), from the app state. */
export const MessagePairsContext = createContext<MessagePair[]>([]);

/** Messages that settling or archiving a Thread of their pair left undelivered (`message_outcomes`), from the app state. */
export const MessageOutcomesContext = createContext<PeerMessage[]>([]);

const reasons = (limit: number): Record<NonNullable<MessagePair['held']>['reason'], string> => ({
  first: 'The first message between these threads waits for you.',
  limit: `These threads used the deliveries you allowed. Allow covers ${limit} more.`,
  link: 'One of these threads runs unattended (Allow all, Assisted or autopilot): link them to let messages through.',
});

const STATUS: Record<PeerStatus, string> = {
  held: 'waiting for you',
  queued: 'queued',
  working: 'being answered',
  replying: 'reply queued',
  replied: 'replied',
  stopped: 'stopped, no reply',
  failed: 'failed, no reply',
  interrupted: 'interrupted, no reply',
  cancelled: 'removed from the queue',
  declined: 'declined',
  undelivered: 'not delivered',
};

/** How many deliveries an allowance covers: even, 2 to 40, 6 unless the owner changes it. */
export const LIMIT_MIN = 2;
export const LIMIT_MAX = 40;
const LIMIT_DEFAULT = 6;

const SUFFIX: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
const ordinal = (n: number) => `${n}${SUFFIX[new Intl.PluralRules('en', { type: 'ordinal' }).select(n)]}`;

/**
 * The Thread `id`'s pairs (a pending pair only while it holds a message) and the messages a dropped pair left
 * undelivered; `count` is both, `waiting` the pairs holding a message: the strip's badge.
 */
export function useLinks(id: string) {
  const records = useContext(MessagePairsContext).filter(
    (p) => (p.a === id || p.b === id) && (p.state !== 'pending' || !!p.held),
  );
  const outcomes = useContext(MessageOutcomesContext).filter((o) => o.from === id || o.to === id);
  const pairs = records.filter((p) => p.state !== 'unlinked');
  const ended = records.flatMap((p) => {
    if (p.state === 'unlinked') return [p];
    const last = p.messages.findIndex((m) => m.id === p.ended_through);
    return last < 0 ? [] : [{ ...p, messages: p.messages.slice(0, last + 1) }];
  });
  return {
    pairs,
    ended,
    outcomes,
    available: !!(records.length || outcomes.length),
    count: pairs.length + outcomes.length,
    waiting: pairs.filter((p) => p.held).length,
  };
}

/** "3" or "3 · 1 waiting". */
export const linkWords = (count: number, waiting: number) => (waiting ? `${count} · ${waiting} waiting` : `${count}`);

/**
 * The strip's reader of the Thread's linked threads: a held message with its allowance and Deny / Allow, each allowed
 * pair with its deliveries (the limit a stepper), where its message stands and Deny, each declined pair with Reset,
 * then each message a dropped pair left undelivered. Beside `anchor`, or on a phone (`phone`) the bottom sheet.
 */
export function LinkedReader({
  id,
  open,
  phone,
  anchor,
  session,
  onClose,
  onClosed,
}: Readonly<{
  id: string;
  open: boolean;
  phone: boolean;
  anchor: HTMLElement;
  session: SessionDetail;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { pairs, ended, outcomes, count, waiting } = useLinks(session.id);
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={phone}
      anchor={anchor}
      side="top"
      align="end"
      label="Linked threads"
      className="w-[440px]"
      initialFocus={heading}
      finalFocus={() => anchor}
      onClose={onClose}
      onClosed={onClosed}
    >
      {(close) => (
        <div className="flex min-h-0 flex-col">
          <PanelHead className={cn('pt-2 pb-2 pl-4', phone ? 'pr-2' : 'pr-3')}>
            <div className="flex min-h-7 min-w-0 items-center gap-2">
              <MessagesSquare aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <h2 ref={heading} tabIndex={-1} className="min-w-0 truncate text-title text-ink outline-hidden">
                Linked threads
              </h2>
              <span className="min-w-0 flex-1 truncate text-caption tabular-nums text-muted">
                {linkWords(count, waiting)}
              </span>
              {close}
            </div>
          </PanelHead>
          <ul className="flex min-h-0 flex-col divide-y divide-hairline overflow-y-auto overscroll-contain">
            {pairs.map((p) =>
              p.held ? (
                <HeldMessage key={p.held.id} pair={p} self={session.id} />
              ) : (
                <PairRow key={p.id} pair={p} session={session} />
              ),
            )}
            {outcomes.map((o) => (
              <OutcomeRow key={o.id} outcome={o} self={session.id} />
            ))}
            {ended.length > 0 && (
              <li>
                <details>
                  <Summary className="mx-0 px-4 py-2.5 text-ui text-body">Ended</Summary>
                  <ul className="divide-y divide-hairline">
                    {ended.map((p) => (
                      <EndedPair key={p.id} pair={p} self={session.id} />
                    ))}
                  </ul>
                </details>
              </li>
            )}
          </ul>
          <p className="shrink-0 bg-sunken px-4 py-2.5 text-caption text-muted">
            A message and its reply each use one delivery.
          </p>
        </div>
      )}
    </AnchoredReader>
  );
}

function EndedPair({ pair, self }: Readonly<{ pair: MessagePair; self: string }>) {
  const api = useApi();
  const { busy, error, run } = useRowAction();
  const name = useThreadName();
  const other = pair.a === self ? pair.b : pair.a;
  return (
    <li className="flex flex-col gap-1 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <ThreadButton id={other} name={name(other)} className="truncate text-ui text-ink" />
        <Chip fill="outline">unlinked</Chip>
        {pair.state === 'unlinked' && (
          <Button
            size="xs"
            variant="secondary"
            className="ml-auto"
            loading={busy === 'reset'}
            disabled={!!busy}
            onClick={() => void run('reset', () => api.messagePair(pair.id, 'reset'))}
          >
            Reset
          </Button>
        )}
      </div>
      <ol className="text-caption text-muted">
        {pair.messages.map((m) => (
          <li key={m.id}>
            {m.from === self ? 'Sent' : 'Received'} · <span>{STATUS[m.status]}</span>
            {m.detail && ` · ${m.detail}`}
          </li>
        ))}
      </ol>
      <RowError error={error} />
    </li>
  );
}

function OutcomeRow({ outcome, self }: Readonly<{ outcome: PeerMessage; self: string }>) {
  const name = useThreadName();
  const sent = outcome.from === self;
  const other = sent ? outcome.to : outcome.from;
  return (
    <li className="px-4 py-2.5 text-caption text-muted">
      Message {sent ? 'to' : 'from'} <ThreadButton id={other} name={name(other)} /> · Not delivered: {outcome.detail}
    </li>
  );
}

function useThreadName() {
  const { sessions } = useContext(TaskList);
  return (id: string) => {
    const s = sessions.find((x) => x.id === id);
    return s ? s.name || s.title || 'Untitled thread' : 'another thread';
  };
}

/** No person decides the Thread's permission requests, as the service judges it: its messages need a linked pair. A Thread missing from the list is not judged here; the service's answer to Allow decides. */
export function unattended(s: SessionSummary | undefined): boolean {
  return !!s && (s.mode === 'yolo' || s.mode === 'assisted' || !!s.mode_unknown || s.execution?.mode === 'autopilot');
}

/** One row's calls: which runs (`busy`) and why the last failed. */
function useRowAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, call: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await call();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

/** The held message's two Threads: each name with its Project, and a short ID when the names alone collide. */
function usePairLabels(from: string, to: string) {
  const { sessions, projects } = useContext(TaskList);
  const name = useThreadName();
  const project = (id: string) => {
    const s = sessions.find((x) => x.id === id);
    return projects.find((p) => p.id === s?.project_id)?.name ?? 'an unknown project';
  };
  const same = name(from) === name(to) && project(from) === project(to);
  const label = (id: string) => (same ? `${name(id)} · ${id.slice(0, 8)}` : name(id));
  return { label, project };
}

function ThreadButton({ id, name, className }: Readonly<{ id: string; name: string; className?: string }>) {
  const actions = useTaskActions();
  return (
    <button
      type="button"
      className={cn('underline decoration-hairline-strong underline-offset-2 hover:text-ink', className)}
      onClick={() => actions.select(id)}
    >
      {name}
    </button>
  );
}

/** An even number of deliveries, LIMIT_MIN to LIMIT_MAX, in steps of two. */
function Stepper({
  value,
  label,
  disabled,
  onChange,
}: Readonly<{ value: number; label: string; disabled?: boolean; onChange: (n: number) => void }>) {
  const down = Math.max(LIMIT_MIN, value + (value % 2) - 2);
  const up = Math.min(LIMIT_MAX, value - (value % 2) + 2);
  return (
    <span role="group" aria-label={label} className="flex h-7 shrink-0 items-center rounded-sm bg-fill">
      <Button
        size="icon-sm"
        variant="subtle"
        aria-label="Fewer"
        disabled={disabled || value <= LIMIT_MIN}
        onClick={() => onChange(down)}
      >
        <Minus />
      </Button>
      <output className="min-w-[3ch] text-center text-ui tabular-nums text-ink">{value}</output>
      <Button
        size="icon-sm"
        variant="subtle"
        aria-label="More"
        disabled={disabled || value >= LIMIT_MAX}
        onClick={() => onChange(up)}
      >
        <Plus />
      </Button>
    </span>
  );
}

function RowError({ error }: Readonly<{ error: string | null }>): ReactNode {
  return (
    error && (
      <p role="alert" className="text-caption text-error">
        {error}
      </p>
    )
  );
}

function HeldMessage({ pair, self }: Readonly<{ pair: MessagePair; self: string }>) {
  const held = pair.held!;
  const api = useApi();
  const { label, project } = usePairLabels(held.from, held.to);
  const { busy, error, run } = useRowAction();
  const [limit, setLimit] = useState(LIMIT_DEFAULT);
  const confirm = useConfirm<true>();
  const { sessions } = useContext(TaskList);
  const link = !pair.linked && [held.from, held.to].some((id) => unattended(sessions.find((s) => s.id === id)));
  const sent = held.from === self;
  const other = sent ? held.to : held.from;
  const allow = (linked: boolean) => run('allow', () => api.messagePair(pair.id, 'allow', linked, limit, held.id));
  return (
    <li
      className="flex flex-col gap-2 bg-attention-wash px-4 py-3"
      aria-label={`Message waiting ${sent ? 'to' : 'from'} ${label(other)}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-body">
        <Chip tone="attention" className="bg-raised">
          Message waiting
        </Chip>
        <span className="min-w-0 flex-1 truncate">
          {sent ? 'to' : 'from'} <ThreadButton id={other} name={label(other)} className="text-ink" />{' '}
          <span className="text-muted">({project(other)})</span>
        </span>
        {pair.linked && (
          <Chip tone="success" fill="well">
            linked
          </Chip>
        )}
      </div>
      <pre
        translate="no"
        className="max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
      >
        {held.text}
      </pre>
      {/* Only Link and allow lets an unattended pair's message through, the first one too: say why. */}
      <p className="text-caption text-muted">{reasons(limit)[link ? 'link' : held.reason]}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Stepper value={limit} label="Deliveries to allow" disabled={!!busy} onChange={setLimit} />
        <span className="text-caption text-muted">more</span>
        <span className="flex-1" />
        {pair.state === 'allowed' && (
          <Button
            size="sm"
            variant="secondary"
            loading={busy === 'unlink'}
            disabled={!!busy}
            onClick={() => void run('unlink', () => api.messagePair(pair.id, 'unlink'))}
          >
            Unlink
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          loading={busy === 'deny'}
          disabled={!!busy}
          onClick={() => void run('deny', () => api.messagePair(pair.id, 'deny'))}
        >
          Deny
        </Button>
        {link ? (
          <Button
            size="sm"
            variant="primary"
            loading={busy === 'allow'}
            disabled={!!busy}
            onClick={() => confirm.ask(true)}
          >{`Link and allow ${limit}`}</Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            loading={busy === 'allow'}
            disabled={!!busy}
            onClick={() => void allow(false)}
          >{`Allow ${limit}`}</Button>
        )}
      </div>
      <RowError error={error} />
      <AlertDialog
        {...confirm.props}
        className="max-w-88"
        title="Link these threads?"
        description={`${label(held.from)} (${project(held.from)}) and ${label(held.to)} (${project(held.to)}) keep messaging while either runs unattended, so their messages can start actions nobody approves. Deny ends it at any time.`}
        confirmLabel="Link and allow"
        busy={busy !== null}
        onConfirm={() => {
          confirm.close();
          void allow(true);
        }}
      />
    </li>
  );
}

function PairRow({ pair, session }: Readonly<{ pair: MessagePair; session: SessionDetail }>) {
  const api = useApi();
  const name = useThreadName();
  const { busy, error, run } = useRowAction();
  const other = pair.a === session.id ? pair.b : pair.a;
  const thread = <ThreadButton id={other} name={name(other)} className="min-w-0 truncate text-ui text-ink" />;
  if (pair.state === 'denied') {
    return (
      <li className="flex flex-col gap-1 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {thread}
          <span className="flex-1" />
          <Chip fill="outline">declined</Chip>
          <Button
            size="xs"
            variant="secondary"
            className="px-2 text-ui"
            loading={busy === 'reset'}
            disabled={!!busy}
            onClick={() => void run('reset', () => api.messagePair(pair.id, 'reset'))}
          >
            Reset
          </Button>
        </div>
        <RowError error={error} />
      </li>
    );
  }
  // Its message (or the reply to this Thread's) waiting in this Thread's queue: where it stands, and while a turn runs it can go now.
  const queue = session.queue ?? [];
  const at = queue.findIndex((q) =>
    pair.messages.some((m) => q.request_id === `uam-peer-${m.id}` || q.request_id === `uam-reply-${m.id}`),
  );
  const last = pair.messages.at(-1);
  return (
    <li className="flex flex-col gap-1.5 px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {thread}
        {pair.linked && (
          <Chip tone="success" fill="well">
            linked
          </Chip>
        )}
        <span className="flex-1" />
        {at >= 0 ? (
          <Chip tone="accent" fill="well">{`queued · ${ordinal(at + 1)}`}</Chip>
        ) : (
          last &&
          last.status !== 'queued' && (
            <span className="min-w-0 truncate text-caption text-body">
              {STATUS[last.status]}
              {last.detail && <span className="text-muted"> ({last.detail})</span>}
            </span>
          )
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Meter share={pair.limit ? pair.used / pair.limit : 0} fill="bg-accent" className="w-16" />
        <span className="text-caption tabular-nums text-muted">{`${pair.used} of`}</span>
        <Stepper
          value={pair.limit}
          label="Deliveries allowed"
          disabled={!!busy}
          onChange={(n) => void run('limit', () => api.messagePairLimit(pair.id, n))}
        />
        <span className="flex-1" />
        {at >= 0 && LIVE.includes(session.state) && (
          <Button
            size="xs"
            variant="secondary"
            className="px-2 text-ui"
            loading={busy === 'steer'}
            disabled={!!busy}
            onClick={() => void run('steer', () => api.steerQueued(session.id, queue[at].request_id))}
          >
            Send now
          </Button>
        )}
        <Button
          size="xs"
          variant="secondary"
          className="px-2 text-ui"
          loading={busy === 'unlink'}
          disabled={!!busy}
          onClick={() => void run('unlink', () => api.messagePair(pair.id, 'unlink'))}
        >
          Unlink
        </Button>
        <Button
          size="xs"
          variant="secondary"
          className="px-2 text-ui"
          loading={busy === 'deny'}
          disabled={!!busy}
          onClick={() => void run('deny', () => api.messagePair(pair.id, 'deny'))}
        >
          Deny
        </Button>
      </div>
      <RowError error={error} />
    </li>
  );
}
