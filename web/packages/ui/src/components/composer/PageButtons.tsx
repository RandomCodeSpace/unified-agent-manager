import { ProgressCircle, Text, type Tone as NodaicTone } from '@nodaic/ui';
import { Bot, Ellipsis } from 'lucide-react';
import { cn } from '../../lib/cn';
import { contextText, ringFraction, ringTone, type Tone } from '../../lib/cost';
import { PAGE_TITLE } from '../../lib/workPages';
import { useActions } from '../Subagents';
import { useTaskAgents } from '../TaskAgent';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { hasSetup, hasUsage } from '../workColumn/hasSetup';
import type { ComposerTask } from './shared';

/** The context share from which the ring takes a tone and stays beside a question (lib/cost ringTone's `attention`). */
const CONTEXT_FULL = 0.8;

const RING: Record<Tone, NodaicTone> = {
  muted: 'neutral',
  accent: 'info',
  attention: 'attention',
  danger: 'danger',
};

/** How full the context is, as a ring with its share. A press opens the page "Context and usage". */
export function ContextRing({
  task: { session, subagent },
  onlyFull = false,
}: Readonly<{
  task: Pick<ComposerTask, 'session' | 'subagent'>;
  /** It shows only when the context is nearly full (beside a question). */
  onlyFull?: boolean;
}>) {
  const actions = useActions();
  const context = !subagent && session.context && session.context.limit > 0 ? session.context : null;
  const fraction = context ? ringFraction(context) : 0;
  if (!context || !actions || (onlyFull && fraction < CONTEXT_FULL)) return null;
  const pct = Math.round(fraction * 100);
  const tone = ringTone(fraction);
  return (
    <Tip
      label={
        <>
          Context: {contextText(context)}
          <span className="block text-muted">{PAGE_TITLE.usage}</span>
        </>
      }
    >
      <Button
        id="composer-context"
        size="sm"
        variant="subtle"
        aria-label={`Context ${pct}% used. ${PAGE_TITLE.usage}`}
        className="shrink-0 pointer-coarse:min-w-11"
        tone="neutral"
        onClick={() => actions.open({ kind: 'usage' })}
      >
        <ProgressCircle aria-hidden="true" label="Context" value={pct} size="xs" tone={RING[tone]} />
        <Text
          as="span"
          numeric
          tone={fraction >= CONTEXT_FULL ? RING[tone] : undefined}
          className={cn(
            'whitespace-nowrap',
            // Where both do not fit, the branch has the room: the ring says the number too.
            session.agent
              ? '@max-[7.5rem]/room:hidden @min-[9rem]/room:@max-[11rem]/room:group-has-data-place/room:hidden'
              : '@max-[3.9rem]/room:hidden @min-[5.75rem]/room:@max-[8rem]/room:group-has-data-place/room:hidden',
          )}
        >
          {pct}%
        </Text>
      </Button>
    </Tip>
  );
}

/**
 * "…": the page "Agent and MCP servers", or for an agent in the place of the conversation, its row on the page Agents. A
 * custom agent is named here.
 */
export function SetupButton({
  task: { session, subagent },
}: Readonly<{ task: Pick<ComposerTask, 'session' | 'subagent'> }>) {
  const actions = useActions();
  const named = !subagent && !!session.agent;
  const own = useTaskAgents(session, named, session.agent).agents?.find((a) => a.id === session.agent);
  const page = subagent
    ? { kind: 'agents' as const, agent: subagent.id }
    : { kind: hasSetup(session) ? ('setup' as const) : ('usage' as const) };
  const ring = !subagent && !!session.context?.limit;
  // With the ring beside it, a thread that has only "Context and usage" needs no second button for it.
  if (!actions || (!subagent && !hasSetup(session) && (ring || !hasUsage(session)))) return null;
  const agent = named ? own?.display_name || own?.name || session.agent! : '';
  const title = subagent ? 'About this agent' : PAGE_TITLE[page.kind];
  return (
    <Tip
      label={
        <>
          {agent && <span className="block">Agent: {agent}</span>}
          <span className={agent ? 'block text-muted' : undefined}>{title}</span>
        </>
      }
    >
      <Button
        id="composer-setup"
        size={agent ? 'sm' : 'icon'}
        variant="subtle"
        aria-label={agent ? `Agent ${agent}. ${title}` : title}
        className={cn(
          'shrink-0 pointer-coarse:min-w-11',
          // A phone has no room for it between the ring and the branch: the last line of Work opens the same page.
          ring && !agent && '@max-[11rem]/room:hidden',
        )}
        tone="neutral"
        onClick={() => actions.open(page)}
      >
        {agent ? (
          <>
            <Bot aria-hidden="true" className="!size-3.5" />
            <span className="max-w-28 truncate @max-xl/toolbar:hidden">{agent}</span>
          </>
        ) : (
          <Ellipsis aria-hidden="true" />
        )}
      </Button>
    </Tip>
  );
}
