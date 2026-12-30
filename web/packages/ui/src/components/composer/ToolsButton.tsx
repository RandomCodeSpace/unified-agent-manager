import { ProgressCircle, Text, type Tone as NodaicTone } from '@nodaic/ui';
import { Bot, Ellipsis } from 'lucide-react';
import { cn } from '../../lib/cn';
import { contextText, ringFraction, ringTone, type Tone } from '../../lib/cost';
import { TOOL_LABEL, type ToolsTrigger } from '../ComposerTools';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import type { ComposerTask } from './shared';

/** The context share from which the ring takes a tone and stays beside a question (lib/cost ringTone's `attention`). */
const CONTEXT_FULL = 0.8;

const RING: Record<Tone, NodaicTone> = {
  muted: 'neutral',
  accent: 'info',
  attention: 'attention',
  danger: 'danger',
};

/** "Usage, style and folders". */
function sentence(names: string[]): string {
  const words = names.map((n, i) => (i ? n.toLowerCase() : n));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
}

/**
 * How full the context is, as a ring with its share; a press opens the Tools panel on it. A Thread that reports none
 * yet has "…" for the panel's other tabs. A custom agent is named here, since the panel is where it is chosen.
 */
export function ToolsButton({
  task: { session, subagent },
  trigger: { tools, agent, open, anchor },
  onlyFull = false,
}: Readonly<{
  task: ComposerTask;
  trigger: ToolsTrigger;
  /** The ring shows only when the context is nearly full (beside a question). */
  onlyFull?: boolean;
}>) {
  const context = !subagent && session.context && session.context.limit > 0 ? session.context : null;
  const fraction = context ? ringFraction(context) : 0;
  if (!tools.length || (onlyFull && fraction < CONTEXT_FULL)) return null;
  const pct = Math.round(fraction * 100);
  const tone = ringTone(fraction);
  const rest = sentence(tools.filter((t) => t !== 'context' || !context).map((t) => TOOL_LABEL[t]));
  const name = [context && `Context ${pct}% used`, agent && `Agent ${agent}`, rest].filter(Boolean).join('. ');
  return (
    <Tip
      label={
        <>
          {context ? `Context: ${contextText(context)}` : rest}
          {agent && <span className="block">Agent: {agent}</span>}
          {context && rest && <span className="block text-muted">{rest}</span>}
        </>
      }
    >
      <Button
        ref={anchor}
        id="composer-tools"
        size={context || agent ? 'sm' : 'icon'}
        variant="subtle"
        aria-label={name}
        aria-haspopup="dialog"
        className="shrink-0 pointer-coarse:min-w-11"
        tone="neutral"
        onClick={() => (context ? open('context') : open())}
      >
        {context && (
          <>
            <ProgressCircle aria-hidden="true" label="Context" value={pct} size="xs" tone={RING[tone]} />
            <Text
              as="span"
              numeric
              tone={fraction >= CONTEXT_FULL ? RING[tone] : undefined}
              className={cn(
                'whitespace-nowrap',
                // Where both do not fit, the branch has the room: the ring says the number too.
                agent
                  ? '@max-[6.5rem]/room:hidden @min-[7rem]/room:@max-[9.5rem]/room:group-has-data-place/room:hidden'
                  : '@max-[3.9rem]/room:hidden @min-[5.75rem]/room:@max-[8rem]/room:group-has-data-place/room:hidden',
              )}
            >
              {pct}%
            </Text>
          </>
        )}
        {agent && (
          <>
            <Bot aria-hidden="true" className="!size-3.5" />
            <span className="max-w-28 truncate @max-xl/toolbar:hidden">{agent}</span>
          </>
        )}
        {!context && !agent && <Ellipsis aria-hidden="true" />}
      </Button>
    </Tip>
  );
}
