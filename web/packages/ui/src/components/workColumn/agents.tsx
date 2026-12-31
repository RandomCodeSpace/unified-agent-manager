import { Row, Text } from '@nodaic/ui';
import { History } from 'lucide-react';
import { memo } from 'react';
import { modelName, type SessionDetail, type Subagent } from '../../api';
import { cn } from '../../lib/cn';
import { fusionStep, phaseCaption, phaseStatus } from '../../lib/fusion';
import { uamCallText } from '../../lib/transcript';
import { subagentName, workCount, workCountText } from '../../lib/subagents';
import { firstLine } from '../../lib/todos';
import { useApp } from '../common';
import { needsYou, rowSummary, STATUS_WORD, SubagentMark, useActions, useScope } from '../Subagents';
import { SECTION, ROW, GLYPH, Head } from './parts';
import { Elapsed, runMark, Runs } from './runs';

/** A subagent's row: its name over what it does now, or why it failed, and its time. A press opens it in the Conversation pane. */
function SubagentRow({ s, onShow }: Readonly<{ s: Subagent; onShow: (id: string) => void }>) {
  // What it does now, from the scope: the row renders again only when that changes. Once it ended, its name and time
  // say enough: its result is one press away.
  const words = useScope((d) => (s.status === 'running' && rowSummary(d.summaries, s, d.task.interactions)) || '');
  const failed = s.status === 'failed';
  const waits = !!words && needsYou(words);
  return (
    <li>
      <Row
        size="small"
        tone={failed ? 'danger' : undefined}
        className={ROW}
        mark={<SubagentMark status={s.status} model={s.model} waits={waits} />}
        detail={
          failed && s.error ? (
            <span className="text-error" title={s.error}>
              {firstLine(s.error)}{' '}
            </span>
          ) : words ? (
            <span className={waits ? 'text-attention' : undefined}>{uamCallText(words)} </span>
          ) : undefined
        }
        end={
          <>
            <Elapsed start={s.started_at} end={s.ended_at} running={s.status === 'running'} />
            <span className="sr-only">, {STATUS_WORD[s.status]}. Show it</span>
          </>
        }
        onClick={() => onShow(s.id)}
      >
        {subagentName(s)}{' '}
      </Row>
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
  const failed = agents.filter((s) => s.status === 'failed').length;
  // With Fusion the sheet has its steps too.
  const open = () => actions.open(fusion ? {} : { kind: 'subagents' });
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
          aria-haspopup="dialog"
          onClick={open}
        >
          Fusion steps
        </Row>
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
