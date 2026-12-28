import { CircleX, History } from 'lucide-react';
import { memo } from 'react';
import { modelName, type SessionDetail, type Subagent } from '../../api';
import { cn } from '../../lib/cn';
import { fusionStep, phaseCaption, phaseStatus } from '../../lib/fusion';
import { uamCallText } from '../../lib/transcript';
import { subagentName, workCount, workCountText } from '../../lib/subagents';
import { firstLine } from '../../lib/todos';
import { useApp } from '../common';
import { rowSummary, STATUS_WORD, useActions, useScope } from '../Subagents';
import { SECTION, ROW, GLYPH, Head } from './parts';
import { Elapsed, Runs } from './runs';

/** What a running subagent does now, from the scope; the row renders again only when it changes. */
function SubagentLine({ s }: Readonly<{ s: Subagent }>) {
  const words = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  return words ? (
    <span className={cn('truncate text-meta', words.startsWith('Needs ') ? 'text-attention' : 'text-muted')}>
      {uamCallText(words)}
    </span>
  ) : null;
}

/** A subagent's row: its name over what it does now, or why it failed, and its time. A press opens it in the Conversation pane. */
function SubagentRow({ s, onShow }: Readonly<{ s: Subagent; onShow: (id: string) => void }>) {
  return (
    <li>
      <button type="button" className={ROW} onClick={() => onShow(s.id)}>
        {s.status === 'failed' && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate', s.status === 'running' ? 'text-ink' : 'text-body')}>
            {subagentName(s)}
          </span>{' '}
          {s.status === 'failed'
            ? s.error && (
                <span className="truncate text-meta text-error" title={s.error}>
                  {firstLine(s.error)}
                </span>
              )
            : // Once it ended, its name and time say enough: its result is one press away.
              s.status === 'running' && <SubagentLine s={s} />}
        </span>{' '}
        <Elapsed start={s.started_at} end={s.ended_at} running={s.status === 'running'} />
        <span className="sr-only">, {STATUS_WORD[s.status]}. Show it</span>
      </button>
    </li>
  );
}

/**
 * Agents: "3 running" in the head, which opens the agents sheet (every run, its tokens and follow-ups, Fusion), and one
 * row per subagent. The threads and the background commands have sections of their own. While a turn runs on several
 * Fusion models, its steps come first, in their order: the step, its model and what it does or found; a step to come is
 * faint. They open nothing here, and the sheet keeps them once the turn ended.
 */
export const AgentsSection = memo(function AgentsSection({
  sessionId,
  fusion,
}: Readonly<{
  sessionId: string;
  /** The Thread runs on Copilot Fusion: the sheet lists its turns even with no row here. */
  fusion: boolean;
}>) {
  const actions = useActions();
  const { meta } = useApp();
  const provider = useScope((d) => d.task.provider) ?? '';
  const route = useScope((d) => d.fusion);
  // One model's route is said in the turn's details alone; with more, each step is a row.
  const steps = route && route.pattern !== 'single' ? route.phases : [];
  const agents = useScope((d) => d.subagents) ?? NO_AGENTS;
  if (!actions || (!agents.length && !fusion)) return null;
  // With Fusion the sheet has its steps too.
  const open = () => actions.open(fusion ? {} : { kind: 'subagents' });
  return (
    <section data-work-section="agents" aria-label="Agents" className={SECTION}>
      <Head
        label="Agents"
        right={workCountText(workCount(agents.map((s) => s.status === 'running'))) || undefined}
        title="Show every agent"
        action={agents.length ? 'Show the subagents' : 'Show the Fusion steps'}
        popup="dialog"
        onOpen={open}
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
        <button type="button" aria-haspopup="dialog" className={cn(ROW, 'items-center text-muted')} onClick={open}>
          <History aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 truncate">Fusion steps</span>
        </button>
      )}
      <Runs
        items={agents}
        status={(s) => s.status}
        row={(s) => <SubagentRow key={s.id} s={s} onShow={actions.show} />}
        storageKey={`${sessionId}:agents`}
      />
    </section>
  );
});

const NO_AGENTS: readonly Subagent[] = [];

/** Whether the column has agents to show: subagents, or Copilot Fusion turns. */
export function hasAgents(session: Pick<SessionDetail, 'subagents' | 'turn_activity' | 'model' | 'turn_timings'>) {
  return (
    session.subagents.length > 0 ||
    !!session.turn_activity?.fusion ||
    (session.model === 'auto' && !!session.turn_timings?.length)
  );
}
