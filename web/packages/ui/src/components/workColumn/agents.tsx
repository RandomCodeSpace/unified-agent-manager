import { CircleX, History, Square } from 'lucide-react';
import { memo, use, useContext, useId, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, modelName, type ChildThread, type SessionDetail, type Subagent } from '../../api';
import { cn } from '../../lib/cn';
import { fusionStep, phaseCaption, phaseStatus } from '../../lib/fusion';
import { formatMs, uamCallText } from '../../lib/transcript';
import {
  backgroundCommands,
  commandRunning,
  agentCounts,
  agentCountText,
  countParts,
  countSubagents,
  subagentName,
  type BackgroundCommand,
} from '../../lib/subagents';
import { plural } from '../../lib/plural';
import { firstLine } from '../../lib/todos';
import { useApp, useOffScreen, useSecond } from '../common';
import { rowSummary, STATUS_WORD, useActions, useScope } from '../Subagents';
import { TaskList, useTaskActions } from '../taskActions';
import { childRow, type ChildRow } from '../transcript/childThread';
import { Button } from '../ui/button';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { CoveredContext } from '../ui/reader';
import { Tip } from '../ui/tooltip';
import { SECTION, ROW, RIGHT, GLYPH, Head, KeptFold } from './parts';

/** Time since `start` (to `end` once it ended), a second at a time while it runs on screen; still once the column closes or scrolls away. */
function Elapsed({ start, end, running }: Readonly<{ start?: string; end?: string; running: boolean }>) {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const covered = useContext(CoveredContext);
  const off = useOffScreen(el) || covered;
  const now = useSecond(running && !!start && !off);
  const from = start ? Date.parse(start) : Number.NaN;
  const to = running ? now : end ? Date.parse(end) : Number.NaN;
  const ms = to - from;
  return (
    // A running clock is out of the row's name: a screen reader would read the row in focus again each second.
    <span ref={setEl} aria-hidden={running || undefined} className={RIGHT}>
      {Number.isFinite(ms) ? formatMs(Math.floor(Math.max(0, ms) / 1000) * 1000) : ''}
    </span>
  );
}

type Agent =
  | { kind: 'subagent'; s: Subagent }
  | { kind: 'command'; c: BackgroundCommand }
  | { kind: 'thread'; t: ChildRow };
function agentStatus(a: Agent): Subagent['status'] {
  if (a.kind === 'subagent') return a.s.status;
  if (a.kind === 'command') return commandRunning(a.c) ? 'running' : (a.c.status as Subagent['status']);
  if (a.t.running) return 'running';
  if (a.t.failed) return 'failed';
  return a.t.stopped ? 'cancelled' : 'completed';
}

