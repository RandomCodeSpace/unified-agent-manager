import { Row, Text } from '@nodaic/ui';
import { History } from 'lucide-react';
import { memo } from 'react';
import { modelName, type SessionDetail, type Subagent } from '../../api';
import { cn } from '../../lib/cn';
import { fusionStep, phaseCaption, phaseStatus } from '../../lib/fusion';
import { workCount, workCountText } from '../../lib/subagents';
import { useApp } from '../common';
import { useActions, useScope } from '../Subagents';
import { AgentRow } from './agentRow';
import { SECTION, ROW, GLYPH, Head, useOpened, useStays } from './parts';
import { Elapsed, hasEnded, runMark, Runs } from './runs';

/**
 * Agents: "3 running" in the head, which opens the page Agents (by message, and with the Fusion steps), and one row per
 * subagent. The threads and the background commands have sections of their own. While a turn runs on several Fusion
 * models, its steps come first, in their order: the step, its model and what it does or found; a step to come is faint.
 * They open nothing here, and the page keeps them once the turn ended.
 */
export const AgentsSection = memo(function AgentsSection({
  sessionId,
  fusion,
}: Readonly<{
  sessionId: string;
  /** The Thread runs on Copilot Fusion: the page lists its steps even with no row here. */
  fusion: boolean;
}>) {
  const actions = useActions();
  const { meta } = useApp();
  const provider = useScope((d) => d.task.provider) ?? '';
  const route = useScope((d) => d.fusion);
  // One model's route is said in the turn's details alone; with more, each step is a row.
  const steps = route && route.pattern !== 'single' ? route.phases : [];
  const agents = useScope((d) => d.subagents) ?? NO_AGENTS;
  const [opened, onOpen] = useOpened();
  const stays = useStays(
    opened,
    agents.some((s) => s.id === opened && hasEnded(s.status)),
  );
  if (!actions || (!agents.length && !fusion)) return null;
  const failed = agents.filter((s) => s.status === 'failed').length;
  const open = () => actions.open({ kind: 'agents' });
  return (
    <section data-work-section="agents" aria-label="Agents" className={SECTION}>
      <Head
        label="Agents"
        right={
          agents.length > 0 && (
            <>
              {workCountText(workCount(agents.map((s) => s.status === 'running')))}
              {failed > 0 && (
                <>
                  {', '}
                  <Text as="span" size="s" tone="danger" strong>
                    {failed} failed
                  </Text>
                </>
              )}
            </>
          )
        }
        title="Show every agent"
        action={agents.length ? 'Show every agent' : 'Show the Fusion steps'}
        onOpen={open}
      />
      {steps.length > 0 && (
        <ul aria-label="Fusion steps" className="flex flex-col">
          {steps.map((p, i) => {
            const status = phaseStatus(p);
            const caption = phaseCaption(p);
            const model = [p.model ? modelName(meta, provider, p.model) : '', p.effort].filter(Boolean).join(' · ');
            return (
              <li key={p.id || i}>
                <Row
                  size="small"
                  className={ROW}
                  look={status ? undefined : 'quiet'}
                  mark={runMark(status)}
                  detail={
                    <span className={status === 'failed' ? 'text-error' : undefined} title={caption}>
                      {caption}
                    </span>
                  }
                  end={
                    status ? (
                      <Elapsed start={p.started_at} end={p.ended_at} running={status === 'running'} />
                    ) : undefined
                  }
                >
                  {fusionStep(p.kind)}
                  {model && <span translate="no" className="text-muted">{` · ${model}`}</span>}
                </Row>
              </li>
            );
          })}
        </ul>
      )}
      {!steps.length && !agents.length && (
        <Row
          size="small"
          look="quiet"
          className={ROW}
          mark={<History aria-hidden="true" className={cn(GLYPH, 'text-faint')} />}
          onClick={open}
        >
          Fusion steps
        </Row>
      )}
      <Runs
        label="Agents"
        items={agents}
        status={(s) => s.status}
        stays={(s) => s.id === stays}
        row={(s) => <AgentRow key={s.id} s={s} open={s.id === opened} onOpen={onOpen} />}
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