/** "2 finished · 1 stopped", and the commands and threads named beside subagents ("2 finished · 1 command · 1 thread"). */
function endedWords(ended: readonly Agent[]) {
  const of = (kind: Agent['kind']) => ended.filter((a) => a.kind === kind);
  const agents = of('subagent');
  const words = countParts(countSubagents((agents.length ? agents : ended).map((a) => ({ status: agentStatus(a) }))));
  const [commands, threads] = agents.length ? [of('command').length, of('thread').length] : [0, 0];
  return [
    ...words.map((p) => p.text),
    commands > 0 && plural(commands, 'command'),
    threads > 0 && plural(threads, 'thread'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The row of a thread that this one started: its name over its state, or the question it waits on with Answer, and its
 * time. A press opens it, here or on its instance.
 */
function ThreadRow({ t }: Readonly<{ t: ChildRow }>) {
  const actions = useTaskActions();
  return (
    <li className="relative">
      <button type="button" className={ROW} onClick={() => actions.select(t.id)}>
        {t.failed && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate', t.running ? 'text-ink' : 'text-body')}>{t.name}</span>{' '}
          <span
            className={cn('truncate text-meta', t.question ? 'pr-16 text-attention' : 'text-muted')}
            title={t.question || undefined}
          >
            {t.question || `Thread · ${t.state}`}
          </span>
        </span>{' '}
        <Elapsed start={t.started_at} end={t.ended_at} running={t.running} />
        <span className="sr-only">{t.question && `, thread, ${t.state}`}. Open it</span>
      </button>
      {t.question && (
        <Button
          variant="subtle"
          size="xs"
          aria-label={`Answer in ${t.name}`}
          className="absolute right-0 bottom-0.5"
          onClick={() => actions.select(t.id)}
        >
          Answer
        </Button>
      )}
    </li>
  );
}

/** What a running subagent does now, from the scope; the row renders again only when it changes. */
function SubagentLine({ s }: Readonly<{ s: Subagent }>) {
  const words = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  return words ? (
    <span className={cn('truncate text-meta', words.startsWith('Needs ') ? 'text-attention' : 'text-muted')}>
      {uamCallText(words)}
    </span>
  ) : null;
}

/**
 * A background command's row: its description over the command, and its time. A press opens its output, unless the
 * provider keeps none. While it runs, Stop is at the row's end and asks first: it kills the process. A command the
 * provider refused to stop has no Stop, and says so.
 */
function ShellRow({ sessionId, c, locked }: Readonly<{ sessionId: string; c: BackgroundCommand; locked: boolean }>) {
  const api = useApi();
  const actions = useActions();
  const line = useId();
  const item = useRef<HTMLLIElement>(null);
  const confirm = useConfirm<true>();
  const [stop, setStop] = useState<{ step: 'pending' | 'requested' } | { step: 'failed'; error: string } | null>(null);
  const running = commandRunning(c);
  const status = running ? 'running' : (c.status as Subagent['status']);
  const name = c.description || c.command;
  const state = STATUS_WORD[status] ?? status;
  const stoppable = running && !locked && !c.stop_refused;
  const kill = async () => {
    // The stopped command leaves for the finished ones: focus stays in the section.
    const head = item.current?.closest('[data-work-section]')?.querySelector<HTMLElement>('[data-work-head]');
    const own = item.current;
    setStop({ step: 'pending' });
    try {
      await api.cancelBackgroundTask(sessionId, c.id);
      setStop({ step: 'requested' });
      if (document.activeElement === document.body || own?.contains(document.activeElement))
        head?.focus({ preventScroll: true });
    } catch (e) {
      setStop({ step: 'failed', error: describeError(e) });
    }
  };
  const body = (
    <>
      {status === 'failed' && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate', running ? 'text-ink' : 'text-body')}>{name}</span>{' '}
        {c.description && (
          <code translate="no" className={cn('truncate font-mono text-meta text-muted', stoppable && 'pr-4')}>
            {c.command}
          </code>
        )}
      </span>{' '}
      <Elapsed start={c.started_at} end={c.ended_at} running={running} />
    </>
  );
  // Stop sits under the time; a command without a description has one line, so it sits beside it.
  const room = stoppable && !c.description && 'pr-8';
  return (
    <li ref={item} className="relative">
      {c.output_unreadable || !actions ? (
        <div
          role="group"
          aria-label={`Background command ${name}, ${state}`}
          className={cn(ROW, 'hover:bg-transparent', room)}
        >
          {body}
        </div>
      ) : (
        <button
          type="button"
          className={cn(ROW, room)}
          aria-describedby={c.stop_refused && running ? line : undefined}
          onClick={() =>
            actions.output({
              id: `shell:${c.id}`,
              name: 'shell',
              title: c.command,
              text: '',
              markdown: false,
              shell: { sessionId, taskId: c.id },
            })
          }
        >
          {body}
          <span className="sr-only">, background command, {state}. Show its output</span>
        </button>
      )}
      {stoppable && (
        <Tip label={stop?.step === 'requested' ? 'Stop requested' : 'Stop this command'}>
          <Button
            size="icon-sm"
            variant="subtle"
            aria-label={`Stop background command: ${name}`}
            // It asks first: the work column's sheet stays open under the question.
            aria-haspopup="dialog"
            className={cn('absolute -right-1 text-muted', c.description ? 'bottom-0' : 'top-0.5')}
            loading={stop?.step === 'pending'}
            disabled={stop?.step === 'requested'}
            onClick={() => confirm.ask(true)}
          >
            <Square aria-hidden="true" className="!size-3" fill="currentColor" />
          </Button>
        </Tip>
      )}
      {c.stop_refused && running && (
        <p id={line} className="pb-1 text-meta text-muted">
          UAM cannot stop it. It runs until it ends.
        </p>
      )}
      {/* A stop that failed no longer matters once the command has ended. */}
      {stoppable && stop?.step === 'failed' && (
        <p role="alert" className="pb-1 text-meta text-error">
          {stop.error}
        </p>
      )}
      <AlertDialog
        {...confirm.props}
        title={c.description ? `Stop “${c.description}”?` : 'Stop this command?'}
        description="This kills the process. Output it has not written yet is lost, and the agent is not told."
        confirmLabel="Stop command"
        onConfirm={() => {
          confirm.close();
          void kill();
        }}
      >
        <code
          translate="no"
          className="mt-3 block truncate rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
          title={c.command}
        >
          {c.command}
        </code>
      </AlertDialog>
    </li>
  );
}

/**
 * Agents: "3 running · 1 command" in the head, which opens the agents sheet (every run, its tokens and follow-ups, Fusion). One row
 * per subagent and background command: its name, a quiet line of what it does now, and its time at the right. Running
 * first, failed next (its reason under it), then the finished ones folded. A subagent opens in the Conversation pane, a
 * command its output; a running command has its Stop on the row, a subagent on its view and in the sheet. While a turn runs on several Fusion models, its
 * steps come first, in their order: the step, its model and what it does or found; a step to come is faint. They open
 * nothing here, and the sheet keeps them once the turn ended. The threads that this one started have a row each, too.
 */
export const AgentsSection = memo(function AgentsSection({
  sessionId,
  threads = NO_THREADS,
  fusion,
  locked = false,
}: Readonly<{
  sessionId: string;
  threads?: readonly ChildThread[];
  /** The Thread runs on Copilot Fusion: the sheet lists its turns even with no row here. */
  fusion: boolean;
  /** A read-only Thread stops nothing. */
  locked?: boolean;
}>) {
  const actions = useActions();
  const { meta } = useApp();
  const provider = useScope((d) => d.task.provider) ?? '';
  const route = useScope((d) => d.fusion);
  // One model's route is said in the turn's details alone; with more, each step is a row.
  const steps = route && route.pattern !== 'single' ? route.phases : [];
  const subagents = useScope((d) => d.subagents);
  const commands = useScope((d) => d.background);
  // Only a thread that started others follows the list for them.
  const sessions = threads.length ? use(TaskList).sessions : [];
  const agents: Agent[] = [
    ...(subagents ?? []).map((s) => ({ kind: 'subagent' as const, s })),
    ...(commands ?? []).map((c) => ({ kind: 'command' as const, c })),
    ...threads.map((t) => ({ kind: 'thread' as const, t: childRow(t, sessions) })),
  ];
  if (!actions || (!agents.length && !fusion)) return null;
  // The sheet lists no threads.
  const sheet = fusion || agents.length > threads.length;
  const running = agents.filter((a) => agentStatus(a) === 'running');
  const failed = agents.filter((a) => agentStatus(a) === 'failed');
  const finished = agents.filter((a) => !['running', 'failed'].includes(agentStatus(a)));
  const row = (a: Agent) => {
    const status = agentStatus(a);
    if (a.kind === 'subagent') {
      const s = a.s;
      return (
        <li key={`s:${s.id}`}>
          <button type="button" className={ROW} onClick={() => actions.show(s.id)}>
            {status === 'failed' && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={cn('truncate', status === 'running' ? 'text-ink' : 'text-body')}>
                {subagentName(s)}
              </span>{' '}
              {status === 'failed'
                ? s.error && (
                    <span className="truncate text-meta text-error" title={s.error}>
                      {firstLine(s.error)}
                    </span>
                  )
                : // Once it ended, its name and time say enough: its result is one press away.
                  status === 'running' && <SubagentLine s={s} />}
            </span>{' '}
            <Elapsed start={s.started_at} end={s.ended_at} running={status === 'running'} />
            <span className="sr-only">, {STATUS_WORD[status]}. Show it</span>
          </button>
        </li>
      );
    }
    if (a.kind === 'thread') return <ThreadRow key={`t:${a.t.id}`} t={a.t} />;
    return <ShellRow key={`c:${a.c.id}`} sessionId={sessionId} c={a.c} locked={locked} />;
  };
  return (
    <section data-work-section="agents" aria-label="Agents" className={SECTION}>
      <Head
        label="Agents"
        right={
          agentCountText(
            agentCounts(
              subagents ?? [],
              commands ?? [],
              agents.flatMap((a) => (a.kind === 'thread' ? [a.t] : [])),
            ),
          ) || undefined
        }
        title={sheet ? 'Show every agent and command' : undefined}
        action={agents.length ? 'Show the subagents' : 'Show the Fusion steps'}
        popup="dialog"
        onOpen={sheet ? () => actions.open({}) : undefined}
      />
      {steps.length > 0 && (
        <ul aria-label="Fusion steps" className="flex flex-col">
          {steps.map((p, i) => {
            const status = phaseStatus(p);
            const caption = phaseCaption(p);
            const model = [p.model ? modelName(meta, provider, p.model) : '', p.effort].filter(Boolean).join(' · ');
            return (
              <li key={p.id || i} className={cn(ROW, 'hover:bg-transparent', !status && 'opacity-70')}>
                {status === 'failed' && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('truncate', status === 'running' ? 'text-ink' : 'text-body')}>
                    {fusionStep(p.kind)}
                    {model && <span translate="no" className="text-muted">{` · ${model}`}</span>}
                  </span>
                  <span
                    className={cn('truncate text-meta', status === 'failed' ? 'text-error' : 'text-muted')}
                    title={caption}
                  >
                    {caption}
                  </span>
                </span>
                {status && <Elapsed start={p.started_at} end={p.ended_at} running={status === 'running'} />}
              </li>
            );
          })}
        </ul>
      )}
      {!steps.length && !agents.length && (
        <button
          type="button"
          aria-haspopup="dialog"
          className={cn(ROW, 'items-center text-muted')}
          onClick={() => actions.open({})}
        >
          <History aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 truncate">Fusion steps</span>
        </button>
      )}
      {(running.length > 0 || failed.length > 0) && (
        <ul className="flex flex-col">{[...running, ...failed].map(row)}</ul>
      )}
      {finished.length > 0 && (
        <KeptFold label={endedWords(finished)} storageKey={`${sessionId}:agents`}>
          <ul className="flex flex-col">{finished.map(row)}</ul>
        </KeptFold>
      )}
    </section>
  );
});

const NO_THREADS: readonly ChildThread[] = [];

/** Whether the column has agents to show: subagents, background commands, started threads, or Copilot Fusion turns. */
export function hasAgents(
  session: Pick<
    SessionDetail,
    'subagents' | 'background_tasks' | 'child_threads' | 'turn_activity' | 'model' | 'turn_timings'
  >,
) {
  return (
    session.subagents.length > 0 ||
    !!session.child_threads?.length ||
    backgroundCommands(session.background_tasks).length > 0 ||
    !!session.turn_activity?.fusion ||
    (session.model === 'auto' && !!session.turn_timings?.length)
  );
}
